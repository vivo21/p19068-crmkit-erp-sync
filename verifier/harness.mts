// 判分共享工具：起服/停服、端口断言、HTTP 客户端、数据库直读、webhook 签名。
// 判分账里所有期望值都来自工单常量、mock-erp 源数据或 DB 现算；harness 只提供原语。
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHmac } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import pg from "pg";

export const ROOT = process.cwd();
export const APP_PORT = 8147;
export const MOCK_PORT = 8146;
export const APP_BASE = `http://127.0.0.1:${APP_PORT}`;
export const MOCK_BASE = `http://127.0.0.1:${MOCK_PORT}`;
export const DB = "crmkit";

// 合成测试常量（TASK.md 契约明示；mock-erp 与本文件三处一致）
export const CLIENT_ID = "crmkit-client";
export const CLIENT_SECRET = "crmkit-secret-20261225";
export const WEBHOOK_SECRET = "crmkit-webhook-secret-20261225";
export const PAGE_SIZE = 100;
export const RETRY_BASE_MS = 200;
export const TIMESTAMP_SKEW_SEC = 300;

export interface CustomerRow {
  id: string;
  name: string;
  email: string;
  phone: string;
  tier: string;
  status: string;
  version: number;
  updated_at: string;
}

export const DATASET: CustomerRow[] = JSON.parse(
  fs.readFileSync(path.join(ROOT, "mock-erp", "data", "customers.json"), "utf8")
);

export const FIXTURES: {
  seed: number;
  conflicts: Array<{ base: any; altered: any }>;
  out_of_order: Array<{ customer_id: string; low: any; high: any }>;
} = JSON.parse(fs.readFileSync(path.join(ROOT, "fixtures", "erp_events.json"), "utf8"));

export function datasetCustomer(id: string): CustomerRow {
  const c = DATASET.find((x) => x.id === id);
  if (!c) throw new Error("dataset 缺少 " + id);
  return c;
}

// ---------- 数据库 ----------
function pgCfg(database: string): pg.ClientConfig {
  return {
    host: "127.0.0.1",
    port: 5433,
    user: "postgres",
    password: "clawhunt123",
    database,
    application_name: "crmkit-verifier"
  };
}
export function adminConn(): pg.Client {
  return new pg.Client(pgCfg("postgres"));
}
export function dbConn(): pg.Client {
  return new pg.Client(pgCfg(DB));
}
export async function q(sql: string, params: unknown[] = []): Promise<pg.QueryResult> {
  const c = dbConn();
  await c.connect();
  try {
    return await c.query(sql, params);
  } finally {
    await c.end();
  }
}

// ---------- 端口 ----------
export function portOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host: "127.0.0.1", port });
    s.setTimeout(700);
    s.on("connect", () => {
      s.destroy();
      resolve(true);
    });
    s.on("error", () => resolve(false));
    s.on("timeout", () => {
      s.destroy();
      resolve(false);
    });
  });
}

export async function waitPort(port: number, up: boolean, timeoutMs: number): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if ((await portOpen(port)) === up) return true;
    await new Promise((r) => setTimeout(r, 120));
  }
  return (await portOpen(port)) === up;
}

// ---------- HTTP ----------
export interface Resp {
  status: number;
  body: any;
  text: string;
  headers: Record<string, string>;
}

