import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { Run } from "@8lines/gauntlet-protocol";
import { createApp, type CreateAppOptions } from "../src/app.js";
import {
  createRunNotifier,
  notificationsConfiguration,
  resolveWebhooks,
  webhookSignature,
  type RunNotifierTiming,
  type Webhook,
} from "../src/notifications.js";
import {
  createFakeAdapter,
  createHappyOperation,
  createQueuedRun,
  fakeTarget,
  validCreateRunRequest,
} from "./support/fake-adapter.js";
import { serverEnvironment } from "./support/environment.js";

const SECRET = "s".repeat(32);
const FAST: RunNotifierTiming = {
  deliveryTimeoutMs: 500,
  retryDelaysMs: [10, 10],
  watchDelaysMs: [20],
  maxWatchMs: 60_000,
  maxWatchedRuns: 8,
};
const operation = createHappyOperation();
const queued = createQueuedRun(operation);
const succeeded = {
  ...queued,
  sequence: 1,
  state: "succeeded",
  updatedAt: "2026-08-29T12:00:01Z",
  completedAt: "2026-08-29T12:00:01Z",
  output: { reviewed: 3, notified: true },
} as Run;
const createUrl = `/api/v1/targets/acme/operations/${operation.id}/runs`;

interface Delivery {
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
  readonly json: any;
}

/** A local HTTP receiver answering with the given statuses in turn, then 204. */
async function receiver(t: TestContext, statuses: readonly number[] = []) {
  const deliveries: Delivery[] = [];
  const waiters: Array<() => void> = [];
  let index = 0;
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      deliveries.push({ headers: request.headers, body, json: JSON.parse(body) });
      response.statusCode = statuses[index++] ?? 204;
      response.end();
      waiters.splice(0).forEach((wake) => wake());
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const { port } = server.address() as AddressInfo;
  const until = async (count: number) => {
    const deadline = Date.now() + 3_000;
    while (deliveries.length < count) {
      assert.ok(Date.now() < deadline, `expected ${count} deliveries, got ${deliveries.length}`);
      await new Promise<void>((resolve) => { waiters.push(resolve); setTimeout(resolve, 50); });
    }
    return deliveries;
  };
  return { url: new URL(`http://127.0.0.1:${port}/hooks/secret-path-token`), deliveries, until };
}

function webhook(url: URL, overrides: Partial<Webhook> = {}): Webhook {
  return {
    id: "audit",
    urlEnv: "AUDIT_URL",
    secretEnv: "AUDIT_SECRET",
    secret: SECRET,
    format: "json",
    events: ["run.accepted", "run.succeeded", "run.failed", "run.cancelled", "run.timed_out"],
    url,
    ...overrides,
  };
}

async function app(t: TestContext, webhooks: readonly Webhook[], options: Partial<CreateAppOptions> = {}) {
  const fake = options.fetch === undefined ? createFakeAdapter({ polledRuns: [succeeded] }) : undefined;
  const instance = await createApp({
    environment: serverEnvironment,
    targets: [fakeTarget],
    clock: () => new Date("2026-08-29T12:00:00Z"),
    notifications: { webhooks, publicUrl: new URL("https://gauntlet.qa.example.test") },
    notificationTiming: FAST,
    basePath: "/tester",
    ...(fake === undefined ? {} : { fetch: fake.fetch }),
    ...options,
  });
  t.after(() => instance.close());
  return { instance, fake };
}

