// 路由层：只做参数解析与状态码映射，业务在 services，读写库在 repos。
import type { Express, Request, Response } from "express";
import type { Config } from "../config";
import { ErpClient, ErpHttpError, TokenError } from "../erpClient";
import { listCustomers } from "../repos/customersRepo";
import { listConflicts } from "../repos/eventsRepo";
import { recordSyncError } from "../repos/syncRepo";
import { getStatus } from "../services/statusService";
import { runSync } from "../services/syncService";

function fail(res: Response, status: number, msg: string): void {
  res.status(status).json({ code: status, msg, data: null });
}

function intParam(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

export function registerRoutes(app: Express, deps: { cfg: Config; erp: ErpClient }): void {
  const { cfg, erp } = deps;

  app.get("/api/status", async (_req: Request, res: Response) => {
    try {
      res.json({ code: 0, msg: "ok", data: await getStatus() });
    } catch {
      fail(res, 500, "状态查询失败");
    }
  });

  app.get("/api/customers/remote/:id", async (req: Request, res: Response) => {
    try {
      const j = await erp.getCustomer(String(req.params.id));
      res.json({ code: 0, msg: "ok", data: j.data });
    } catch (e) {
      if (e instanceof TokenError) return fail(res, 503, "ERP 令牌获取失败");
      if (e instanceof ErpHttpError && e.status === 404) return fail(res, 404, "对端客户不存在");
      fail(res, 502, "ERP 请求失败");
    }
  });

  app.get("/api/customers", async (req: Request, res: Response) => {
    try {
      const page = intParam(req.query.page, 1, 1, 1_000_000);
      const pageSize = intParam(req.query.pageSize, 20, 1, 100);
      const out = await listCustomers(page, pageSize);
      res.json({ code: 0, msg: "ok", data: { items: out.items, total: out.total, page, pageSize } });
    } catch {
      fail(res, 500, "客户列表查询失败");
    }
  });

  app.get("/api/conflicts", async (req: Request, res: Response) => {
    try {
      const page = intParam(req.query.page, 1, 1, 1_000_000);
      const pageSize = intParam(req.query.pageSize, 10, 1, 100);
      const out = await listConflicts(page, pageSize);
      res.json({ code: 0, msg: "ok", data: { items: out.items, total: out.total, page, pageSize } });
    } catch {
      fail(res, 500, "冲突列表查询失败");
    }
  });

  app.post("/api/sync", async (_req: Request, res: Response) => {
    try {
      const data = await runSync(erp, cfg);
      res.json({ code: 0, msg: "ok", data });
    } catch (e) {
      if (e instanceof TokenError) {
        await recordSyncError("ERP 令牌获取失败");
        return fail(res, 503, "ERP 令牌获取失败");
      }
      await recordSyncError("ERP 增量拉取失败");
      return fail(res, 502, "ERP 增量拉取失败");
    }
  });
}
