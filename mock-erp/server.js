// mock-erp：ERP 对端桩服务（令牌、客户增量分页、单客户查询、故障/限流/令牌失效注入）。
// 契约见 TASK.md；判分器通过 /_control/* 控制场景，不读本文件内部实现。
const express = require("express");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const portArg = process.argv.find((a) => a.startsWith("--port="));
const PORT = Number(portArg ? portArg.split("=")[1] : process.env.MOCK_ERP_PORT || 8146);
const DATA_FILE = path.join(__dirname, "data", "customers.json");
const ORIGINAL = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
const CLIENT_ID = "crmkit-client";
const CLIENT_SECRET = "crmkit-secret-20261225";
const MAX_LIMIT = 500;

function defaultConfig() {
  return { expires_in: 3600, token_fail: null, fault: null };
}

function freshStats() {
  return {
    token_calls: 0,
    customer_list_requests: 0,
    customer_get_requests: 0,
    ok_list_responses: 0,
    unauthorized_401: 0,
    rate_limited_429: 0,
    server_errors_5xx: 0,
    saw_cursor_param: false,
    saw_updated_since: false,
    first_list_query: null,
    last_list_query: null
  };
}

const state = {
  customers: new Map(),
  tokens: new Map(),
  tokenSeq: 0,
  config: defaultConfig(),
  stats: freshStats(),
  listAttempts: 0
};

function resetAll() {
  state.customers = new Map(ORIGINAL.map((c) => [c.id, { ...c }]));
  state.tokens = new Map();
  state.tokenSeq = 0;
  state.config = defaultConfig();
  state.stats = freshStats();
  state.listAttempts = 0;
}
resetAll();

const app = express();
app.use(express.json({ limit: "2mb" }));

// ---------- 控制面（判分器场景编排） ----------
app.get("/_control/health", (_req, res) => res.json({ ok: true }));
app.post("/_control/reset", (_req, res) => {
  resetAll();
  res.json({ ok: true, customers: state.customers.size });
});
app.post("/_control/stats/reset", (_req, res) => {
  state.stats = freshStats();
  state.listAttempts = 0;
  res.json({ ok: true });
});
app.get("/_control/stats", (_req, res) => res.json(state.stats));
app.post("/_control/tokens/invalidate", (_req, res) => {
  state.tokens.clear();
  res.json({ ok: true });
});
app.post("/_control/config", (req, res) => {
  const b = req.body || {};
  if ("expires_in" in b) state.config.expires_in = Number(b.expires_in);
  if ("token_fail" in b) state.config.token_fail = b.token_fail == null ? null : Number(b.token_fail);
  if ("fault" in b) {
    state.config.fault = b.fault
      ? {
          from: Number(b.fault.from == null ? 1 : b.fault.from),
          times: Number(b.fault.times == null ? 1 : b.fault.times),
          status: Number(b.fault.status == null ? 500 : b.fault.status),
          retry_after: b.fault.retry_after == null ? null : Number(b.fault.retry_after)
        }
      : null;
  }
  res.json({ ok: true, config: state.config });
});
app.post("/_control/customers", (req, res) => {
  const list = (req.body && req.body.customers) || [];
  const required = ["id", "name", "email", "phone", "tier", "status", "version", "updated_at"];
  for (const c of list) {
    for (const f of required) {
      if (c[f] === undefined || c[f] === null) return res.status(400).json({ ok: false, error: "missing " + f });
    }
    if (Number.isNaN(Date.parse(c.updated_at))) return res.status(400).json({ ok: false, error: "bad updated_at" });
    state.customers.set(c.id, { ...c, version: Number(c.version) });
  }
  res.json({ ok: true, total: state.customers.size });
});

