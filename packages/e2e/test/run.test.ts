import assert from "node:assert/strict";
import { test } from "node:test";
import type { OperationDefinition } from "@8lines/gauntlet-protocol";
import { createControlPlaneClient } from "../src/client.js";
import { connectGauntlet, type LoadedOperation } from "../src/connect.js";
import { GauntletRunError } from "../src/errors.js";
import { executeRun } from "../src/run.js";
import { startFakeControlPlane, type FakeHandler, type RecordedRequest } from "./support/fake-control-plane.js";

const TOKEN = "s3cret-token";
const REVISION = `sha256:${"a".repeat(64)}`;
const CREATE = "POST /api/v1/targets/shop/operations/a.b/runs";
const GET = "GET /api/v1/targets/shop/runs/r1";

function loaded(
  execution: { impact?: string; confirmationRequired?: boolean; idempotency?: string } = {},
  options: LoadedOperation["options"] = {},
): LoadedOperation {
  const definition = {
    id: "a.b",
    revision: REVISION,
    execution: { impact: "read", confirmationRequired: false, idempotency: "optional", ...execution },
  } as unknown as OperationDefinition;
  return { id: "a.b", toolName: "gauntlet_a_b", definition, options };
}

const run = (state: string, extra: Record<string, unknown> = {}) => ({ id: "r1", operationId: "a.b", state, ...extra });
const done = run("succeeded", { output: { ok: true } });

async function withFake<T>(
  handlers: Record<string, FakeHandler>,
  body: (client: ReturnType<typeof createControlPlaneClient>, requests: RecordedRequest[]) => Promise<T>,
): Promise<T> {
  const fake = await startFakeControlPlane(handlers);
  try {
    return await body(createControlPlaneClient({ baseUrl: fake.url, token: TOKEN }), fake.requests);
  } finally {
    await fake.close();
  }
}

async function caught(promise: Promise<unknown>): Promise<GauntletRunError> {
  try {
    await promise;
  } catch (e) {
    assert.ok(e instanceof GauntletRunError, `expected GauntletRunError, got ${String(e)}`);
    assert.ok(!JSON.stringify({ m: e.message, ...e }).includes(TOKEN), "token leaked");
    return e;
  }
  throw new assert.AssertionError({ message: "expected rejection" });
}

