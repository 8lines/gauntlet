import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { constants } from "node:fs";
import {
  access,
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const sourceDirectory = fileURLToPath(new URL("../", import.meta.url));
const sourceWrapper = join(sourceDirectory, "gauntlet");
const MAX_OUTPUT = 256 * 1024;

const fakeDocker = `#!/bin/sh
set -eu
{
  printf '%s\\0' __CALL__
  for argument do printf '%s\\0' "$argument"; done
  printf '%s\\0' __END__ __ENV__ \
    "COMPOSE_FILE=\${COMPOSE_FILE-unset}" \
    "COMPOSE_PROJECT_NAME=\${COMPOSE_PROJECT_NAME-unset}" \
    "COMPOSE_PROFILES=\${COMPOSE_PROFILES-unset}" \
    "COMPOSE_ENV_FILES=\${COMPOSE_ENV_FILES-unset}" \
    "GAUNTLET_IMAGE=\${GAUNTLET_IMAGE-unset}" \
    "GAUNTLET_BIND=\${GAUNTLET_BIND-unset}" \
    "GAUNTLET_PORT=\${GAUNTLET_PORT-unset}" \
    "GAUNTLET_CONFIG_PATH=\${GAUNTLET_CONFIG_PATH-unset}" \
    "GAUNTLET_MCP_ENABLED=\${GAUNTLET_MCP_ENABLED-unset}" \
    "GAUNTLET_MCP_ALLOWED_ORIGINS_JSON=\${GAUNTLET_MCP_ALLOWED_ORIGINS_JSON-unset}" \
    "GAUNTLET_AUTH_SECRET=\${GAUNTLET_AUTH_SECRET-unset}" \
    __ENV_END__
} >> "$FAKE_DOCKER_RECEIPT"

if [ "\${1-}" = network ] && [ "\${2-}" = inspect ]; then
  case "\${FAKE_DOCKER_NETWORK_MODE-}" in
    exists) exit 0 ;;
    absent)
      [ -f "$FAKE_DOCKER_STATE/created" ] && exit 0
      exit 1
      ;;
    race)
      [ -f "$FAKE_DOCKER_STATE/inspected" ] && exit 0
      : > "$FAKE_DOCKER_STATE/inspected"
      exit 1
      ;;
    *) exit 1 ;;
  esac
fi

if [ "\${1-}" = network ] && [ "\${2-}" = create ]; then
  case "\${FAKE_DOCKER_NETWORK_MODE-}" in
    absent) : > "$FAKE_DOCKER_STATE/created"; exit 0 ;;
    race) exit 1 ;;
    *) exit 1 ;;
  esac
fi

if [ "\${FAKE_DOCKER_SELF_SIGNAL-}" = TERM ]; then
  kill -TERM "$$"
fi
if [ -n "\${FAKE_DOCKER_STDOUT-}" ]; then
  printf '%s\\n' "$FAKE_DOCKER_STDOUT"
fi
exit "\${FAKE_DOCKER_COMPOSE_STATUS-0}"
`;

async function fixture({ initialized = true, config = true } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "gauntlet-wrapper-")));
  const distribution = join(root, "distribution with spaces");
  const bin = join(root, "fake bin");
  const state = join(root, "state");
  const receipt = join(root, "docker.receipt");
  await Promise.all([mkdir(distribution), mkdir(bin), mkdir(state)]);
  await Promise.all([
    copyFile(join(sourceDirectory, "compose.yaml"), join(distribution, "compose.yaml")),
    copyFile(join(sourceDirectory, ".env.example"), join(distribution, ".env.example")),
    copyFile(join(sourceDirectory, "config.example.yaml"), join(distribution, "config.example.yaml")),
    copyFile(sourceWrapper, join(distribution, "gauntlet")),
    writeFile(join(bin, "docker"), fakeDocker, { mode: 0o700 }),
    writeFile(receipt, ""),
  ]);
  await chmod(join(distribution, "gauntlet"), 0o755);
  if (initialized) {
    await copyFile(join(distribution, ".env.example"), join(distribution, ".env"));
    await chmod(join(distribution, ".env"), 0o600);
    if (config) {
      await copyFile(join(distribution, "config.example.yaml"), join(distribution, "config.yaml"));
      await chmod(join(distribution, "config.yaml"), 0o644);
    }
  }
  return {
    root,
    distribution,
    wrapper: join(distribution, "gauntlet"),
    receipt,
    env: {
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      HOME: root,
      FAKE_DOCKER_RECEIPT: receipt,
      FAKE_DOCKER_STATE: state,
    },
  };
}

