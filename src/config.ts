// 运行时配置：全部取环境变量，带本机演示默认值（与 mock-erp / 判分编排一致）。
export interface Config {
  port: number;
  erpBase: string;
  clientId: string;
  clientSecret: string;
  webhookSecret: string;
  pageSize: number;
  retryBaseMs: number;
  timestampSkewSeconds: number;
  pg: { host: string; port: number; user: string; password: string; database: string };
}

function argValue(argv: string[], prefix: string): string | undefined {
  const hit = argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

export function loadConfig(argv: string[] = process.argv, env: NodeJS.ProcessEnv = process.env): Config {
  const port = argValue(argv, "--port=");
  return {
    port: Number(port || env.PORT || 8147),
    erpBase: (env.CRM_ERP_BASE || "http://127.0.0.1:8146").replace(/\/+$/, ""),
    clientId: env.CRM_CLIENT_ID || "crmkit-client",
    clientSecret: env.CRM_CLIENT_SECRET || "crmkit-secret-20261225",
    webhookSecret: env.CRM_WEBHOOK_SECRET || "crmkit-webhook-secret-20261225",
    pageSize: Number(env.CRM_PAGE_SIZE || 100),
    retryBaseMs: Number(env.CRM_RETRY_BASE_MS || 200),
    timestampSkewSeconds: Number(env.CRM_TIMESTAMP_SKEW_SECONDS || 300),
    pg: {
      host: env.PGHOST || "127.0.0.1",
      port: Number(env.PGPORT || 5433),
      user: env.PGUSER || "postgres",
      password: env.PGPASSWORD || "clawhunt123",
      database: env.PGDATABASE || "crmkit"
    }
  };
}
