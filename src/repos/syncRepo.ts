// 同步游标仓储（alt-ref）：UPSERT 式推进游标，仍在页事务内提交。
import { pool, type Queryable } from "../db";

export interface SyncState {
  cursor_ts: string | null;
  cursor_id: string | null;
  last_synced_at: string | null;
  last_error: string | null;
}

export async function readSyncState(): Promise<SyncState> {
  const r = (await pool.query("SELECT cursor_ts, cursor_id, last_synced_at, last_error FROM sync_state WHERE id = 1"))
    .rows[0] ?? {};
  return {
    cursor_ts: r.cursor_ts ? new Date(r.cursor_ts).toISOString() : null,
    cursor_id: r.cursor_id ?? null,
    last_synced_at: r.last_synced_at ? new Date(r.last_synced_at).toISOString() : null,
    last_error: r.last_error ?? null
  };
}

export async function advanceCursor(tx: Queryable, ts: string, id: string): Promise<void> {
  await tx.query(
    `INSERT INTO sync_state (id, cursor_ts, cursor_id, last_synced_at, last_error)
     VALUES (1, $1, $2, now(), NULL)
     ON CONFLICT (id) DO UPDATE SET
       cursor_ts = EXCLUDED.cursor_ts, cursor_id = EXCLUDED.cursor_id,
       last_synced_at = now(), last_error = NULL`,
    [ts, id]
  );
}

export async function recordSyncError(message: string): Promise<void> {
  try {
    await pool.query("UPDATE sync_state SET last_error = $1 WHERE id = 1", [message]);
  } catch {
    /* 记录失败原因不得掩盖原始错误 */
  }
}

export async function countCustomers(): Promise<number> {
  return (await pool.query("SELECT count(*)::int AS n FROM customers")).rows[0].n as number;
}
