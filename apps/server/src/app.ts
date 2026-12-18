import {
  createAdapterClient,
  type AdapterClientOptions,
} from "@8lines/gauntlet-dashboard-client";
import {
  assertNonProductionEnvironment,
  type CapabilityId,
  type EnvironmentDescriptor,
  type ProfileId,
} from "@8lines/gauntlet-protocol";
import { lstat, readFile } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import { createAccessControl } from "./access.js";
import { AUTH_DISABLED, type AuthConfiguration } from "./auth/config.js";
import { registerAuth } from "./auth/index.js";
import { basePathRouting, injectBasePath, parseBasePath } from "./base-path.js";
import { createDataSourceService } from "./data-source-service.js";
import { openDatabase } from "./database.js";
import { registerMcp, validateMcpOptions, type McpOptions } from "./mcp.js";
import { createRunNotifier, type NotificationOptions, type RunNotifier, type RunNotifierTiming } from "./notifications.js";
import type { ServerMetrics } from "./metrics.js";
import { createInMemoryGauntletStore } from "./in-memory-gauntlet-store.js";
import { createManifestService } from "./manifest-service.js";
import {
  configureProblemResponses,
  sendBadUrlProblem,
  sendClientErrorProblem,
} from "./problem-response.js";
import { registerPinRoutes } from "./pin-routes.js";
import { registerRoutes } from "./routes.js";
import {
  createSqliteRunHistory,
  DEFAULT_RUN_HISTORY_MAX_AGE_DAYS,
  DEFAULT_RUN_HISTORY_MAX_RUNS,
  type RunHistoryRetention,
} from "./run-history.js";
import { createRunProxyService } from "./run-proxy-service.js";
import { createScheduler, validateSchedules } from "./scheduler.js";
import { createSqlitePinStore } from "./sqlite-pin-store.js";
import { createStaticTargetProvider } from "./static-target-provider.js";
import { createTargetRegistry } from "./target-registry.js";
import { registerRequestSecurity, validateAllowedHosts } from "./request-security.js";
import { contentSecurityPolicy, FRAME_ANCESTORS_NONE, registerWidget, type WidgetOptions } from "./widget.js";

const DEFAULT_MAX_UPLOAD_BYTES = 16 * 1024 * 1024;
const MAX_MULTIPART_OVERHEAD_BYTES = 64 * 1024;

/** Time a client has to send a complete request, headers and body; responses may stream longer. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 120_000;
/** Node's default time to receive the request headers. */
const DEFAULT_HEADERS_TIMEOUT_MS = 60_000;
/** How often Node checks connections against the request timeout at most (its own default). */
const MAX_CONNECTIONS_CHECK_INTERVAL_MS = 30_000;

export const DASHBOARD_FRAME_POLICY = FRAME_ANCESTORS_NONE;
export const DASHBOARD_CONTENT_SECURITY_POLICY = contentSecurityPolicy(DASHBOARD_FRAME_POLICY);