test("the notifications section is validated and secrets are read by name", () => {
  const parsed = notificationsConfiguration({
    publicUrl: "https://gauntlet.qa.example.test",
    webhooks: [
      { id: "audit", urlEnv: "AUDIT_URL", secretEnv: "AUDIT_SECRET", format: "json", events: ["run.failed"] },
      { id: "chat", urlEnv: "CHAT_URL", format: "slack", events: ["run.accepted"], targets: ["acme"], operations: ["reset"], minimumImpact: "destructive" },
    ],
  });
  assert.equal(parsed.publicUrl?.origin, "https://gauntlet.qa.example.test");
  assert.equal(parsed.webhooks.length, 2);
  assert.deepEqual(notificationsConfiguration(undefined).webhooks, []);
  const base = { id: "audit", urlEnv: "AUDIT_URL", secretEnv: "AUDIT_SECRET", format: "json", events: ["run.failed"] };
  for (const invalid of [
    { ...base, secretEnv: undefined },
    { ...base, url: "https://hooks.example.test" },
    { ...base, events: [] },
    { ...base, events: ["run.failed", "run.failed"] },
    { ...base, events: ["run.started"] },
    { ...base, format: "teams" },
    { ...base, urlEnv: "lower_case" },
    { ...base, minimumImpact: "high" },
    { ...base, targets: [] },
  ]) {
    const entry = Object.fromEntries(Object.entries(invalid).filter(([, value]) => value !== undefined));
    assert.throws(() => notificationsConfiguration({ webhooks: [entry] }), TypeError, JSON.stringify(invalid));
  }
  assert.throws(() => notificationsConfiguration({ webhooks: [base, base] }), TypeError);
  assert.throws(() => notificationsConfiguration({ webhooks: [], extra: true }), TypeError);

  const environment: Record<string, string> = { AUDIT_URL: "https://hooks.example.test/T000/secret-path", AUDIT_SECRET: SECRET };
  const resolved = resolveWebhooks(notificationsConfiguration({ webhooks: [base] }), (name) => environment[name]);
  assert.equal(resolved[0]!.url.href, environment.AUDIT_URL);
  assert.equal(resolved[0]!.secret, SECRET);
  for (const [variables, pattern] of [
    [{ AUDIT_SECRET: SECRET }, /AUDIT_URL is not set/],
    [{ AUDIT_URL: "ftp://hooks.example.test/secret-path", AUDIT_SECRET: SECRET }, /must use http or https/],
    [{ AUDIT_URL: "not a url", AUDIT_SECRET: SECRET }, /not a valid URL/],
    [{ AUDIT_URL: environment.AUDIT_URL!, AUDIT_SECRET: "short" }, /AUDIT_SECRET must hold at least 32/],
  ] as const) {
    assert.throws(
      () => resolveWebhooks(notificationsConfiguration({ webhooks: [base] }), (name) => (variables as Record<string, string>)[name]),
      (error: Error) => pattern.test(error.message) && !error.message.includes("secret-path") && !error.message.includes(SECRET),
    );
  }
});

test("a dashboard run sends signed accepted and terminal JSON events without input values", async (t) => {
  const hook = await receiver(t);
  const { instance } = await app(t, [webhook(hook.url)]);
  const created = await instance.inject({ method: "POST", url: `/tester${createUrl}`, payload: validCreateRunRequest });
  assert.equal(created.statusCode, 202);
  const polled = await instance.inject({ method: "GET", url: "/tester/api/v1/targets/acme/runs/run-1" });
  assert.equal(polled.json().state, "succeeded");

  const [accepted, done] = await hook.until(2);
  assert.equal(hook.deliveries.length, 2);
  for (const delivery of [accepted!, done!]) {
    const timestamp = delivery.headers["gauntlet-webhook-timestamp"] as string;
    assert.equal(delivery.headers["gauntlet-webhook-signature"], webhookSignature(SECRET, timestamp, delivery.body));
    assert.equal(delivery.headers["gauntlet-webhook-id"], delivery.json.id);
    assert.equal(delivery.headers["gauntlet-webhook-event"], delivery.json.event);
    assert.equal(delivery.headers["content-type"], "application/json");
    for (const secret of ["app-42", "write-only-secret", "Review quarterly access", "review-notes", "Operator", "reviewed"]) {
      assert.equal(delivery.body.includes(secret), false, `payload leaks ${secret}`);
    }
  }
  assert.deepEqual(accepted!.json, {
    version: 1,
    id: accepted!.json.id,
    event: "run.accepted",
    occurredAt: "2026-08-29T12:00:00Z",
    environment: { name: "gauntlet-dev", kind: "development" },
    target: { id: "acme" },
    operation: { id: operation.id, revision: operation.revision, label: operation.label, impact: "write" },
    run: {
      id: "run-1",
      state: "queued",
      createdAt: "2026-08-29T12:00:00Z",
      updatedAt: "2026-08-29T12:00:00Z",
      url: `https://gauntlet.qa.example.test/tester/t/acme/o/${operation.id}/r/run-1`,
    },
    principal: null,
  });
  assert.equal(done!.json.event, "run.succeeded");
  assert.equal(done!.json.run.completedAt, "2026-08-29T12:00:01Z");

  // Reading the terminal run again is not a new transition.
  await instance.inject({ method: "GET", url: "/tester/api/v1/targets/acme/runs/run-1" });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(hook.deliveries.length, 2);
});

