// ERP 客户端：令牌缓存（过期前 60 秒提前刷新、并发单飞）+ 401 重放一次 +
// 429/502/503/504 重试（429 遵守 Retry-After，其余指数退避，最多 4 次）。
import type { Config } from "./config";

export class TokenError extends Error {
  constructor(message = "ERP 令牌获取失败") {
    super(message);
    this.name = "TokenError";
  }
}

export class ErpHttpError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
    this.name = "ErpHttpError";
  }
}

const RETRYABLE = new Set([429, 502, 503, 504]);
const MAX_RETRIES = 4;
const REFRESH_AHEAD_MS = 60_000;

interface TokenCache {
  value: string;
  expiresAt: number;
}

export class ErpClient {
  private cache: TokenCache | null = null;
  private refreshing: Promise<string> | null = null;

  constructor(private readonly cfg: Config) {}

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private async fetchToken(): Promise<string> {
    let r: Response;
    try {
      r = await fetch(`${this.cfg.erpBase}/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          grant_type: "client_credentials",
          client_id: this.cfg.clientId,
          client_secret: this.cfg.clientSecret
        })
      });
    } catch {
      throw new TokenError();
    }
    if (!r.ok) throw new TokenError();
    const j: any = await r.json().catch(() => null);
    if (!j || typeof j.access_token !== "string" || !Number.isFinite(Number(j.expires_in))) {
      throw new TokenError();
    }
    const value = j.access_token as string;
    this.cache = { value, expiresAt: Date.now() + Number(j.expires_in) * 1000 };
    return value;
  }

  // 缓存命中直接返回；进入「过期前 60 秒」窗口视为过期；并发调用合并为同一次取令牌。
  async getToken(force = false): Promise<string> {
    if (!force && this.cache && Date.now() < this.cache.expiresAt - REFRESH_AHEAD_MS) {
      return this.cache.value;
    }
    if (!this.refreshing) {
      this.refreshing = this.fetchToken().finally(() => {
        this.refreshing = null;
      });
    }
    return this.refreshing;
  }

  private async send(path: string, params: Record<string, string | undefined>, token: string): Promise<Response> {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
    }
    const url = `${this.cfg.erpBase}${path}${qs.toString() ? "?" + qs.toString() : ""}`;
    try {
      return await fetch(url, { headers: { authorization: `Bearer ${token}` } });
    } catch {
      throw new ErpHttpError(0, "ERP 网络错误");
    }
  }

  private retryDelay(r: Response, retryIndex: number): number {
    if (r.status === 429) {
      const header = r.headers.get("retry-after");
      if (header !== null && /^\d+$/.test(header.trim())) return Number(header.trim()) * 1000;
    }
    return this.cfg.retryBaseMs * Math.pow(2, retryIndex);
  }

  async requestJson(path: string, params: Record<string, string | undefined> = {}): Promise<any> {
    let authRetried = false;
    let retries = 0;
    for (;;) {
      const usedToken = await this.getToken();
      const r = await this.send(path, params, usedToken);
      if (r.status === 401) {
        if (authRetried) throw new ErpHttpError(401, "ERP 鉴权失败");
        authRetried = true;
        // 并发场景下缓存可能已被别的请求换新：换新就直接重放，同一旧令牌才触发刷新（单飞）
        if (!this.cache || this.cache.value === usedToken) {
          await this.getToken(true);
        }
        continue;
      }
      if (RETRYABLE.has(r.status)) {
        if (retries >= MAX_RETRIES) throw new ErpHttpError(r.status, `ERP 请求失败(${r.status})`);
        const delay = this.retryDelay(r, retries);
        retries++;
        await this.sleep(delay);
        continue;
      }
      if (!r.ok) throw new ErpHttpError(r.status, `ERP 请求失败(${r.status})`);
      return await r.json();
    }
  }

  listCustomers(updatedSince: string, cursor: string | undefined, pageSize: number): Promise<any> {
    return this.requestJson("/api/v1/customers", {
      updated_since: updatedSince,
      cursor,
      limit: String(pageSize)
    });
  }

  getCustomer(id: string): Promise<any> {
    return this.requestJson(`/api/v1/customers/${encodeURIComponent(id)}`);
  }
}
