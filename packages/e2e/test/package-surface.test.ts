import assert from "node:assert/strict";
import { test } from "node:test";

test("package exports only the public API", async () => {
  assert.deepEqual(Object.keys(await import("../src/index.js")).sort(), ["GauntletConfigError", "GauntletRunError", "connectGauntlet", "toolNameFor"]);
});
