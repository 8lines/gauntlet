import assert from "node:assert/strict";
import { mock, test, type TestContext } from "node:test";
import type { ClientResult } from "@8lines/gauntlet-dashboard-client";
import { computeRevision, type CreateRunRequest, type OperationDefinition, type Run } from "@8lines/gauntlet-protocol";
import type { ResolvedOperationResult } from "../src/run-proxy-service.js";
import { createScheduler, scheduleIdempotencyKey, validateSchedules, type ScheduleConfig } from "../src/scheduler.js";
import { createApp } from "../src/app.js";
import { operationActionInputIsValid } from "@8lines/gauntlet-dashboard-client";
import { createFakeAdapter, createHappyOperation, createQueuedRun, fakeTarget, validCreateRunRequest } from "./support/fake-adapter.js";
import { serverEnvironment } from "./support/environment.js";

const targets = new Set([fakeTarget.id]);
const START = Date.parse("2026-08-29T11:59:30Z");
const INPUT = { mode: "nightly" };

function schedule(overrides: Record<string, unknown> = {}): ScheduleConfig {
  return validateSchedules([Object.fromEntries(Object.entries({
    id: "nightly-review",
    cron: "* * * * *",
    targetId: fakeTarget.id,
    operationId: createHappyOperation().id,
    input: INPUT,
    acknowledgeImpact: "write",
    ...overrides,
  }).filter(([, value]) => value !== undefined))], targets)[0]!;
}

/** The fixture operation with a plain input: stored schedule input can hold neither secrets nor files. */
function operation(change: (execution: Record<string, unknown>) => void = () => undefined): OperationDefinition {
  const definition = createHappyOperation() as unknown as Record<string, unknown> & { execution: Record<string, unknown>; revision: string };
  definition.inputSchema = {
    $schema: "https://json-schema.org/draft/2020-12/schema", type: "object", required: ["mode"], additionalProperties: false,
    properties: { mode: { enum: ["nightly", "weekly"] } },
  };
  for (const key of ["inputHandling", "uiSchema", "contextSchema"]) delete definition[key];
  definition.dataSources = [];
  definition.presets = [];
  change(definition.execution);
  definition.revision = computeRevision(definition as never);
  return definition as unknown as OperationDefinition;
}

function fakeRuns(options: {
  definition?: () => OperationDefinition | undefined;
  create?: (request: CreateRunRequest) => Promise<ClientResult<Run>>;
  state?: () => Run["state"] | 404;
} = {}) {
  const created: CreateRunRequest[] = [];
  let runs = 0;
  const runs$ = {
    created,
    async resolveOperation(): Promise<ResolvedOperationResult> {
      const definition = (options.definition ?? (() => operation()))();
      return definition === undefined
        ? { ok: false, problem: { type: "urn:gauntlet:problem:operation-not-found", title: "Operation not found", status: 404 } }
        : { ok: true, definition } as unknown as ResolvedOperationResult;
    },
    async create(_target: string, _operation: string, request: unknown): Promise<ClientResult<Run>> {
      created.push(request as CreateRunRequest);
      if (options.create !== undefined) return options.create(request as CreateRunRequest);
      runs += 1;
      return { ok: true, value: { ...createQueuedRun(), id: `run-${runs}` } };
    },
    async get(_target: string, runId: string): Promise<ClientResult<Run>> {
      const state = options.state?.() ?? "succeeded";
      if (state === 404) return { ok: false, problem: { type: "urn:gauntlet:problem:run-not-found", title: "Run not found", status: 404 } };
      return { ok: true, value: { ...createQueuedRun(), id: runId, state } as Run };
    },
  };
  return runs$;
}

function clock(t: TestContext) {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: START });
  t.after(() => mock.timers.reset());
  return async (ms: number) => {
    mock.timers.tick(ms);
    for (let index = 0; index < 10; index += 1) await new Promise((resolve) => setImmediate(resolve));
  };
}

function start(t: TestContext, config: ScheduleConfig, runs: ReturnType<typeof fakeRuns>) {
  const warnings: string[] = [];
  const scheduler = createScheduler({ schedules: [config], runs, warn: (message) => warnings.push(message) });
  t.after(() => scheduler.stop());
  return { scheduler, warnings, last: () => scheduler.list()[0]!.lastFire };
}

