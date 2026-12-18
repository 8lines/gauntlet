#!/usr/bin/env node

import { randomUUID } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { CreateRunRequest, JsonObject, JsonValue, OperationDefinition, Run } from "@8lines/gauntlet-protocol";
import { createControlPlaneClient, type ControlPlaneClient } from "./client.js";
import { ControlPlaneHttpError } from "./errors.js";

/** Exit codes: 0 succeeded, 1 run failed/cancelled/timed out, 2 usage or validation error, 3 connection or auth error. */
export const EXIT = { ok: 0, failed: 1, usage: 2, connection: 3 } as const;

export interface CliIo {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly fetch?: typeof fetch;
  readonly pollMs?: number;
}

export const USAGE = `Usage: gauntlet <command> [options]

Commands:
  targets                         List targets
  operations <target>             List a target's operations with their impact
  describe <target> <operation>   Show an operation's execution policy and inputs
  run <target> <operation>        Create a run of the operation's current revision
  status <target> <run-id>        Show a run
  cancel <target> <run-id>        Request cancellation of a run

Options:
  --input key=value        Input value, repeatable; parsed as JSON unless the input is a string
  --input-file file.json   Input object from a JSON file; --input values override it
  --dry-run                Request a dry run
  --confirm                Acknowledge an operation that requires confirmation
  --idempotency-key key    Idempotency key for the create request
  --wait                   Poll until the run is terminal (run, status)
  --timeout 10m            Wait limit in ms, s, m or h (default 10m)
  --json                   Print JSON instead of text
  --token-file path        Read the API token from a file instead of GAUNTLET_TOKEN
  -h, --help               Show this help

Environment: GAUNTLET_URL (control plane URL, including any base path), GAUNTLET_TOKEN.
Exit codes: 0 succeeded, 1 failed, cancelled or timed out, 2 usage or validation error, 3 connection or auth error.
`;

const OPTIONS = {
  input: { type: "string", multiple: true },
  "input-file": { type: "string" },
  "dry-run": { type: "boolean" },
  confirm: { type: "boolean" },
  "idempotency-key": { type: "string" },
  wait: { type: "boolean" },
  timeout: { type: "string" },
  json: { type: "boolean" },
  "token-file": { type: "string" },
  help: { type: "boolean", short: "h" },
} as const;

const COMMANDS: Readonly<Record<string, { readonly args: readonly string[]; readonly options: readonly string[] }>> = {
  targets: { args: [], options: [] },
  operations: { args: ["target"], options: [] },
  describe: { args: ["target", "operation"], options: [] },
  run: { args: ["target", "operation"], options: ["input", "input-file", "dry-run", "confirm", "idempotency-key", "wait", "timeout"] },
  status: { args: ["target", "run-id"], options: ["wait", "timeout"] },
  cancel: { args: ["target", "run-id"], options: [] },
};
const COMMON_OPTIONS = ["json", "token-file", "help"];
const TERMINAL = new Set(["succeeded", "failed", "partial", "cancelled", "timed_out", "expired"]);
const DEFAULT_TIMEOUT_MS = 10 * 60_000;
const DEFAULT_POLL_MS = 1_000;

type Values = ReturnType<typeof parse>["values"];

class CliError extends Error {
  constructor(readonly code: number, message: string) {
    super(message);
  }
}

const usage = (message: string) => new CliError(EXIT.usage, message);
const parse = (argv: readonly string[]) => parseArgs({ args: [...argv], options: OPTIONS, allowPositionals: true, strict: true });
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function main(argv: readonly string[], io: CliIo): Promise<number> {
  try {
    return await dispatch(argv, io);
  } catch (e) {
    const [code, message] = describeError(e);
    io.stderr(`gauntlet: ${message}\n`);
    return code;
  }
}

function describeError(e: unknown): [number, string] {
  if (e instanceof CliError) return [e.code, e.message];
  if (e instanceof ControlPlaneHttpError) {
    const problem = e.problem ? `: ${e.problem.title}${e.problem.detail ? ` (${e.problem.detail})` : ""}` : "";
    if (e.status === 401 || e.status === 403) return [EXIT.connection, `the control plane rejected the token (HTTP ${e.status})${problem}`];
    return [e.status >= 500 ? EXIT.connection : EXIT.usage, `request failed with HTTP ${e.status}${problem}`];
  }
  return [EXIT.connection, `could not reach the control plane: ${e instanceof Error ? e.message : String(e)}`];
}