test("filters select events, targets, operations and a minimum impact", async (t) => {
  const hook = await receiver(t);
  const { instance } = await app(t, [
    webhook(hook.url, { id: "terminal-only", events: ["run.succeeded"] }),
    webhook(hook.url, { id: "destructive-only", minimumImpact: "destructive" }),
    webhook(hook.url, { id: "other-target", targets: ["other"] }),
    webhook(hook.url, { id: "other-operation", operations: ["other-operation"] }),
    webhook(hook.url, { id: "write-and-up", events: ["run.accepted"], minimumImpact: "write", targets: ["acme"], operations: [operation.id] }),
  ]);
  await instance.inject({ method: "POST", url: `/tester${createUrl}`, payload: validCreateRunRequest });
  await instance.inject({ method: "GET", url: "/tester/api/v1/targets/acme/runs/run-1" });
  await hook.until(2);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(hook.deliveries.map(({ json }) => json.event).sort(), ["run.accepted", "run.succeeded"]);
});

test("Slack deliveries carry escaped text, the principal and a link to the run", async (t) => {
  const hook = await receiver(t);
  const notifier = createRunNotifier({
    environment: serverEnvironment,
    basePath: "",
    notifications: {
      publicUrl: new URL("https://gauntlet.qa.example.test"),
      webhooks: [webhook(hook.url, { id: "chat", format: "slack", events: ["run.failed"] })],
    },
    refresh: async () => undefined,
    timing: FAST,
  });
  t.after(() => notifier.close());
  const failed = {
    ...queued,
    sequence: 1,
    state: "failed",
    updatedAt: "2026-08-29T12:00:01Z",
    completedAt: "2026-08-29T12:00:01Z",
    problem: { type: "urn:gauntlet:problem:handler-failed", title: "Handler <failed> & stopped", status: 500, detail: "row 42 secret" },
  } as Run;
  notifier.observe({ targetId: "acme", definition: operation, previous: queued, run: failed, actor: { id: "user:anna", displayName: "Anna" } });
  const [delivery] = await hook.until(1);
  assert.deepEqual(Object.keys(delivery!.json), ["text"]);
  const text = delivery!.json.text as string;
  assert.match(text, /^:x: Run failed: \*Review application access\*/);
  assert.match(text, /by Anna/);
  assert.match(text, /Handler &lt;failed&gt; &amp; stopped/);
  assert.match(text, new RegExp(`<https://gauntlet\\.qa\\.example\\.test/t/acme/o/${operation.id}/r/run-1\\|Open run run-1>`));
  assert.equal(text.includes("row 42"), false);
});

