import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createLimiter } from "./ratelimit.js";
import { createLogger } from "./logger.js";
import { openDatabase } from "./db.js";
import { AppError, toErrorResponse } from "./errors.js";
import {
  sendJson,
  readJson,
  parseCookies,
  getClientIp,
  setBaseHeaders,
  applyCors,
} from "./http.js";
import { createKey, verifyKey, listKeys, revokeKey, countKeys } from "./keys.js";
import { createRequestStore } from "./requests.js";
import {
  createSession,
  verifySession,
  verifyAdminPassword,
  buildSessionCookie,
  buildClearCookie,
  cookieName,
} from "./auth.js";
import { createRouterClient } from "./nine-router.js";
import { loadProviders, publicProvider } from "./providers.js";
import { validateKeyName, validateKeyId, validateChatRequest, validateLimit } from "./validate.js";
import { buildOpenApi } from "./openapi.js";

const publicDir = fileURLToPath(new URL("../public", import.meta.url));

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".ico": "image/x-icon",
  ".png": "image/png",
};

const appCsp =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
  "connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; " +
  "frame-ancestors 'none'; form-action 'self'";

const docsCsp =
  "default-src 'self'; script-src 'self' https://cdn.jsdelivr.net; " +
  "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; " +
  "img-src 'self' data: https://cdn.jsdelivr.net; font-src 'self' https://cdn.jsdelivr.net; " +
  "connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

function compilePattern(pattern) {
  const paramNames = [];
  const source = pattern.replace(/:[A-Za-z0-9_]+/g, (part) => {
    paramNames.push(part.slice(1));
    return "([^/]+)";
  });
  return { regex: new RegExp(`^${source}$`), paramNames };
}

function databaseSize(file) {
  let total = 0;
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      total += fs.statSync(`${file}${suffix}`).size;
    } catch {
      /* file belum ada */
    }
  }
  return total;
}

