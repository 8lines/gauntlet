import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { assertNonProductionEnvironment, findProductionSignal } from "../src/index.js";

const kinds = [
  "development", "test", "qa", "staging", "uat", "preview", "sandbox",
] as const;

test("owns and freezes every supported non-production environment", () => {
  for (const kind of kinds) {
    const source = { name: `client-${kind}`, kind };
    const result = assertNonProductionEnvironment(source);
    assert.deepEqual(result, source);
    assert.notEqual(result, source);
    assert.equal(Object.isFrozen(result), true);
  }
});

test("rejects production aliases as separated tokens", () => {
  for (const name of [
    "prod", "PRODUCTION", "live", "pp-prod", "prod-eu", "client.production",
    "live_eu", "sandbox:prod:blue", "non-production",
  ]) {
    assert.throws(
      () => assertNonProductionEnvironment({ name, kind: "staging" }),
      new TypeError("Invalid non-production environment descriptor"),
      name,
    );
  }
  assert.equal(assertNonProductionEnvironment({ name: "product-demo", kind: "preview" }).name, "product-demo");
  assert.equal(assertNonProductionEnvironment({ name: "lively", kind: "test" }).name, "lively");
});

test("rejects closed-shape and hostile values without invoking accessors", () => {
  const invalid: unknown[] = [
    null,
    [],
    {},
    { name: "dev" },
    { kind: "test" },
    { name: "dev", kind: "production" },
    { name: "dev", kind: "test", extra: true },
    Object.create({ name: "dev", kind: "test" }),
  ];
  for (const value of invalid) {
    assert.throws(() => assertNonProductionEnvironment(value), TypeError);
  }

  let getterCalled = false;
  const accessor = { name: "dev" } as Record<string, unknown>;
  Object.defineProperty(accessor, "kind", {
    enumerable: true,
    get() {
      getterCalled = true;
      return "test";
    },
  });
  assert.throws(() => assertNonProductionEnvironment(accessor), TypeError);
  assert.equal(getterCalled, false);
});

type ProductionSignalRule = {
  readonly variable: string;
  readonly equals?: string;
  readonly matchesProductionPattern?: true;
  readonly when?: { readonly variable: string; readonly equals: string };
};

type ProductionGuardVectors = {
  readonly productionPattern: string;
  readonly environmentNames: { readonly rejected: readonly string[]; readonly accepted: readonly string[] };
  readonly productionSignals: {
    readonly rules: readonly ProductionSignalRule[];
    readonly cases: readonly {
      readonly id: string;
      readonly env: Readonly<Record<string, string>>;
      readonly production: boolean;
      readonly variable?: string;
    }[];
  };
};

async function productionGuardVectors(): Promise<ProductionGuardVectors> {
  return JSON.parse(await readFile(
    new URL("../fixtures/v1/production-guard-vectors.json", import.meta.url),
    "utf8",
  )) as ProductionGuardVectors;
}

test("every shared production-guard environment name has the shared outcome", async () => {
  const { productionPattern, environmentNames } = await productionGuardVectors();
  const pattern = new RegExp(productionPattern, "i");
  assert.ok(environmentNames.rejected.length > 0);
  assert.ok(environmentNames.accepted.length > 0);
  for (const name of environmentNames.rejected) {
    assert.equal(pattern.test(name), true, `pattern: ${name}`);
    assert.throws(
      () => assertNonProductionEnvironment({ name, kind: "staging" }),
      new TypeError("Invalid non-production environment descriptor"),
      name,
    );
  }
  for (const name of environmentNames.accepted) {
    assert.equal(pattern.test(name), false, `pattern: ${name}`);
    assert.deepEqual(assertNonProductionEnvironment({ name, kind: "staging" }), { name, kind: "staging" }, name);
  }
});

test("every shared production-signal case has the shared outcome", async () => {
  const { productionSignals } = await productionGuardVectors();
  assert.ok(productionSignals.cases.length > 0);
  for (const signalCase of productionSignals.cases) {
    const signal = findProductionSignal(signalCase.env);
    if (signalCase.production) {
      assert.ok(signalCase.variable, signalCase.id);
      assert.deepEqual(signal, {
        variable: signalCase.variable,
        value: signalCase.env[signalCase.variable],
      }, signalCase.id);
      assert.equal(Object.isFrozen(signal), true, signalCase.id);
    } else {
      assert.equal(signal, undefined, signalCase.id);
    }
  }
});

test("every shared production-signal rule fires on its own and only on its own terms", async () => {
  const { productionSignals } = await productionGuardVectors();
  for (const rule of productionSignals.rules) {
    const value = rule.equals ?? "eu-prd";
    const env = {
      [rule.variable]: value,
      ...(rule.when === undefined ? {} : { [rule.when.variable]: rule.when.equals }),
    };
    assert.deepEqual(findProductionSignal(env), { variable: rule.variable, value }, rule.variable);
    assert.equal(findProductionSignal({ ...env, [rule.variable]: "" }), undefined, rule.variable);
    assert.equal(findProductionSignal({ ...env, [rule.variable]: "staging" }), undefined, rule.variable);
    if (rule.equals !== undefined) {
      assert.equal(findProductionSignal({ ...env, [rule.variable]: rule.equals.toUpperCase() }), undefined, rule.variable);
    }
    if (rule.when !== undefined) {
      assert.equal(findProductionSignal({ [rule.variable]: value }), undefined, rule.variable);
      assert.equal(findProductionSignal({ ...env, [rule.when.variable]: "TRUE" }), undefined, rule.variable);
    }
  }
  assert.equal(findProductionSignal({ NODE_ENV: "production", APP_ENV: "prod" }), undefined);
  assert.equal(findProductionSignal({ ENVIRONMENT: undefined }), undefined);
});

test("the production token is exactly the shared productionPattern", async () => {
  const { productionPattern } = await productionGuardVectors();
  const source = await readFile(new URL("../src/environment.ts", import.meta.url), "utf8");
  assert.ok(source.includes(`const PRODUCTION_TOKEN = /${productionPattern}/i;`));
});
