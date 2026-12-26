// 前端 API 客户端：路径与响应包就是契约。
const BASE = "/api";

async function call<T>(path: string, init?: RequestInit): Promise<{ status: number; body: any }> {
  const r = await fetch(`${BASE}${path}`, init);
  const body = await r.json().catch(() => null);
  return { status: r.status, body };
}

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

export interface CustomerItem {
  customer_id: string;
  name: string;
  email: string;
  tier: string;
  status: string;
  version: number;
  updated_at: string;
}

export interface ConflictItem {
  id: number;
  event_id: string;
  reason: string;
  created_at: string;
}

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export function mkApi() {
  return {
    status: () => call<StatusData>("/status"),
    customers: (page = 1, pageSize = 20) =>
      call<Paged<CustomerItem>>(`/customers?page=${page}&pageSize=${pageSize}`),
    conflicts: (page = 1, pageSize = 10) =>
      call<Paged<ConflictItem>>(`/conflicts?page=${page}&pageSize=${pageSize}`),
    sync: () => call("/sync", { method: "POST" }),
    remote: (id: string) => call<CustomerItem>(`/customers/remote/${encodeURIComponent(id)}`)
  };
}
