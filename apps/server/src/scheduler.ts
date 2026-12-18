import { randomUUID } from "node:crypto";
import { operationActionInputIsValid } from "@8lines/gauntlet-dashboard-client";
import {
  isProtocolId,
  type CreateRunRequest,
  type JsonObject,
  type OperationImpact,
  type Problem,
  type ProtocolId,
  type Run,
} from "@8lines/gauntlet-protocol";
import { Cron } from "croner";
import { ownFrozenJson } from "./ownership.js";
import type { RunProxyService } from "./run-proxy-service.js";
import { safeProblem } from "./safe-problem.js";

export const MAX_SCHEDULES = 128;
/** setTimeout fires at once for longer delays, so long waits are re-armed in steps. */
const MAX_TIMER_MS = 2 ** 31 - 1;
const SCHEDULE_KEYS = new Set([
  "id", "cron", "timezone", "targetId", "operationId", "input", "dryRun", "enabled", "acknowledgeImpact",
]);
const IMPACTS = new Set<string>(["read", "write", "destructive"]);

export interface ScheduleConfig {
  readonly id: ProtocolId;
  /** Five-field cron expression, minute precision. */
  readonly cron: string;
  /** IANA time zone the expression is evaluated in. */
  readonly timezone: string;
  readonly targetId: ProtocolId;
  readonly operationId: ProtocolId;
  readonly input: JsonObject;
  readonly dryRun: boolean;
  readonly enabled: boolean;
  /** The impact the operator accepts for an operation that requires confirmation. */
  readonly acknowledgeImpact?: OperationImpact;
}

export type ScheduleOutcome = "started" | "skipped" | "refused" | "failed";

export type ScheduleReason =
  | "previous-fire-in-progress"
  | "previous-run-active"
  | "operation-unavailable"
  | "confirmation-not-acknowledged"
  | "dry-run-unsupported"
  | "input-invalid"
  | "run-rejected";

export interface ScheduleFire {
  /** The cron time this fire belongs to. */
  readonly scheduledAt: string;
  readonly outcome: ScheduleOutcome;
  readonly reason?: ScheduleReason;
  readonly runId?: ProtocolId;
  readonly runState?: Run["state"];
  readonly problem?: Problem;
}

export interface ScheduleStatus {
  readonly id: ProtocolId;
  readonly cron: string;
  readonly timezone: string;
  readonly targetId: ProtocolId;
  readonly operationId: ProtocolId;
  readonly dryRun: boolean;
  readonly enabled: boolean;
  readonly nextFireAt: string | null;
  readonly lastFire: ScheduleFire | null;
}

export interface Scheduler {
  /** Configured schedules with their next fire time and last result; never their input. */
  list(): readonly ScheduleStatus[];
  stop(): void;
}

export interface SchedulerOptions {
  readonly schedules: readonly ScheduleConfig[];
  readonly runs: Pick<RunProxyService, "resolveOperation" | "create" | "get">;
  /** Receives one line per skipped, refused or failed fire. Defaults to a process warning. */
  readonly warn?: (message: string) => void;
}

function invalid(): TypeError {
  return new TypeError("Invalid schedules configuration");
}

function cronFor(expression: string, timezone: string): Cron {
  return new Cron(expression, { timezone, mode: "5-part", paused: true });
}

