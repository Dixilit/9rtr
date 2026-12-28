import { AppError } from "./errors.js";

function normalizeModel(item) {
  if (typeof item === "string" && item.trim()) {
    return { id: item.trim(), object: "model", owned_by: "9router" };
  }
  if (!item || typeof item !== "object") return null;
  const id = item.id || item.name || item.model;
  if (!id || typeof id !== "string") return null;
  return { ...item, id };
}

/**
 * Client untuk 9Router (endpoint OpenAI-compatible).
 * API key 9Router hanya hidup di sisi server dan tidak pernah dikembalikan ke client.
 */
export function createRouterClient({ baseUrl, apiKey, timeoutMs = 60_000 } = {}) {
  const root = String(baseUrl || "").trim().replace(/\/+$/, "");
  const key = String(apiKey || "").trim();
  const hasUrl = /^https?:\/\//i.test(root);
  const configured = Boolean(hasUrl && key);

  function assertReady() {
    if (!hasUrl) {
      throw new AppError(
        503,
        "router_not_configured",
        "9Router belum dikonfigurasi: isi routerUrl (contoh http://127.0.0.1:20128/v1).",
      );
    }
    if (!key) {
      throw new AppError(503, "router_not_configured", "9Router API key belum diisi: isi routerKey.");
    }
  }

  async function request(path, init = {}, { timeout = timeoutMs, signal } = {}) {
    assertReady();
    const signals = [AbortSignal.timeout(timeout)];
    if (signal) signals.push(signal);
    const merged = signals.length > 1 ? AbortSignal.any(signals) : signals[0];

    let res;
    try {
      res = await fetch(`${root}${path}`, {
        ...init,
        signal: merged,
        headers: { ...(init.headers || {}), Authorization: `Bearer ${key}` },
      });
    } catch (err) {
      if (signal?.aborted) {
        throw new AppError(499, "client_closed", "Permintaan dibatalkan oleh client.");
      }
      if (err?.name === "TimeoutError" || err?.name === "AbortError") {
        throw new AppError(
          504,
          "router_timeout",
          `9Router tidak merespons dalam ${Math.round(timeout / 1000)} detik.`,
        );
      }
      throw new AppError(
        502,
        "router_unavailable",
        "9Router tidak bisa dihubungi. Pastikan service 9Router berjalan di routerUrl.",
      );
    }
    return res;
  }

  function upstreamError(status, bodyText) {
    const text = String(bodyText || "");
    let message = "";
    if (text.trim().startsWith("<")) {
      message = "halaman error dari 9Router";
    } else {
      try {
        const parsed = JSON.parse(text);
        message = parsed?.error?.message || parsed?.error || parsed?.message || "";
      } catch {
        message = text;
      }
    }
    message = String(message)
      .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 240);
    return new AppError(
      502,
      "router_error",
      `9Router menolak permintaan (HTTP ${status})${message ? `: ${message}` : ""}`,
    );
  }

  async function listModels({ timeout = Math.min(timeoutMs, 15_000) } = {}) {
    const res = await request(
      "/models",
      { method: "GET", headers: { Accept: "application/json" } },
      { timeout },
    );
    const text = await res.text();
    if (!res.ok) throw upstreamError(res.status, text);
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new AppError(502, "router_error", "Respons 9Router bukan JSON yang valid.");
    }
    const source = Array.isArray(json?.data) ? json.data : Array.isArray(json?.models) ? json.models : [];
    return { object: "list", data: source.map(normalizeModel).filter(Boolean) };
  }

  async function chat(body, { signal } = {}) {
    const res = await request(
      "/chat/completions",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(body),
      },
      { signal },
    );
    const text = await res.text();
    if (!res.ok) throw upstreamError(res.status, text);
    try {
      return JSON.parse(text);
    } catch {
      throw new AppError(502, "router_error", "Respons 9Router bukan JSON yang valid.");
    }
  }

  async function chatStream(body, { signal } = {}) {
    const res = await request(
      "/chat/completions",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify(body),
      },
      { signal },
    );
    if (!res.ok) {
      const text = await res.text();
      throw upstreamError(res.status, text);
    }
    return res;
  }

  return { configured, listModels, chat, chatStream };
}
