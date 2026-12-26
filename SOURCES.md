# 来源与授权说明（SOURCES）

## 1. 自写内容

除第 2 节列出的第三方开源依赖外，本任务包全部内容为本单原创编写，无外部模板、无搬运代码：

- `server.js`（基线）、`server.ts` + `src/`（参考解/第二实现/规避样本）、`web/`（React 页面与 API 客户端）；
- `mock-erp/server.js`（对端桩）与 `scripts/gen_fixtures.mjs`（确定性造数）、`scripts/migrate.js`、`scripts/seed.mjs`；
- `migrations/001_crmkit.sql`；`verifier/` 下 8 个文件（5 个测试文件 30 例 + `harness.mts` + `global-setup.mts` + `run.sh`）；
- `solution/fix.patch`、`alt/fix.patch`、`TASK.md`、`trajectory.md`、`EVIDENCE.md`、`SELF-CHECK.md`、`README.md`、本文件与 `MANIFEST.sha256`。

## 2. 第三方依赖与许可证（读自本机安装版本的 `package.json`）

根 `node_modules`（后端 + 判分器，`package-lock.json` 锁定）：

| 包 | 版本 | 许可证 |
|---|---|---|
| express | 5.1.0 | MIT |
| pg | 8.13.1 | MIT |
| typescript | 5.7.2 | Apache-2.0 |
| tsx | 4.19.2 | MIT |
| vitest | 2.1.8 | MIT |
| jsdom | 25.0.1 | MIT |
| react / react-dom | 18.3.1 | MIT |
| @types/express | 5.0.0 | MIT |
| @types/node | 22.10.2 | MIT |
| @types/pg | 8.11.10 | MIT |
| @types/react | 18.3.12 | MIT |
| @types/react-dom | 18.3.1 | MIT |

`web/node_modules`（前端构建，`web/package-lock.json` 锁定）：

| 包 | 版本 | 许可证 |
|---|---|---|
| react / react-dom | 18.3.1 | MIT |
| vite | 5.4.11 | MIT |
| @vitejs/plugin-react | 4.3.4 | MIT |
| typescript | 5.7.2 | Apache-2.0 |

按安装树逐包统计（读 `license` 字段）：

- 根：189 个包——MIT 170、ISC 10、Apache-2.0 3、BSD-3-Clause 3、BSD-2-Clause 2、MIT-0 1；
- 前端：68 个包——MIT 58、ISC 5、Apache-2.0 2、BSD-3-Clause 1、CC-BY-4.0 1（`caniuse-lite` 的浏览器数据）、
  UNKNOWN 1（本地工作区包 `crmkit` 自身，`file:..`，无 `license` 字段，随本仓库同许可）。
- 未安装 zod、node-fetch（请求体校验为手写，HTTP 用 Node 22 内置 `fetch`），与竞标清单的差异已写入 `TASK.md §10`。
- 全部为宽松许可证（MIT / ISC / Apache-2.0 / BSD / MIT-0）与数据许可 CC-BY-4.0；未见 GPL / LGPL / AGPL 依赖。

## 3. 数据与凭证

- 3,000 客户由 `scripts/gen_fixtures.mjs`（`SEED=20261225`，mulberry32 伪随机）确定性合成：
  `mock-erp/data/customers.json`，sha256 `46720fa41ad1412b7a1a5e198a7bfcdea1a5a3054a41af5ab42d2c51497df088`；
- 120 对冲突事件 + 80 对乱序事件由同一脚本合成：`fixtures/erp_events.json`，
  sha256 `e0242a0cb56cad9a13c75c51c75014e0d5b2a9d92969be6ce998a76ed30a1000`；
- 姓名由固定字表拼出（如「韩天宇」「赵一鸣」），邮箱统一 `@example.test`，手机号使用测试号段 `+86-138-0000-xxxx` /
  `+86-139-0000-xxxx`；无真实个人信息、无真实公司名称、无真实客户数据；
- 测试用凭据（`crmkit-client` / `crmkit-secret-20261225` / `crmkit-webhook-secret-20261225` 与本地 PostgreSQL
  测试实例口令）均为合成字符串，只用于本机测试实例，不对应任何生产账号或线上服务；
- 未使用任何第三方语料或受限素材。

## 4. 授权声明

本任务包供本单交付与验收使用；第三方依赖按各自许可证分发（保留其版权与许可声明，详见各包 `LICENSE` 文件）；
合成数据与自写代码可随任务包用于评测、复核与教学演示。
