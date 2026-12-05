import { jsonSchema, tool } from "ai";
import { defineTool, type DefinedTool } from "e2e/agent";
import type { JsonObject } from "@8lines/gauntlet-protocol";
import type { ControlPlaneClient } from "./client.js";
import type { LoadedOperation } from "./connect.js";
import { GauntletRunError } from "./errors.js";
import { createLaunchUrl } from "./launch.js";
import { executeRun } from "./run.js";

/** Builds one e2e agent tool per allowlisted operation. Run failures are returned, not thrown, so the agent reads the "do not call again" text. */
export function buildTools(client: ControlPlaneClient, targetId: string, operations: readonly LoadedOperation[]): Record<string, DefinedTool> {
  const tools: Record<string, DefinedTool> = {};
  for (const operation of operations) {
    const { definition } = operation;
    const { impact, idempotency } = definition.execution;
    const description =
      `${definition.label || operation.id}${definition.description ? ": " + definition.description : ""} (impact: ${impact})` +
      (idempotency === "none" && impact !== "read" ? " Not safe to repeat: every call mutates again." : "");
    tools[operation.toolName] = defineTool(
      tool({
        description,
        inputSchema: jsonSchema<JsonObject>(definition.inputSchema as never),
        async execute(input) {
          try {
            const run = await executeRun(client, targetId, operation, input);
            if (operation.options.launch !== true) return { ok: true, output: run.output };
            // Deliberate exception (spec): the single-use sign-in URL is returned to the agent so it can open it.
            const signInUrl = await createLaunchUrl(client, targetId, operation, run);
            return { ok: true, output: run.output, signInUrl, instruction: "Open signInUrl now in the app to sign in. It works once." };
          } catch (e) {
            if (e instanceof GauntletRunError) return { ok: false, error: e.message, ...(e.runId ? { runId: e.runId } : {}) };
            throw e;
          }
        },
      }),
      { mutates: impact !== "read" || operation.options.launch === true },
    );
  }
  return tools;
}
