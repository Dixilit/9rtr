import test from "node:test";
import assert from "node:assert/strict";
import { startTestApp, startMockRouter, loginAdmin, jsonRequest } from "./helpers.js";

test("health, static, openapi, docs", async (t) => {
  const router = await startMockRouter();
  const app = await startTestApp({ routerUrl: router.url });
  t.after(async () => {
    await app.close();
    await router.close();
  });

  const health = await fetch(`${app.baseUrl}/health`);
  assert.equal(health.status, 200);
  const healthBody = await health.json();
  assert.equal(healthBody.status, "ok");
  assert.equal(healthBody.name, "9r");
  assert.equal(healthBody.db, "ok");
  assert.equal(healthBody.router.configured, true);
  assert.equal(JSON.stringify(healthBody).includes("router-secret-key"), false);

  const index = await fetch(`${app.baseUrl}/`);
  assert.equal(index.status, 200);
  assert.match(index.headers.get("content-type"), /text\/html/);
  assert.match(await index.text(), /9Router API/);
  assert.match(index.headers.get("content-security-policy"), /default-src 'self'/);
  assert.equal(index.headers.get("x-content-type-options"), "nosniff");
  assert.equal(index.headers.get("x-frame-options"), "DENY");

  const openapiRes = await fetch(`${app.baseUrl}/openapi.json`);
  assert.equal(openapiRes.status, 200);
  const spec = await openapiRes.json();
  assert.equal(spec.openapi, "3.0.3");
  assert.ok(spec.paths["/health"]);
  assert.ok(spec.paths["/api/chat"]);
  assert.ok(spec.paths["/api/keys"]);
  const chatExample = spec.paths["/api/chat"].post.requestBody.content["application/json"].example;
  assert.match(chatExample.model, /^inferway\//);
  assert.deepEqual(spec.components.securitySchemes.bearerAuth.type, "http");

  const docs = await fetch(`${app.baseUrl}/docs`);
  assert.equal(docs.status, 200);
  assert.match(await docs.text(), /swagger-ui/);

  const notFound = await fetch(`${app.baseUrl}/tidak-ada`);
  assert.equal(notFound.status, 404);
  const notFoundBody = await notFound.json();
  assert.equal(notFoundBody.error.code, "not_found");

  const wrongMethod = await fetch(`${app.baseUrl}/health`, { method: "POST" });
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get("allow"), "GET");
});

test("protected endpoints menolak request tanpa autentikasi", async (t) => {
  const router = await startMockRouter();
  const app = await startTestApp({ routerUrl: router.url });
  t.after(async () => {
    await app.close();
    await router.close();
  });

  for (const [method, pathname] of [
    ["GET", "/api/keys"],
    ["POST", "/api/keys"],
    ["GET", "/api/models"],
    ["POST", "/api/chat"],
    ["GET", "/api/stats"],
    ["GET", "/api/usage"],
    ["GET", "/api/providers"],
  ]) {
    const res = await jsonRequest(app.baseUrl, pathname, { method });
    assert.equal(res.status, 401, `${method} ${pathname}`);
    const body = await res.json();
    assert.equal(body.error.code, "unauthorized");
  }
});

test("stats & providers hanya untuk admin", async (t) => {
  const router = await startMockRouter();
  const app = await startTestApp({ routerUrl: router.url });
  t.after(async () => {
    await app.close();
    await router.close();
  });

  const { cookie } = await loginAdmin(app.baseUrl);
  const statsRes = await jsonRequest(app.baseUrl, "/api/stats", { headers: { Cookie: cookie } });
  assert.equal(statsRes.status, 200);
  const stats = await statsRes.json();
  assert.equal(stats.name, "9r");
  assert.equal(stats.router.configured, true);
  assert.equal(stats.router.reachable, true);
  assert.equal(stats.router.modelCount, 3);
  assert.equal(stats.database.activeKeys, 0);
  assert.ok(stats.disk && typeof stats.disk.freeBytes === "number");
  assert.equal(JSON.stringify(stats).includes("router-secret-key"), false);

  const providersRes = await jsonRequest(app.baseUrl, "/api/providers", { headers: { Cookie: cookie } });
  assert.equal(providersRes.status, 200);
  const providers = await providersRes.json();
  assert.equal(providers.providers.length, 1);
  assert.equal(providers.providers[0].id, "inferway");
  assert.equal(providers.providers[0].name, "Inferway");
  assert.equal(providers.providers[0].prefix, "inferway");
  assert.equal(providers.providers[0].baseUrl, "https://api.inferway.ai/v1");
  assert.equal(providers.providers[0].modelExample, "inferway/qwen/qwen4-35b-a3b-uncensored");
  assert.equal(JSON.stringify(providers).includes("apiKey"), false);

  const usage = await jsonRequest(app.baseUrl, "/api/usage", { headers: { Cookie: cookie } });
  assert.equal(usage.status, 200);
  const usageBody = await usage.json();
  assert.equal(Array.isArray(usageBody.items), true);
  assert.equal(usageBody.total, 0);
});
