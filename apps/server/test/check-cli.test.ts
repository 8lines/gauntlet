import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { runCheckCli, type CheckCliIo } from "../src/check-cli.js";
import { hashPassword } from "../src/auth/passwords.js";
import { isPublicAddress } from "../src/preflight.js";

const passwordHash = await hashPassword("synthetic-password");
const strongSecret = randomBytes(32).toString("base64url");

type Document = Record<string, unknown>;

function target(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "acme",
    label: "Acme",
    adapterUrl: "http://10.0.0.5:8081",
    publicUrl: "https://app.example.test",
    expectedEnvironment: { name: "development", kind: "development" },
    ...overrides,
  };
}

function document(overrides: Document = {}): Document {
  return {
    version: 1,
    instance: { name: "gauntlet-dev", environment: { name: "gauntlet-dev", kind: "development" } },
    targets: [target()],
    ...overrides,
  };
}

const passwordMode = (publicUrl = "https://gauntlet.example.test") => ({
  auth: { mode: "password", publicUrl, password: { shared: { hash: passwordHash } } },
});

interface RunOptions {
  readonly document?: Document;
  readonly environment?: Record<string, string>;
  readonly fetch?: CheckCliIo["fetch"];
  readonly lookup?: CheckCliIo["lookup"];
  readonly unreadable?: boolean;
}

/** A clean deployment: password authentication with a strong secret, private adapter. */
const secure = (overrides: Document = {}) => document({ ...passwordMode(), ...overrides });

async function run(argv: readonly string[], options: RunOptions = {}) {
  let stdout = "";
  let stderr = "";
  const fetchCalls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const lookups: string[] = [];
  const code = await runCheckCli(argv, {
    environment: { GAUNTLET_CONFIG_FILE: "/etc/gauntlet/config.json", GAUNTLET_AUTH_SECRET: strongSecret, ...options.environment },
    readConfig: async () => {
      if (options.unreadable === true) throw new Error("ENOENT /etc/gauntlet/config.json");
      return Buffer.from(JSON.stringify(options.document ?? secure()));
    },
    stdout: (text) => { stdout += text; },
    stderr: (text) => { stderr += text; },
    fetch: async (input, init) => {
      fetchCalls.push({ url: String(input), init });
      return options.fetch === undefined ? new Response("not found", { status: 404 }) : await options.fetch(input, init);
    },
    lookup: async (hostname) => {
      lookups.push(hostname);
      return options.lookup === undefined ? ["10.1.2.3"] : await options.lookup(hostname);
    },
  });
  return { code, stdout, stderr, fetchCalls, lookups };
}

async function report(argv: readonly string[], options: RunOptions = {}) {
  const result = await run(["--json", ...argv], options);
  const parsed = JSON.parse(result.stdout) as {
    checks: Array<{ id: string; severity: string; message: string; docs: string }>;
    summary: { errors: number; warnings: number };
  };
  return { ...result, ...parsed, ids: parsed.checks.map((check) => `${check.severity}:${check.id}`) };
}

test("a hardened configuration passes with exit 0", async () => {
  const result = await report([]);
  assert.equal(result.code, 0, result.stdout);
  assert.deepEqual(result.checks, []);
  assert.deepEqual(result.summary, { errors: 0, warnings: 0 });
  const text = await run([]);
  assert.equal(text.code, 0);
  assert.match(text.stdout, /No problems found/);
});

test("every check carries a hardening docs link and the summary counts severities", async () => {
  const result = await report([], { document: document({ targets: [target({ adapterUrl: "http://8.8.8.8" })] }) });
  assert.ok(result.checks.length >= 3);
  for (const check of result.checks) {
    assert.equal(check.docs, `docs/safety/hardening.md#${check.id}`);
    assert.ok(["error", "warning", "info"].includes(check.severity));
    assert.equal(typeof check.message, "string");
  }
  assert.equal(result.summary.errors, result.checks.filter((check) => check.severity === "error").length);
  assert.equal(result.summary.warnings, result.checks.filter((check) => check.severity === "warning").length);
});

