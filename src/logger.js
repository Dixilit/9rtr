import fs from "node:fs";
import path from "node:path";

const levelWeight = { info: 20, warn: 30, error: 40, silent: 100 };

const sensitiveKeys = new Set([
  "password",
  "adminPassword",
  "routerPassword",
  "routerKey",
  "inferwayKey",
  "apiKey",
  "authorization",
  "cookie",
  "set-cookie",
  "sessionSecret",
  "apiSecret",
  "key",
  "secret",
  "token",
]);

function redact(value, depth = 0) {
  if (value === null || typeof value !== "object") return value;
  if (depth > 3) return "[object]";
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => redact(item, depth + 1));
  const out = {};
  for (const [key, val] of Object.entries(value)) {
    const lower = key.toLowerCase();
    if (sensitiveKeys.has(key) || sensitiveKeys.has(lower) || /^api[_-]?key$/i.test(key)) {
      out[key] = "[redacted]";
    } else {
      out[key] = redact(val, depth + 1);
    }
  }
  return out;
}

/** Logger JSON-line ke stdout + file dengan rotasi ukuran (hemat disk di VPS 1 GB). */
export function createLogger(config) {
  const threshold = levelWeight[config.logLevel] ?? levelWeight.info;
  const logFile = path.join(config.logDir, "app.log");
  let dirReady = false;

  function rotateIfNeeded(nextBytes) {
    const stat = fs.existsSync(logFile) ? fs.statSync(logFile) : null;
    if (!stat || stat.size + nextBytes <= config.logSize) return;

    if (config.logFiles <= 1) {
      fs.unlinkSync(logFile);
      return;
    }
    const oldest = `${logFile}.${config.logFiles - 1}`;
    if (fs.existsSync(oldest)) fs.unlinkSync(oldest);
    for (let i = config.logFiles - 2; i >= 1; i--) {
      const from = `${logFile}.${i}`;
      if (fs.existsSync(from)) fs.renameSync(from, `${logFile}.${i + 1}`);
    }
    fs.renameSync(logFile, `${logFile}.1`);
  }

  function write(level, msg, fields = {}) {
    if ((levelWeight[level] ?? levelWeight.info) < threshold) return;
    const entry = { ...redact(fields), time: new Date().toISOString(), level, msg };
    const line = `${JSON.stringify(entry)}\n`;
    try {
      process.stdout.write(line);
    } catch {
      /* stdout closed */
    }
    try {
      if (!dirReady) {
        fs.mkdirSync(config.logDir, { recursive: true });
        dirReady = true;
      }
      rotateIfNeeded(Buffer.byteLength(line));
      fs.appendFileSync(logFile, line);
    } catch {
      /* jangan pernah gagal hanya karena log */
    }
  }

  return {
    info: (msg, fields) => write("info", msg, fields),
    warn: (msg, fields) => write("warn", msg, fields),
    error: (msg, fields) => write("error", msg, fields),
  };
}
