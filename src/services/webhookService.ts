// Webhook 服务（alt-ref）：先查后插判定幂等（唯一索引兜底竞态），
// 版本守卫交给条件 UPDATE ... WHERE version < 新版本，失败再尝试新增。
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { Request, Response } from "express";
import type { Config } from "../config";
import { withTx } from "../db";
import { guardedApplyEvent, type CustomerPayload } from "../repos/customersRepo";
import {
  insertConflict,
  insertEventSkipped,
  lookupEvent,
  markEventStatus
} from "../repos/eventsRepo";

type Outcome = { http: number; body: Record<string, unknown> };

function reject(status: number, msg: string): Outcome {
  return { http: status, body: { code: status, msg, data: null } };
}

function parseEvent(evt: any): { event_id: string; type: string; data: CustomerPayload } | null {
  if (!evt || typeof evt !== "object") return null;
  if (typeof evt.event_id !== "string" || evt.event_id.length === 0) return null;
  if (evt.type !== "customer.created" && evt.type !== "customer.updated") return null;
  const d = evt.data;
  if (!d || typeof d !== "object" || typeof d.id !== "string" || d.id.length === 0) return null;
  for (const f of ["name", "email", "phone", "tier", "status"]) {
    if (typeof d[f] !== "string") return null;
  }
  if (!Number.isInteger(Number(d.version)) || Number(d.version) < 1) return null;
  if (Number.isNaN(Date.parse(d.updated_at))) return null;
  return {
    event_id: evt.event_id,
    type: evt.type,
    data: {
      id: d.id,
      name: d.name,
      email: d.email,
      phone: d.phone,
      tier: d.tier,
      status: d.status,
      version: Number(d.version),
      updated_at: new Date(d.updated_at).toISOString()
    }
  };
}

async function duplicateOrConflict(
  tx: Parameters<Parameters<typeof withTx>[0]>[0],
  eventId: string,
  hash: string,
  data: CustomerPayload
): Promise<Outcome> {
  const stored = await lookupEvent(tx, eventId);
  if (!stored) {
    // 占坑失败但读不到既有行只可能是隔离级别异常，按失败处理
    throw new Error("event_log 占坑后读不到既有行");
  }
  if (stored.payload_hash !== hash) {
    await insertConflict(tx, eventId, hash, stored.payload_hash);
    return { http: 409, body: { code: 409, msg: "事件载荷与已接收记录不一致", data: { event_id: eventId } } };
  }
  return {
    http: 200,
    body: {
      code: 0,
      msg: "ok",
      data: { status: "duplicate", event_id: eventId, customer_id: data.id, version: data.version }
    }
  };
}

async function applyEvent(evt: { event_id: string; type: string; data: CustomerPayload }, hash: string): Promise<Outcome> {
  const data = evt.data;
  return await withTx(async (tx): Promise<Outcome> => {
    // 先查：同 event_id 已入库直接按载荷指纹给 duplicate / 409 冲突
    const pre = await lookupEvent(tx, evt.event_id);
    if (pre) return duplicateOrConflict(tx, evt.event_id, hash, data);
    // 新事件：唯一索引占坑；并发落败者回头走 duplicate/conflict 判定
    const inserted = await insertEventSkipped(tx, {
      event_id: evt.event_id,
      type: evt.type,
      customer_id: data.id,
      version: data.version,
      payload_hash: hash
    });
    if (!inserted) return duplicateOrConflict(tx, evt.event_id, hash, data);

    const outcome = await guardedApplyEvent(tx, data);
    await markEventStatus(tx, evt.event_id, outcome);
    return {
      http: 200,
      body: {
        code: 0,
        msg: "ok",
        data: { status: outcome, event_id: evt.event_id, customer_id: data.id, version: data.version }
      }
    };
  });
}

export async function handleWebhook(req: Request, res: Response, cfg: Config): Promise<void> {
  try {
    const rawBuf: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.from("", "utf8");
    const raw = rawBuf.toString("utf8");
    const sig = req.headers["x-erp-signature"];
    const tsHeader = req.headers["x-erp-timestamp"];
    if (typeof sig !== "string" || typeof tsHeader !== "string" || sig.length === 0 || tsHeader.length === 0) {
      const out = reject(400, "缺少签名头");
      res.status(out.http).json(out.body);
      return;
    }
    if (!/^\d+$/.test(tsHeader) || !/^[0-9a-fA-F]{64}$/.test(sig)) {
      const out = reject(400, "签名头格式错误");
      res.status(out.http).json(out.body);
      return;
    }
    const ts = Number(tsHeader);
    const now = Math.floor(Date.now() / 1000);
    if (Math.abs(now - ts) > cfg.timestampSkewSeconds) {
      const out = reject(401, "时间戳超出允许窗口");
      res.status(out.http).json(out.body);
      return;
    }
    const expected = createHmac("sha256", cfg.webhookSecret).update(`${tsHeader}.${raw}`).digest();
    const given = Buffer.from(sig.toLowerCase(), "hex");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      const out = reject(401, "签名校验失败");
      res.status(out.http).json(out.body);
      return;
    }

    let parsed: any;
    try {
      parsed = JSON.parse(raw);
    } catch {
      const out = reject(400, "请求体不是合法 JSON");
      res.status(out.http).json(out.body);
      return;
    }
    const evt = parseEvent(parsed);
    if (!evt) {
      const out = reject(400, "事件体不合法");
      res.status(out.http).json(out.body);
      return;
    }
    const hash = createHash("sha256").update(rawBuf).digest("hex");
    const out = await applyEvent(evt, hash);
    res.status(out.http).json(out.body);
  } catch {
    res.status(500).json({ code: 500, msg: "事件处理失败", data: null });
  }
}
