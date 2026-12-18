import type { Problem } from "@8lines/gauntlet-protocol";
import type { Principal } from "./auth/principal.js";
import {
  impactInScope,
  operationInScope,
  principalScope,
  targetInScope,
  type AccessScope,
} from "./auth/scope.js";
import type { DataSourceService } from "./data-source-service.js";
import type { GauntletStore } from "./gauntlet-store.js";
import type { ManifestService, TargetSnapshot } from "./manifest-service.js";
import { ACCESS_DENIED_PROBLEM } from "./problem-response.js";
import type { RunHistory, RunHistoryFilter } from "./run-history.js";
import type { Scheduler } from "./scheduler.js";
import { RUN_NOT_FOUND, STALE_REVISION, type RunProxyService } from "./run-proxy-service.js";
import { safeManifestProjection } from "./safe-problem.js";

/** The services the REST API and MCP share, as one principal may use them. */
export interface AccessServices {
  readonly manifests: Pick<ManifestService, "listTargets">;
  readonly runs: RunProxyService;
  readonly dataSources: DataSourceService;
  readonly history: Pick<RunHistory, "list">;
  readonly schedules: Pick<Scheduler, "list">;
}

export type ServicesFor = (principal: Principal) => AccessServices;

const DENIED = Object.freeze({ ok: false as const, problem: ACCESS_DENIED_PROBLEM });

function failure(problem: Problem) {
  return { ok: false as const, problem };
}

/**
 * The one place API token scopes are enforced. Principals without a scope get the services
 * unchanged; a scoped token gets wrappers that check the scope before any adapter is called.
 */
export function createAccessControl(services: AccessServices, store: Pick<GauntletStore, "getRun">): ServicesFor {
  return (principal) => {
    const scope = principalScope(principal);
    return scope === undefined ? services : scopedServices(services, store, scope);
  };
}

/** Out-of-scope targets are left out and out-of-scope operations are removed from each manifest. */
function scopedSnapshot(scope: AccessScope, snapshot: TargetSnapshot): TargetSnapshot {
  if (snapshot.manifest === undefined) return snapshot;
  const manifest = snapshot.manifest;
  return Object.freeze({
    ...snapshot,
    manifest: safeManifestProjection({
      ...manifest,
      operations: manifest.operations.filter(({ id }) => operationInScope(scope, snapshot.id, id)),
      ...(manifest.diagnostics === undefined ? {} : {
        diagnostics: manifest.diagnostics.filter(({ operationId }) =>
          operationId === undefined || operationInScope(scope, snapshot.id, operationId)),
      }),
    }),
  });
}

