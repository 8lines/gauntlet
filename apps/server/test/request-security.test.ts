import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createApp, DASHBOARD_CONTENT_SECURITY_POLICY, type CreateAppOptions } from "../src/app.js";
import { allowedHostsConfiguration } from "../src/main.js";
import { parseAllowedHosts } from "../src/request-security.js";
import { passwordAuth, sessionToken } from "./support/auth.js";
import { serverEnvironment } from "./support/environment.js";
import { createFakeAdapter, fakeTarget, validCreateRunRequest } from "./support/fake-adapter.js";

type App = Awaited<ReturnType<typeof createApp>>;

const runsUrl = "/api/v1/targets/acme/operations/application-access-review/runs";

async function setup(t: TestContext, options: Partial<CreateAppOptions> = {}): Promise<App> {
  const app = await createApp({
    environment: serverEnvironment,
    targets: [{ ...fakeTarget, widget: { origins: ["https://shop.dev.example"] } }],
    fetch: createFakeAdapter().fetch,
    ...options,
  });
  t.after(() => app.close());
  return app;
}

function post(app: App, url: string, headers: Record<string, string>, payload = "{}") {
  return app.inject({ method: "POST", url, headers: { "content-type": "text/plain", ...headers }, payload });
}

// ---------------------------------------------------------------------------------------------
// Cross-site requests

test("with authentication off, a cross-site page cannot mutate through the API", async (t) => {
  const app = await setup(t);
  const rejected = [
    { origin: "http://evil.test" },
    { origin: "http://localhost:3000" },
    { origin: "https://localhost" },
    { origin: "null" },
    { "sec-fetch-site": "cross-site" },
    { "sec-fetch-site": "cross-site", origin: "http://localhost" },
  ];
  for (const headers of rejected) {
    for (const [method, url] of [
      ["POST", runsUrl],
      ["POST", "/api/v1/targets/acme/runs/run-1/cancel"],
      ["POST", "/api/v1/targets/acme/uploads"],
      ["PUT", "/api/v1/targets/acme/pins/application-access-review"],
      ["DELETE", "/api/v1/targets/acme/pins/application-access-review"],
      ["PATCH", "/api/v1/targets"],
    ] as const) {
      const response = await app.inject({ method, url, headers: { "content-type": "text/plain", ...headers }, payload: "{}" });
      assert.equal(response.statusCode, 403, `${method} ${url} ${JSON.stringify(headers)}`);
      assert.equal(response.json().type, "urn:gauntlet:problem:cross-site-request");
      assert.match(String(response.headers["content-type"]), /^application\/problem\+json/);
    }
  }
  const form = await app.inject({
    method: "POST",
    url: "/api/v1/targets/acme/uploads",
    headers: { "content-type": "multipart/form-data; boundary=x", origin: "http://evil.test" },
    payload: "--x--\r\n",
  });
  assert.equal(form.statusCode, 403);
});

test("same-origin, non-browser and safe requests are unaffected", async (t) => {
  const app = await setup(t);
  // `inject` sends `Host: localhost:80`.
  for (const headers of [
    {},
    { origin: "http://localhost" },
    { origin: "http://localhost:80" },
    { origin: "http://LOCALHOST" },
    { "sec-fetch-site": "same-origin", origin: "http://localhost" },
    { "sec-fetch-site": "same-site" },
    { "sec-fetch-site": "none" },
  ]) {
    const response = await app.inject({ method: "POST", url: runsUrl, headers, payload: validCreateRunRequest });
    assert.notEqual(response.statusCode, 403, JSON.stringify(headers));
  }
  const behindProxy = await app.inject({
    method: "POST",
    url: runsUrl,
    headers: { host: "gauntlet.example.test", origin: "https://gauntlet.example.test" },
    payload: validCreateRunRequest,
  });
  assert.notEqual(behindProxy.statusCode, 403);
  const safe = await app.inject({ method: "GET", url: "/api/v1/targets", headers: { origin: "http://evil.test", "sec-fetch-site": "cross-site" } });
  assert.equal(safe.statusCode, 200);
  // A browser only sends a cross-site Authorization header after a CORS preflight Gauntlet never grants.
  const bearer = await app.inject({ method: "POST", url: runsUrl, headers: { origin: "http://evil.test", authorization: "Bearer x" }, payload: validCreateRunRequest });
  assert.notEqual(bearer.statusCode, 403);
  // Outside /api and /mcp nothing changes: unmatched routes stay 404.
  assert.equal((await post(app, "/widget/", { origin: "http://evil.test" })).statusCode, 404);
});