function run(instance, args, overrides = {}) {
  return spawnSync(instance.wrapper, args, {
    cwd: dirname(instance.root),
    encoding: "utf8",
    env: { ...instance.env, ...overrides },
    maxBuffer: MAX_OUTPUT,
    stdio: "pipe",
  });
}

async function calls(receipt) {
  const fields = (await readFile(receipt)).toString("utf8").split("\0");
  const result = [];
  let current = null;
  for (const field of fields) {
    if (field === "__CALL__") {
      current = { args: [], env: [] };
      result.push(current);
    } else if (field === "__END__") {
      current = null;
    } else if (field === "__ENV__") {
      current = result.at(-1) ?? null;
    } else if (field === "__ENV_END__") {
      current = null;
    } else if (field !== "" && current !== null) {
      if (field.includes("=") && current.args.length > 0 && field.match(/^(?:COMPOSE_|GAUNTLET_)/)) {
        current.env.push(field);
      } else {
        current.args.push(field);
      }
    }
  }
  return result;
}

async function cleanup(instance) {
  await rm(instance.root, { recursive: true, force: true });
}

test("ships an executable POSIX wrapper with LF line endings", async () => {
  await access(sourceWrapper, constants.X_OK);
  const [metadata, contents] = await Promise.all([stat(sourceWrapper), readFile(sourceWrapper)]);
  assert.equal(metadata.isFile(), true);
  assert.equal(metadata.mode & 0o111, 0o111);
  assert.equal(contents.subarray(0, 10).toString("utf8"), "#!/bin/sh\n");
  assert.equal(contents.includes(0x0d), false);
});

test("init creates exact private operator files once", async () => {
  const instance = await fixture({ initialized: false });
  try {
    const result = run(instance, ["init"]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "Created .env and config.yaml; review them before running up.\n");
    assert.equal(result.stderr, "");
    for (const [destination, source, mode] of [
      [".env", ".env.example", 0o600],
      ["config.yaml", "config.example.yaml", 0o644],
    ]) {
      assert.deepEqual(
        await readFile(join(instance.distribution, destination)),
        await readFile(join(instance.distribution, source)),
      );
      assert.equal((await stat(join(instance.distribution, destination))).mode & 0o777, mode);
    }
    assert.deepEqual(await calls(instance.receipt), []);
    assert.equal((await lstat(instance.distribution)).isDirectory(), true);
  } finally {
    await cleanup(instance);
  }
});

test("init refuses existing and dangling destinations without partial writes", async () => {
  for (const occupied of [".env", "config.yaml"]) {
    for (const dangling of [false, true]) {
      const instance = await fixture({ initialized: false });
      try {
        const destination = join(instance.distribution, occupied);
        if (dangling) await symlink("missing-operator-file", destination);
        else await writeFile(destination, "operator-owned\n", { mode: 0o600 });
        const result = run(instance, ["init"]);
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /^Gauntlet initialization refused:/);
        const other = occupied === ".env" ? "config.yaml" : ".env";
        await assert.rejects(lstat(join(instance.distribution, other)), { code: "ENOENT" });
        if (dangling) assert.equal((await lstat(destination)).isSymbolicLink(), true);
        else assert.equal(await readFile(destination, "utf8"), "operator-owned\n");
      } finally {
        await cleanup(instance);
      }
    }
  }
});

test("exactly one concurrent init succeeds and leaves no lock or partial file", async () => {
  const instance = await fixture({ initialized: false });
  try {
    const options = { cwd: dirname(instance.root), env: instance.env, encoding: "utf8" };
    const children = [
      spawn(instance.wrapper, ["init"], options),
      spawn(instance.wrapper, ["init"], options),
    ];
    const results = await Promise.all(children.map((child) => new Promise((resolve) => {
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => { stdout += chunk; });
      child.stderr.on("data", (chunk) => { stderr += chunk; });
      child.once("close", (status, signal) => resolve({ status, signal, stdout, stderr }));
    })));
    assert.deepEqual(results.map(({ status }) => status).sort(), [0, 73]);
    assert.deepEqual(
      await readFile(join(instance.distribution, ".env")),
      await readFile(join(instance.distribution, ".env.example")),
    );
    assert.deepEqual(
      await readFile(join(instance.distribution, "config.yaml")),
      await readFile(join(instance.distribution, "config.example.yaml")),
    );
    await assert.rejects(lstat(join(instance.distribution, ".gauntlet-init.lock")), { code: "ENOENT" });
  } finally {
    await cleanup(instance);
  }
});

