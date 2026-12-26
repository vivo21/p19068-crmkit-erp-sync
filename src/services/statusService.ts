// 状态聚合（alt-ref）：单条 SQL 把游标与各计数一次取齐。
import { pool } from "../db";

export interface StatusData {
  cursor_ts: string | null;
  cursor_id: string | null;
  last_synced_at: string | null;
  customer_count: number;
  event_count: number;
  skipped_count: number;
  conflict_count: number;
  failed_count: number;
  last_error: string | null;
}

export async function getStatus(): Promise<StatusData> {
  const row = (
    await pool.query(
      `SELECT s.cursor_ts, s.cursor_id, s.last_synced_at, s.last_error,
              (SELECT count(*)::int FROM customers) AS customer_count,
              (SELECT count(*)::int FROM event_log) AS event_count,
              (SELECT count(*)::int FROM event_log WHERE status = 'skipped') AS skipped_count,
              (SELECT count(*)::int FROM event_conflicts) AS conflict_count
       FROM sync_state s WHERE s.id = 1`
    )
  ).rows[0];
  const skipped = Number(row.skipped_count);
  const conflicts = Number(row.conflict_count);
  return {
    cursor_ts: row.cursor_ts ? new Date(row.cursor_ts).toISOString() : null,
    cursor_id: row.cursor_id ?? null,
    last_synced_at: row.last_synced_at ? new Date(row.last_synced_at).toISOString() : null,
    customer_count: Number(row.customer_count),
    event_count: Number(row.event_count),
    skipped_count: skipped,
    conflict_count: conflicts,
    failed_count: skipped + conflicts,
    last_error: row.last_error ?? null
  };
}
