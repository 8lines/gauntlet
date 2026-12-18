import { createHmac, randomUUID } from "node:crypto";
import {
  isProtocolId,
  type EnvironmentDescriptor,
  type OperationDefinition,
  type OperationImpact,
  type ProtocolId,
  type Run,
  type RunState,
} from "@8lines/gauntlet-protocol";
import { publicUrl as parsePublicUrl } from "./auth/config.js";

export const RUN_NOTIFICATION_EVENTS = [
  "run.accepted",
  "run.succeeded",
  "run.failed",
  "run.cancelled",
  "run.timed_out",
] as const;
export type RunNotificationEvent = typeof RUN_NOTIFICATION_EVENTS[number];
export type WebhookFormat = "json" | "slack";

/** The `notifications` section of the configuration file: webhook URLs and secrets are named, never inlined. */
export interface WebhookConfiguration {
  readonly id: ProtocolId;
  /** Environment variable holding the webhook URL. */
  readonly urlEnv: string;
  /** Environment variable holding the HMAC signing secret; required for `json`. */
  readonly secretEnv?: string;
  readonly format: WebhookFormat;
  readonly events: readonly RunNotificationEvent[];
  readonly targets?: readonly ProtocolId[];
  readonly operations?: readonly ProtocolId[];
  readonly minimumImpact?: OperationImpact;
}

export interface NotificationsConfiguration {
  /** Origin the run links in notifications use; defaults to `auth.publicUrl`. */
  readonly publicUrl?: URL;
  readonly webhooks: readonly WebhookConfiguration[];
}

export interface Webhook extends WebhookConfiguration {
  readonly url: URL;
  readonly secret?: string;
}

export interface NotificationOptions {
  readonly publicUrl?: URL;
  readonly webhooks: readonly Webhook[];
}

export const NO_NOTIFICATIONS: NotificationsConfiguration = Object.freeze({ webhooks: Object.freeze([]) });
export const MIN_WEBHOOK_SECRET_LENGTH = 32;
export const WEBHOOK_PAYLOAD_VERSION = 1;

const IMPACT_ORDER: Readonly<Record<OperationImpact, number>> = { read: 0, write: 1, destructive: 2 };
const ENV_NAME = /^[A-Z_][A-Z0-9_]{0,127}$/;
const WEBHOOK_KEYS = ["id", "urlEnv", "secretEnv", "format", "events", "targets", "operations", "minimumImpact"];
const MAX_WEBHOOKS = 32;

function invalid(): TypeError {
  return new TypeError("Invalid notifications configuration");
}

function plainRecord(value: unknown, allowed: readonly string[]): Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw invalid();
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) throw invalid();
  const record: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || !allowed.includes(key)) throw invalid();
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) throw invalid();
    record[key] = descriptor.value;
  }
  return record;
}

function uniqueList<T>(value: unknown, accept: (item: unknown) => item is T): readonly T[] {
  if (!Array.isArray(value) || value.length === 0 || !value.every(accept) || new Set(value).size !== value.length) {
    throw invalid();
  }
  return Object.freeze([...value]);
}

const isEvent = (item: unknown): item is RunNotificationEvent =>
  (RUN_NOTIFICATION_EVENTS as readonly unknown[]).includes(item);

function webhookConfiguration(value: unknown): WebhookConfiguration {
  const record = plainRecord(value, WEBHOOK_KEYS);
  if (!isProtocolId(record.id)
    || typeof record.urlEnv !== "string" || !ENV_NAME.test(record.urlEnv)
    || (record.secretEnv !== undefined && (typeof record.secretEnv !== "string" || !ENV_NAME.test(record.secretEnv)))
    || (record.format !== "json" && record.format !== "slack")
    // Generic receivers must be able to authenticate what they act on.
    || (record.format === "json" && record.secretEnv === undefined)
    || (record.minimumImpact !== undefined && !Object.hasOwn(IMPACT_ORDER, record.minimumImpact as string))) {
    throw invalid();
  }
  return Object.freeze({
    id: record.id,
    urlEnv: record.urlEnv,
    ...(record.secretEnv === undefined ? {} : { secretEnv: record.secretEnv as string }),
    format: record.format,
    events: uniqueList(record.events, isEvent),
    ...(record.targets === undefined ? {} : { targets: uniqueList(record.targets, isProtocolId) }),
    ...(record.operations === undefined ? {} : { operations: uniqueList(record.operations, isProtocolId) }),
    ...(record.minimumImpact === undefined ? {} : { minimumImpact: record.minimumImpact as OperationImpact }),
  });
}

