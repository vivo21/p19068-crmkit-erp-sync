// 事件流水与冲突仓储：event_log(event_id) 唯一索引是幂等串行化锚点。
import { pool, type Queryable } from "../db";

export interface EventRow {
  event_id: string;
  type: string;
  customer_id: string;
  version: number;
  payload_hash: string;
}

// 尝试占坑；同 event_id 并发时后到者会等先到事务提交后拿到 0 行
export async function tryInsertEvent(tx: Queryable, evt: EventRow): Promise<boolean> {
  const r = await tx.query(
    `INSERT INTO event_log (event_id, type, customer_id, version, status, payload_hash)
     VALUES ($1, $2, $3, $4, 'skipped', $5)
     ON CONFLICT (event_id) DO NOTHING
     RETURNING id`,
    [evt.event_id, evt.type, evt.customer_id, evt.version, evt.payload_hash]
  );
  return (r.rowCount ?? 0) === 1;
}

export async function findEventHash(tx: Queryable, eventId: string): Promise<string | null> {
  const r = await tx.query("SELECT payload_hash FROM event_log WHERE event_id = $1", [eventId]);
  return r.rows[0] ? (r.rows[0].payload_hash as string) : null;
}

export async function markEventStatus(tx: Queryable, eventId: string, status: "applied" | "skipped"): Promise<void> {
  await tx.query("UPDATE event_log SET status = $1 WHERE event_id = $2", [status, eventId]);
}

export async function insertConflict(
  tx: Queryable,
  eventId: string,
  receivedHash: string,
  storedHash: string
): Promise<void> {
  await tx.query(
    `INSERT INTO event_conflicts (event_id, reason, received_hash, stored_hash)
     VALUES ($1, 'payload_mismatch', $2, $3)`,
    [eventId, receivedHash, storedHash]
  );
}

export async function listConflicts(page: number, pageSize: number): Promise<{ items: any[]; total: number }> {
  const total = (await pool.query("SELECT count(*)::int AS n FROM event_conflicts")).rows[0].n as number;
  const items = (
    await pool.query(
      "SELECT id, event_id, reason, created_at FROM event_conflicts ORDER BY id DESC LIMIT $1 OFFSET $2",
      [pageSize, (page - 1) * pageSize]
    )
  ).rows.map((r: any) => ({ ...r, created_at: new Date(r.created_at).toISOString() }));
  return { items, total };
}

export async function readCounts(): Promise<{
  event_count: number;
  skipped_count: number;
  conflict_count: number;
}> {
  const r = (
    await pool.query(
      `SELECT (SELECT count(*)::int FROM event_log) AS event_count,
              (SELECT count(*)::int FROM event_log WHERE status = 'skipped') AS skipped_count,
              (SELECT count(*)::int FROM event_conflicts) AS conflict_count`
    )
  ).rows[0];
  return r;
}
