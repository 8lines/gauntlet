import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { main, parseDuration } from "../src/cli.js";
import { startFakeControlPlane, type FakeHandler } from "./support/fake-control-plane.js";

const REVISION = `sha256:${"a".repeat(64)}`;
const OPS = "/api/v1/targets/shop/operations";

function definition(id: string, execution: Record<string, unknown> = {}) {
  return {
    id,
    revision: REVISION,
    label: `Label ${id}`,
    featureId: "customers",
    inputSchema: { type: "object", properties: { name: { type: "string" }, count: { type: "integer" } }, required: ["name"] },
    execution: { impact: "write", confirmationRequired: false, dryRunSupported: true, idempotency: "optional", cancellationSupported: true, ...execution },
  };
}

function run(state: string, extra: Record<string, unknown> = {}) {
  return { id: "run-1", operationId: "seed", state, ...extra };
}

async function cli(argv: string[], handlers: Record<string, FakeHandler>, env: Record<string, string> = {}) {
  const fake = await startFakeControlPlane(handlers);
  let stdout = "";
  let stderr = "";
  try {
    const code = await main(argv, {
      env: { GAUNTLET_URL: fake.url, GAUNTLET_TOKEN: "t0ken", ...env },
      stdout: (text) => (stdout += text),
      stderr: (text) => (stderr += text),
      pollMs: 5,
    });
    return { code, stdout, stderr, requests: fake.requests };
  } finally {
    await fake.close();
  }
}

test("run --wait fetches the current revision, creates once and exits 0 on success", async () => {
  let polls = 0;
  const result = await cli(["run", "shop", "seed", "--input", "name=00123", "--input", "count=3", "--wait", "--json"], {
    [`GET ${OPS}/seed`]: () => ({ body: definition("seed") }),
    [`POST ${OPS}/seed/runs`]: () => ({ status: 202, body: run("queued") }),
    "GET /api/v1/targets/shop/runs/run-1": () => ({ body: polls++ < 2 ? run("running") : run("succeeded", { output: { id: 7 } }) }),
  });
  assert.equal(result.code, 0);
  assert.deepEqual(JSON.parse(result.stdout), run("succeeded", { output: { id: 7 } }));
  const creates = result.requests.filter((r) => r.method === "POST");
  assert.equal(creates.length, 1);
  assert.deepEqual(creates[0]?.body, { operationRevision: REVISION, input: { name: "00123", count: 3 }, dryRun: false });
  assert.equal(creates[0]?.authorization, "Bearer t0ken");
});

test("a failed run exits 1 and is never retried", async () => {
  const result = await cli(["run", "shop", "seed", "--input", "name=x", "--wait"], {
    [`GET ${OPS}/seed`]: () => ({ body: definition("seed") }),
    [`POST ${OPS}/seed/runs`]: () => ({ status: 201, body: run("failed", { problem: { title: "Seed failed", detail: "no stock" } }) }),
  });
  assert.equal(result.code, 1);
  assert.match(result.stdout, /run-1 failed\nSeed failed: no stock/);
  assert.equal(result.requests.filter((r) => r.method === "POST").length, 1);
});

test("a run still running at --timeout exits 1 without cancelling", async () => {
  const result = await cli(["run", "shop", "seed", "--input", "name=x", "--wait", "--timeout", "30ms"], {
    [`GET ${OPS}/seed`]: () => ({ body: definition("seed") }),
    [`POST ${OPS}/seed/runs`]: () => ({ status: 202, body: run("running") }),
    "GET /api/v1/targets/shop/runs/run-1": () => ({ body: run("running") }),
  });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /still running .* not cancelled/);
  assert.equal(result.requests.some((r) => r.path.endsWith("/cancel")), false);
});

test("a confirmation-required operation is refused without --confirm (exit 2) and acknowledged with it", async () => {
  const handlers = {
    [`GET ${OPS}/reset`]: () => ({ body: definition("reset", { impact: "destructive", confirmationRequired: true, idempotency: "required" }) }),
    [`POST ${OPS}/reset/runs`]: () => ({ status: 201, body: run("succeeded") }),
  };
  const refused = await cli(["run", "shop", "reset"], handlers);
  assert.equal(refused.code, 2);
  assert.match(refused.stderr, /requires confirmation .*--confirm/);
  assert.equal(refused.requests.some((r) => r.method === "POST"), false);

  const confirmed = await cli(["run", "shop", "reset", "--confirm", "--idempotency-key", "ci-42"], handlers);
  assert.equal(confirmed.code, 0);
  const body = confirmed.requests.find((r) => r.method === "POST")?.body as Record<string, unknown>;
  assert.deepEqual(body.confirmation, { operationId: "reset", operationRevision: REVISION, impact: "destructive" });
  assert.equal(body.idempotencyKey, "ci-42");
});

