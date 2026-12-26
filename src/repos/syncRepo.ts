// 同步游标仓储：游标与每页数据同事务推进（断点续拉的落点）。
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

// 必须在页事务内调用：数据写入与游标推进一起提交或一起回滚
export async function saveCursor(tx: Queryable, ts: string, id: string): Promise<void> {
  await tx.query(
    "UPDATE sync_state SET cursor_ts = $1, cursor_id = $2, last_synced_at = now(), last_error = NULL WHERE id = 1",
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