test("with authentication on, the public URL origin is accepted even when a proxy rewrites Host", async (t) => {
  const auth = passwordAuth();
  const token = await sessionToken(auth);
  const app = await setup(t, { auth });
  const create = (headers: Record<string, string>) => app.inject({
    method: "POST",
    url: runsUrl,
    headers: { host: "gauntlet-server:8080", cookie: `gauntlet_session=${token}`, ...headers },
    payload: validCreateRunRequest,
  });
  assert.notEqual((await create({ origin: "http://gauntlet.test" })).statusCode, 403);
  assert.equal((await create({ origin: "http://evil.test" })).statusCode, 403);
  assert.equal((await create({ origin: "http://gauntlet.test", "sec-fetch-site": "cross-site" })).statusCode, 403);
  const login = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    headers: { origin: "http://evil.test" },
    payload: { password: "anything", surface: "dashboard" },
  });
  assert.equal(login.statusCode, 403);
});

test("MCP keeps its own origin allow-list", async (t) => {
  const app = await setup(t, { mcp: { enabled: true, allowedOrigins: ["https://trusted.example"] } });
  const headers = { accept: "application/json, text/event-stream", "content-type": "application/json" };
  const payload = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } };
  const trusted = await app.inject({ method: "POST", url: "/mcp", headers: { ...headers, origin: "https://trusted.example", "sec-fetch-site": "cross-site" }, payload });
  assert.equal(trusted.statusCode, 200, trusted.body);
  const none = await app.inject({ method: "POST", url: "/mcp", headers, payload });
  assert.equal(none.statusCode, 200);
  for (const extra of [{ origin: "https://evil.example" }, { "sec-fetch-site": "cross-site" }]) {
    const denied = await app.inject({ method: "POST", url: "/mcp", headers: { ...headers, ...extra }, payload });
    assert.equal(denied.statusCode, 403, JSON.stringify(extra));
    assert.equal(denied.json().jsonrpc, "2.0");
  }
});

// ---------------------------------------------------------------------------------------------
// Allowed hosts

test("allowed hosts parse case-insensitively and fail closed", () => {
  assert.equal(parseAllowedHosts(undefined), undefined);
  assert.equal(parseAllowedHosts(""), undefined);
  assert.equal(parseAllowedHosts("  "), undefined);
  assert.deepEqual(parseAllowedHosts(" Gauntlet.Example.TEST , gauntlet.internal:8080,10.0.0.5,[FD00::1]:8443,gauntlet_server "), [
    "gauntlet.example.test",
    "gauntlet.internal:8080",
    "10.0.0.5",
    "[fd00::1]:8443",
    "gauntlet_server",
  ]);
  for (const value of [
    "*", "*.example.test", "http://gauntlet.test", "gauntlet.test/", "gauntlet.test:0", "gauntlet.test:65536",
    "gauntlet.test:", "gauntlet.test:08080", "a..test", ".test", "a.test,,b.test", "a.test,", "[::1", "[zz::1]",
    "user@a.test", "a test", "-a.test", "a.test:80:80", "a.test?x",
  ]) {
    assert.throws(() => parseAllowedHosts(value), /Invalid allowed hosts configuration/, value);
  }
  assert.deepEqual(allowedHostsConfiguration({ GAUNTLET_ALLOWED_HOSTS: "a.test" }), ["a.test"]);
  assert.equal(allowedHostsConfiguration({}), undefined);
  assert.throws(() => allowedHostsConfiguration({ GAUNTLET_ALLOWED_HOSTS: "private*value" }), (error: Error) =>
    error.message === "Invalid allowed hosts configuration" && !error.message.includes("private"));
});

