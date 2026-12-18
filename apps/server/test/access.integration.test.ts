import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { computeRevision, type JsonObject } from "@8lines/gauntlet-protocol";
import { createApp } from "../src/app.js";
import { createApiToken } from "../src/auth/api-tokens.js";
import { authConfiguration, type PasswordAuthConfiguration } from "../src/auth/config.js";
import { authSecret } from "./support/auth.js";
import { serverEnvironment } from "./support/environment.js";
import { createFakeAdapter, createHappyOperation, fakeTarget, validCreateRunRequest } from "./support/fake-adapter.js";

const tokens = {
  full: createApiToken(),
  readOnly: createApiToken(),
  readImpact: createApiToken(),
  writeImpact: createApiToken(),
  otherTarget: createApiToken(),
  otherOperation: createApiToken(),
} as const;
const scopes: Readonly<Record<keyof typeof tokens, Record<string, unknown> | undefined>> = {
  full: undefined,
  readOnly: { readOnly: true },
  readImpact: { maxImpact: "read" },
  writeImpact: { targets: ["ac*"], operations: ["application-*"], maxImpact: "write" },
  otherTarget: { targets: ["billing-*"] },
  otherOperation: { operations: ["seed-*"] },
};

const operationId = createHappyOperation().id;
const base = `/api/v1/targets/${fakeTarget.id}`;
const runsUrl = `${base}/operations/${operationId}/runs`;

function auth() {
  const configuration = authConfiguration({
    mode: "password",
    publicUrl: "http://gauntlet.test",
    password: { shared: { hash: "scrypt$16384$8$1$AQEBAQEBAQEBAQEBAQEBAQ$AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI" } },
    tokens: Object.entries(tokens).map(([name, { hash }]) => ({
      name, hash, ...(scopes[name as keyof typeof tokens] === undefined ? {} : { scope: scopes[name as keyof typeof tokens] }),
    })),
  }) as PasswordAuthConfiguration;
  return { configuration, secret: authSecret };
}

async function setup(t: TestContext) {
  const fake = createFakeAdapter();
  const app = await createApp({
    environment: serverEnvironment, targets: [fakeTarget], fetch: fake.fetch,
    mcp: { enabled: true }, auth: auth(), clock: () => new Date("2026-08-29T12:00:00Z"),
  });
  t.after(() => app.close());
  const as = (token: keyof typeof tokens) => ({ authorization: `Bearer ${tokens[token].token}` });
  const adapterCalls = (method: string, suffix: string) =>
    fake.calls.filter((call) => call.method === method && call.pathname.endsWith(suffix)).length;
  return { app, fake, as, adapterCalls };
}

function assertDenied(response: { statusCode: number; headers: Record<string, unknown>; json(): any }, label: string) {
  assert.equal(response.statusCode, 403, label);
  assert.match(String(response.headers["content-type"]), /^application\/problem\+json/, label);
  assert.deepEqual(response.json(), { type: "urn:gauntlet:problem:access-denied", title: "Access denied", status: 403 }, label);
}

test("an unscoped token keeps full access", async (t) => {
  const { app, as } = await setup(t);
  const targets = await app.inject({ method: "GET", url: "/api/v1/targets", headers: as("full") });
  assert.equal(targets.json().targets[0].manifest.operations.length, 1);
  const created = await app.inject({ method: "POST", url: runsUrl, headers: as("full"), payload: validCreateRunRequest });
  assert.equal(created.statusCode, 202);
});

test("a token scoped to other targets sees no targets and reaches none", async (t) => {
  const { app, as, fake } = await setup(t);
  const targets = await app.inject({ method: "GET", url: "/api/v1/targets", headers: as("otherTarget") });
  assert.deepEqual(targets.json(), { targets: [] });
  const before = fake.calls.length;
  for (const [method, url, payload] of [
    ["GET", `${base}/operations/${operationId}`, undefined],
    ["POST", runsUrl, validCreateRunRequest],
    ["GET", `${base}/runs/run-1`, undefined],
    ["POST", `${base}/runs/run-1/cancel`, undefined],
    ["GET", `${base}/runs/run-1/events`, undefined],
    ["POST", `${base}/data-sources/application-catalog/query`, {}],
    ["POST", `${base}/data-sources/application-catalog/resolve`, { values: [] }],
    ["POST", `${base}/runs/run-1/artifacts/launch-1/launch`, undefined],
    ["GET", `${base}/pins`, undefined],
    ["PUT", `${base}/pins/${operationId}`, undefined],
  ] as const) {
    const response = await app.inject({ method, url, headers: as("otherTarget"), ...(payload === undefined ? {} : { payload }) });
    assertDenied(response, `${method} ${url}`);
  }
  assert.equal(fake.calls.length, before, "denied requests must not reach the adapter");
});