/** Validates the `schedules` configuration list against the configured target IDs. */
export function validateSchedules(value: unknown, targetIds: ReadonlySet<string>): readonly ScheduleConfig[] {
  let owned: unknown;
  try {
    owned = ownFrozenJson(value);
  } catch {
    throw invalid();
  }
  if (!Array.isArray(owned) || owned.length > MAX_SCHEDULES) throw invalid();
  const ids = new Set<string>();
  return Object.freeze(owned.map((candidate: unknown): ScheduleConfig => {
    if (candidate === null || typeof candidate !== "object" || Array.isArray(candidate)) throw invalid();
    const record = candidate as Readonly<Record<string, unknown>>;
    const { id, cron, targetId, operationId } = record;
    const timezone = record.timezone ?? "UTC";
    const input = record.input ?? {};
    const dryRun = record.dryRun ?? false;
    const enabled = record.enabled ?? true;
    const acknowledgeImpact = record.acknowledgeImpact;
    if (Object.keys(record).some((key) => !SCHEDULE_KEYS.has(key))
      || !isProtocolId(id) || ids.has(id)
      || typeof cron !== "string" || typeof timezone !== "string"
      || !isProtocolId(targetId) || !targetIds.has(targetId)
      || !isProtocolId(operationId)
      || input === null || typeof input !== "object" || Array.isArray(input)
      || typeof dryRun !== "boolean" || typeof enabled !== "boolean"
      || (acknowledgeImpact !== undefined && (typeof acknowledgeImpact !== "string" || !IMPACTS.has(acknowledgeImpact)))) {
      throw invalid();
    }
    try {
      if (cronFor(cron, timezone).nextRun(new Date()) === null) throw invalid();
    } catch {
      throw invalid();
    }
    ids.add(id);
    return Object.freeze({
      id, cron, timezone, targetId, operationId, input: input as JsonObject, dryRun, enabled,
      ...(acknowledgeImpact === undefined ? {} : { acknowledgeImpact: acknowledgeImpact as OperationImpact }),
    });
  }));
}

/** The idempotency key of one fire: the same on every replica that evaluates the same schedule. */
export function scheduleIdempotencyKey(scheduleId: string, scheduledAt: Date): string {
  return `gauntlet-schedule:${scheduleId}:${scheduledAt.toISOString()}`;
}

function defaultWarn(message: string): void {
  try {
    process.emitWarning(message, { code: "GAUNTLET_SCHEDULE" });
  } catch {
    // A warning transport must not stop the scheduler.
  }
}

const MESSAGES: Readonly<Record<ScheduleReason, string>> = Object.freeze({
  "previous-fire-in-progress": "the previous fire is still starting its run",
  "previous-run-active": "the run of the previous fire is still queued or running",
  "operation-unavailable": "the operation is missing or unavailable on the target",
  "confirmation-not-acknowledged":
    "the operation requires confirmation and acknowledgeImpact does not match its current impact",
  "dry-run-unsupported": "dryRun is set but the operation does not support dry runs",
  "input-invalid": "the configured input no longer matches the operation's input schema",
  "run-rejected": "the target rejected the run",
});

