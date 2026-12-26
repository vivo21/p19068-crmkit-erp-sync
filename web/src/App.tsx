// crmkit 前端（参考解）：状态卡（游标与失败数）+ 客户列表 + 冲突分页 + 手动同步防连点。
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ConflictItem, CustomerItem, StatusData, mkApi } from "./api";

const CONFLICT_PAGE_SIZE = 10;

export function App() {
  const api = useMemo(() => mkApi(), []);
  const [status, setStatus] = useState<StatusData | null>(null);
  const [customers, setCustomers] = useState<CustomerItem[]>([]);
  const [total, setTotal] = useState(0);
  const [conflicts, setConflicts] = useState<ConflictItem[]>([]);
  const [conflictTotal, setConflictTotal] = useState(0);
  const [conflictPage, setConflictPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  const loadStatus = useCallback(async () => {
    const r = await api.status();
    if (r.body?.data) setStatus(r.body.data as StatusData);
  }, [api]);

  const loadCustomers = useCallback(async () => {
    const r = await api.customers(1, 20);
    if (r.body?.data?.items) {
      setCustomers(r.body.data.items as CustomerItem[]);
      setTotal(r.body.data.total ?? 0);
    }
  }, [api]);

  const loadConflicts = useCallback(
    async (page: number) => {
      const r = await api.conflicts(page, CONFLICT_PAGE_SIZE);
      if (r.body?.data?.items) {
        setConflicts(r.body.data.items as ConflictItem[]);
        setConflictTotal(r.body.data.total ?? 0);
        setConflictPage(r.body.data.page ?? page);
      }
    },
    [api]
  );

  useEffect(() => {
    void loadStatus();
    void loadCustomers();
    void loadConflicts(1);
  }, [loadStatus, loadCustomers, loadConflicts]);

  async function syncNow() {
    if (busy) return;
    setBusy(true); // 先禁用按钮再发请求：在途期连点被拦住
    try {
      const r = await api.sync();
      setMsg(r.status >= 400 ? r.body?.msg || "同步失败" : "同步完成");
      await Promise.all([loadStatus(), loadCustomers(), loadConflicts(1)]);
    } finally {
      setBusy(false);
    }
  }

  const totalPages = Math.max(1, Math.ceil(conflictTotal / CONFLICT_PAGE_SIZE));

  return (
    <div>
      <h1>crmkit 客户同步</h1>

      <section data-testid="status-card">
        <div>
          同步游标：<span data-testid="status-cursor">{status?.cursor_ts ?? "未同步"}</span>
        </div>
        <div>
          <span data-testid="status-failed">失败 {status?.failed_count ?? 0}</span>
          <span>（跳过 {status?.skipped_count ?? 0} / 冲突 {status?.conflict_count ?? 0}）</span>
        </div>
        <div>客户 {status?.customer_count ?? 0} 条</div>
      </section>

      <button data-testid="sync-btn" disabled={busy} onClick={() => void syncNow()}>
        {busy ? "同步中…" : "手动同步"}
      </button>
      {msg && <span data-testid="sync-msg">{msg}</span>}

      <h2>
        客户列表（共 {total} 条）
      </h2>
      <table>
        <tbody>
          {customers.map((c) => (
            <tr data-testid="customer-row" key={c.customer_id}>
              <td>{c.customer_id}</td>
              <td>{c.name}</td>
              <td>{c.tier}</td>
              <td>{c.version}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>事件冲突</h2>
      <table>
        <tbody>
          {conflicts.map((f) => (
            <tr data-testid="conflict-row" key={f.id}>
              <td>{f.event_id}</td>
              <td>{f.reason}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div>
        <button
          data-testid="conflict-prev"
          disabled={conflictPage <= 1}
          onClick={() => void loadConflicts(conflictPage - 1)}
        >
          上一页
        </button>
        <span data-testid="conflict-page">
          第 {conflictPage} / {totalPages} 页
        </span>
        <button
          data-testid="conflict-next"
          disabled={conflictPage >= totalPages}
          onClick={() => void loadConflicts(conflictPage + 1)}
        >
          下一页
        </button>
      </div>
    </div>
  );
}
