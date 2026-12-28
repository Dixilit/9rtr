import { loadEnvFile, loadConfig } from "./config.js";
import { openDatabase, schemaVersion } from "./db.js";

loadEnvFile();
const config = loadConfig(process.env);
const db = openDatabase(config.databasePath);
const version = schemaVersion(db);
db.close();
console.log(`Database siap: ${config.databasePath} (schema v${version})`);
