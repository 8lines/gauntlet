import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Run, TargetState } from "@8lines/gauntlet-protocol";
import type { FastifyInstance } from "fastify";

/** Prometheus text exposition format, version 0.0.4. */
export const METRICS_CONTENT_TYPE = "text/plain; version=0.0.4; charset=utf-8";
/** New label combinations past this many per metric are dropped, so a misbehaving adapter cannot grow memory. */
export const MAX_SERIES_PER_METRIC = 1000;
/** Run duration buckets in seconds, from a quick reset to an hour-long job. */
const DURATION_BUCKETS = Object.freeze([0.1, 0.5, 1, 5, 15, 30, 60, 300, 900, 3600]);
const TARGET_STATES: readonly (TargetState | "unknown")[] = Object.freeze(["online", "degraded", "incompatible", "offline", "unknown"]);
const TERMINAL_STATES = new Set<Run["state"]>(["succeeded", "failed", "partial", "cancelled", "timed_out", "expired"]);
const LOGIN_ROUTE = "/api/v1/auth/login";

type Labels = Readonly<Record<string, string>>;

export interface TargetStateSample {
  readonly id: string;
  readonly state?: TargetState;
}

export interface ServerMetrics {
  /** Records the transition from the stored projection (`previous`, undefined for a new run) to `current`. */
  runSaved(targetId: string, previous: Run | undefined, current: Run): void;
  mcpToolCall(tool: string, outcome: "ok" | "error"): void;
  /** Counts every response by route template and status; must be called before routes are added. */
  instrument(app: FastifyInstance): void;
  /** Read at every scrape; probes adapters whose snapshot is older than the manifest cache. */
  setTargetSource(source: () => Promise<readonly TargetStateSample[]>): void;
  render(): Promise<string>;
  /**
   * Serves `GET /metrics` on its own listener, without authentication: keep the port off any
   * public ingress. Every other path or method is 404.
   */
  listen(host: string, port: number): Promise<AddressInfo>;
  /** Stops the listener, if any. */
  close(): Promise<void>;
}

function escapeLabel(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, "\\\"").replace(/\n/g, "\\n");
}

function labelText(labels: Labels): string {
  const entries = Object.entries(labels);
  return entries.length === 0 ? "" : `{${entries.map(([name, value]) => `${name}="${escapeLabel(value)}"`).join(",")}}`;
}

function header(name: string, type: string, help: string): string {
  return `# HELP ${name} ${help}\n# TYPE ${name} ${type}\n`;
}

class Family {
  readonly series = new Map<string, { readonly labels: Labels; value: number }>();

  constructor(readonly name: string, readonly type: "counter" | "gauge", readonly help: string) {}

  add(labels: Labels, delta = 1): void {
    const key = labelText(labels);
    const entry = this.series.get(key);
    if (entry !== undefined) entry.value += delta;
    else if (this.series.size < MAX_SERIES_PER_METRIC) this.series.set(key, { labels, value: delta });
  }

  render(): string {
    let text = header(this.name, this.type, this.help);
    for (const [key, { value }] of this.series) text += `${this.name}${key} ${value}\n`;
    return text;
  }
}

class Histogram {
  readonly series = new Map<string, { readonly labels: Labels; readonly counts: number[]; sum: number; count: number }>();

  constructor(readonly name: string, readonly help: string, readonly buckets: readonly number[]) {}

  observe(labels: Labels, value: number): void {
    const key = labelText(labels);
    let entry = this.series.get(key);
    if (entry === undefined) {
      if (this.series.size >= MAX_SERIES_PER_METRIC) return;
      entry = { labels, counts: this.buckets.map(() => 0), sum: 0, count: 0 };
      this.series.set(key, entry);
    }
    this.buckets.forEach((bound, index) => { if (value <= bound) entry.counts[index]! += 1; });
    entry.sum += value;
    entry.count += 1;
  }

  render(): string {
    let text = header(this.name, "histogram", this.help);
    for (const [key, entry] of this.series) {
      this.buckets.forEach((bound, index) => {
        text += `${this.name}_bucket${labelText({ ...entry.labels, le: String(bound) })} ${entry.counts[index]}\n`;
      });
      text += `${this.name}_bucket${labelText({ ...entry.labels, le: "+Inf" })} ${entry.count}\n`;
      text += `${this.name}_sum${key} ${entry.sum}\n${this.name}_count${key} ${entry.count}\n`;
    }
    return text;
  }
}

