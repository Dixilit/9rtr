import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startMockRouter, makeTempDir } from "./helpers.js";
import { runSetup, computeCliToken, parseArgs } from "../scripts/setup-9router.mjs";
import { loadProviders } from "../src/providers.js";
import { openDatabase } from "../src/db.js";
import { createKey } from "../src/keys.js";

const rootDir = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

test("setup 9router via CLI token, idempotent", async (t) => {
  const dataDir = makeTempDir("9r-9router-");
  fs.writeFileSync(path.join(dataDir, "machine-id"), "machine-abc\n");
  fs.mkdirSync(path.join(dataDir, "auth"), { recursive: true });
  fs.writeFileSync(path.join(dataDir, "auth", "cli-secret"), "secret-xyz\n");
  const cliToken = computeCliToken(dataDir);
  assert.equal(cliToken.length, 16);

  const router = await startMockRouter({ cliToken });
  t.after(() => router.close());

  const providers = loadProviders();
  assert.equal(providers.length, 1);
  assert.equal(providers[0].id, "inferway");

  const first = await runSetup({
    providers,
    provider: "inferway",
    apiKey: "inferway-key-test",
    dataDir,
    routerUrl: router.url,
  });
  assert.equal(first.origin, router.origin);
  assert.equal(first.authMode, "cli-token");
  assert.equal(first.nodeCreated, true);
  assert.equal(first.connectionCreated, true);
  assert.equal(first.provider.prefix, "inferway");
  assert.equal(first.provider.baseUrl, "https://api.inferway.ai/v1");
  assert.equal(router.state.providerNodes.length, 1);
  assert.equal(router.state.providerNodes[0].prefix, "inferway");
  assert.equal(router.state.providerNodes[0].baseUrl, "https://api.inferway.ai/v1");
  assert.equal(router.state.providerNodes[0].type, "openai-compatible");
  assert.equal(router.state.providerNodes[0].apiType, "chat");
  assert.equal(router.state.providerNodes[0].name, "Inferway");
  assert.equal(router.state.providers.length, 1);
  assert.equal(router.state.providers[0].provider, first.node.id);
  assert.equal(router.state.providers[0].name, "Inferway");
  assert.equal(router.state.providers[0].apiKey, "inferway-key-test");

  const second = await runSetup({
    providers,
    provider: "inferway",
    apiKey: "inferway-key-test",
    dataDir,
    routerUrl: router.url,
  });
  assert.equal(second.nodeCreated, false);
  assert.equal(second.connectionCreated, false);
  assert.equal(router.state.providerNodes.length, 1);
  assert.equal(router.state.providers.length, 1);
});

test("setup 9router via password dashboard", async (t) => {
  const router = await startMockRouter({ cliToken: "token-lain" });
  t.after(() => router.close());
  const providers = loadProviders();
  const result = await runSetup({
    providers,
    provider: "inferway",
    apiKey: "key-123",
    password: "router-pass",
    dataDir: "/nonexistent-dir-xyz",
    routerUrl: router.url,
  });
  assert.equal(result.authMode, "password");
  assert.equal(router.state.loginAttempts, 1);
  assert.equal(router.state.providerNodes.length, 1);
  assert.equal(router.state.providers.length, 1);
});

test("setup 9router: validasi input, dry-run, parseArgs", async () => {
  const providers = loadProviders();
  await assert.rejects(
    () =>
      runSetup({
        providers,
        provider: "inferway",
        apiKey: "",
        routerUrl: "http://127.0.0.1:9/v1",
        dataDir: "/nonexistent",
      }),
    /API key Inferway belum ada/,
  );
  await assert.rejects(
    () => runSetup({ providers, provider: "tidak-ada", apiKey: "x" }),
    /tidak ditemukan/,
  );
  const dry = await runSetup({
    providers,
    provider: "inferway",
    apiKey: "x",
    routerUrl: "http://127.0.0.1:20128/v1",
    dryRun: true,
  });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.origin, "http://127.0.0.1:20128");
  assert.equal(dry.provider.name, "Inferway");
  assert.equal(dry.provider.baseUrl, "https://api.inferway.ai/v1");

  const parsed = parseArgs(["--provider", "inferway", "--key-file", "/tmp/k", "--dry-run"]);
  assert.equal(parsed.provider, "inferway");
  assert.equal(parsed.keyFile, "/tmp/k");
  assert.equal(parsed.dryRun, true);
  assert.throws(() => parseArgs(["--tidak-dikenal"]), /Argumen tidak dikenal/);
});

test("backup-db.mjs membuat backup SQLite yang valid", async () => {
  const tempDir = makeTempDir("9r-backup-");
  const dbPath = path.join(tempDir, "data", "9r.sqlite");
  const db = openDatabase(dbPath);
  createKey(db, "backup-test");
  db.close();

  const env = {
    ...process.env,
    nodeEnv: "test",
    databasePath: dbPath,
    logDir: path.join(tempDir, "logs"),
    adminPassword: "test-admin-password",
    routerUrl: "http://127.0.0.1:20128/v1",
    routerKey: "",
    backupKeep: "2",
  };
  const out = execFileSync(process.execPath, [path.join(rootDir, "scripts", "backup-db.mjs")], {
    env,
    encoding: "utf8",
  });
  assert.match(out, /Backup SQLite selesai/);
  const backupDir = path.join(tempDir, "data", "backups");
  const files = fs.readdirSync(backupDir);
  assert.equal(files.length, 1);
  assert.match(files[0], /^9r-\d{8}-\d{6}-\d{3}\.sqlite$/);
  const bytes = fs.readFileSync(path.join(backupDir, files[0]));
  assert.equal(bytes.subarray(0, 15).toString(), "SQLite format 3");

  // Backup bisa dibuka sebagai database SQLite
  const backupDb = openDatabase(path.join(backupDir, files[0]));
  const row = backupDb.prepare("SELECT COUNT(*) AS n FROM api_keys").get();
  backupDb.close();
  assert.equal(Number(row.n), 1);
  assert.ok(os.tmpdir().length > 0);
});
