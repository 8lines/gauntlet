import { randomUUID } from "node:crypto";
import type { CreateRunRequest, JsonObject, Run } from "@8lines/gauntlet-protocol";
import type { ControlPlaneClient } from "./client.js";
import type { LoadedOperation } from "./connect.js";
import { ControlPlaneHttpError, GauntletRunError } from "./errors.js";

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_POLL_MS = 500;
const TERMINAL = new Set(["succeeded", "failed", "partial", "cancelled", "timed_out", "expired"]);

type RunErrorDetails = Omit<ConstructorParameters<typeof GauntletRunError>[1], "operationId">;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Builds run errors for an operation; mutating operations get the "do not call again" suffix once a run exists. */
export function runErrors(operation: LoadedOperation) {
  const mutating = operation.definition.execution.impact !== "read";
  const fail = (message: string, details: RunErrorDetails) => {
    const suffix = mutating && details.runId ? ` Do not call again; check run ${details.runId}.` : "";
    return new GauntletRunError(`${message}${suffix}`, { ...details, operationId: operation.id });
  };
  const fromTransport = (e: unknown, runId?: string) => {
    if (e instanceof ControlPlaneHttpError) {
      const detail = { status: e.status, ...(runId ? { runId } : {}), ...(e.problem ? { problem: e.problem } : {}) };
      if (e.status === 409 && e.problem?.title === "Stale operation revision") {
        return fail(`Operation "${operation.id}" changed since the tests started; restart the e2e run.`, detail);
      }
      return fail(`Operation "${operation.id}" request failed: ${e.problem?.title ?? `HTTP ${e.status}`}.`, detail);
    }
    return fail(`Operation "${operation.id}" could not reach the control plane${runId ? ` (run ${runId})` : ""}.`, runId ? { runId } : {});
  };
  return { fail, fromTransport };
}

/** Creates a run and waits for it; resolves only with a succeeded run. Never retries and never cancels. */
export async function executeRun(
  client: ControlPlaneClient,
  targetId: string,
  operation: LoadedOperation,
  input: JsonObject,
  options: { pollMs?: number } = {},
): Promise<Run> {
  const { definition } = operation;
  const { impact, confirmationRequired, idempotency } = definition.execution;
  const { fail, fromTransport } = runErrors(operation);

  const body: CreateRunRequest = {
    operationRevision: definition.revision,
    input,
    dryRun: false,
    ...(idempotency === "none" ? {} : { idempotencyKey: randomUUID() }),
    ...(confirmationRequired ? { confirmation: { operationId: operation.id, operationRevision: definition.revision, impact } } : {}),
  };

  const deadline = Date.now() + (operation.options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  let current: Run;
  try {
    current = await client.createRun(targetId, operation.id, body);
  } catch (e) {
    throw fromTransport(e);
  }
  while (!TERMINAL.has(current.state)) {
    if (Date.now() >= deadline) {
      throw fail(`Operation "${operation.id}" did not finish in time (run ${current.id}, state ${current.state}).`, { runId: current.id, state: "timeout" });
    }
    await sleep(Math.min(options.pollMs ?? DEFAULT_POLL_MS, Math.max(0, deadline - Date.now())));
    try {
      current = await client.getRun(targetId, current.id);
    } catch (e) {
      throw fromTransport(e, current.id);
    }
  }
  if (current.state !== "succeeded") {
    const title = current.problem?.title ?? current.state;
    throw fail(`Operation "${operation.id}" ${current.state} (run ${current.id}): ${title}.`, {
      runId: current.id,
      state: current.state,
      ...(current.problem ? { problem: { title: current.problem.title, ...(current.problem.detail ? { detail: current.problem.detail } : {}) } } : {}),
    });
  }
  return current;
}