export function createApp(config) {
  const logger = createLogger(config);
  const db = openDatabase(config.databasePath);
  const router = createRouterClient({
    baseUrl: config.routerUrl,
    apiKey: config.routerKey,
    timeoutMs: config.aiTimeout,
  });
  const store = createRequestStore(db, { keep: config.usageRows });
  store.prune();
  const providers = loadProviders();
  const openapi = buildOpenApi(config, providers);
  const apiLimiter = createLimiter({ max: config.rateMax, windowMs: config.rateWindow });
  const publicLimiter = createLimiter({ max: 120, windowMs: 60_000 });
  const loginLimiter = createLimiter({ max: 10, windowMs: 10 * 60 * 1000 });
  const startedAt = Date.now();

  // ── helpers: auth, limit, static ─────────────────────────

  function getSession(ctx) {
    const cookies = parseCookies(ctx.req);
    const token = cookies[cookieName];
    if (!token) return null;
    return verifySession(config, token);
  }

  function requestOrigin(req) {
    const host = String(req.headers.host || "").trim();
    if (!host) return "";
    const proto = String(
      req.headers["x-forwarded-proto"] || (req.socket?.encrypted ? "https" : "http"),
    )
      .split(",")[0]
      .trim();
    return `${proto}://${host}`;
  }

  function assertOrigin(ctx) {
    const origin = ctx.req.headers.origin;
    if (!origin) return;
    let baseOrigin = "";
    try {
      baseOrigin = new URL(config.baseUrl).origin;
    } catch {
      /* abaikan */
    }
    if (
      origin === baseOrigin ||
      origin === requestOrigin(ctx.req) ||
      config.corsOrigins.includes(origin)
    ) {
      return;
    }
    throw new AppError(403, "forbidden_origin", "Origin permintaan tidak diizinkan.");
  }

  function requireAdmin(ctx) {
    const session = getSession(ctx);
    if (!session) throw new AppError(401, "unauthorized", "Login admin diperlukan.");
    ctx.actor = "admin";
    if (!["GET", "HEAD"].includes(ctx.method)) assertOrigin(ctx);
    return session;
  }

  function extractKey(req) {
    const header = String(req.headers.authorization || "");
    if (/^bearer\s+/i.test(header)) return header.replace(/^bearer\s+/i, "").trim();
    const alt = req.headers["x-api-key"];
    if (typeof alt === "string" && alt.trim()) return alt.trim();
    return "";
  }

  function requireActor(ctx) {
    const rawKey = extractKey(ctx.req);
    if (rawKey) {
      const row = verifyKey(db, rawKey, new Date(), config.apiSecret);
      if (!row) {
        throw new AppError(401, "invalid_api_key", "API key tidak valid atau sudah dicabut.");
      }
      ctx.keyId = row.id;
      ctx.actor = `key:${row.id}`;
      return { type: "key", key: row };
    }
    const session = getSession(ctx);
    if (session) {
      ctx.actor = "admin";
      return { type: "admin", session };
    }
    throw new AppError(
      401,
      "unauthorized",
      "API key (Authorization: Bearer 9r_...) atau sesi admin diperlukan.",
    );
  }

  function limitRequest(ctx) {
    const limitKey = ctx.keyId ? `key:${ctx.keyId}` : `admin:${ctx.ip}`;
    const result = apiLimiter.hit(limitKey);
    ctx.res.setHeader("X-RateLimit-Limit", String(result.limit));
    ctx.res.setHeader("X-RateLimit-Remaining", String(result.remaining));
    ctx.res.setHeader("X-RateLimit-Reset", String(Math.ceil(result.resetAt / 1000)));
    if (!result.allowed) {
      ctx.res.setHeader("Retry-After", String(result.retryAfter));
      throw new AppError(
        429,
        "rate_limited",
        `Terlalu banyak request. Coba lagi dalam ${result.retryAfter} detik.`,
      );
    }
    return result;
  }

  function serveStatic(ctx, name, { csp } = {}) {
    const clean = String(name || "");
    if (!clean || clean.includes("..") || clean.includes("/") || clean.includes("\\")) {
      throw new AppError(404, "not_found", "File tidak ditemukan.");
    }
    let data;
    try {
      data = fs.readFileSync(path.join(publicDir, clean));
    } catch {
      throw new AppError(404, "not_found", "File tidak ditemukan.");
    }
    const headers = {
      "Content-Type": mimeTypes[path.extname(clean).toLowerCase()] || "application/octet-stream",
      "Content-Length": data.length,
      "Cache-Control": clean.endsWith(".html") ? "no-cache" : "public, max-age=300",
    };
    if (csp) headers["Content-Security-Policy"] = csp;
    ctx.res.writeHead(200, headers);
    ctx.res.end(data);
  }

  // ── handlers ─────────────────────────────────────────────

  function handleHealth(ctx) {
    const limit = publicLimiter.hit(ctx.ip);
    if (!limit.allowed) {
      ctx.res.setHeader("Retry-After", String(limit.retryAfter));
      throw new AppError(
        429,
        "rate_limited",
        `Terlalu banyak request. Coba lagi dalam ${limit.retryAfter} detik.`,
      );
    }
    let dbOk = true;
    try {
      db.prepare("SELECT 1 AS ok").get();
    } catch {
      dbOk = false;
    }
    sendJson(ctx.res, dbOk ? 200 : 503, {
      status: dbOk ? "ok" : "degraded",
      name: config.name,
      version: config.version,
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      time: new Date().toISOString(),
      db: dbOk ? "ok" : "error",
      router: { configured: Boolean(router.configured) },
    });
  }

  async function handleLogin(ctx) {
    const limit = loginLimiter.hit(ctx.ip);
    if (!limit.allowed) {
      ctx.res.setHeader("Retry-After", String(limit.retryAfter));
      throw new AppError(
        429,
        "rate_limited",
        `Terlalu banyak percobaan login. Coba lagi dalam ${limit.retryAfter} detik.`,
      );
    }
    const body = await readJson(ctx.req, { maxBytes: 16 * 1024 });
    const password = typeof body?.password === "string" ? body.password : "";
    if (!password || password.length > 200) {
      throw new AppError(400, "bad_request", "password wajib diisi.");
    }
    if (!verifyAdminPassword(config, password)) {
      logger.warn("login_failed", { ip: ctx.ip });
      throw new AppError(401, "invalid_credentials", "Password salah.");
    }
    loginLimiter.reset(ctx.ip);
    const session = createSession(config);
    ctx.res.setHeader("Set-Cookie", buildSessionCookie(config, session.token, session.maxAgeSec));
    logger.info("login_ok", { ip: ctx.ip });
    sendJson(ctx.res, 200, {
      ok: true,
      expiresAt: new Date(session.expiresAt).toISOString(),
    });
  }

  function handleLogout(ctx) {
    ctx.res.setHeader("Set-Cookie", buildClearCookie(config));
    sendJson(ctx.res, 200, { ok: true });
  }

  function handleSession(ctx) {
    const session = getSession(ctx);
    sendJson(ctx.res, 200, {
      authenticated: Boolean(session),
      expiresAt: session ? new Date(session.exp * 1000).toISOString() : null,
    });
  }

  function handleListKeys(ctx) {
    requireAdmin(ctx);
    sendJson(ctx.res, 200, { keys: listKeys(db) });
  }

  async function handleCreateKey(ctx) {
    requireAdmin(ctx);
    const body = await readJson(ctx.req, { maxBytes: 16 * 1024 });
    const name = validateKeyName(body?.name);
    const created = createKey(db, name, new Date(), config.apiSecret);
    logger.info("key_created", { id: created.id, name: created.name, prefix: created.prefix });
    sendJson(ctx.res, 201, created);
  }

  function handleRevokeKey(ctx) {
    requireAdmin(ctx);
    const id = validateKeyId(ctx.params.id);
    const revoked = revokeKey(db, id);
    if (!revoked) throw new AppError(404, "key_not_found", "API key tidak ditemukan.");
    logger.info("key_revoked", { id: revoked.id });
    sendJson(ctx.res, 200, { ok: true, ...revoked });
  }

  async function handleModels(ctx) {
    requireActor(ctx);
    limitRequest(ctx);
    const result = await router.listModels();
    sendJson(ctx.res, 200, result);
  }

  async function handleChat(ctx) {
    requireActor(ctx);
    limitRequest(ctx);
    const body = await readJson(ctx.req, { maxBytes: config.bodyMax });
    const chatBody = validateChatRequest(body);
    ctx.model = chatBody.model;

    if (chatBody.stream) {
      const controller = new AbortController();
      const onClose = () => {
        if (!ctx.res.writableFinished) controller.abort();
      };
      ctx.res.on("close", onClose);
      try {
        const upstream = await router.chatStream(chatBody, { signal: controller.signal });
        const contentType = upstream.headers.get("content-type") || "text/event-stream; charset=utf-8";
        ctx.res.writeHead(200, {
          "Content-Type": contentType,
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        });
        if (!upstream.body) {
          ctx.res.end();
          return;
        }
        const reader = upstream.body.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (ctx.res.writableEnded) {
              await reader.cancel().catch(() => {});
              break;
            }
            if (!ctx.res.write(Buffer.from(value))) {
              await new Promise((resolve) => ctx.res.once("drain", resolve));
            }
          }
        } finally {
          ctx.res.end();
        }
      } finally {
        ctx.res.off("close", onClose);
      }
      return;
    }

    const result = await router.chat(chatBody);
    const usage = result?.usage || {};
    ctx.promptTokens = Number.isFinite(usage.prompt_tokens) ? usage.prompt_tokens : null;
    ctx.completionTokens = Number.isFinite(usage.completion_tokens) ? usage.completion_tokens : null;
    ctx.totalTokens = Number.isFinite(usage.total_tokens) ? usage.total_tokens : null;
    sendJson(ctx.res, 200, result);
  }

  async function handleStats(ctx) {
    requireAdmin(ctx);
    const mem = process.memoryUsage();
    const keyCount = countKeys(db);
    const routerInfo = {
      configured: Boolean(router.configured),
      reachable: false,
      latencyMs: null,
      modelCount: null,
      error: null,
    };
    if (router.configured) {
      const t0 = Date.now();
      try {
        const models = await router.listModels({ timeout: 3000 });
        routerInfo.reachable = true;
        routerInfo.latencyMs = Date.now() - t0;
        routerInfo.modelCount = models.data.length;
      } catch (err) {
        routerInfo.latencyMs = Date.now() - t0;
        routerInfo.error = err instanceof AppError ? err.message : "9Router tidak bisa dihubungi.";
      }
    }
    let disk = null;
    try {
      const stat = fs.statfsSync(path.dirname(path.resolve(config.databasePath)));
      disk = {
        freeBytes: Number(stat.bavail) * Number(stat.bsize),
        totalBytes: Number(stat.blocks) * Number(stat.bsize),
      };
    } catch {
      /* statfs tidak tersedia */
    }
    sendJson(ctx.res, 200, {
      name: config.name,
      version: config.version,
      node: process.version,
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      memory: { rss: mem.rss, heapUsed: mem.heapUsed, heapTotal: mem.heapTotal },
      database: {
        sizeBytes: databaseSize(config.databasePath),
        keys: keyCount.total,
        activeKeys: keyCount.active,
        requests: store.count(),
      },
      disk,
      router: routerInfo,
      limits: {
        rateMax: config.rateMax,
        rateWindowMs: config.rateWindow,
        aiTimeoutMs: config.aiTimeout,
        bodyMaxBytes: config.bodyMax,
      },
      providers: providers.map(publicProvider),
    });
  }

  function handleUsage(ctx) {
    requireAdmin(ctx);
    const limit = validateLimit(ctx.url.searchParams.get("limit"), 20, 100);
    sendJson(ctx.res, 200, { items: store.list(limit), total: store.count() });
  }

  function handleProviders(ctx) {
    requireAdmin(ctx);
    sendJson(ctx.res, 200, { providers: providers.map(publicProvider) });
  }

  // ── routing ──────────────────────────────────────────────

  const routeDefs = [
    ["GET", "/openapi.json", (ctx) => sendJson(ctx.res, 200, openapi)],
    ["GET", "/health", handleHealth],
    ["POST", "/api/auth/login", handleLogin],
    ["POST", "/api/auth/logout", handleLogout],
    ["GET", "/api/auth/session", handleSession],
    ["GET", "/api/keys", handleListKeys],
    ["POST", "/api/keys", handleCreateKey],
    ["DELETE", "/api/keys/:id", handleRevokeKey],
    ["GET", "/api/models", handleModels],
    ["POST", "/api/chat", handleChat],
    ["GET", "/api/stats", handleStats],
    ["GET", "/api/usage", handleUsage],
    ["GET", "/api/providers", handleProviders],
  ];

  const routes = routeDefs.map(([method, pattern, handler]) => ({
    method,
    handler,
    ...compilePattern(pattern),
  }));

  async function dispatch(ctx) {
    const { method, pathname } = ctx;
    if (method === "GET" && pathname === "/") {
      return serveStatic(ctx, "index.html", { csp: appCsp });
    }
    if (method === "GET" && (pathname === "/docs" || pathname === "/docs/")) {
      return serveStatic(ctx, "docs.html", { csp: docsCsp });
    }
    if (method === "GET" && ["/app.js", "/styles.css", "/favicon.svg", "/docs.js"].includes(pathname)) {
      return serveStatic(ctx, pathname.slice(1));
    }

    const allowed = [];
    for (const route of routes) {
      const match = route.regex.exec(pathname);
      if (!match) continue;
      if (route.method !== method) {
        allowed.push(route.method);
        continue;
      }
      route.paramNames.forEach((name, index) => {
        let value = match[index + 1];
        try {
          value = decodeURIComponent(value);
        } catch {
          /* biarkan nilai mentah */
        }
        ctx.params[name] = value;
      });
      return route.handler(ctx);
    }
    if (allowed.length) {
      ctx.res.setHeader("Allow", [...new Set(allowed)].join(", "));
      throw new AppError(405, "method_not_allowed", "Method tidak didukung untuk endpoint ini.");
    }
    throw new AppError(404, "not_found", "Endpoint tidak ditemukan.");
  }

  async function handleRequest(req, res) {
    const started = Date.now();
    let parsed;
    try {
      parsed = new URL(req.url || "/", "http://localhost");
    } catch {
      parsed = new URL("http://localhost/");
    }
    const pathname = parsed.pathname || "/";
    const method = req.method || "GET";
    setBaseHeaders(res);
    applyCors(req, res, config.corsOrigins);

    const ctx = {
      req,
      res,
      url: parsed,
      pathname,
      method,
      ip: getClientIp(req, { trustProxy: config.trustProxy }),
      params: {},
      actor: "anon",
      model: null,
      errorCode: null,
      promptTokens: null,
      completionTokens: null,
      totalTokens: null,
    };

    let logged = false;
    const finalizeLog = () => {
      if (logged) return;
      logged = true;
      const status = res.statusCode || 0;
      const latencyMs = Date.now() - started;
      if (!pathname.startsWith("/api/") && status < 400) return;
      logger.info("request", {
        method,
        path: pathname,
        status,
        latencyMs,
        ip: ctx.ip,
        actor: ctx.actor,
        model: ctx.model,
        errorCode: ctx.errorCode,
      });
      if (pathname === "/api/chat" || pathname === "/api/models") {
        try {
          store.add({
            at: new Date().toISOString(),
            method,
            path: pathname,
            status,
            latencyMs,
            actor: ctx.actor,
            model: ctx.model,
            promptTokens: ctx.promptTokens,
            completionTokens: ctx.completionTokens,
            totalTokens: ctx.totalTokens,
            errorCode: ctx.errorCode,
          });
        } catch (err) {
          logger.error("usage_log_failed", { error: err?.message });
        }
      }
    };
    res.on("finish", finalizeLog);
    res.on("close", () => {
      if (!res.writableFinished) {
        if (!ctx.errorCode) ctx.errorCode = "client_closed";
        finalizeLog();
      }
    });

    try {
      if (method === "OPTIONS") {
        res.writeHead(204, { "Content-Length": "0" });
        res.end();
        return;
      }
      await dispatch(ctx);
    } catch (err) {
      const { status, body } = toErrorResponse(err, { logger });
      ctx.errorCode = ctx.errorCode || body.error.code;
      if (res.headersSent) {
        if (!res.writableEnded) res.end();
        return;
      }
      sendJson(res, status, body);
    }
  }

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      logger.error("request_handler_crash", { error: err?.message });
      if (!res.headersSent) {
        try {
          sendJson(res, 500, {
            error: { code: "internal_error", message: "Terjadi kesalahan internal." },
          });
        } catch {
          /* abaikan */
        }
      } else if (!res.writableEnded) {
        try {
          res.end();
        } catch {
          /* abaikan */
        }
      }
    });
  });
  server.requestTimeout = 60_000;
  server.headersTimeout = 15_000;
  server.keepAliveTimeout = 5_000;
  server.maxHeadersCount = 100;
  server.on("clientError", (err, socket) => {
    if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
  });

  async function listen() {
    await new Promise((resolve, reject) => {
      const onError = (err) => {
        server.off("listening", onListening);
        reject(err);
      };
      const onListening = () => {
        server.off("error", onError);
        resolve();
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(config.port, config.host);
    });
    const address = server.address();
    logger.info("server_started", {
      host: address.address,
      port: address.port,
      nodeEnv: config.nodeEnv,
      version: config.version,
      routerConfigured: Boolean(router.configured),
    });
    return address;
  }

  async function close({ timeoutMs = 10_000 } = {}) {
    await new Promise((resolve) => {
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        resolve();
      };
      const timer = setTimeout(() => {
        try {
          server.closeAllConnections?.();
        } catch {
          /* abaikan */
        }
        finish();
      }, timeoutMs);
      timer.unref?.();
      server.close(() => {
        clearTimeout(timer);
        finish();
      });
      try {
        server.closeIdleConnections?.();
      } catch {
        /* abaikan */
      }
    });
    try {
      db.close();
    } catch {
      /* sudah tertutup */
    }
    logger.info("server_stopped", {});
  }

  return { server, logger, db, listen, close };
}
