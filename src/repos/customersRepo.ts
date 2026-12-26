// 客户表仓储：同步 upsert 与 webhook 版本守卫写入。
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

// 出站同步：ERP 列表是拉取面的权威快照，逐页整行覆盖并打 synced_at
export async function upsertSynced(tx: Queryable, c: CustomerPayload): Promise<void> {
  await tx.query(
    `INSERT INTO customers (customer_id, name, email, phone, tier, status, version, updated_at, synced_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
     ON CONFLICT (customer_id) DO UPDATE SET
       name = EXCLUDED.name, email = EXCLUDED.email, phone = EXCLUDED.phone,
       tier = EXCLUDED.tier, status = EXCLUDED.status, version = EXCLUDED.version,
       updated_at = EXCLUDED.updated_at, synced_at = now()`,
    [c.id, c.name, c.email, c.phone, c.tier, c.status, Number(c.version), c.updated_at]
  );
}

// 行锁读取当前版本：同客户的事件写入在事务内串行化
export async function lockCustomerVersion(tx: Queryable, customerId: string): Promise<number | null> {
  const r = await tx.query("SELECT version FROM customers WHERE customer_id = $1 FOR UPDATE", [customerId]);
  if ((r.rowCount ?? 0) === 0) return null;
  return Number(r.rows[0].version);
}

export async function insertCustomerFromEvent(tx: Queryable, c: CustomerPayload): Promise<void> {
  await tx.query(
    `INSERT INTO customers (customer_id, name, email, phone, tier, status, version, updated_at, synced_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NULL)`,
    [c.id, c.name, c.email, c.phone, c.tier, c.status, Number(c.version), c.updated_at]
  );
}

export async function updateCustomerFromEvent(tx: Queryable, c: CustomerPayload): Promise<void> {
  await tx.query(
    `UPDATE customers SET name = $2, email = $3, phone = $4, tier = $5, status = $6,
       version = $7, updated_at = $8
     WHERE customer_id = $1`,
    [c.id, c.name, c.email, c.phone, c.tier, c.status, Number(c.version), c.updated_at]
  );
}

export async function listCustomers(page: number, pageSize: number): Promise<{ items: CustomerRowOut[]; total: number }> {
  const total = (await pool.query("SELECT count(*)::int AS n FROM customers")).rows[0].n as number;
  const rows = (
    await pool.query(
      `SELECT customer_id, name, email, phone, tier, status, version, updated_at
       FROM customers ORDER BY updated_at DESC, customer_id ASC LIMIT $1 OFFSET $2`,
      [pageSize, (page - 1) * pageSize]
    )
  ).rows.map((r: any) => ({ ...r, version: Number(r.version), updated_at: new Date(r.updated_at).toISOString() }));
  return { items: rows, total };
}
