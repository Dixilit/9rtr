#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadEnvFile } from "../src/config.js";
import { loadProviders } from "../src/providers.js";

const cliAuthSalt = "9r-cli-auth";

export function parseArgs(argv = []) {
  const args = {
    provider: "inferway",
    keyFile: "",
    password: "",
    router: "",
    dataDir: "",
    name: "",
    prefix: "",
    baseUrl: "",
    dryRun: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => argv[++i] || "";
    switch (arg) {
      case "--provider":
        args.provider = next();
        break;
      case "--key-file":
        args.keyFile = next();
        break;
      case "--password":
        args.password = next();
        break;
      case "--router":
        args.router = next();
        break;
      case "--data-dir":
        args.dataDir = next();
        break;
      case "--name":
        args.name = next();
        break;
      case "--prefix":
        args.prefix = next();
        break;
      case "--base-url":
        args.baseUrl = next();
        break;
      case "--dry-run":
        args.dryRun = true;
        break;
      case "-h":
      case "--help":
        args.help = true;
        break;
      default:
        throw new Error(`Argumen tidak dikenal: ${arg}`);
    }
  }
  return args;
}

function printHelp() {
  console.log(`Daftarkan provider AI (OpenAI-compatible) ke 9Router.

Pakai:
  npm run setup:9router -- [opsi]

Opsi:
  --provider <id>     Provider dari config/providers.json (default: inferway)
  --key-file <path>   File berisi API key provider (contoh: ~/.secrets/inferway-key)
  --router <url>      Origin 9Router (default: dari routerUrl di .env / http://127.0.0.1:20128)
  --data-dir <path>   DATA_DIR 9Router untuk CLI token (default: ~/.9router)
  --password <pass>   Password dashboard 9Router (alternatif CLI token; bisa lewat routerPassword)
  --name <nama>       Override nama provider
  --prefix <prefix>   Override prefix model (default: inferway)
  --base-url <url>    Override base URL provider
  --dry-run             Tampilkan rencana tanpa mengubah 9Router

Sumber API key: --key-file, atau env sesuai keyEnv di config/providers.json (inferwayKey).`);
}

function resolveRouterOrigin(value) {
  let url;
  try {
    url = new URL(String(value || "http://127.0.0.1:20128"));
  } catch {
    throw new Error(`URL 9Router tidak valid: ${value}`);
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("URL 9Router harus http/https.");
  }
  return url.origin;
}

/** Token CLI 9Router: sha256(machine-id + "9r-cli-auth" + cli-secret).hex slice 16. */
export function computeCliToken(dataDir) {
  try {
    const machineId = fs.readFileSync(path.join(dataDir, "machine-id"), "utf8").trim();
    const secret = fs.readFileSync(path.join(dataDir, "auth", "cli-secret"), "utf8").trim();
    if (!machineId || !secret) return "";
    return crypto
      .createHash("sha256")
      .update(machineId + cliAuthSalt + secret)
      .digest("hex")
      .slice(0, 16);
  } catch {
    return "";
  }
}

