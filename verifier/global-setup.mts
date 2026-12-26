// 判分编排：空库重建 → 建表 → 起 mock-erp（8146）→ 起被测服务（8147）→ 就绪标记。
// 每次运行都 DROP DATABASE ... WITH (FORCE) 重建 crmkit，杜绝切换分支/旧数据残留导致的假红假绿。
import { spawnSync } from "node:child_process";
import { adminConn, resolveEntry, APP_PORT, MOCK_PORT, startApp, startMock, stopProc } from "./harness.mts";

function sh(cmd: string, args: string[]): void {
  const r = spawnSync(cmd, args, {
    cwd: process.cwd(),
    shell: true,
    encoding: "utf8",
    timeout: 120000,
    env: {
      ...process.env,
      PGHOST: "127.0.0.1",
      PGPORT: "5433",
      PGUSER: "postgres",
      PGPASSWORD: "clawhunt123",
      PGDATABASE: "crmkit"
    }
  });
  if ((r.status ?? -1) !== 0) throw new Error(`${cmd} ${args.join(" ")} 失败：${r.stdout}\n${r.stderr}`);
}

export default async function setup({ provide }: { provide: (key: string, value: unknown) => void }) {
  const admin = adminConn();
  await admin.connect();
  await admin.query("DROP DATABASE IF EXISTS crmkit WITH (FORCE)");
  await admin.query("CREATE DATABASE crmkit");
  await admin.end();

  sh("node", ["scripts/migrate.js"]);

  const mock = await startMock();
  const entry = process.env.VERIFIER_ENTRY || resolveEntry();
  let app = null;
  try {
    app = await startApp(APP_PORT, entry);
  } catch (e) {
    await stopProc(mock, MOCK_PORT);
    throw e;
  }

  provide("ready", { appPort: APP_PORT, mockPort: MOCK_PORT, node: process.version, entry });

  return async () => {
    await stopProc(app, APP_PORT);
    await stopProc(mock, MOCK_PORT);
  };
}
