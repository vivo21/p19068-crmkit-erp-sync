// 增量同步 6 例（s1-s6）与限流退避 3 例（b1-b3）。
// 期望值来自 mock-erp 源数据（DATASET）与工单常量（PAGE_SIZE=100、RETRY_BASE_MS=200）。
import { describe, expect, it } from "vitest";
import {
  addCustomers,
  appGet,
  appPost,
  DATASET,
  datasetCustomer,
  isoAt,
  mkCustomer,
  mockConfig,
  mockStats,
  q,
  resetAll,
  resetDb,
  resetStats
} from "./harness.mts";

const sync = () => appPost("/api/sync");
const countCustomers = async () =>
  (await q("SELECT count(*)::int AS n FROM customers")).rows[0].n as number;
const distinctCustomers = async () =>
  (await q("SELECT count(DISTINCT customer_id)::int AS n FROM customers")).rows[0].n as number;

// 预热令牌缓存 + 清空数据库与统计：场景从「空库 + 有效缓存令牌」起步，
// 令牌缓存/401 刷新由 token.test.ts 独立判分，不在这里干扰请求计数。
async function arm(): Promise<void> {
  await resetAll();
  const w = await appGet("/api/customers/remote/ERP-C-0001");
  expect(w.status, w.text).toBe(200);
  await resetDb();
  await resetStats();
}

const LAST = DATASET[DATASET.length - 1]; // ERP-C-3000，2026-12-02T00:47:29.000Z

