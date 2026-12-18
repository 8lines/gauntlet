import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { FastifyInstance } from "fastify";
import { createApp, type CreateAppOptions } from "./app.js";
import { decodeAuthSecret } from "./auth/secret.js";
import { parseBasePath } from "./base-path.js";
import { validateMcpOptions, type McpOptions } from "./mcp.js";
import { loadServerConfiguration, type ServerConfiguration } from "./config.js";
import { resolveWebhooks } from "./notifications.js";
import { parseAllowedHosts } from "./request-security.js";

export interface ListenAddress {
  readonly host: string;
  readonly port: number;
}

export interface ConfiguredAppDependencies {
  readonly readConfig?: (path: string) => Promise<Uint8Array>;
}

function environmentConfigurationError(): TypeError {
  return new TypeError("Invalid server environment configuration");
}

function ownEnvironmentString(
  environment: Readonly<Record<string, string | undefined>>,
  key: string,
): string | undefined {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(environment, key);
    if (descriptor === undefined) return undefined;
    if (!descriptor.enumerable || !("value" in descriptor) || typeof descriptor.value !== "string") {
      throw environmentConfigurationError();
    }
    return descriptor.value;
  } catch {
    throw environmentConfigurationError();
  }
}

export function listenAddress(environment: Readonly<Record<string, string | undefined>>): ListenAddress {
  const host = ownEnvironmentString(environment, "GAUNTLET_HOST") ?? "0.0.0.0";
  const rawPort = ownEnvironmentString(environment, "GAUNTLET_PORT") ?? "8080";
  if (host.trim().length === 0 || !/^[0-9]+$/.test(rawPort)) {
    throw new TypeError("Invalid server listen configuration");
  }
  const port = Number(rawPort);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    throw new TypeError("Invalid server listen configuration");
  }
  return Object.freeze({ host, port });
}

export function mcpConfiguration(environment: Readonly<Record<string, string | undefined>>): McpOptions {
  const enabled = ownEnvironmentString(environment, "GAUNTLET_MCP_ENABLED");
  const origins = ownEnvironmentString(environment, "GAUNTLET_MCP_ALLOWED_ORIGINS_JSON");
  if (enabled !== undefined && enabled !== "true" && enabled !== "false") {
    throw new TypeError("Invalid MCP configuration");
  }
  try {
    return validateMcpOptions({
      enabled: enabled === "true",
      ...(origins === undefined ? {} : { allowedOrigins: JSON.parse(origins) }),
    });
  } catch {
    throw new TypeError("Invalid MCP configuration");
  }
}

/**
 * `GAUNTLET_ALLOWED_HOSTS` as validated entries, or undefined when it is unset or blank. A
 * malformed value fails startup without being echoed.
 */
export function allowedHostsConfiguration(
  environment: Readonly<Record<string, string | undefined>>,
): readonly string[] | undefined {
  return parseAllowedHosts(ownEnvironmentString(environment, "GAUNTLET_ALLOWED_HOSTS"));
}

let authDisabledWarningEmitted = false;

function emitAuthDisabledWarning(): void {
  if (authDisabledWarningEmitted) return;
  authDisabledWarningEmitted = true;
  try {
    process.emitWarning("Gauntlet authentication is disabled; keep it behind a private network boundary", {
      code: "GAUNTLET_AUTH_DISABLED",
    });
  } catch {
    // A warning transport must not change startup.
  }
}

let dataEphemeralWarningEmitted = false;

function emitDataEphemeralWarning(): void {
  if (dataEphemeralWarningEmitted) return;
  dataEphemeralWarningEmitted = true;
  try {
    process.emitWarning("GAUNTLET_DATA_DIR is not set; pinned operations and run history are kept in memory and lost on restart", {
      code: "GAUNTLET_DATA_EPHEMERAL",
    });
  } catch {
    // A warning transport must not change startup.
  }
}

/**
 * `GAUNTLET_BASE_PATH` when it is set to a non-empty value, otherwise the configuration file's
 * `basePath`. An invalid value fails startup without being echoed.
 */
export function basePathConfiguration(
  environment: Readonly<Record<string, string | undefined>>,
  configured: string,
): string {
  const value = ownEnvironmentString(environment, "GAUNTLET_BASE_PATH");
  if (value === undefined || value === "") return configured;
  try {
    return parseBasePath(value);
  } catch {
    throw new TypeError("Invalid base path configuration");
  }
}

/**
 * `GAUNTLET_RUN_HISTORY_MAX_RUNS` and `GAUNTLET_RUN_HISTORY_MAX_AGE_DAYS`, each a positive integer
 * when set. An invalid value fails startup without being echoed.
 */