function shorten(text, max = 200) {
  const clean = String(text || "")
    .replace(/\s+/g, " ")
    .trim();
  if (clean.startsWith("<")) return "halaman HTML dari 9Router";
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

async function loginRouter({ origin, password }) {
  const res = await fetch(`${origin}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password }),
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  if (!res.ok) {
    throw new Error(
      `Login 9Router gagal (HTTP ${res.status})${data?.error ? `: ${shorten(data.error)}` : ""}`,
    );
  }
  const cookies =
    typeof res.headers.getSetCookie === "function"
      ? res.headers.getSetCookie()
      : [res.headers.get("set-cookie")].filter(Boolean);
  let cookiePair = "";
  for (const cookie of cookies) {
    const match = /(?:^|;\s*)(auth_token=[^;]*)/.exec(cookie);
    if (match) {
      cookiePair = match[1];
      break;
    }
  }
  if (!cookiePair) {
    throw new Error("Login 9Router berhasil, tapi cookie auth_token tidak ditemukan di respons.");
  }
  return { headers: { Cookie: cookiePair }, mode: "password" };
}

async function resolveAuth({ origin, password = "", dataDir = "" }) {
  if (password) return loginRouter({ origin, password });
  const candidates = [dataDir, process.env.routerData, path.join(os.homedir(), ".9router")]
    .map((item) => (item ? String(item).replace(/^~(?=$|\/)/, os.homedir()) : ""))
    .filter(Boolean);
  for (const dir of candidates) {
    const token = computeCliToken(dir);
    if (token) {
      return { headers: { "x-9r-cli-token": token }, mode: "cli-token", dataDir: dir };
    }
  }
  throw new Error(
    "Autentikasi 9Router tidak tersedia. Isi routerPassword (atau --password), " +
      "atau jalankan di mesin yang sama dengan 9Router agar CLI token ~/.9router terbaca.",
  );
}

async function ensureProviderNode({ origin, headers, provider }) {
  const listRes = await fetch(`${origin}/api/provider-nodes`, { headers });
  const listText = await listRes.text();
  if (!listRes.ok) {
    throw new Error(
      `Gagal membaca provider node 9Router (HTTP ${listRes.status}): ${shorten(listText)}`,
    );
  }
  let nodes = [];
  try {
    const json = JSON.parse(listText);
    nodes = Array.isArray(json.nodes) ? json.nodes : [];
  } catch {
    nodes = [];
  }
  const existing =
    nodes.find((node) => String(node.prefix) === provider.prefix && node.type === "openai-compatible") ||
    nodes.find((node) => String(node.prefix) === provider.prefix);
  if (existing) return { node: existing, created: false };

  const res = await fetch(`${origin}/api/provider-nodes`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      name: provider.name,
      prefix: provider.prefix,
      apiType: provider.apiType,
      baseUrl: provider.baseUrl,
      type: "openai-compatible",
    }),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  if (!res.ok || !json?.node?.id) {
    throw new Error(
      `Gagal membuat provider node 9Router (HTTP ${res.status}): ${json?.error || shorten(text)}`,
    );
  }
  return { node: json.node, created: true };
}

async function ensureProviderConnection({ origin, headers, nodeId, provider, apiKey }) {
  const listRes = await fetch(`${origin}/api/providers`, { headers });
  const listText = await listRes.text();
  if (!listRes.ok) {
    throw new Error(
      `Gagal membaca daftar provider 9Router (HTTP ${listRes.status}): ${shorten(listText)}`,
    );
  }
  let connections = [];
  try {
    const json = JSON.parse(listText);
    connections = Array.isArray(json.connections) ? json.connections : [];
  } catch {
    connections = [];
  }
  const existing = connections.find((conn) => String(conn.provider) === String(nodeId));
  if (existing) return { connection: existing, created: false };

  const res = await fetch(`${origin}/api/providers`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ provider: nodeId, name: provider.name, apiKey }),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  if (res.status === 409) {
    return {
      connection: null,
      created: false,
      conflict: true,
      message: json?.error || "Nama provider sudah dipakai koneksi lain di 9Router.",
    };
  }
  if (!res.ok) {
    throw new Error(
      `Gagal menambahkan API key provider ke 9Router (HTTP ${res.status}): ${json?.error || shorten(text)}`,
    );
  }
  return { connection: json?.connection ?? null, created: true };
}

export async function runSetup(options = {}) {
  const providers = options.providers || loadProviders();
  const providerId = options.provider || "inferway";
  const preset = providers.find((item) => item.id === providerId);
  if (!preset) {
    throw new Error(`Provider "${providerId}" tidak ditemukan di config/providers.json.`);
  }
  const provider = {
    ...preset,
    name: options.name || preset.name,
    prefix: options.prefix || preset.prefix,
    baseUrl: String(options.baseUrl || preset.baseUrl).replace(/\/+$/, ""),
  };
  if (!/^https?:\/\//i.test(provider.baseUrl)) {
    throw new Error(`baseUrl tidak valid: ${provider.baseUrl}`);
  }
  const apiKey = String(options.apiKey || "").trim();
  if (!apiKey) {
    throw new Error(
      `API key ${provider.name} belum ada. Isi ${provider.keyEnv || "API key"} di .env atau pakai --key-file.`,
    );
  }
  const routerUrl =
    options.routerUrl || process.env.routerUrl || "http://127.0.0.1:20128/v1";
  const origin = resolveRouterOrigin(options.router || routerUrl);

  if (options.dryRun) {
    return {
      dryRun: true,
      origin,
      provider,
      node: null,
      nodeCreated: false,
      connection: null,
      connectionCreated: false,
      conflict: false,
    };
  }

  const auth = await resolveAuth({
    origin,
    password: options.password ?? process.env.routerPassword ?? "",
    dataDir: options.dataDir ?? process.env.routerData ?? "",
  });
  const nodeResult = await ensureProviderNode({
    origin,
    headers: auth.headers,
    provider,
  });
  const connResult = await ensureProviderConnection({
    origin,
    headers: auth.headers,
    nodeId: nodeResult.node.id,
    provider,
    apiKey,
  });
  return {
    dryRun: false,
    origin,
    authMode: auth.mode,
    provider,
    node: nodeResult.node,
    nodeCreated: nodeResult.created,
    connection: connResult.connection,
    connectionCreated: connResult.created,
    conflict: Boolean(connResult.conflict),
    conflictMessage: connResult.message || "",
  };
}

function printResult(result) {
  const modelExample = result.provider.defaultModel
    ? `${result.provider.prefix}/${result.provider.defaultModel}`
    : `${result.provider.prefix}/<model>`;
  if (result.dryRun) {
    console.log(`[dry-run] 9Router : ${result.origin}`);
    console.log(`[dry-run] Provider: ${result.provider.name} (prefix ${result.provider.prefix})`);
    console.log(`[dry-run] Base URL: ${result.provider.baseUrl}`);
    console.log(`[dry-run] Model   : ${modelExample}`);
    return;
  }
  console.log(`9Router : ${result.origin}`);
  console.log(
    `Auth     : ${result.authMode === "cli-token" ? "CLI token lokal" : "password dashboard"}`,
  );
  console.log(`Provider : ${result.provider.name} (prefix: ${result.provider.prefix})`);
  console.log(`Node ID  : ${result.node.id}`);
  console.log(`Endpoint : ${result.provider.baseUrl}`);
  console.log(`Node     : ${result.nodeCreated ? "dibuat" : "sudah ada"}`);
  if (result.conflict) {
    console.log(`Koneksi  : BENTROK — ${result.conflictMessage}`);
  } else {
    console.log(`Koneksi  : ${result.connectionCreated ? "dibuat" : "sudah ada"}`);
  }
  console.log(`Model    : ${modelExample}`);
  console.log("");
  console.log("Tes lewat 9Router:");
  console.log(`  curl -s ${result.origin}/v1/models -H "Authorization: Bearer <9router-key>"`);
  console.log("Tes lewat 9r:");
  console.log(
    `  curl -s http://127.0.0.1:3000/api/chat -H "Authorization: Bearer <9r-api-key>" -H "Content-Type: application/json" -d '{"model":"${modelExample}","messages":[{"role":"user","content":"Halo"}]}'`,
  );
}

async function main() {
  loadEnvFile();
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }
  const providers = loadProviders();
  const preset = providers.find((item) => item.id === args.provider);
  if (!preset) {
    throw new Error(`Provider "${args.provider}" tidak ditemukan di config/providers.json.`);
  }

  let apiKey = "";
  if (args.keyFile) {
    const file = args.keyFile.replace(/^~(?=$|\/)/, os.homedir());
    try {
      apiKey = fs.readFileSync(file, "utf8").trim();
    } catch (err) {
      throw new Error(`Gagal membaca key file ${args.keyFile}: ${err.code || err.message}`);
    }
  }
  if (!apiKey) apiKey = String(process.env[preset.keyEnv] || "").trim();

  const result = await runSetup({
    provider: args.provider,
    apiKey,
    password: args.password || process.env.routerPassword || "",
    router: args.router,
    dataDir: args.dataDir || process.env.routerData || "",
    name: args.name,
    prefix: args.prefix,
    baseUrl: args.baseUrl,
    dryRun: args.dryRun,
    providers,
  });
  printResult(result);
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  main().catch((err) => {
    console.error(`Gagal: ${err.message}`);
    process.exit(1);
  });
}
