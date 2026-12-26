// 幂等 5 例（i1-i5）：event_id 幂等、流水表唯一约束、同 id 不同载荷 409 留冲突、
// 新增与更新同键只生效一次、并发同 event_id 只建一行。
// 冲突夹具来自 fixtures/erp_events.json（120 对，SEED=20261225）。
import { describe, expect, it } from "vitest";
import {
  appGet,
  FIXTURES,
  makeEvent,
  postWebhook,
  q,
  resetAll
} from "./harness.mts";

const countCustomers = async () =>
  (await q("SELECT count(*)::int AS n FROM customers")).rows[0].n as number;
const countLogs = async () =>
  (await q("SELECT count(*)::int AS n FROM event_log")).rows[0].n as number;

describe("事件幂等：重推、冲突与并发", () => {
  it("i1 同 event_id 推三次只留一版：后两次 duplicate、库内一行、流水一行 applied", async () => {
    await resetAll();
    const e = makeEvent("EV-I-0001", { id: "ERP-W-I001", name: "幂等客户甲", version: 2 });
    const r1 = await postWebhook(e);
    expect(r1.status, r1.text).toBe(200);
    expect(r1.body.data.status).toBe("applied");
    const r2 = await postWebhook(e);
    expect(r2.status).toBe(200);
    expect(r2.body.data.status).toBe("duplicate");
    const r3 = await postWebhook(e);
    expect(r3.status).toBe(200);
    expect(r3.body.data.status).toBe("duplicate");

    expect(await countCustomers()).toBe(1);
    const row = (await q("SELECT name, version FROM customers WHERE customer_id = $1", ["ERP-W-I001"]))
      .rows[0];
    expect(row).toMatchObject({ name: "幂等客户甲", version: 2 });
    const logs = (await q("SELECT event_id, status, version, customer_id, type FROM event_log ORDER BY id"))
      .rows;
    expect(logs.length).toBe(1);
    expect(logs[0]).toMatchObject({
      event_id: "EV-I-0001",
      status: "applied",
      version: 2,
      customer_id: "ERP-W-I001",
      type: "customer.created"
    });
  });

  it("i2 流水表唯一约束：event_log(event_id) 唯一索引存在，库内重复插入被 23505 拦下", async () => {
    await resetAll();
    const e = makeEvent("EV-I-0002", { id: "ERP-W-I002", name: "唯一约束客户", version: 1 });
    for (let k = 0; k < 5; k++) {
      const r = await postWebhook(e);
      expect(r.status).toBe(200);
    }
    expect(await countLogs()).toBe(1);
    const idx = (
      await q("SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'event_log'")
    ).rows.map((r: any) => r.indexdef as string);
    const uniq = idx.filter((d) => /UNIQUE/i.test(d) && /\(event_id\)/.test(d));
    expect(uniq.length, "event_log(event_id) 必须有唯一索引").toBe(1);

    let errCode: string | null = null;
    try {
      await q(
        "INSERT INTO event_log (event_id, type, customer_id, version, status, payload_hash) VALUES ($1, 'customer.created', 'ERP-X', 1, 'applied', 'probe')",
        ["EV-I-0002"]
      );
    } catch (e: any) {
      errCode = e.code;
    }
    expect(errCode).toBe("23505");
  });

  it("i3 同 id 不同载荷 409 留冲突：120 对冲突夹具逐对验证，原版不被改版覆盖", async () => {
    await resetAll();
    expect(FIXTURES.conflicts.length).toBe(120);
    let applied = 0;
    let conflicted = 0;
    for (const pair of FIXTURES.conflicts) {
      const a = await postWebhook(pair.base);
      expect(a.status, `原版 ${pair.base.event_id}：${a.text}`).toBe(200);
      expect(a.body.data.status).toBe("applied");
      applied++;
      const b = await postWebhook(pair.altered);
      expect(b.status, `改版 ${pair.altered.event_id} 必须 409`).toBe(409);
      expect(b.body.code).toBe(409);
      expect(b.body.msg).toBe("事件载荷与已接收记录不一致");
      conflicted++;
    }
    expect(applied).toBe(120);
    expect(conflicted).toBe(120);
    expect(await countCustomers()).toBe(120);
    expect(await countLogs()).toBe(120);
    const conf = (
      await q("SELECT count(*)::int AS n, count(DISTINCT event_id)::int AS d FROM event_conflicts")
    ).rows[0];
    expect(conf).toEqual({ n: 120, d: 120 });

    for (const pair of FIXTURES.conflicts.slice(0, 5)) {
      const row = (await q("SELECT name, version, updated_at FROM customers WHERE customer_id = $1", [
        pair.base.data.id
      ])).rows[0];
      expect(row.name).toBe(pair.base.data.name);
      expect(row.version).toBe(pair.base.data.version);
      expect(new Date(row.updated_at).toISOString()).toBe(pair.base.data.updated_at);
    }

    // §3.3 冲突列表契约：GET /api/conflicts 默认分页、id DESC 排序、字段集与 pageSize 上限
    const cf1 = await appGet("/api/conflicts");
    expect(cf1.status, cf1.text).toBe(200);
    expect(cf1.body.code).toBe(0);
    expect(cf1.body.data.total).toBe(120);
    expect(cf1.body.data.page).toBe(1);
    expect(cf1.body.data.pageSize).toBe(10);
    expect(cf1.body.data.items.length).toBe(10);
    for (const it of cf1.body.data.items) {
      expect(Object.keys(it).sort()).toEqual(["created_at", "event_id", "id", "reason"]);
      expect(it.reason).toBe("payload_mismatch");
    }
    const expConf = async (limit: number, offset: number) =>
      (await q("SELECT id, event_id FROM event_conflicts ORDER BY id DESC LIMIT $1 OFFSET $2", [limit, offset])).rows;
    expect(cf1.body.data.items.map((x: any) => x.event_id)).toEqual(
      (await expConf(10, 0)).map((r: any) => r.event_id)
    );
    const cf2 = (await appGet("/api/conflicts?page=2&pageSize=10")).body.data;
    expect(cf2.page).toBe(2);
    expect(cf2.items.map((x: any) => x.event_id)).toEqual(
      (await expConf(10, 10)).map((r: any) => r.event_id)
    );
    const cfCap = (await appGet("/api/conflicts?pageSize=500")).body.data;
    expect(cfCap.pageSize).toBe(100);
    expect(cfCap.items.length).toBe(100);

    const stView = await appGet("/api/status");
    const sd = stView.body.data;
    expect(sd.customer_count).toBe(120);
    expect(sd.conflict_count).toBe(120);
    expect(sd.skipped_count).toBe(0);
    expect(sd.failed_count).toBe(120);
  });

  it("i4 新增与更新同键只生效一次：created v1→updated v2 只有一行，重推只增 duplicate", async () => {
    await resetAll();
    const c = "ERP-W-I004";
    const e1 = makeEvent(
      "EV-I-0004A",
      { id: c, name: "最早名字", version: 1, updated_at: "2026-12-20T00:00:00.000Z" },
      { type: "customer.created" }
    );
    const e2 = makeEvent(
      "EV-I-0004B",
      { id: c, name: "更新后名字", version: 2, updated_at: "2026-12-20T01:00:00.000Z" },
      { type: "customer.updated" }
    );
    expect((await postWebhook(e1)).body.data.status).toBe("applied");
    expect((await postWebhook(e2)).body.data.status).toBe("applied");
    expect(await countCustomers()).toBe(1);
    let row = (await q("SELECT name, version, email, updated_at FROM customers WHERE customer_id = $1", [c]))
      .rows[0];
    expect(row.name).toBe("更新后名字");
    expect(row.version).toBe(2);
    expect(new Date(row.updated_at).toISOString()).toBe("2026-12-20T01:00:00.000Z");
    expect(
      (await q("SELECT count(*)::int AS n FROM event_log WHERE customer_id = $1", [c])).rows[0].n
    ).toBe(2);

    expect((await postWebhook(e1)).body.data.status).toBe("duplicate");
    expect((await postWebhook(e2)).body.data.status).toBe("duplicate");
    row = (await q("SELECT name, version FROM customers WHERE customer_id = $1", [c])).rows[0];
    expect(row).toMatchObject({ name: "更新后名字", version: 2 });
    expect(await countCustomers()).toBe(1);
    expect(await countLogs()).toBe(2);
  });

  it("i5 并发同 event_id 只建一行：10 路并发恰 1 个 applied、9 个 duplicate", async () => {
    await resetAll();
    const e = makeEvent("EV-I-0005", { id: "ERP-W-I005", name: "并发幂等客户", version: 3 });
    const results = await Promise.all(Array.from({ length: 10 }, () => postWebhook(e)));
    expect(results.every((r) => r.status === 200), JSON.stringify(results.map((r) => r.status))).toBe(true);
    const outcomes = results.map((r) => r.body?.data?.status);
    expect(outcomes.filter((s) => s === "applied").length).toBe(1);
    expect(outcomes.filter((s) => s === "duplicate").length).toBe(9);
    expect(await countCustomers()).toBe(1);
    const log = (
      await q("SELECT count(*)::int AS n, min(status) AS s FROM event_log WHERE event_id = $1", ["EV-I-0005"])
    ).rows[0];
    expect(log.n).toBe(1);
    expect(log.s).toBe("applied");
  });
});
