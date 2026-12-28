import { loadProviders } from "./providers.js";

const errorRef = { $ref: "#/components/schemas/Error" };

function jsonResponse(description, schema, example) {
  const media = { schema };
  if (example !== undefined) media.example = example;
  return { description, content: { "application/json": media } };
}

function errorResponse(description) {
  return jsonResponse(description, errorRef);
}

export function buildOpenApi(config, providers = loadProviders()) {
  const sampleProvider = providers.find((p) => p.defaultModel) || providers[0];
  const modelExample =
    sampleProvider && sampleProvider.defaultModel
      ? `${sampleProvider.prefix}/${sampleProvider.defaultModel}`
      : "inferway/qwen/qwen4-35b-a3b-uncensored";

  return {
    openapi: "3.0.3",
    info: {
      title: "9r API",
      version: config.version,
      description:
        "REST API + web dashboard untuk 9Router (gateway AI OpenAI-compatible). " +
        "API key disimpan sebagai hash scrypt di SQLite, rate limit aktif, dan API key 9Router tidak pernah dikembalikan ke client.",
    },
    servers: [{ url: config.baseUrl }],
    tags: [
      { name: "Health", description: "Status aplikasi" },
      { name: "Auth", description: "Sesi admin dashboard" },
      { name: "Keys", description: "Manajemen API key (butuh sesi admin)" },
      { name: "AI", description: "Proxy OpenAI-compatible lewat 9Router" },
      { name: "Admin", description: "Statistik, riwayat & provider" },
    ],
    paths: {
      "/health": {
        get: {
          tags: ["Health"],
          summary: "Health check",
          description: "Cek aplikasi & database. Tidak butuh autentikasi.",
          security: [],
          responses: {
            200: jsonResponse("Aplikasi sehat", { $ref: "#/components/schemas/Health" }),
            503: errorResponse("Database bermasalah"),
          },
        },
      },
      "/api/auth/login": {
        post: {
          tags: ["Auth"],
          summary: "Login admin dashboard",
          security: [],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/LoginRequest" },
                example: { password: "password-admin-anda" },
              },
            },
          },
          responses: {
            200: jsonResponse("Login berhasil; cookie sesi diset", {
              type: "object",
              properties: {
                ok: { type: "boolean", example: true },
                expiresAt: { type: "string", format: "date-time" },
              },
            }),
            400: errorResponse("Body tidak valid"),
            401: jsonResponse("Password salah", errorRef, {
              error: { code: "invalid_credentials", message: "Password salah." },
            }),
            429: errorResponse("Terlalu banyak percobaan login"),
          },
        },
      },
      "/api/auth/logout": {
        post: {
          tags: ["Auth"],
          summary: "Logout admin dashboard",
          security: [],
          responses: { 200: jsonResponse("Cookie sesi dihapus", { type: "object", properties: { ok: { type: "boolean", example: true } } }) },
        },
      },
      "/api/auth/session": {
        get: {
          tags: ["Auth"],
          summary: "Cek sesi admin",
          security: [],
          responses: {
            200: jsonResponse("Status sesi", {
              type: "object",
              properties: {
                authenticated: { type: "boolean", example: true },
                expiresAt: { type: "string", format: "date-time", nullable: true },
              },
            }),
          },
        },
      },
      "/api/keys": {
        get: {
          tags: ["Keys"],
          summary: "Daftar API key",
          description: "Tidak pernah mengembalikan hash/salt maupun plaintext key.",
          security: [{ cookieAuth: [] }],
          responses: {
            200: jsonResponse("Daftar API key", {
              type: "object",
              properties: { keys: { type: "array", items: { $ref: "#/components/schemas/ApiKey" } } },
            }),
            401: errorResponse("Belum login admin"),
          },
        },
        post: {
          tags: ["Keys"],
          summary: "Buat API key baru",
          description: "Plaintext key hanya dikembalikan sekali di field `key`.",
          security: [{ cookieAuth: [] }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { type: "object", required: ["name"], properties: { name: { type: "string", maxLength: 80, example: "dashboard-lokal" } } },
              },
            },
          },
          responses: {
            201: jsonResponse("API key dibuat", { $ref: "#/components/schemas/ApiKeyCreated" }),
            400: errorResponse("name tidak valid"),
            401: errorResponse("Belum login admin"),
            413: errorResponse("Body terlalu besar"),
          },
        },
      },
      "/api/keys/{id}": {
        delete: {
          tags: ["Keys"],
          summary: "Cabut (revoke) API key",
          security: [{ cookieAuth: [] }],
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            200: jsonResponse("API key dicabut", {
              type: "object",
              properties: {
                ok: { type: "boolean", example: true },
                id: { type: "string" },
                revokedAt: { type: "string", format: "date-time" },
              },
            }),
            401: errorResponse("Belum login admin"),
            404: errorResponse("API key tidak ditemukan"),
          },
        },
      },
      "/api/models": {
        get: {
          tags: ["AI"],
          summary: "Daftar model dari 9Router",
          description:
            "Meneruskan GET {routerUrl}/models ke 9Router. Model provider Inferway tampil dengan prefix `inferway/`.",
          security: [{ bearerAuth: [] }, { apiKeyAuth: [] }, { cookieAuth: [] }],
          responses: {
            200: jsonResponse("Daftar model", { $ref: "#/components/schemas/ModelList" }),
            401: errorResponse("API key / sesi admin diperlukan"),
            429: errorResponse("Rate limit terlampaui"),
            502: errorResponse("9Router error / tidak bisa dihubungi"),
            503: errorResponse("9Router belum dikonfigurasi (routerUrl/routerKey)"),
            504: errorResponse("9Router timeout"),
          },
        },
      },
      "/api/chat": {
        post: {
          tags: ["AI"],
          summary: "Chat completion lewat 9Router",
          description:
            "Meneruskan body tervalidasi ke {routerUrl}/chat/completions. Set `stream: true` untuk respons SSE (text/event-stream).",
          security: [{ bearerAuth: [] }, { apiKeyAuth: [] }, { cookieAuth: [] }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ChatRequest" },
                example: {
                  model: modelExample,
                  messages: [{ role: "user", content: "Halo, jawab singkat." }],
                  temperature: 0.7,
                  max_tokens: 512,
                },
              },
            },
          },
          responses: {
            200: {
              description: "Respons OpenAI-compatible dari 9Router",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/ChatResponse" },
                  example: {
                    id: "chatcmpl-9r",
                    object: "chat.completion",
                    model: modelExample,
                    choices: [
                      {
                        index: 0,
                        message: { role: "assistant", content: "Halo!" },
                        finish_reason: "stop",
                      },
                    ],
                    usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
                  },
                },
                "text/event-stream": {
                  schema: { type: "string" },
                  description: "Server-Sent Events jika `stream: true`.",
                },
              },
            },
            400: errorResponse("Body tidak valid"),
            401: errorResponse("API key / sesi admin diperlukan"),
            413: errorResponse("Body terlalu besar"),
            429: errorResponse("Rate limit terlampaui"),
            502: errorResponse("9Router error / tidak bisa dihubungi"),
            503: errorResponse("9Router belum dikonfigurasi (routerUrl/routerKey)"),
            504: errorResponse("9Router timeout"),
          },
        },
      },
      "/api/stats": {
        get: {
          tags: ["Admin"],
          summary: "Statistik aplikasi & status 9Router",
          security: [{ cookieAuth: [] }],
          responses: {
            200: jsonResponse("Statistik", { $ref: "#/components/schemas/Stats" }),
            401: errorResponse("Belum login admin"),
          },
        },
      },
      "/api/usage": {
        get: {
          tags: ["Admin"],
          summary: "Riwayat request terakhir",
          security: [{ cookieAuth: [] }],
          parameters: [
            { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 100, default: 20 } },
          ],
          responses: {
            200: jsonResponse("Riwayat request", {
              type: "object",
              properties: {
                items: { type: "array", items: { $ref: "#/components/schemas/UsageEntry" } },
                total: { type: "integer" },
              },
            }),
            401: errorResponse("Belum login admin"),
          },
        },
      },
      "/api/providers": {
        get: {
          tags: ["Admin"],
          summary: "Preset provider upstream (didaftarkan ke 9Router)",
          security: [{ cookieAuth: [] }],
          responses: {
            200: jsonResponse("Daftar provider", {
              type: "object",
              properties: { providers: { type: "array", items: { $ref: "#/components/schemas/Provider" } } },
            }),
            401: errorResponse("Belum login admin"),
          },
        },
      },
    },
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          description: "API key 9r: `Authorization: Bearer 9r_...`",
        },
        apiKeyAuth: {
          type: "apiKey",
          in: "header",
          name: "X-API-Key",
          description: "API key 9r di header `X-API-Key`",
        },
        cookieAuth: {
          type: "apiKey",
          in: "cookie",
          name: "9r_session",
          description: "Cookie sesi admin (didapat dari POST /api/auth/login)",
        },
      },
      schemas: {
        Error: {
          type: "object",
          required: ["error"],
          properties: {
            error: {
              type: "object",
              required: ["code", "message"],
              properties: {
                code: { type: "string", example: "bad_request" },
                message: { type: "string", example: "Body harus objek JSON." },
                details: {},
              },
            },
          },
        },
        Health: {
          type: "object",
          properties: {
            status: { type: "string", example: "ok" },
            name: { type: "string", example: "9r" },
            version: { type: "string", example: config.version },
            uptimeSec: { type: "integer", example: 42 },
            time: { type: "string", format: "date-time" },
            db: { type: "string", example: "ok" },
            router: {
              type: "object",
              properties: { configured: { type: "boolean", example: true } },
            },
          },
        },
        LoginRequest: {
          type: "object",
          required: ["password"],
          properties: { password: { type: "string", format: "password" } },
        },
        ApiKey: {
          type: "object",
          properties: {
            id: { type: "string", format: "uuid" },
            name: { type: "string", example: "dashboard-lokal" },
            prefix: { type: "string", example: "9r_AbCdEfGh" },
            createdAt: { type: "string", format: "date-time" },
            lastUsedAt: { type: "string", format: "date-time", nullable: true },
            revokedAt: { type: "string", format: "date-time", nullable: true },
            useCount: { type: "integer", example: 12 },
            active: { type: "boolean", example: true },
          },
        },
        ApiKeyCreated: {
          allOf: [
            { $ref: "#/components/schemas/ApiKey" },
            {
              type: "object",
              properties: {
                key: {
                  type: "string",
                  description: "Plaintext API key — hanya ditampilkan sekali.",
                  example: "9r_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
                },
              },
            },
          ],
        },
        ChatRequest: {
          type: "object",
          required: ["model", "messages"],
          properties: {
            model: {
              type: "string",
              description: "Nama model 9Router, contoh: inferway/qwen/qwen4-35b-a3b-uncensored",
              example: modelExample,
            },
            messages: {
              type: "array",
              minItems: 1,
              maxItems: 100,
              items: {
                type: "object",
                required: ["role", "content"],
                properties: {
                  role: { type: "string", enum: ["system", "user", "assistant", "tool"] },
                  content: {
                    oneOf: [
                      { type: "string" },
                      { type: "array", items: { type: "object", additionalProperties: true } },
                    ],
                  },
                  name: { type: "string" },
                  tool_call_id: { type: "string" },
                },
              },
            },
            temperature: { type: "number", minimum: 0, maximum: 2 },
            top_p: { type: "number", minimum: 0, maximum: 1 },
            max_tokens: { type: "integer", minimum: 1, maximum: 200000 },
            stream: { type: "boolean", default: false },
          },
        },
        ChatResponse: {
          type: "object",
          description: "Respons OpenAI-compatible apa adanya dari 9Router.",
          additionalProperties: true,
        },
        ModelList: {
          type: "object",
          properties: {
            object: { type: "string", example: "list" },
            data: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  id: { type: "string", example: modelExample },
                  object: { type: "string", example: "model" },
                  owned_by: { type: "string", example: "9router" },
                },
                additionalProperties: true,
              },
            },
          },
        },
        Stats: {
          type: "object",
          properties: {
            name: { type: "string", example: "9r" },
            version: { type: "string" },
            node: { type: "string" },
            uptimeSec: { type: "integer" },
            memory: {
              type: "object",
              properties: {
                rss: { type: "integer" },
                heapUsed: { type: "integer" },
                heapTotal: { type: "integer" },
              },
            },
            database: {
              type: "object",
              properties: {
                sizeBytes: { type: "integer" },
                keys: { type: "integer" },
                activeKeys: { type: "integer" },
                requests: { type: "integer" },
              },
            },
            disk: {
              type: "object",
              nullable: true,
              properties: { freeBytes: { type: "integer" }, totalBytes: { type: "integer" } },
            },
            router: {
              type: "object",
              properties: {
                configured: { type: "boolean" },
                reachable: { type: "boolean" },
                latencyMs: { type: "integer", nullable: true },
                modelCount: { type: "integer", nullable: true },
                error: { type: "string", nullable: true },
              },
            },
            limits: {
              type: "object",
              properties: {
                rateMax: { type: "integer" },
                rateWindowMs: { type: "integer" },
                aiTimeoutMs: { type: "integer" },
                bodyMaxBytes: { type: "integer" },
              },
            },
            providers: { type: "array", items: { $ref: "#/components/schemas/Provider" } },
          },
        },
        UsageEntry: {
          type: "object",
          properties: {
            id: { type: "integer" },
            at: { type: "string", format: "date-time" },
            method: { type: "string" },
            path: { type: "string" },
            status: { type: "integer" },
            latencyMs: { type: "integer" },
            actor: { type: "string", nullable: true },
            model: { type: "string", nullable: true },
            promptTokens: { type: "integer", nullable: true },
            completionTokens: { type: "integer", nullable: true },
            totalTokens: { type: "integer", nullable: true },
            errorCode: { type: "string", nullable: true },
          },
        },
        Provider: {
          type: "object",
          properties: {
            id: { type: "string", example: "inferway" },
            name: { type: "string", example: "Inferway" },
            prefix: { type: "string", example: "inferway" },
            apiType: { type: "string", example: "chat" },
            baseUrl: { type: "string", example: "https://api.inferway.ai/v1" },
            keyEnv: { type: "string", example: "inferwayKey" },
            defaultModel: { type: "string", example: "qwen/qwen4-35b-a3b-uncensored" },
            modelExample: { type: "string", example: "inferway/qwen/qwen4-35b-a3b-uncensored" },
          },
        },
      },
    },
  };
}
