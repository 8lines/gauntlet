import { isIP } from "node:net";
import type { ServerResponse } from "node:http";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  CROSS_SITE_REQUEST_PROBLEM,
  HOST_NOT_ALLOWED_PROBLEM,
  SECURITY_HEADERS,
  sendProblem,
} from "./problem-response.js";

const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const LOOPBACK_HOSTS: readonly string[] = ["localhost", "127.0.0.1", "[::1]"];
const PROBES = new Set(["/health", "/ready"]);
const LABEL = /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/;
const PORT = /^[1-9][0-9]{0,4}$/;

function invalidAllowedHosts(): TypeError {
  return new TypeError("Invalid allowed hosts configuration");
}

interface HostPattern {
  readonly hostname: string;
  /** Undefined matches any port. */
  readonly port?: string;
}

/** Splits `host[:port]`, with IPv6 in brackets; undefined when it is not one. */
function splitHost(value: string): HostPattern | undefined {
  let hostname: string;
  let rest: string;
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    if (end === -1) return undefined;
    hostname = value.slice(0, end + 1);
    rest = value.slice(end + 1);
    if (isIP(hostname.slice(1, -1)) !== 6) return undefined;
  } else {
    const colon = value.indexOf(":");
    hostname = colon === -1 ? value : value.slice(0, colon);
    rest = colon === -1 ? "" : value.slice(colon);
    if (hostname.length === 0 || hostname.length > 253 || !hostname.split(".").every((label) => LABEL.test(label))) {
      return undefined;
    }
  }
  if (rest === "") return { hostname };
  if (!rest.startsWith(":")) return undefined;
  const port = rest.slice(1);
  if (!PORT.test(port) || Number(port) > 65_535) return undefined;
  return { hostname, port };
}

/** The canonical (lowercase, bracketed IPv6) form of one allowed host entry, or undefined. */
function canonicalHost(value: string): string | undefined {
  const pattern = splitHost(value.toLowerCase());
  if (pattern === undefined) return undefined;
  const hostname = pattern.hostname.startsWith("[")
    ? `[${new URL(`http://${pattern.hostname}`).hostname.slice(1, -1)}]`
    : pattern.hostname;
  return pattern.port === undefined ? hostname : `${hostname}:${pattern.port}`;
}

/**
 * Parses `GAUNTLET_ALLOWED_HOSTS`: comma-separated hostnames, IP addresses (IPv6 in brackets) or
 * `host:port` entries, matched case-insensitively. Unset or blank is undefined (no Host check);
 * anything malformed, including an empty entry or a wildcard, fails without echoing the value.
 */
export function parseAllowedHosts(value: string | undefined): readonly string[] | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const hosts = value.split(",").map((entry) => {
    const host = canonicalHost(entry.trim());
    if (host === undefined) throw invalidAllowedHosts();
    return host;
  });
  return Object.freeze(hosts);
}

/** Validates programmatic `allowedHosts` entries with the same rules. */
export function validateAllowedHosts(hosts: readonly string[]): readonly string[] {
  if (!Array.isArray(hosts) || hosts.length === 0) throw invalidAllowedHosts();
  return Object.freeze(hosts.map((entry) => {
    const host = typeof entry === "string" ? canonicalHost(entry.trim()) : undefined;
    if (host === undefined) throw invalidAllowedHosts();
    return host;
  }));
}

/** The Host header as a pattern, or undefined when it is missing or malformed. A trailing dot is ignored. */
function requestHost(header: string | undefined): HostPattern | undefined {
  if (typeof header !== "string") return undefined;
  const pattern = splitHost(header.trim().toLowerCase().replace(/\.(?=:[0-9]+$|$)/, ""));
  if (pattern === undefined) return undefined;
  const hostname = canonicalHost(pattern.hostname);
  return hostname === undefined ? undefined : { hostname, ...(pattern.port === undefined ? {} : { port: pattern.port }) };
}

function matches(patterns: readonly HostPattern[], host: HostPattern): boolean {
  return patterns.some((pattern) => pattern.hostname === host.hostname
    && (pattern.port === undefined || pattern.port === host.port));
}

function patternsOf(hosts: readonly string[]): readonly HostPattern[] {
  return hosts.map((host) => splitHost(host)!);
}

function rawPathname(request: FastifyRequest): string {
  return (request.raw.url ?? "").split("?", 1)[0] ?? "";
}

function isApiOrMcp(pathname: string): "api" | "mcp" | undefined {
  if (pathname === "/mcp" || pathname.startsWith("/mcp/")) return "mcp";
  if (pathname === "/api" || pathname.startsWith("/api/")) return "api";
  return undefined;
}