function durationSeconds(run: Run): number | undefined {
  const end = Date.parse(run.completedAt ?? run.updatedAt);
  const start = Date.parse(run.createdAt);
  const seconds = (end - start) / 1000;
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
}

export function createServerMetrics(): ServerMetrics {
  const runsCreated = new Family("gauntlet_runs_created_total", "counter", "Runs created through Gauntlet.");
  const runsCompleted = new Family("gauntlet_runs_completed_total", "counter", "Runs Gauntlet observed reaching a terminal state.");
  const runDuration = new Histogram("gauntlet_run_duration_seconds", "Time from run creation to completion, from the adapter's timestamps.", DURATION_BUCKETS);
  const inFlight = new Family("gauntlet_runs_in_flight", "gauge", "Runs last seen queued or running.");
  const httpRequests = new Family("gauntlet_http_requests_total", "counter", "HTTP responses by route template and status.");
  const mcpToolCalls = new Family("gauntlet_mcp_tool_calls_total", "counter", "MCP tool calls by tool and outcome.");
  const loginFailures = new Family("gauntlet_login_failures_total", "counter", "Rejected sign-in attempts.");
  let targetSource: () => Promise<readonly TargetStateSample[]> = async () => [];
  let server: Server | undefined;

  const metrics: ServerMetrics = {
    runSaved(targetId, previous, current) {
      if (previous !== undefined && TERMINAL_STATES.has(previous.state)) return;
      const labels = { target: targetId, operation: current.operationId };
      if (previous === undefined) runsCreated.add(labels);
      if (!TERMINAL_STATES.has(current.state)) {
        if (previous === undefined) inFlight.add({ target: targetId });
        return;
      }
      if (previous !== undefined) inFlight.add({ target: targetId }, -1);
      runsCompleted.add({ ...labels, state: current.state });
      const seconds = durationSeconds(current);
      if (seconds !== undefined) runDuration.observe(labels, seconds);
    },

    mcpToolCall(tool, outcome) {
      mcpToolCalls.add({ tool, outcome });
    },

    instrument(app) {
      app.addHook("onResponse", async (request, reply) => {
        // The route template, never the raw path; unmatched paths share one series.
        const route = request.routeOptions.url ?? "unmatched";
        httpRequests.add({ route, status: String(reply.statusCode) });
        if (route === LOGIN_ROUTE && request.method === "POST") {
          if (reply.statusCode === 401) loginFailures.add({ reason: "invalid_credentials" });
          else if (reply.statusCode === 429) loginFailures.add({ reason: "rate_limited" });
        }
      });
    },

    setTargetSource(source) {
      targetSource = source;
    },

    async render() {
      const targets = new Family("gauntlet_target_state", "gauge", "1 for each target's current state: online, degraded, incompatible, offline or unknown.");
      for (const { id, state } of await targetSource()) {
        for (const candidate of TARGET_STATES) targets.add({ target: id, state: candidate }, candidate === (state ?? "unknown") ? 1 : 0);
      }
      return [runsCreated, runsCompleted, runDuration, inFlight, targets, httpRequests, mcpToolCalls, loginFailures]
        .map((family) => family.render())
        .join("");
    },

    async listen(host, port) {
      if (server !== undefined) throw new TypeError("Metrics listener already started");
      const listener = createServer((request, response) => {
        response.setHeader("cache-control", "no-store");
        response.setHeader("x-content-type-options", "nosniff");
        if (request.method !== "GET" || request.url?.split("?")[0] !== "/metrics") {
          response.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found\n");
          return;
        }
        metrics.render().then(
          (body) => response.writeHead(200, { "content-type": METRICS_CONTENT_TYPE }).end(body),
          () => response.writeHead(500, { "content-type": "text/plain; charset=utf-8" }).end("Metrics unavailable\n"),
        );
      });
      await new Promise<void>((resolveListen, rejectListen) => {
        listener.once("error", rejectListen);
        listener.listen(port, host, () => {
          listener.off("error", rejectListen);
          resolveListen();
        });
      });
      server = listener;
      return listener.address() as AddressInfo;
    },

    async close() {
      const listener = server;
      server = undefined;
      if (listener === undefined) return;
      listener.closeAllConnections();
      await new Promise<void>((resolveClose) => listener.close(() => resolveClose()));
    },
  };
  return metrics;
}
