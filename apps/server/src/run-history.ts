import { isProtocolId, type OperationImpact, type Run, type RunState } from "@8lines/gauntlet-protocol";
import type { Database } from "./database.js";

/** How a run reached the control plane. */
export type RunSource = "dashboard" | "mcp" | "api-token" | "scheduler";

export const RUN_STATES: readonly RunState[] = Object.freeze([
  "queued", "running", "succeeded", "failed", "partial", "cancelled", "timed_out", "expired",
]);

export const DEFAULT_RUN_HISTORY_MAX_RUNS = 10_000;
export const DEFAULT_RUN_HISTORY_MAX_AGE_DAYS = 90;
export const RUN_HISTORY_PAGE_LIMIT = 100;
const DEFAULT_PAGE_SIZE = 50;
const DAY_MS = 86_400_000;

export interface RunHistoryRetention {
  /** Newest records kept; older ones are deleted when a run is recorded. */
  readonly maxRuns: number;
  /** Records older than this are hidden and deleted. */
  readonly maxAgeDays: number;
}

export interface RunHistoryEntry {
  readonly targetId: string;
  readonly runId: string;
  readonly operationId: string;
  readonly operationRevision: string;
  readonly impact: OperationImpact;
  readonly dryRun: boolean;
  /** `anonymous` while authentication is disabled. */
  readonly principal: { readonly id: string; readonly displayName?: string };
  readonly source: RunSource;
  /**
   * Top-level input field names only. Values are never stored: they may hold test-user data such
   * as e-mail addresses, and even a hash of such low-entropy values can be reversed by guessing.
   */
  readonly inputFields: readonly string[];
  /** The last state Gauntlet observed; a run nobody polls after creation keeps its first state. */
  readonly state: RunState;
  /** When Gauntlet recorded the run. */
  readonly createdAt: string;
  /** When Gauntlet first observed a terminal state. */
  readonly terminalAt?: string;
  readonly problemType?: string;
}

export interface NewRunHistoryEntry {
  readonly targetId: string;
  readonly run: Run;
  readonly impact: OperationImpact;
  readonly dryRun: boolean;
  readonly principal: RunHistoryEntry["principal"];
  readonly source: RunSource;
  readonly input: object;
}

export interface RunHistoryFilter {
  readonly targetId?: string;
  readonly operationId?: string;
  readonly state?: RunState;
  readonly principal?: string;
  /** `nextCursor` of the previous page. */
  readonly cursor?: string;
  readonly limit?: number;
}

export interface RunHistoryPage {
  readonly runs: readonly RunHistoryEntry[];
  readonly nextCursor?: string;
}

/** A durable record of who ran what through the control plane; never holds input values. */
export interface RunHistory {
  /** Idempotent per target and run ID. */
  record(entry: NewRunHistoryEntry): void;
  /** Updates the state of a recorded run until it is terminal. */
  observe(targetId: string, run: Run): void;
  /** Newest first. */
  list(filter: RunHistoryFilter): RunHistoryPage;
}

function isTerminal(run: Run): boolean {
  return run.state !== "queued" && run.state !== "running";
}