test("operations outside the scope are hidden from the catalog and refused", async (t) => {
  const { app, as, adapterCalls } = await setup(t);
  const targets = await app.inject({ method: "GET", url: "/api/v1/targets", headers: as("otherOperation") });
  const manifest = targets.json().targets[0].manifest;
  assert.deepEqual(manifest.operations, []);
  assert.equal(manifest.manifestRevision, computeRevision(manifest as JsonObject, "manifestRevision"));
  assertDenied(await app.inject({ method: "GET", url: `${base}/operations/${operationId}`, headers: as("otherOperation") }), "get");
  assertDenied(await app.inject({ method: "POST", url: runsUrl, headers: as("otherOperation"), payload: validCreateRunRequest }), "create");
  assert.equal(adapterCalls("POST", "/runs"), 0);

  // A run of an out-of-scope operation, started by someone else, stays out of reach.
  assert.equal((await app.inject({ method: "POST", url: runsUrl, headers: as("full"), payload: validCreateRunRequest })).statusCode, 202);
  assertDenied(await app.inject({ method: "GET", url: `${base}/runs/run-1`, headers: as("otherOperation") }), "get run");
  assertDenied(await app.inject({ method: "POST", url: `${base}/runs/run-1/cancel`, headers: as("otherOperation") }), "cancel");
  assert.equal(adapterCalls("POST", "/cancel"), 0);
  const unknown = await app.inject({ method: "GET", url: `${base}/runs/run-2`, headers: as("otherOperation") });
  assert.equal(unknown.json().type, "urn:gauntlet:problem:run-not-found");
});

test("maxImpact allows reading a definition but refuses runs above it", async (t) => {
  const { app, as, adapterCalls } = await setup(t);
  const definition = await app.inject({ method: "GET", url: `${base}/operations/${operationId}`, headers: as("readImpact") });
  assert.equal(definition.statusCode, 200);
  assert.equal(definition.json().execution.impact, "write");
  assertDenied(await app.inject({ method: "POST", url: runsUrl, headers: as("readImpact"), payload: validCreateRunRequest }), "create");
  assert.equal(adapterCalls("POST", "/runs"), 0);

  const created = await app.inject({ method: "POST", url: runsUrl, headers: as("writeImpact"), payload: validCreateRunRequest });
  assert.equal(created.statusCode, 202);
  assert.equal(created.json().id, "run-1");
  assert.equal((await app.inject({ method: "GET", url: `${base}/runs/run-1`, headers: as("readImpact") })).statusCode, 200);
  assertDenied(await app.inject({ method: "POST", url: `${base}/runs/run-1/cancel`, headers: as("readImpact") }), "cancel");
  assert.equal((await app.inject({ method: "POST", url: `${base}/runs/run-1/cancel`, headers: as("writeImpact") })).statusCode, 202);
});

test("maxImpact refuses a request whose revision is not the definition it checked", async (t) => {
  const { app, as, adapterCalls } = await setup(t);
  const stale = await app.inject({
    method: "POST", url: runsUrl, headers: as("writeImpact"),
    payload: { ...validCreateRunRequest, operationRevision: `sha256:${"0".repeat(64)}` },
  });
  assert.equal(stale.json().type, "urn:gauntlet:problem:stale-operation-revision");
  assert.equal(adapterCalls("POST", "/runs"), 0);
});

