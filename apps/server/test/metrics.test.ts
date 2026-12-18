import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { parse, stringify } from "yaml";
import type { Run } from "@8lines/gauntlet-protocol";
import { createApp } from "../src/app.js";
import { createConfiguredApp, metricsConfiguration } from "../src/main.js";
import { createServerMetrics, MAX_SERIES_PER_METRIC, METRICS_CONTENT_TYPE } from "../src/metrics.js";
import { metricsChecks } from "../src/preflight.js";
import { passwordAuth } from "./support/auth.js";
import {
  createFakeAdapter,
  createHappyOperation,
  createQueuedRun,
  fakeTarget,
  validCreateRunRequest,
} from "./support/fake-adapter.js";
import { serverEnvironment } from "./support/environment.js";

function sampleLines(text: string, name: string): string[] {
  return text.split("\n").filter((line) => line.startsWith(`${name}{`) || line.startsWith(`${name} `));
}

test("runs render as counters, an in-flight gauge and a cumulative duration histogram", async () => {
  const operation = createHappyOperation();
  const queued = createQueuedRun(operation);
  const succeeded: Run = {
    ...queued,
    sequence: 1,
    state: "succeeded",
    updatedAt: "2026-08-29T12:00:02Z",
    completedAt: "2026-08-29T12:00:02Z",
  };
  const metrics = createServerMetrics();

  metrics.runSaved("acme", undefined, queued);
  assert.deepEqual(sampleLines(await metrics.render(), "gauntlet_runs_in_flight"), ['gauntlet_runs_in_flight{target="acme"} 1']);

  metrics.runSaved("acme", queued, succeeded);
  metrics.runSaved("acme", succeeded, succeeded);
  const text = await metrics.render();
  const op = operation.id;
  assert.match(text, /^# HELP gauntlet_runs_created_total .+\n# TYPE gauntlet_runs_created_total counter\n/m);
  assert.deepEqual(sampleLines(text, "gauntlet_runs_created_total"), [`gauntlet_runs_created_total{target="acme",operation="${op}"} 1`]);
  assert.deepEqual(sampleLines(text, "gauntlet_runs_completed_total"), [
    `gauntlet_runs_completed_total{target="acme",operation="${op}",state="succeeded"} 1`,
  ]);
  assert.deepEqual(sampleLines(text, "gauntlet_runs_in_flight"), ['gauntlet_runs_in_flight{target="acme"} 0']);
  assert.match(text, /# TYPE gauntlet_run_duration_seconds histogram\n/);
  const buckets = text.split("\n").filter((line) => line.startsWith("gauntlet_run_duration_seconds_bucket"));
  assert.equal(buckets.length, 11);
  assert.ok(buckets.includes(`gauntlet_run_duration_seconds_bucket{target="acme",operation="${op}",le="1"} 0`));
  assert.ok(buckets.includes(`gauntlet_run_duration_seconds_bucket{target="acme",operation="${op}",le="5"} 1`));
  assert.ok(buckets.at(-1) === `gauntlet_run_duration_seconds_bucket{target="acme",operation="${op}",le="+Inf"} 1`);
  assert.deepEqual(sampleLines(text, "gauntlet_run_duration_seconds_sum"), [`gauntlet_run_duration_seconds_sum{target="acme",operation="${op}"} 2`]);
  assert.deepEqual(sampleLines(text, "gauntlet_run_duration_seconds_count"), [`gauntlet_run_duration_seconds_count{target="acme",operation="${op}"} 1`]);
  assert.ok(text.endsWith("\n"));
  // Every sample line is `name{labels} value` or `name value`.
  for (const line of text.split("\n").filter((entry) => entry !== "" && !entry.startsWith("#"))) {
    assert.match(line, /^[a-z_]+(\{[a-z_]+="(?:[^"\\\n]|\\["\\n])*"(,[a-z_]+="(?:[^"\\\n]|\\["\\n])*")*\})? -?[0-9.e+]+$/, line);
  }
});

test("label values are escaped and each metric stops growing at the series cap", async () => {
  const metrics = createServerMetrics();
  metrics.mcpToolCall("quote\"back\\slash\nline", "ok");
  for (let index = 0; index < MAX_SERIES_PER_METRIC + 50; index += 1) metrics.mcpToolCall(`tool_${index}`, "ok");
  const lines = sampleLines(await metrics.render(), "gauntlet_mcp_tool_calls_total");
  assert.equal(lines[0], 'gauntlet_mcp_tool_calls_total{tool="quote\\"back\\\\slash\\nline",outcome="ok"} 1');
  assert.equal(lines.length, MAX_SERIES_PER_METRIC);
});

test("target states render as a state set with unknown for targets never read", async () => {
  const metrics = createServerMetrics();
  metrics.setTargetSource(async () => [{ id: "acme", state: "offline" }, { id: "beta" }]);
  const lines = sampleLines(await metrics.render(), "gauntlet_target_state");
  assert.ok(lines.includes('gauntlet_target_state{target="acme",state="offline"} 1'));
  assert.ok(lines.includes('gauntlet_target_state{target="acme",state="online"} 0'));
  assert.ok(lines.includes('gauntlet_target_state{target="beta",state="unknown"} 1'));
  assert.equal(lines.length, 10);
});

test("an instrumented app counts route templates, run lifecycles and target state without ids or raw paths", async () => {
  const operation = createHappyOperation();
  const queued = createQueuedRun(operation);
  const succeeded: Run = {
    ...queued,
    sequence: 1,
    state: "succeeded",
    updatedAt: "2026-08-29T12:00:03Z",
    completedAt: "2026-08-29T12:00:03Z",
  };
  const fake = createFakeAdapter({ operation, createdRun: queued, polledRuns: [succeeded] });
  const metrics = createServerMetrics();
  const app = await createApp({ environment: serverEnvironment, targets: [fakeTarget], fetch: fake.fetch, metrics });
  try {
    assert.equal((await app.inject({
      method: "POST",
      url: `/api/v1/targets/acme/operations/${operation.id}/runs`,
      payload: validCreateRunRequest,
    })).statusCode, 202);
    assert.equal((await app.inject({ method: "GET", url: "/api/v1/targets/acme/runs/run-1" })).statusCode, 200);
    assert.equal((await app.inject({ method: "GET", url: "/no/such/path-8812" })).statusCode, 404);
    assert.equal((await app.inject({ method: "GET", url: "/metrics" })).statusCode, 404);

    const text = await metrics.render();
    assert.ok(sampleLines(text, "gauntlet_http_requests_total")
      .includes('gauntlet_http_requests_total{route="/api/v1/targets/:targetId/runs/:runId",status="200"} 1'), text);
    assert.ok(sampleLines(text, "gauntlet_http_requests_total").includes('gauntlet_http_requests_total{route="unmatched",status="404"} 2'));
    assert.ok(sampleLines(text, "gauntlet_runs_completed_total")
      .includes(`gauntlet_runs_completed_total{target="acme",operation="${operation.id}",state="succeeded"} 1`));
    assert.ok(sampleLines(text, "gauntlet_target_state").includes('gauntlet_target_state{target="acme",state="online"} 1'));
    assert.doesNotMatch(text, /run-1|path-8812/);
  } finally {
    await app.close();
  }
});

test("login failures are counted by reason", async () => {
  const metrics = createServerMetrics();
  const app = await createApp({
    environment: serverEnvironment,
    targets: [fakeTarget],
    fetch: createFakeAdapter().fetch,
    auth: passwordAuth(),
    metrics,
  });
  try {
    const response = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { password: "nope", surface: "dashboard" } });
    assert.equal(response.statusCode, 401);
    assert.deepEqual(sampleLines(await metrics.render(), "gauntlet_login_failures_total"), [
      'gauntlet_login_failures_total{reason="invalid_credentials"} 1',
    ]);
  } finally {
    await app.close();
  }
});

