/** Riwayat request di SQLite, dibatasi jumlah baris agar aman di disk 1 GB. */
export function createRequestStore(db, { keep = 2000 } = {}) {
  const insertStmt = db.prepare(
    `INSERT INTO requests (at, method, path, status, latencyMs, actor, model, promptTokens, completionTokens, totalTokens, errorCode)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const pruneStmt = db.prepare(
    "DELETE FROM requests WHERE id < (SELECT id FROM requests ORDER BY id DESC LIMIT 1 OFFSET ?)",
  );
  const countStmt = db.prepare("SELECT COUNT(*) AS n FROM requests");
  let writes = 0;

  function prune() {
    const offset = Math.max(keep - 1, 0);
    pruneStmt.run(offset);
  }

  return {
    add(entry = {}) {
      insertStmt.run(
        entry.at || new Date().toISOString(),
        String(entry.method || ""),
        String(entry.path || ""),
        Number(entry.status) || 0,
        Number(entry.latencyMs) || 0,
        entry.actor ?? null,
        entry.model ?? null,
        entry.promptTokens ?? null,
        entry.completionTokens ?? null,
        entry.totalTokens ?? null,
        entry.errorCode ?? null,
      );
      writes += 1;
      if (writes % 50 === 0) prune();
    },
    list(limit = 20) {
      const rows = db.prepare("SELECT * FROM requests ORDER BY id DESC LIMIT ?").all(limit);
      return rows.map((row) => ({
        id: row.id,
        at: row.at,
        method: row.method,
        path: row.path,
        status: Number(row.status),
        latencyMs: Number(row.latencyMs),
        actor: row.actor,
        model: row.model,
        promptTokens: row.promptTokens === null ? null : Number(row.promptTokens),
        completionTokens: row.completionTokens === null ? null : Number(row.completionTokens),
        totalTokens: row.totalTokens === null ? null : Number(row.totalTokens),
        errorCode: row.errorCode,
      }));
    },
    count() {
      return Number(countStmt.get().n || 0);
    },
    prune,
  };
}
