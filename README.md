# CRM→ERP 客户主数据同步联调（crmkit）：Express 5 + TypeScript 5 + PostgreSQL + React 18 任务包

把 CRM 的客户主数据同步到 ERP：ERP 走 OAuth2 `client_credentials` 令牌、增量分页拉取，并用带
HMAC 签名与时间戳的 webhook 回调推送客户变更。本分支（`main`）是**带缺陷的初始工程**：
单文件 `server.js` 能跑通顺利路径，但令牌不缓存、401 不重放、429/503 不退避、满页末页多发一次
空请求、游标整轮结束才落库、幂等只在进程内 `Set`、没有版本守卫、验签不校时间窗、前端缺状态卡、
冲突分页与同步防连点。

任务说明、契约、判分口径与偏差声明见 `TASK.md`；三轮构建轨迹见 `trajectory.md`；
完整实测台账见 `EVIDENCE.md` 与 `evidence/`；冻结前自查见 `SELF-CHECK.md`；依赖与素材授权见 `SOURCES.md`。

## 分支一览

| 分支 | 内容 |
|---|---|
| `main` | 初始 workspace（`server.js` 基线 + `web/` 基线）＋ `solution/fix.patch`、`alt/fix.patch`、30 例判分器、mock-erp 桩、合成数据、文档与台账 |
| `solution-ref` | 参考解：TypeScript 分层（`server.ts` + `src/`）——令牌缓存/单飞/401 重放一次、429 遵守 `Retry-After` 与指数退避、页事务推进游标、`event_log` 唯一索引占坑、客户行锁版本守卫、`timingSafeEqual` 验签、前端状态卡/冲突翻页/防连点 |
| `alt-ref` | 第二正确实现：`jsonb_to_recordset` 整页批量 upsert、条件 `UPDATE ... WHERE version < $n` 版本守卫、先查后插幂等、UPSERT 推进游标；同跑 30 例全过 |
| `evade-1` | 规避样本：跳过版本守卫按到达顺序覆盖（被 `v1/v3/v4` 拦住） |
| `evade-2` | 规避样本：省略时间戳窗口且签名只比前 16 位（被 `g2/g3` 拦住） |
| `evade-3` | 规避样本：429/503 不退避直接失败（被 `b1/b2/b3` 拦住） |

判分资产（`verifier/` 8 文件、`vitest.config.ts`、`mock-erp/` 2 文件、`fixtures/`、`migrations/`、
`scripts/` 3 文件、`package.json`、`package-lock.json`、`tsconfig.json`）在六个分支逐字节一致，
逐文件 sha256 与聚合值见 `EVIDENCE.md §1`。任务说明与证据只在 `main`；其余分支只带同一份代码树与判分资产。

## 本机启动

已验证环境：Node.js 22.23.4、npm 10.9.9、PostgreSQL 17.6（127.0.0.1:5433）。
连接参数可用 `PGHOST`、`PGPORT`、`PGUSER`、`PGPASSWORD`、`PGDATABASE` 覆盖，默认值见
`scripts/migrate.js` 与 `verifier/harness.mts`。

```bash
npm ci
node scripts/migrate.js          # 库不存在会自动创建；建表幂等
node scripts/seed.mjs            # 仅演示复位：清空四张表并复位 mock-erp（判分器不用它）
node mock-erp/server.js --port=8146
node server.js --port=8147       # main 基线入口；参考解/第二实现/规避分支为 server.ts
# npm run server:ts              # 有 server.ts 时用 tsx 启动同一端口 8147
npm --prefix web ci
npm --prefix web run build       # 前端产物 web/dist
```

## 运行判分器

```bash
bash verifier/run.sh
```

判分编排自动完成：`DROP DATABASE IF EXISTS crmkit WITH (FORCE)` 重建空库 → 迁移建表 → 起 mock-erp（8146）→
按 `server.ts` 是否存在选入口并起被测服务（8147）→ 串行跑 5 个测试文件 30 例 → 收进程。
只需 PostgreSQL 在 127.0.0.1:5433 且 8146 / 8147 端口空闲；每次判分会删除并重建 `crmkit` 库。

## 目录

- `server.js`：基线单文件服务（仅 `main`）
- `solution/fix.patch`、`alt/fix.patch`：以 `main` 为基线的两份补丁（仅 `main`）；其余分支的解已直接落在 `server.ts` + `src/` + `web/src/App.tsx`
- `migrations/001_crmkit.sql`：四张表与索引（`customers`、`event_log`、`event_conflicts`、`sync_state`）
- `scripts/`：`gen_fixtures.mjs` 确定性造数（SEED=20261225）、`migrate.js`、`seed.mjs`
- `mock-erp/`：对端桩服务（令牌、增量分页、单客户查询、故障/限流/令牌失效注入）与 `data/customers.json`
- `fixtures/erp_events.json`：120 对冲突事件 + 80 对乱序事件
- `verifier/`：`run.sh` 入口、`harness.mts` 工具、`global-setup.mts` 编排、5 个测试文件 30 例
- `web/`：React 18 + Vite 5 前端（`src/App.tsx` 页面、`src/api.ts` 已给定接口客户端）
- `evidence/`：8 份分支/补丁台账、全新克隆复验与规避复跑台账（`evidence/clone/`）、5 个判分加固变异探针的补丁与台账（`evidence/probes/`）、2027-01-02 独立运行验证记录（`evidence/runs-20270102/`）
- `VERIFY-20270102.md`：独立运行验证与版本定位（2027-01-02，回应订单消息 #7304：AC→文件/行号定位、可直接查看的预览链接、环境版本/复现步骤/预期与实际结果）
