import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.js";

test("loadConfig menolak konfigurasi production yang belum lengkap", () => {
  assert.throws(
    () => loadConfig({ nodeEnv: "production" }),
    /Konfigurasi production belum lengkap:.*sessionSecret.*apiSecret.*adminPassword/,
  );
  assert.throws(
    () =>
      loadConfig({
        nodeEnv: "production",
        sessionSecret: "pendek",
        apiSecret: "pendek",
        adminPassword: "pendek",
      }),
    /sessionSecret \(min 32 karakter\)/,
  );
});

test("loadConfig menolak CORS wildcard", () => {
  assert.throws(() => loadConfig({ corsOrigin: "*" }), /wildcard/);
});

test("loadConfig default development aman untuk lokal", () => {
  const config = loadConfig({});
  assert.equal(config.nodeEnv, "development");
  assert.equal(config.isProd, false);
  assert.equal(config.host, "127.0.0.1");
  assert.equal(config.port, 3000);
  assert.equal(config.routerUrl, "http://127.0.0.1:20128/v1");
  assert.equal(config.logLevel, "info");
  assert.equal(config.usageRows, 2000);
  assert.deepEqual(config.corsOrigins, []);
});
