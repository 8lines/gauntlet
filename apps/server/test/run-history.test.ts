import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Run } from "@8lines/gauntlet-protocol";
import { createApp, type AuthOptions } from "../src/app.js";
import { DATABASE_FILE_NAME, openDatabase } from "../src/database.js";
import { runHistoryConfiguration } from "../src/main.js";
import {
  createSqliteRunHistory,
  parseRunHistoryQuery,
  type NewRunHistoryEntry,
  type RunHistory,
  type RunHistoryRetention,
} from "../src/run-history.js";
import { apiToken, passwordAuth, sessionToken } from "./support/auth.js";
import { serverEnvironment } from "./support/environment.js";
import { createFakeAdapter, createQueuedRun, fakeTarget, happyOperation, validCreateRunRequest } from "./support/fake-adapter.js";

const DAY_MS = 86_400_000;
const queued = createQueuedRun(happyOperation);
const cancelled: Run = {
  ...queued,
  sequence: 1,
  state: "cancelled",
  updatedAt: "2026-08-29T12:00:02Z",
  completedAt: "2026-08-29T12:00:02Z",
  problem: { type: "urn:gauntlet:problem:run-cancelled", title: "Run cancelled", status: 409 },
};

function entry(runId: string, overrides: Partial<NewRunHistoryEntry> = {}): NewRunHistoryEntry {
  return {
    targetId: "acme",
    run: { ...queued, id: runId },
    impact: "write",
    dryRun: false,
    principal: { id: "user:anna", displayName: "anna" },
    source: "dashboard",
    input: { email: "anna@example.test", role: "admin" },
    ...overrides,
  };
}

function usingHistory(
  action: (history: RunHistory, advance: (ms: number) => void) => void,
  retention: RunHistoryRetention = { maxRuns: 1_000, maxAgeDays: 30 },
): void {
  const database = openDatabase();
  let now = Date.UTC(2026, 11, 18, 10);
  try {
    action(createSqliteRunHistory(database, retention, () => new Date(now)), (ms) => { now += ms; });
  } finally {
    database.close();
  }
}

test("a recorded run lists its audit fields and only its input field names", () => {
  usingHistory((history) => {
    history.record(entry("run-1", { dryRun: true }));
    const page = history.list({});
    assert.deepEqual(page, {
      runs: [{
        targetId: "acme",
        runId: "run-1",
        operationId: happyOperation.id,
        operationRevision: happyOperation.revision,
        impact: "write",
        dryRun: true,
        principal: { id: "user:anna", displayName: "anna" },
        source: "dashboard",
        inputFields: ["email", "role"],
        state: "queued",
        createdAt: "2026-12-18T10:00:00.000Z",
      }],
    });
    assert.equal(Object.isFrozen(page.runs[0]), true);
    assert.equal(JSON.stringify(page).includes("anna@example.test"), false);
  });
});

test("recording is idempotent and observing stops at the first terminal state", () => {
  usingHistory((history, advance) => {
    history.record(entry("run-1"));
    history.record(entry("run-1", { source: "mcp" }));
    history.observe("acme", { ...queued, state: "running", sequence: 1 } as Run);
    assert.equal(history.list({}).runs[0]?.state, "running");
    advance(5_000);
    history.observe("acme", cancelled);
    advance(5_000);
    history.observe("acme", { ...cancelled, state: "failed" } as Run);
    history.observe("other", cancelled);
    const { runs } = history.list({});
    assert.equal(runs.length, 1);
    assert.equal(runs[0]?.source, "dashboard");
    assert.equal(runs[0]?.state, "cancelled");
    assert.equal(runs[0]?.terminalAt, "2026-12-18T10:00:05.000Z");
    assert.equal(runs[0]?.problemType, "urn:gauntlet:problem:run-cancelled");
  });
});

test("a run that is terminal when created is recorded as terminal", () => {
  usingHistory((history) => {
    history.record(entry("run-1", { run: { ...cancelled, id: "run-1" } }));
    assert.equal(history.list({}).runs[0]?.terminalAt, "2026-12-18T10:00:00.000Z");
  });
});

