#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { loadEnvFile, loadConfig } from "../src/config.js";
import { openDatabase } from "../src/db.js";

function makeStamp(date = new Date()) {
  const iso = date.toISOString();
  return `${iso.slice(0, 10).replace(/-/g, "")}-${iso.slice(11, 19).replace(/:/g, "")}-${iso.slice(20, 23)}`;
}

loadEnvFile();
const config = loadConfig(process.env);
const backupDir = path.resolve(
  process.argv[2] || path.join(path.dirname(path.resolve(config.databasePath)), "backups"),
);
const rawKeep = Number(process.env.backupKeep);
const keep = Number.isInteger(rawKeep) && rawKeep > 0 ? rawKeep : 5;

fs.mkdirSync(backupDir, { recursive: true });
const target = path.join(backupDir, `9r-${makeStamp()}.sqlite`);

const db = openDatabase(config.databasePath);
try {
  // VACUUM INTO = backup konsisten walau database sedang dipakai (aman untuk SQLite live).
  db.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`);
} finally {
  db.close();
}

const pattern = /^9r-\d{8}-\d{6}-\d{3}\.sqlite$/;
const files = fs
  .readdirSync(backupDir)
  .filter((file) => pattern.test(file))
  .sort()
  .reverse();
for (const file of files.slice(keep)) {
  fs.unlinkSync(path.join(backupDir, file));
}
const size = fs.statSync(target).size;
console.log(
  `Backup SQLite selesai: ${target} (${size} byte; menyimpan ${Math.min(keep, files.length)} backup terbaru di ${backupDir})`,
);