export interface CreateAppOptions {
  readonly environment: EnvironmentDescriptor;
  readonly targets: unknown;
  /** Operator schedules, the configuration file's `schedules`; omitted ⇒ none. */
  readonly schedules?: unknown;
  readonly fetch?: AdapterClientOptions["fetch"];
  readonly clock?: () => Date;
  readonly supportedProfiles?: readonly ProfileId[];
  readonly supportedCapabilities?: readonly CapabilityId[];
  readonly bodyLimit?: number;
  readonly maxUploadBytes?: number;
  /**
   * URL path prefix every route is served under, such as `/tester`; requests arrive with it.
   * `/health` and `/ready` also answer at the root. Omitted or `""` ⇒ served at the root.
   */
  readonly basePath?: string;
  /** Directory containing the built dashboard. Omitted ⇒ the server exposes the API only. */
  readonly dashboardDir?: string;
  /** Opt-in MCP endpoint sharing the control-plane services and store. */
  readonly mcp?: McpOptions;
  /** Embeddable widget; omitted ⇒ disabled and every /widget path is 404. */
  readonly widget?: WidgetOptions;
  /** Authentication; omitted ⇒ disabled. Any mode other than `none` needs the signing secret. */
  readonly auth?: AuthOptions;
  /**
   * `GAUNTLET_ALLOWED_HOSTS`: hostnames or `host:port` entries a request's `Host` must match,
   * besides loopback names and the host of `auth.publicUrl`. Omitted ⇒ any Host is accepted.
   */
  readonly allowedHosts?: readonly string[];
  /** Milliseconds a client has to send a complete request; defaults to two minutes. */
  readonly requestTimeout?: number;
  /**
   * Existing, writable directory for Gauntlet's SQLite database (`gauntlet.sqlite`), which holds
   * pinned operations and the run history. Omitted ⇒ the database is in memory and is lost on restart.
   */
  readonly dataDir?: string;
  /** Run history retention; each limit defaults to `DEFAULT_RUN_HISTORY_*`. */
  readonly runHistory?: Partial<RunHistoryRetention>;
  /** Outbound run webhooks with their resolved URLs and secrets; omitted ⇒ none. */
  readonly notifications?: NotificationOptions;
  /** Overrides webhook delivery and fallback-read timing; for tests. */
  readonly notificationTiming?: RunNotifierTiming;
  /** Records Prometheus metrics, served on their own listener (`metrics.listen`) and closed with the app. */
  readonly metrics?: ServerMetrics;
}

export interface AuthOptions {
  readonly configuration: AuthConfiguration;
  /** Decoded `GAUNTLET_AUTH_SECRET`. */
  readonly secret?: Buffer;
}