// ---------- OAuth2 client_credentials ----------
app.post("/oauth/token", (req, res) => {
  state.stats.token_calls++;
  if (state.config.token_fail) {
    return res.status(state.config.token_fail).json({ error: "token_endpoint_unavailable" });
  }
  const b = req.body || {};
  if (b.grant_type !== "client_credentials" || b.client_id !== CLIENT_ID || b.client_secret !== CLIENT_SECRET) {
    return res.status(401).json({ error: "invalid_client" });
  }
  const seq = ++state.tokenSeq;
  const token = "tok_" + seq + "_" + crypto.createHash("sha1").update(`crmkit:${seq}`).digest("hex").slice(0, 16);
  state.tokens.set(token, { expiresAt: Date.now() + state.config.expires_in * 1000 });
  res.json({ access_token: token, token_type: "Bearer", expires_in: state.config.expires_in });
});

function authorized(req) {
  const h = req.headers.authorization || "";
  const m = /^Bearer\s+(.+)$/.exec(h);
  if (!m) return false;
  const t = state.tokens.get(m[1]);
  if (!t) return false;
  if (Date.now() >= t.expiresAt) {
    state.tokens.delete(m[1]);
    return false;
  }
  return true;
}

// ---------- 客户增量列表（updated_since + id 游标） ----------
app.get("/api/v1/customers", (req, res) => {
  state.stats.customer_list_requests++;
  if (!authorized(req)) {
    state.stats.unauthorized_401++;
    return res.status(401).json({ error: "invalid_token" });
  }
  const sinceRaw = typeof req.query.updated_since === "string" ? req.query.updated_since : "";
  const cursorRaw = typeof req.query.cursor === "string" ? req.query.cursor : "";
  const limit = Math.min(MAX_LIMIT, Math.max(1, Number(req.query.limit) || 100));
  state.stats.saw_updated_since = state.stats.saw_updated_since || sinceRaw.length > 0;
  state.stats.saw_cursor_param = state.stats.saw_cursor_param || cursorRaw.length > 0;
  const queryInfo = { updated_since: sinceRaw || null, cursor: cursorRaw || null, limit };
  if (!state.stats.first_list_query) state.stats.first_list_query = queryInfo;
  state.stats.last_list_query = queryInfo;

  state.listAttempts++;
  const fault = state.config.fault;
  if (fault && state.listAttempts >= fault.from && fault.times > 0) {
    fault.times--;
    if (fault.status === 429) state.stats.rate_limited_429++;
    if (fault.status >= 500) state.stats.server_errors_5xx++;
    if (fault.retry_after != null) res.setHeader("Retry-After", String(fault.retry_after));
    return res.status(fault.status).json({ error: "injected_fault", status: fault.status });
  }

  let sinceMs = 0;
  if (sinceRaw) {
    const t = Date.parse(sinceRaw);
    if (Number.isNaN(t)) return res.status(400).json({ error: "invalid_updated_since" });
    sinceMs = t;
  }
  const cursorId = cursorRaw || null;
  const sorted = [...state.customers.values()].sort((a, b) => {
    const ta = Date.parse(a.updated_at);
    const tb = Date.parse(b.updated_at);
    if (ta !== tb) return ta - tb;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  const eligible = sorted.filter((c) => {
    const t = Date.parse(c.updated_at);
    if (t > sinceMs) return true;
    // 同一 updated_at 的续页靠 id > cursor 续接；不传 cursor 就接不上
    return t === sinceMs && cursorId !== null && c.id > cursorId;
  });
  const page = eligible.slice(0, limit);
  const hasMore = eligible.length > limit;
  state.stats.ok_list_responses++;
  res.json({ data: page, next_cursor: hasMore ? page[page.length - 1].id : null, has_more: hasMore });
});

// ---------- 单客户查询 ----------
app.get("/api/v1/customers/:id", (req, res) => {
  state.stats.customer_get_requests++;
  if (!authorized(req)) {
    state.stats.unauthorized_401++;
    return res.status(401).json({ error: "invalid_token" });
  }
  const c = state.customers.get(req.params.id);
  if (!c) return res.status(404).json({ error: "not_found" });
  res.json({ data: c });
});

const server = app.listen(PORT, "127.0.0.1", () => {
  console.log(`mock-erp listening on ${PORT} (customers=${state.customers.size})`);
});

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500).unref();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