describe("增量同步：游标分页、断点续拉与空增量", () => {
  it("s1 updated_since + id 游标翻页：同时刻 150 条跨页不丢不重，3,000 行逐字段对拍源数据", async () => {
    await arm();
    const r = await sync();
    expect(r.status, r.text).toBe(200);
    expect(r.body.data.fetched).toBe(3000);
    const st = await mockStats();
    expect(st.saw_updated_since).toBe(true);
    expect(st.saw_cursor_param, "同时间戳续页必须带 cursor（id）参数").toBe(true);

    const block = (
      await q("SELECT customer_id FROM customers WHERE updated_at = $1 ORDER BY customer_id", [
        "2026-12-01T00:00:00.000Z"
      ])
    ).rows.map((x: any) => x.customer_id);
    expect(block.length, "同时刻 150 条必须全部入库").toBe(150);
    expect(await countCustomers()).toBe(3000);
    expect(await distinctCustomers()).toBe(3000);

    const rows = (
      await q("SELECT customer_id, name, email, phone, tier, status, version, updated_at FROM customers")
    ).rows;
    const byId = new Map<string, any>(rows.map((x: any) => [x.customer_id, x]));
    let mismatch = 0;
    for (const c of DATASET) {
      const row = byId.get(c.id);
      if (
        !row ||
        row.name !== c.name ||
        row.email !== c.email ||
        row.phone !== c.phone ||
        row.tier !== c.tier ||
        row.status !== c.status ||
        row.version !== c.version ||
        new Date(row.updated_at).toISOString() !== c.updated_at
      ) {
        mismatch++;
      }
    }
    expect(mismatch, "库内 3,000 行逐字段应与源数据一致").toBe(0);

    // §3.3 本服务查询契约：GET /api/customers 默认分页、排序、pageSize 上限与字段集
    const expPage = async (limit: number, offset: number) =>
      (
        await q(
          "SELECT customer_id FROM customers ORDER BY updated_at DESC, customer_id ASC LIMIT $1 OFFSET $2",
          [limit, offset]
        )
      ).rows.map((x: any) => x.customer_id);

    const c1 = await appGet("/api/customers");
    expect(c1.status, c1.text).toBe(200);
    expect(c1.body.code).toBe(0);
    expect(c1.body.data.total).toBe(3000);
    expect(c1.body.data.page).toBe(1);
    expect(c1.body.data.pageSize).toBe(20);
    expect(c1.body.data.items.length).toBe(20);
    expect(c1.body.data.items.map((x: any) => x.customer_id)).toEqual(await expPage(20, 0));
    for (const it of c1.body.data.items) {
      expect(Object.keys(it).sort()).toEqual(
        ["customer_id", "email", "name", "phone", "status", "tier", "updated_at", "version"].sort()
      );
    }
    const c2 = (await appGet("/api/customers?page=2&pageSize=50")).body.data;
    expect(c2.page).toBe(2);
    expect(c2.pageSize).toBe(50);
    expect(c2.items.map((x: any) => x.customer_id)).toEqual(await expPage(50, 50));
    const cCap = (await appGet("/api/customers?pageSize=500")).body.data;
    expect(cCap.pageSize).toBe(100);
    expect(cCap.items.length).toBe(100);

    const stView = (await appGet("/api/status")).body.data;
    expect(stView.customer_count).toBe(3000);
    expect(stView.event_count).toBe(0);
    expect(stView.skipped_count).toBe(0);
    expect(stView.conflict_count).toBe(0);
    expect(stView.failed_count).toBe(stView.skipped_count + stView.conflict_count);
  });

  it("s2 末页无 next_cursor 即停：满页末页（100 条）不得多发一次空请求", async () => {
    await arm();
    const r = await sync();
    expect(r.status, r.text).toBe(200);
    expect(r.body.data.pages).toBe(30);
    expect(r.body.data.fetched).toBe(3000);
    expect(await countCustomers()).toBe(3000);
    const st = await mockStats();
    expect(st.ok_list_responses, "3,000 / 100 = 30 页，末页 has_more=false 后不得再请求").toBe(30);
    expect(st.customer_list_requests).toBe(30);
    expect(st.unauthorized_401).toBe(0);
  });

  it("s3 新写入后从游标续拉：5 新增 + 2 更新只拉增量、不重不漏", async () => {
    await arm();
    expect((await sync()).status).toBe(200);

    const base = "2026-12-21T00:00:00.000Z";
    const added = [1, 2, 3, 4, 5].map((k) =>
      mkCustomer(`ERP-C-800${k}`, { name: `增量新客${k}`, version: 2, updated_at: isoAt(base, k) })
    );
    const updated = ["ERP-C-0010", "ERP-C-0020"].map((id, k) => {
      const orig = datasetCustomer(id);
      return { ...orig, name: orig.name + "改", version: orig.version + 1, updated_at: isoAt(base, 10 + k) };
    });
    await addCustomers([...added, ...updated]);
    await resetStats();

    const r2 = await sync();
    expect(r2.status, r2.text).toBe(200);
    expect(r2.body.data.fetched).toBe(7);
    expect(r2.body.data.applied).toBe(7);
    expect(await countCustomers()).toBe(3005);
    const st = await mockStats();
    expect(st.ok_list_responses, "7 条增量一页拉完").toBe(1);
    expect(st.first_list_query.updated_since, "续拉起点 = 上次落库的游标时间戳").toBe(LAST.updated_at);
    expect(st.first_list_query.cursor, "续拉起点 = 上次落库的游标 ID").toBe(LAST.id);

    for (const c of [...added, ...updated]) {
      const row = (await q("SELECT name, version, updated_at FROM customers WHERE customer_id = $1", [c.id]))
        .rows[0];
      expect(row, c.id).toBeTruthy();
      expect(row.name).toBe(c.name);
      expect(row.version).toBe(c.version);
      expect(new Date(row.updated_at).toISOString()).toBe(c.updated_at);
    }
    // 再同步一次：无变化则 0 条
    const r3 = await sync();
    expect(r3.body.data.fetched).toBe(0);
    expect(await countCustomers()).toBe(3005);
  });

  it("s4 中途失败重跑不重入：游标停在第 3 页尾（300 行），续拉只跑剩下 27 页", async () => {
    await arm();
    await mockConfig({ fault: { from: 4, times: 99, status: 500 } });

    const r1 = await sync();
    expect(r1.status).toBe(502);
    expect(r1.body.code).toBe(502);
    expect(r1.body.msg).toBe("ERP 增量拉取失败");
    const c300 = datasetCustomer("ERP-C-0300");
    const afterFail = (await appGet("/api/status")).body.data;
    expect(afterFail.cursor_id, "失败后游标必须停在最后一页成功落库的位置").toBe("ERP-C-0300");
    expect(afterFail.cursor_ts).toBe(c300.updated_at);
    expect(await countCustomers()).toBe(300);

    await mockConfig({ fault: null });
    await resetStats();
    const r2 = await sync();
    expect(r2.status, r2.text).toBe(200);
    expect(r2.body.data.fetched).toBe(2700);
    expect(r2.body.data.pages).toBe(27);
    const st = await mockStats();
    expect(st.ok_list_responses, "只拉剩余 27 页，不重拉前三页").toBe(27);
    expect(st.first_list_query.updated_since).toBe(c300.updated_at);
    expect(st.first_list_query.cursor).toBe("ERP-C-0300");
    expect(await countCustomers()).toBe(3000);
    expect(await distinctCustomers()).toBe(3000);
  });

  it("s5 空增量不写库：fetched/applied 为 0 且 synced_at 与游标均不变", async () => {
    await arm();
    expect((await sync()).status).toBe(200);
    const before = (await q("SELECT count(*)::int AS n, max(synced_at) AS mx FROM customers")).rows[0];
    const st0 = (await appGet("/api/status")).body.data;
    await resetStats();

    const r = await sync();
    expect(r.status, r.text).toBe(200);
    expect(r.body.data.fetched).toBe(0);
    expect(r.body.data.applied).toBe(0);
    const after = (await q("SELECT count(*)::int AS n, max(synced_at) AS mx FROM customers")).rows[0];
    expect(after.n).toBe(before.n);
    expect(after.mx).toEqual(before.mx);
    const st1 = (await appGet("/api/status")).body.data;
    expect(st1.cursor_ts).toBe(st0.cursor_ts);
    expect(st1.cursor_id).toBe(st0.cursor_id);
    const st = await mockStats();
    expect(st.ok_list_responses).toBe(1);
  });

  it("s6 游标带时间戳：响应、状态接口与 sync_state 表三处一致", async () => {
    await arm();
    const r = await sync();
    expect(r.status, r.text).toBe(200);
    expect(r.body.data.cursor_id).toBe(LAST.id);
    expect(r.body.data.cursor_ts).toBe(LAST.updated_at);
    const st = (await appGet("/api/status")).body.data;
    expect(st.cursor_id).toBe(LAST.id);
    expect(st.cursor_ts).toBe(LAST.updated_at);
    const row = (await q("SELECT cursor_ts, cursor_id FROM sync_state WHERE id = 1")).rows[0];
    expect(row.cursor_id).toBe(LAST.id);
    expect(new Date(row.cursor_ts).toISOString()).toBe(LAST.updated_at);
  });
});

