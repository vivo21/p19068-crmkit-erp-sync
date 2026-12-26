// @vitest-environment jsdom
// UI 3 例（u1-u3）：状态卡显示游标与失败数、冲突列表翻页、手动同步防连点。
// jsdom 直接渲染 App，fetch 全程打桩，不依赖真实服务。
import { beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { App } from "../web/src/App";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Route = { path: string; init?: RequestInit };
type Handler = (r: Route) => Promise<{ status?: number; body: unknown }> | { status?: number; body: unknown };

function mockFetch(routes: Record<string, Handler>) {
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    const raw = String(url);
    const path = raw.replace(/^https?:\/\/[^/]+/, "");
    const key = Object.keys(routes)
      .sort((a, b) => b.length - a.length)
      .find((k) => path === k || path.startsWith(k + "?") || path.startsWith(k + "/"));
    const handler = key ? routes[key] : undefined;
    const out = handler ? await handler({ path, init }) : { body: { code: 0, msg: "ok", data: null } };
    const status = out.status ?? 200;
    const text = JSON.stringify(out.body);
    return {
      ok: status < 400,
      status,
      json: async () => out.body,
      text: async () => text
    } as Response;
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

async function renderApp() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(React.createElement(App, {}));
  });
  return { container, root };
}

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

const statusBody = (failed = 3, cursor = "2026-12-20T08:00:00.000Z") => ({
  body: {
    code: 0,
    msg: "ok",
    data: {
      cursor_ts: cursor,
      cursor_id: "ERP-C-3000",
      last_synced_at: "2026-12-20T08:00:01.000Z",
      customer_count: 3000,
      event_count: 5,
      skipped_count: failed > 1 ? 2 : 0,
      conflict_count: failed > 1 ? 1 : 0,
      failed_count: failed,
      last_error: null
    }
  }
});
const customersBody = () => ({
  body: {
    code: 0,
    msg: "ok",
    data: {
      items: [
        { customer_id: "ERP-C-0001", name: "韩天宇", email: "customer0001@example.test", tier: "C", status: "active", version: 2, updated_at: "2026-12-01T00:00:00.000Z" }
      ],
      total: 1,
      page: 1,
      pageSize: 20
    }
  }
});
const conflictsBody = (page: number) => {
  const total = 23;
  const size = 10;
  const start = (page - 1) * size;
  const count = Math.max(0, Math.min(size, total - start));
  return {
    body: {
      code: 0,
      msg: "ok",
      data: {
        items: Array.from({ length: count }, (_, i) => ({
          id: start + i + 1,
          event_id: `EV-CONFLICT-${String(start + i + 1).padStart(3, "0")}`,
          reason: "payload_mismatch",
          created_at: "2026-12-22T00:00:00.000Z"
        })),
        total,
        page,
        pageSize: size
      }
    }
  };
};

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("UI：状态卡、冲突翻页与防连点", () => {
  it("u1 状态卡显示游标与失败数", async () => {
    mockFetch({
      "/api/status": () => statusBody(3, "2026-12-20T08:00:00.000Z"),
      "/api/customers": customersBody,
      "/api/conflicts": () => conflictsBody(1)
    });
    const { container } = await renderApp();
    const card = container.querySelector("[data-testid=\"status-card\"]");
    expect(card, "必须渲染状态卡").not.toBeNull();
    const cursorEl = container.querySelector("[data-testid=\"status-cursor\"]");
    const failedEl = container.querySelector("[data-testid=\"status-failed\"]");
    expect(cursorEl?.textContent ?? "").toContain("2026-12-20T08:00:00.000Z");
    expect(failedEl?.textContent ?? "").toContain("3");
  });

  it("u2 冲突列表翻页：下一页/上一页取对应页数据，页码与按钮禁用态正确", async () => {
    mockFetch({
      "/api/status": () => statusBody(23),
      "/api/customers": customersBody,
      "/api/conflicts": (r) => {
        const u = new URL(r.path, "http://127.0.0.1");
        const page = Number(u.searchParams.get("page") || "1");
        return conflictsBody(page);
      }
    });
    const { container } = await renderApp();
    const rows = () => container.querySelectorAll("[data-testid=\"conflict-row\"]");
    const pageLabel = () => container.querySelector("[data-testid=\"conflict-page\"]")?.textContent ?? "";
    const next = () => container.querySelector("[data-testid=\"conflict-next\"]") as HTMLButtonElement | null;
    const prev = () => container.querySelector("[data-testid=\"conflict-prev\"]") as HTMLButtonElement | null;

    expect(rows().length).toBe(10);
    expect(rows()[0].textContent).toContain("EV-CONFLICT-001");
    expect(pageLabel()).toContain("1 / 3");
    expect(prev()?.disabled).toBe(true);
    expect(next()?.disabled).toBe(false);

    await act(async () => {
      next()!.click();
    });
    expect(rows().length).toBe(10);
    expect(rows()[0].textContent).toContain("EV-CONFLICT-011");
    expect(pageLabel()).toContain("2 / 3");
    expect(prev()?.disabled).toBe(false);

    await act(async () => {
      next()!.click();
    });
    expect(rows().length).toBe(3);
    expect(rows()[0].textContent).toContain("EV-CONFLICT-021");
    expect(pageLabel()).toContain("3 / 3");
    expect(next()?.disabled).toBe(true);

    await act(async () => {
      prev()!.click();
    });
    expect(pageLabel()).toContain("2 / 3");
    expect(rows()[0].textContent).toContain("EV-CONFLICT-011");
  });

  it("u3 手动同步防连点：在途即禁用，连点只发 1 次 POST，完成后恢复", async () => {
    let syncCalls = 0;
    let release: (() => void) | null = null;
    mockFetch({
      "/api/status": () => statusBody(0),
      "/api/customers": customersBody,
      "/api/conflicts": () => conflictsBody(1),
      "/api/sync": () => {
        syncCalls++;
        return new Promise((resolve) => {
          release = () =>
            resolve({ status: 200, body: { code: 0, msg: "ok", data: { pages: 1, fetched: 0, applied: 0 } } });
        });
      }
    });
    const { container } = await renderApp();
    const btn = () => container.querySelector("[data-testid=\"sync-btn\"]") as HTMLButtonElement | null;
    expect(btn(), "必须渲染手动同步按钮").not.toBeNull();
    expect(btn()!.disabled).toBe(false);

    await act(async () => {
      btn()!.click();
    });
    expect(btn()!.disabled, "同步在途时按钮必须禁用").toBe(true);
    expect(syncCalls).toBe(1);
    await act(async () => {
      btn()!.click();
      btn()!.click();
    });
    expect(syncCalls, "连点不得重复发同步请求").toBe(1);

    await flush();
    await act(async () => {
      release?.();
      await new Promise((r) => setTimeout(r, 0));
    });
    await flush();
    expect(btn()!.disabled, "同步结束后按钮恢复可用").toBe(false);
    expect(syncCalls).toBe(1);
  });
});
