import type { CreateRunRequest, OperationDefinition, Run, SessionLaunchResponse } from "@8lines/gauntlet-protocol";
import { ControlPlaneHttpError, type RunProblem } from "./errors.js";

export interface TargetSummary {
  readonly id: string;
  readonly label?: string;
  readonly state?: string;
  readonly manifest?: { readonly profiles?: readonly string[]; readonly operations?: readonly { readonly id: string; readonly label: string }[] };
}

export interface ControlPlaneClient {
  listTargets(): Promise<readonly TargetSummary[]>;
  getOperation(targetId: string, operationId: string): Promise<OperationDefinition>;
  createRun(targetId: string, operationId: string, body: CreateRunRequest): Promise<Run>;
  getRun(targetId: string, runId: string): Promise<Run>;
  cancelRun(targetId: string, runId: string): Promise<Run>;
  createSessionLaunch(targetId: string, runId: string, artifactId: string): Promise<SessionLaunchResponse>;
}

export function createControlPlaneClient(options: { baseUrl: string; token: string; fetch?: typeof fetch }): ControlPlaneClient {
  const base = options.baseUrl.endsWith("/") ? options.baseUrl : `${options.baseUrl}/`;
  const doFetch = options.fetch ?? fetch;
  const e = encodeURIComponent;

  async function request<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { authorization: `Bearer ${options.token}`, accept: "application/json" };
    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    const response = await doFetch(new URL(path, base), init);
    if (!response.ok) throw new ControlPlaneHttpError(response.status, await readProblem(response));
    try {
      return (await response.json()) as T;
    } catch {
      throw new ControlPlaneHttpError(response.status);
    }
  }

  return {
    async listTargets() {
      return (await request<{ targets: readonly TargetSummary[] }>("GET", "api/v1/targets")).targets;
    },
    getOperation: (t, o) => request("GET", `api/v1/targets/${e(t)}/operations/${e(o)}`),
    createRun: (t, o, body) => request("POST", `api/v1/targets/${e(t)}/operations/${e(o)}/runs`, body),
    getRun: (t, r) => request("GET", `api/v1/targets/${e(t)}/runs/${e(r)}`),
    cancelRun: (t, r) => request("POST", `api/v1/targets/${e(t)}/runs/${e(r)}/cancel`, {}),
    createSessionLaunch: (t, r, a) => request("POST", `api/v1/targets/${e(t)}/runs/${e(r)}/artifacts/${e(a)}/launch`, {}),
  };
}

async function readProblem(response: Response): Promise<RunProblem | undefined> {
  if (!response.headers.get("content-type")?.includes("application/problem+json")) return undefined;
  try {
    const parsed = (await response.json()) as { title?: unknown; detail?: unknown };
    if (typeof parsed.title !== "string") return undefined;
    return typeof parsed.detail === "string" ? { title: parsed.title, detail: parsed.detail } : { title: parsed.title };
  } catch {
    return undefined;
  }
}
