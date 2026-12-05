import type { Run } from "@8lines/gauntlet-protocol";
import type { ControlPlaneClient } from "./client.js";
import type { LoadedOperation } from "./connect.js";
import { runErrors } from "./run.js";

/** Returns the single-use launch URL for the run's one browser-launch artifact. The URL is a credential: callers must only hand it to the browser. */
export async function createLaunchUrl(client: ControlPlaneClient, targetId: string, operation: LoadedOperation, run: Run): Promise<string> {
  const { fail, fromTransport } = runErrors(operation);
  const launches = (run.artifacts ?? []).filter((a) => a.kind === "browser-launch");
  if (launches.length !== 1) {
    throw fail(`Operation "${operation.id}" produced ${launches.length} browser-launch artifacts (run ${run.id}); expected exactly one.`, { runId: run.id, state: run.state });
  }
  try {
    return (await client.createSessionLaunch(targetId, run.id, (launches[0] as { id: string }).id)).url;
  } catch (e) {
    throw fromTransport(e, run.id);
  }
}