test("authentication off warns, and --strict turns warnings into exit 1", async () => {
  const result = await report([], { document: document() });
  assert.deepEqual(result.ids, ["warning:auth-disabled", "warning:allowed-hosts-unset"]);
  assert.equal(result.code, 0);
  assert.equal((await run(["--strict"], { document: document() })).code, 1);
  const hosts = await report([], { document: document(), environment: { GAUNTLET_ALLOWED_HOSTS: "gauntlet.example.test" } });
  assert.deepEqual(hosts.ids, ["warning:auth-disabled"]);
  // Blank counts as unset, as it does for the server.
  const blank = await report([], { document: document(), environment: { GAUNTLET_ALLOWED_HOSTS: " " } });
  assert.deepEqual(blank.ids, ["warning:auth-disabled", "warning:allowed-hosts-unset"]);
});

test("MCP with a full-access API token is reported as information that --strict accepts", async () => {
  const tokenHash = `sha256$${"A".repeat(43)}`;
  const withTokens = (tokens: unknown[]) => secure({ auth: { ...passwordMode().auth, tokens } });
  const mcp = { GAUNTLET_MCP_ENABLED: "true" };
  const unscoped = await report(["--strict"], { document: withTokens([{ name: "ci-agent", hash: tokenHash }]), environment: mcp });
  assert.deepEqual(unscoped.ids, ["info:mcp-token-unscoped"]);
  assert.match(unscoped.checks[0]!.message, /ci-agent/);
  assert.equal(unscoped.code, 0);
  const scoped = await report([], { document: withTokens([{ name: "ci-agent", hash: tokenHash, scope: { readOnly: true } }]), environment: mcp });
  assert.deepEqual(scoped.ids, []);
  const mcpOff = await report([], { document: withTokens([{ name: "ci-agent", hash: tokenHash }]) });
  assert.deepEqual(mcpOff.ids, []);
});

test("MCP without authentication and loose MCP origins are reported", async () => {
  const enabled = await report([], { document: document(), environment: { GAUNTLET_MCP_ENABLED: "true", GAUNTLET_ALLOWED_HOSTS: "g.test" } });
  assert.deepEqual(enabled.ids, ["warning:auth-disabled", "warning:mcp-without-auth"]);
  const plaintext = await report([], { environment: { GAUNTLET_MCP_ENABLED: "true", GAUNTLET_MCP_ALLOWED_ORIGINS_JSON: '["http://tools.example.test","http://localhost:3000","https://tools.example.test"]' } });
  assert.deepEqual(plaintext.ids, ["warning:mcp-origin-wildcard"]);
  assert.match(plaintext.checks[0]!.message, /http:\/\/tools\.example\.test/);
  assert.equal(plaintext.code, 0);
  for (const origins of ['["*"]', '["null"]', '["https://ok.example.test","*"]']) {
    const wildcard = await report([], { environment: { GAUNTLET_MCP_ENABLED: "true", GAUNTLET_MCP_ALLOWED_ORIGINS_JSON: origins } });
    assert.ok(wildcard.ids.includes("error:mcp-origin-wildcard"), origins);
    assert.ok(wildcard.ids.includes("error:config-invalid"), origins);
    assert.equal(wildcard.code, 2);
  }
});

test("ambiguous environment names are warned about on token boundaries only", async () => {
  const ambiguous = await report([], {
    document: secure({
      instance: { name: "gauntlet-dev", environment: { name: "qa-main", kind: "qa" } },
      targets: [
        target({ expectedEnvironment: { name: "release.staging", kind: "staging" } }),
        target({ id: "beta", expectedEnvironment: { name: "domain-dev", kind: "development" } }),
        target({ id: "gamma", expectedEnvironment: { name: "WWW.test", kind: "test" } }),
      ],
    }),
  });
  // "domain-dev" contains "main" but not on a boundary.
  assert.deepEqual(ambiguous.ids, Array(3).fill("warning:environment-name-ambiguous"));
  assert.match(ambiguous.checks[0]!.message, /qa-main/);
  assert.match(ambiguous.checks[1]!.message, /acme/);
  assert.match(ambiguous.checks[2]!.message, /gamma/);
  for (const token of ["master", "primary", "default", "customer", "www"]) {
    const named = await report([], {
      document: secure({ instance: { name: "gauntlet-dev", environment: { name: `${token}:dev`, kind: "development" } } }),
    });
    assert.deepEqual(named.ids, ["warning:environment-name-ambiguous"], token);
  }
});