async function rawHttp(
  method: string,
  base: string,
  p: string,
  body?: string,
  headers: Record<string, string> = {}
): Promise<Resp> {
  const r = await fetch(`${base}${p}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body
  });
  const text = await r.text();
  let parsed: any = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* 非 JSON 响应按原文断言 */
  }
  const hdrs: Record<string, string> = {};
  r.headers.forEach((v, k) => {
    hdrs[k] = v;
  });
  return { status: r.status, body: parsed, text, headers: hdrs };
}

export async function appHttp(
  method: string,
  p: string,
  opts: { body?: unknown; headers?: Record<string, string> } = {}
): Promise<Resp> {
  const body = opts.body === undefined ? undefined : JSON.stringify(opts.body);
  return rawHttp(method, APP_BASE, p, body, opts.headers);
}
export const appGet = (p: string) => appHttp("GET", p);
export const appPost = (p: string, body?: unknown) => appHttp("POST", p, { body });

export async function mockGet(p: string): Promise<Resp> {
  return rawHttp("GET", MOCK_BASE, p);
}
export async function mockPost(p: string, body: unknown = {}): Promise<Resp> {
  return rawHttp("POST", MOCK_BASE, p, JSON.stringify(body));
}

// ---------- 场景控制 ----------
export async function resetMock(): Promise<void> {
  const r = await mockPost("/_control/reset");
  if (r.status !== 200) throw new Error("mock-erp reset 失败：" + r.text);
}
export async function resetDb(): Promise<void> {
  await q("TRUNCATE TABLE event_conflicts, event_log, customers, sync_state RESTART IDENTITY");
  await q("INSERT INTO sync_state (id) VALUES (1)");
}
export async function resetAll(): Promise<void> {
  await resetMock();
  await resetDb();
}
export async function resetStats(): Promise<void> {
  const r = await mockPost("/_control/stats/reset");
  if (r.status !== 200) throw new Error("mock-erp stats reset 失败：" + r.text);
}
export async function mockConfig(cfg: Record<string, unknown>): Promise<void> {
  const r = await mockPost("/_control/config", cfg);
  if (r.status !== 200) throw new Error("mock-erp config 失败：" + r.text);
}
export async function mockStats(): Promise<any> {
  const r = await mockGet("/_control/stats");
  if (r.status !== 200) throw new Error("mock-erp stats 失败：" + r.text);
  return r.body;
}
export async function addCustomers(list: CustomerRow[]): Promise<void> {
  const r = await mockPost("/_control/customers", { customers: list });
  if (r.status !== 200) throw new Error("mock-erp add customers 失败：" + r.text);
}

// ---------- 测试数据构造 ----------
export function isoAt(baseIso: string, plusSeconds: number): string {
  return new Date(Date.parse(baseIso) + plusSeconds * 1000).toISOString();
}

export function mkCustomer(id: string, overrides: Partial<CustomerRow> = {}): CustomerRow {
  return {
    id,
    name: `测试客户-${id}`,
    email: `${id.toLowerCase()}@example.test`,
    phone: "+86-138-9999-0000",
    tier: "B",
    status: "active",
    version: 1,
    updated_at: "2026-12-21T00:00:00.000Z",
    ...overrides
  };
}

export function makeEvent(
  eventId: string,
  data: Partial<CustomerRow> & { id: string },
  opts: { type?: string; occurred_at?: string } = {}
) {
  const full: CustomerRow = {
    id: data.id,
    name: data.name ?? `事件客户-${data.id}`,
    email: data.email ?? `${data.id.toLowerCase()}@example.test`,
    phone: data.phone ?? "+86-139-0000-0000",
    tier: data.tier ?? "B",
    status: data.status ?? "active",
    version: data.version ?? 1,
    updated_at: data.updated_at ?? "2026-12-22T00:00:00.000Z"
  };
  return {
    event_id: eventId,
    type: opts.type ?? "customer.created",
    occurred_at: opts.occurred_at ?? full.updated_at,
    data: full
  };
}

// ---------- webhook 签名 ----------
export function signWebhook(
  body: string,
  opts: { ts?: number | string; secret?: string } = {}
): { ts: number | string; sig: string } {
  const ts = opts.ts ?? Math.floor(Date.now() / 1000);
  const secret = opts.secret ?? WEBHOOK_SECRET;
  const sig = createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");
  return { ts, sig };
}

export interface HookOpts {
  ts?: number | string;
  secret?: string;
  sig?: string;
  headers?: Record<string, string>;
  omitHeaders?: string[];
}

export async function postWebhook(bodyOrObj: object | string, opts: HookOpts = {}): Promise<Resp> {
  const body = typeof bodyOrObj === "string" ? bodyOrObj : JSON.stringify(bodyOrObj);
  const signed = signWebhook(body, { ts: opts.ts, secret: opts.secret });
  const ts = opts.ts ?? signed.ts;
  const sig = opts.sig ?? signed.sig;
  const headers: Record<string, string> = {
    "x-erp-timestamp": String(ts),
    "x-erp-signature": sig,
    ...(opts.headers || {})
  };
  for (const h of opts.omitHeaders || []) delete headers[h.toLowerCase()];
  return rawHttp("POST", APP_BASE, "/api/webhooks/erp/customer", body, headers);
}

// ---------- 起服 / 停服 ----------
export function resolveEntry(): string {
  // 基线入口 server.js（旧联调单体）；solution-ref/alt-ref 是 server.ts（分层 TS）。
  // 判分文件跨分支逐字节一致，靠文件存在性自动选入口。
  return fs.existsSync(path.join(ROOT, "server.ts")) ? "server.ts" : "server.js";
}

export async function startMock(): Promise<ChildProcess> {
  if (await portOpen(MOCK_PORT)) throw new Error(`端口 ${MOCK_PORT} 已被占用：请先清理孤儿 mock-erp 进程`);
  const child = spawn(process.execPath, ["mock-erp/server.js", `--port=${MOCK_PORT}`], {
    cwd: ROOT,
    shell: false,
    stdio: ["ignore", "pipe", "pipe"]
  });
  let err = "";
  child.stderr?.on("data", (d) => (err += String(d)));
  if (!(await waitPort(MOCK_PORT, true, 15000))) throw new Error("mock-erp 未能启动：" + err);
  return child;
}

export async function startApp(port: number, entry: string): Promise<ChildProcess> {
  if (await portOpen(port)) throw new Error(`端口 ${port} 已被占用：请先清理孤儿服务进程`);
  const args = entry.endsWith(".ts") ? ["--import", "tsx", entry, `--port=${port}`] : [entry, `--port=${port}`];
  const child = spawn(process.execPath, args, {
    cwd: ROOT,
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      PGHOST: "127.0.0.1",
      PGPORT: "5433",
      PGUSER: "postgres",
      PGPASSWORD: "clawhunt123",
      PGDATABASE: DB,
      CRM_ERP_BASE: MOCK_BASE,
      CRM_CLIENT_ID: CLIENT_ID,
      CRM_CLIENT_SECRET: CLIENT_SECRET,
      CRM_WEBHOOK_SECRET: WEBHOOK_SECRET,
      CRM_PAGE_SIZE: String(PAGE_SIZE),
      CRM_RETRY_BASE_MS: String(RETRY_BASE_MS),
      CRM_TIMESTAMP_SKEW_SECONDS: String(TIMESTAMP_SKEW_SEC)
    }
  });
  let err = "";
  child.stderr?.on("data", (d) => (err += String(d)));
  if (!(await waitPort(port, true, 25000))) throw new Error(`被测服务未能启动（${entry}）：` + err);
  return child;
}

export async function stopProc(child: ChildProcess | null, port: number): Promise<void> {
  if (child && typeof child.pid === "number") {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      child.kill("SIGKILL");
    }
  }
  await waitPort(port, false, 8000);
}