describe("限流与退避：429/503 重试、指数退避上限与不跳页", () => {
  it("b1 429 带 Retry-After 等指定秒后重试同一请求", async () => {
    await arm();
    expect((await sync()).status).toBe(200);
    await addCustomers([
      mkCustomer("ERP-C-9301", { version: 2, updated_at: "2026-12-22T00:00:00.000Z" })
    ]);
    await resetStats();
    await mockConfig({ fault: { from: 1, times: 1, status: 429, retry_after: 1 } });

    const t0 = Date.now();
    const r = await sync();
    const elapsed = Date.now() - t0;
    expect(r.status, r.text).toBe(200);
    expect(r.body.data.fetched).toBe(1);
    expect(elapsed, "Retry-After: 1 必须实际等待 ≥1 秒").toBeGreaterThanOrEqual(950);
    const st = await mockStats();
    expect(st.rate_limited_429).toBe(1);
    expect(st.customer_list_requests).toBe(2);
    expect(st.ok_list_responses).toBe(1);
    expect(await countCustomers()).toBe(3001);
  });

  it("b2 503 指数退避最多重试 4 次：耗尽即 502；两次 503 后第三次成功", async () => {
    await arm();
    expect((await sync()).status).toBe(200);
    await addCustomers([
      mkCustomer("ERP-C-9302", { version: 2, updated_at: "2026-12-22T00:01:00.000Z" })
    ]);

    // 第一段：连续 5 次 503（初次 + 4 次重试）→ 失败 502，退避总时长 ≈ 200+400+800+1600ms
    await resetStats();
    await mockConfig({ fault: { from: 1, times: 5, status: 503 } });
    const t0 = Date.now();
    const r1 = await sync();
    const e1 = Date.now() - t0;
    expect(r1.status).toBe(502);
    expect(r1.body.code).toBe(502);
    expect(r1.body.msg).toBe("ERP 增量拉取失败");
    let st = await mockStats();
    expect(st.customer_list_requests, "初次 + 最多 4 次重试 = 5 次").toBe(5);
    expect(st.server_errors_5xx).toBe(5);
    expect(st.ok_list_responses).toBe(0);
    expect(e1, "指数退避 200/400/800/1600ms 应累计 ≥2.8 秒").toBeGreaterThanOrEqual(2800);
    expect(await countCustomers()).toBe(3000);

    // 第二段：恰好两次 503 后成功（退避 200 + 400ms）
    await resetStats();
    await mockConfig({ fault: { from: 1, times: 2, status: 503 } });
    const t1 = Date.now();
    const r2 = await sync();
    const e2 = Date.now() - t1;
    expect(r2.status, r2.text).toBe(200);
    expect(r2.body.data.fetched).toBe(1);
    st = await mockStats();
    expect(st.customer_list_requests).toBe(3);
    expect(st.server_errors_5xx).toBe(2);
    expect(e2, "退避 200 + 400ms 应累计 ≥550ms").toBeGreaterThanOrEqual(550);
    expect(await countCustomers()).toBe(3001);
  });

  it("b3 退避后不跳页：第 2 页被 429 后重试同一页，250 条新增一条不少", async () => {
    await arm();
    expect((await sync()).status).toBe(200);
    const base = "2026-12-22T01:00:00.000Z";
    const added = Array.from({ length: 250 }, (_, i) =>
      mkCustomer(`ERP-C-7${String(i + 1).padStart(3, "0")}`, {
        name: `退避新客${i + 1}`,
        version: 1,
        updated_at: isoAt(base, i)
      })
    );
    await addCustomers(added);
    await resetStats();
    await mockConfig({ fault: { from: 2, times: 1, status: 429, retry_after: 1 } });

    const t0 = Date.now();
    const r = await sync();
    const elapsed = Date.now() - t0;
    expect(r.status, r.text).toBe(200);
    expect(r.body.data.fetched).toBe(250);
    expect(r.body.data.pages).toBe(3);
    expect(elapsed).toBeGreaterThanOrEqual(950);
    const st = await mockStats();
    expect(st.customer_list_requests, "3 页 + 第 2 页 429 后 1 次重试").toBe(4);
    expect(st.rate_limited_429).toBe(1);
    expect(st.ok_list_responses).toBe(3);

    const got = (
      await q("SELECT count(*)::int AS n, count(DISTINCT customer_id)::int AS d FROM customers WHERE customer_id LIKE 'ERP-C-7%'")
    ).rows[0];
    expect(got).toEqual({ n: 250, d: 250 });
    expect(await countCustomers()).toBe(3250);
    const names = (await q("SELECT name FROM customers WHERE customer_id = $1", [added[249].id])).rows[0];
    expect(names.name).toBe(`退避新客250`);
  });
});