async function dispatch(argv: readonly string[], io: CliIo): Promise<number> {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(argv);
  } catch (e) {
    throw usage(e instanceof Error ? e.message : String(e));
  }
  const { values, positionals } = parsed;
  const [name, ...args] = positionals;
  if (values.help) {
    io.stdout(USAGE);
    return EXIT.ok;
  }
  const command = name === undefined ? undefined : COMMANDS[name];
  if (name === undefined || command === undefined) {
    io.stderr(USAGE);
    return EXIT.usage;
  }
  if (args.length !== command.args.length) {
    throw usage(`${name} takes ${command.args.map((a) => `<${a}>`).join(" ") || "no arguments"}`);
  }
  const misplaced = Object.keys(values).find((key) => !COMMON_OPTIONS.includes(key) && !command.options.includes(key));
  if (misplaced !== undefined) throw usage(`--${misplaced} does not apply to ${name}`);
  const timeoutMs = parseDuration(values.timeout);
  const client = connect(values, io);
  const print = (value: unknown, text: string) => io.stdout(values.json ? `${JSON.stringify(value, null, 2)}\n` : text);
  const [first = "", second = ""] = args;

  switch (name) {
    case "targets": {
      const targets = await client.listTargets();
      print(targets, table(targets.map((t) => [t.id, t.state ?? "", t.label ?? ""])));
      return EXIT.ok;
    }
    case "operations": {
      const target = (await client.listTargets()).find((t) => t.id === first);
      if (target === undefined) throw usage(`target "${first}" was not found`);
      if (target.manifest === undefined) throw new CliError(EXIT.connection, `target "${first}" is ${target.state ?? "unavailable"}`);
      // Discovery summaries carry no impact, so each current definition is read.
      const definitions = await Promise.all((target.manifest.operations ?? []).map((o) => client.getOperation(first, o.id)));
      const rows = definitions.map((d) => ({ id: d.id, label: d.label, revision: d.revision, ...d.execution }));
      print(rows, table(rows.map((r) => [r.id, r.impact, r.confirmationRequired ? "confirm" : "", r.label])));
      return EXIT.ok;
    }
    case "describe": {
      const definition = await client.getOperation(first, second);
      print(definition, describe(definition));
      return EXIT.ok;
    }
    case "run": {
      const created = await createRun(client, first, second, values);
      return finish(await settle(client, first, created, values.wait === true, timeoutMs, io), name, first, print, io);
    }
    case "status": {
      const run = await client.getRun(first, second);
      return finish(await settle(client, first, run, values.wait === true, timeoutMs, io), name, first, print, io);
    }
    default: {
      const run = await client.cancelRun(first, second);
      print(run, runText(run));
      return EXIT.ok;
    }
  }
}

