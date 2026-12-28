import test from "node:test";
import assert from "node:assert/strict";
import { startTestApp, startMockRouter, loginAdmin, jsonRequest } from "./helpers.js";

async function prepare(t, envOverrides = {}) {
  const router = await startMockRouter();
  const app = await startTestApp({ routerUrl: router.url, ...envOverrides });
  t.after(async () => {
    await app.close();
    await router.close();
  });
  const { cookie } = await loginAdmin(app.baseUrl);
  const createdRes = await jsonRequest(app.baseUrl, "/api/keys", {
    method: "POST",
    headers: { Cookie: cookie },
    body: { name: "tester" },
  });
  const created = await createdRes.json();
  return { router, app, cookie, key: created.key, auth: { Authorization: `Bearer ${created.key}` } };
}

test("chat & models diproksi ke 9Router", async (t) => {
  const { router, app, cookie, auth } = await prepare(t);

  const chatRes = await jsonRequest(app.baseUrl, "/api/chat", {
    method: "POST",
    headers: auth,
    body: {
      model: "inferway/qwen/qwen4-35b-a3b-uncensored",
      messages: [{ role: "user", content: "Halo" }],
      temperature: 0.5,
      max_tokens: 32,
      evil: "should-be-dropped",
    },
  });
  assert.equal(chatRes.status, 200);
  const chat = await chatRes.json();
  assert.equal(
    chat.choices[0].message.content,
    "Balasan mock untuk inferway/qwen/qwen4-35b-a3b-uncensored",
  );
  assert.equal(JSON.stringify(chat).includes("router-secret-key"), false);

  const sent = router.state.chatBodies.at(-1);
  assert.equal(sent.model, "inferway/qwen/qwen4-35b-a3b-uncensored");
  assert.equal(sent.temperature, 0.5);
  assert.equal(sent.max_tokens, 32);
  assert.equal("evil" in sent, false);
  assert.equal(sent.messages.length, 1);

  const upstreamReq = router.state.requests.find((item) => item.path === "/v1/chat/completions");
  assert.equal(upstreamReq.headers.authorization, "Bearer router-secret-key");

  // usage tercatat di SQLite
  const usageRes = await jsonRequest(app.baseUrl, "/api/usage", { headers: { Cookie: cookie } });
  assert.equal(usageRes.status, 200);
  const usage = await usageRes.json();
  assert.ok(usage.total >= 1);
  const chatEntry = usage.items.find((item) => item.path === "/api/chat");
  assert.equal(chatEntry.model, "inferway/qwen/qwen4-35b-a3b-uncensored");
  assert.equal(chatEntry.promptTokens, 11);
  assert.equal(chatEntry.completionTokens, 7);
  assert.equal(chatEntry.totalTokens, 18);
  assert.match(chatEntry.actor, /^key:/);

  // streaming SSE
  const streamRes = await jsonRequest(app.baseUrl, "/api/chat", {
    method: "POST",
    headers: auth,
    body: {
      model: "inferway/qwen/qwen4-35b-a3b-uncensored",
      messages: [{ role: "user", content: "Halo" }],
      stream: true,
    },
  });
  assert.equal(streamRes.status, 200);
  assert.match(streamRes.headers.get("content-type"), /text\/event-stream/);
  const streamText = await streamRes.text();
  assert.match(streamText, /Halo /);
  assert.match(streamText, /stream!/);
  assert.match(streamText, /\[DONE\]/);
});

test("validasi body chat", async (t) => {
  const { app, auth } = await prepare(t);

  const badBodies = [
    { messages: [{ role: "user", content: "x" }] },
    { model: "inferway/x", messages: [] },
    { model: "inferway/x", messages: [{ role: "hacker", content: "x" }] },
    { model: "inferway/x", messages: [{ role: "user", content: "x" }], temperature: 9 },
    { model: "model dengan spasi", messages: [{ role: "user", content: "x" }] },
    { model: "inferway/x", messages: [{ role: "user", content: "x" }], max_tokens: 0 },
    { model: "inferway/x", messages: [{ role: "user", content: "x" }], stream: "ya" },
  ];
  for (const body of badBodies) {
    const res = await jsonRequest(app.baseUrl, "/api/chat", { method: "POST", headers: auth, body });
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal((await res.json()).error.code, "bad_request");
  }

  const badJson = await jsonRequest(app.baseUrl, "/api/chat", {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: "{",
  });
  assert.equal(badJson.status, 400);
  assert.equal((await badJson.json()).error.code, "invalid_json");

  const huge = JSON.stringify({
    model: "inferway/x",
    messages: [{ role: "user", content: "x".repeat(1024 * 1024 + 10) }],
  });
  const tooBig = await jsonRequest(app.baseUrl, "/api/chat", { method: "POST", headers: auth, body: huge });
  assert.equal(tooBig.status, 413);
  assert.equal((await tooBig.json()).error.code, "payload_too_large");
});

