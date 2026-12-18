import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { parseDocument } from "yaml";
import { Ajv2020 } from "ajv/dist/2020.js";
import { DEFAULT_CONFIG_FILE, MAX_CONFIG_BYTES } from "../src/config.js";
import { notificationsConfiguration } from "../src/notifications.js";

const root = new URL("../../../", import.meta.url);
const schemaUrl = new URL("config/gauntlet-config-v1.schema.json", root);
const mainRuntimeKeys = [
  "GAUNTLET_HOST",
  "GAUNTLET_PORT",
  "GAUNTLET_DASHBOARD_DIR",
  "GAUNTLET_WIDGET_DIR",
  "GAUNTLET_AUTH_SECRET",
  "GAUNTLET_DATA_DIR",
  "GAUNTLET_BASE_PATH",
  "GAUNTLET_RUN_HISTORY_MAX_RUNS",
  "GAUNTLET_RUN_HISTORY_MAX_AGE_DAYS",
] as const;
const configurationFileKey = "GAUNTLET_CONFIG_FILE";
const legacySourceKeys = [
  "GAUNTLET_TARGETS_JSON",
  "GAUNTLET_INSTANCE_NAME",
  "GAUNTLET_ENVIRONMENT_NAME",
  "GAUNTLET_ENVIRONMENT_KIND",
] as const;
const configurationSourceKeys = [
  configurationFileKey,
  ...legacySourceKeys,
] as const;

function literalPattern(value: string): RegExp {
  return new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
}

function assertContainsLiterals(documentText: string, required: readonly string[]): void {
  for (const value of required) {
    assert.match(documentText, literalPattern(value), `missing documented contract: ${value}`);
  }
}

async function document(name: string): Promise<unknown> {
  const text = await readFile(new URL(`config/fixtures/${name}`, root), "utf8");
  if (name.endsWith(".json")) return JSON.parse(text) as unknown;
  const parsed = parseDocument(text, { maxAliasCount: 0, strict: true, uniqueKeys: true });
  assert.equal(parsed.errors.length, 0, parsed.errors.map(({ message }) => message).join("\n"));
  return parsed.toJS({ maxAliasCount: 0 }) as unknown;
}

test("the YAML and JSON v1 examples satisfy one closed configuration schema", async () => {
  const schema = JSON.parse(await readFile(schemaUrl, "utf8")) as object;
  const validate = new Ajv2020({ allErrors: true, strict: true, validateFormats: false }).compile(schema);
  for (const fixture of ["config.valid.yaml", "config.valid.json"]) {
    assert.equal(validate(await document(fixture)), true, `${fixture}: ${JSON.stringify(validate.errors)}`);
  }
});

test("the YAML and JSON v1 examples have identical semantic values", async () => {
  const yaml = await document("config.valid.yaml");
  const json = await document("config.valid.json");
  assert.deepEqual(yaml, json);
});

test("the v1 schema rejects production, unknown fields, and empty targets", async () => {
  const schema = JSON.parse(await readFile(schemaUrl, "utf8")) as object;
  const validate = new Ajv2020({ allErrors: true, strict: true, validateFormats: false }).compile(schema);
  for (const fixture of [
    "config.production.invalid.yaml",
    "config.unknown-field.invalid.yaml",
    "config.empty-targets.invalid.yaml",
    "config.widget-origin.invalid.yaml",
  ]) {
    assert.equal(validate(await document(fixture)), false, fixture);
  }
});

test("the v1 schema accepts closed operation schedules", async () => {
  const schema = JSON.parse(await readFile(schemaUrl, "utf8")) as object;
  const validate = new Ajv2020({ allErrors: true, strict: true, validateFormats: false }).compile(schema);
  const base = await document("config.valid.json") as Record<string, unknown>;
  const schedule = {
    id: "nightly-reset", cron: "0 3 * * *", timezone: "Europe/Warsaw", targetId: "billing",
    operationId: "reset-demo-data", input: { scope: "demo" }, dryRun: false, enabled: true, acknowledgeImpact: "destructive",
  };
  assert.equal(validate({ ...base, schedules: [schedule] }), true, JSON.stringify(validate.errors));
  assert.equal(validate({ ...base, schedules: [] }), true);
  for (const invalid of [
    { ...schedule, secret: "x" },
    { ...schedule, acknowledgeImpact: "all" },
    { ...schedule, input: [] },
    { id: "nightly-reset", cron: "0 3 * * *", targetId: "billing" },
  ]) {
    assert.equal(validate({ ...base, schedules: [invalid] }), false, JSON.stringify(invalid));
  }
});

