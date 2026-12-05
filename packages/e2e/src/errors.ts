import type { RunState } from "@8lines/gauntlet-protocol";

export type GauntletConfigErrorCode =
  | "invalid-options"
  | "unauthorized"
  | "target-not-found"
  | "operation-not-found"
  | "destructive-not-allowed"
  | "launch-unsupported"
  | "unsupported-input"
  | "tool-name-collision"
  | "control-plane-error";

export class GauntletConfigError extends Error {
  readonly code: GauntletConfigErrorCode;
  readonly status?: number;

  constructor(code: GauntletConfigErrorCode, message: string, status?: number, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "GauntletConfigError";
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}

export interface RunProblem {
  readonly title: string;
  readonly detail?: string;
}

export class GauntletRunError extends Error {
  readonly operationId: string;
  readonly runId?: string;
  readonly state?: RunState | "timeout" | "rejected";
  readonly status?: number;
  readonly problem?: RunProblem;

  constructor(
    message: string,
    details: { operationId: string; runId?: string; state?: RunState | "timeout" | "rejected"; status?: number; problem?: RunProblem },
  ) {
    super(message);
    this.name = "GauntletRunError";
    this.operationId = details.operationId;
    if (details.runId !== undefined) this.runId = details.runId;
    if (details.state !== undefined) this.state = details.state;
    if (details.status !== undefined) this.status = details.status;
    if (details.problem !== undefined) this.problem = details.problem;
  }
}

/** Internal: not exported from the package index. */
export class ControlPlaneHttpError extends Error {
  readonly status: number;
  readonly problem?: RunProblem;

  constructor(status: number, problem?: RunProblem) {
    super(problem ? `Control plane responded ${status}: ${problem.title}` : `Control plane responded ${status}`);
    this.name = "ControlPlaneHttpError";
    this.status = status;
    if (problem !== undefined) this.problem = problem;
  }
}