test("a weak signing secret is an error and is never printed", async () => {
  const repeated = "e".repeat(64);
  const fewDistinct = Buffer.from(Array.from({ length: 32 }, (_, index) => index % 15)).toString("hex");
  for (const secret of [repeated, fewDistinct]) {
    const result = await report([], { environment: { GAUNTLET_AUTH_SECRET: secret } });
    assert.deepEqual(result.ids, ["error:auth-secret-weak"]);
    assert.equal(result.code, 1);
    assert.equal(result.stdout.includes(secret), false);
  }
  const strong = await run([]);
  assert.equal(strong.stdout.includes(strongSecret), false);
  assert.equal(strong.stderr.includes(strongSecret), false);
});

test("a plaintext public URL is a warning unless it is loopback", async () => {
  assert.deepEqual((await report([], { document: secure(passwordMode("http://gauntlet.example.test")) })).ids, ["warning:auth-public-url-plaintext"]);
  for (const url of ["http://localhost:8080", "http://127.0.0.1:8080", "http://[::1]:8080"]) {
    assert.deepEqual((await report([], { document: secure(passwordMode(url)) })).ids, [], url);
  }
});

test("a plain HTTP webhook to a non-private host is a warning; a missing webhook URL is config-invalid", async () => {
  const hooks = (...urls: string[]) => ({
    notifications: {
      webhooks: urls.map((_, index) => ({ id: `hook-${index}`, urlEnv: `HOOK_${index}_URL`, format: "slack", events: ["run.failed"] })),
    },
  });
  const urls = [
    "http://hooks.example.test/T000/secret-path",
    "https://hooks.example.test/T000/secret-path",
    "http://10.0.0.9/hook",
    "http://notifier.monitoring.svc.cluster.local/hook",
    "http://notifier/hook",
    "http://localhost:9000/hook",
    "http://203.0.113.9/hook",
  ];
  const environment = Object.fromEntries(urls.map((url, index) => [`HOOK_${index}_URL`, url]));
  const result = await report([], { document: secure(hooks(...urls)), environment });
  assert.deepEqual(result.ids, ["warning:webhook-plaintext", "warning:webhook-plaintext"]);
  assert.match(result.checks[0]!.message, /Webhook hook-0 .* hooks\.example\.test,/);
  assert.match(result.checks[1]!.message, /Webhook hook-6 .* 203\.0\.113\.9,/);
  assert.equal(result.stdout.includes("secret-path"), false);

  const missing = await report([], { document: secure(hooks("unused")) });
  assert.equal(missing.code, 2);
  assert.deepEqual(missing.ids, ["error:config-invalid"]);
  assert.match(missing.checks[0]!.message, /Webhook hook-0: HOOK_0_URL is not set/);
});

test("address classification follows the private, loopback, link-local and CGNAT ranges", () => {
  for (const address of [
    "10.0.0.1", "10.255.255.255", "172.16.0.1", "172.31.255.255", "192.168.1.1", "127.0.0.1", "127.8.9.10",
    "169.254.169.254", "100.64.0.1", "100.127.255.255", "::1", "fd00::1", "fc00::1", "fe80::1", "febf::1",
    "::ffff:10.0.0.1", "::ffff:7f00:1",
  ]) {
    assert.equal(isPublicAddress(address), false, address);
  }
  for (const address of [
    "8.8.8.8", "172.15.255.255", "172.32.0.1", "192.169.0.1", "100.63.255.255", "100.128.0.1", "169.255.0.1",
    "203.0.113.10", "2001:db8::1", "2606:4700::1", "fec0::1", "::ffff:8.8.8.8",
  ]) {
    assert.equal(isPublicAddress(address), true, address);
  }
});