function connect(values: Values, io: CliIo): ControlPlaneClient {
  const baseUrl = io.env.GAUNTLET_URL;
  if (baseUrl === undefined || baseUrl === "") throw usage("GAUNTLET_URL is not set");
  if (!/^https?:\/\//.test(baseUrl) || !URL.canParse(baseUrl)) throw usage("GAUNTLET_URL must be an absolute http(s) URL");
  let token = io.env.GAUNTLET_TOKEN;
  const tokenFile = values["token-file"];
  if (tokenFile !== undefined) {
    try {
      token = readFileSync(tokenFile, "utf8").trim();
    } catch {
      throw usage(`cannot read --token-file ${tokenFile}`);
    }
  }
  if (token === undefined || token === "") throw usage("set GAUNTLET_TOKEN or pass --token-file");
  return createControlPlaneClient({ baseUrl, token, ...(io.fetch ? { fetch: io.fetch } : {}) });
}

export function parseDuration(value: string | undefined): number {
  if (value === undefined) return DEFAULT_TIMEOUT_MS;
  const match = /^(\d+)(ms|s|m|h)?$/.exec(value);
  const ms = match ? Number(match[1]) * { ms: 1, s: 1_000, m: 60_000, h: 3_600_000 }[match[2] ?? "s"]! : 0;
  if (!Number.isSafeInteger(ms) || ms <= 0) throw usage(`--timeout expects a positive duration such as 90s or 10m, got "${value}"`);
  return ms;
}

/** Reads the current revision, enforces confirmation, and creates the run exactly once: a create is never retried. */
async function createRun(client: ControlPlaneClient, targetId: string, operationId: string, values: Values): Promise<Run> {
  const definition = await client.getOperation(targetId, operationId);
  const { impact, confirmationRequired, dryRunSupported, idempotency } = definition.execution;
  if (confirmationRequired && values.confirm !== true) {
    throw usage(`operation "${operationId}" requires confirmation (impact: ${impact}); pass --confirm to run it`);
  }
  if (values["dry-run"] === true && !dryRunSupported) throw usage(`operation "${operationId}" does not support --dry-run`);
  const key = values["idempotency-key"];
  if (key !== undefined && idempotency === "none") throw usage(`operation "${operationId}" does not accept an idempotency key`);
  const body: CreateRunRequest = {
    operationRevision: definition.revision,
    input: readInput(values, definition),
    dryRun: values["dry-run"] === true,
    ...(key !== undefined ? { idempotencyKey: key } : idempotency === "required" ? { idempotencyKey: randomUUID() } : {}),
    ...(confirmationRequired ? { confirmation: { operationId, operationRevision: definition.revision, impact } } : {}),
  };
  return client.createRun(targetId, operationId, body);
}

function readInput(values: Values, definition: OperationDefinition): JsonObject {
  const input: Record<string, JsonValue> = {};
  const file = values["input-file"];
  if (file !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      throw usage(`--input-file ${file} is not a readable JSON file`);
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw usage(`--input-file ${file} must contain a JSON object`);
    Object.assign(input, parsed);
  }
  const properties = (definition.inputSchema.properties ?? {}) as Record<string, { type?: unknown } | undefined>;
  for (const pair of values.input ?? []) {
    const separator = pair.indexOf("=");
    if (separator <= 0) throw usage(`--input expects key=value, got "${pair}"`);
    const key = pair.slice(0, separator);
    const raw = pair.slice(separator + 1);
    const type = properties[key]?.type;
    const isString = type === "string" || (Array.isArray(type) && type.includes("string"));
    input[key] = isString ? raw : parseJsonOr(raw);
  }
  return input;
}

function parseJsonOr(raw: string): JsonValue {
  try {
    return JSON.parse(raw) as JsonValue;
  } catch {
    return raw;
  }
}

interface Settled {
  readonly run: Run;
  readonly timedOutAfterMs?: number;
}

/** Polls a run to a terminal state. Reads are safe to repeat, so a failed poll is retried until the deadline. */
async function settle(client: ControlPlaneClient, targetId: string, run: Run, wait: boolean, timeoutMs: number, io: CliIo): Promise<Settled> {
  const deadline = Date.now() + timeoutMs;
  let current = run;
  let lastError: unknown;
  while (wait && !TERMINAL.has(current.state)) {
    if (Date.now() >= deadline) {
      if (lastError !== undefined) throw lastError;
      return { run: current, timedOutAfterMs: timeoutMs };
    }
    await sleep(Math.min(io.pollMs ?? DEFAULT_POLL_MS, Math.max(0, deadline - Date.now())));
    try {
      current = await client.getRun(targetId, current.id);
      lastError = undefined;
    } catch (e) {
      if (e instanceof ControlPlaneHttpError && e.status < 500) throw e;
      lastError = e;
    }
  }
  return { run: current };
}

function finish(settled: Settled, command: string, targetId: string, print: (value: unknown, text: string) => void, io: CliIo): number {
  const { run, timedOutAfterMs } = settled;
  print(run, runText(run));
  if (timedOutAfterMs !== undefined) {
    io.stderr(`gauntlet: run ${run.id} is still ${run.state} after ${timedOutAfterMs / 1000}s; it was not cancelled\n`);
    return EXIT.failed;
  }
  if (!TERMINAL.has(run.state)) {
    if (command === "run") io.stderr(`gauntlet: follow it with: gauntlet status ${targetId} ${run.id} --wait\n`);
    return EXIT.ok;
  }
  return run.state === "succeeded" ? EXIT.ok : EXIT.failed;
}

function runText(run: Run): string {
  const lines = [`${run.id} ${run.state}`];
  if (run.problem) lines.push(`${run.problem.title}${run.problem.detail ? `: ${run.problem.detail}` : ""}`);
  if (run.summary) lines.push(`${run.summary.title}${run.summary.message ? `: ${run.summary.message}` : ""}`);
  if (run.output !== undefined) lines.push(JSON.stringify(run.output, null, 2));
  return `${lines.join("\n")}\n`;
}

function describe(definition: OperationDefinition): string {
  const { impact, confirmationRequired, dryRunSupported, idempotency } = definition.execution;
  const schema = definition.inputSchema as { properties?: Record<string, { type?: unknown; enum?: unknown[]; description?: unknown }>; required?: string[] };
  const inputs = Object.entries(schema.properties ?? {}).map(([key, property]) => [
    key,
    property.enum ? property.enum.map((v) => JSON.stringify(v)).join("|") : [property.type ?? "any"].flat().join("|"),
    schema.required?.includes(key) ? "required" : "optional",
    typeof property.description === "string" ? property.description : "",
  ]);
  return [
    `${definition.id}: ${definition.label}`,
    ...(definition.description ? [definition.description] : []),
    `impact: ${impact}, confirmation: ${confirmationRequired ? "required" : "no"}, dry run: ${dryRunSupported ? "supported" : "no"}, idempotency: ${idempotency}`,
    `revision: ${definition.revision}`,
    inputs.length === 0 ? "inputs: none" : `inputs:\n${table(inputs).replace(/^/gm, "  ").trimEnd()}`,
    "",
  ].join("\n");
}

function table(rows: readonly (readonly string[])[]): string {
  const widths = rows[0]?.map((_, column) => Math.max(...rows.map((row) => row[column]!.length))) ?? [];
  return rows.map((row) => `${row.map((cell, column) => cell.padEnd(widths[column]!)).join("  ").trimEnd()}\n`).join("");
}

const isMain = (() => {
  try {
    return process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isMain) {
  process.exitCode = await main(process.argv.slice(2), {
    env: process.env,
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
  });
}
