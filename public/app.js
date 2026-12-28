(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const state = { models: [], statsTimer: null };

  // ── utilitas ─────────────────────────────────────────────

  async function request(path, options = {}) {
    const init = { credentials: "same-origin", ...options };
    if (init.body && typeof init.body !== "string") {
      init.headers = { "Content-Type": "application/json", ...(init.headers || {}) };
      init.body = JSON.stringify(init.body);
    }
    let res;
    try {
      res = await fetch(path, init);
    } catch {
      throw new Error("Tidak bisa terhubung ke server.");
    }
    const text = await res.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    if (!res.ok) {
      if (res.status === 401 && !path.startsWith("/api/auth/")) {
        showLogin();
      }
      throw new Error(data?.error?.message || `HTTP ${res.status}`);
    }
    return data;
  }

  function formatBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n < 0) return "—";
    if (n < 1024) return `${n} B`;
    const units = ["KB", "MB", "GB", "TB"];
    let value = n / 1024;
    let idx = 0;
    while (value >= 1024 && idx < units.length - 1) {
      value /= 1024;
      idx += 1;
    }
    return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[idx]}`;
  }

  function formatDuration(seconds) {
    const s = Math.max(0, Math.floor(Number(seconds) || 0));
    if (s < 60) return `${s} dtk`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m} mnt`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h} jam ${m % 60} mnt`;
    return `${Math.floor(h / 24)} hari ${h % 24} jam`;
  }

  function formatTime(iso) {
    if (!iso) return "—";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return String(iso);
    return date.toLocaleString("id-ID", { dateStyle: "short", timeStyle: "medium" });
  }

  function makeCell(text, className) {
    const td = document.createElement("td");
    if (className) td.className = className;
    td.textContent = text ?? "—";
    return td;
  }

  function setText(id, text) {
    const el = $(id);
    if (el) el.textContent = text;
  }

  function clearError(id) {
    setText(id, "");
  }

  function showError(id, err) {
    setText(id, err?.message || String(err));
  }

  // ── view: login / app ────────────────────────────────────

  function showLogin() {
    $("loginView").classList.remove("hidden");
    $("appView").classList.add("hidden");
    $("logoutBtn").classList.add("hidden");
    if (state.statsTimer) {
      clearInterval(state.statsTimer);
      state.statsTimer = null;
    }
    $("loginPassword").focus();
  }

  function showApp() {
    $("loginView").classList.add("hidden");
    $("appView").classList.remove("hidden");
    $("logoutBtn").classList.remove("hidden");
    refreshAll();
    if (state.statsTimer) clearInterval(state.statsTimer);
    state.statsTimer = setInterval(() => {
      refreshStats().catch(() => {});
    }, 30000);
  }

  async function refreshAll() {
    await Promise.allSettled([
      refreshStats(),
      refreshKeys(),
      loadModels(),
      refreshUsage(),
      refreshProviders(),
    ]);
  }

  async function onLogin(ev) {
    ev.preventDefault();
    clearError("loginError");
    const password = $("loginPassword").value;
    if (!password) return;
    try {
      await request("/api/auth/login", { method: "POST", body: { password } });
      $("loginPassword").value = "";
      showApp();
    } catch (err) {
      showError("loginError", err);
    }
  }

  async function onLogout() {
    try {
      await request("/api/auth/logout", { method: "POST" });
    } catch {
      /* tetap tampilkan login */
    }
    showLogin();
  }

  // ── stats ────────────────────────────────────────────────

  async function refreshStats() {
    const data = await request("/api/stats");
    setText("statUptime", formatDuration(data.uptimeSec));
    setText("statVersion", `9r v${data.version} · Node ${data.node || ""}`);

    const routerEl = $("statRouter");
    const routerSub = $("statRouterSub");
    routerEl.classList.remove("ok", "warn", "bad");
    if (!data.router?.configured) {
      routerEl.textContent = "Belum diset";
      routerEl.classList.add("warn");
      routerSub.textContent = "Isi routerUrl & routerKey di .env";
    } else if (data.router.reachable) {
      routerEl.textContent = "Online";
      routerEl.classList.add("ok");
      routerSub.textContent = `${data.router.modelCount ?? 0} model · ${data.router.latencyMs} ms`;
    } else {
      routerEl.textContent = "Offline";
      routerEl.classList.add("bad");
      routerSub.textContent = data.router.error || "Tidak bisa dihubungi";
    }

    setText("statKeys", String(data.database?.activeKeys ?? 0));
    setText("statKeysSub", `${data.database?.keys ?? 0} total key`);
    setText("statRequests", String(data.database?.requests ?? 0));
    setText("statDb", `DB ${formatBytes(data.database?.sizeBytes)}`);
    setText("statMemory", formatBytes(data.memory?.rss));
    if (data.disk) {
      setText("statDisk", formatBytes(data.disk.freeBytes));
      $("statDisk").title = `Total ${formatBytes(data.disk.totalBytes)}`;
    } else {
      setText("statDisk", "—");
    }
  }

  // ── API keys ─────────────────────────────────────────────

  async function refreshKeys() {
    clearError("keysError");
    try {
      const data = await request("/api/keys");
      const tbody = $("keysBody");
      tbody.replaceChildren();
      const keys = data.keys || [];
      if (!keys.length) {
        const tr = document.createElement("tr");
        const td = makeCell("Belum ada API key. Buat satu di atas.", "empty");
        td.colSpan = 7;
        tr.append(td);
        tbody.append(tr);
        return;
      }
      for (const item of keys) {
        const tr = document.createElement("tr");
        tr.append(makeCell(item.name));
        const prefixTd = document.createElement("td");
        const code = document.createElement("code");
        code.textContent = `${item.prefix}…`;
        prefixTd.append(code);
        tr.append(prefixTd);
        tr.append(makeCell(formatTime(item.createdAt)));
        tr.append(makeCell(item.lastUsedAt ? formatTime(item.lastUsedAt) : "—"));
        tr.append(makeCell(String(item.useCount ?? 0)));

        const statusTd = document.createElement("td");
        const badge = document.createElement("span");
        badge.className = `badge ${item.active ? "ok" : "bad"}`;
        badge.textContent = item.active ? "Aktif" : "Dicabut";
        statusTd.append(badge);
        tr.append(statusTd);

        const actionTd = document.createElement("td");
        if (item.active) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "btn small danger";
          btn.textContent = "Revoke";
          btn.addEventListener("click", () => revokeKey(item.id, item.name));
          actionTd.append(btn);
        }
        tr.append(actionTd);
        tbody.append(tr);
      }
    } catch (err) {
      showError("keysError", err);
    }
  }

  async function revokeKey(id, name) {
    if (!window.confirm(`Cabut API key "${name}"?`)) return;
    clearError("keysError");
    try {
      await request(`/api/keys/${encodeURIComponent(id)}`, { method: "DELETE" });
      await Promise.allSettled([refreshKeys(), refreshStats()]);
    } catch (err) {
      showError("keysError", err);
    }
  }

  async function onCreateKey(ev) {
    ev.preventDefault();
    clearError("keysError");
    const name = $("keyName").value.trim();
    if (!name) return;
    try {
      const created = await request("/api/keys", { method: "POST", body: { name } });
      $("keyName").value = "";
      $("newKeyBox").classList.remove("hidden");
      $("newKeyValue").textContent = created.key;
      await Promise.allSettled([refreshKeys(), refreshStats()]);
    } catch (err) {
      showError("keysError", err);
    }
  }

  async function onCopyKey() {
    const text = $("newKeyValue").textContent;
    const btn = $("copyKeyBtn");
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const range = document.createRange();
      range.selectNodeContents($("newKeyValue"));
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      try {
        document.execCommand("copy");
      } catch {
        /* clipboard tidak tersedia */
      }
    }
    btn.textContent = "Copied";
    setTimeout(() => {
      btn.textContent = "Copy";
    }, 1500);
  }

  // ── models ───────────────────────────────────────────────

  async function loadModels() {
    clearError("modelsError");
    try {
      const data = await request("/api/models");
      state.models = Array.isArray(data?.data) ? data.data : [];
      renderModels();
      renderModelSelect();
    } catch (err) {
      state.models = [];
      renderModelSelect();
      $("modelsList").replaceChildren();
      showError("modelsError", err);
    }
  }

  function renderModels() {
    const wrap = $("modelsList");
    wrap.replaceChildren();
    if (!state.models.length) {
      const p = document.createElement("p");
      p.className = "muted";
      p.textContent = "Tidak ada model. Pastikan 9Router berjalan dan provider sudah terhubung.";
      wrap.append(p);
      return;
    }
    for (const model of state.models) {
      const id = String(model.id || "");
      if (!id) continue;
      const prefix = id.includes("/") ? id.slice(0, id.indexOf("/")) : "9router";
      const card = document.createElement("button");
      card.type = "button";
      card.className = "model-card";
      if (prefix === "inferway") card.classList.add("is-inferway");
      const badge = document.createElement("span");
      badge.className = "badge";
      badge.textContent = prefix;
      const code = document.createElement("code");
      code.textContent = id;
      card.append(badge, code);
      card.addEventListener("click", () => {
        $("modelSelect").value = id;
        switchTab("playground");
      });
      wrap.append(card);
    }
  }

  function renderModelSelect() {
    const select = $("modelSelect");
    const prev = select.value;
    select.replaceChildren();
    if (!state.models.length) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "Tidak ada model";
      select.append(opt);
      return;
    }
    for (const model of state.models) {
      const id = String(model.id || "");
      if (!id) continue;
      const opt = document.createElement("option");
      opt.value = id;
      opt.textContent = id;
      select.append(opt);
    }
    if (prev && state.models.some((m) => String(m.id) === prev)) {
      select.value = prev;
      return;
    }
    const preferred = "inferway/qwen/qwen4-35b-a3b-uncensored";
    const match =
      state.models.find((m) => String(m.id) === preferred) ||
      state.models.find((m) => String(m.id || "").startsWith("inferway/"));
    if (match) select.value = String(match.id);
  }

  // ── chat ─────────────────────────────────────────────────

  async function sendChat() {
    clearError("chatError");
    const model = $("modelSelect").value;
    const prompt = $("userPrompt").value.trim();
    if (!model) {
      setText("chatError", "Pilih model terlebih dahulu.");
      return;
    }
    if (!prompt) {
      setText("chatError", "Tulis pesan terlebih dahulu.");
      return;
    }
    const messages = [];
    const sys = $("systemPrompt").value.trim();
    if (sys) messages.push({ role: "system", content: sys });
    messages.push({ role: "user", content: prompt });

    const stream = $("streamCheck").checked;
    const button = $("sendBtn");
    const outputWrap = $("chatOutputWrap");
    const outputEl = $("chatOutput");
    const metaEl = $("chatMeta");
    button.disabled = true;
    const started = performance.now();

    try {
      if (stream) {
        const res = await fetch("/api/chat", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model, messages, stream: true }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => null);
          throw new Error(data?.error?.message || `HTTP ${res.status}`);
        }
        outputWrap.classList.remove("hidden");
        outputEl.textContent = "";
        metaEl.textContent = `${model} · streaming`;
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let text = "";
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith("data:")) continue;
            const payload = trimmed.slice(5).trim();
            if (!payload || payload === "[DONE]") continue;
            try {
              const chunk = JSON.parse(payload);
              const delta =
                chunk?.choices?.[0]?.delta?.content ?? chunk?.choices?.[0]?.message?.content ?? "";
              if (delta) {
                text += delta;
                outputEl.textContent = text;
                outputEl.scrollTop = outputEl.scrollHeight;
              }
            } catch {
              /* chunk bukan JSON */
            }
          }
        }
        metaEl.textContent = `${model} · ${Math.round(performance.now() - started)} ms`;
      } else {
        const data = await request("/api/chat", {
          method: "POST",
          body: { model, messages, stream: false },
        });
        const content = data?.choices?.[0]?.message?.content ?? JSON.stringify(data, null, 2);
        const usage = data?.usage || {};
        outputWrap.classList.remove("hidden");
        outputEl.textContent = content;
        const parts = [model, `${Math.round(performance.now() - started)} ms`];
        if (usage.total_tokens !== undefined) {
          parts.push(
            `${usage.prompt_tokens ?? 0} prompt + ${usage.completion_tokens ?? 0} completion = ${usage.total_tokens} tokens`,
          );
        }
        metaEl.textContent = parts.join(" · ");
      }
      refreshUsage().catch(() => {});
      refreshStats().catch(() => {});
    } catch (err) {
      showError("chatError", err);
    } finally {
      button.disabled = false;
    }
  }

  // ── usage ────────────────────────────────────────────────

  async function refreshUsage() {
    clearError("usageError");
    try {
      const data = await request("/api/usage?limit=20");
      setText("usageTotal", `Total tercatat: ${data.total ?? 0}`);
      const tbody = $("usageBody");
      tbody.replaceChildren();
      const items = data.items || [];
      if (!items.length) {
        const tr = document.createElement("tr");
        const td = makeCell("Belum ada riwayat request.", "empty");
        td.colSpan = 7;
        tr.append(td);
        tbody.append(tr);
        return;
      }
      for (const item of items) {
        const tr = document.createElement("tr");
        tr.append(makeCell(formatTime(item.at)));
        const reqTd = document.createElement("td");
        const code = document.createElement("code");
        code.textContent = `${item.method} ${item.path}`;
        reqTd.append(code);
        tr.append(reqTd);
        tr.append(makeCell(String(item.status), item.status >= 400 ? "bad" : "ok"));
        tr.append(makeCell(`${item.latencyMs} ms`));
        tr.append(makeCell(item.actor || "anon"));
        tr.append(makeCell(item.model || "—"));
        tr.append(
          makeCell(item.totalTokens !== null && item.totalTokens !== undefined ? String(item.totalTokens) : "—"),
        );
        tbody.append(tr);
      }
    } catch (err) {
      showError("usageError", err);
    }
  }

  // ── providers ────────────────────────────────────────────

  async function refreshProviders() {
    clearError("providersError");
    try {
      const data = await request("/api/providers");
      const wrap = $("providersList");
      wrap.replaceChildren();
      const providers = data.providers || [];
      if (!providers.length) {
        const p = document.createElement("p");
        p.className = "muted";
        p.textContent = "Belum ada provider di config/providers.json.";
        wrap.append(p);
        return;
      }
      for (const provider of providers) {
        const card = document.createElement("article");
        card.className = "provider-card";
        const title = document.createElement("h3");
        title.textContent = `${provider.name} (${provider.prefix})`;
        card.append(title);

        const dl = document.createElement("dl");
        dl.className = "kv";
        const rows = [
          ["Base URL", provider.baseUrl],
          ["API type", provider.apiType],
          ["Default model", provider.defaultModel || "—"],
          ["Model example", provider.modelExample || "—"],
          ["Key env", provider.keyEnv || "—"],
        ];
        for (const [label, value] of rows) {
          const dt = document.createElement("dt");
          dt.textContent = label;
          const dd = document.createElement("dd");
          const code = document.createElement("code");
          code.textContent = value;
          dd.append(code);
          dl.append(dt, dd);
        }
        card.append(dl);

        const pre = document.createElement("pre");
        pre.textContent = `# daftarkan ${provider.name} ke 9Router
