import crypto from "node:crypto";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const packagePath = fileURLToPath(new URL("../package.json", import.meta.url));
const packageJson = JSON.parse(fs.readFileSync(packagePath, "utf8"));

const appVersion = packageJson.version;
const validLevels = new Set(["info", "warn", "error", "silent"]);

/** Muat file .env kalau ada (tanpa dependency dotenv). */
export function loadEnvFile(file = ".env") {
  if (!fs.existsSync(file)) return false;
  process.loadEnvFile(file);
  return true;
}

function toInt(value, fallback, min, max) {
  if (value === undefined || value === null || value === "") return fallback;
  const num = Number(value);
  if (!Number.isInteger(num) || num < min || num > max) return fallback;
  return num;
}

function toBool(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(String(value).toLowerCase());
}

function toList(value) {
  return String(value || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function normalizeUrl(value, fallback) {
  const raw = String(value || fallback || "")
    .trim()
    .replace(/\/+$/, "");
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`URL tidak valid: ${raw}`);
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error(`URL harus http/https: ${raw}`);
  }
  return raw;
}

function validateConfig(config) {
  const problems = [];
  if (config.isProd) {
    if (!config.sessionSecret || config.sessionSecret.length < 32) {
      problems.push("sessionSecret (min 32 karakter)");
    }
    if (!config.apiSecret || config.apiSecret.length < 32) {
      problems.push("apiSecret (min 32 karakter)");
    }
    if (!config.adminPassword || config.adminPassword.length < 8) {
      problems.push("adminPassword (min 8 karakter)");
    }
  }
  if (problems.length) {
    throw new Error(
      `Konfigurasi production belum lengkap: ${problems.join(", ")}. Isi di .env (lihat .env.example).`,
    );
  }
}

export function loadConfig(env = process.env) {
  const nodeEnv = String(env.nodeEnv || "development").trim() || "development";
  const isProd = nodeEnv === "production";
  const port = toInt(env.port, 3000, 0, 65535);
  const host = String(env.host || "127.0.0.1").trim() || "127.0.0.1";
  const baseUrl = normalizeUrl(env.baseUrl, `http://${host}:${port || 3000}`);
  const databasePath = String(env.databasePath || "./data/9r.sqlite").trim();
  const logDir = String(env.logDir || "./logs").trim();
  const logLevel = validLevels.has(env.logLevel) ? env.logLevel : "info";
  const logSize = toInt(env.logSize, 5 * 1024 * 1024, 64 * 1024, 100 * 1024 * 1024);
  const logFiles = toInt(env.logFiles, 3, 1, 20);
  const usageRows = toInt(env.usageRows, 2000, 100, 100000);
  const corsOrigins = toList(env.corsOrigin);
  if (corsOrigins.includes("*")) {
    throw new Error("corsOrigin tidak boleh wildcard (*). Isi origin eksplisit.");
  }
  const bodyMax = toInt(env.bodyMax, 1024 * 1024, 1024, 10 * 1024 * 1024);
  const rateMax = toInt(env.rateMax, 60, 1, 100000);
  const rateWindow = toInt(env.rateWindow, 60_000, 1000, 24 * 60 * 60 * 1000);
  const aiTimeout = toInt(env.aiTimeout, 60_000, 1000, 10 * 60 * 1000);
  const trustProxy = toBool(env.trustProxy, false);
  const routerUrl = normalizeUrl(env.routerUrl, "http://127.0.0.1:20128/v1");
  const routerKey = String(env.routerKey || "").trim();

  const randomSecret = () => crypto.randomBytes(32).toString("hex");
  const sessionSecret = String(env.sessionSecret || (isProd ? "" : randomSecret())).trim();
  const apiSecret = String(env.apiSecret || (isProd ? "" : randomSecret())).trim();
  const adminPassword = String(env.adminPassword || (isProd ? "" : "admin")).trim();

  const config = {
    name: "9r",
    version: appVersion,
    nodeEnv,
    isProd,
    port,
    host,
    baseUrl,
    databasePath,
    logDir,
    logLevel,
    logSize,
    logFiles,
    usageRows,
    corsOrigins,
    trustProxy,
    bodyMax,
    rateMax,
    rateWindow,
    aiTimeout,
    sessionSecret,
    apiSecret,
    adminPassword,
    routerUrl,
    routerKey,
  };

  validateConfig(config);
  return config;
}
