import assert from "node:assert/strict";
import { test } from "node:test";
import { connectGauntlet } from "../src/connect.js";
import { GauntletRunError } from "../src/errors.js";
import { startFakeControlPlane, type FakeHandler } from "./support/fake-control-plane.js";

const TOKEN = "s3cret-token";
const URL_SECRET = "https://app.test/launch/xyz";
const CREATE = "POST /api/v1/targets/shop/operations/auth.login/runs";
const LAUNCH = "POST /api/v1/targets/shop/runs/r1/artifacts/a1/launch";

const artifact = (kind: string, id: string) => ({ id, kind });
const succeeded = (artifacts: unknown[]) => ({ id: "r1", operationId: "auth.login", state: "succeeded", output: { user: "u1" }, artifacts });
const launchOk: FakeHandler = () => ({ body: { url: URL_SECRET, expiresAt: "2030-01-01T00:00:00Z", singleUse: true } });

async function setup(handlers: Record<string, FakeHandler>, launch = true) {
  const fake = await startFakeControlPlane({
    "GET /api/v1/targets": () => ({ body: { targets: [{ id: "shop", manifest: { profiles: ["gauntlet-session-launch@1"] } }] } }),
    "GET /api/v1/targets/shop/operations/auth.login": () => ({
      body: { id: "auth.login", revision: `sha256:${"a".repeat(64)}`, execution: { impact: "write", confirmationRequired: false, idempotency: "optional" } },
    }),
    ...handlers,
  });
  const gauntlet = await connectGauntlet({
    baseUrl: fake.url,
    token: TOKEN,
    target: "shop",
    operations: { "auth.login": launch ? { launch } : {} },
  });
  const opened: string[] = [];
  const app = { open: async (url: string) => void opened.push(url) };
  return { fake, gauntlet, app, opened };
}

async function caught(promise: Promise<unknown>): Promise<GauntletRunError> {
  try {
    await promise;
  } catch (e) {
    assert.ok(e instanceof GauntletRunError, `expected GauntletRunError, got ${String(e)}`);
    const text = JSON.stringify({ m: e.message, ...e });
    assert.ok(!text.includes(TOKEN) && !text.includes(URL_SECRET), "secret leaked");
    return e;
  }
  throw new assert.AssertionError({ message: "expected rejection" });
}

test("opens the single browser-launch artifact URL", async () => {
  const { fake, gauntlet, app, opened } = await setup({ [CREATE]: () => ({ body: succeeded([artifact("screenshot", "s1"), artifact("browser-launch", "a1")]) }), [LAUNCH]: launchOk });
  try {
    const output = await gauntlet.signIn(app, "auth.login");
    assert.deepEqual(opened, [URL_SECRET]);
    assert.deepEqual(output, { user: "u1" });
    assert.ok(!JSON.stringify(output).includes(URL_SECRET));
  } finally {
    await fake.close();
  }
});

for (const [name, artifacts] of [
  ["no browser-launch artifact", [artifact("screenshot", "s1")]],
  ["two browser-launch artifacts", [artifact("browser-launch", "a1"), artifact("browser-launch", "a2")]],
] as const) {
  test(`${name} rejects`, async () => {
    const { fake, gauntlet, app, opened } = await setup({ [CREATE]: () => ({ body: succeeded(artifacts) }), [LAUNCH]: launchOk });
    try {
      const e = await caught(gauntlet.signIn(app, "auth.login"));
      assert.equal(e.runId, "r1");
      assert.deepEqual(opened, []);
      assert.ok(!fake.requests.some((r) => r.path.endsWith("/launch")));
    } finally {
      await fake.close();
    }
  });
}

test("launch refused by server rejects with the HTTP status", async () => {
  const { fake, gauntlet, app, opened } = await setup({
    [CREATE]: () => ({ body: succeeded([artifact("browser-launch", "a1")]) }),
    [LAUNCH]: () => ({ status: 409, contentType: "application/problem+json", body: { title: "Already used" } }),
  });
  try {
    const e = await caught(gauntlet.signIn(app, "auth.login"));
    assert.equal(e.status, 409);
    assert.equal(e.runId, "r1");
    assert.match(e.message, /Do not call again; check run r1/);
    assert.deepEqual(opened, []);
  } finally {
    await fake.close();
  }
});

test("operation without launch:true is rejected without HTTP", async () => {
  const { fake, gauntlet, app } = await setup({}, false);
  try {
    const before = fake.requests.length;
    const e = await caught(gauntlet.signIn(app, "auth.login"));
    assert.equal(e.state, "rejected");
    assert.equal(fake.requests.length, before);
  } finally {
    await fake.close();
  }
});

test("operation outside the allowlist is rejected", async () => {
  const { fake, gauntlet, app } = await setup({});
  try {
    assert.equal((await caught(gauntlet.signIn(app, "other.op"))).state, "rejected");
  } finally {
    await fake.close();
  }
});

test("an app.open failure keeps the run context and not the URL", async () => {
  const { fake, gauntlet } = await setup({ [CREATE]: () => ({ body: succeeded([artifact("browser-launch", "a1")]) }), [LAUNCH]: launchOk });
  try {
    const e = await caught(gauntlet.signIn({ open: () => Promise.reject(new Error(`goto ${URL_SECRET}`)) }, "auth.login"));
    assert.equal(e.runId, "r1");
    assert.equal(e.state, "succeeded");
    assert.equal(e.cause, undefined);
    assert.match(e.message, /could not open the sign-in page \(run r1\)\. Do not call again; check run r1\./);
  } finally {
    await fake.close();
  }
});