export function createScheduler(options: SchedulerOptions): Scheduler {
  const warn = options.warn ?? defaultWarn;
  let stopped = false;
  const states = options.schedules.map((schedule) => ({
    schedule,
    cron: cronFor(schedule.cron, schedule.timezone),
    next: null as Date | null,
    timer: undefined as NodeJS.Timeout | undefined,
    busy: false,
    lastFire: null as ScheduleFire | null,
    lastRun: undefined as Run | undefined,
  }));
  type State = typeof states[number];

  const record = (state: State, fire: ScheduleFire): void => {
    state.lastFire = Object.freeze(fire);
    if (fire.outcome === "started") return;
    warn(`Gauntlet schedule ${state.schedule.id} ${fire.outcome} its ${fire.scheduledAt} fire of `
      + `${state.schedule.targetId}/${state.schedule.operationId}: ${MESSAGES[fire.reason!]}`);
  };

  const arm = (state: State, from: Date): void => {
    if (stopped) return;
    state.next = state.cron.nextRun(from);
    wait(state);
  };

  const wait = (state: State): void => {
    if (stopped || state.next === null) return;
    const delay = state.next.getTime() - Date.now();
    state.timer = setTimeout(() => {
      const due = state.next!;
      if (Date.now() < due.getTime()) return wait(state);
      // Arm the next fire first, so a slow adapter shows up as an overlap instead of a missed fire.
      // Fires missed while the process was stalled or down are not caught up.
      arm(state, new Date(Math.max(Date.now(), due.getTime())));
      void fire(state, due);
    }, Math.min(Math.max(delay, 0), MAX_TIMER_MS));
    state.timer.unref();
  };

  /** Whether the previous fire's run is still queued or running, refreshing it from the target. */
  const previousRunActive = async (state: State): Promise<boolean> => {
    const run = state.lastRun;
    if (run === undefined || (run.state !== "queued" && run.state !== "running")) return false;
    const refreshed = await options.runs.get(state.schedule.targetId, run.id);
    if (refreshed.ok) {
      state.lastRun = refreshed.value;
      return refreshed.value.state === "queued" || refreshed.value.state === "running";
    }
    // A target that no longer knows the run cannot be running it; any other failure is unknown, so wait.
    return refreshed.problem.status !== 404;
  };

  const fire = async (state: State, due: Date): Promise<void> => {
    const { schedule } = state;
    const scheduledAt = due.toISOString();
    if (state.busy) return record(state, { scheduledAt, outcome: "skipped", reason: "previous-fire-in-progress" });
    state.busy = true;
    try {
      if (await previousRunActive(state)) {
        return record(state, { scheduledAt, outcome: "skipped", reason: "previous-run-active" });
      }
      const resolved = await options.runs.resolveOperation(schedule.targetId, schedule.operationId);
      if (!resolved.ok) {
        return record(state, {
          scheduledAt, outcome: "refused", reason: "operation-unavailable", problem: safeProblem(resolved.problem),
        });
      }
      const { definition } = resolved;
      const { execution } = definition;
      if (execution.confirmationRequired && schedule.acknowledgeImpact !== execution.impact) {
        return record(state, { scheduledAt, outcome: "refused", reason: "confirmation-not-acknowledged" });
      }
      if (schedule.dryRun && !execution.dryRunSupported) {
        return record(state, { scheduledAt, outcome: "refused", reason: "dry-run-unsupported" });
      }
      if (!operationActionInputIsValid(schedule.input, definition, new Date())) {
        return record(state, { scheduledAt, outcome: "refused", reason: "input-invalid" });
      }
      const request: CreateRunRequest = {
        operationRevision: definition.revision,
        input: schedule.input,
        context: { requestId: `gauntlet-${randomUUID()}` },
        ...(schedule.dryRun ? { dryRun: true } : {}),
        ...(execution.idempotency === "none" ? {} : { idempotencyKey: scheduleIdempotencyKey(schedule.id, due) }),
        ...(execution.confirmationRequired
          ? { confirmation: { operationId: definition.id, operationRevision: definition.revision, impact: execution.impact } }
          : {}),
      };
      // The run goes through the same proxy as the dashboard, so the target's environment checks apply.
      const created = await options.runs.create(schedule.targetId, schedule.operationId, request, {
        id: "gauntlet-scheduler",
        displayName: `Schedule ${schedule.id}`,
      }, "scheduler");
      if (!created.ok) {
        return record(state, {
          scheduledAt, outcome: "failed", reason: "run-rejected", problem: safeProblem(created.problem),
        });
      }
      state.lastRun = created.value;
      record(state, { scheduledAt, outcome: "started", runId: created.value.id, runState: created.value.state });
    } catch {
      record(state, { scheduledAt, outcome: "failed", reason: "run-rejected" });
    } finally {
      state.busy = false;
    }
  };

  for (const state of states) {
    if (state.schedule.enabled) arm(state, new Date());
  }

  return Object.freeze({
    list: () => states.map(({ schedule, next, lastFire }): ScheduleStatus => ({
      id: schedule.id,
      cron: schedule.cron,
      timezone: schedule.timezone,
      targetId: schedule.targetId,
      operationId: schedule.operationId,
      dryRun: schedule.dryRun,
      enabled: schedule.enabled,
      nextFireAt: next === null ? null : next.toISOString(),
      lastFire,
    })),
    stop: () => {
      stopped = true;
      for (const state of states) clearTimeout(state.timer);
    },
  });
}
