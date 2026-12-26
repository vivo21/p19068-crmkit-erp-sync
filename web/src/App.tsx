// crmkit 前端基线：客户列表 + 冲突列表（只取第一页）+ 手动同步按钮（无在途禁用）。
// 增量要求补齐：状态卡（游标与失败数，u1）、冲突分页（u2）、同步防连点（u3）——
// 判分 u1/u2/u3 因此为红；按钮 testid 与列表行的 testid 是既有界面锚点。
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ConflictItem, CustomerItem, mkApi } from "./api";

export function App() {
  const api = useMemo(() => mkApi(), []);
  const [customers, setCustomers] = useState<CustomerItem[]>([]);
  const [total, setTotal] = useState(0);
  const [conflicts, setConflicts] = useState<ConflictItem[]>([]);
  const [msg, setMsg] = useState("");

  const load = useCallback(async () => {
    const [c, f] = await Promise.all([api.customers(1, 20), api.conflicts(1, 10)]);
    if (c.body?.data?.items) {
      setCustomers(c.body.data.items);
      setTotal(c.body.data.total ?? 0);
    }
    if (f.body?.data?.items) setConflicts(f.body.data.items);
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  async function doSync() {
    const r = await api.sync();
    setMsg(r.status >= 400 ? r.body?.msg || "同步失败" : "同步完成");
    await load();
  }

  return (
    <div>
      <h1>crmkit 客户同步</h1>
      <button data-testid="sync-btn" onClick={() => void doSync()}>
        手动同步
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
    </div>
  );
}