/** Validates the optional `notifications` section; an omitted section sends nothing. */
export function notificationsConfiguration(value: unknown): NotificationsConfiguration {
  if (value === undefined) return NO_NOTIFICATIONS;
  const record = plainRecord(value, ["publicUrl", "webhooks"]);
  if (!Array.isArray(record.webhooks) || record.webhooks.length > MAX_WEBHOOKS) throw invalid();
  const webhooks = (record.webhooks as unknown[]).map(webhookConfiguration);
  if (new Set(webhooks.map(({ id }) => id)).size !== webhooks.length) throw invalid();
  return Object.freeze({
    ...(record.publicUrl === undefined ? {} : { publicUrl: parsePublicUrl(record.publicUrl) }),
    webhooks: Object.freeze(webhooks),
  });
}

/**
 * Reads every webhook's URL and secret from the environment. Messages name the webhook and the
 * variable, never its value.
 */
export function resolveWebhooks(
  configuration: NotificationsConfiguration,
  read: (name: string) => string | undefined,
): readonly Webhook[] {
  return Object.freeze(configuration.webhooks.map((webhook) => {
    const rawUrl = read(webhook.urlEnv);
    if (rawUrl === undefined || rawUrl === "") {
      throw new TypeError(`Webhook ${webhook.id}: ${webhook.urlEnv} is not set`);
    }
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      throw new TypeError(`Webhook ${webhook.id}: ${webhook.urlEnv} is not a valid URL`);
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new TypeError(`Webhook ${webhook.id}: ${webhook.urlEnv} must use http or https`);
    }
    const secret = webhook.secretEnv === undefined ? undefined : read(webhook.secretEnv);
    if (webhook.secretEnv !== undefined && (secret === undefined || secret.length < MIN_WEBHOOK_SECRET_LENGTH)) {
      throw new TypeError(`Webhook ${webhook.id}: ${webhook.secretEnv} must hold at least ${MIN_WEBHOOK_SECRET_LENGTH} characters`);
    }
    return Object.freeze({ ...webhook, url, ...(secret === undefined ? {} : { secret }) });
  }));
}