test("the v1 schema accepts the widget switch and exact target origins only", async () => {
  const schema = JSON.parse(await readFile(schemaUrl, "utf8")) as object;
  const validate = new Ajv2020({ allErrors: true, strict: true, validateFormats: false }).compile(schema);
  const base = await document("config.valid.json") as Record<string, any>;
  const withWidget = (widget: unknown, targetWidget: unknown) => ({
    ...base,
    widget,
    targets: [{ ...base.targets[0], widget: targetWidget }],
  });
  assert.equal(validate(withWidget({ enabled: false }, { origins: ["https://shop.dev.example"] })), true);
  assert.equal(validate(withWidget({}, { origins: ["http://localhost:5173"] })), true);
  for (const [widget, targetWidget] of [
    [{ enabled: "yes" }, { origins: ["https://shop.dev.example"] }],
    [{ enabled: true, extra: 1 }, { origins: ["https://shop.dev.example"] }],
    [{ enabled: true }, {}],
    [{ enabled: true }, { origins: [] }],
    [{ enabled: true }, { origins: ["https://shop.dev.example/"] }],
    [{ enabled: true }, { origins: ["https://Shop.dev.example"] }],
    [{ enabled: true }, { origins: ["https://shop.dev.example", "https://shop.dev.example"] }],
  ] as const) {
    assert.equal(validate(withWidget(widget, targetWidget)), false, JSON.stringify([widget, targetWidget]));
  }
});

test("the v1 schema accepts password authentication and rejects unknown modes", async () => {
  const schema = JSON.parse(await readFile(schemaUrl, "utf8")) as object;
  const validate = new Ajv2020({ allErrors: true, strict: true, validateFormats: false }).compile(schema);
  const base = await document("config.valid.json") as Record<string, unknown>;
  const salt = Buffer.alloc(16, 1).toString("base64url");
  const hash = `scrypt$16384$8$1$${salt}$${Buffer.alloc(32, 2).toString("base64url")}`;
  const tokenHash = `sha256$${Buffer.alloc(32, 4).toString("base64url")}`;
  const accepted = [
    { mode: "none" },
    { mode: "password", publicUrl: "https://gauntlet.qa.internal", password: { shared: { hash } } },
    {
      mode: "password",
      publicUrl: "http://localhost:8080",
      sessionTtl: "12h",
      password: { users: [{ username: "anna", hash }] },
      tokens: [{ name: "ci-nightly", hash: tokenHash }],
    },
    {
      mode: "password",
      publicUrl: "http://localhost:8080",
      password: { shared: { hash } },
      tokens: [{ name: "mcp-agent", hash: tokenHash, scope: { targets: ["shop-*"], operations: ["seed-*"], maxImpact: "write", readOnly: true } }],
    },
  ];
  for (const auth of accepted) assert.equal(validate({ ...base, auth }), true, JSON.stringify(validate.errors));
  const rejected = [
    { mode: "oidc" },
    { mode: "none", publicUrl: "https://gauntlet.qa.internal" },
    { mode: "password", password: { shared: { hash } } },
    { mode: "password", publicUrl: "https://gauntlet.qa.internal/base", password: { shared: { hash } } },
    { mode: "password", publicUrl: "https://gauntlet.qa.internal", password: { shared: { hash }, users: [{ username: "anna", hash }] } },
    { mode: "password", publicUrl: "https://gauntlet.qa.internal", password: { shared: { hash: "plain" } } },
    { mode: "password", publicUrl: "https://gauntlet.qa.internal", sessionTtl: "12s", password: { shared: { hash } } },
    { mode: "password", publicUrl: "https://gauntlet.qa.internal", password: { shared: { hash } }, tokens: [{ name: "ci", hash: "secret" }] },
    ...[{}, { roles: ["admin"] }, { targets: [] }, { operations: ["seed users"] }, { maxImpact: "admin" }, { readOnly: "yes" }].map((scope) => (
      { mode: "password", publicUrl: "https://gauntlet.qa.internal", password: { shared: { hash } }, tokens: [{ name: "ci", hash: tokenHash, scope }] })),
  ];
  for (const auth of rejected) assert.equal(validate({ ...base, auth }), false, JSON.stringify(auth));
});

test("the v1 schema accepts webhooks by environment variable name and matches the runtime parser", async () => {
  const schema = JSON.parse(await readFile(schemaUrl, "utf8")) as object;
  const validate = new Ajv2020({ allErrors: true, strict: true, validateFormats: false }).compile(schema);
  const base = await document("config.valid.json") as Record<string, unknown>;
  const json = { id: "audit", urlEnv: "AUDIT_URL", secretEnv: "AUDIT_SECRET", format: "json", events: ["run.failed"] };
  const accepted = [
    { webhooks: [] },
    { publicUrl: "https://gauntlet.qa.example.test", webhooks: [json] },
    { webhooks: [{ id: "chat", urlEnv: "CHAT_URL", format: "slack", events: ["run.accepted", "run.timed_out"], targets: ["acme"], operations: ["reset"], minimumImpact: "destructive" }] },
  ];
  for (const notifications of accepted) {
    assert.equal(validate({ ...base, notifications }), true, JSON.stringify(validate.errors));
    assert.doesNotThrow(() => notificationsConfiguration(notifications));
  }
  const rejected = [
    {},
    { webhooks: [{ ...json, secretEnv: undefined }] },
    { webhooks: [{ ...json, url: "https://hooks.example.test/secret" }] },
    { webhooks: [{ ...json, urlEnv: "audit_url" }] },
    { webhooks: [{ ...json, events: [] }] },
    { webhooks: [{ ...json, events: ["run.started"] }] },
    { webhooks: [{ ...json, format: "teams" }] },
    { webhooks: [{ ...json, minimumImpact: "high" }] },
    { webhooks: [{ ...json, targets: [] }] },
    { publicUrl: "https://gauntlet.qa.example.test/base", webhooks: [] },
  ].map((notifications) => JSON.parse(JSON.stringify(notifications)) as Record<string, unknown>);
  for (const notifications of rejected) {
    assert.equal(validate({ ...base, notifications }), false, JSON.stringify(notifications));
    assert.throws(() => notificationsConfiguration(notifications), TypeError, JSON.stringify(notifications));
  }
});