test("the metrics listener serves only GET /metrics and closes with the app", async () => {
  const metrics = createServerMetrics();
  const app = await createApp({ environment: serverEnvironment, targets: [fakeTarget], fetch: createFakeAdapter().fetch, metrics });
  const { port } = await metrics.listen("127.0.0.1", 0);
  try {
    const scraped = await fetch(`http://127.0.0.1:${port}/metrics`);
    assert.equal(scraped.status, 200);
    assert.equal(scraped.headers.get("content-type"), METRICS_CONTENT_TYPE);
    assert.match(await scraped.text(), /# TYPE gauntlet_http_requests_total counter/);
    assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 404);
    assert.equal((await fetch(`http://127.0.0.1:${port}/metrics`, { method: "POST" })).status, 404);
  } finally {
    await app.close();
  }
  await assert.rejects(fetch(`http://127.0.0.1:${port}/metrics`));
});

test("metrics are off unless enabled and need their own valid port", () => {
  assert.equal(metricsConfiguration({}), undefined);
  assert.equal(metricsConfiguration({ GAUNTLET_METRICS_ENABLED: "false" }), undefined);
  assert.deepEqual(metricsConfiguration({ GAUNTLET_METRICS_ENABLED: "true" }), { host: "0.0.0.0", port: 9464 });
  assert.deepEqual(
    metricsConfiguration({ GAUNTLET_METRICS_ENABLED: "true", GAUNTLET_HOST: "127.0.0.1", GAUNTLET_METRICS_PORT: "9100" }),
    { host: "127.0.0.1", port: 9100 },
  );
  for (const environment of [
    { GAUNTLET_METRICS_ENABLED: "yes" },
    { GAUNTLET_METRICS_ENABLED: "true", GAUNTLET_METRICS_PORT: "8080" },
    { GAUNTLET_METRICS_ENABLED: "true", GAUNTLET_METRICS_PORT: "0" },
    { GAUNTLET_METRICS_ENABLED: "true", GAUNTLET_METRICS_HOST: " " },
  ]) {
    assert.throws(() => metricsConfiguration(environment), /Invalid metrics configuration/);
  }
});

test("a configured app fails to start when the metrics port is taken", async () => {
  const blocker = createServerMetrics();
  const { port } = await blocker.listen("127.0.0.1", 0);
  const document = parse(await readFile(new URL("../../../config/fixtures/config.valid.yaml", import.meta.url), "utf8"));
  const config = new TextEncoder().encode(stringify({ ...document, widget: { enabled: false } }));
  try {
    await assert.rejects(createConfiguredApp(
      { GAUNTLET_CONFIG_FILE: "/c.yaml", GAUNTLET_METRICS_ENABLED: "true", GAUNTLET_METRICS_HOST: "127.0.0.1", GAUNTLET_METRICS_PORT: String(port) },
      { readConfig: async () => config },
    ), { code: "EADDRINUSE" });
  } finally {
    await blocker.close();
  }
});

test("the preflight check flags a metrics listener off loopback", () => {
  const input = { configuration: {} as never, options: {} as never };
  assert.deepEqual(metricsChecks(input), []);
  assert.deepEqual(metricsChecks({ ...input, metrics: { host: "127.0.0.1", port: 9464 } }), []);
  assert.equal(metricsChecks({ ...input, metrics: { host: "0.0.0.0", port: 9464 } })[0]?.severity, "info");
  assert.equal(metricsChecks({ ...input, metrics: { host: "203.0.113.7", port: 9464 } })[0]?.severity, "warning");
});