test("help and invalid grammar never invoke Docker", async () => {
  const instance = await fixture();
  try {
    const help = run(instance, ["help"]);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /^Usage:/);
    for (const args of [[], ["--project-name", "hostile"], ["-f", "hostile.yaml"], ["unknown"]]) {
      const result = run(instance, args);
      assert.equal(result.status, 64, args.join(" "));
      assert.match(result.stderr, /^Usage:/);
    }
    assert.deepEqual(await calls(instance.receipt), []);
  } finally {
    await cleanup(instance);
  }
});

test("delegation pins absolute Compose inputs, preserves arguments and scrubs model environment", async () => {
  const instance = await fixture({ config: false });
  try {
    const result = run(instance, ["logs", "service with spaces", "quote'and\"double", "--tail", "20"], {
      COMPOSE_FILE: "/tmp/hostile.yaml",
      COMPOSE_PROJECT_NAME: "hostile",
      COMPOSE_PROFILES: "unsafe",
      COMPOSE_ENV_FILES: "/tmp/hostile.env",
      GAUNTLET_IMAGE: "evil.invalid/latest",
      GAUNTLET_BIND: "0.0.0.0",
      GAUNTLET_PORT: "80",
      GAUNTLET_CONFIG_PATH: "/tmp/hostile-config",
      GAUNTLET_MCP_ENABLED: "true",
      GAUNTLET_MCP_ALLOWED_ORIGINS_JSON: '["https://hostile.example"]',
      GAUNTLET_AUTH_SECRET: "hostile-secret",
    });
    assert.equal(result.status, 0, result.stderr);
    const recorded = await calls(instance.receipt);
    assert.equal(recorded.length, 1);
    assert.deepEqual(recorded[0].args, [
      "compose",
      "--project-name", "gauntlet",
      "--project-directory", instance.distribution,
      "--env-file", join(instance.distribution, ".env"),
      "-f", join(instance.distribution, "compose.yaml"),
      "logs", "service with spaces", "quote'and\"double", "--tail", "20",
    ]);
    assert.deepEqual(recorded[0].env, [
      "COMPOSE_FILE=unset",
      "COMPOSE_PROJECT_NAME=unset",
      "COMPOSE_PROFILES=unset",
      "COMPOSE_ENV_FILES=unset",
      "GAUNTLET_IMAGE=unset",
      "GAUNTLET_BIND=unset",
      "GAUNTLET_PORT=unset",
      "GAUNTLET_CONFIG_PATH=unset",
      "GAUNTLET_MCP_ENABLED=unset",
      "GAUNTLET_MCP_ALLOWED_ORIGINS_JSON=unset",
      "GAUNTLET_AUTH_SECRET=unset",
    ]);
  } finally {
    await cleanup(instance);
  }
});

test("only container-creating commands ensure the shared network", async () => {
  for (const command of ["up", "create", "run", "scale", "watch"]) {
    const instance = await fixture();
    try {
      const result = run(instance, [command, "--example"], { FAKE_DOCKER_NETWORK_MODE: "absent" });
      assert.equal(result.status, 0, `${command}: ${result.stderr}`);
      const recorded = await calls(instance.receipt);
      assert.deepEqual(recorded.slice(0, 2).map(({ args }) => args), [
        ["network", "inspect", "gauntlet"],
        ["network", "create", "gauntlet"],
      ]);
      assert.equal(recorded[2]?.args[0], "compose");
      assert.equal(recorded[2]?.args.at(-2), command);
    } finally {
      await cleanup(instance);
    }
  }

  for (const command of ["down", "logs", "config", "pull", "restart", "ps", "stop", "start", "build"] ) {
    const instance = await fixture();
    try {
      const result = run(instance, [command]);
      assert.equal(result.status, 0, command);
      const recorded = await calls(instance.receipt);
      assert.equal(recorded.length, 1, command);
      assert.equal(recorded[0]?.args[0], "compose");
    } finally {
      await cleanup(instance);
    }
  }
});