/** Writes the security headers on the raw response, so hijacked replies keep them too. */
export function applySecurityHeaders(response: ServerResponse): void {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    if (!response.headersSent) response.setHeader(name, value);
  }
}

export interface RequestSecurityOptions {
  /** Validated `GAUNTLET_ALLOWED_HOSTS`; undefined disables the Host check. */
  readonly allowedHosts?: readonly string[];
  /** `auth.publicUrl` when authentication is on: allowed as a Host and as an Origin. */
  readonly publicUrl?: URL;
  /** Exact origins the MCP endpoint accepts; it answers for them itself. */
  readonly mcpAllowedOrigins?: readonly string[];
}

/** The Origin's host with its effective port, or undefined when it is not an HTTP(S) origin. */
function originHost(origin: string): { readonly url: URL; readonly host: HostPattern } | undefined {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return undefined;
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:")
    || url.username !== ""
    || url.password !== ""
    || url.pathname !== "/"
    || url.search !== ""
    || url.hash !== "") {
    return undefined;
  }
  const port = url.port === "" ? (url.protocol === "https:" ? "443" : "80") : url.port;
  return { url, host: { hostname: url.hostname, port } };
}

function sameHost(origin: { readonly url: URL; readonly host: HostPattern }, hostHeader: string | undefined): boolean {
  const host = requestHost(hostHeader);
  if (host === undefined) return false;
  const port = host.port ?? (origin.url.protocol === "https:" ? "443" : "80");
  return host.hostname === origin.host.hostname && port === origin.host.port;
}

function rejectCrossSite(kind: "api" | "mcp", reply: FastifyReply): FastifyReply {
  if (kind === "mcp") {
    return reply.code(403).header("cache-control", "no-store")
      .send({ jsonrpc: "2.0", error: { code: -32000, message: "Cross-site request rejected" } });
  }
  return sendProblem(reply, CROSS_SITE_REQUEST_PROBLEM);
}

/**
 * Hooks every request, before routing and authentication:
 *
 * - adds the security headers to every response;
 * - with allowed hosts, answers any other `Host` with 421, except the `/health` and `/ready`
 *   probes, so a DNS-rebound name cannot reach the API from a browser;
 * - refuses unsafe methods on `/api` and `/mcp` sent cross-site: `Sec-Fetch-Site: cross-site`,
 *   or an `Origin` that is neither this request's `Host`, an allowed host, nor `auth.publicUrl`.
 *   This holds with authentication off too, where a page on another site could otherwise post a
 *   form (`text/plain`, `multipart/form-data`) to the API. A request carrying `Authorization`
 *   is exempt: a browser sends that header cross-site only after a CORS preflight Gauntlet never
 *   grants. Origins in the MCP allow-list are left to the MCP endpoint's own check.
 */
export function registerRequestSecurity(app: FastifyInstance, options: RequestSecurityOptions): void {
  const configured = options.allowedHosts === undefined ? undefined : validateAllowedHosts(options.allowedHosts);
  const publicHost = options.publicUrl === undefined ? undefined : canonicalHost(options.publicUrl.host);
  const configuredPatterns = configured === undefined ? undefined : patternsOf(configured);
  const allowedHosts = configured === undefined
    ? undefined
    : patternsOf([...LOOPBACK_HOSTS, ...configured, ...(publicHost === undefined ? [] : [publicHost])]);
  const publicOrigin = options.publicUrl?.origin;
  const mcpOrigins = new Set(options.mcpAllowedOrigins ?? []);

  app.addHook("onRequest", async (request, reply) => {
    applySecurityHeaders(reply.raw);
    const pathname = rawPathname(request);

    if (allowedHosts !== undefined && !PROBES.has(pathname)) {
      const host = requestHost(request.headers.host);
      if (host === undefined || !matches(allowedHosts, host)) return sendProblem(reply, HOST_NOT_ALLOWED_PROBLEM);
    }

    if (!UNSAFE_METHODS.has(request.method)) return;
    const kind = isApiOrMcp(pathname);
    if (kind === undefined || request.headers.authorization !== undefined) return;
    const origin = request.headers.origin;
    if (kind === "mcp" && typeof origin === "string" && mcpOrigins.has(origin)) return;
    if (request.headers["sec-fetch-site"] === "cross-site") return rejectCrossSite(kind, reply);
    if (origin === undefined) return;
    if (typeof origin !== "string") return rejectCrossSite(kind, reply);
    if (publicOrigin !== undefined && origin === publicOrigin) return;
    const parsed = originHost(origin);
    if (parsed === undefined) return rejectCrossSite(kind, reply);
    if (sameHost(parsed, request.headers.host)) return;
    if (configuredPatterns !== undefined && matches(configuredPatterns, parsed.host)) return;
    return rejectCrossSite(kind, reply);
  });
}
