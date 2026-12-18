import type { OperationImpact } from "@8lines/gauntlet-protocol";
import type { Principal } from "./principal.js";

/** What an API token may do; a token without a scope has full access. */
export interface AccessScope {
  /** Target ID globs; omitted ⇒ every target. */
  readonly targets?: readonly string[];
  /** Operation ID globs; omitted ⇒ every operation. */
  readonly operations?: readonly string[];
  /** Highest operation impact the token may run or cancel; omitted ⇒ any. */
  readonly maxImpact?: OperationImpact;
  /** Catalog and run status only: no runs, cancellations, uploads, data-source queries or session launches. */
  readonly readOnly: boolean;
}

const IMPACT_RANK: Readonly<Record<OperationImpact, number>> = Object.freeze({ read: 0, write: 1, destructive: 2 });
/** A protocol ID in which `*` stands for any run of characters, including none. */
const GLOB = /^[A-Za-z0-9*][A-Za-z0-9._:*-]{0,127}$/;

export function isOperationImpact(value: unknown): value is OperationImpact {
  return typeof value === "string" && Object.hasOwn(IMPACT_RANK, value);
}

export function isScopeGlob(value: unknown): value is string {
  return typeof value === "string" && GLOB.test(value);
}

/** Linear-time wildcard match, so no glob can backtrack catastrophically. */
export function globMatches(glob: string, value: string): boolean {
  let g = 0;
  let v = 0;
  let star = -1;
  let mark = 0;
  while (v < value.length) {
    if (g < glob.length && glob[g] !== "*" && glob[g] === value[v]) {
      g += 1;
      v += 1;
    } else if (g < glob.length && glob[g] === "*") {
      star = g;
      g += 1;
      mark = v;
    } else if (star !== -1) {
      g = star + 1;
      mark += 1;
      v = mark;
    } else {
      return false;
    }
  }
  while (g < glob.length && glob[g] === "*") g += 1;
  return g === glob.length;
}

function listed(globs: readonly string[] | undefined, value: unknown): boolean {
  if (typeof value !== "string") return false;
  return globs === undefined || globs.some((glob) => globMatches(glob, value));
}

export function principalScope(principal: Principal): AccessScope | undefined {
  return principal.kind === "token" ? principal.scope : undefined;
}

export function targetInScope(scope: AccessScope | undefined, targetId: unknown): boolean {
  return scope === undefined || listed(scope.targets, targetId);
}

export function operationInScope(scope: AccessScope | undefined, targetId: unknown, operationId: unknown): boolean {
  return scope === undefined || (listed(scope.targets, targetId) && listed(scope.operations, operationId));
}

/** An impact this server does not know is out of every bounded scope. */
export function impactInScope(scope: AccessScope | undefined, impact: unknown): boolean {
  if (scope?.maxImpact === undefined) return true;
  return isOperationImpact(impact) && IMPACT_RANK[impact] <= IMPACT_RANK[scope.maxImpact];
}