test("deliveries retry server errors, stop on client errors and log without the URL path", async (t) => {
  const hook = await receiver(t, [500, 503, 204, 400]);
  const logs: string[] = [];
  const notifier = createRunNotifier({
    environment: serverEnvironment,
    basePath: "",
    notifications: { webhooks: [webhook(hook.url, { events: ["run.accepted"] })] },
    refresh: async () => undefined,
    log: (message) => logs.push(message),
    timing: FAST,
  });
  t.after(() => notifier.close());
  notifier.observe({ targetId: "acme", definition: operation, previous: undefined, run: { ...queued, state: "succeeded", completedAt: queued.updatedAt } as Run });
  await hook.until(3);
  assert.equal(new Set(hook.deliveries.map(({ json }) => json.id)).size, 1, "retries keep the delivery id");
  assert.equal(logs.length, 0);

  notifier.observe({ targetId: "acme", definition: operation, previous: undefined, run: { ...queued, id: "run-2" } });
  await hook.until(4);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(hook.deliveries.length, 4, "a 400 is not retried");
  assert.equal(logs.length, 1);
  assert.match(logs[0]!, /^Webhook audit \(127\.0\.0\.1:\d+\) failed to deliver run\.accepted for run run-2: HTTP 400$/);

  const unreachable = createRunNotifier({
    environment: serverEnvironment,
    basePath: "",
    notifications: { webhooks: [webhook(new URL("http://127.0.0.1:9/hooks/secret-path-token"), { events: ["run.accepted"] })] },
    refresh: async () => undefined,
    log: (message) => logs.push(message),
    timing: FAST,
  });
  t.after(() => unreachable.close());
  unreachable.observe({ targetId: "acme", definition: operation, previous: undefined, run: queued });
  const deadline = Date.now() + 3_000;
  while (logs.length < 2 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.match(logs[1]!, /network error$/);
  assert.equal(logs.some((message) => message.includes("secret-path")), false);
});

test("an unobserved run is read in the background until it ends, an observed one is not", async (t) => {
  const hook = await receiver(t);
  const { instance, fake } = await app(t, [webhook(hook.url, { events: ["run.succeeded"] })]);
  await instance.inject({ method: "POST", url: `/tester${createUrl}`, payload: validCreateRunRequest });
  const [delivery] = await hook.until(1);
  assert.equal(delivery!.json.event, "run.succeeded");
  const polls = () => fake!.calls.filter(({ method, pathname }) => method === "GET" && pathname.endsWith("/runs/run-1")).length;
  assert.equal(polls(), 1);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(polls(), 1, "a terminal run is no longer read");

  const refreshed: string[] = [];
  const notifier = createRunNotifier({
    environment: serverEnvironment,
    basePath: "",
    notifications: { webhooks: [webhook(hook.url, { events: ["run.failed"] })] },
    refresh: async (_target, runId) => { refreshed.push(runId); },
    timing: { ...FAST, watchDelaysMs: [60] },
  });
  t.after(() => notifier.close());
  notifier.observe({ targetId: "acme", definition: operation, previous: undefined, run: queued });
  for (let read = 0; read < 6; read += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    notifier.observe({ targetId: "acme", definition: operation, previous: queued, run: queued });
  }
  assert.deepEqual(refreshed, [], "a run callers keep reading is not read again");
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.ok(refreshed.length >= 1, "an abandoned run is read");
});

test("an MCP run notifies its acceptance and its cancellation", async (t) => {
  const hook = await receiver(t);
  const fake = createFakeAdapter();
  const { instance } = await app(t, [webhook(hook.url, { events: ["run.accepted", "run.cancelled"] })], {
    fetch: fake.fetch,
    mcp: { enabled: true },
    basePath: "",
  });
  const address = await instance.listen({ host: "127.0.0.1", port: 0 });
  const client = new Client({ name: "gauntlet-webhook-test", version: "1.0.0" });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(`${address}/mcp`)));
  const create = await client.callTool({
    name: "gauntlet_create_run",
    arguments: { targetId: "acme", operationId: operation.id, request: validCreateRunRequest },
  });
  assert.notEqual(create.isError, true);
  const cancel = await client.callTool({ name: "gauntlet_cancel_run", arguments: { targetId: "acme", runId: "run-1" } });
  assert.notEqual(cancel.isError, true);
  const deliveries = await hook.until(2);
  assert.deepEqual(deliveries.map(({ json }) => json.event).sort(), ["run.accepted", "run.cancelled"]);
  const cancelled = deliveries.find(({ json }) => json.event === "run.cancelled")!;
  assert.deepEqual(cancelled.json.run.problem, { type: "urn:gauntlet:problem:run-cancelled", title: "Run cancelled", status: 409 });
  assert.equal(cancelled.json.run.url, `https://gauntlet.qa.example.test/t/acme/o/${operation.id}/r/run-1`);
});
