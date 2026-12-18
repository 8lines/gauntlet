import { isIP } from "node:net";
import type { CreateAppOptions } from "./app.js";
import type { ServerConfiguration } from "./config.js";
import type { StaticTargetConfig } from "./static-target-provider.js";

export type CheckSeverity = "error" | "warning" | "info";

export type CheckId =
  | "config-invalid"
  | "environment-name-ambiguous"
  | "auth-disabled"
  | "auth-secret-weak"
  | "auth-public-url-plaintext"
  | "mcp-without-auth"
  | "mcp-token-unscoped"
  | "mcp-origin-wildcard"
  | "allowed-hosts-unset"
  | "metrics-listener-unauthenticated"
  | "adapter-public-address"
  | "adapter-on-public-origin"
  | "adapter-reachable-publicly"
  | "webhook-plaintext";

export interface PreflightCheck {
  readonly id: CheckId;
  readonly severity: CheckSeverity;
  readonly message: string;
  /** Repository-relative documentation anchor. */
  readonly docs: string;
}

export function check(id: CheckId, severity: CheckSeverity, message: string): PreflightCheck {
  return Object.freeze({ id, severity, message, docs: `docs/safety/hardening.md#${id}` });
}

/** Adapter v1 routes are always below this prefix of the adapter origin. */
export const ADAPTER_PREFIX = "/_gauntlet/v1";

/** Public-origin paths that must never answer as an adapter: canonical and normalization variants. */
export const PUBLIC_PROBE_PATHS: readonly string[] = Object.freeze([
  `${ADAPTER_PREFIX}/health`,
  `${ADAPTER_PREFIX}/manifest`,
  `/${ADAPTER_PREFIX}/health`,
  "/%5Fgauntlet/v1/health",
]);

const PROBE_TIMEOUT_MS = 5_000;
const MAX_PROBE_BODY_BYTES = 64 * 1024;
const AMBIGUOUS_TOKEN = /(^|[._:-])(main|master|release|primary|default|customer|www)($|[._:-])/i;
const LOOPBACK_NAMES = new Set(["localhost"]);

export type Lookup = (hostname: string) => Promise<readonly string[]>;
export type ProbeFetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface PreflightInput {
  readonly configuration: ServerConfiguration;
  readonly options: CreateAppOptions;
  /** The internal metrics listener, when `GAUNTLET_METRICS_ENABLED` is true. */
  readonly metrics?: { readonly host: string; readonly port: number };
}

export interface PreflightDependencies {
  readonly probe: boolean;
  readonly lookup: Lookup;
  readonly fetch: ProbeFetch;
}

function ipv4Octets(address: string): readonly number[] {
  return address.split(".").map(Number);
}

