import { loadEnvFile, loadConfig } from "./config.js";
import { createApp } from "./app.js";

loadEnvFile();
const config = loadConfig(process.env);
const app = createApp(config);

let stopping = false;
async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  app.logger.info("shutdown_requested", { signal });
  try {
    await app.close();
  } catch (err) {
    app.logger.error("shutdown_failed", { error: err?.message });
  }
  process.exit(0);
}

try {
  await app.listen();
} catch (err) {
  app.logger.error("listen_failed", { error: err?.message });
  process.exit(1);
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("unhandledRejection", (err) => {
  app.logger.error("unhandled_rejection", { error: err?.message || String(err) });
});
process.on("uncaughtException", (err) => {
  app.logger.error("uncaught_exception", { error: err?.message || String(err) });
  shutdown("uncaughtException");
});