test("fires at the cron time with the current revision, confirmation, idempotency key and actor", async (t) => {
  const advance = clock(t);
  const runs = fakeRuns();
  const { scheduler, last, warnings } = start(t, schedule(), runs);
  assert.equal(scheduler.list()[0]!.nextFireAt, "2026-08-29T12:00:00.000Z");
  assert.equal(JSON.stringify(scheduler.list()).includes("apiToken"), false, "status never exposes input");

  await advance(29_000);
  assert.equal(runs.created.length, 0);
  await advance(1_000);
  assert.equal(runs.created.length, 1);
  const request = runs.created[0]!;
  const definition = operation();
  assert.equal(request.operationRevision, definition.revision);
  assert.deepEqual(request.confirmation, { operationId: definition.id, operationRevision: definition.revision, impact: "write" });
  assert.equal(request.idempotencyKey, scheduleIdempotencyKey("nightly-review", new Date("2026-08-29T12:00:00Z")));
  assert.equal(request.idempotencyKey, "gauntlet-schedule:nightly-review:2026-08-29T12:00:00.000Z");
  assert.equal(request.dryRun, undefined);
  assert.deepEqual(last(), { scheduledAt: "2026-08-29T12:00:00.000Z", outcome: "started", runId: "run-1", runState: "queued" });
  assert.equal(scheduler.list()[0]!.nextFireAt, "2026-08-29T12:01:00.000Z");
  assert.deepEqual(warnings, []);
});

test("the test operation accepts the schedule input", () => {
  assert.equal(operationActionInputIsValid(INPUT, operation(), new Date(START)), true);
});

test("evaluates the expression in the configured time zone", (t) => {
  clock(t);
  const { scheduler } = start(t, schedule({ cron: "0 3 * * *", timezone: "Europe/Warsaw" }), fakeRuns());
  assert.equal(scheduler.list()[0]!.nextFireAt, "2026-08-30T01:00:00.000Z");
});

test("a disabled schedule is listed without a next fire and never runs", async (t) => {
  const advance = clock(t);
  const runs = fakeRuns();
  const { scheduler } = start(t, schedule({ enabled: false }), runs);
  await advance(120_000);
  assert.equal(runs.created.length, 0);
  assert.equal(scheduler.list()[0]!.nextFireAt, null);
});

for (const [name, overrides, definition, reason] of [
  ["the operation is missing", {}, () => undefined, "operation-unavailable"],
  ["confirmation is not acknowledged", { acknowledgeImpact: undefined }, () => operation(), "confirmation-not-acknowledged"],
  ["the acknowledged impact no longer matches", {}, () => operation((execution) => { execution.impact = "destructive"; }), "confirmation-not-acknowledged"],
  ["dry run is not supported", { dryRun: true }, () => operation((execution) => { execution.dryRunSupported = false; }), "dry-run-unsupported"],
  ["the input no longer validates", { input: { mode: "hourly" } }, () => operation(), "input-invalid"],
  ["the input holds a secret", { input: validCreateRunRequest.input }, () => createHappyOperation(), "input-invalid"],
] as const) {
  test(`refuses and warns when ${name}`, async (t) => {
    const advance = clock(t);
    const runs = fakeRuns({ definition });
    const { last, warnings } = start(t, schedule(overrides), runs);
    await advance(30_000);
    assert.equal(runs.created.length, 0);
    assert.equal(last()?.outcome, "refused");
    assert.equal(last()?.reason, reason);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0]!, /^Gauntlet schedule nightly-review refused its 2026-08-29T12:00:00.000Z fire of acme\//);
  });
}

test("records a rejected run and keeps firing", async (t) => {
  const advance = clock(t);
  const runs = fakeRuns({
    create: async () => ({ ok: false, problem: { type: "urn:gauntlet:problem:validation-failed", title: "Request validation failed", status: 422 } }),
  });
  const { last, warnings } = start(t, schedule(), runs);
  await advance(30_000);
  assert.equal(last()?.outcome, "failed");
  assert.equal(last()?.problem?.status, 422);
  await advance(60_000);
  assert.equal(runs.created.length, 2);
  assert.equal(warnings.length, 2);
});