function scopedServices(services: AccessServices, store: Pick<GauntletStore, "getRun">, scope: AccessScope): AccessServices {
  const { runs, dataSources, history, schedules } = services;

  /** The run's operation ID when the run is known and in scope, otherwise the Problem to answer. */
  const runOperation = (targetId: string, runId: string): { readonly operationId: string } | { readonly problem: Problem } => {
    if (!targetInScope(scope, targetId)) return { problem: ACCESS_DENIED_PROBLEM };
    // Unknown runs are answered here, so a run created after this check is never served unchecked.
    const run = store.getRun(targetId, runId);
    if (run === undefined) return { problem: RUN_NOT_FOUND };
    return operationInScope(scope, targetId, run.operationId) ? { operationId: run.operationId } : { problem: ACCESS_DENIED_PROBLEM };
  };

  /** Reads the current definition's impact; `revision`, when given, must be the definition checked. */
  const impactProblem = async (targetId: string, operationId: string, revision?: unknown): Promise<Problem | undefined> => {
    if (scope.maxImpact === undefined) return undefined;
    const resolved = await runs.resolveOperation(targetId, operationId);
    if (!resolved.ok) return resolved.problem;
    if (!impactInScope(scope, resolved.definition.execution.impact)) return ACCESS_DENIED_PROBLEM;
    // The revision is the definition's hash: a run of this revision runs the impact just checked.
    return revision === undefined || revision === resolved.definition.revision ? undefined : STALE_REVISION;
  };

  const runMutationProblem = async (targetId: string, runId: string): Promise<Problem | undefined> => {
    if (scope.readOnly) return ACCESS_DENIED_PROBLEM;
    const run = runOperation(targetId, runId);
    return "problem" in run ? run.problem : await impactProblem(targetId, run.operationId);
  };

  const scopedRuns: RunProxyService = {
    async resolveOperation(targetId, operationId) {
      return operationInScope(scope, targetId, operationId) ? await runs.resolveOperation(targetId, operationId) : DENIED;
    },
    async create(targetId, operationId, request, actor, source) {
      if (scope.readOnly || !operationInScope(scope, targetId, operationId)) return DENIED;
      const revision = request !== null && typeof request === "object"
        ? (request as { readonly operationRevision?: unknown }).operationRevision
        : undefined;
      // The create-run schema requires a revision: the service refuses such a request before resolving anything.
      if (typeof revision !== "string") return await runs.create(targetId, operationId, request, actor, source);
      const problem = await impactProblem(targetId, operationId, revision);
      return problem === undefined ? await runs.create(targetId, operationId, request, actor, source) : failure(problem);
    },
    async get(targetId, runId) {
      const run = runOperation(targetId, runId);
      return "problem" in run ? failure(run.problem) : await runs.get(targetId, runId);
    },
    async streamEvents(targetId, runId, lastEventId) {
      const run = runOperation(targetId, runId);
      return "problem" in run ? failure(run.problem) : await runs.streamEvents(targetId, runId, lastEventId);
    },
    async cancel(targetId, runId) {
      const problem = await runMutationProblem(targetId, runId);
      return problem === undefined ? await runs.cancel(targetId, runId) : failure(problem);
    },
    async createSessionLaunch(targetId, runId, artifactId) {
      const problem = await runMutationProblem(targetId, runId);
      return problem === undefined ? await runs.createSessionLaunch(targetId, runId, artifactId) : failure(problem);
    },
    async createUpload(targetId, file, fileName) {
      return scope.readOnly || !targetInScope(scope, targetId) ? DENIED : await runs.createUpload(targetId, file, fileName);
    },
  };

  // shortcut: data sources are scoped by target only, not by the operations that bind them;
  // restrict per operation if a token ever needs to see some of a target's lookups but not others.
  const scopedDataSources: DataSourceService = {
    async query(targetId, dataSourceId, request) {
      return scope.readOnly || !targetInScope(scope, targetId) ? DENIED : await dataSources.query(targetId, dataSourceId, request);
    },
    async resolve(targetId, dataSourceId, request) {
      return scope.readOnly || !targetInScope(scope, targetId) ? DENIED : await dataSources.resolve(targetId, dataSourceId, request);
    },
  };

  return Object.freeze({
    manifests: Object.freeze({
      async listTargets() {
        const targets = await services.manifests.listTargets();
        return Object.freeze(targets
          .filter(({ id }) => targetInScope(scope, id))
          .map((snapshot) => scopedSnapshot(scope, snapshot)));
      },
    }),
    runs: Object.freeze(scopedRuns),
    dataSources: Object.freeze(scopedDataSources),
    history: Object.freeze({
      // shortcut: out-of-scope entries are dropped after paging, so a page can be shorter than its limit
      // (even empty) while nextCursor still continues; push the scope into the SQL query if that bothers clients.
      list(filter: RunHistoryFilter) {
        const page = history.list(filter);
        const runs = page.runs.filter(({ targetId, operationId }) => operationInScope(scope, targetId, operationId));
        return Object.freeze({ ...page, runs: Object.freeze(runs) });
      },
    }),
    schedules: Object.freeze({
      list: () => Object.freeze(schedules.list().filter(({ targetId, operationId }) => operationInScope(scope, targetId, operationId))),
    }),
  });
}
