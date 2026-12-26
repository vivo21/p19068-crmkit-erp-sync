// 版本与乱序 4 例（v1-v4）+ 验签与防重放 4 例（g1-g4）。
// 版本期望来自事件载荷语义；乱序夹具来自 fixtures/erp_events.json（80 对）。
import { describe, expect, it } from "vitest";
import {
  FIXTURES,
  makeEvent,
  postWebhook,
  q,
  resetAll,
  signWebhook
} from "./harness.mts";

const countCustomers = async () =>
  (await q("SELECT count(*)::int AS n FROM customers")).rows[0].n as number;
const countLogs = async () =>
  (await q("SELECT count(*)::int AS n FROM event_log")).rows[0].n as number;
const countConflicts = async () =>
  (await q("SELECT count(*)::int AS n FROM event_conflicts")).rows[0].n as number;

describe("版本与乱序：高版本为准、同版不回退、到达顺序无关", () => {
  it("v1 v5 之后迟到的 v3 拒绝回退，记 skipped", async () => {
    await resetAll();
    const c = "ERP-W-V001";
    const e5 = makeEvent("EV-V-0001A", {
      id: c,
      name: "五版名",
      version: 5,
      updated_at: "2026-12-22T05:00:00.000Z"
    });
    const r1 = await postWebhook(e5);
    expect(r1.status).toBe(200);
    expect(r1.body.data.status).toBe("applied");
    const e3 = makeEvent("EV-V-0001B", {
      id: c,
      name: "三版迟到旧数据",
      version: 3,
      updated_at: "2026-12-22T03:00:00.000Z"
    });
    const r2 = await postWebhook(e3);
    expect(r2.status, r2.text).toBe(200);
    expect(r2.body.data.status).toBe("skipped");
    const row = (await q("SELECT name, version FROM customers WHERE customer_id = $1", [c])).rows[0];
    expect(row).toMatchObject({ name: "五版名", version: 5 });
    const log = (await q("SELECT status, version FROM event_log WHERE event_id = $1", ["EV-V-0001B"]))
      .rows[0];
    expect(log).toMatchObject({ status: "skipped", version: 3 });
    const logs = await countLogs();
    expect(logs).toBe(2);
  });

  it("v2 v5 之后 v6 生效并覆盖字段", async () => {
    await resetAll();
    const c = "ERP-W-V002";
    expect(
      (
        await postWebhook(
          makeEvent("EV-V-0002A", { id: c, name: "五版名", version: 5, updated_at: "2026-12-22T05:00:00.000Z" })
        )
      ).body.data.status
    ).toBe("applied");
    const r = await postWebhook(
      makeEvent("EV-V-0002B", {
        id: c,
        name: "六版名",
        email: "v6@example.test",
        tier: "A",
        version: 6,
        updated_at: "2026-12-22T06:00:00.000Z"
      })
    );
    expect(r.status, r.text).toBe(200);
    expect(r.body.data.status).toBe("applied");
    const row = (await q("SELECT name, email, tier, version, updated_at FROM customers WHERE customer_id = $1", [
      c
    ])).rows[0];
    expect(row).toMatchObject({ name: "六版名", email: "v6@example.test", tier: "A", version: 6 });
    expect(new Date(row.updated_at).toISOString()).toBe("2026-12-22T06:00:00.000Z");
  });

  it("v3 同版本同载荷/不同载荷一律 skipped 幂等（不回写、不新建）", async () => {
    await resetAll();
    const c = "ERP-W-V003";
    const base = {
      id: c,
      name: "同名不动",
      email: "v3@example.test",
      tier: "B",
      version: 5,
      updated_at: "2026-12-22T05:00:00.000Z"
    };
    expect((await postWebhook(makeEvent("EV-V-0003A", base))).body.data.status).toBe("applied");
    const same = await postWebhook(makeEvent("EV-V-0003B", { ...base }));
    expect(same.status).toBe(200);
    expect(same.body.data.status).toBe("skipped");
    const diff = await postWebhook(makeEvent("EV-V-0003C", { ...base, name: "同名但想改" }));
    expect(diff.status).toBe(200);
    expect(diff.body.data.status).toBe("skipped");
    const row = (await q("SELECT name, version, email FROM customers WHERE customer_id = $1", [c])).rows[0];
    expect(row).toMatchObject({ name: "同名不动", version: 5, email: "v3@example.test" });
    expect(await countCustomers()).toBe(1);
    const logs = (
      await q("SELECT event_id, status FROM event_log WHERE event_id LIKE 'EV-V-0003%' ORDER BY event_id")
    ).rows;
    expect(logs).toEqual([
      { event_id: "EV-V-0003A", status: "applied" },
      { event_id: "EV-V-0003B", status: "skipped" },
      { event_id: "EV-V-0003C", status: "skipped" }
    ]);
  });

  it("v4 v 动作先后到终态一致：X(低→高) 与 Y(高→低) 终态相同，80 对乱序夹具终态全为高版", async () => {
    await resetAll();
    const highData = {
      name: "终态一致名",
      email: "final@example.test",
      phone: "+86-139-0000-9000",
      tier: "A",
      status: "active",
      version: 3,
      updated_at: "2026-12-22T09:00:00.000Z"
    };
    const lowData = {
      name: "初版名",
      email: "first@example.test",
      phone: "+86-139-0000-9001",
      tier: "C",
      status: "active",
      version: 2,
      updated_at: "2026-12-22T08:00:00.000Z"
    };
    // X：低版先到、高版后到
    expect((await postWebhook(makeEvent("EV-V-0004X1", { id: "ERP-W-VX", ...lowData }))).body.data.status).toBe(
      "applied"
    );
    expect((await postWebhook(makeEvent("EV-V-0004X2", { id: "ERP-W-VX", ...highData }))).body.data.status).toBe(
      "applied"
    );
    // Y：高版先到、低版后到（乱序）
    expect((await postWebhook(makeEvent("EV-V-0004Y1", { id: "ERP-W-VY", ...highData }))).body.data.status).toBe(
      "applied"
    );
    expect((await postWebhook(makeEvent("EV-V-0004Y2", { id: "ERP-W-VY", ...lowData }))).body.data.status).toBe(
      "skipped"
    );
    const x = (await q("SELECT name, email, phone, tier, status, version, updated_at FROM customers WHERE customer_id = 'ERP-W-VX'")).rows[0];
    const y = (await q("SELECT name, email, phone, tier, status, version, updated_at FROM customers WHERE customer_id = 'ERP-W-VY'")).rows[0];
    for (const row of [x, y]) {
      expect(row).toMatchObject({
        name: highData.name,
        email: highData.email,
        phone: highData.phone,
        tier: highData.tier,
        status: highData.status,
        version: highData.version
      });
      expect(new Date(row.updated_at).toISOString()).toBe(highData.updated_at);
    }
    expect(x).toEqual(y);

    // 80 对乱序夹具：偶对先高后低（乱序到达），奇对先低后高（顺序到达）
    expect(FIXTURES.out_of_order.length).toBe(80);
    for (let k = 0; k < FIXTURES.out_of_order.length; k++) {
      const pair = FIXTURES.out_of_order[k];
      const order = k % 2 === 0 ? [pair.high, pair.low] : [pair.low, pair.high];
      expect((await postWebhook(order[0])).status).toBe(200);
      expect((await postWebhook(order[1])).status).toBe(200);
    }
    const rows = (
      await q(
        "SELECT customer_id, name, email, phone, tier, status, version, updated_at FROM customers WHERE customer_id LIKE 'ERP-W-O%' ORDER BY customer_id"
      )
    ).rows;
    expect(rows.length).toBe(80);
    const expById = new Map<string, any>(FIXTURES.out_of_order.map((p) => [p.high.data.id, p.high.data]));
    let bad = 0;
    for (const row of rows) {
      const exp = expById.get(row.customer_id);
      if (
        !exp ||
        row.name !== exp.name ||
        row.email !== exp.email ||
        row.phone !== exp.phone ||
        row.tier !== exp.tier ||
        row.status !== exp.status ||
        row.version !== exp.version ||
        new Date(row.updated_at).toISOString() !== exp.updated_at
      ) {
        bad++;
      }
    }
    expect(bad, "80 个乱序客户终态必须全部等于高版本载荷").toBe(0);
    const agg = (
      await q(
        "SELECT status, count(*)::int AS n FROM event_log WHERE event_id LIKE 'EV-OOO-%' GROUP BY status ORDER BY status"
      )
    ).rows;
    expect(agg).toEqual([
      { status: "applied", n: 120 },
      { status: "skipped", n: 40 }
    ]);

    // AC4 跨 event_id 并发守卫：不同事件号的高低版本同时到达，应用层「先 if 判版本再写库」
    // 没有行锁/条件 UPDATE 原子保护时会出现旧版本后提交覆盖新版本。40 轮并发对每轮收敛到高版。
    await resetAll();
    const seed = await postWebhook(
      makeEvent("EV-RACE-SEED", { id: "RACE-CUST", version: 5, name: "v5", updated_at: "2026-12-22T05:00:00.000Z" })
    );
    expect(seed.status).toBe(200);
    let badRounds = 0;
    for (let r = 1; r <= 40; r++) {
      const hi = 10 + r * 10;
      const lo = hi - 3;
      const eHi = makeEvent(`EV-RACE-${r}-H`, { id: "RACE-CUST", version: hi, name: `v${hi}` });
      const eLo = makeEvent(`EV-RACE-${r}-L`, { id: "RACE-CUST", version: lo, name: `v${lo}` });
      const rs = await Promise.all([postWebhook(eHi), postWebhook(eLo)]);
      if (!rs.every((x) => x.status === 200)) badRounds++;
      const row = (await q("SELECT version FROM customers WHERE customer_id = $1", ["RACE-CUST"])).rows[0];
      if (!row || Number(row.version) !== hi) badRounds++;
    }
    expect(badRounds, "40 轮跨 event_id 并发高低版本对每轮都必须收敛到高版本").toBe(0);
  });
});