test("network creation handles an existing network and a concurrent creator", async () => {
  for (const [mode, expected] of [
    ["exists", [["network", "inspect", "gauntlet"]]],
    ["race", [
      ["network", "inspect", "gauntlet"],
      ["network", "create", "gauntlet"],
      ["network", "inspect", "gauntlet"],
    ]],
  ]) {
    const instance = await fixture();
    try {
      const result = run(instance, ["up", "-d", "--wait"], { FAKE_DOCKER_NETWORK_MODE: mode });
      assert.equal(result.status, 0, `${mode}: ${result.stderr}`);
      const recorded = await calls(instance.receipt);
      assert.deepEqual(recorded.slice(0, -1).map(({ args }) => args), expected);
      assert.deepEqual(recorded.at(-1)?.args.slice(-3), ["up", "-d", "--wait"]);
    } finally {
      await cleanup(instance);
    }
  }
});

test("network failure blocks Compose with a fixed diagnostic", async () => {
  const instance = await fixture();
  try {
    const result = run(instance, ["up"], { FAKE_DOCKER_NETWORK_MODE: "fail" });
    assert.equal(result.status, 69);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr.split("\n").at(-2), "Gauntlet could not ensure the shared adapter network.");
    assert.doesNotMatch(result.stderr, /^error:/m);
    const recorded = await calls(instance.receipt);
    assert.deepEqual(recorded.map(({ args }) => args), [
      ["network", "inspect", "gauntlet"],
      ["network", "create", "gauntlet"],
      ["network", "inspect", "gauntlet"],
    ]);
  } finally {
    await cleanup(instance);
  }
});

test("Compose exit status and signal are preserved by exec", async () => {
  const statusInstance = await fixture();
  try {
    const result = run(statusInstance, ["ps"], { FAKE_DOCKER_COMPOSE_STATUS: "42" });
    assert.equal(result.status, 42);
  } finally {
    await cleanup(statusInstance);
  }

  const signalInstance = await fixture();
  try {
    const result = run(signalInstance, ["ps"], { FAKE_DOCKER_SELF_SIGNAL: "TERM" });
    assert.equal(result.signal, "SIGTERM");
  } finally {
    await cleanup(signalInstance);
  }
});

test("ordinary delegation requires the fixed env and base files but not config.yaml", async () => {
  for (const missing of [".env", "compose.yaml"]) {
    const instance = await fixture({ config: false });
    try {
      await rm(join(instance.distribution, missing));
      const result = run(instance, ["ps"]);
      assert.equal(result.status, 66);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /^Gauntlet distribution is incomplete:/);
      assert.deepEqual(await calls(instance.receipt), []);
    } finally {
      await cleanup(instance);
    }
  }
});

const CHECK_SCRIPT = 'if [ -f dist/check-cli.js ]; then exec node dist/check-cli.js "$@"; fi; exit 86';
const DIGEST_IMAGE = `ghcr.io/8lines/gauntlet@sha256:${"a".repeat(64)}`;
const STRONG_SECRET = "s".repeat(43);
const GATED_COMMANDS = ["up", "create", "start", "run", "restart", "scale", "watch"];
const PASSWORD_AUTH = [
  "auth:",
  "  mode: password",
  "  publicUrl: https://gauntlet.internal.example",
  "  password:",
  "    shared:",
  `      hash: "scrypt$16384$8$1$${"A".repeat(22)}$${"B".repeat(43)}"`,
  "",
].join("\n");

function composeBase(instance) {
  return [
    "compose",
    "--project-name", "gauntlet",
    "--project-directory", instance.distribution,
    "--env-file", join(instance.distribution, ".env"),
    "-f", join(instance.distribution, "compose.yaml"),
  ];
}

async function setEnvironment(instance, entries) {
  const path = join(instance.distribution, ".env");
  const lines = (await readFile(path, "utf8")).split("\n").filter((line) => line !== "");
  for (const [key, value] of Object.entries(entries)) {
    const index = lines.findIndex((line) => line.startsWith(`${key}=`));
    if (value === undefined) {
      if (index >= 0) lines.splice(index, 1);
    } else if (index >= 0) {
      lines[index] = `${key}=${value}`;
    } else {
      lines.push(`${key}=${value}`);
    }
  }
  await writeFile(path, `${lines.join("\n")}\n`);
}