test("filters combine and the cursor pages newest first without repeats", () => {
  usingHistory((history) => {
    for (let index = 1; index <= 5; index += 1) history.record(entry(`run-${index}`));
    history.record(entry("run-other", { targetId: "billing", principal: { id: "token:ci" }, source: "api-token" }));
    history.observe("acme", { ...cancelled, id: "run-2" });

    assert.deepEqual(history.list({ targetId: "billing" }).runs.map(({ runId }) => runId), ["run-other"]);
    assert.deepEqual(history.list({ principal: "token:ci" }).runs[0]?.principal, { id: "token:ci" });
    assert.deepEqual(history.list({ state: "cancelled" }).runs.map(({ runId }) => runId), ["run-2"]);
    assert.deepEqual(history.list({ operationId: "missing" }).runs, []);

    const first = history.list({ targetId: "acme", limit: 2 });
    assert.deepEqual(first.runs.map(({ runId }) => runId), ["run-5", "run-4"]);
    const second = history.list({ targetId: "acme", limit: 2, cursor: first.nextCursor! });
    assert.deepEqual(second.runs.map(({ runId }) => runId), ["run-3", "run-2"]);
    const last = history.list({ targetId: "acme", limit: 2, cursor: second.nextCursor! });
    assert.deepEqual(last.runs.map(({ runId }) => runId), ["run-1"]);
    assert.equal(last.nextCursor, undefined);
  });
});

test("retention keeps at most maxRuns records and hides and deletes expired ones", () => {
  usingHistory((history, advance) => {
    history.record(entry("run-1"));
    history.record(entry("run-2"));
    history.record(entry("run-3"));
    history.record(entry("run-4"));
    assert.deepEqual(history.list({}).runs.map(({ runId }) => runId), ["run-4", "run-3", "run-2"]);
    advance(2 * DAY_MS);
    assert.deepEqual(history.list({}).runs, [], "expired runs are hidden before the next prune");
    history.record(entry("run-5"));
    assert.deepEqual(history.list({}).runs.map(({ runId }) => runId), ["run-5"]);
  }, { maxRuns: 3, maxAgeDays: 1 });
});

test("query parsing accepts the documented filters and refuses anything else", () => {
  assert.deepEqual(parseRunHistoryQuery({}), { ok: true, filter: {} });
  assert.deepEqual(
    parseRunHistoryQuery({ targetId: "acme", operationId: "op-1", state: "failed", principal: "user:anna", cursor: "12", limit: "100" }),
    { ok: true, filter: { targetId: "acme", operationId: "op-1", state: "failed", principal: "user:anna", cursor: "12", limit: 100 } },
  );
  for (const query of [
    null,
    { targetId: "../escape" },
    { state: "done" },
    { principal: "" },
    { cursor: "0" },
    { cursor: "abc" },
    { limit: "0" },
    { limit: "101" },
    { limit: ["1", "2"] },
    { sort: "asc" },
  ]) {
    assert.deepEqual(parseRunHistoryQuery(query), { ok: false }, JSON.stringify(query));
  }
});

test("retention environment variables accept positive integers only and never echo values", () => {
  assert.deepEqual(runHistoryConfiguration({}), {});
  assert.deepEqual(
    runHistoryConfiguration({ GAUNTLET_RUN_HISTORY_MAX_RUNS: "500", GAUNTLET_RUN_HISTORY_MAX_AGE_DAYS: "7" }),
    { maxRuns: 500, maxAgeDays: 7 },
  );
  for (const value of ["0", "-1", "1.5", "", "ten", "99999999999999999"]) {
    for (const key of ["GAUNTLET_RUN_HISTORY_MAX_RUNS", "GAUNTLET_RUN_HISTORY_MAX_AGE_DAYS"]) {
      assert.throws(() => runHistoryConfiguration({ [key]: value }), (error: unknown) =>
        error instanceof TypeError && error.message === "Invalid run history configuration");
    }
  }
});