describe("验签与防重放：HMAC-SHA256 与 300 秒时间窗", () => {
  it("g1 正确签名的 HMAC-SHA256 请求通过并生效", async () => {
    await resetAll();
    const e = makeEvent("EV-G-0001", { id: "ERP-W-G001", name: "验签通过", version: 2 });
    const r = await postWebhook(e);
    expect(r.status, r.text).toBe(200);
    expect(r.body.data.status).toBe("applied");
    expect(await countCustomers()).toBe(1);
  });

  it("g2 改一位即 401：改载荷一个字或改签名一位都按签名校验失败拒绝", async () => {
    await resetAll();
    const body = JSON.stringify(
      makeEvent("EV-G-0002", { id: "ERP-W-G002", name: "原载荷名字", version: 2 })
    );
    const { ts, sig } = signWebhook(body);

    const tampered = body.replace("原载荷名字", "原载荷名宇");
    expect(tampered).not.toBe(body);
    const r1 = await postWebhook(tampered, { ts, sig });
    expect(r1.status).toBe(401);
    expect(r1.body).toEqual({ code: 401, msg: "签名校验失败", data: null });

    const last = sig.slice(-1);
    const flipped = sig.slice(0, -1) + (last === "0" ? "1" : "0");
    const r2 = await postWebhook(body, { ts, sig: flipped });
    expect(r2.status).toBe(401);
    expect(r2.body.msg).toBe("签名校验失败");

    expect(await countCustomers()).toBe(0);
    expect(await countLogs()).toBe(0);
    expect(await countConflicts()).toBe(0);
  });

  it("g3 时间戳超出 300 秒窗口 401（过去/未来都拒），窗内正常通过", async () => {
    await resetAll();
    const now = Math.floor(Date.now() / 1000);
    const skews = [-305, -9999, 305];
    for (let i = 0; i < skews.length; i++) {
      const e = makeEvent(`EV-G-0003-${i}`, {
        id: `ERP-W-G003-${i}`,
        name: "越窗事件",
        version: 1
      });
      const r = await postWebhook(e, { ts: now + skews[i] });
      expect(r.status, `skew ${skews[i]}`).toBe(401);
      expect(r.body).toEqual({ code: 401, msg: "时间戳超出允许窗口", data: null });
    }
    expect(await countCustomers()).toBe(0);
    expect(await countLogs()).toBe(0);

    const okEvent = makeEvent("EV-G-0003-OK", { id: "ERP-W-G003-OK", name: "窗内事件", version: 1 });
    const ok = await postWebhook(okEvent, { ts: now - 240 });
    expect(ok.status, ok.text).toBe(200);
    expect(ok.body.data.status).toBe("applied");
    expect(await countCustomers()).toBe(1);
    expect(await countLogs()).toBe(1);
  });

  it("g4 签名头缺失/格式错 400，错签响应一致不区分首位或中位差异，坏 JSON 400", async () => {
    await resetAll();
    const body = JSON.stringify(
      makeEvent("EV-G-0004", { id: "ERP-W-G004", name: "头校验", version: 1 })
    );
    const { ts, sig } = signWebhook(body);

    const noSig = await postWebhook(body, { ts, sig, omitHeaders: ["x-erp-signature"] });
    expect(noSig.status).toBe(400);
    expect(noSig.body).toEqual({ code: 400, msg: "缺少签名头", data: null });
    const noTs = await postWebhook(body, { ts, sig, omitHeaders: ["x-erp-timestamp"] });
    expect(noTs.status).toBe(400);
    expect(noTs.body.msg).toBe("缺少签名头");

    const badSig = await postWebhook(body, { ts, sig: "zzzz" });
    expect(badSig.status).toBe(400);
    expect(badSig.body.code).toBe(400);
    expect(badSig.body.msg).toBe("签名头格式错误");
    const badTs = await postWebhook(body, { ts: "not-a-number", sig });
    expect(badTs.status).toBe(400);
    expect(badTs.body.msg).toBe("签名头格式错误");

    const flipAt = (s: string, pos: number) =>
      s.slice(0, pos) + (s[pos] === "0" ? "1" : "0") + s.slice(pos + 1);
    const w1 = await postWebhook(body, { ts, sig: flipAt(sig, 0) });
    const w2 = await postWebhook(body, { ts, sig: flipAt(sig, 5) });
    expect(w1.status).toBe(401);
    expect(w2.status).toBe(401);
    expect(w1.body).toEqual({ code: 401, msg: "签名校验失败", data: null });
    expect(w2.body).toEqual(w1.body);

    const badJson = await postWebhook("not-json{", {});
    expect(badJson.status).toBe(400);
    expect(badJson.body.code).toBe(400);
    expect(badJson.body.msg).toBe("请求体不是合法 JSON");

    // §3.3 第 1 步空头与第 6 步事件体不合法：均 400 原文且零落库
    const emptySig = await postWebhook(body, { ts, sig: "" });
    expect(emptySig.status).toBe(400);
    expect(emptySig.body).toEqual({ code: 400, msg: "缺少签名头", data: null });

    const badEvents: any[] = [];
    const b1 = makeEvent("EV-BAD-1", { id: "B1" });
    delete (b1 as any).data.id;
    badEvents.push(b1);
    badEvents.push({ ...makeEvent("EV-BAD-2", { id: "B2" }), type: "customer.deleted" });
    badEvents.push(makeEvent("EV-BAD-3", { id: "B3", version: 0 }));
    badEvents.push(makeEvent("EV-BAD-4", { id: "B4", version: 1.5 }));
    const b5 = makeEvent("EV-BAD-5", { id: "B5" });
    delete (b5 as any).data.email;
    badEvents.push(b5);
    badEvents.push(makeEvent("EV-BAD-6", { id: "B6", updated_at: "not-a-date" }));
    badEvents.push({ type: "customer.created", data: makeEvent("x", { id: "B7" }).data });
    for (let i = 0; i < badEvents.length; i++) {
      const rb = await postWebhook(badEvents[i]);
      expect(rb.status, `bad event ${i}: ${rb.text}`).toBe(400);
      expect(rb.body).toEqual({ code: 400, msg: "事件体不合法", data: null });
    }

    expect(await countCustomers()).toBe(0);
    expect(await countLogs()).toBe(0);
    expect(await countConflicts()).toBe(0);
  });
});
