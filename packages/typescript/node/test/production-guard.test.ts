import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { createAdapterFetchHandler, type AdapterFetchHandlerOptions } from "../src/index.js";
import { boundary, createFixtureCatalog } from "./support/fixture-catalog.js";

type SignalCase = {
  readonly id: string;
  readonly env: Readonly<Record<string, string>>;
  readonly production: boolean;
  readonly variable?: string;
};

const vectors = JSON.parse(await readFile(
  fileURLToPath(import.meta.resolve("@8lines/gauntlet-protocol/fixtures/v1/production-guard-vectors.json")),
  "utf8",
)) as {
  readonly productionSignals: {
    readonly rules: readonly { readonly variable: string; readonly when?: { readonly variable: string } }[];
    readonly cases: readonly SignalCase[];
  };
};

const observedVariables = [...new Set([
  ...vectors.productionSignals.rules.flatMap((rule) =>
    rule.when === undefined ? [rule.variable] : [rule.variable, rule.when.variable]),
  ...vectors.productionSignals.cases.flatMap((signalCase) => Object.keys(signalCase.env)),
])];

function withEnvironment<T>(env: Readonly<Record<string, string>>, run: () => T): T {
  const saved = new Map(observedVariables.map((name) => [name, process.env[name]]));
  for (const name of observedVariables) delete process.env[name];
  Object.assign(process.env, env);
  try {
    return run();
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

function hostileCatalog(): { readonly catalog: never; readonly reads: () => number } {
  let reads = 0;
  const fail = (): never => {
    reads += 1;
    throw new Error("catalog read");
  };
  return {
    catalog: new Proxy({}, { get: fail, getOwnPropertyDescriptor: fail, ownKeys: fail }) as never,
    reads: () => reads,
  };
}

async function assertDisabled(handler: ReturnType<typeof createAdapterFetchHandler>, label: string) {
  for (const target of ["/_gauntlet/v1/health", "/_gauntlet/v1/manifest", "/_gauntlet/v1/operations/x"]) {
    const response = await handler(boundary("GET", target));
    assert.equal(response.status, 503, `${label}: ${target}`);
    assert.equal((await response.json()).type, "urn:gauntlet:problem:adapter-disabled", `${label}: ${target}`);
  }
  const ordinary = await handler(boundary("GET", "/ordinary/health"));
  assert.equal(ordinary.status, 404, label);
}

function captureErrors(t: TestContext) {
  return t.mock.method(console, "error", () => undefined);
}

test("an enabled adapter stays disabled under every shared production signal and logs it once", async (t) => {
  const production = vectors.productionSignals.cases.filter((signalCase) => signalCase.production);
  assert.ok(production.length > 0);
  for (const signalCase of production) {
    const errors = captureErrors(t);
    const { catalog, reads } = hostileCatalog();
    const handler = withEnvironment(signalCase.env, () => createAdapterFetchHandler({ enabled: true, catalog }));
    await assertDisabled(handler, signalCase.id);
    assert.equal(reads(), 0, signalCase.id);
    assert.equal(errors.mock.callCount(), 1, signalCase.id);
    const message = String(errors.mock.calls[0]!.arguments[0]);
    assert.match(message, new RegExp(`\\b${signalCase.variable}\\b`), signalCase.id);
    assert.match(message, /production/, signalCase.id);
    errors.mock.restore();
  }
});

test("an enabled adapter serves when no shared production signal is present", async (t) => {
  const safe = vectors.productionSignals.cases.filter((signalCase) => !signalCase.production);
  assert.ok(safe.some((signalCase) => signalCase.env.NODE_ENV === "production"));
  for (const signalCase of safe) {
    const errors = captureErrors(t);
    const handler = withEnvironment(signalCase.env, () =>
      createAdapterFetchHandler({ enabled: true, catalog: createFixtureCatalog().catalog }));
    assert.equal((await handler(boundary("GET", "/_gauntlet/v1/health"))).status, 200, signalCase.id);
    assert.equal(errors.mock.callCount(), 0, signalCase.id);
    errors.mock.restore();
  }
});

test("the production signal is read once at construction, not per request", async (t) => {
  const errors = captureErrors(t);
  const guarded = withEnvironment({ VERCEL_ENV: "production" }, () =>
    createAdapterFetchHandler({ enabled: true, catalog: createFixtureCatalog().catalog }));
  const serving = withEnvironment({}, () =>
    createAdapterFetchHandler({ enabled: true, catalog: createFixtureCatalog().catalog }));
  await withEnvironment({}, () => assertDisabled(guarded, "signal cleared after construction"));
  assert.equal(
    (await withEnvironment({ VERCEL_ENV: "production" }, () => serving(boundary("GET", "/_gauntlet/v1/health")))).status,
    200,
  );
  assert.equal(errors.mock.callCount(), 1);
});

test("a disabled adapter never inspects or reports production signals", (t) => {
  const errors = captureErrors(t);
  for (const enabled of [undefined, false, "true"] as const) {
    const { catalog, reads } = hostileCatalog();
    withEnvironment({ VERCEL_ENV: "production" }, () =>
      createAdapterFetchHandler({ enabled: enabled as never, catalog }));
    assert.equal(reads(), 0);
  }
  assert.equal(errors.mock.callCount(), 0);
});

test("the guard does not depend on a process global being present", async (t) => {
  const errors = captureErrors(t);
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "process")!;
  const catalog = createFixtureCatalog().catalog;
  let handler: ReturnType<typeof createAdapterFetchHandler>;
  Object.defineProperty(globalThis, "process", { value: undefined, configurable: true, writable: true });
  try {
    handler = createAdapterFetchHandler({ enabled: true, catalog });
  } finally {
    Object.defineProperty(globalThis, "process", descriptor);
  }
  assert.equal((await handler(boundary("GET", "/_gauntlet/v1/health"))).status, 200);
  assert.equal(errors.mock.callCount(), 0);
});

test("enabled is snapshotted at construction so later option mutation cannot skip startup validation", async () => {
  const { catalog, reads } = hostileCatalog();
  const options: { -readonly [K in keyof AdapterFetchHandlerOptions]: AdapterFetchHandlerOptions[K] } = {
    enabled: false,
    catalog,
  };
  const handler = withEnvironment({}, () => createAdapterFetchHandler(options));
  options.enabled = true;
  await assertDisabled(handler, "enabled after construction");
  assert.equal(reads(), 0);

  const fixture = createFixtureCatalog();
  const enabledOptions: { -readonly [K in keyof AdapterFetchHandlerOptions]: AdapterFetchHandlerOptions[K] } = {
    enabled: true,
    catalog: fixture.catalog,
  };
  const serving = withEnvironment({}, () => createAdapterFetchHandler(enabledOptions));
  enabledOptions.catalog = catalog;
  assert.equal((await serving(boundary("GET", "/_gauntlet/v1/health"))).status, 200);
  assert.equal(reads(), 0);
});

test("an unreadable runtime environment keeps an enabled adapter disabled without throwing", async (t) => {
  const errors = captureErrors(t);
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "process")!;
  const { catalog, reads } = hostileCatalog();
  let handler: ReturnType<typeof createAdapterFetchHandler>;
  const unreadable = new Proxy({}, { get() { throw new Error("env denied"); } });
  Object.defineProperty(globalThis, "process", { value: { env: unreadable }, configurable: true, writable: true });
  try {
    handler = createAdapterFetchHandler({ enabled: true, catalog });
  } finally {
    Object.defineProperty(globalThis, "process", descriptor);
  }
  await assertDisabled(handler, "unreadable environment");
  assert.equal(reads(), 0);
  assert.equal(errors.mock.callCount(), 1);
});