test("omits the idempotency key and passes dryRun as the operation's policy allows", async (t) => {
  const advance = clock(t);
  const runs = fakeRuns({ definition: () => operation((execution) => { execution.idempotency = "none"; }) });
  start(t, schedule({ dryRun: true }), runs);
  await advance(30_000);
  assert.equal(runs.created[0]!.idempotencyKey, undefined);
  assert.equal(runs.created[0]!.dryRun, true);
});

test("skips a fire while the previous run is still queued or running", async (t) => {
  const advance = clock(t);
  let state: Run["state"] | 404 = "running";
  const runs = fakeRuns({ state: () => state });
  const { last, warnings } = start(t, schedule(), runs);
  await advance(30_000);
  await advance(60_000);
  assert.equal(runs.created.length, 1);
  assert.equal(last()?.reason, "previous-run-active");
  assert.match(warnings[0]!, /skipped/);
  state = 404;
  await advance(60_000);
  assert.equal(runs.created.length, 2, "a run the target no longer knows does not block the schedule");
  state = "succeeded";
  await advance(60_000);
  assert.equal(runs.created.length, 3);
});

test("skips a fire while the previous fire is still starting its run", async (t) => {
  const advance = clock(t);
  let release: (result: ClientResult<Run>) => void = () => undefined;
  const runs = fakeRuns({ create: () => new Promise((resolve) => { release = resolve; }) });
  const { last } = start(t, schedule(), runs);
  await advance(30_000);
  await advance(60_000);
  assert.equal(runs.created.length, 1);
  assert.equal(last()?.reason, "previous-fire-in-progress");
  release({ ok: true, value: { ...createQueuedRun(), state: "succeeded", completedAt: "2026-08-29T12:01:30Z" } as Run });
  await advance(0);
  await advance(60_000);
  assert.equal(runs.created.length, 2);
});

test("stop cancels pending fires", async (t) => {
  const advance = clock(t);
  const runs = fakeRuns();
  const { scheduler } = start(t, schedule(), runs);
  scheduler.stop();
  await advance(120_000);
  assert.equal(runs.created.length, 0);
});

test("schedule configuration is closed and checked against targets", () => {
  const valid = {
    id: "nightly", cron: "0 3 * * *", targetId: fakeTarget.id, operationId: "reset-demo-data",
  };
  assert.deepEqual(validateSchedules([valid], targets), [{ ...valid, timezone: "UTC", input: {}, dryRun: false, enabled: true }]);
  assert.equal(Object.isFrozen(validateSchedules([valid], targets)[0]), true);
  for (const [name, value] of [
    ["not a list", { ...valid }],
    ["unknown key", [{ ...valid, secret: "x" }]],
    ["duplicate id", [valid, valid]],
    ["unknown target", [{ ...valid, targetId: "other" }]],
    ["six-field cron", [{ ...valid, cron: "0 0 3 * * *" }]],
    ["invalid cron", [{ ...valid, cron: "0 25 * * *" }]],
    ["invalid time zone", [{ ...valid, timezone: "Mars/Olympus" }]],
    ["non-object input", [{ ...valid, input: [] }]],
    ["non-boolean enabled", [{ ...valid, enabled: "yes" }]],
    ["unknown impact", [{ ...valid, acknowledgeImpact: "all" }]],
    ["invalid id", [{ ...valid, id: "-x" }]],
  ] as const) {
    assert.throws(() => validateSchedules(value, targets), TypeError, name);
  }
});

test("GET /api/v1/schedules lists configured schedules without their input", async (t) => {
  clock(t);
  const app = await createApp({
    environment: serverEnvironment,
    targets: [fakeTarget],
    fetch: createFakeAdapter().fetch,
    schedules: [{ id: "nightly", cron: "0 3 * * *", targetId: fakeTarget.id, operationId: "op", input: { token: "sentinel" } }],
  });
  t.after(() => app.close());
  const response = await app.inject({ method: "GET", url: "/api/v1/schedules" });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { schedules: [{
    id: "nightly", cron: "0 3 * * *", timezone: "UTC", targetId: fakeTarget.id, operationId: "op",
    dryRun: false, enabled: true, nextFireAt: "2026-08-30T03:00:00.000Z", lastFire: null,
  }] });
  assert.equal(response.body.includes("sentinel"), false);
  await assert.rejects(createApp({
    environment: serverEnvironment, targets: [fakeTarget], schedules: [{ id: "x", cron: "0 3 * * *", targetId: "nope", operationId: "op" }],
  }), TypeError);
});
