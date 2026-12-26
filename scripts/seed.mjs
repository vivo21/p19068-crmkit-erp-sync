// 演示环境复位：清空 crmkit 四张表并通知 mock-erp 复位内存数据（若 8146 在跑）。
// 仅作手工演示辅助；判分编排不调用本脚本（自带 TRUNCATE 与 /_control/reset）。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DB = process.env.PGDATABASE || "crmkit";
const MOCK = process.env.CRM_ERP_BASE || "http://127.0.0.1:8146";
const SEED = 20261225;

async function main() {
  const meta = JSON.parse(fs.readFileSync(path.join(ROOT, "fixtures", "erp_events.json"), "utf8"));
  const client = new pg.Client({
    host: process.env.PGHOST || "127.0.0.1",
    port: Number(process.env.PGPORT || 5433),
    user: process.env.PGUSER || "postgres",
    password: process.env.PGPASSWORD || "clawhunt123",
    database: DB
  });
  await client.connect();
  await client.query("TRUNCATE TABLE event_conflicts, event_log, customers, sync_state RESTART IDENTITY");
  await client.query("INSERT INTO sync_state (id) VALUES (1)");
  await client.end();

  let mock = "skipped(未连接)";
  try {
    const r = await fetch(`${MOCK}/_control/reset`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    mock = r.ok ? "reset ok" : `HTTP ${r.status}`;
  } catch {
    mock = "skipped(8146 未启动)";
  }
  console.log(JSON.stringify({ seed: meta.seed, db: DB, tables: "cleared", mock, expectedSeed: SEED }));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
