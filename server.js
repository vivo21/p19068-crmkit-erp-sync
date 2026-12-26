// crmkit 基线（旧联调版本）：能跑通 happy path 的单文件实现。
// 已知缺陷（见 TASK.md §3）：
//   d1 令牌不缓存：每个 ERP 请求现取令牌；401 不重取不重放；并发不合并
//   d2 分页判停只看 rows.length < PAGE，不认 next_cursor/has_more（满页末页多发一次空请求）
//   d3 游标只在整轮同步结束时落库：中途失败没有断点，重跑从头开始
//   d4 幂等只在进程内 Set：不落 event_log 表、无流水；同 event_id 不同载荷被当成重复吞掉
//   d5 版本守卫缺失：webhook 按到达顺序直接覆盖（乱序旧版本会覆盖新版本）
//   d6 验签不校验时间戳窗口；缺失/格式错误的签名头回 401 而非 400
//   d7 429/503 不重试不退避，直接失败
//   d8 前端缺状态卡、冲突分页与同步防连点（见 web/src/App.tsx）
const express = require("express");
const { Pool } = require("pg");
const crypto = require("node:crypto");

const argPort = process.argv.find((a) => a.startsWith("--port="));
const PORT = Number(argPort ? argPort.split("=")[1] : process.env.PORT || 8147);
const ERP = process.env.CRM_ERP_BASE || "http://127.0.0.1:8146";
const CLIENT_ID = process.env.CRM_CLIENT_ID || "crmkit-client";
const CLIENT_SECRET = process.env.CRM_CLIENT_SECRET || "crmkit-secret-20261225";
const WEBHOOK_SECRET = process.env.CRM_WEBHOOK_SECRET || "crmkit-webhook-secret-20261225";
const PAGE_SIZE = Number(process.env.CRM_PAGE_SIZE || 100);

const pool = new Pool({
  host: process.env.PGHOST || "127.0.0.1",
  port: Number(process.env.PGPORT || 5433),
  user: process.env.PGUSER || "postgres",
  password: process.env.PGPASSWORD || "clawhunt123",
  database: process.env.PGDATABASE || "crmkit"
});

const app = express();

function fail(res, status, msg) {
  return res.status(status).json({ code: status, msg, data: null });
}

