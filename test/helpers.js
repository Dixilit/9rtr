import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";

export function makeTempDir(prefix = "9r-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

const defaultAdminPassword = "test-admin-password";
const defaultRouterKey = "router-secret-key";

function makeConfig(envOverrides = {}, tempDir = makeTempDir()) {
  return loadConfig({
    nodeEnv: "test",
    port: "0",
    host: "127.0.0.1",
    baseUrl: "http://127.0.0.1:3000",
    databasePath: path.join(tempDir, "data", "9r.sqlite"),
    logDir: path.join(tempDir, "logs"),
    logLevel: "silent",
    sessionSecret: "s".repeat(64),
    apiSecret: "a".repeat(64),
    adminPassword: defaultAdminPassword,
    routerUrl: "http://127.0.0.1:20128/v1",
    routerKey: defaultRouterKey,
    rateMax: "1000",
    rateWindow: "60000",
    aiTimeout: "5000",
    trustProxy: "false",
    ...envOverrides,
  });
}

export async function startTestApp(envOverrides = {}) {
  const tempDir = makeTempDir();
  const config = makeConfig(envOverrides, tempDir);
  const app = createApp(config);
  const address = await app.listen();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return {
    app,
    tempDir,
    baseUrl,
    close: () => app.close({ timeoutMs: 2000 }),
  };
}

export async function loginAdmin(baseUrl, password = defaultAdminPassword) {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password }),
  });
  const rawCookies =
    typeof res.headers.getSetCookie === "function"
      ? res.headers.getSetCookie()
      : [res.headers.get("set-cookie")].filter(Boolean);
  const cookie = rawCookies.map((item) => item.split(";")[0]).join("; ");
  const body = await res.json().catch(() => null);
  return { res, cookie, body };
}

export function jsonRequest(baseUrl, pathname, { method = "GET", body, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  return fetch(`${baseUrl}${pathname}`, init);
}

/** Mock 9Router: OpenAI-compatible API + API admin provider. */
export async function startMockRouter(options = {}) {
  const state = {
    routerKey: options.routerKey || defaultRouterKey,
    password: options.password || "router-pass",
    cliToken: options.cliToken || "",
    models: options.models || [
      "inferway/qwen/qwen4-35b-a3b-uncensored",
      "inferway/deepseek/deepseek-v4.1-uncensored",
      "default-model",
    ],
    requests: [],
    chatBodies: [],
    providerNodes: [],
    providers: [],
    loginAttempts: 0,
    failModels: false,
    failChat: false,
    chatDelayMs: 0,
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const bodyText = Buffer.concat(chunks).toString("utf8");
    let body = null;
    if (bodyText) {
      try {
        body = JSON.parse(bodyText);
      } catch {
        body = null;
      }
    }
    state.requests.push({ method: req.method, path: url.pathname, headers: req.headers, body });

    const send = (status, data, headers = {}) => {
      const payload = JSON.stringify(data);
      res.writeHead(status, {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(payload),
        ...headers,
      });
      res.end(payload);
    };

    // ── OpenAI-compatible API ──
    if (url.pathname === "/v1/models" && req.method === "GET") {
      if (req.headers.authorization !== `Bearer ${state.routerKey}`) {
        return send(401, { error: { message: "Invalid API key" } });
      }
      if (state.failModels) return send(500, { error: { message: "mock models failure" } });
      return send(200, {
        object: "list",
        data: state.models.map((id) => ({ id, object: "model", owned_by: "9router" })),
      });
    }

    if (url.pathname === "/v1/chat/completions" && req.method === "POST") {
      if (req.headers.authorization !== `Bearer ${state.routerKey}`) {
        return send(401, { error: { message: "Invalid API key" } });
      }
      if (state.failChat) return send(500, { error: { message: "mock chat failure" } });
      state.chatBodies.push(body);
      if (state.chatDelayMs) await new Promise((resolve) => setTimeout(resolve, state.chatDelayMs));
      if (body?.stream) {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
        });
        res.write(`data: ${JSON.stringify({ id: "mock", choices: [{ index: 0, delta: { content: "Halo " } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ id: "mock", choices: [{ index: 0, delta: { content: "stream!" } }] })}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }
      return send(200, {
        id: "chatcmpl-mock",
        object: "chat.completion",
        model: body?.model,
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: `Balasan mock untuk ${body?.model}` },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
      });
    }

    // ── Admin API ──
    if (url.pathname === "/api/auth/login" && req.method === "POST") {
      state.loginAttempts += 1;
      if (body?.password !== state.password) return send(401, { error: "Invalid password" });
      return send(200, { success: true }, { "Set-Cookie": "auth_token=mock-cookie; Path=/; HttpOnly" });
    }

    const isAdmin =
      String(req.headers.cookie || "").includes("auth_token=mock-cookie") ||
      (state.cliToken && req.headers["x-9r-cli-token"] === state.cliToken);
    if (url.pathname === "/api/provider-nodes" && req.method === "GET") {
      if (!isAdmin) return send(401, { error: "Unauthorized" });
      return send(200, { nodes: state.providerNodes });
    }
    if (url.pathname === "/api/provider-nodes" && req.method === "POST") {
      if (!isAdmin) return send(401, { error: "Unauthorized" });
      const node = {
        id: `openai-compatible-chat-${state.providerNodes.length + 1}`,
        type: body?.type || "openai-compatible",
        ...body,
      };
      state.providerNodes.push(node);
      return send(201, { node });
    }
    if (url.pathname === "/api/providers" && req.method === "GET") {
      if (!isAdmin) return send(401, { error: "Unauthorized" });
      return send(200, { connections: state.providers });
    }
    if (url.pathname === "/api/providers" && req.method === "POST") {
      if (!isAdmin) return send(401, { error: "Unauthorized" });
      const connection = { id: `conn-${state.providers.length + 1}`, ...body };
      state.providers.push(connection);
      return send(201, { connection });
    }

    return send(404, { error: "Not found" });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;
  return {
    state,
    origin,
    url: `${origin}/v1`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