/** The eight 16-bit groups of an IPv6 address, including an embedded IPv4 tail. */
function ipv6Groups(address: string): readonly number[] {
  let text = address.toLowerCase();
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (tail !== null) {
    const [a, b, c, d] = ipv4Octets(tail[1]!) as [number, number, number, number];
    text = `${text.slice(0, tail.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, rest] = text.includes("::") ? text.split("::") as [string, string] : [text, undefined];
  const left = head === "" ? [] : head.split(":");
  const right = rest === undefined || rest === "" ? [] : rest.split(":");
  const fill = rest === undefined ? [] : Array<string>(8 - left.length - right.length).fill("0");
  return [...left, ...fill, ...right].map((group) => Number.parseInt(group, 16));
}

function isPublicIpv4(address: string): boolean {
  const [a, b] = ipv4Octets(address) as [number, number];
  if (a === 0) return false; // "this network", unroutable
  if (a === 10 || a === 127) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 169 && b === 254) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  return true;
}

/**
 * Whether an IP address is publicly routable for this check: anything outside loopback,
 * RFC 1918, link-local (169.254/16), CGNAT (100.64/10), the unspecified address, `::1`,
 * unique-local (fc00::/7) and link-local IPv6 (fe80::/10). IPv4-mapped IPv6 uses the IPv4 rules.
 */
export function isPublicAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) return isPublicIpv4(address);
  if (version !== 6) return false;
  const groups = ipv6Groups(address);
  if (groups.every((group) => group === 0)) return false;
  if (groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1) return false;
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    const high = groups[6]!;
    const low = groups[7]!;
    return isPublicIpv4(`${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`);
  }
  if ((groups[0]! & 0xfe00) === 0xfc00) return false;
  if ((groups[0]! & 0xffc0) === 0xfe80) return false;
  return true;
}

/** A URL hostname without IPv6 brackets. */
function bareHostname(url: URL): string {
  return url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname;
}

export function isLoopbackHost(url: URL): boolean {
  const host = bareHostname(url);
  if (LOOPBACK_NAMES.has(host) || host.endsWith(".localhost")) return true;
  if (isIP(host) === 4) return ipv4Octets(host)[0] === 127;
  return isIP(host) === 6 && ipv6Groups(host).slice(0, 7).every((group) => group === 0) && ipv6Groups(host)[7] === 1;
}

function isPlaintextRemote(url: URL): boolean {
  return url.protocol === "http:" && !isLoopbackHost(url);
}

export function environmentChecks(configuration: ServerConfiguration): PreflightCheck[] {
  const checks: PreflightCheck[] = [];
  const instance = configuration.instance.environment.name;
  if (AMBIGUOUS_TOKEN.test(instance)) {
    checks.push(check("environment-name-ambiguous", "warning",
      `The instance environment name "${instance}" contains a token that often names a production or shared environment.`));
  }
  for (const target of configuration.targets) {
    const name = target.expectedEnvironment.name;
    if (AMBIGUOUS_TOKEN.test(name)) {
      checks.push(check("environment-name-ambiguous", "warning",
        `Target ${target.id} expects the environment name "${name}", which contains a token that often names a production or shared environment.`));
    }
  }
  return checks;
}

function distinctBytes(secret: Buffer): number {
  return new Set(secret).size;
}

export function authChecks(input: PreflightInput): PreflightCheck[] {
  const auth = input.configuration.auth;
  if (auth.mode === "none") {
    return [check("auth-disabled", "warning", "Authentication is off (auth.mode: none): anyone who can reach Gauntlet can run every operation.")];
  }
  const checks: PreflightCheck[] = [];
  const secret = input.options.auth?.secret;
  if (secret !== undefined && distinctBytes(secret) < 16) {
    checks.push(check("auth-secret-weak", "error",
      "GAUNTLET_AUTH_SECRET has too little variety to be random; generate one with node dist/auth-cli.js generate-secret."));
  }
  if (isPlaintextRemote(auth.publicUrl)) {
    checks.push(check("auth-public-url-plaintext", "warning",
      `auth.publicUrl (${auth.publicUrl.origin}) uses plain HTTP on a non-loopback host, so passwords and session cookies travel unencrypted.`));
  }
  return checks;
}

export function mcpChecks(input: PreflightInput): PreflightCheck[] {
  const mcp = input.options.mcp ?? { enabled: false };
  const checks: PreflightCheck[] = [];
  if (mcp.enabled && input.configuration.auth.mode === "none") {
    checks.push(check("mcp-without-auth", "warning", "The MCP endpoint is enabled while authentication is off."));
  }
  const auth = input.configuration.auth;
  const unscoped = auth.mode === "password" ? [...auth.tokens.values()].filter(({ scope }) => scope === undefined) : [];
  // Information only: full access stays the default for tokens, so this must not fail --strict runs.
  if (mcp.enabled && unscoped.length > 0) {
    checks.push(check("mcp-token-unscoped", "info",
      `The MCP endpoint is enabled and API tokens with full access exist: ${unscoped.map(({ name }) => name).join(", ")}. Give the tokens of MCP clients a scope.`));
  }
  const plaintext = (mcp.allowedOrigins ?? []).filter((origin) => isPlaintextRemote(new URL(origin)));
  if (plaintext.length > 0) {
    checks.push(check("mcp-origin-wildcard", "warning",
      `GAUNTLET_MCP_ALLOWED_ORIGINS_JSON allows plain HTTP origins on non-loopback hosts: ${plaintext.join(", ")}.`));
  }
  return checks;
}

/**
 * Inspects `GAUNTLET_MCP_ALLOWED_ORIGINS_JSON` before validation, which refuses `*` and `null`
 * outright: the report then names the cause next to `config-invalid`.
 */
export function mcpWildcardCheck(rawOrigins: string | undefined): PreflightCheck | undefined {
  if (rawOrigins === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawOrigins);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed) || !parsed.some((origin) => origin === "*" || origin === "null")) return undefined;
  return check("mcp-origin-wildcard", "error",
    "GAUNTLET_MCP_ALLOWED_ORIGINS_JSON contains \"*\" or \"null\"; list exact origins instead.");
}

export function allowedHostsChecks(input: PreflightInput): PreflightCheck[] {
  if (input.configuration.auth.mode !== "none" || input.options.allowedHosts !== undefined) return [];
  return [check("allowed-hosts-unset", "warning",
    "Authentication is off and GAUNTLET_ALLOWED_HOSTS is unset, so a DNS-rebinding page can reach the API through any host name.")];
}

/** Loopback, a private IP literal, or a name that only resolves inside a private network. */
function isPrivateHost(url: URL): boolean {
  const host = bareHostname(url);
  if (isLoopbackHost(url)) return true;
  if (isIP(host) !== 0) return !isPublicAddress(host);
  return !host.includes(".") || host.endsWith(".internal") || host.endsWith(".local");
}

export function webhookChecks(input: PreflightInput): PreflightCheck[] {
  return (input.options.notifications?.webhooks ?? [])
    .filter(({ url }) => url.protocol === "http:" && !isPrivateHost(url))
    .map(({ id, url }) => check("webhook-plaintext", "warning",
      `Webhook ${id} posts run notifications over plain HTTP to ${url.host}, so its URL and payloads cross the network unencrypted.`));
}

export function metricsChecks(input: PreflightInput): PreflightCheck[] {
  const host = input.metrics?.host;
  if (host === undefined || host === "localhost" || host === "::1" || host.startsWith("127.")) return [];
  const message = `The metrics listener on ${host}:${input.metrics!.port} has no authentication; `
    + "expose that port only to the Prometheus scraper, never through a public ingress or load balancer.";
  return [check("metrics-listener-unauthenticated", isPublicAddress(host) ? "warning" : "info", message)];
}

async function addressChecks(target: StaticTargetConfig, dependencies: PreflightDependencies): Promise<PreflightCheck[]> {
  const url = new URL(target.adapterUrl);
  const host = bareHostname(url);
  if (isIP(host) !== 0) {
    return isPublicAddress(host)
      ? [check("adapter-public-address", "error", `Target ${target.id}: the adapter URL uses the public address ${host}.`)]
      : [];
  }
  if (!dependencies.probe) return [];
  let addresses: readonly string[];
  try {
    addresses = await dependencies.lookup(host);
  } catch {
    return [check("adapter-public-address", "info", `Target ${target.id}: the adapter host ${host} could not be resolved from here.`)];
  }
  const public_ = addresses.filter(isPublicAddress);
  return public_.length === 0
    ? []
    : [check("adapter-public-address", "error",
      `Target ${target.id}: the adapter host ${host} resolves to the public address ${public_.join(", ")}.`)];
}

function publicOriginCheck(target: StaticTargetConfig): PreflightCheck[] {
  if (target.publicUrl === undefined) return [];
  return new URL(target.adapterUrl).origin === new URL(target.publicUrl).origin
    ? [check("adapter-on-public-origin", "error",
      `Target ${target.id}: the adapter URL is the target's public origin ${target.publicUrl}, which testers' browsers use.`)]
    : [];
}

async function boundedJson(response: Response): Promise<unknown> {
  if (response.body === null) return undefined;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_PROBE_BODY_BYTES) return undefined;
      chunks.push(value);
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    return undefined;
  }
}

/** A 2xx Adapter v1 health or manifest document, or a 503 `adapter-disabled` problem. */
async function looksLikeAdapter(response: Response): Promise<boolean> {
  if (!(response.status >= 200 && response.status < 300) && response.status !== 503) return false;
  const body = await boundedJson(response);
  if (body === null || typeof body !== "object" || Array.isArray(body)) return false;
  const record = body as Record<string, unknown>;
  if (response.status === 503) return record.type === "urn:gauntlet:problem:adapter-disabled";
  return typeof record.protocolVersion === "string" && /^1\./.test(record.protocolVersion);
}

async function reachabilityChecks(target: StaticTargetConfig, dependencies: PreflightDependencies): Promise<PreflightCheck[]> {
  if (!dependencies.probe || target.publicUrl === undefined) return [];
  const origin = new URL(target.publicUrl).origin;
  const reachable: string[] = [];
  for (const path of PUBLIC_PROBE_PATHS) {
    try {
      const response = await dependencies.fetch(`${origin}${path}`, {
        method: "GET",
        headers: { accept: "application/json" },
        redirect: "manual",
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
      if (await looksLikeAdapter(response)) reachable.push(path);
    } catch {
      // Unreachable, refused or timed out: the public origin does not serve the adapter.
    }
  }
  return reachable.length === 0
    ? []
    : [check("adapter-reachable-publicly", "error",
      `Target ${target.id}: the public origin ${origin} answers as an Adapter v1 adapter at ${reachable.join(", ")}.`)];
}

export async function targetChecks(input: PreflightInput, dependencies: PreflightDependencies): Promise<PreflightCheck[]> {
  const checks: PreflightCheck[] = [];
  for (const target of input.configuration.targets) {
    checks.push(...await addressChecks(target, dependencies));
    checks.push(...publicOriginCheck(target));
    checks.push(...await reachabilityChecks(target, dependencies));
  }
  return checks;
}

const SEVERITY_ORDER: Readonly<Record<CheckSeverity, number>> = { error: 0, warning: 1, info: 2 };

/** Every check against a configuration that loaded, errors first, otherwise in check order. */
export async function runPreflightChecks(input: PreflightInput, dependencies: PreflightDependencies): Promise<PreflightCheck[]> {
  const checks = [
    ...environmentChecks(input.configuration),
    ...authChecks(input),
    ...mcpChecks(input),
    ...allowedHostsChecks(input),
    ...webhookChecks(input),
    ...metricsChecks(input),
    ...await targetChecks(input, dependencies),
  ];
  return sortChecks(checks);
}

export function sortChecks(checks: readonly PreflightCheck[]): PreflightCheck[] {
  return [...checks].sort((left, right) => SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity]);
}