test("an adapter URL on a public IP literal is an error; hostnames resolve only with --probe", async () => {
  for (const adapterUrl of ["http://8.8.8.8:8081", "http://[2606:4700::1]:8081"]) {
    const result = await report([], { document: secure({ targets: [target({ adapterUrl })] }) });
    assert.deepEqual(result.ids, ["error:adapter-public-address"], adapterUrl);
    assert.equal(result.code, 1);
  }
  for (const adapterUrl of ["http://10.0.0.5", "http://[fd00::5]", "http://127.0.0.1:9000"]) {
    assert.deepEqual((await report([], { document: secure({ targets: [target({ adapterUrl })] }) })).ids, [], adapterUrl);
  }
  const hostname = secure({ targets: [target({ adapterUrl: "http://acme-adapter.internal:8081" })] });
  const unresolved = await report([], { document: hostname });
  assert.deepEqual(unresolved.ids, []);
  assert.deepEqual(unresolved.lookups, []);
  const resolvedPublic = await report(["--probe"], { document: hostname, lookup: async () => ["10.0.0.9", "203.0.113.10"] });
  assert.deepEqual(resolvedPublic.ids, ["error:adapter-public-address"]);
  assert.deepEqual(resolvedPublic.lookups, ["acme-adapter.internal"]);
  assert.deepEqual((await report(["--probe"], { document: hostname, lookup: async () => ["10.0.0.9"] })).ids, []);
  const failing = await report(["--probe"], { document: hostname, lookup: async () => { throw new Error("ENOTFOUND"); } });
  assert.deepEqual(failing.ids, ["info:adapter-public-address"]);
  assert.equal(failing.code, 0);
});

test("an adapter URL on the target's public origin is an error", async () => {
  const result = await report([], { document: secure({ targets: [target({ adapterUrl: "https://app.example.test", publicUrl: "https://app.example.test" })] }) });
  assert.ok(result.ids.includes("error:adapter-on-public-origin"));
  assert.equal(result.code, 1);
  assert.deepEqual((await report([], { document: secure({ targets: [target({ adapterUrl: "http://app.example.test:8081" })] }) })).ids, []);
});

test("--probe asks the public origin for the adapter routes without credentials or redirects", async () => {
  const clean = await report(["--probe"]);
  assert.deepEqual(clean.ids, []);
  assert.deepEqual(clean.fetchCalls.map((call) => call.url), [
    "https://app.example.test/_gauntlet/v1/health",
    "https://app.example.test/_gauntlet/v1/manifest",
    "https://app.example.test//_gauntlet/v1/health",
    "https://app.example.test/%5Fgauntlet/v1/health",
  ]);
  for (const call of clean.fetchCalls) {
    assert.equal(call.init?.redirect, "manual");
    assert.ok(call.init?.signal instanceof AbortSignal);
    const headers = new Headers(call.init?.headers);
    assert.equal(headers.has("cookie"), false);
    assert.equal(headers.has("authorization"), false);
  }
  assert.deepEqual((await report([])).fetchCalls, []);

  const encodedHealth = await report(["--probe"], {
    fetch: async (input) => String(input).includes("%5F")
      ? Response.json({ status: "ok", protocolVersion: "1.0" })
      : new Response(null, { status: 403 }),
  });
  assert.deepEqual(encodedHealth.ids, ["error:adapter-reachable-publicly"]);
  assert.match(encodedHealth.checks[0]!.message, /%5Fgauntlet/);
  assert.equal(encodedHealth.code, 1);

  const disabled = await report(["--probe"], {
    fetch: async () => Response.json(
      { type: "urn:gauntlet:problem:adapter-disabled", title: "Adapter disabled", status: 503 },
      { status: 503, headers: { "content-type": "application/problem+json" } },
    ),
  });
  assert.ok(disabled.ids.includes("error:adapter-reachable-publicly"));

  const manifest = await report(["--probe"], {
    fetch: async (input) => String(input).endsWith("/manifest")
      ? Response.json({ protocolVersion: "1.0", manifestRevision: "sha256:0", operations: [] })
      : new Response(null, { status: 404 }),
  });
  assert.deepEqual(manifest.ids, ["error:adapter-reachable-publicly"]);

  for (const response of [
    () => Promise.reject(new TypeError("fetch failed")),
    async () => new Response(null, { status: 302, headers: { location: "https://login.example.test/" } }),
    async () => new Response("<html>app</html>", { status: 200, headers: { "content-type": "text/html" } }),
    async () => Response.json({ status: "ok" }),
  ]) {
    assert.deepEqual((await report(["--probe"], { fetch: response })).ids, []);
  }
  const noPublicUrl = await report(["--probe"], { document: secure({ targets: [target({ publicUrl: undefined })] }) });
  assert.deepEqual(noPublicUrl.fetchCalls, []);
});