async function enablePasswordAuth(instance) {
  const path = join(instance.distribution, "config.yaml");
  await writeFile(path, `${await readFile(path, "utf8")}${PASSWORD_AUTH}`);
}

// A fixture whose local checks are all clean, so each test changes exactly one input.
async function cleanFixture() {
  const instance = await fixture();
  await setEnvironment(instance, { GAUNTLET_IMAGE: DIGEST_IMAGE });
  return instance;
}

function lines(output, prefix) {
  return output.split("\n").filter((line) => line.startsWith(`${prefix}:`));
}

test("check reports clean local inputs and delegates the in-image check with only allowed flags", async () => {
  const instance = await cleanFixture();
  try {
    const result = run(instance, ["check", "--json", "--strict", "--probe"], { FAKE_DOCKER_NETWORK_MODE: "exists" });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(lines(result.stderr, "error"), []);
    assert.deepEqual(lines(result.stderr, "warning"), []);
    assert.ok(lines(result.stderr, "ok").length >= 3, result.stderr);
    const recorded = await calls(instance.receipt);
    assert.deepEqual(recorded.map(({ args }) => args), [
      ["network", "inspect", "gauntlet"],
      [
        ...composeBase(instance),
        "run", "--rm", "--no-deps", "-T", "gauntlet",
        "sh", "-c", CHECK_SCRIPT, "gauntlet-check",
        "--json", "--strict", "--probe",
      ],
    ]);
    assert.equal(recorded[1].env.includes("GAUNTLET_BIND=unset"), true);
  } finally {
    await cleanup(instance);
  }
});

test("check rejects unknown arguments without invoking Docker", async () => {
  const instance = await cleanFixture();
  try {
    for (const args of [["check", "--fix"], ["check", "; rm -rf /"], ["check", "--json", "extra"]]) {
      const result = run(instance, args);
      assert.equal(result.status, 64, args.join(" "));
      assert.match(result.stderr, /^Usage:/);
    }
    assert.deepEqual(await calls(instance.receipt), []);
  } finally {
    await cleanup(instance);
  }
});

test("check refuses wildcard, empty, public, and malformed dashboard binds", async () => {
  for (const bind of ["0.0.0.0", "::", "[::]", "", "8.8.8.8", "2001:db8::1", "[2606:4700::1]", "gauntlet.example", "10.0.0", "10.0.0.256", "010.0.0.1"]) {
    const instance = await cleanFixture();
    try {
      await setEnvironment(instance, { GAUNTLET_BIND: bind });
      const result = run(instance, ["check"], { FAKE_DOCKER_NETWORK_MODE: "exists" });
      assert.equal(result.status, 1, `${bind}: ${result.stdout}`);
      const errors = lines(result.stdout, "error");
      assert.equal(errors.length, 1, `${bind}: ${result.stdout}`);
      assert.match(errors[0], /GAUNTLET_BIND/);
      // The in-image check still runs so the operator sees every finding at once.
      assert.equal((await calls(instance.receipt)).at(-1)?.args.includes("gauntlet-check"), true);
    } finally {
      await cleanup(instance);
    }
  }
});

test("check accepts loopback binds and the default when the bind is absent", async () => {
  for (const bind of ["127.0.0.1", "127.0.0.2", "::1", "[::1]", undefined]) {
    const instance = await cleanFixture();
    try {
      await setEnvironment(instance, { GAUNTLET_BIND: bind });
      const result = run(instance, ["check"], { FAKE_DOCKER_NETWORK_MODE: "exists" });
      assert.equal(result.status, 0, `${bind}: ${result.stdout}`);
      assert.deepEqual(lines(result.stdout, "error"), [], String(bind));
      assert.deepEqual(lines(result.stdout, "warning"), [], String(bind));
      assert.match(result.stdout, /^ok: GAUNTLET_BIND .*loopback/m, String(bind));
    } finally {
      await cleanup(instance);
    }
  }
});

