import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import { createApp } from "../src/app.js";
import type { Authenticator, IssuedSession } from "../src/auth/authenticator.js";
import {
  LOGIN_FAILURES_PER_ADDRESS,
  LOGIN_FAILURES_PER_LOGIN,
  MAX_CONCURRENT_LOGINS,
  registerAuthRoutes,
} from "../src/auth/routes.js";
import { passwordAuth, passwords } from "./support/auth.js";
import { serverEnvironment } from "./support/environment.js";
import { createFakeAdapter, fakeTarget } from "./support/fake-adapter.js";

interface PendingLogin {
  readonly username: string | undefined;
  readonly resolve: (session: IssuedSession | undefined) => void;
}

/** An authenticator whose logins stay pending until the test settles them. */
function pendingAuthenticator(variant: "shared" | "users") {
  const pending: PendingLogin[] = [];
  const authenticator: Authenticator = {
    configuration: passwordAuth({ variant }).configuration,
    authenticate: () => undefined,
    login: (username) => new Promise((resolve) => { pending.push({ username, resolve }); }),
  };
  return { authenticator, pending };
}

/** An authenticator that settles every login immediately, accepting only `password`. */
function immediateAuthenticator(variant: "shared" | "users") {
  let verifications = 0;
  const authenticator: Authenticator = {
    configuration: passwordAuth({ variant }).configuration,
    authenticate: () => undefined,
    login: async (username, password) => {
      verifications += 1;
      if (password !== "correct") return undefined;
      return {
        principal: { kind: "shared", id: "shared", displayName: "Shared password" },
        token: `token-${username ?? "shared"}`,
        expiresAt: new Date(Date.now() + 60_000),
      };
    },
  };
  return { authenticator, verifications: () => verifications };
}

async function bareApp(authenticator: Authenticator) {
  const app = Fastify({ logger: false });
  registerAuthRoutes(app, authenticator, () => new Date());
  await app.ready();
  return app;
}

async function until(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 500 && !condition(); attempt += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.ok(condition(), "condition never became true");
}

test("the throttle limits are the documented ones", () => {
  assert.equal(LOGIN_FAILURES_PER_LOGIN, 10);
  assert.equal(LOGIN_FAILURES_PER_ADDRESS, 50);
  assert.equal(MAX_CONCURRENT_LOGINS, 8);
});

test("a parallel burst of wrong passwords is never evaluated beyond the per-login limit", async () => {
  const app = await createApp({
    environment: serverEnvironment,
    targets: [fakeTarget],
    fetch: createFakeAdapter().fetch,
    auth: passwordAuth(),
  });
  try {
    const burst = await Promise.all(Array.from({ length: 30 }, () => app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { password: "nope", surface: "dashboard" },
    })));
    const statuses = burst.map((response) => response.statusCode);
    assert.ok(statuses.every((status) => status === 401 || status === 429), statuses.join(","));
    const evaluated = statuses.filter((status) => status === 401).length;
    assert.ok(evaluated >= 1 && evaluated <= LOGIN_FAILURES_PER_LOGIN, statuses.join(","));
    // Keep failing one at a time: the limit counts the burst, so the correct password is refused too.
    for (let index = evaluated; index < LOGIN_FAILURES_PER_LOGIN; index += 1) {
      assert.equal((await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { password: "nope", surface: "dashboard" },
      })).statusCode, 401);
    }
    const afterwards = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { password: passwords.shared, surface: "dashboard" },
    });
    assert.equal(afterwards.statusCode, 429);
  } finally {
    await app.close();
  }
});

