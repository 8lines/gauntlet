import assert from "node:assert/strict";
import { test } from "node:test";
import { hashApiToken } from "../src/auth/api-tokens.js";
import { authConfiguration } from "../src/auth/config.js";
import { globMatches, impactInScope, operationInScope, targetInScope, type AccessScope } from "../src/auth/scope.js";

const salt = Buffer.alloc(16, 1).toString("base64url");
const hash = `scrypt$16384$8$1$${salt}$${Buffer.alloc(32, 2).toString("base64url")}`;
const tokenHash = hashApiToken(`gat_${"A".repeat(43)}`);

function withScope(scope: unknown) {
  return authConfiguration({
    mode: "password",
    publicUrl: "https://gauntlet.qa.internal",
    password: { shared: { hash } },
    tokens: [{ name: "agent", hash: tokenHash, scope }],
  });
}

test("globs match whole IDs with * as any run of characters", () => {
  const cases: ReadonlyArray<readonly [string, string, boolean]> = [
    ["acme", "acme", true],
    ["acme", "acme-2", false],
    ["acme*", "acme", true],
    ["acme*", "acme-staging", true],
    ["*-staging", "shop-staging", true],
    ["*-staging", "shop-staging-2", false],
    ["seed-*-users", "seed-demo-users", true],
    ["seed-*-users", "seed-users", false],
    ["*", "anything.at:all", true],
    ["a*b*c", "aXbYbZc", true],
    ["a*b*c", "aXbYbZ", false],
  ];
  for (const [glob, value, expected] of cases) assert.equal(globMatches(glob, value), expected, `${glob} ~ ${value}`);
});

test("a long glob of stars against a long ID finishes quickly", () => {
  const started = performance.now();
  assert.equal(globMatches(`${"a*".repeat(60)}b`, "a".repeat(128)), false);
  assert.ok(performance.now() - started < 50);
});

test("scope checks: omitted lists allow everything, unknown values deny", () => {
  const scope: AccessScope = { targets: ["shop-*"], operations: ["seed-*"], maxImpact: "write", readOnly: false };
  assert.equal(targetInScope(undefined, "anything"), true);
  assert.equal(targetInScope(scope, "shop-a"), true);
  assert.equal(targetInScope(scope, "billing"), false);
  assert.equal(targetInScope(scope, undefined), false);
  assert.equal(operationInScope(scope, "shop-a", "seed-users"), true);
  assert.equal(operationInScope(scope, "shop-a", "drop-db"), false);
  assert.equal(operationInScope(scope, "billing", "seed-users"), false);
  assert.equal(operationInScope({ readOnly: true }, "billing", "drop-db"), true);
  assert.equal(impactInScope(scope, "read"), true);
  assert.equal(impactInScope(scope, "write"), true);
  assert.equal(impactInScope(scope, "destructive"), false);
  assert.equal(impactInScope(scope, "catastrophic"), false);
  assert.equal(impactInScope({ readOnly: false }, "catastrophic"), true);
});

test("a token scope parses; a token without one has full access", () => {
  const configuration = withScope({ targets: ["shop-*", "shop-*"], operations: ["seed-*"], maxImpact: "write", readOnly: true });
  if (configuration.mode !== "password") return assert.fail();
  assert.deepEqual(configuration.tokens.get(tokenHash), {
    name: "agent",
    scope: { targets: ["shop-*"], operations: ["seed-*"], maxImpact: "write", readOnly: true },
  });
  const unscoped = withScope(undefined);
  if (unscoped.mode !== "password") return assert.fail();
  assert.deepEqual(unscoped.tokens.get(tokenHash), { name: "agent" });
  const impactOnly = withScope({ maxImpact: "read" });
  if (impactOnly.mode !== "password") return assert.fail();
  assert.deepEqual(impactOnly.tokens.get(tokenHash)?.scope, { maxImpact: "read", readOnly: false });
});

test("unknown or empty scope values are refused instead of widening access", () => {
  for (const scope of [
    {},
    null,
    [],
    "read-only",
    { readonly: true },
    { roles: ["admin"] },
    { targets: [] },
    { targets: "shop-*" },
    { targets: ["shop/*"] },
    { targets: [""] },
    { operations: ["seed users"] },
    { operations: [42] },
    { maxImpact: "admin" },
    { maxImpact: "Destructive" },
    { readOnly: "yes" },
    { readOnly: 1 },
  ]) {
    assert.throws(() => withScope(scope), TypeError, JSON.stringify(scope));
  }
});