test("check warns about a private bind until password authentication is configured", async () => {
  for (const bind of ["10.1.2.3", "172.16.0.1", "172.31.255.254", "192.168.1.10", "100.64.0.1", "100.127.255.254", "169.254.10.10", "fd12:3456:789a::1", "[fe80::1]"]) {
    const instance = await cleanFixture();
    try {
      await setEnvironment(instance, { GAUNTLET_BIND: bind });
      const unauthenticated = run(instance, ["check"], { FAKE_DOCKER_NETWORK_MODE: "exists" });
      assert.equal(unauthenticated.status, 0, `${bind}: ${unauthenticated.stdout}`);
      assert.deepEqual(lines(unauthenticated.stdout, "error"), [], bind);
      const warnings = lines(unauthenticated.stdout, "warning");
      assert.equal(warnings.length, 1, `${bind}: ${unauthenticated.stdout}`);
      assert.match(warnings[0], /GAUNTLET_BIND.*password authentication/);

      await enablePasswordAuth(instance);
      const authenticated = run(instance, ["check"], { FAKE_DOCKER_NETWORK_MODE: "exists" });
      assert.equal(authenticated.status, 0, bind);
      assert.deepEqual(lines(authenticated.stdout, "warning"), [], `${bind}: ${authenticated.stdout}`);
    } finally {
      await cleanup(instance);
    }
  }
});

test("check treats addresses just outside the private ranges as public", async () => {
  for (const bind of ["172.15.255.255", "172.32.0.1", "100.63.255.255", "100.128.0.1", "192.169.0.1", "11.0.0.1"]) {
    const instance = await cleanFixture();
    try {
      await setEnvironment(instance, { GAUNTLET_BIND: bind });
      const result = run(instance, ["check"], { FAKE_DOCKER_NETWORK_MODE: "exists" });
      assert.equal(result.status, 1, bind);
      assert.match(lines(result.stdout, "error")[0] ?? "", /public/, bind);
    } finally {
      await cleanup(instance);
    }
  }
});

test("check only recognizes mode password directly under the auth section", async () => {
  const instance = await cleanFixture();
  try {
    await setEnvironment(instance, { GAUNTLET_BIND: "10.1.2.3" });
    const path = join(instance.distribution, "config.yaml");
    const original = await readFile(path, "utf8");
    for (const decoy of [
      "# auth:\n#   mode: password\n",
      "auth:\n  mode: none\nnotes:\n  mode: password\n",
      "widget:\n  auth:\n    mode: password\n",
    ]) {
      await writeFile(path, `${original}${decoy}`);
      const result = run(instance, ["check"], { FAKE_DOCKER_NETWORK_MODE: "exists" });
      assert.equal(lines(result.stdout, "warning").length, 1, `${decoy}: ${result.stdout}`);
    }
    for (const accepted of [
      "auth:\n  mode: password\n",
      "auth:\n  publicUrl: https://x.example\n  mode: \"password\" # signed in\n",
      "auth: { mode: password, publicUrl: https://x.example }\n",
    ]) {
      await writeFile(path, `${original}${accepted}`);
      const result = run(instance, ["check"], { FAKE_DOCKER_NETWORK_MODE: "exists" });
      assert.deepEqual(lines(result.stdout, "warning"), [], `${accepted}: ${result.stdout}`);
    }
  } finally {
    await cleanup(instance);
  }
});

test("check warns when the image is not pinned by digest and fails when it is missing", async () => {
  const instance = await cleanFixture();
  try {
    await setEnvironment(instance, { GAUNTLET_IMAGE: "ghcr.io/8lines/gauntlet:0.3.0" });
    const tagged = run(instance, ["check"], { FAKE_DOCKER_NETWORK_MODE: "exists" });
    assert.equal(tagged.status, 0);
    assert.match(lines(tagged.stdout, "warning").join("\n"), /GAUNTLET_IMAGE.*@sha256:/);

    await setEnvironment(instance, { GAUNTLET_IMAGE: "" });
    const missing = run(instance, ["check"], { FAKE_DOCKER_NETWORK_MODE: "exists" });
    assert.equal(missing.status, 1);
    assert.match(lines(missing.stdout, "error").join("\n"), /GAUNTLET_IMAGE/);
  } finally {
    await cleanup(instance);
  }
});

