// 连接池与事务封装：同一页（或同一事件）的写库与游标推进必须在同一个事务里。
import pg from "pg";
import { loadConfig } from "./config";

const cfg = loadConfig();

export const pool = new pg.Pool({
  host: cfg.pg.host,
  port: cfg.pg.port,
  user: cfg.pg.user,
  password: cfg.pg.password,
  database: cfg.pg.database,
  max: 12
});

export type Queryable = Pick<pg.PoolClient, "query">;

export async function withTx<T>(fn: (tx: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const out = await fn(client);
    await client.query("COMMIT");
    return out;
  } catch (e) {
    try {
      await client.query("ROLLBACK");
    } catch {
      /* 回滚失败不掩盖原始错误 */
    }
    throw e;
  } finally {
    client.release();
  }
}