// d1：每个请求现取令牌，不缓存、不处理 401
async function getToken() {
  const r = await fetch(`${ERP}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ grant_type: "client_credentials", client_id: CLIENT_ID, client_secret: CLIENT_SECRET })
  });
  if (!r.ok) {
    const e = new Error("token");
    e.code = "TOKEN";
    throw e;
  }
  const j = await r.json();
  return j.access_token;
}

async function upsertSynced(c, syncedNow) {
  await pool.query(
    `INSERT INTO customers (customer_id, name, email, phone, tier, status, version, updated_at, synced_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CASE WHEN $9 THEN now() ELSE NULL END)
     ON CONFLICT (customer_id) DO UPDATE SET
       name = EXCLUDED.name, email = EXCLUDED.email, phone = EXCLUDED.phone,
       tier = EXCLUDED.tier, status = EXCLUDED.status, version = EXCLUDED.version,
       updated_at = EXCLUDED.updated_at,
       synced_at = CASE WHEN $9 THEN now() ELSE customers.synced_at END`,
    [c.id, c.name, c.email, c.phone, c.tier, c.status, Number(c.version), c.updated_at, syncedNow]
  );
}

async function syncStatus() {
  const st = (await pool.query("SELECT cursor_ts, cursor_id, last_synced_at, last_error FROM sync_state WHERE id = 1")).rows[0] || {};
  const counts = (await pool.query(
    `SELECT (SELECT count(*)::int FROM customers) AS customer_count,
            (SELECT count(*)::int FROM event_log) AS event_count,
            (SELECT count(*)::int FROM event_log WHERE status = 'skipped') AS skipped_count,
            (SELECT count(*)::int FROM event_conflicts) AS conflict_count`
  )).rows[0];
  return {
    cursor_ts: st.cursor_ts ? new Date(st.cursor_ts).toISOString() : null,
    cursor_id: st.cursor_id || null,
    last_synced_at: st.last_synced_at ? new Date(st.last_synced_at).toISOString() : null,
    customer_count: counts.customer_count,
    event_count: counts.event_count,
    skipped_count: counts.skipped_count,
    conflict_count: counts.conflict_count,
    failed_count: counts.skipped_count + counts.conflict_count,
    last_error: st.last_error || null
  };
}

app.get("/api/status", async (_req, res) => {
  try {
    res.json({ code: 0, msg: "ok", data: await syncStatus() });
  } catch (e) {
    fail(res, 500, "状态查询失败");
  }
});

app.get("/api/customers", async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 20));
  const total = (await pool.query("SELECT count(*)::int AS n FROM customers")).rows[0].n;
  const rows = (await pool.query(
    `SELECT customer_id, name, email, phone, tier, status, version, updated_at
     FROM customers ORDER BY updated_at DESC, customer_id ASC LIMIT $1 OFFSET $2`,
    [pageSize, (page - 1) * pageSize]
  )).rows.map((r) => ({ ...r, updated_at: new Date(r.updated_at).toISOString() }));
  res.json({ code: 0, msg: "ok", data: { items: rows, total, page, pageSize } });
});

app.get("/api/conflicts", async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 10));
  const total = (await pool.query("SELECT count(*)::int AS n FROM event_conflicts")).rows[0].n;
  const rows = (await pool.query(
    `SELECT id, event_id, reason, created_at FROM event_conflicts ORDER BY id DESC LIMIT $1 OFFSET $2`,
    [pageSize, (page - 1) * pageSize]
  )).rows.map((r) => ({ ...r, created_at: new Date(r.created_at).toISOString() }));
  res.json({ code: 0, msg: "ok", data: { items: rows, total, page, pageSize } });
});

app.post("/api/sync", async (_req, res) => {
  const st = (await pool.query("SELECT cursor_ts, cursor_id FROM sync_state WHERE id = 1")).rows[0] || {};
  let since = st.cursor_ts ? new Date(st.cursor_ts).toISOString() : "1970-01-01T00:00:00.000Z";
  let cursor = st.cursor_id || null;
  let pages = 0;
  let fetched = 0;
  let applied = 0;
  let last = null;
  try {
    for (;;) {
      const token = await getToken(); // d1：每请求现取
      const qs = new URLSearchParams({ updated_since: since, limit: String(PAGE_SIZE) });
      if (cursor) qs.set("cursor", cursor);
      const r = await fetch(`${ERP}/api/v1/customers?${qs}`, {
        headers: { authorization: `Bearer ${token}` }
      });
      if (!r.ok) {
        const e = new Error("erp");
        e.code = "ERP"; // d1/d7：401、429、503 一律不重取不重放不退避
        throw e;
      }
      const j = await r.json();
      const rows = j.data || [];
      pages++;
      fetched += rows.length;
      for (const c of rows) {
        await upsertSynced(c, true);
        applied++;
      }
      if (rows.length) {
        last = rows[rows.length - 1];
        since = last.updated_at;
        cursor = last.id;
      }
      if (rows.length < PAGE_SIZE) break; // d2：不看 next_cursor/has_more
    }
    if (last) {
      // d3：整轮结束才落游标
      await pool.query(
        "UPDATE sync_state SET cursor_ts = $1, cursor_id = $2, last_synced_at = now(), last_error = NULL WHERE id = 1",
        [last.updated_at, last.id]
      );
    }
    res.json({
      code: 0,
      msg: "ok",
      data: {
        pages,
        fetched,
        applied,
        cursor_ts: last ? last.updated_at : st.cursor_ts ? new Date(st.cursor_ts).toISOString() : null,
        cursor_id: last ? last.id : st.cursor_id || null
      }
    });
  } catch (e) {
    if (e.code === "TOKEN") return fail(res, 503, "ERP 令牌获取失败");
    try {
      await pool.query("UPDATE sync_state SET last_error = $1 WHERE id = 1", ["ERP 增量拉取失败"]);
    } catch {
      /* 记录失败原因不掩盖原始错误 */
    }
    return fail(res, 502, "ERP 增量拉取失败");
  }
});

// 单客户远程预览（走令牌，与同步共用同一个客户端）
app.get("/api/customers/remote/:id", async (req, res) => {
  try {
    const token = await getToken();
    const r = await fetch(`${ERP}/api/v1/customers/${encodeURIComponent(req.params.id)}`, {
      headers: { authorization: `Bearer ${token}` }
    });
    if (r.status === 404) return fail(res, 404, "对端客户不存在");
    if (!r.ok) return fail(res, 502, "ERP 请求失败");
    const j = await r.json();
    res.json({ code: 0, msg: "ok", data: j.data });
  } catch (e) {
    if (e.code === "TOKEN") return fail(res, 503, "ERP 令牌获取失败");
    fail(res, 502, "ERP 请求失败");
  }
});

// d4：幂等只是进程内集合
const seenEvents = new Set();

app.post("/api/webhooks/erp/customer", express.raw({ type: () => true }), async (req, res) => {
  const raw = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : "";
  const sig = req.headers["x-erp-signature"];
  const ts = req.headers["x-erp-timestamp"];
  // d6：缺头/格式错一律 401；不校验时间戳窗
  if (!sig || !ts) return fail(res, 401, "签名校验失败");
  const expected = crypto.createHmac("sha256", WEBHOOK_SECRET).update(`${ts}.${raw}`).digest("hex");
  if (sig !== expected) return fail(res, 401, "签名校验失败");

  let evt;
  try {
    evt = JSON.parse(raw);
  } catch {
    return fail(res, 400, "请求体不是合法 JSON");
  }
  if (!evt || !evt.event_id || !evt.data || !evt.data.id) return fail(res, 400, "事件体不合法");

  // d4：同 event_id 不管载荷是否一致都当重复
  if (seenEvents.has(evt.event_id)) {
    return res.json({
      code: 0,
      msg: "ok",
      data: { status: "duplicate", event_id: evt.event_id, customer_id: evt.data.id, version: evt.data.version }
    });
  }
  seenEvents.add(evt.event_id);

  // d5：无版本守卫，按到达顺序直接覆盖
  await upsertSynced(evt.data, false);
  res.json({
    code: 0,
    msg: "ok",
    data: { status: "applied", event_id: evt.event_id, customer_id: evt.data.id, version: evt.data.version }
  });
});

app.use(express.json());

app.use((_req, res) => fail(res, 404, "接口不存在"));

const server = app.listen(PORT, "127.0.0.1", () => {
  console.log(`crmkit baseline listening on ${PORT}`);
});

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500).unref();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