test("with allowed hosts set, other Host headers are refused except on the probes", async (t) => {
  const app = await setup(t, { allowedHosts: ["gauntlet.example.test", "gauntlet.internal:8080"] });
  const get = (url: string, host: string) => app.inject({ method: "GET", url, headers: { host } });
  for (const host of ["evil.test", "gauntlet.example.test.evil.test", "gauntlet.internal:9090", "gauntlet.internal"]) {
    const response = await get("/api/v1/targets", host);
    assert.equal(response.statusCode, 421, host);
    assert.equal(response.json().type, "urn:gauntlet:problem:host-not-allowed");
    assert.equal(response.json().title, "Host not allowed");
    assert.equal(response.body.includes("evil"), false);
    assert.equal((await get("/", host)).statusCode, 421);
    assert.equal((await get("/health", host)).statusCode, 200, host);
    assert.equal((await get("/ready", host)).statusCode, 200, host);
  }
  for (const host of [
    "gauntlet.example.test", "GAUNTLET.EXAMPLE.TEST:8443", "gauntlet.example.test.", "gauntlet.internal:8080",
    "localhost", "localhost:8080", "127.0.0.1:1234", "[::1]:8080", "[::1]",
  ]) {
    assert.equal((await get("/api/v1/targets", host)).statusCode, 200, host);
  }
});

test("the authentication public URL host is allowed automatically", async (t) => {
  const app = await setup(t, { allowedHosts: ["other.example.test"], auth: passwordAuth({ publicUrl: "https://gauntlet.example.test:8443" }) });
  const session = (host: string) => app.inject({ method: "GET", url: "/api/v1/auth/session", headers: { host } });
  assert.equal((await session("gauntlet.example.test:8443")).statusCode, 200);
  assert.equal((await session("other.example.test")).statusCode, 200);
  assert.equal((await session("gauntlet.example.test:9999")).statusCode, 421);
});

test("without allowed hosts any Host is accepted", async (t) => {
  const app = await setup(t);
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/targets", headers: { host: "evil.test" } })).statusCode, 200);
});

test("createApp refuses malformed allowed hosts", async () => {
  await assert.rejects(createApp({ environment: serverEnvironment, targets: [], allowedHosts: ["*"] }), /Invalid allowed hosts configuration/);
});

// ---------------------------------------------------------------------------------------------
// Security headers

