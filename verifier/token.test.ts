// 令牌 5 例（t1-t5）：client_credentials 缓存、过期前 60 秒提前刷新、
// 旧令牌 401 自动重取并只重放一次、并发共享同一次取令牌、取令牌失败 503 不前移游标。
import { describe, expect, it } from "vitest";
import {
  addCustomers,
  appGet,
  appPost,
  isoAt,
  mkCustomer,
  mockConfig,
  mockPost,
  mockStats,
  q,
  resetAll,
  resetStats
} from "./harness.mts";

const sync = () => appPost("/api/sync");
const status = async () => (await appGet("/api/status")).body.data;
const countCustomers = async () =>
  (await q("SELECT count(*)::int AS n FROM customers")).rows[0].n as number;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("令牌：缓存、401 重放与失败不前移", () => {
  it("t1 首次取令牌并缓存至过期前 60 秒（30 页复用 1 次，临近过期提前刷新）", async () => {
    await resetAll();
    // TTL=68 秒：过期前 60 秒刷新 → 有效缓存窗口 8 秒，留足首轮全量同步的耗时余量
    await mockConfig({ expires_in: 68 });
    const first = await sync();
    expect(first.status, first.text).toBe(200);
    const s1 = await mockStats();
    expect(s1.token_calls, "30 页只应取一次令牌").toBe(1);
    expect(first.body.data.pages).toBe(30);
    expect(first.body.data.fetched).toBe(3000);

    await resetStats();
    const second = await sync();
    expect(second.status, second.text).toBe(200);
    const s2 = await mockStats();
    expect(s2.token_calls, "缓存有效期内不得再取令牌").toBe(0);

    // 距签发约 8.3 秒后，已进入「过期前 60 秒」窗口：必须提前刷新
    await sleep(8300);
    const third = await sync();
    expect(third.status, third.text).toBe(200);
    const s3 = await mockStats();
    expect(s3.token_calls, "临近过期必须提前刷新一次").toBe(1);
  }, 30000);

  it("t2 旧令牌 401 自动重取并成功（只重取一次、只重放一次）", async () => {
    await resetAll();
    expect((await sync()).status).toBe(200);
    await resetStats();
    await addCustomers([
      mkCustomer("ERP-C-9001", { version: 2, updated_at: isoAt("2026-12-21T00:00:00.000Z", 1) })
    ]);
    await mockPost("/_control/tokens/invalidate");
    const r = await sync();
    expect(r.status, r.text).toBe(200);
    expect(r.body.data.fetched).toBe(1);
    const st = await mockStats();
    expect(st.unauthorized_401, "旧令牌应被对端拒绝一次").toBe(1);
    expect(st.token_calls, "401 后应自动重取一次令牌").toBe(1);
    expect(st.customer_list_requests, "一次 401 + 一次重放成功").toBe(2);
    expect(await countCustomers()).toBe(3001);
  });

  it("t3 401 后重放只一次：不重放两次也不死循环", async () => {
    await resetAll();
    expect((await sync()).status).toBe(200);
    await resetStats();
    await addCustomers([
      mkCustomer("ERP-C-9101", { updated_at: isoAt("2026-12-21T00:01:00.000Z", 1) }),
      mkCustomer("ERP-C-9102", { updated_at: isoAt("2026-12-21T00:01:00.000Z", 1) })
    ]);
    await mockPost("/_control/tokens/invalidate");
    const r = await sync();
    expect(r.status, r.text).toBe(200);
    expect(r.body.data.fetched).toBe(2);
    const st = await mockStats();
    expect(st.unauthorized_401).toBe(1);
    expect(st.token_calls).toBe(1);
    expect(st.customer_list_requests, "1 次被拒 + 1 次重放").toBe(2);
    expect(st.ok_list_responses).toBe(1);
    expect(await countCustomers()).toBe(3002);
  });

  it("t4 并发 10 个请求共用同一次取令牌（旧令牌 401 后合并刷新）", async () => {
    await resetAll();
    expect((await sync()).status).toBe(200);
    await resetStats();
    await mockPost("/_control/tokens/invalidate");
    const ids = Array.from({ length: 10 }, (_, i) => `ERP-C-${String(i + 1).padStart(4, "0")}`);
    const results = await Promise.all(ids.map((id) => appGet(`/api/customers/remote/${id}`)));
    results.forEach((r, i) => {
      expect(r.status, r.text).toBe(200);
      expect(r.body.data.id).toBe(ids[i]);
      expect(r.body.data.name).toBeTruthy();
    });
    const st = await mockStats();
    expect(st.token_calls, "10 个并发请求只允许取一次令牌").toBe(1);
    expect(st.unauthorized_401).toBe(10);
    expect(st.customer_get_requests, "10 次被拒 + 10 次重放").toBe(20);

    // §3.3 单客户远程查询契约：404 文案与取令牌失败 503 文案
    const r404 = await appGet("/api/customers/remote/DOES-NOT-EXIST");
    expect(r404.status, r404.text).toBe(404);
    expect(r404.body).toEqual({ code: 404, msg: "对端客户不存在", data: null });

    await mockConfig({ token_fail: 500 });
    await mockPost("/_control/tokens/invalidate");
    try {
      const r503 = await appGet("/api/customers/remote/ERP-C-0001");
      expect(r503.status, r503.text).toBe(503);
      expect(r503.body).toEqual({ code: 503, msg: "ERP 令牌获取失败", data: null });
    } finally {
      await mockConfig({ token_fail: null });
    }
  });

  it("t5 取令牌失败返回 503 且不前移游标", async () => {
    await resetAll();
    expect((await sync()).status).toBe(200);
    const before = await status();
    await resetStats();
    await addCustomers([
      mkCustomer("ERP-C-9201", { updated_at: isoAt("2026-12-21T00:02:00.000Z", 1) }),
      mkCustomer("ERP-C-9202", { updated_at: isoAt("2026-12-21T00:02:00.000Z", 2) }),
      mkCustomer("ERP-C-9203", { updated_at: isoAt("2026-12-21T00:02:00.000Z", 3) })
    ]);
    await mockPost("/_control/tokens/invalidate");
    await mockConfig({ token_fail: 500 });
    const r = await sync();
    expect(r.status).toBe(503);
    expect(r.body.code).toBe(503);
    expect(r.body.msg).toBe("ERP 令牌获取失败");
    const after = await status();
    expect(after.cursor_id).toBe(before.cursor_id);
    expect(after.cursor_ts).toBe(before.cursor_ts);
    expect(await countCustomers()).toBe(3000);

    await mockConfig({ token_fail: null });
    const r2 = await sync();
    expect(r2.status, r2.text).toBe(200);
    expect(r2.body.data.fetched).toBe(3);
    expect(await countCustomers()).toBe(3003);
  });
});
