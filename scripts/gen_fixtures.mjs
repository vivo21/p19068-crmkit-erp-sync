// 确定性合成数据生成器（p19068 crmkit）：SEED=20261225。
// 产出两份静态素材：
//   mock-erp/data/customers.json  3,000 个客户（前 150 个共享同一 updated_at，做游标跨页边界）
//   fixtures/erp_events.json      120 对冲突事件（同 event_id 不同载荷） + 80 对乱序事件（高/低版本）
// 所有姓名、邮箱、手机号均为虚构合成值，使用保留的 example.test 域名与测试号段。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SEED = 20261225;

function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rnd = mulberry32(SEED);
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
const pad = (n, w) => String(n).padStart(w, "0");

const SURNAMES = ["赵", "钱", "孙", "李", "周", "吴", "郑", "王", "冯", "陈", "褚", "卫", "蒋", "沈", "韩", "杨", "朱", "秦", "尤", "许"];
const GIVENS = ["一鸣", "思远", "雨桐", "子涵", "嘉怡", "浩然", "梓萱", "明哲", "若曦", "俊杰", "欣妍", "志强", "晨曦", "语彤", "博文", "静怡", "天宇", "可馨", "子墨", "雅琪"];
const TIERS = ["A", "B", "B", "C", "C", "C"];

function makeName() {
  return pick(SURNAMES) + pick(GIVENS);
}

// ---------- 3,000 客户 ----------
const T0 = "2026-12-01T00:00:00.000Z";
const T1_BASE = Date.UTC(2026, 11, 2, 0, 0, 0);
const customers = [];
for (let i = 1; i <= 3000; i++) {
  const updatedAt = i <= 150 ? T0 : new Date(T1_BASE + (i - 151) * 1000).toISOString();
  customers.push({
    id: `ERP-C-${pad(i, 4)}`,
    name: makeName(),
    email: `customer${pad(i, 4)}@example.test`,
    phone: `+86-138-0000-${pad(i, 4)}`,
    tier: pick(TIERS),
    status: rnd() < 0.1 ? "churned" : "active",
    version: 1 + (i % 5),
    updated_at: updatedAt
  });
}

fs.mkdirSync(path.join(ROOT, "mock-erp", "data"), { recursive: true });
fs.writeFileSync(path.join(ROOT, "mock-erp", "data", "customers.json"), JSON.stringify(customers, null, 0) + "\n", "utf8");

// ---------- 120 对冲突事件（同 event_id，不同载荷） ----------
const conflicts = [];
for (let k = 1; k <= 120; k++) {
  const cid = `ERP-W-C${pad(k, 3)}`;
  const baseTs = new Date(Date.UTC(2026, 11, 10, 0, 0, 0) + k * 1000).toISOString();
  const altTs = new Date(Date.UTC(2026, 11, 10, 1, 0, 0) + k * 1000).toISOString();
  const eventId = `EV-CONF-${pad(k, 4)}`;
  const data = {
    id: cid,
    name: `冲突客户${pad(k, 3)}原版`,
    email: `wc${pad(k, 3)}@example.test`,
    phone: `+86-139-0100-${pad(k, 4)}`,
    tier: "B",
    status: "active",
    version: 2,
    updated_at: baseTs
  };
  const base = { event_id: eventId, type: "customer.created", occurred_at: baseTs, data };
  const altered = {
    event_id: eventId,
    type: "customer.updated",
    occurred_at: altTs,
    data: { ...data, name: `冲突客户${pad(k, 3)}改版`, version: 3, updated_at: altTs }
  };
  conflicts.push({ base, altered });
}

// ---------- 80 对乱序事件（高版本 / 低版本） ----------
const outOfOrder = [];
for (let k = 1; k <= 80; k++) {
  const cid = `ERP-W-O${pad(k, 3)}`;
  const lowTs = new Date(Date.UTC(2026, 11, 11, 0, 0, 0) + k * 1000).toISOString();
  const highTs = new Date(Date.UTC(2026, 11, 11, 2, 0, 0) + k * 1000).toISOString();
  const common = {
    id: cid,
    email: `wo${pad(k, 3)}@example.test`,
    phone: `+86-139-0200-${pad(k, 4)}`,
    tier: "A",
    status: "active"
  };
  const low = {
    event_id: `EV-OOO-${pad(k, 4)}-L`,
    type: "customer.created",
    occurred_at: lowTs,
    data: { ...common, name: `乱序客户${pad(k, 3)}低版`, version: 2, updated_at: lowTs }
  };
  const high = {
    event_id: `EV-OOO-${pad(k, 4)}-H`,
    type: "customer.updated",
    occurred_at: highTs,
    data: { ...common, name: `乱序客户${pad(k, 3)}高版`, version: 5, updated_at: highTs }
  };
  outOfOrder.push({ customer_id: cid, low, high });
}

fs.mkdirSync(path.join(ROOT, "fixtures"), { recursive: true });
fs.writeFileSync(
  path.join(ROOT, "fixtures", "erp_events.json"),
  JSON.stringify({ seed: SEED, conflicts, out_of_order: outOfOrder }, null, 1) + "\n",
  "utf8"
);

const block = customers.filter((c) => c.updated_at === T0).length;
console.log(JSON.stringify({
  seed: SEED,
  customers: customers.length,
  same_timestamp_block: block,
  first_updated_at: customers[0].updated_at,
  last_updated_at: customers[customers.length - 1].updated_at,
  conflict_pairs: conflicts.length,
  out_of_order_pairs: outOfOrder.length
}));
