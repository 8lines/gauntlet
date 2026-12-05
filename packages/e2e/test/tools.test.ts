import assert from "node:assert/strict";
import { test } from "node:test";
import { connectGauntlet } from "../src/connect.js";
import { startFakeControlPlane, type FakeHandler } from "./support/fake-control-plane.js";

const TOKEN = "s3cret-token";
const URL_SECRET = "https://app.test/launch/xyz";
const REV = `sha256:${"a".repeat(64)}`;
const def = (id: string, impact: string, extra: object = {}) => ({
  id,
  revision: REV,
  label: `Label ${id}`,
  inputSchema: { type: "object", properties: { name: { type: "string" } } },
  execution: { impact, confirmationRequired: false, idempotency: "optional" },
  ...extra,
});

async function setup(handlers: Record<string, FakeHandler> = {}) {
  const fake = await startFakeControlPlane({
    "GET /api/v1/targets": () => ({ body: { targets: [{ id: "shop", manifest: { profiles: ["gauntlet-session-launch@1"] } }] } }),
    "GET /api/v1/targets/shop/operations/customers.create-with-overdue-invoice": () => ({ body: def("customers.create-with-overdue-invoice", "write", { description: "Makes a customer" }) }),
    "GET /api/v1/targets/shop/operations/customers.list": () => ({ body: def("customers.list", "read") }),
    "GET /api/v1/targets/shop/operations/customers.purge": () => ({ body: def("customers.purge", "destructive", { execution: { impact: "destructive", confirmationRequired: false, idempotency: "none" } }) }),
    "GET /api/v1/targets/shop/operations/auth.login": () => ({ body: def("auth.login", "write") }),
    ...handlers,
  });
  const gauntlet = await connectGauntlet({
    baseUrl: fake.url,
    token: TOKEN,
    target: "shop",
    operations: {
      "customers.create-with-overdue-invoice": {},
      "customers.list": {},
      "customers.purge": { allowDestructive: true },
      "auth.login": { launch: true },
    },
  });
  return { fake, tools: gauntlet.tools as Record<string, { tool: { description?: string; execute?: (i: unknown, o: never) => Promise<unknown> }; annotations: { mutates: boolean } }> };
}

const run = (id: string, op: string, extra: object = {}) => ({ body: { id, operationId: op, state: "succeeded", output: { n: 1 }, ...extra } });

test("one tool per allowlisted operation with sanitized names", async () => {
  const { fake, tools } = await setup();
  try {
    assert.deepEqual(Object.keys(tools).sort(), ["gauntlet_auth_login", "gauntlet_customers_create_with_overdue_invoice", "gauntlet_customers_list", "gauntlet_customers_purge"]);
    const d = tools["gauntlet_customers_create_with_overdue_invoice"]!.tool.description;
    assert.equal(d, "Label customers.create-with-overdue-invoice: Makes a customer (impact: write)");
    assert.ok(tools["gauntlet_customers_purge"]!.tool.description!.endsWith(" Not safe to repeat: every call mutates again."));
    assert.ok(!tools["gauntlet_customers_list"]!.tool.description!.includes("Not safe"));
  } finally {
    await fake.close();
  }
});

test("mutates follows impact and every tool is a defined tool", async () => {
  const { fake, tools } = await setup();
  try {
    assert.equal(tools["gauntlet_customers_list"]!.annotations.mutates, false);
    assert.equal(tools["gauntlet_customers_create_with_overdue_invoice"]!.annotations.mutates, true);
    assert.equal(tools["gauntlet_customers_purge"]!.annotations.mutates, true);
    for (const t of Object.values(tools)) assert.ok(t.tool.execute && typeof t.annotations.mutates === "boolean"); // isDefinedTool was removed from e2e/agent
  } finally {
    await fake.close();
  }
});

test("execute returns output on success", async () => {
  const { fake, tools } = await setup({ "POST /api/v1/targets/shop/operations/customers.list/runs": () => run("r1", "customers.list") });
  try {
    assert.deepEqual(await tools["gauntlet_customers_list"]!.tool.execute!({}, {} as never), { ok: true, output: { n: 1 } });
  } finally {
    await fake.close();
  }
});

test("returns ok:false with runId on failure instead of throwing", async () => {
  const { fake, tools } = await setup({
    "POST /api/v1/targets/shop/operations/customers.create-with-overdue-invoice/runs": () => run("r9", "customers.create-with-overdue-invoice", { state: "failed" }),
  });
  try {
    const r = (await tools["gauntlet_customers_create_with_overdue_invoice"]!.tool.execute!({}, {} as never)) as { ok: boolean; error: string; runId: string };
    assert.equal(r.ok, false);
    assert.equal(r.runId, "r9");
    assert.match(r.error, /Do not call again/);
  } finally {
    await fake.close();
  }
});

test("a read-impact launch tool is marked as mutating so a spent sign-in URL is not replayed", async () => {
  const fake = await startFakeControlPlane({
    "GET /api/v1/targets": () => ({ body: { targets: [{ id: "shop", manifest: { profiles: ["gauntlet-session-launch@1"] } }] } }),
    "GET /api/v1/targets/shop/operations/auth.peek": () => ({ body: def("auth.peek", "read") }),
  });
  try {
    const g = await connectGauntlet({ baseUrl: fake.url, token: TOKEN, target: "shop", operations: { "auth.peek": { launch: true } } });
    assert.equal((g.tools["gauntlet_auth_peek"] as unknown as { annotations: { mutates: boolean } }).annotations.mutates, true);
  } finally {
    await fake.close();
  }
});

test("launch tool returns signInUrl and instruction; token never appears", async () => {
  const { fake, tools } = await setup({
    "POST /api/v1/targets/shop/operations/auth.login/runs": () => run("r2", "auth.login", { artifacts: [{ id: "a1", kind: "browser-launch" }] }),
    "POST /api/v1/targets/shop/runs/r2/artifacts/a1/launch": () => ({ body: { url: URL_SECRET, expiresAt: "2030-01-01T00:00:00Z", singleUse: true } }),
  });
  try {
    const r = await tools["gauntlet_auth_login"]!.tool.execute!({}, {} as never);
    assert.deepEqual(r, { ok: true, output: { n: 1 }, signInUrl: URL_SECRET, instruction: "Open signInUrl now in the app to sign in. It works once." });
    assert.ok(!JSON.stringify(r).includes(TOKEN));
    const failed = await tools["gauntlet_customers_list"]!.tool.execute!({}, {} as never);
    assert.ok(!JSON.stringify(failed).includes(TOKEN));
  } finally {
    await fake.close();
  }
});