export function createSqliteRunHistory(database: Database, retention: RunHistoryRetention, clock: () => Date): RunHistory {
  const insert = database.prepare(`
    INSERT INTO run_history (target_id, run_id, operation_id, operation_revision, impact, dry_run,
      principal_id, principal_name, source, input_fields, state, created_at, terminal_at, problem_type)
    VALUES (:target, :run, :operation, :revision, :impact, :dryRun,
      :principal, :principalName, :source, :inputFields, :state, :createdAt, :terminalAt, :problemType)
    ON CONFLICT (target_id, run_id) DO NOTHING`);
  const prune = database.prepare(`
    DELETE FROM run_history
    WHERE created_at < :cutoff
      OR seq <= (SELECT seq FROM run_history ORDER BY seq DESC LIMIT 1 OFFSET :maxRuns)`);
  const update = database.prepare(`
    UPDATE run_history SET state = :state, terminal_at = :terminalAt, problem_type = :problemType
    WHERE target_id = :target AND run_id = :run AND terminal_at IS NULL`);
  const list = database.prepare(`
    SELECT * FROM run_history
    WHERE created_at >= :cutoff
      AND (:target IS NULL OR target_id = :target)
      AND (:operation IS NULL OR operation_id = :operation)
      AND (:state IS NULL OR state = :state)
      AND (:principal IS NULL OR principal_id = :principal)
      AND (:before IS NULL OR seq < :before)
    ORDER BY seq DESC
    LIMIT :limit`);

  const cutoff = (): string => new Date(clock().getTime() - retention.maxAgeDays * DAY_MS).toISOString();
  const terminal = (run: Run) => isTerminal(run)
    ? { terminalAt: clock().toISOString(), problemType: run.problem?.type ?? null }
    : { terminalAt: null, problemType: null };

  return Object.freeze({
    record(entry: NewRunHistoryEntry): void {
      insert.run({
        target: entry.targetId,
        run: entry.run.id,
        operation: entry.run.operationId,
        revision: entry.run.operationRevision,
        impact: entry.impact,
        dryRun: entry.dryRun ? 1 : 0,
        principal: entry.principal.id,
        principalName: entry.principal.displayName ?? null,
        source: entry.source,
        inputFields: JSON.stringify(Object.keys(entry.input).sort()),
        state: entry.run.state,
        createdAt: clock().toISOString(),
        ...terminal(entry.run),
      });
      prune.run({ cutoff: cutoff(), maxRuns: retention.maxRuns });
    },
    observe(targetId: string, run: Run): void {
      update.run({ target: targetId, run: run.id, state: run.state, ...terminal(run) });
    },
    list(filter: RunHistoryFilter): RunHistoryPage {
      const limit = filter.limit ?? DEFAULT_PAGE_SIZE;
      const rows = list.all({
        cutoff: cutoff(),
        target: filter.targetId ?? null,
        operation: filter.operationId ?? null,
        state: filter.state ?? null,
        principal: filter.principal ?? null,
        before: filter.cursor === undefined ? null : Number(filter.cursor),
        limit: limit + 1,
      });
      const runs = rows.slice(0, limit).map((row): RunHistoryEntry => Object.freeze({
        targetId: String(row.target_id),
        runId: String(row.run_id),
        operationId: String(row.operation_id),
        operationRevision: String(row.operation_revision),
        impact: String(row.impact) as OperationImpact,
        dryRun: row.dry_run === 1,
        principal: Object.freeze(row.principal_name === null
          ? { id: String(row.principal_id) }
          : { id: String(row.principal_id), displayName: String(row.principal_name) }),
        source: String(row.source) as RunSource,
        inputFields: Object.freeze(JSON.parse(String(row.input_fields)) as string[]),
        state: String(row.state) as RunState,
        createdAt: String(row.created_at),
        ...(row.terminal_at === null ? {} : { terminalAt: String(row.terminal_at) }),
        ...(row.problem_type === null ? {} : { problemType: String(row.problem_type) }),
      }));
      return Object.freeze({
        runs: Object.freeze(runs),
        ...(rows.length > limit ? { nextCursor: String(rows[limit - 1]!.seq) } : {}),
      });
    },
  });
}

export type RunHistoryQueryResult =
  | { readonly ok: true; readonly filter: RunHistoryFilter }
  | { readonly ok: false };

const QUERY_KEYS = new Set(["targetId", "operationId", "state", "principal", "cursor", "limit"]);

/**
 * Validates list filters from an HTTP query string. Unknown keys, repeated keys and malformed
 * values are refused rather than ignored.
 */
export function parseRunHistoryQuery(query: unknown): RunHistoryQueryResult {
  if (query === null || typeof query !== "object" || Array.isArray(query)) return { ok: false };
  const values = query as Readonly<Record<string, unknown>>;
  const filter: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) continue;
    if (!QUERY_KEYS.has(key) || typeof value !== "string") return { ok: false };
    if ((key === "targetId" || key === "operationId") && !isProtocolId(value)) return { ok: false };
    if (key === "state" && !(RUN_STATES as readonly string[]).includes(value)) return { ok: false };
    if (key === "principal" && (value.length === 0 || value.length > 256)) return { ok: false };
    if (key === "cursor" && !/^[1-9][0-9]{0,15}$/.test(value)) return { ok: false };
    if (key === "limit") {
      if (!/^[1-9][0-9]{0,2}$/.test(value) || Number(value) > RUN_HISTORY_PAGE_LIMIT) return { ok: false };
      filter.limit = Number(value);
      continue;
    }
    filter[key] = value;
  }
  return { ok: true, filter: filter as RunHistoryFilter };
}
