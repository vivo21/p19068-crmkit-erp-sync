// 建库（如不存在）+ 建表；幂等，可重复执行。
// 库名取 PGDATABASE，默认 crmkit；连接参数取 PG* 环境变量。
const fs = require("node:fs");
const path = require("node:path");
const { Client } = require("pg");

const DB = process.env.PGDATABASE || "crmkit";
const conn = (database) => ({
  host: process.env.PGHOST || "127.0.0.1",
  port: Number(process.env.PGPORT || 5433),
  user: process.env.PGUSER || "postgres",
  password: process.env.PGPASSWORD || "clawhunt123",
  database
});

async function main() {
  const admin = new Client(conn("postgres"));
  await admin.connect();
  const r = await admin.query("SELECT datname FROM pg_database WHERE datname = $1", [DB]);
  if (r.rowCount === 0) await admin.query(`CREATE DATABASE "${DB}"`);
  await admin.end();

  const sql = fs.readFileSync(path.join(__dirname, "..", "migrations", "001_crmkit.sql"), "utf8");
  const db = new Client(conn(DB));
  await db.connect();
  await db.query(sql);
  await db.end();
  console.log("migrate ok: database=" + DB);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