test("a read-only token sees the catalog and run status but changes nothing", async (t) => {
  const { app, as, fake } = await setup(t);
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/targets", headers: as("readOnly") })).json().targets[0].manifest.operations.length, 1);
  assert.equal((await app.inject({ method: "GET", url: `${base}/operations/${operationId}`, headers: as("readOnly") })).statusCode, 200);
  assert.equal((await app.inject({ method: "POST", url: runsUrl, headers: as("full"), payload: validCreateRunRequest })).statusCode, 202);
  assert.equal((await app.inject({ method: "GET", url: `${base}/runs/run-1`, headers: as("readOnly") })).statusCode, 200);
  assert.equal((await app.inject({ method: "GET", url: `${base}/runs/run-1/events`, headers: as("readOnly") })).statusCode, 200);
  const before = fake.calls.length;
  for (const [url, payload] of [
    [runsUrl, validCreateRunRequest],
    [`${base}/runs/run-1/cancel`, undefined],
    [`${base}/runs/run-1/artifacts/launch-1/launch`, undefined],
    [`${base}/data-sources/application-catalog/query`, {}],
    [`${base}/data-sources/application-catalog/resolve`, { values: [] }],
  ] as const) {
    assertDenied(await app.inject({ method: "POST", url, headers: as("readOnly"), ...(payload === undefined ? {} : { payload }) }), url);
  }
  const form = new FormData();
  form.set("file", new Blob(["fixture"], { type: "text/plain" }), "fixture.txt");
  const encoded = new Request("http://gauntlet.invalid", { method: "POST", body: form });
  assertDenied(await app.inject({
    method: "POST", url: `${base}/uploads`,
    headers: { ...as("readOnly"), "content-type": encoded.headers.get("content-type")! },
    payload: Buffer.from(await encoded.arrayBuffer()),
  }), "upload");
  assert.equal(fake.calls.length, before, "denied requests must not reach the adapter");
});

test("the run history lists only runs inside a token's scope", async (t) => {
  const { app, as } = await setup(t);
  assert.equal((await app.inject({ method: "POST", url: runsUrl, headers: as("full"), payload: validCreateRunRequest })).statusCode, 202);
  const listed = (token: keyof typeof tokens) => app.inject({ method: "GET", url: "/api/v1/runs", headers: as(token) });
  const full = await listed("full");
  assert.equal(full.statusCode, 200);
  assert.equal(full.json().runs.length, 1);
  assert.equal((await listed("readOnly")).json().runs.length, 1, "read-only tokens may read history");
  assert.deepEqual((await listed("otherTarget")).json().runs, []);
  assert.deepEqual((await listed("otherOperation")).json().runs, []);
});

test("MCP enforces the same scope as the REST API", async (t) => {
  const { app, adapterCalls } = await setup(t);
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  const connect = async (token: keyof typeof tokens) => {
    const client = new Client({ name: "gauntlet-access-test", version: "1.0.0" });
    t.after(() => client.close());
    await client.connect(new StreamableHTTPClientTransport(new URL(`${address}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${tokens[token].token}` } },
    }));
    return async (name: string, args: Record<string, unknown> = {}) => {
      const response = await client.callTool({ name: `gauntlet_${name}`, arguments: args });
      return { error: response.isError === true, data: (response.structuredContent as { data: any }).data };
    };
  };
  const operationArgs = { targetId: fakeTarget.id, operationId };
  const runArgs = { targetId: fakeTarget.id, runId: "run-1" };
  const denied = { problem: { type: "urn:gauntlet:problem:access-denied", title: "Access denied", status: 403 } };

  const other = await connect("otherTarget");
  assert.deepEqual((await other("list_targets")).data, { targets: [] });
  assert.deepEqual(await other("get_operation", operationArgs), { error: true, data: denied });

  const readOnly = await connect("readOnly");
  assert.equal((await readOnly("list_targets")).data.targets.length, 1);
  assert.equal((await readOnly("get_operation", operationArgs)).error, false);
  assert.deepEqual(await readOnly("create_run", { ...operationArgs, request: validCreateRunRequest }), { error: true, data: denied });
  assert.deepEqual(await readOnly("create_upload", { targetId: fakeTarget.id, name: "a.txt", mediaType: "text/plain", base64: "YQ==" }), { error: true, data: denied });
  assert.deepEqual(await readOnly("query_data_source", { targetId: fakeTarget.id, dataSourceId: "application-catalog", request: {} }), { error: true, data: denied });

  const readImpact = await connect("readImpact");
  assert.deepEqual(await readImpact("create_run", { ...operationArgs, request: validCreateRunRequest }), { error: true, data: denied });
  assert.equal(adapterCalls("POST", "/runs"), 0);

  const writeImpact = await connect("writeImpact");
  assert.equal((await writeImpact("create_run", { ...operationArgs, request: validCreateRunRequest })).data.state, "queued");
  assert.equal((await readOnly("get_run", runArgs)).data.id, "run-1");
  assert.deepEqual(await readOnly("cancel_run", runArgs), { error: true, data: denied });
  assert.deepEqual(await readImpact("cancel_run", runArgs), { error: true, data: denied });
  assert.deepEqual(await readOnly("create_session_launch", { ...runArgs, artifactId: "launch-1" }), { error: true, data: denied });
  assert.equal(adapterCalls("POST", "/cancel"), 0);
  assert.equal((await writeImpact("cancel_run", runArgs)).data.state, "cancelled");
});
