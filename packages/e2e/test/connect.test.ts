import assert from "node:assert/strict";
import { test } from "node:test";
import type { OperationDefinition } from "@8lines/gauntlet-protocol";
import { connectGauntlet, toolNameFor, type ConnectGauntletOptions } from "../src/connect.js";
import { GauntletConfigError, type GauntletConfigErrorCode } from "../src/errors.js";
import { startFakeControlPlane, type FakeHandler } from "./support/fake-control-plane.js";

const TOKEN = "s3cret-token";

function definition(id: string, patch: { impact?: string; rules?: unknown[] } = {}): OperationDefinition {
  return {
    id,
    execution: { impact: patch.impact ?? "read" },
    ...(patch.rules ? { inputHandling: { rules: patch.rules } } : {}),
  } as unknown as OperationDefinition;
}

async function withFake(
  handlers: Record<string, FakeHandler>,
  run: (url: string) => Promise<void>,
): Promise<void> {
  const fake = await startFakeControlPlane(handlers);
  try {
    await run(fake.url);
  } finally {
    await fake.close();
  }
}

const targets = (profiles?: string[]): FakeHandler => () => ({
  body: { targets: [{ id: "shop", ...(profiles ? { manifest: { profiles } } : {}) }] },
});
const op = (id: string, patch?: Parameters<typeof definition>[1]): Record<string, FakeHandler> => ({
  [`GET /api/v1/targets/shop/operations/${encodeURIComponent(id)}`]: () => ({ body: definition(id, patch) }),
});

async function expectConfigError(options: ConnectGauntletOptions, code: GauntletConfigErrorCode): Promise<GauntletConfigError> {
  let caught: unknown;
  try {
    await connectGauntlet(options);
  } catch (e) {
    caught = e;
  }
  assert.ok(caught instanceof GauntletConfigError, `expected GauntletConfigError, got ${String(caught)}`);
  assert.equal(caught.code, code);
  assert.ok(!JSON.stringify({ m: caught.message, ...caught }).includes(TOKEN), "token leaked");
  return caught;
}

const base = (url: string, operations: ConnectGauntletOptions["operations"] = { "a.b": {} }): ConnectGauntletOptions => ({
  baseUrl: url,
  token: TOKEN,
  target: "shop",
  operations,
});

test("rejects invalid options", async () => {
  await expectConfigError(base("http://127.0.0.1:1", {}), "invalid-options");
  await expectConfigError({ ...base("http://127.0.0.1:1"), token: "" }, "invalid-options");
  await expectConfigError({ ...base("http://127.0.0.1:1"), token: undefined as never }, "invalid-options");
  await expectConfigError({ ...base("http://127.0.0.1:1"), target: " " }, "invalid-options");
  await expectConfigError(base("ftp://example.com"), "invalid-options");
  await expectConfigError(base("not a url"), "invalid-options");
});

test("401 on targets is unauthorized", async () => {
  await withFake({ "GET /api/v1/targets": () => ({ status: 401, contentType: "application/problem+json", body: { title: "Unauthorized" } }) }, (url) =>
    expectConfigError(base(url), "unauthorized").then(() => undefined),
  );
});

test("unknown target is target-not-found", async () => {
  await withFake({ "GET /api/v1/targets": () => ({ body: { targets: [{ id: "other" }] } }) }, (url) =>
    expectConfigError(base(url), "target-not-found").then(() => undefined),
  );
});

test("404 operation is operation-not-found and names the operation", async () => {
  await withFake({ "GET /api/v1/targets": targets() }, async (url) => {
    const e = await expectConfigError(base(url, { "a.b": {} }), "operation-not-found");
    assert.match(e.message, /a\.b/);
  });
});

test("destructive operation requires allowDestructive", async () => {
  await withFake({ "GET /api/v1/targets": targets(), ...op("a.b", { impact: "destructive" }) }, async (url) => {
    await expectConfigError(base(url), "destructive-not-allowed");
    const gauntlet = await connectGauntlet(base(url, { "a.b": { allowDestructive: true } }));
    assert.deepEqual(Object.keys(gauntlet.tools), ["gauntlet_a_b"]);
  });
});

test("launch requires the session-launch profile", async () => {
  await withFake({ "GET /api/v1/targets": targets(["other@1"]), ...op("a.b") }, (url) =>
    expectConfigError(base(url, { "a.b": { launch: true } }), "launch-unsupported").then(() => undefined),
  );
  await withFake({ "GET /api/v1/targets": targets(["gauntlet-session-launch@1"]), ...op("a.b") }, async (url) => {
    await connectGauntlet(base(url, { "a.b": { launch: true } }));
  });
});

test("secret and file inputs are unsupported", async () => {
  for (const rule of [
    { kind: "secret", schemaPointer: "/p", retention: "none" },
    { kind: "file", schemaPointer: "/f", multiple: false },
  ]) {
    await withFake({ "GET /api/v1/targets": targets(), ...op("a.b", { rules: [rule] }) }, (url) =>
      expectConfigError(base(url), "unsupported-input").then(() => undefined),
    );
  }
});

test("operation IDs that sanitize to the same tool name collide", async () => {
  await withFake({ "GET /api/v1/targets": targets(), ...op("a.b"), ...op("a-b") }, (url) =>
    expectConfigError(base(url, { "a.b": {}, "a-b": {} }), "tool-name-collision").then(() => undefined),
  );
});

test("a network failure becomes control-plane-error without the token", async () => {
  const fake = await startFakeControlPlane({});
  const url = fake.url;
  await fake.close();
  await expectConfigError(base(url), "control-plane-error");
});

test("other HTTP failures become control-plane-error with the status", async () => {
  await withFake({ "GET /api/v1/targets": () => ({ status: 502, contentType: "text/html", body: "<html/>" }) }, async (url) => {
    const e = await expectConfigError(base(url), "control-plane-error");
    assert.equal(e.status, 502);
  });
});

test("toolNameFor sanitizes operation IDs", () => {
  assert.equal(toolNameFor("customers.create-with-overdue-invoice"), "gauntlet_customers_create_with_overdue_invoice");
});

test("a programming error during validation is not reported as an unreachable control plane", async () => {
  await withFake(
    {
      "GET /api/v1/targets": targets(),
      "GET /api/v1/targets/shop/operations/a.b": () => ({ body: { id: "a.b" } }),
    },
    async (url) => {
      await assert.rejects(connectGauntlet(base(url)), (e: unknown) => e instanceof TypeError);
    },
  );
});
