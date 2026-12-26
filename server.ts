// crmkit 服务入口（参考解三层架构）：routes / services / repos + ErpClient。
import { createApp } from "./src/app";
import { loadConfig } from "./src/config";

const cfg = loadConfig();
const app = createApp(cfg);

const server = app.listen(cfg.port, "127.0.0.1", () => {
  console.log(`crmkit listening on ${cfg.port}`);
});

function shutdown(): void {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500).unref();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
