// Express 应用装配：webhook 路由先用 raw body 注册（验签要用原始字节），再挂 JSON 解析。
import express from "express";
import { loadConfig, type Config } from "./config";
import { ErpClient } from "./erpClient";
import { registerRoutes } from "./routes";
import { handleWebhook } from "./services/webhookService";

export function createApp(cfg: Config = loadConfig()): express.Express {
  const app = express();
  const erp = new ErpClient(cfg);

  app.post(
    "/api/webhooks/erp/customer",
    express.raw({ type: () => true, limit: "1mb" }),
    (req, res) => {
      void handleWebhook(req, res, cfg);
    }
  );
  app.use(express.json({ limit: "1mb" }));
  registerRoutes(app, { cfg, erp });

  app.use((_req, res) => {
    res.status(404).json({ code: 404, msg: "接口不存在", data: null });
  });
  return app;
}
