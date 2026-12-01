import { isProtocolId } from "./identifiers.js";
import { assertRuntimeJsonData } from "./revision.js";
import type { EnvironmentDescriptor, EnvironmentKind } from "./types.js";

const KINDS = new Set<EnvironmentKind>([
  "development", "test", "qa", "staging", "uat", "preview", "sandbox",
]);
// Keep in sync with productionPattern in fixtures/v1/production-guard-vectors.json.
const PRODUCTION_TOKEN = /(^|[._:-])(prod|prd|production|live)[0-9]*($|[._:-])/i;

type ProductionSignalRule =
  | { readonly variable: string; readonly equals: string; readonly when?: { readonly variable: string; readonly equals: string } }
  | { readonly variable: string; readonly matchesProductionPattern: true };

// Ordered runtime platform signals from fixtures/v1/production-guard-vectors.json.
// NODE_ENV and APP_ENV are deliberately absent: staging deployments routinely set them to production.
const PRODUCTION_SIGNAL_RULES: readonly ProductionSignalRule[] = Object.freeze([
  { variable: "VERCEL_ENV", equals: "production" },
  { variable: "CONTEXT", equals: "production", when: { variable: "NETLIFY", equals: "true" } },
  { variable: "ENVIRONMENT", matchesProductionPattern: true },
  { variable: "DEPLOY_ENV", matchesProductionPattern: true },
  { variable: "DEPLOYMENT_ENVIRONMENT", matchesProductionPattern: true },
  { variable: "RAILWAY_ENVIRONMENT", matchesProductionPattern: true },
  { variable: "RAILWAY_ENVIRONMENT_NAME", matchesProductionPattern: true },
]);

export interface ProductionSignal {
  readonly variable: string;
  readonly value: string;
}

/**
 * Returns the first runtime platform variable that marks this process as production, or
 * undefined when none does. An enabled adapter must stay disabled when this returns a signal.
 */
export function findProductionSignal(
  env: Readonly<Record<string, string | undefined>>,
): ProductionSignal | undefined {
  for (const rule of PRODUCTION_SIGNAL_RULES) {
    const value = env[rule.variable];
    if (typeof value !== "string" || value === "") continue;
    const matches = "equals" in rule
      ? value === rule.equals && (rule.when === undefined || env[rule.when.variable] === rule.when.equals)
      : PRODUCTION_TOKEN.test(value);
    if (matches) return Object.freeze({ variable: rule.variable, value });
  }
  return undefined;
}

function invalidEnvironment(): TypeError {
  return new TypeError("Invalid non-production environment descriptor");
}

export function assertNonProductionEnvironment(value: unknown): EnvironmentDescriptor {
  try {
    assertRuntimeJsonData(value);
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw invalidEnvironment();
    const keys = Object.keys(value);
    if (keys.length !== 2 || !Object.hasOwn(value, "name") || !Object.hasOwn(value, "kind")) {
      throw invalidEnvironment();
    }
    const record = value as Readonly<Record<string, unknown>>;
    if (!isProtocolId(record.name)
      || PRODUCTION_TOKEN.test(record.name)
      || typeof record.kind !== "string"
      || !KINDS.has(record.kind as EnvironmentKind)) {
      throw invalidEnvironment();
    }
    return Object.freeze({ name: record.name, kind: record.kind as EnvironmentKind });
  } catch {
    throw invalidEnvironment();
  }
}