npm run setup:9router -- --provider ${provider.id} --key-file ~/.secrets/${provider.id}-key`;
        card.append(pre);
        wrap.append(card);
      }
    } catch (err) {
      showError("providersError", err);
    }
  }

  // ── tabs & init ──────────────────────────────────────────

  function switchTab(name) {
    document.querySelectorAll(".tab").forEach((btn) => {
      const active = btn.dataset.tab === name;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
    document.querySelectorAll(".tab-panel").forEach((panel) => {
      panel.classList.toggle("hidden", panel.id !== `tab-${name}`);
    });
    if (name === "models") loadModels().catch(() => {});
    if (name === "usage") refreshUsage().catch(() => {});
    if (name === "providers") refreshProviders().catch(() => {});
    if (name === "playground") renderModelSelect();
  }

  async function init() {
    $("loginForm").addEventListener("submit", onLogin);
    $("logoutBtn").addEventListener("click", onLogout);
    $("createKeyForm").addEventListener("submit", onCreateKey);
    $("copyKeyBtn").addEventListener("click", onCopyKey);
    $("sendBtn").addEventListener("click", sendChat);
    $("refreshModelsBtn").addEventListener("click", () => loadModels().catch(() => {}));
    $("refreshModelsListBtn").addEventListener("click", () => loadModels().catch(() => {}));
    $("refreshUsageBtn").addEventListener("click", () => refreshUsage().catch(() => {}));
    document.querySelectorAll(".tab").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    try {
      const session = await request("/api/auth/session");
      if (session?.authenticated) showApp();
      else showLogin();
    } catch (err) {
      $("bootError").classList.remove("hidden");
      showError("bootError", err);
      showLogin();
    }
  }

  init();
})();