/** `v1=` and the hex HMAC-SHA256 of `<timestamp>.<body>`. */
export function webhookSignature(secret: string, timestamp: string, body: string): string {
  return `v1=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
}

export interface RunTransition {
  readonly targetId: string;
  readonly definition: OperationDefinition;
  /**
   * The stored projection before this one: undefined when the run was just accepted, the same
   * sequence when a caller read the run without a change.
   */
  readonly previous: Run | undefined;
  readonly run: Run;
  readonly actor?: { readonly id: string; readonly displayName: string };
}

export interface RunNotifier {
  observe(transition: RunTransition): void;
  close(): void;
}

export interface RunNotifierTiming {
  readonly deliveryTimeoutMs: number;
  /** Delay before each retry; its length is the number of retries. */
  readonly retryDelaysMs: readonly number[];
  /** Delays between fallback reads of an unobserved run; the last one repeats. */
  readonly watchDelaysMs: readonly number[];
  readonly maxWatchMs: number;
  readonly maxWatchedRuns: number;
}

export const DEFAULT_NOTIFIER_TIMING: RunNotifierTiming = Object.freeze({
  deliveryTimeoutMs: 5_000,
  retryDelaysMs: Object.freeze([1_000, 5_000]),
  watchDelaysMs: Object.freeze([5_000, 15_000, 30_000, 60_000]),
  maxWatchMs: 60 * 60_000,
  maxWatchedRuns: 256,
});

export interface RunNotifierOptions {
  readonly environment: EnvironmentDescriptor;
  readonly basePath: string;
  readonly notifications: NotificationOptions;
  /** Reads a run through the proxy, which reports any transition back to `observe`. */
  readonly refresh: (targetId: string, runId: string) => Promise<unknown>;
  readonly fetch?: (input: string, init: RequestInit) => Promise<Response>;
  readonly log?: (message: string) => void;
  readonly timing?: RunNotifierTiming;
}

const ACTIVE_STATES: ReadonlySet<RunState> = new Set(["queued", "running"]);
const TERMINAL_EVENTS: Readonly<Record<Exclude<RunState, "queued" | "running">, RunNotificationEvent>> = {
  succeeded: "run.succeeded",
  failed: "run.failed",
  partial: "run.failed",
  expired: "run.failed",
  cancelled: "run.cancelled",
  timed_out: "run.timed_out",
};
const SLACK_HEADLINES: Readonly<Record<RunNotificationEvent, string>> = {
  "run.accepted": ":arrow_forward: Run accepted",
  "run.succeeded": ":white_check_mark: Run succeeded",
  "run.failed": ":x: Run failed",
  "run.cancelled": ":no_entry_sign: Run cancelled",
  "run.timed_out": ":hourglass: Run timed out",
};

function terminalEvent(run: Run): RunNotificationEvent | undefined {
  return ACTIVE_STATES.has(run.state) ? undefined : TERMINAL_EVENTS[run.state as keyof typeof TERMINAL_EVENTS];
}

function slackEscape(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function defaultLog(message: string): void {
  try {
    process.emitWarning(message, { code: "GAUNTLET_WEBHOOK" });
  } catch {
    // A warning transport must not affect runs.
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref());

export function createRunNotifier(options: RunNotifierOptions): RunNotifier {
  const timing = options.timing ?? DEFAULT_NOTIFIER_TIMING;
  const log = options.log ?? defaultLog;
  const send = options.fetch ?? ((input: string, init: RequestInit) => fetch(input, init));
  const { webhooks, publicUrl } = options.notifications;
  /** Runs some webhook wants a terminal event for: actor and the last time any caller observed them. */
  const watched = new Map<string, {
    readonly actor: RunTransition["actor"];
    readonly since: number;
    lastSeen: number;
    timer?: NodeJS.Timeout;
  }>();
  let closed = false;
  let capacityLogged = false;

  const matches = (webhook: Webhook, event: RunNotificationEvent, targetId: string, definition: OperationDefinition) =>
    webhook.events.includes(event)
    && (webhook.targets === undefined || webhook.targets.includes(targetId))
    && (webhook.operations === undefined || webhook.operations.includes(definition.id))
    && (webhook.minimumImpact === undefined
      || IMPACT_ORDER[definition.execution.impact] >= IMPACT_ORDER[webhook.minimumImpact]);

  const runUrl = (targetId: string, run: Run): string | undefined => publicUrl === undefined
    ? undefined
    : `${publicUrl.origin}${options.basePath}/t/${encodeURIComponent(targetId)}/o/${encodeURIComponent(run.operationId)}/r/${encodeURIComponent(run.id)}`;

  /** Ids, names, states, principal and the link only: never input, output, artifacts or problem details. */
  const jsonPayload = (id: string, event: RunNotificationEvent, transition: RunTransition, actor: RunTransition["actor"]) => {
    const { run, definition, targetId } = transition;
    const url = runUrl(targetId, run);
    return {
      version: WEBHOOK_PAYLOAD_VERSION,
      id,
      event,
      occurredAt: run.updatedAt,
      environment: { name: options.environment.name, kind: options.environment.kind },
      target: { id: targetId },
      operation: {
        id: definition.id,
        revision: definition.revision,
        label: definition.label,
        impact: definition.execution.impact,
      },
      run: {
        id: run.id,
        state: run.state,
        createdAt: run.createdAt,
        updatedAt: run.updatedAt,
        ...(run.completedAt === undefined ? {} : { completedAt: run.completedAt }),
        ...(run.problem === undefined ? {} : { problem: { type: run.problem.type, title: run.problem.title, status: run.problem.status } }),
        ...(url === undefined ? {} : { url }),
      },
      principal: actor === undefined ? null : { id: actor.id, displayName: actor.displayName },
    };
  };

  const slackPayload = (event: RunNotificationEvent, transition: RunTransition, actor: RunTransition["actor"]) => {
    const { run, definition, targetId } = transition;
    const url = runUrl(targetId, run);
    const state = event === "run.failed" && run.state !== "failed" ? ` (${run.state})` : "";
    const parts = [
      `${SLACK_HEADLINES[event]}${state}: *${slackEscape(definition.label)}* \`${slackEscape(definition.id)}\``,
      `${definition.execution.impact} on \`${slackEscape(targetId)}\` in ${slackEscape(options.environment.name)}`,
      ...(actor === undefined ? [] : [`by ${slackEscape(actor.displayName)}`]),
      ...(run.problem === undefined ? [] : [slackEscape(run.problem.title)]),
      url === undefined ? `run \`${slackEscape(run.id)}\`` : `<${url}|Open run ${slackEscape(run.id)}>`,
    ];
    return { text: parts.join(" · ") };
  };

  const deliver = async (webhook: Webhook, event: RunNotificationEvent, transition: RunTransition, actor: RunTransition["actor"]) => {
    const id = randomUUID();
    const body = JSON.stringify(webhook.format === "slack"
      ? slackPayload(event, transition, actor)
      : jsonPayload(id, event, transition, actor));
    let reason = "not attempted";
    for (let attempt = 0; attempt <= timing.retryDelaysMs.length; attempt += 1) {
      if (attempt > 0) await sleep(timing.retryDelaysMs[attempt - 1]!);
      if (closed) return;
      const timestamp = String(Math.floor(Date.now() / 1000));
      const headers: Record<string, string> = {
        "content-type": "application/json",
        "user-agent": "Gauntlet-Webhook/1",
        "gauntlet-webhook-id": id,
        "gauntlet-webhook-event": event,
        "gauntlet-webhook-timestamp": timestamp,
        ...(webhook.secret === undefined ? {} : { "gauntlet-webhook-signature": webhookSignature(webhook.secret, timestamp, body) }),
      };
      try {
        const response = await send(webhook.url.href, {
          method: "POST",
          headers,
          body,
          redirect: "error",
          signal: AbortSignal.timeout(timing.deliveryTimeoutMs),
        });
        void response.body?.cancel().catch(() => undefined);
        if (response.ok) return;
        reason = `HTTP ${response.status}`;
        if (response.status < 500 && response.status !== 408 && response.status !== 429) break;
      } catch (error) {
        reason = error instanceof Error && error.name === "TimeoutError" ? "timeout" : "network error";
      }
    }
    // The host only: the path and query of a webhook URL are often its secret.
    log(`Webhook ${webhook.id} (${webhook.url.host}) failed to deliver ${event} for run ${transition.run.id}: ${reason}`);
  };

  const dispatch = (event: RunNotificationEvent, transition: RunTransition, actor: RunTransition["actor"]) => {
    for (const webhook of webhooks) {
      if (matches(webhook, event, transition.targetId, transition.definition)) {
        void deliver(webhook, event, transition, actor).catch(() => undefined);
      }
    }
  };

  const key = (targetId: string, runId: string) => `${targetId}\u0000${runId}`;

  const unwatch = (runKey: string) => {
    clearTimeout(watched.get(runKey)?.timer);
    watched.delete(runKey);
  };

  /**
   * Fallback for runs nobody keeps reading: read it through the proxy only when no caller has
   * observed it for the current delay, and give up after `maxWatchMs`.
   */
  const schedule = (targetId: string, runId: string, step: number) => {
    const runKey = key(targetId, runId);
    const entry = watched.get(runKey);
    if (entry === undefined || closed) return;
    const delay = timing.watchDelaysMs[Math.min(step, timing.watchDelaysMs.length - 1)]!;
    entry.timer = setTimeout(() => {
      const now = Date.now();
      if (!watched.has(runKey)) return;
      if (now - entry.since >= timing.maxWatchMs) {
        unwatch(runKey);
        log(`Stopped watching run ${runId} on target ${targetId}: no terminal state within ${Math.round(timing.maxWatchMs / 60_000)} minutes`);
        return;
      }
      if (now - entry.lastSeen < delay) {
        schedule(targetId, runId, step + 1);
        return;
      }
      void options.refresh(targetId, runId)
        .catch(() => undefined)
        .finally(() => schedule(targetId, runId, step + 1));
    }, delay);
    entry.timer.unref();
  };

  return Object.freeze({
    observe(transition: RunTransition): void {
      if (closed || webhooks.length === 0) return;
      const { targetId, run, previous, definition } = transition;
      const runKey = key(targetId, run.id);
      const entry = watched.get(runKey);
      const actor = transition.actor ?? entry?.actor;
      const now = Date.now();
      if (entry !== undefined) entry.lastSeen = now;
      if (previous !== undefined && previous.sequence === run.sequence) return;
      if (previous === undefined) {
        dispatch("run.accepted", transition, actor);
        const wantsTerminal = ACTIVE_STATES.has(run.state)
          && webhooks.some((webhook) => RUN_NOTIFICATION_EVENTS.some((event) =>
            event !== "run.accepted" && matches(webhook, event, targetId, definition)));
        if (wantsTerminal && entry === undefined) {
          if (watched.size >= timing.maxWatchedRuns) {
            if (!capacityLogged) log(`Watching ${timing.maxWatchedRuns} runs already: later runs notify only when a caller reads them`);
            capacityLogged = true;
          } else {
            watched.set(runKey, { actor, since: now, lastSeen: now });
            schedule(targetId, run.id, 0);
          }
        }
      }
      const event = terminalEvent(run);
      if (event !== undefined && (previous === undefined || terminalEvent(previous) === undefined)) {
        dispatch(event, transition, actor);
      }
      if (event !== undefined) unwatch(runKey);
    },
    close(): void {
      closed = true;
      for (const runKey of [...watched.keys()]) unwatch(runKey);
    },
  });
}