test("check rejects a short signing secret without printing it", async () => {
  const instance = await cleanFixture();
  try {
    const shortSecret = "short-secret-sentinel-4711";
    await setEnvironment(instance, { GAUNTLET_AUTH_SECRET: shortSecret });
    const short = run(instance, ["check"], { FAKE_DOCKER_NETWORK_MODE: "exists" });
    assert.equal(short.status, 1);
    assert.match(lines(short.stdout, "error").join("\n"), /GAUNTLET_AUTH_SECRET.*43/);
    assert.equal(`${short.stdout}${short.stderr}`.includes(shortSecret), false);

    await setEnvironment(instance, { GAUNTLET_AUTH_SECRET: `"${STRONG_SECRET}"` });
    const strong = run(instance, ["check"], { FAKE_DOCKER_NETWORK_MODE: "exists" });
    assert.equal(strong.status, 0, strong.stdout);
    assert.equal(`${strong.stdout}${strong.stderr}`.includes(STRONG_SECRET), false);
  } finally {
    await cleanup(instance);
  }
});

test("check warns when .env is readable by other users", async () => {
  for (const [file, mode] of [[".env", 0o604], [".env", 0o640]]) {
    const instance = await cleanFixture();
    try {
      await chmod(join(instance.distribution, file), mode);
      const result = run(instance, ["check"], { FAKE_DOCKER_NETWORK_MODE: "exists" });
      assert.equal(result.status, 0);
      const warnings = lines(result.stdout, "warning");
      assert.equal(warnings.length, 1, `${file} ${mode.toString(8)}: ${result.stdout}`);
      assert.ok(warnings[0].includes(file), warnings[0]);
    } finally {
      await cleanup(instance);
    }
  }
});

test("check warns when GAUNTLET_CONFIG_PATH cannot be read locally", async () => {
  const instance = await cleanFixture();
  try {
    await setEnvironment(instance, { GAUNTLET_CONFIG_PATH: "/srv/gauntlet/daemon-only.yaml" });
    const result = run(instance, ["check"], { FAKE_DOCKER_NETWORK_MODE: "exists" });
    assert.equal(result.status, 0);
    assert.match(lines(result.stdout, "warning").join("\n"), /daemon-only\.yaml/);
  } finally {
    await cleanup(instance);
  }
});

test("check reports an image that predates the in-image check and honours strict mode", async () => {
  const instance = await cleanFixture();
  try {
    const lenient = run(instance, ["check"], { FAKE_DOCKER_NETWORK_MODE: "exists", FAKE_DOCKER_COMPOSE_STATUS: "86" });
    assert.equal(lenient.status, 0, lenient.stdout);
    assert.match(lines(lenient.stdout, "warning").join("\n"), /predates/);

    const strict = run(instance, ["check", "--strict"], { FAKE_DOCKER_NETWORK_MODE: "exists", FAKE_DOCKER_COMPOSE_STATUS: "86" });
    assert.equal(strict.status, 1);
  } finally {
    await cleanup(instance);
  }
});

test("check propagates in-image findings and counts local warnings in strict mode", async () => {
  for (const [status, expected] of [["1", 1], ["2", 2], ["125", 125]]) {
    const instance = await cleanFixture();
    try {
      const result = run(instance, ["check"], { FAKE_DOCKER_NETWORK_MODE: "exists", FAKE_DOCKER_COMPOSE_STATUS: status });
      assert.equal(result.status, expected, status);
    } finally {
      await cleanup(instance);
    }
  }

  const instance = await fixture();
  try {
    assert.equal(run(instance, ["check"], { FAKE_DOCKER_NETWORK_MODE: "exists" }).status, 0);
    assert.equal(run(instance, ["check", "--strict"], { FAKE_DOCKER_NETWORK_MODE: "exists" }).status, 1);
  } finally {
    await cleanup(instance);
  }
});

test("check keeps JSON output on stdout and local findings on stderr", async () => {
  const instance = await cleanFixture();
  try {
    await setEnvironment(instance, { GAUNTLET_BIND: "0.0.0.0" });
    const json = '{"errors":[],"warnings":[]}';
    const result = run(instance, ["check", "--json"], { FAKE_DOCKER_NETWORK_MODE: "exists", FAKE_DOCKER_STDOUT: json });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, `${json}\n`);
    assert.equal(lines(result.stderr, "error").length, 1);
  } finally {
    await cleanup(instance);
  }
});