export async function createApp(options: CreateAppOptions): Promise<FastifyInstance> {
  assertNonProductionEnvironment(options.environment);
  const basePath = parseBasePath(options.basePath ?? "");
  const routing = basePathRouting(basePath);
  const mcp = validateMcpOptions(options.mcp ?? { enabled: false });
  const auth = options.auth ?? { configuration: AUTH_DISABLED };
  if (auth.configuration.mode !== "none" && auth.secret === undefined) {
    throw new TypeError("Authentication requires GAUNTLET_AUTH_SECRET");
  }
  const allowedHosts = options.allowedHosts === undefined ? undefined : validateAllowedHosts(options.allowedHosts);
  const requestTimeout = options.requestTimeout ?? DEFAULT_REQUEST_TIMEOUT_MS;
  if (!Number.isSafeInteger(requestTimeout) || requestTimeout <= 0) {
    throw new TypeError("requestTimeout must be a positive safe integer");
  }
  const clock = options.clock ?? (() => new Date());
  const maxUploadBytes = options.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
  if (!Number.isSafeInteger(maxUploadBytes)
    || maxUploadBytes <= 0
    || maxUploadBytes > Number.MAX_SAFE_INTEGER - MAX_MULTIPART_OVERHEAD_BYTES) {
    throw new TypeError("maxUploadBytes must be a positive safe integer");
  }
  const targetProvider = createStaticTargetProvider(options.targets);
  const registry = createTargetRegistry([targetProvider]);
  const schedules = validateSchedules(options.schedules ?? [], new Set(targetProvider.targets().map(({ id }) => id)));
  const store = createInMemoryGauntletStore();
  const client = createAdapterClient({
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    maxUploadBytes,
  });
  const manifests = createManifestService({
    registry,
    client,
    store,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.supportedProfiles === undefined ? {} : { supportedProfiles: options.supportedProfiles }),
    ...(options.supportedCapabilities === undefined ? {} : { supportedCapabilities: options.supportedCapabilities }),
  });
  const retention: RunHistoryRetention = {
    maxRuns: options.runHistory?.maxRuns ?? DEFAULT_RUN_HISTORY_MAX_RUNS,
    maxAgeDays: options.runHistory?.maxAgeDays ?? DEFAULT_RUN_HISTORY_MAX_AGE_DAYS,
  };
  if (!Object.values(retention).every((value) => Number.isSafeInteger(value) && value > 0)) {
    throw new TypeError("Run history limits must be positive safe integers");
  }

  const database = openDatabase({
    clock,
    ...(options.dataDir === undefined ? {} : { dataDir: options.dataDir }),
  });

  // Closed by the Fastify onClose hook, or here when composition fails before there is an app to close.
  let notifier: RunNotifier | undefined;
  try {
    const history = createSqliteRunHistory(database, retention, clock);
    notifier = options.notifications === undefined || options.notifications.webhooks.length === 0
      ? undefined
      : createRunNotifier({
          environment: options.environment,
          basePath,
          notifications: options.notifications,
          refresh: (targetId, runId) => runs.get(targetId, runId),
          ...(options.notificationTiming === undefined ? {} : { timing: options.notificationTiming }),
        });
    const runs = createRunProxyService({
      registry,
      client,
      manifests,
      store,
      history,
      ...(options.clock === undefined ? {} : { clock: options.clock }),
      ...(notifier === undefined ? {} : { onProjection: notifier.observe }),
      ...(options.metrics === undefined ? {} : { metrics: options.metrics }),
    });
    options.metrics?.setTargetSource(() => manifests.listTargets());
    const app = Fastify({
      logger: false,
      exposeHeadRoutes: false,
      bodyLimit: options.bodyLimit ?? 1024 * 1024,
      // Bounds slow request bodies only: Node stops the clock once a request is fully received,
      // so long-lived responses such as run event streams are unaffected.
      requestTimeout,
      // Node ignores a request timeout shorter than the headers timeout, so bound that one too.
      http: {
        headersTimeout: Math.min(DEFAULT_HEADERS_TIMEOUT_MS, requestTimeout),
        connectionsCheckingInterval: Math.min(MAX_CONNECTIONS_CHECK_INTERVAL_MS, Math.max(10, Math.floor(requestTimeout / 4))),
      },
      clientErrorHandler: (error, socket) => sendClientErrorProblem(socket, error),
      routerOptions: {
        onBadUrl: (_path, _request, response) => sendBadUrlProblem(response),
      },
      ...(routing.rewriteUrl === undefined ? {} : { rewriteUrl: routing.rewriteUrl }),
    });
    registerRequestSecurity(app, {
      ...(allowedHosts === undefined ? {} : { allowedHosts }),
      ...(auth.configuration.mode === "none" ? {} : { publicUrl: auth.configuration.publicUrl }),
      ...(mcp.allowedOrigins === undefined ? {} : { mcpAllowedOrigins: mcp.allowedOrigins }),
    });
    routing.install(app);
    options.metrics?.instrument(app);
    app.addHook("onClose", async () => {
      notifier?.close();
      if (database.isOpen) database.close();
      await options.metrics?.close();
    });
    app.addContentTypeParser(
      /^multipart\/form-data(?:\s*;|$)/i,
      { parseAs: "buffer", bodyLimit: maxUploadBytes + MAX_MULTIPART_OVERHEAD_BYTES },
      (_request, body, done) => done(null, body),
    );
    const dashboard = await registerDashboard(app, options.dashboardDir, basePath);
    await registerWidget(app, options.widget ?? { enabled: false }, targetProvider.targets(), basePath);
    configureProblemResponses(app, dashboard === undefined ? {} : { spaFallback: (_request, reply) => dashboard.sendIndex(reply) });
    registerAuth(app, { ...auth, clock, basePath });
    const dataSources = createDataSourceService(client, manifests);
    const scheduler = createScheduler({ schedules, runs });
    app.addHook("onClose", async () => scheduler.stop());
    const services = createAccessControl({ dataSources, manifests, runs, history, schedules: scheduler }, store);
    registerRoutes(app, { services, maxUploadBytes });
    registerPinRoutes(app, { pins: createSqlitePinStore(database), registry, clock });
    registerMcp(app, {
      services,
      maxUploadBytes,
      ...(options.metrics === undefined ? {} : { metrics: options.metrics }),
    }, mcp);
    await app.ready();
    return app;
  } catch (error) {
    notifier?.close();
    if (database.isOpen) database.close();
    throw error;
  }
}

