import { lookup as dnsLookup } from "node:dns/promises";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { listenAddress, loadConfiguredServer } from "./main.js";
import {
  check,
  mcpWildcardCheck,
  runPreflightChecks,
  sortChecks,
  type Lookup,
  type PreflightCheck,
  type ProbeFetch,
} from "./preflight.js";

const EXIT_OK = 0;
const EXIT_FINDINGS = 1;
const EXIT_USAGE = 2;

const USAGE = `Usage: node dist/check-cli.js [--json] [--strict] [--probe]

Checks the Gauntlet configuration (GAUNTLET_CONFIG_FILE and the GAUNTLET_* environment) the way
the server loads it, without starting a listener, and reports hardening problems.

  --json     Print {"checks": [...], "summary": {"errors": n, "warnings": n}}.
  --strict   Exit 1 on warnings as well as errors.
  --probe    Also resolve adapter host names and request the adapter routes on every target's
             public URL, which must not answer.

Exit status: 0 no errors, 1 errors (or warnings with --strict), 2 usage error or invalid configuration.
`;

export interface CheckCliIo {
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly readConfig?: (path: string) => Promise<Uint8Array>;
  readonly fetch?: ProbeFetch;
  readonly lookup?: Lookup;
}

interface Flags {
  readonly json: boolean;
  readonly strict: boolean;
  readonly probe: boolean;
  readonly help: boolean;
}

function parseFlags(argv: readonly string[]): Flags | undefined {
  const flags = { json: false, strict: false, probe: false, help: false };
  for (const argument of argv) {
    if (argument === "--json") flags.json = true;
    else if (argument === "--strict") flags.strict = true;
    else if (argument === "--probe") flags.probe = true;
    else if (argument === "--help" || argument === "-h") flags.help = true;
    else return undefined;
  }
  return flags;
}

async function defaultLookup(hostname: string): Promise<readonly string[]> {
  return (await dnsLookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address);
}

/** Configuration errors carry generic, code-only messages; anything else is not echoed. */
function configurationMessage(error: unknown): string {
  const detail = error instanceof TypeError && /^[A-Za-z0-9 ().,:_-]{1,120}$/.test(error.message)
    ? error.message
    : "The configuration could not be loaded";
  return `${detail}. The server would refuse to start.`;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function textReport(checks: readonly PreflightCheck[], errors: number, warnings: number): string {
  if (checks.length === 0) return `No problems found.\n${plural(0, "error")}, ${plural(0, "warning")}\n`;
  const severityWidth = Math.max(...checks.map((entry) => entry.severity.length));
  const idWidth = Math.max(...checks.map((entry) => entry.id.length));
  const lines = checks.map((entry) =>
    `${entry.severity.padEnd(severityWidth)}  ${entry.id.padEnd(idWidth)}  ${entry.message}\n`
      + `${" ".repeat(severityWidth + idWidth + 4)}${entry.docs}`);
  return `${lines.join("\n")}\n\n${plural(errors, "error")}, ${plural(warnings, "warning")}\n`;
}

export async function runCheckCli(argv: readonly string[], io: CheckCliIo): Promise<number> {
  const flags = parseFlags(argv);
  if (flags === undefined) {
    io.stderr(USAGE);
    return EXIT_USAGE;
  }
  if (flags.help) {
    io.stdout(USAGE);
    return EXIT_OK;
  }

  const findings: PreflightCheck[] = [];
  let configurationInvalid = false;
  let rawOrigins: string | undefined;
  try {
    const value = Object.getOwnPropertyDescriptor(io.environment, "GAUNTLET_MCP_ALLOWED_ORIGINS_JSON")?.value as unknown;
    rawOrigins = typeof value === "string" ? value : undefined;
  } catch {
    rawOrigins = undefined;
  }
  const wildcard = mcpWildcardCheck(rawOrigins);
  if (wildcard !== undefined) findings.push(wildcard);

  try {
    const loaded = await loadConfiguredServer(io.environment, io.readConfig === undefined ? {} : { readConfig: io.readConfig });
    listenAddress(io.environment);
    if (loaded.configuration.auth.mode !== "none" && loaded.options.auth?.secret === undefined) {
      throw new TypeError("Authentication requires GAUNTLET_AUTH_SECRET");
    }
    findings.push(...await runPreflightChecks(loaded, {
      probe: flags.probe,
      lookup: io.lookup ?? defaultLookup,
      fetch: io.fetch ?? ((input, init) => fetch(input, init)),
    }));
  } catch (error) {
    configurationInvalid = true;
    findings.push(check("config-invalid", "error", configurationMessage(error)));
  }

  const checks = sortChecks(findings);
  const errors = checks.filter((entry) => entry.severity === "error").length;
  const warnings = checks.filter((entry) => entry.severity === "warning").length;
  io.stdout(flags.json
    ? `${JSON.stringify({ checks, summary: { errors, warnings } }, null, 2)}\n`
    : textReport(checks, errors, warnings));
  if (configurationInvalid) return EXIT_USAGE;
  if (errors > 0 || (flags.strict && warnings > 0)) return EXIT_FINDINGS;
  return EXIT_OK;
}

const entrypoint = process.argv[1];
if (entrypoint !== undefined && import.meta.url === pathToFileURL(resolve(entrypoint)).href) {
  try {
    process.exitCode = await runCheckCli(process.argv.slice(2), {
      environment: process.env,
      readConfig: readFile,
      stdout: (text) => process.stdout.write(text),
      stderr: (text) => process.stderr.write(text),
    });
  } catch {
    process.stderr.write("Gauntlet check failed\n");
    process.exitCode = EXIT_USAGE;
  }
}
