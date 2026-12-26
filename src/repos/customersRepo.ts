// 客户表仓储（alt-ref）：出站同步整页 jsonb 批量 upsert；入站事件用
// 「条件 UPDATE ... WHERE version < 新版本」原子守卫 + INSERT ON CONFLICT DO NOTHING 兜底新增，
// 不做 SELECT FOR UPDATE 行锁，也不在应用层比较版本。
import { pool, type Queryable } from "../db";

export interface CustomerPayload {
  id: string;
  name: string;
  email: string;
  phone: string;
  tier: string;
  status: string;
  version: number;
  updated_at: string;
}

export interface CustomerRowOut {
  customer_id: string;
  name: string;
  email: string;
  phone: string;
  tier: string;
  status: string;
  version: number;
  updated_at: string;
}

// 一页 100 行一次语句写完，synced_at 取语句执行时刻
export async function bulkUpsertSynced(tx: Queryable, rows: CustomerPayload[]): Promise<number> {
  const payload = JSON.stringify(
    rows.map((c) => ({
      customer_id: c.id,
      name: c.name,
      email: c.email,
      phone: c.phone,
      tier: c.tier,
      status: c.status,
      version: Number(c.version),
      updated_at: c.updated_at
    }))
  );
  const r = await tx.query(
    `INSERT INTO customers (customer_id, name, email, phone, tier, status, version, updated_at, synced_at)
     SELECT x.customer_id, x.name, x.email, x.phone, x.tier, x.status, x.version, x.updated_at, now()
     FROM jsonb_to_recordset($1::jsonb) AS x(
       customer_id text, name text, email text, phone text, tier text,
       status text, version integer, updated_at timestamptz)
     ON CONFLICT (customer_id) DO UPDATE SET
       name = EXCLUDED.name, email = EXCLUDED.email, phone = EXCLUDED.phone,
       tier = EXCLUDED.tier, status = EXCLUDED.status, version = EXCLUDED.version,
       updated_at = EXCLUDED.updated_at, synced_at = now()`,
    [payload]
  );
  return r.rowCount ?? 0;
}

// 版本守卫写入：先条件 UPDATE（只有库里版本严格更小才生效），影响 0 行再尝试插入；
// 插入撞主键说明客户已存在且版本不低 → 本次为 skipped。
export async function guardedApplyEvent(tx: Queryable, c: CustomerPayload): Promise<"applied" | "skipped"> {
  const upd = await tx.query(
    `UPDATE customers SET name = $2, email = $3, phone = $4, tier = $5, status = $6,
       version = $7, updated_at = $8
     WHERE customer_id = $1 AND version < $7`,
    [c.id, c.name, c.email, c.phone, c.tier, c.status, Number(c.version), c.updated_at]
  );
  if ((upd.rowCount ?? 0) === 1) return "applied";
  const ins = await tx.query(
    `INSERT INTO customers (customer_id, name, email, phone, tier, status, version, updated_at, synced_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NULL)
     ON CONFLICT (customer_id) DO NOTHING`,
    [c.id, c.name, c.email, c.phone, c.tier, c.status, Number(c.version), c.updated_at]
  );
  return (ins.rowCount ?? 0) === 1 ? "applied" : "skipped";
}

export async function listCustomers(page: number, pageSize: number): Promise<{ items: CustomerRowOut[]; total: number }> {
  const total = (await pool.query("SELECT count(*)::int AS n FROM customers")).rows[0].n as number;
  const rows = (
    await pool.query(
      `SELECT customer_id, name, email, phone, tier, status, version, updated_at
       FROM customers ORDER BY updated_at DESC, customer_id ASC LIMIT $1 OFFSET $2`,
      [pageSize, (page - 1) * pageSize]
    )
  ).rows.map((r: any) => ({
    ...r,
    version: Number(r.version),
    updated_at: new Date(r.updated_at).toISOString()
  }));
  return { items: rows, total };
}