export type { McpOptions } from "./mcp.js";
export type { AuthConfiguration } from "./auth/config.js";
export { createManifestService } from "./manifest-service.js";
export type {
  CompatibleTargetResult,
  ManifestService,
  ManifestServiceOptions,
  RequirementCheck,
  TargetSnapshot,
} from "./manifest-service.js";
export { createStaticTargetProvider, validateStaticTargets } from "./static-target-provider.js";
export type { StaticTargetConfig } from "./static-target-provider.js";
export { createTargetRegistry } from "./target-registry.js";
export type { TargetRegistry } from "./target-registry.js";
export type { TargetProvider } from "./target-provider.js";
export type { WidgetOptions } from "./widget.js";

export interface MountedDashboard {
  /** Sends the dashboard's `index.html`, for `/` and client-side routes. */
  readonly sendIndex: (reply: FastifyReply) => FastifyReply;
}

/**
 * Serves the built dashboard at the root (of the base path) when a directory is given explicitly.
 * Only an omitted directory is a valid API-only mode; an explicitly given directory without a
 * regular index.html file aborts startup with a generic error. Under a base path `index.html` is
 * read once and served with the base path injected (see `injectBasePath`), so one build works
 * under any prefix. Returns the mounted dashboard, or undefined in API-only mode; handling of
 * unmatched paths is added by `configureProblemResponses` so the 404 handler is not duplicated.
 */
export async function registerDashboard(
  app: FastifyInstance,
  directory: string | undefined,
  basePath = "",
): Promise<MountedDashboard | undefined> {
  if (directory === undefined) return undefined;
  let root: string;
  let index: string | undefined;
  try {
    root = resolve(directory);
    const indexPath = resolve(root, "index.html");
    if (!(await lstat(indexPath)).isFile()) {
      throw new TypeError("Dashboard index is missing");
    }
    if (basePath !== "") index = injectBasePath(await readFile(indexPath, "utf8"), basePath, { baseHref: true });
  } catch {
    throw new TypeError("Dashboard index is missing");
  }

  await app.register(fastifyStatic, {
    root,
    index: index === undefined ? ["index.html"] : false,
    wildcard: false,
    cacheControl: false,
    globIgnore: [
      "mcp",
      "mcp/**",
      "api",
      "api/**",
      "health",
      "health/**",
      "ready",
      "ready/**",
      "widget",
      "widget/**",
      "assets/index.html",
      ...(index === undefined ? [] : ["index.html"]),
    ],
    allowedPath: (pathname) => !isControlPlaneStaticPath(pathname),
    setHeaders: (reply, path) => {
      const normalized = relative(root, path).split(sep).join("/");
      const hashedAsset = /^assets\/.+-[A-Za-z0-9_-]{8,}\.([A-Za-z0-9]+)$/.exec(normalized);
      reply.header(
        "cache-control",
        hashedAsset !== null && hashedAsset[1]!.toLowerCase() !== "html"
          ? "public, max-age=31536000, immutable"
          : "no-cache",
      );
      if (normalized.toLowerCase().endsWith(".html")) {
        reply.header("content-security-policy", DASHBOARD_CONTENT_SECURITY_POLICY);
      }
    },
  });

  if (index === undefined) {
    return {
      sendIndex: (reply) => reply.header("content-security-policy", DASHBOARD_CONTENT_SECURITY_POLICY).sendFile("index.html"),
    };
  }
  const body = index;
  const sendIndex = (reply: FastifyReply): FastifyReply => reply
    .header("cache-control", "no-cache")
    .header("content-security-policy", DASHBOARD_CONTENT_SECURITY_POLICY)
    .type("text/html; charset=utf-8")
    .send(body);
  app.get("/", (_request, reply) => sendIndex(reply));
  app.get("/index.html", (_request, reply) => sendIndex(reply));
  return { sendIndex };
}

function isControlPlaneStaticPath(pathname: string): boolean {
  return pathname === "/mcp"
    || pathname.startsWith("/mcp/")
    || pathname === "/api"
    || pathname.startsWith("/api/")
    || pathname === "/health"
    || pathname.startsWith("/health/")
    || pathname === "/ready"
    || pathname.startsWith("/ready/")
    || pathname === "/widget"
    || pathname.startsWith("/widget/");
}