test("error dari 9Router, timeout, dan belum dikonfigurasi", async (t) => {
  const { router, app, auth } = await prepare(t, { aiTimeout: "1000" });

  router.state.failModels = true;
  const modelFail = await jsonRequest(app.baseUrl, "/api/models", { headers: auth });
  assert.equal(modelFail.status, 502);
  assert.equal((await modelFail.json()).error.code, "router_error");
  router.state.failModels = false;

  router.state.failChat = true;
  const chatFail = await jsonRequest(app.baseUrl, "/api/chat", {
    method: "POST",
    headers: auth,
    body: { model: "inferway/x", messages: [{ role: "user", content: "Halo" }] },
  });
  assert.equal(chatFail.status, 502);
  assert.equal((await chatFail.json()).error.code, "router_error");
  router.state.failChat = false;

  router.state.chatDelayMs = 1500;
  const timeoutRes = await jsonRequest(app.baseUrl, "/api/chat", {
    method: "POST",
    headers: auth,
    body: { model: "inferway/x", messages: [{ role: "user", content: "Halo" }] },
  });
  assert.equal(timeoutRes.status, 504);
  assert.equal((await timeoutRes.json()).error.code, "router_timeout");
  router.state.chatDelayMs = 0;

  // 9Router belum dikonfigurasi (tanpa routerKey)
  const app2 = await startTestApp({ routerUrl: router.url, routerKey: "" });
  t.after(() => app2.close());
  const admin2 = await loginAdmin(app2.baseUrl);
  const notConfigured = await jsonRequest(app2.baseUrl, "/api/models", {
    headers: { Cookie: admin2.cookie },
  });
  assert.equal(notConfigured.status, 503);
  assert.equal((await notConfigured.json()).error.code, "router_not_configured");
  const health2 = await (await fetch(`${app2.baseUrl}/health`)).json();
  assert.equal(health2.router.configured, false);

  // 9Router mati -> 502 router_unavailable
  const deadRouter = await startMockRouter();
  const deadUrl = deadRouter.url;
  await deadRouter.close();
  const app3 = await startTestApp({ routerUrl: deadUrl });
  t.after(() => app3.close());
  const admin3 = await loginAdmin(app3.baseUrl);
  const unreachable = await jsonRequest(app3.baseUrl, "/api/models", {
    headers: { Cookie: admin3.cookie },
  });
  assert.equal(unreachable.status, 502);
  assert.equal((await unreachable.json()).error.code, "router_unavailable");
});

test("rate limit per API key", async (t) => {
  const { router, app, cookie, auth } = await prepare(t, { rateMax: "2", rateWindow: "60000" });

  const first = await jsonRequest(app.baseUrl, "/api/models", { headers: auth });
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("x-ratelimit-limit"), "2");
  assert.equal(first.headers.get("x-ratelimit-remaining"), "1");

  const second = await jsonRequest(app.baseUrl, "/api/models", { headers: auth });
  assert.equal(second.status, 200);
  assert.equal(second.headers.get("x-ratelimit-remaining"), "0");

  const third = await jsonRequest(app.baseUrl, "/api/models", { headers: auth });
  assert.equal(third.status, 429);
  assert.ok(Number(third.headers.get("retry-after")) >= 1);
  assert.equal((await third.json()).error.code, "rate_limited");

  // key lain punya kuota sendiri
  const created2 = await (
    await jsonRequest(app.baseUrl, "/api/keys", {
      method: "POST",
      headers: { Cookie: cookie },
      body: { name: "kedua" },
    })
  ).json();
  const other = await jsonRequest(app.baseUrl, "/api/models", {
    headers: { Authorization: `Bearer ${created2.key}` },
  });
  assert.equal(other.status, 200);

  // router tetap hidup dan hanya menerima 3 request /v1/models (2 + 1)
  const modelCalls = router.state.requests.filter((item) => item.path === "/v1/models");
  assert.equal(modelCalls.length, 3);
});

test("CORS hanya untuk origin yang terdaftar", async (t) => {
  const { app } = await prepare(t, { corsOrigin: "https://app.example.com" });

  const allowed = await fetch(`${app.baseUrl}/api/auth/session`, {
    headers: { Origin: "https://app.example.com" },
  });
  assert.equal(allowed.headers.get("access-control-allow-origin"), "https://app.example.com");
  assert.equal(allowed.headers.get("access-control-allow-credentials"), "true");

  const blocked = await fetch(`${app.baseUrl}/api/auth/session`, {
    headers: { Origin: "https://evil.example" },
  });
  assert.equal(blocked.headers.get("access-control-allow-origin"), null);

  const preflight = await fetch(`${app.baseUrl}/api/chat`, {
    method: "OPTIONS",
    headers: {
      Origin: "https://app.example.com",
      "Access-Control-Request-Method": "POST",
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "https://app.example.com");
});
