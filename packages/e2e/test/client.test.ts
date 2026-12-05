import assert from "node:assert/strict";
import { test } from "node:test";
import { createControlPlaneClient } from "../src/client.js";
import { ControlPlaneHttpError } from "../src/errors.js";
import { startFakeControlPlane } from "./support/fake-control-plane.js";

const OPERATION_PATH = "/tester/api/v1/targets/shop/operations/customers.create-with-overdue-invoice";

test("sends Bearer token and builds paths under a base path", async () => {
  const fake = await startFakeControlPlane({ [`GET ${OPERATION_PATH}`]: () => ({ body: { id: "customers.create-with-overdue-invoice" } }) });
  try {
    for (const base of [`${fake.url}/tester`, `${fake.url}/tester/`]) {
      const client = createControlPlaneClient({ baseUrl: base, token: "t0ken" });
      await client.getOperation("shop", "customers.create-with-overdue-invoice");
    }
    assert.equal(fake.requests.length, 2);
    for (const request of fake.requests) {
      assert.equal(request.path, OPERATION_PATH);
      assert.equal(request.authorization, "Bearer t0ken");
    }
  } finally {
    await fake.close();
  }
});

test("listTargets unwraps the targets envelope", async () => {
  const fake = await startFakeControlPlane({ "GET /api/v1/targets": () => ({ body: { targets: [{ id: "shop" }] } }) });
  try {
    const client = createControlPlaneClient({ baseUrl: fake.url, token: "t0ken" });
    assert.deepEqual(await client.listTargets(), [{ id: "shop" }]);
  } finally {
    await fake.close();
  }
});

test("maps problem+json to ControlPlaneHttpError", async () => {
  const fake = await startFakeControlPlane({
    "POST /api/v1/targets/shop/operations/op/runs": () => ({
      status: 409,
      contentType: "application/problem+json",
      body: { title: "Revision mismatch", detail: "x" },
    }),
  });
  try {
    const client = createControlPlaneClient({ baseUrl: fake.url, token: "t0ken" });
    await assert.rejects(client.createRun("shop", "op", { inputs: {} } as never), (e: unknown) => {
      assert.ok(e instanceof ControlPlaneHttpError);
      assert.equal(e.status, 409);
      assert.equal(e.problem?.title, "Revision mismatch");
      assert.equal(e.problem?.detail, "x");
      return true;
    });
  } finally {
    await fake.close();
  }
});

test("maps a non-JSON 502 to ControlPlaneHttpError without crashing", async () => {
  const fake = await startFakeControlPlane({ "GET /api/v1/targets/shop/runs/r1": () => ({ status: 502, contentType: "text/html", body: "<html>bad gateway</html>" }) });
  try {
    const client = createControlPlaneClient({ baseUrl: fake.url, token: "t0ken" });
    await assert.rejects(client.getRun("shop", "r1"), (e: unknown) => {
      assert.ok(e instanceof ControlPlaneHttpError);
      assert.equal(e.status, 502);
      assert.equal(e.problem, undefined);
      return true;
    });
  } finally {
    await fake.close();
  }
});

test("never includes the token in error messages", async () => {
  const fake = await startFakeControlPlane({
    "GET /api/v1/targets": () => ({ status: 401, contentType: "application/problem+json", body: { title: "Unauthorized" } }),
    "GET /api/v1/targets/shop/runs/r1": () => ({ status: 502, contentType: "text/html", body: "<html>t0ken</html>" }),
  });
  try {
    const client = createControlPlaneClient({ baseUrl: fake.url, token: "t0ken" });
    for (const call of [() => client.listTargets(), () => client.getRun("shop", "r1")]) {
      await assert.rejects(call(), (e: unknown) => {
        assert.ok(e instanceof ControlPlaneHttpError);
        assert.ok(!JSON.stringify({ m: e.message, ...e }).includes("t0ken"));
        return true;
      });
    }
  } finally {
    await fake.close();
  }
});

test("maps a 2xx non-JSON body to ControlPlaneHttpError with that status", async () => {
  const fake = await startFakeControlPlane({ "GET /api/v1/targets": () => ({ status: 200, contentType: "text/html", body: "<html>login</html>" }) });
  try {
    const client = createControlPlaneClient({ baseUrl: fake.url, token: "t0ken" });
    await assert.rejects(client.listTargets(), (e: unknown) => {
      assert.ok(e instanceof ControlPlaneHttpError);
      assert.equal(e.status, 200);
      return true;
    });
  } finally {
    await fake.close();
  }
});