async function frontEnd(t: TestContext): Promise<{ dashboard: string; widget: string }> {
  const root = await mkdtemp(join(tmpdir(), "gauntlet-security-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dashboard = join(root, "dashboard");
  const widget = join(root, "widget");
  await mkdir(join(dashboard, "assets"), { recursive: true });
  await mkdir(join(widget, "assets"), { recursive: true });
  await writeFile(join(dashboard, "index.html"), "<!doctype html><html><head></head><body></body></html>");
  await writeFile(join(dashboard, "assets", "index-AbCdEfGh12.js"), "export {};");
  await writeFile(join(widget, "index.html"), "<!doctype html><html><head></head><body></body></html>");
  await writeFile(join(widget, "loader.js"), "export {};");
  return { dashboard, widget };
}

test("every response carries nosniff and no-referrer", async (t) => {
  const { dashboard, widget } = await frontEnd(t);
  const app = await setup(t, { dashboardDir: dashboard, widget: { enabled: true, dir: widget }, mcp: { enabled: true }, allowedHosts: ["gauntlet.example.test"] });
  const responses = [
    await app.inject({ method: "GET", url: "/health" }),
    await app.inject({ method: "GET", url: "/api/v1/targets" }),
    await app.inject({ method: "GET", url: "/api/v1/nope" }),
    await app.inject({ method: "GET", url: "/" }),
    await app.inject({ method: "GET", url: "/assets/index-AbCdEfGh12.js" }),
    await app.inject({ method: "GET", url: "/widget/" }),
    await app.inject({ method: "GET", url: "/widget/loader.js" }),
    await app.inject({ method: "GET", url: "/api/v1/targets", headers: { host: "evil.test" } }),
    await post(app, runsUrl, { origin: "http://evil.test" }),
    await app.inject({ method: "GET", url: "/mcp" }),
    await app.inject({ method: "GET", url: "/%E0%A4%A" }),
  ];
  for (const response of responses) {
    assert.equal(response.headers["x-content-type-options"], "nosniff", response.body);
    assert.equal(response.headers["referrer-policy"], "no-referrer", response.body);
  }
});

test("dashboard and widget HTML send a restrictive content security policy", async (t) => {
  const { dashboard, widget } = await frontEnd(t);
  const app = await setup(t, { dashboardDir: dashboard, widget: { enabled: true, dir: widget } });
  assert.equal(
    DASHBOARD_CONTENT_SECURITY_POLICY,
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; "
      + "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  );
  for (const url of ["/", "/index.html", "/targets/acme"]) {
    const response = await app.inject({ method: "GET", url, headers: { accept: "text/html" } });
    assert.equal(response.headers["content-security-policy"], DASHBOARD_CONTENT_SECURITY_POLICY, url);
  }
  const panel = await app.inject({ method: "GET", url: "/widget/" });
  assert.equal(
    panel.headers["content-security-policy"],
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; "
      + "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors https://shop.dev.example",
  );
});

// ---------------------------------------------------------------------------------------------
// Request timeout

test("the default request timeout is two minutes", async (t) => {
  const app = await setup(t);
  assert.equal(app.initialConfig.requestTimeout, 120_000);
});

async function rawResponse(port: number, request: string, timeoutMs: number): Promise<{ text: string; elapsed: number }> {
  const started = Date.now();
  return await new Promise((resolve, reject) => {
    const socket = connect({ host: "127.0.0.1", port });
    const chunks: Buffer[] = [];
    socket.setTimeout(timeoutMs, () => socket.destroy(new Error("raw request timed out")));
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.on("error", reject);
    socket.on("close", () => resolve({ text: Buffer.concat(chunks).toString("utf8"), elapsed: Date.now() - started }));
    socket.write(request);
  });
}

test("a slow request body is cut off while a long event stream keeps streaming", async (t) => {
  const encoder = new TextEncoder();
  const fake = createFakeAdapter({
    responseFor: (call) => {
      if (!call.pathname.endsWith("/events")) return undefined;
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          await new Promise((resolve) => setTimeout(resolve, 1_200));
          controller.enqueue(encoder.encode(": keep-alive\n\n"));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
    },
  });
  const app = await createApp({
    environment: serverEnvironment,
    targets: [fakeTarget],
    fetch: fake.fetch,
    requestTimeout: 300,
  });
  t.after(() => app.close());
  await app.listen({ host: "127.0.0.1", port: 0 });
  const port = (app.server.address() as { port: number }).port;

  const slow = await rawResponse(port, [
    `POST ${runsUrl} HTTP/1.1`,
    "host: 127.0.0.1",
    "content-type: application/json",
    "content-length: 1000",
    "",
    "partial",
  ].join("\r\n"), 10_000);
  assert.match(slow.text, /^HTTP\/1\.1 408 /);
  assert.ok(slow.elapsed < 5_000, String(slow.elapsed));

  const created = await app.inject({ method: "POST", url: runsUrl, payload: validCreateRunRequest });
  assert.ok(created.statusCode < 300, created.body);
  const started = Date.now();
  const events = await fetch(`http://127.0.0.1:${port}/api/v1/targets/acme/runs/run-1/events`);
  assert.equal(events.status, 200);
  await events.text();
  assert.ok(Date.now() - started >= 1_000, "the stream outlived the request timeout");
});
