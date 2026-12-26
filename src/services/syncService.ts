// 增量同步服务（alt-ref）：每页一个事务 + 一次 jsonb 批量 upsert + UPSERT 游标；
// 以 has_more / next_cursor 判停，空增量不开事务。
import { withTx } from "../db";
import type { Config } from "../config";
import { ErpClient } from "../erpClient";
import { bulkUpsertSynced, type CustomerPayload } from "../repos/customersRepo";
import { advanceCursor, readSyncState } from "../repos/syncRepo";

const EPOCH = "1970-01-01T00:00:00.000Z";

export interface SyncResult {
  pages: number;
  fetched: number;
  applied: number;
  cursor_ts: string | null;
  cursor_id: string | null;
}

export async function runSync(erp: ErpClient, cfg: Config): Promise<SyncResult> {
  const state = await readSyncState();
  let since = state.cursor_ts ?? EPOCH;
  let cursor: string | undefined = state.cursor_id ?? undefined;
  let lastTs = state.cursor_ts;
  let lastId = state.cursor_id;
  let pages = 0;
  let fetched = 0;
  let applied = 0;

  for (;;) {
    const res = await erp.listCustomers(since, cursor, cfg.pageSize);
    const batch: CustomerPayload[] = Array.isArray(res?.data) ? res.data : [];
    pages++;
    fetched += batch.length;
    if (batch.length > 0) {
      const tail = batch[batch.length - 1];
      const written = await withTx(async (tx) => {
        const n = await bulkUpsertSynced(tx, batch);
        await advanceCursor(tx, tail.updated_at, tail.id);
        return n;
      });
      applied += written;
      since = tail.updated_at;
      cursor = typeof res.next_cursor === "string" && res.next_cursor ? res.next_cursor : tail.id;
      lastTs = tail.updated_at;
      lastId = tail.id;
    }
    if (!res?.has_more || !res?.next_cursor) break;
  }

  return { pages, fetched, applied, cursor_ts: lastTs, cursor_id: lastId };
}