test("an invalid or unreadable configuration is config-invalid with exit 2", async () => {
  const cases: RunOptions[] = [
    { unreadable: true },
    { document: { version: 2 } },
    { document: document({ instance: { name: "gauntlet-prod", environment: { name: "production", kind: "development" } } }) },
    { document: document({ targets: [target({ expectedEnvironment: { name: "prod-eu", kind: "staging" } })] }) },
    { environment: { GAUNTLET_AUTH_SECRET: "short" } },
    { environment: { GAUNTLET_ALLOWED_HOSTS: "*.example.test" } },
    { environment: { GAUNTLET_PORT: "99999" } },
    { environment: { GAUNTLET_MCP_ENABLED: "yes" } },
  ];
  for (const options of cases) {
    const result = await report([], options);
    assert.equal(result.code, 2, JSON.stringify(options));
    assert.ok(result.ids.includes("error:config-invalid"), JSON.stringify(options));
    assert.equal(result.stdout.includes("ENOENT"), false);
  }
  let stdout = "";
  const missingSecret = await runCheckCli([], {
    environment: { GAUNTLET_CONFIG_FILE: "/etc/gauntlet/config.json" },
    readConfig: async () => Buffer.from(JSON.stringify(secure())),
    stdout: (text) => { stdout += text; },
    stderr: () => undefined,
  });
  assert.equal(missingSecret, 2);
  assert.match(stdout, /config-invalid/);
  const text = await run([], { unreadable: true });
  assert.equal(text.code, 2);
  assert.match(text.stdout, /error\s+config-invalid/);
});

test("usage errors exit 2 and --help prints usage", async () => {
  for (const argv of [["--nope"], ["probe"], ["--json", "extra"]]) {
    const result = await run(argv);
    assert.equal(result.code, 2, argv.join(" "));
    assert.match(result.stderr, /Usage: node dist\/check-cli\.js \[--json\] \[--strict\] \[--probe\]/);
    assert.equal(result.stdout, "");
  }
  const help = await run(["--help"]);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /Usage: node dist\/check-cli\.js/);
});

test("the text report lists one finding per line with its docs link and a summary", async () => {
  const result = await run([], { document: document({ targets: [target({ adapterUrl: "http://8.8.8.8" })] }) });
  assert.equal(result.code, 1);
  assert.match(result.stdout, /^error\s+adapter-public-address\s+.+$/m);
  assert.match(result.stdout, /^warning\s+auth-disabled\s+.+$/m);
  assert.match(result.stdout, /docs\/safety\/hardening\.md#adapter-public-address/);
  assert.match(result.stdout, /1 error, 2 warnings/);
  // Errors are listed first.
  assert.ok(result.stdout.indexOf("adapter-public-address") < result.stdout.indexOf("auth-disabled"));
});