test("an attempt is counted before the password is verified and released on success", async () => {
  const { authenticator, pending } = pendingAuthenticator("shared");
  const app = await bareApp(authenticator);
  try {
    const send = () => app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { password: "nope", surface: "dashboard" } });
    const inFlight = Array.from({ length: MAX_CONCURRENT_LOGINS }, send);
    await until(() => pending.length === MAX_CONCURRENT_LOGINS);
    // Over the concurrency cap: refused before any verification starts, and not counted.
    const overflow = await send();
    assert.equal(overflow.statusCode, 429);
    assert.equal(overflow.json().type, "urn:gauntlet:problem:rate-limited");
    assert.equal(overflow.headers["retry-after"], "1");
    assert.equal(pending.length, MAX_CONCURRENT_LOGINS);
    for (const login of pending.splice(0)) login.resolve(undefined);
    assert.deepEqual((await Promise.all(inFlight)).map((response) => response.statusCode), Array(MAX_CONCURRENT_LOGINS).fill(401));

    // Two more failures reach the per-login limit; the next attempt never reaches verification.
    for (let index = MAX_CONCURRENT_LOGINS; index < LOGIN_FAILURES_PER_LOGIN; index += 1) {
      const response = send();
      await until(() => pending.length === 1);
      pending.pop()!.resolve(undefined);
      assert.equal((await response).statusCode, 401);
    }
    const blocked = await send();
    assert.equal(blocked.statusCode, 429);
    assert.ok(Number(blocked.headers["retry-after"]) > 1);
    assert.equal(pending.length, 0);
  } finally {
    await app.close();
  }
});

test("pending attempts already count toward the limit", async () => {
  const { authenticator, pending } = pendingAuthenticator("shared");
  const app = await bareApp(authenticator);
  try {
    const send = () => app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { password: "nope", surface: "dashboard" } });
    const first = Array.from({ length: MAX_CONCURRENT_LOGINS }, send);
    await until(() => pending.length === MAX_CONCURRENT_LOGINS);
    for (const login of pending.splice(0)) login.resolve(undefined);
    await Promise.all(first);
    const second = [send(), send()];
    await until(() => pending.length === 2);
    // Ten attempts are counted while two are still being verified.
    const third = await send();
    assert.equal(third.statusCode, 429);
    assert.ok(Number(third.headers["retry-after"]) > 1);
    for (const login of pending.splice(0)) login.resolve(undefined);
    await Promise.all(second);
  } finally {
    await app.close();
  }
});

test("one address cannot spray many usernames", async () => {
  const { authenticator, verifications } = immediateAuthenticator("users");
  const app = await bareApp(authenticator);
  try {
    const send = (username: string, password: string, remoteAddress = "10.0.0.1") => app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { username, password, surface: "dashboard" },
      remoteAddress,
    });
    for (let index = 0; index < LOGIN_FAILURES_PER_ADDRESS; index += 1) {
      assert.equal((await send(`user-${index}`, "nope")).statusCode, 401, String(index));
    }
    const sprayed = await send("someone-else", "nope");
    assert.equal(sprayed.statusCode, 429);
    assert.equal((await send("someone-else", "correct")).statusCode, 429);
    assert.equal(verifications(), LOGIN_FAILURES_PER_ADDRESS);
    assert.equal((await send("someone-else", "correct", "10.0.0.2")).statusCode, 200);
  } finally {
    await app.close();
  }
});

test("a successful login frees its own address reservation but keeps earlier failures", async () => {
  const { authenticator } = immediateAuthenticator("users");
  const app = await bareApp(authenticator);
  try {
    const send = (username: string, password: string) => app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { username, password, surface: "dashboard" },
    });
    for (let index = 0; index < LOGIN_FAILURES_PER_ADDRESS - 1; index += 1) {
      assert.equal((await send(`user-${index}`, "nope")).statusCode, 401);
    }
    // Successful logins do not use up the address budget.
    for (let index = 0; index < 5; index += 1) assert.equal((await send("anna", "correct")).statusCode, 200);
    assert.equal((await send("user-x", "nope")).statusCode, 401);
    assert.equal((await send("user-y", "nope")).statusCode, 429);
  } finally {
    await app.close();
  }
});