test("usage and validation errors exit 2", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gauntlet-cli-"));
  writeFileSync(join(dir, "list.json"), "[1]");
  const seed = { [`GET ${OPS}/seed`]: () => ({ body: definition("seed", { dryRunSupported: false }) }) };
  const cases: [string[], RegExp][] = [
    [[], /^Usage: gauntlet/],
    [["run", "shop"], /run takes <target> <operation>/],
    [["targets", "--wait"], /--wait does not apply to targets/],
    [["run", "shop", "seed", "--token", "x"], /Unknown option '--token'/],
    [["run", "shop", "seed", "--timeout", "soon"], /--timeout expects/],
    [["run", "shop", "seed", "--input", "noequals"], /expects key=value/],
    [["run", "shop", "seed", "--input-file", join(dir, "list.json")], /must contain a JSON object/],
    [["run", "shop", "seed", "--dry-run"], /does not support --dry-run/],
  ];
  for (const [argv, message] of cases) {
    const result = await cli(argv, seed);
    assert.equal(result.code, 2, argv.join(" "));
    assert.match(result.stderr, message);
    assert.equal(result.requests.some((r) => r.method === "POST"), false);
  }
  const rejected = await cli(["run", "shop", "seed", "--input", "count=x"], {
    ...seed,
    [`POST ${OPS}/seed/runs`]: () => ({ status: 400, contentType: "application/problem+json", body: { title: "Invalid input", detail: "/name is required" } }),
  });
  assert.equal(rejected.code, 2);
  assert.match(rejected.stderr, /HTTP 400: Invalid input \(\/name is required\)/);
});

test("missing configuration exits 2 and --token-file replaces GAUNTLET_TOKEN", async () => {
  assert.equal((await cli(["targets"], {}, { GAUNTLET_URL: "" })).code, 2);
  assert.equal((await cli(["targets"], {}, { GAUNTLET_TOKEN: "" })).code, 2);
  const dir = mkdtempSync(join(tmpdir(), "gauntlet-cli-"));
  writeFileSync(join(dir, "token"), "from-file\n");
  const result = await cli(["targets", "--token-file", join(dir, "token")], { "GET /api/v1/targets": () => ({ body: { targets: [] } }) });
  assert.equal(result.code, 0);
  assert.equal(result.requests[0]?.authorization, "Bearer from-file");
});

test("auth and connection errors exit 3", async () => {
  const rejected = await cli(["targets"], { "GET /api/v1/targets": () => ({ status: 401, contentType: "application/problem+json", body: { title: "Unauthorized" } }) });
  assert.equal(rejected.code, 3);
  assert.match(rejected.stderr, /rejected the token \(HTTP 401\)/);

  const unavailable = await cli(["targets"], { "GET /api/v1/targets": () => ({ status: 503, contentType: "text/html", body: "<html>" }) });
  assert.equal(unavailable.code, 3);

  let stderr = "";
  const code = await main(["targets"], {
    env: { GAUNTLET_URL: "http://127.0.0.1:9", GAUNTLET_TOKEN: "t" },
    stdout: () => {},
    stderr: (text) => (stderr += text),
  });
  assert.equal(code, 3);
  assert.match(stderr, /could not reach the control plane/);
});

test("a poll that keeps failing until the deadline exits 3", async () => {
  const result = await cli(["status", "shop", "run-1", "--wait", "--timeout", "40ms"], {
    "GET /api/v1/targets/shop/runs/run-1": (() => {
      let first = true;
      return () => (first ? ((first = false), { body: run("running") }) : { status: 502, contentType: "text/plain", body: "bad gateway" });
    })(),
  });
  assert.equal(result.code, 3);
});

test("targets, operations and describe print readable listings", async () => {
  const handlers = {
    "GET /api/v1/targets": () => ({
      body: { targets: [{ id: "shop", label: "Shop staging", state: "online", manifest: { operations: [{ id: "seed", label: "Seed" }, { id: "reset", label: "Reset" }] } }] },
    }),
    [`GET ${OPS}/seed`]: () => ({ body: definition("seed") }),
    [`GET ${OPS}/reset`]: () => ({ body: definition("reset", { impact: "destructive", confirmationRequired: true }) }),
  };
  assert.equal((await cli(["targets"], handlers)).stdout, "shop  online  Shop staging\n");
  assert.equal((await cli(["operations", "shop"], handlers)).stdout, "seed   write                 Label seed\nreset  destructive  confirm  Label reset\n");
  const described = await cli(["describe", "shop", "seed"], handlers);
  assert.match(described.stdout, /impact: write, confirmation: no, dry run: supported, idempotency: optional/);
  assert.match(described.stdout, /  name   string   required\n  count  integer  optional/);
  assert.equal((await cli(["operations", "nope"], handlers)).code, 2);
});

test("status reports the run state and cancel posts a cancellation", async () => {
  const status = await cli(["status", "shop", "run-1"], { "GET /api/v1/targets/shop/runs/run-1": () => ({ body: run("cancelled") }) });
  assert.equal(status.code, 1);
  assert.equal(status.stdout, "run-1 cancelled\n");

  const cancel = await cli(["cancel", "shop", "run-1", "--json"], { "POST /api/v1/targets/shop/runs/run-1/cancel": () => ({ status: 202, body: run("running") }) });
  assert.equal(cancel.code, 0);
  assert.equal(JSON.parse(cancel.stdout).state, "running");
});

test("parseDuration accepts ms, s, m and h", () => {
  assert.equal(parseDuration("250ms"), 250);
  assert.equal(parseDuration("90"), 90_000);
  assert.equal(parseDuration("10m"), 600_000);
  assert.equal(parseDuration("1h"), 3_600_000);
  assert.throws(() => parseDuration("0s"));
});