test("the v1 schema accepts a canonical basePath only", async () => {
  const schema = JSON.parse(await readFile(schemaUrl, "utf8")) as object;
  const validate = new Ajv2020({ allErrors: true, strict: true, validateFormats: false }).compile(schema);
  const base = await document("config.valid.json") as Record<string, unknown>;
  for (const basePath of ["", "/tester", "/qa/gauntlet-1.2_x~y"]) {
    assert.equal(validate({ ...base, basePath }), true, `${basePath}: ${JSON.stringify(validate.errors)}`);
  }
  for (const basePath of [
    "/", "tester", "/tester/", "//tester", "/tester?x=1", "/tester#top", "/te%73ter", "/./x", "/..", "/a b",
    `/${"a".repeat(256)}`, 1, null,
  ]) {
    assert.equal(validate({ ...base, basePath }), false, JSON.stringify(basePath));
  }
});

test("the Compose schema copy is identical to the canonical configuration schema", async () => {
  assert.equal(
    await readFile(new URL("deploy/compose/gauntlet-config-v1.schema.json", root), "utf8"),
    await readFile(schemaUrl, "utf8"),
  );
});

test("configuration documentation matches the implemented source, schema, and safety contract", async () => {
  const readme = await readFile(new URL("config/README.md", root), "utf8");
  assertContainsLiterals(readme, [
    "https://schemas.8lines.dev/gauntlet/config/v1.schema.json",
    "version: 1",
    "expectedEnvironment",
    "development",
    "test",
    "qa",
    "staging",
    "uat",
    "preview",
    "sandbox",
    "prod",
    "production",
    "live",
    ".yaml",
    ".yml",
    ".json",
    String(MAX_CONFIG_BYTES),
    "GAUNTLET_CONFIG_FILE",
    DEFAULT_CONFIG_FILE,
    "GAUNTLET_TARGETS_JSON",
    "GAUNTLET_INSTANCE_NAME",
    "GAUNTLET_ENVIRONMENT_NAME",
    "GAUNTLET_ENVIRONMENT_KIND",
    "GAUNTLET_TARGETS_JSON_DEPRECATED",
    "basePath",
    "GAUNTLET_BASE_PATH",
    "restart",
  ]);
});

test("server documentation matches runtime configuration and readiness semantics", async () => {
  const readme = await readFile(new URL("apps/server/README.md", root), "utf8");
  assertContainsLiterals(readme, [
    ...mainRuntimeKeys,
    "GAUNTLET_CONFIG_FILE",
    DEFAULT_CONFIG_FILE,
    "/health",
    "/ready",
    "node dist/main.js",
  ]);
});

test("documented environment keys remain bound to their runtime source", async () => {
  const [mainSource, configurationSource, serverReadme, configurationReadme] = await Promise.all([
    readFile(new URL("apps/server/src/main.ts", root), "utf8"),
    readFile(new URL("apps/server/src/config.ts", root), "utf8"),
    readFile(new URL("apps/server/README.md", root), "utf8"),
    readFile(new URL("config/README.md", root), "utf8"),
  ]);

  assertContainsLiterals(
    mainSource,
    mainRuntimeKeys.map((key) => `ownEnvironmentString(environment, ${JSON.stringify(key)})`),
  );
  assertContainsLiterals(serverReadme, mainRuntimeKeys);
  assertContainsLiterals(configurationSource, [
    `Object.getOwnPropertyDescriptor(environment, ${JSON.stringify(configurationFileKey)})`,
  ]);
  const legacyKeyDeclaration = /const LEGACY_ENVIRONMENT_KEYS = \[([\s\S]*?)\] as const;/.exec(configurationSource);
  assert.notEqual(legacyKeyDeclaration, null, "missing runtime legacy key declaration");
  assertContainsLiterals(legacyKeyDeclaration?.[1] ?? "", legacySourceKeys.map((key) => JSON.stringify(key)));
  assertContainsLiterals(configurationReadme, configurationSourceKeys);
});