export function runHistoryConfiguration(
  environment: Readonly<Record<string, string | undefined>>,
): NonNullable<CreateAppOptions["runHistory"]> {
  const limit = (value: string | undefined): number | undefined => {
    if (value === undefined) return undefined;
    if (!/^[1-9][0-9]{0,15}$/.test(value) || !Number.isSafeInteger(Number(value))) {
      throw new TypeError("Invalid run history configuration");
    }
    return Number(value);
  };
  const maxRuns = limit(ownEnvironmentString(environment, "GAUNTLET_RUN_HISTORY_MAX_RUNS"));
  const maxAgeDays = limit(ownEnvironmentString(environment, "GAUNTLET_RUN_HISTORY_MAX_AGE_DAYS"));
  return {
    ...(maxRuns === undefined ? {} : { maxRuns }),
    ...(maxAgeDays === undefined ? {} : { maxAgeDays }),
  };
}

/** Decoded `GAUNTLET_AUTH_SECRET`, or undefined when unset. */
export function authSecret(environment: Readonly<Record<string, string | undefined>>): Buffer | undefined {
  const value = ownEnvironmentString(environment, "GAUNTLET_AUTH_SECRET");
  return value === undefined ? undefined : decodeAuthSecret(value);
}

export interface ConfiguredServer {
  /** The validated configuration file (or legacy environment) document. */
  readonly configuration: ServerConfiguration;
  /** Exactly what `createConfiguredApp` passes to `createApp`. */
  readonly options: CreateAppOptions;
}

/**
 * Loads and validates the configuration and every environment variable the server reads, without
 * constructing the HTTP application or emitting startup warnings. Shared by the server and the
 * preflight check, so both see the same configuration.
 */
export async function loadConfiguredServer(
  environment: Readonly<Record<string, string | undefined>>,
  dependencies: ConfiguredAppDependencies = {},
): Promise<ConfiguredServer> {
  const configuration = await loadServerConfiguration(environment, dependencies.readConfig ?? readFile);
  const dashboardDir = ownEnvironmentString(environment, "GAUNTLET_DASHBOARD_DIR");
  const widgetDir = ownEnvironmentString(environment, "GAUNTLET_WIDGET_DIR");
  const dataDir = ownEnvironmentString(environment, "GAUNTLET_DATA_DIR");
  const secret = configuration.auth.mode === "none" ? undefined : authSecret(environment);
  const allowedHosts = allowedHostsConfiguration(environment);
  const webhooks = resolveWebhooks(configuration.notifications, (name) => ownEnvironmentString(environment, name));
  const notificationUrl = configuration.notifications.publicUrl
    ?? (configuration.auth.mode === "none" ? undefined : configuration.auth.publicUrl);
  const options: CreateAppOptions = {
    basePath: basePathConfiguration(environment, configuration.basePath),
    auth: { configuration: configuration.auth, ...(secret === undefined ? {} : { secret }) },
    environment: configuration.instance.environment,
    targets: configuration.targets,
    schedules: configuration.schedules,
    mcp: mcpConfiguration(environment),
    runHistory: runHistoryConfiguration(environment),
    widget: {
      enabled: configuration.widget.enabled,
      ...(widgetDir === undefined ? {} : { dir: widgetDir }),
    },
    ...(webhooks.length === 0 ? {} : {
      notifications: { webhooks, ...(notificationUrl === undefined ? {} : { publicUrl: notificationUrl }) },
    }),
    ...(allowedHosts === undefined ? {} : { allowedHosts }),
    ...(dashboardDir === undefined ? {} : { dashboardDir }),
    ...(dataDir === undefined ? {} : { dataDir }),
  };
  return { configuration, options };
}

export async function createConfiguredApp(
  environment: Readonly<Record<string, string | undefined>>,
  dependencies: ConfiguredAppDependencies = {},
): Promise<FastifyInstance> {
  const { configuration, options } = await loadConfiguredServer(environment, dependencies);
  if (configuration.auth.mode === "none") emitAuthDisabledWarning();
  if (options.dataDir === undefined) emitDataEphemeralWarning();
  return await createApp(options);
}

export async function main(environment: NodeJS.ProcessEnv = process.env): Promise<void> {
  let app: FastifyInstance | undefined;
  try {
    app = await createConfiguredApp(environment);
    const address = listenAddress(environment);
    await app.listen({ host: address.host, port: address.port });
  } catch (error) {
    if (app !== undefined) {
      try {
        await app.close();
      } catch {
        // Preserve the generic startup failure and avoid exposing server internals.
      }
    }
    throw error;
  }

  const close = async (): Promise<void> => {
    await app!.close();
  };
  process.once("SIGINT", () => { void close(); });
  process.once("SIGTERM", () => { void close(); });
}

const entrypoint = process.argv[1];
if (entrypoint !== undefined && import.meta.url === pathToFileURL(resolve(entrypoint)).href) {
  try {
    await main();
  } catch {
    process.stderr.write("Gauntlet server failed to start\n");
    process.exitCode = 1;
  }
}
