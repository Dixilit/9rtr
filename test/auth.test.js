import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startTestApp, startMockRouter, loginAdmin, jsonRequest } from "./helpers.js";

test("login admin, session, logout", async (t) => {
  const router = await startMockRouter();
  const app = await startTestApp({ routerUrl: router.url });
  t.after(async () => {
    await app.close();
    await router.close();
  });

  const wrong = await loginAdmin(app.baseUrl, "salah-password");
  assert.equal(wrong.res.status, 401);
  assert.equal(wrong.body.error.code, "invalid_credentials");

  const ok = await loginAdmin(app.baseUrl);
  assert.equal(ok.res.status, 200);
  assert.equal(ok.body.ok, true);
  assert.match(ok.cookie, /^9r_session=/);
  assert.match(ok.res.headers.get("set-cookie"), /HttpOnly/);
  assert.match(ok.res.headers.get("set-cookie"), /SameSite=Lax/);

  const sessionRes = await jsonRequest(app.baseUrl, "/api/auth/session", {
    headers: { Cookie: ok.cookie },
  });
  assert.equal(sessionRes.status, 200);
  assert.equal((await sessionRes.json()).authenticated, true);

  const anonSession = await jsonRequest(app.baseUrl, "/api/auth/session");
  assert.equal((await anonSession.json()).authenticated, false);

  // cookie palsu ditolak
  const fakeSession = await jsonRequest(app.baseUrl, "/api/auth/session", {
    headers: { Cookie: "9r_session=palsu.palsu" },
  });
  assert.equal((await fakeSession.json()).authenticated, false);

  const logoutRes = await jsonRequest(app.baseUrl, "/api/auth/logout", {
    method: "POST",
    headers: { Cookie: ok.cookie },
  });
  assert.equal(logoutRes.status, 200);
  assert.match(logoutRes.headers.get("set-cookie"), /Max-Age=0/);
});

test("API key lifecycle: hash at rest, list, revoke", async (t) => {
  const router = await startMockRouter();
  const app = await startTestApp({ routerUrl: router.url });
  t.after(async () => {
    await app.close();
    await router.close();
  });
  const { cookie } = await loginAdmin(app.baseUrl);

  const createdRes = await jsonRequest(app.baseUrl, "/api/keys", {
    method: "POST",
    headers: { Cookie: cookie },
    body: { name: "laptop" },
  });
  assert.equal(createdRes.status, 201);
  const created = await createdRes.json();
  assert.match(created.key, /^9r_[A-Za-z0-9_-]{20,}$/);
  assert.equal(created.prefix, created.key.slice(0, 11));
  assert.equal(created.name, "laptop");
  assert.ok(created.id);
  assert.ok(created.createdAt);

  // DB hanya menyimpan hash scrypt + salt; plaintext tidak ada di DB/WAL.
  const rows = app.app.db.prepare("SELECT * FROM api_keys").all();
  assert.equal(rows.length, 1);
  assert.equal(JSON.stringify(rows).includes(created.key), false);
  assert.equal(rows[0].keyHash.length, 128);
  assert.notEqual(rows[0].salt, "");
  const dbBytes = fs.readFileSync(path.join(app.tempDir, "data", "9r.sqlite"));
  assert.equal(dbBytes.includes(Buffer.from(created.key)), false);
  const walPath = path.join(app.tempDir, "data", "9r.sqlite-wal");
  if (fs.existsSync(walPath)) {
    assert.equal(fs.readFileSync(walPath).includes(Buffer.from(created.key)), false);
  }

  const listRes = await jsonRequest(app.baseUrl, "/api/keys", { headers: { Cookie: cookie } });
  assert.equal(listRes.status, 200);
  const listText = await listRes.text();
  assert.equal(listText.includes(created.key), false);
  assert.equal(listText.includes("keyHash"), false);
  assert.equal(listText.includes("salt"), false);
  const list = JSON.parse(listText);
  assert.equal(list.keys.length, 1);
  assert.equal(list.keys[0].active, true);
  assert.equal(list.keys[0].useCount, 0);

  const modelsRes = await jsonRequest(app.baseUrl, "/api/models", {
    headers: { Authorization: `Bearer ${created.key}` },
  });
  assert.equal(modelsRes.status, 200);
  const modelsText = await modelsRes.text();
  assert.equal(modelsText.includes("router-secret-key"), false);
  assert.ok(
    JSON.parse(modelsText).data.some((item) => item.id === "inferway/qwen/qwen4-35b-a3b-uncensored"),
  );

  const altRes = await jsonRequest(app.baseUrl, "/api/models", {
    headers: { "X-API-Key": created.key },
  });
  assert.equal(altRes.status, 200);

  const badRes = await jsonRequest(app.baseUrl, "/api/models", {
    headers: { Authorization: "Bearer 9r_salahsalahsalahsalahsalahsalah" },
  });
  assert.equal(badRes.status, 401);
  assert.equal((await badRes.json()).error.code, "invalid_api_key");

  const revokeRes = await jsonRequest(app.baseUrl, `/api/keys/${created.id}`, {
    method: "DELETE",
    headers: { Cookie: cookie },
  });
  assert.equal(revokeRes.status, 200);
  assert.equal((await revokeRes.json()).ok, true);

  const afterRevoke = await jsonRequest(app.baseUrl, "/api/models", {
    headers: { Authorization: `Bearer ${created.key}` },
  });
  assert.equal(afterRevoke.status, 401);

  const missing = await jsonRequest(app.baseUrl, "/api/keys/tidak-ada", {
    method: "DELETE",
    headers: { Cookie: cookie },
  });
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.code, "key_not_found");

  const invalidName = await jsonRequest(app.baseUrl, "/api/keys", {
    method: "POST",
    headers: { Cookie: cookie },
    body: { name: "" },
  });
  assert.equal(invalidName.status, 400);
});

test("origin asing ditolak untuk request admin yang mengubah data", async (t) => {
  const router = await startMockRouter();
  const app = await startTestApp({ routerUrl: router.url });
  t.after(async () => {
    await app.close();
    await router.close();
  });
  const { cookie } = await loginAdmin(app.baseUrl);

  const evil = await jsonRequest(app.baseUrl, "/api/keys", {
    method: "POST",
    headers: { Cookie: cookie, Origin: "https://evil.example" },
    body: { name: "jahat" },
  });
  assert.equal(evil.status, 403);
  assert.equal((await evil.json()).error.code, "forbidden_origin");

  const allowedOrigin = await jsonRequest(app.baseUrl, "/api/keys", {
    method: "POST",
    headers: { Cookie: cookie, Origin: "http://127.0.0.1:3000" },
    body: { name: "boleh" },
  });
  assert.equal(allowedOrigin.status, 201);

  // Origin yang sama dengan Host request (mis. akses lokal 127.0.0.1:<port>) juga diizinkan
  const sameOrigin = await jsonRequest(app.baseUrl, "/api/keys", {
    method: "POST",
    headers: { Cookie: cookie, Origin: app.baseUrl },
    body: { name: "lokal" },
  });
  assert.equal(sameOrigin.status, 201);
});