test("sends revision, input, dryRun false and a key", async () => {
  await withFake({ [CREATE]: () => ({ body: done }) }, async (client, requests) => {
    const result = await executeRun(client, "shop", loaded(), { x: 1 });
    assert.equal(result.state, "succeeded");
    const body = requests[0]?.body as Record<string, unknown>;
    assert.equal(body.operationRevision, REVISION);
    assert.deepEqual(body.input, { x: 1 });
    assert.equal(body.dryRun, false);
    assert.match(String(body.idempotencyKey), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    assert.ok(!("context" in body));
  });
});

test("sends confirmation only when required", async () => {
  await withFake({ [CREATE]: () => ({ body: done }) }, async (client, requests) => {
    await executeRun(client, "shop", loaded({ impact: "write", confirmationRequired: true }), {});
    await executeRun(client, "shop", loaded({ impact: "write", confirmationRequired: false }), {});
    assert.deepEqual((requests[0]?.body as Record<string, unknown>).confirmation, {
      operationId: "a.b",
      operationRevision: REVISION,
      impact: "write",
    });
    assert.ok(!("confirmation" in (requests[1]?.body as object)));
  });
});

test("omits the key when idempotency is none", async () => {
  await withFake({ [CREATE]: () => ({ body: done }) }, async (client, requests) => {
    await executeRun(client, "shop", loaded({ idempotency: "none" }), {});
    assert.ok(!("idempotencyKey" in (requests[0]?.body as object)));
  });
});

test("two calls use two different keys", async () => {
  await withFake({ [CREATE]: () => ({ body: done }) }, async (client, requests) => {
    await executeRun(client, "shop", loaded(), {});
    await executeRun(client, "shop", loaded(), {});
    const keys = requests.map((r) => (r.body as { idempotencyKey: string }).idempotencyKey);
    assert.notEqual(keys[0], keys[1]);
  });
});

test("does not poll when create-run is already terminal", async () => {
  await withFake({ [CREATE]: () => ({ body: done }) }, async (client, requests) => {
    await executeRun(client, "shop", loaded(), {});
    assert.equal(requests.filter((r) => r.path.includes("/runs/r1")).length, 0);
  });
});

test("polls until succeeded and returns output", async () => {
  let polls = 0;
  await withFake(
    { [CREATE]: () => ({ body: run("queued") }), [GET]: () => ({ body: ++polls < 3 ? run("running") : done }) },
    async (client) => {
      const result = await executeRun(client, "shop", loaded(), {}, { pollMs: 5 });
      assert.deepEqual(result.output, { ok: true });
      assert.equal(polls, 3);
    },
  );
});

test("failed run rejects with problem title and run ID", async () => {
  await withFake({ [CREATE]: () => ({ body: run("failed", { problem: { title: "Boom", detail: "bad" } }) }) }, async (client) => {
    const e = await caught(executeRun(client, "shop", loaded({ impact: "write" }), {}));
    assert.equal(e.state, "failed");
    assert.equal(e.runId, "r1");
    assert.equal(e.problem?.title, "Boom");
    assert.match(e.message, /Boom/);
    assert.match(e.message, /Do not call again; check run r1\./);
  });
});

test("timeout rejects without cancel", async () => {
  await withFake({ [CREATE]: () => ({ body: run("running") }), [GET]: () => ({ body: run("running") }) }, async (client, requests) => {
    const e = await caught(executeRun(client, "shop", loaded({ impact: "write" }, { timeoutMs: 50 }), {}, { pollMs: 5 }));
    assert.equal(e.state, "timeout");
    assert.equal(e.runId, "r1");
    assert.match(e.message, /do not call again/i);
    assert.ok(!requests.some((r) => r.path.includes("/cancel")));
  });
});

test("read operations omit the do-not-call-again suffix", async () => {
  await withFake({ [CREATE]: () => ({ body: run("failed", { problem: { title: "Boom" } }) }) }, async (client) => {
    const e = await caught(executeRun(client, "shop", loaded({ impact: "read" }), {}));
    assert.ok(!/do not call again/i.test(e.message));
  });
});

test("HTTP 409 on create maps to GauntletRunError", async () => {
  await withFake(
    { [CREATE]: () => ({ status: 409, contentType: "application/problem+json", body: { title: "Conflict" } }) },
    async (client) => {
      const e = await caught(executeRun(client, "shop", loaded(), {}));
      assert.equal(e.status, 409);
      assert.equal(e.problem?.title, "Conflict");
      assert.equal(e.operationId, "a.b");
    },
  );
});

test("a stale operation revision tells the caller to restart the run", async () => {
  await withFake(
    { [CREATE]: () => ({ status: 409, contentType: "application/problem+json", body: { title: "Stale operation revision" } }) },
    async (client) => {
      const e = await caught(executeRun(client, "shop", loaded(), {}));
      assert.equal(e.message, 'Operation "a.b" changed since the tests started; restart the e2e run.');
      assert.equal(e.status, 409);
      assert.equal(e.problem?.title, "Stale operation revision");
    },
  );
});

test("a network rejection maps to GauntletRunError without the token", async () => {
  const client = createControlPlaneClient({
    baseUrl: "http://127.0.0.1:1",
    token: TOKEN,
    fetch: () => Promise.reject(new TypeError(`fetch failed ${TOKEN}`)),
  });
  const e = await caught(executeRun(client, "shop", loaded(), {}));
  assert.equal(e.operationId, "a.b");
  assert.equal(e.runId, undefined);
});

test("gauntlet.run returns output and rejects operations outside the allowlist without HTTP", async () => {
  const handlers: Record<string, FakeHandler> = {
    "GET /api/v1/targets": () => ({ body: { targets: [{ id: "shop" }] } }),
    "GET /api/v1/targets/shop/operations/a.b": () => ({
      body: { id: "a.b", revision: REVISION, execution: { impact: "read", confirmationRequired: false, idempotency: "optional" } },
    }),
    [CREATE]: () => ({ body: done }),
  };
  const fake = await startFakeControlPlane(handlers);
  try {
    const gauntlet = await connectGauntlet({ baseUrl: fake.url, token: TOKEN, target: "shop", operations: { "a.b": {} } });
    assert.deepEqual(await gauntlet.run("a.b"), { ok: true });
    const before = fake.requests.length;
    const e = await caught(gauntlet.run("other.op"));
    assert.equal(e.state, "rejected");
    assert.equal(fake.requests.length, before);
  } finally {
    await fake.close();
  }
});

test("a network rejection while polling keeps the run ID and the retry guard", async () => {
  const fake = await startFakeControlPlane({ [CREATE]: () => ({ body: run("running") }) });
  try {
    let calls = 0;
    const inner = createControlPlaneClient({ baseUrl: fake.url, token: TOKEN });
    const client = {
      ...inner,
      getRun: () => {
        calls++;
        return Promise.reject(new TypeError(`fetch failed ${TOKEN}`));
      },
    };
    const e = await caught(executeRun(client, "shop", loaded({ impact: "write" }), {}, { pollMs: 5 }));
    assert.equal(calls, 1);
    assert.equal(e.runId, "r1");
    assert.match(e.message, /Do not call again; check run r1\./);
  } finally {
    await fake.close();
  }
});