async function usingApp(
  options: { readonly auth?: AuthOptions; readonly dataDir?: string; readonly createdRun?: Run },
  action: (app: Awaited<ReturnType<typeof createApp>>) => Promise<void>,
): Promise<void> {
  const app = await createApp({
    environment: serverEnvironment,
    targets: [fakeTarget],
    fetch: createFakeAdapter(options.createdRun === undefined ? {} : { createdRun: options.createdRun }).fetch,
    ...(options.auth === undefined ? {} : { auth: options.auth }),
    ...(options.dataDir === undefined ? {} : { dataDir: options.dataDir }),
  });
  try {
    await action(app);
  } finally {
    await app.close();
  }
}

const createUrl = `/api/v1/targets/acme/operations/${happyOperation.id}/runs`;

test("GET /api/v1/runs records principal and source, follows cancellation, and survives a restart", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gauntlet-run-history-"));
  try {
    const auth = passwordAuth({ variant: "users" });
    const session = { authorization: `Bearer ${await sessionToken(auth, "anna")}` };
    await usingApp({ auth, dataDir: directory }, async (app) => {
      const created = await app.inject({ method: "POST", url: createUrl, headers: session, payload: validCreateRunRequest });
      assert.equal(created.statusCode, 202, created.body);
      const cancel = await app.inject({ method: "POST", url: "/api/v1/targets/acme/runs/run-1/cancel", headers: session });
      assert.equal(cancel.statusCode, 202, cancel.body);
    });
    await usingApp({ auth, dataDir: directory, createdRun: { ...queued, id: "run-2" } }, async (app) => {
      assert.equal((await app.inject({ method: "GET", url: "/api/v1/runs" })).statusCode, 401);
      const listed = await app.inject({ method: "GET", url: "/api/v1/runs?targetId=acme", headers: session });
      assert.equal(listed.statusCode, 200, listed.body);
      const [run] = (listed.json() as { runs: Array<Record<string, unknown>> }).runs;
      assert.equal(run?.runId, "run-1");
      assert.deepEqual(run?.principal, { id: "user:anna", displayName: "anna" });
      assert.equal(run?.source, "dashboard");
      assert.equal(run?.dryRun, true);
      assert.equal(run?.state, "cancelled");
      assert.equal(run?.problemType, "urn:gauntlet:problem:run-cancelled");

      const token = { authorization: `Bearer ${apiToken.token}` };
      const created = await app.inject({ method: "POST", url: createUrl, headers: token, payload: validCreateRunRequest });
      assert.equal(created.statusCode, 202, created.body);
      const byToken = await app.inject({ method: "GET", url: "/api/v1/runs?principal=token:ci-nightly", headers: token });
      assert.deepEqual(
        (byToken.json() as { runs: Array<{ source: string }> }).runs.map(({ source }) => source),
        ["api-token"],
      );
      const invalid = await app.inject({ method: "GET", url: "/api/v1/runs?state=done", headers: token });
      assert.equal(invalid.statusCode, 400);
      assert.equal(invalid.json().type, "urn:gauntlet:problem:invalid-request");
      assert.equal((await app.inject({ method: "POST", url: "/api/v1/runs", headers: token })).statusCode, 405);
    });
    const stored = await readFile(join(directory, DATABASE_FILE_NAME));
    assert.equal(stored.includes("write-only-secret"), false, "input values are never stored");
    assert.equal(stored.includes("Review quarterly access"), false, "input values are never stored");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("anonymous runs are recorded under the anonymous principal", async () => {
  await usingApp({}, async (app) => {
    assert.equal((await app.inject({ method: "POST", url: createUrl, payload: validCreateRunRequest })).statusCode, 202);
    const listed = await app.inject({ method: "GET", url: "/api/v1/runs" });
    const { runs } = listed.json() as { runs: Array<{ principal: unknown; source: string; inputFields: string[] }> };
    assert.deepEqual(runs[0]?.principal, { id: "anonymous" });
    assert.equal(runs[0]?.source, "dashboard");
    assert.deepEqual(runs[0]?.inputFields, Object.keys(validCreateRunRequest.input).sort());
  });
});

test("invalid retention limits fail composition", async () => {
  for (const runHistory of [{ maxRuns: 0 }, { maxAgeDays: 1.5 }]) {
    await assert.rejects(
      createApp({ environment: serverEnvironment, targets: [fakeTarget], runHistory }),
      /Run history limits must be positive safe integers/,
    );
  }
});