test("container-starting commands refuse local errors before touching Docker", async () => {
  for (const command of GATED_COMMANDS) {
    const instance = await cleanFixture();
    try {
      await setEnvironment(instance, { GAUNTLET_BIND: "0.0.0.0" });
      const result = run(instance, [command, "-d"], { FAKE_DOCKER_NETWORK_MODE: "absent" });
      assert.equal(result.status, 78, `${command}: ${result.stderr}`);
      assert.equal(result.stdout, "");
      assert.equal(lines(result.stderr, "error").length, 1, command);
      assert.match(result.stderr, new RegExp(`refused to run ${command}`));
      assert.match(result.stderr, /docs\/safety\/hardening\.md/);
      assert.deepEqual(await calls(instance.receipt), [], command);
    } finally {
      await cleanup(instance);
    }
  }
});

test("container-starting commands proceed with warnings and print only findings", async () => {
  for (const command of GATED_COMMANDS) {
    const instance = await fixture();
    try {
      const result = run(instance, [command], { FAKE_DOCKER_NETWORK_MODE: "exists" });
      assert.equal(result.status, 0, `${command}: ${result.stderr}`);
      assert.equal(result.stdout, "");
      assert.match(lines(result.stderr, "warning").join("\n"), /GAUNTLET_IMAGE/, command);
      assert.deepEqual(lines(result.stderr, "ok"), [], command);
      assert.deepEqual((await calls(instance.receipt)).at(-1)?.args.slice(-1), [command]);
    } finally {
      await cleanup(instance);
    }
  }
});

test("remediation commands still run with an unsafe bind", async () => {
  for (const command of ["down", "stop", "ps", "logs", "pull", "kill", "rm"]) {
    const instance = await cleanFixture();
    try {
      await setEnvironment(instance, { GAUNTLET_BIND: "0.0.0.0" });
      const result = run(instance, [command]);
      assert.equal(result.status, 0, `${command}: ${result.stderr}`);
      assert.equal(result.stderr, "", command);
      assert.equal((await calls(instance.receipt)).length, 1, command);
    } finally {
      await cleanup(instance);
    }
  }
});

test("config masks webhook URLs and secrets with the signing secret", async () => {
  const instance = await cleanFixture();
  try {
    const url = "https://hooks.example.test/services/T000/B000/secret-path-token";
    const secret = "w".repeat(40);
    await setEnvironment(instance, { GAUNTLET_AUTH_SECRET: STRONG_SECRET, GAUNTLET_WEBHOOK_1_URL: url, GAUNTLET_WEBHOOK_2_SECRET: secret });
    const result = run(instance, ["config", "--format", "json"], {
      FAKE_DOCKER_STDOUT: `{"a":"${STRONG_SECRET}","b":"${url}","c":"${secret}","d":"plain"}`,
    });
    assert.equal(result.status, 0);
    assert.equal(result.stdout, '{"a":"********","b":"********","c":"********","d":"plain"}\n');
  } finally {
    await cleanup(instance);
  }
});

test("config masks the signing secret and preserves the Compose status", async () => {
  const instance = await cleanFixture();
  try {
    await setEnvironment(instance, { GAUNTLET_AUTH_SECRET: STRONG_SECRET });
    const result = run(instance, ["config", "--format", "json"], {
      FAKE_DOCKER_STDOUT: `{"GAUNTLET_AUTH_SECRET":"${STRONG_SECRET}","other":"${STRONG_SECRET}x"}`,
      FAKE_DOCKER_COMPOSE_STATUS: "3",
    });
    assert.equal(result.status, 3);
    assert.equal(result.stdout.includes(STRONG_SECRET), false);
    assert.equal(result.stdout, '{"GAUNTLET_AUTH_SECRET":"********","other":"********x"}\n');
    assert.deepEqual((await calls(instance.receipt)).map(({ args }) => args), [
      [...composeBase(instance), "config", "--format", "json"],
    ]);

    for (const output of [["-o", "model.yaml"], ["--output", "model.yaml"], ["--output=model.yaml"], ["-omodel.yaml"]]) {
      const refused = run(instance, ["config", ...output]);
      assert.equal(refused.status, 64, output.join(" "));
      assert.match(refused.stderr, /stdout/);
    }
    assert.equal((await calls(instance.receipt)).length, 1);
  } finally {
    await cleanup(instance);
  }
});

test("config without a secret passes output through unchanged", async () => {
  const instance = await cleanFixture();
  try {
    const result = run(instance, ["config"], { FAKE_DOCKER_STDOUT: "name: gauntlet" });
    assert.equal(result.status, 0);
    assert.equal(result.stdout, "name: gauntlet\n");
  } finally {
    await cleanup(instance);
  }
});
