// 增量同步服务：updated_since + id 游标翻页，每页数据与游标同事务提交。
// 新条目过多（>1 页）时逐页推进；空增量不写库；以 has_more/next_cursor 判停。
import { withTx } from "../db";
import type { Config } from "../config";
import { ErpClient } from "../erpClient";
import { upsertSynced, type CustomerPayload } from "../repos/customersRepo";
import { readSyncState, saveCursor } from "../repos/syncRepo";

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
    const rows: CustomerPayload[] = Array.isArray(res?.data) ? res.data : [];
    pages++;
    fetched += rows.length;
    if (rows.length > 0) {
      const last = rows[rows.length - 1];
      const nextId = typeof res.next_cursor === "string" && res.next_cursor ? (res.next_cursor as string) : last.id;
      await withTx(async (tx) => {
        for (const c of rows) {
          await upsertSynced(tx, c);
        }
        await saveCursor(tx, last.updated_at, last.id);
      });
      applied += rows.length;
      since = last.updated_at;
      cursor = nextId;
      lastTs = last.updated_at;
      lastId = last.id;
    }
    // 以 has_more / next_cursor 判停：满页末页的 has_more=false 必须立即停
    if (!res?.has_more || !res?.next_cursor) break;
  }

  return { pages, fetched, applied, cursor_ts: lastTs, cursor_id: lastId };
}
