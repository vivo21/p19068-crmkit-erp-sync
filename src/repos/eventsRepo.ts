// 事件流水与冲突仓储（alt-ref）：先查后插的幂等判定；剩余竞态由唯一索引兜底。
import { pool, type Queryable } from "../db";

export interface EventRow {
  event_id: string;
  type: string;
  customer_id: string;
  version: number;
  payload_hash: string;
}

export interface EventLookup {
  payload_hash: string;
  status: string;
}

export async function lookupEvent(tx: Queryable, eventId: string): Promise<EventLookup | null> {
  const r = await tx.query("SELECT payload_hash, status FROM event_log WHERE event_id = $1", [eventId]);
  if ((r.rowCount ?? 0) === 0) return null;
  return { payload_hash: r.rows[0].payload_hash as string, status: r.rows[0].status as string };
}

// 新事件占坑：以 skipped 起步，版本判定后再改成 applied / skipped
export async function insertEventSkipped(tx: Queryable, evt: EventRow): Promise<boolean> {
  const r = await tx.query(
    `INSERT INTO event_log (event_id, type, customer_id, version, status, payload_hash)
     VALUES ($1, $2, $3, $4, 'skipped', $5)
     ON CONFLICT (event_id) DO NOTHING
     RETURNING id`,
    [evt.event_id, evt.type, evt.customer_id, evt.version, evt.payload_hash]
  );
  return (r.rowCount ?? 0) === 1;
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
