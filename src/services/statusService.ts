// 状态聚合：游标（sync_state）+ 计数（客户/流水/跳过/冲突），失败数 = 跳过 + 冲突。
import { readCounts } from "../repos/eventsRepo";
import { readSyncState } from "../repos/syncRepo";
import { countCustomers } from "../repos/syncRepo";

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
  const state = await readSyncState();
  const counts = await readCounts();
  const customerCount = await countCustomers();
  return {
    cursor_ts: state.cursor_ts,
    cursor_id: state.cursor_id,
    last_synced_at: state.last_synced_at,
    customer_count: customerCount,
    event_count: counts.event_count,
    skipped_count: counts.skipped_count,
    conflict_count: counts.conflict_count,
    failed_count: counts.skipped_count + counts.conflict_count,
    last_error: state.last_error
  };
}
