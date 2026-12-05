import type { JsonObject, JsonValue, OperationDefinition } from "@8lines/gauntlet-protocol";
import type { DefinedTool } from "e2e/agent";
import { createControlPlaneClient } from "./client.js";
import { ControlPlaneHttpError, GauntletConfigError, GauntletRunError } from "./errors.js";
import { createLaunchUrl } from "./launch.js";
import { executeRun, runErrors } from "./run.js";
import { buildTools } from "./tools.js";

export interface OperationOptions {
  readonly allowDestructive?: boolean;
  readonly launch?: boolean;
  readonly timeoutMs?: number;
}

export interface ConnectGauntletOptions {
  readonly baseUrl: string;
  readonly token: string;
  readonly target: string;
  readonly operations: Readonly<Record<string, OperationOptions>>;
  readonly fetch?: typeof fetch;
}

export interface LoadedOperation {
  readonly id: string;
  readonly toolName: string;
  readonly definition: OperationDefinition;
  readonly options: OperationOptions;
}

export interface Gauntlet {
  readonly tools: Readonly<Record<string, DefinedTool>>;
  run(operationId: string, input?: JsonObject): Promise<JsonValue | undefined>;
  signIn(app: { open(url: string): Promise<unknown> }, operationId: string, input?: JsonObject): Promise<JsonValue | undefined>;
}

const LAUNCH_PROFILE = "gauntlet-session-launch@1";

export function toolNameFor(operationId: string): string {
  return `gauntlet_${operationId.toLowerCase().replace(/[^a-z0-9_]/g, "_")}`;
}

export async function connectGauntlet(options: ConnectGauntletOptions): Promise<Gauntlet> {
  const ids = Object.keys(options.operations);
  if (ids.length === 0) throw new GauntletConfigError("invalid-options", "operations must list at least one operation ID");
  for (const key of ["token", "baseUrl", "target"] as const) {
    const value: unknown = options[key];
    if (typeof value !== "string" || value.trim() === "") throw new GauntletConfigError("invalid-options", `${key} must be a non-empty string`);
  }
  if (!/^https?:\/\//.test(options.baseUrl) || !URL.canParse(options.baseUrl)) {
    throw new GauntletConfigError("invalid-options", "baseUrl must be an absolute http(s) URL");
  }

  const client = createControlPlaneClient(options);
  const operations = new Map<string, LoadedOperation>();
  let target: Awaited<ReturnType<typeof client.listTargets>>[number] | undefined;
  let definitions: OperationDefinition[];
  try {
    target = (await client.listTargets()).find((t) => t.id === options.target);
    if (target) {
      definitions = await Promise.all(
        ids.map(async (id) => {
          try {
            return await client.getOperation(options.target, id);
          } catch (e) {
            if (e instanceof ControlPlaneHttpError && e.status === 404) {
              throw new GauntletConfigError("operation-not-found", `Operation "${id}" was not found on target "${options.target}"`, 404);
            }
            throw e;
          }
        }),
      );
    }
  } catch (e) {
    if (e instanceof GauntletConfigError) throw e;
    if (e instanceof ControlPlaneHttpError) {
      if (e.status === 401) throw new GauntletConfigError("unauthorized", "The control plane rejected the token (401)", 401, e);
      throw new GauntletConfigError("control-plane-error", `Control plane request failed with status ${e.status}`, e.status, e);
    }
    throw new GauntletConfigError("control-plane-error", "Could not reach the control plane", undefined, e);
  }
  if (!target) throw new GauntletConfigError("target-not-found", `Target "${options.target}" was not found on the control plane`);

  ids.forEach((id, index) => {
    const definition = definitions[index] as OperationDefinition;
    const opts = options.operations[id] as OperationOptions;
    if (definition.execution.impact === "destructive" && opts.allowDestructive !== true) {
      throw new GauntletConfigError("destructive-not-allowed", `Operation "${id}" is destructive; set allowDestructive: true to allow it`);
    }
    if (opts.launch === true && !target.manifest?.profiles?.includes(LAUNCH_PROFILE)) {
      throw new GauntletConfigError("launch-unsupported", `Target "${options.target}" does not support ${LAUNCH_PROFILE}, required for launch on "${id}"`);
    }
    if (definition.inputHandling?.rules.some((r) => r.kind === "secret" || r.kind === "file")) {
      throw new GauntletConfigError("unsupported-input", `Operation "${id}" takes secret or file input, which e2e tests cannot supply`);
    }
    const toolName = toolNameFor(id);
    const clash = [...operations.values()].find((o) => o.toolName === toolName);
    if (clash) {
      throw new GauntletConfigError("tool-name-collision", `Operations "${clash.id}" and "${id}" both map to tool name "${toolName}"`);
    }
    operations.set(id, { id, toolName, definition, options: opts });
  });

  return {
    tools: buildTools(client, options.target, [...operations.values()]),
    async run(operationId, input = {}) {
      const operation = operations.get(operationId);
      if (!operation) {
        throw new GauntletRunError(`Operation "${operationId}" is not in the allowlist`, { operationId, state: "rejected" });
      }
      return (await executeRun(client, options.target, operation, input)).output;
    },
    async signIn(app, operationId, input = {}) {
      const operation = operations.get(operationId);
      if (!operation || operation.options.launch !== true) {
        throw new GauntletRunError(`Operation "${operationId}" is not allowed to sign in; list it with launch: true`, { operationId, state: "rejected" });
      }
      const run = await executeRun(client, options.target, operation, input);
      const url = await createLaunchUrl(client, options.target, operation, run);
      try {
        await app.open(url);
      } catch {
        // The failure may quote the single-use URL, so it is dropped entirely.
        throw runErrors(operation).fail(`Operation "${operationId}" could not open the sign-in page (run ${run.id}).`, { runId: run.id, state: run.state });
      }
      return run.output;
    },
  };
}
