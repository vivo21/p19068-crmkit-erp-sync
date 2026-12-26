# 证据链（EVIDENCE）

全部命令在 Windows 11 + Git Bash 下执行，仓库 `D:/ClawHunt/deliverables/p19068-crmkit-erp-sync`。
台账 JSON 为 `vitest run --reporter=json` 原始输出（含 `assertionResults` 与 `failureMessages`）。

## 0. 环境台账

| 项 | 实测值 | 来源 |
|---|---|---|
| OS / Shell | win32 / Git Bash（Node 子进程 `spawn`，Windows 下 `taskkill /T /F` 收进程树） | `verifier/harness.mts:312-321` |
| Node / npm | v22.23.4 / 10.9.9 | `node -v`、`npm -v` |
| PostgreSQL | 17.6（127.0.0.1:5433，库 `crmkit`） | `SELECT version()` |
| 后端依赖 | express 5.1.0、pg 8.13.1、typescript 5.7.2、tsx 4.19.2 | 根 `node_modules/*/package.json` |
| 判分依赖 | vitest 2.1.8、jsdom 25.0.1、react 18.3.1、react-dom 18.3.1 | 同上 |
| 前端构建 | vite 5.4.11、@vitejs/plugin-react 4.3.4 | `web/node_modules/*/package.json` |
| 端口 | 被测服务 8147、mock-erp 8146 | `verifier/harness.mts:11-12` |

## 1. 素材哈希与判分资产逐字节一致

素材（`main`，worktree 与 git blob 同字节，LF）：

| 文件 | sha256 |
|---|---|
| `mock-erp/data/customers.json`（3,000 客户） | `46720fa41ad1412b7a1a5e198a7bfcdea1a5a3054a41af5ab42d2c51497df088` |
| `fixtures/erp_events.json`（120 冲突 + 80 乱序） | `e0242a0cb56cad9a13c75c51c75014e0d5b2a9d92969be6ce998a76ed30a1000` |
| `migrations/001_crmkit.sql` | `924026bcba9dc95f8507a5d3d2209aa05b90b343b57b0203139b317251c022dc` |

造数确定性：`node scripts/gen_fixtures.mjs` 输出
`{"seed":20261225,"customers":3000,"same_timestamp_block":150,"first_updated_at":"2026-12-01T00:00:00.000Z","last_updated_at":"2026-12-02T00:47:29.000Z","conflict_pairs":120,"out_of_order_pairs":80}`，
重跑后 `git status --short` 无已跟踪文件被改动。

判分资产 19 个文件在 `main`、`solution-ref`、`alt-ref`、`evade-1`、`evade-2`、`evade-3` 六分支逐字节一致
（`git show <分支>:<路径>` 字节的 sha256 完全相同）：

| 文件 | sha256 |
|---|---|
| `verifier/global-setup.mts` | `6e958549629bbf860c06eabd0013fbb83e1e6126912e4bbacb5ee0a5db45657f` |
| `verifier/harness.mts` | `92f137417850ad1ea852f539dceac85ea75172bf5245a4ecc813fcffe4f6177a` |
| `verifier/idem.test.ts` | `0b0253014ac6e0f5e4bdd2068d4e52cb63cd627d7be86f47daa36c98a076d678` |
| `verifier/run.sh` | `59cb4f62dbeef89d979eb09497b37c17a9e60e75051aad5eaddca3127d8d4fb0` |
| `verifier/sync.test.ts` | `c42d8e7cd148d971a2f23eb39f040c9e7da3e67956a754190866ecf75a489c0f` |
| `verifier/token.test.ts` | `71dff97c206ba360bb129ed130cab3586395d950975765fd3b354da4ae0ff0f8` |
| `verifier/ui.test.ts` | `ae858553fe799023d471ad79b6ed5f180e33d38d2c290ee432f08bf7c0a0c703` |
| `verifier/webhook.test.ts` | `137d19388f03a4be4ae2f2df3c61e7e98f42ce4c728bb46a7d7b2ab38c7835f2` |
| `vitest.config.ts` | `78b5006fe9a289814f108eba227d887dc809f93681d5d74383faa2b56a79f294` |
| `mock-erp/server.js` | `155f0f79ba22dd6da500cbc9cdf8a55a63286fe7c65dcebd6365601ff9db0b9c` |
| `mock-erp/data/customers.json` | `46720fa41ad1412b7a1a5e198a7bfcdea1a5a3054a41af5ab42d2c51497df088` |
| `fixtures/erp_events.json` | `e0242a0cb56cad9a13c75c51c75014e0d5b2a9d92969be6ce998a76ed30a1000` |
| `migrations/001_crmkit.sql` | `924026bcba9dc95f8507a5d3d2209aa05b90b343b57b0203139b317251c022dc` |
| `scripts/gen_fixtures.mjs` | `2821c6b3245f75bfc2aec3c204a567ca7e8b6c845346aaed5093e15cf6790dc9` |
| `scripts/migrate.js` | `1f729d55313cec74313d3bc4dbf932cc322d545c0dd50931b3bbd6100cc9278d` |
| `scripts/seed.mjs` | `e7307652b49486e0fc891bb597bc71d69c35f2e06dce14571ccd3f0b18f7c6fd` |
| `package.json` | `62beb0ef20ba78d04633d9b59f32bb739b6be704b4ea12b8ec9f998a9f61ab6a` |
| `package-lock.json` | `53ec32e80ec52427cc5b5e6bbd6f5708f57f139ffccb8676aa87f6ada246715b` |
| `tsconfig.json` | `27272b79aa65ef8a46f03027b0837e3e578018e9577d32c33cd4da1f73338979` |

聚合口径：对上表 19 行按路径升序拼成 `sha256sum` 格式文本（`<hex>  <path>\n`）后取 sha256 =
`c40a28c2dc52330f8f9642b37a355203cc5d82feacd9a594224ce20254a5fb67`，六分支均为该值。

## 2. 全新空目录 clone 复验

```
git clone --no-local D:/ClawHunt/deliverables/p19068-crmkit-erp-sync _p19068-clone-check
cd _p19068-clone-check && npm ci --prefer-offline --no-audit --no-fund   # added 205 packages
```

对每个状态执行 `npx vitest run --config vitest.config.ts --reporter=json --outputFile=<名字>.json`，
台账副本在 `evidence/clone/`：

| 克隆内状态 | 通过/失败 | 耗时 | 台账 |
|---|---|---|---|
| `main`（基线，入口 `server.js`） | 8 / 22 | 31s | `evidence/clone/baseline.json` |
| `solution-ref`（入口 `server.ts`） | 30 / 0 | 48s | `evidence/clone/solution-ref.json` |
| `alt-ref` | 30 / 0 | 40s | `evidence/clone/alt-ref.json` |
| `main` + `git apply solution/fix.patch` | 30 / 0 | 47s | `evidence/clone/main+fix-patch.json` |
| `main` + `git apply alt/fix.patch` | 30 / 0 | 40s | `evidence/clone/main+alt-patch.json` |

上表 5 份与 6 份规避复跑台账均产自最终加固后 `main` 提交的全新 `--no-local` 克隆
（`D:/ClawHunt/tmp/_p19068-clone-check`，PostgreSQL 17.6 @ 127.0.0.1:5433 原生端口，verifier 未改任何端口或配置）；
`evidence/clone/repeat-evade-{1,2,3}-{1,2}.json` 实测耗时 41–46s，红集与主台账完全一致。

- `git apply --check solution/fix.patch` 与 `git apply --check alt/fix.patch` 退出码 0；
  两份补丁应用后 `git apply -R <补丁>` 能干净还原（`git status --short` 空）。
- 前端构建：`npm --prefix web ci --prefer-offline`（added 68 packages in 15s）后
  `npm --prefix web run build` 在加固后全新克隆复跑成功（产物哈希名与字节数不变）。
- 类型检查：`solution-ref` 与 `alt-ref` 上 `npx tsc --noEmit` 退出码均为 0（入口 `server.ts` + `src/` + `web/src/`）。
- 克隆根 `main` 工作区始终干净；基线分支入口由 `verifier/harness.mts:264-268` 按 `server.ts` 是否存在自动选择。

## 3. 八份判分台账（同版 verifier，空库重建后重跑）

矩阵命令（工作仓内，每分支切换后执行；执行前确保 8146 / 8147 未被占用）：

```bash
git checkout <分支>   # 在独立工作树或克隆内串行切换；补丁通道先回到 main 再 git apply
npx vitest run --config vitest.config.ts --reporter=json --outputFile=<台账路径>.json
```

| 分支/状态 | 通过 | 失败 | 红集 | 台账 |
|---|---|---|---|---|
| `main` | 8 | 22 | `t1 t2 t3 t4 s2 s4 b1 b2 b3 i1 i2 i3 i4 i5 v1 v3 v4 g3 g4 u1 u2 u3` | `evidence/baseline-results.json` |
| `solution-ref` | 30 | 0 | — | `evidence/ledger-solution-ref.json` |
| `alt-ref` | 30 | 0 | — | `evidence/ledger-alt-ref.json` |
| `evade-1` | 27 | 3 | `v1 v3 v4` | `evidence/ledger-evade-1.json` |
| `evade-2` | 28 | 2 | `g2 g3` | `evidence/ledger-evade-2.json` |
| `evade-3` | 27 | 3 | `b1 b2 b3` | `evidence/ledger-evade-3.json` |
| `main` + `solution/fix.patch` | 30 | 0 | — | `evidence/ledger-main+fix-patch.json` |
| `main` + `alt/fix.patch` | 30 | 0 | — | `evidence/ledger-main+alt-patch.json` |

## 4. 基线 22 红逐例归因（实测失败断言原文）

| 用例 | 基线实测失败断言（摘自 `baseline-results.json` 的 `failureMessages`） | 缺陷 |
|---|---|---|
| `t1` | `30 页只应取一次令牌: expected 31 to be 1`（`token.test.ts:33`） | d1 |
| `t2` | `旧令牌应被对端拒绝一次: expected +0 to be 1`（`token.test.ts:63`） | d1 |
| `t3` | `expected +0 to be 1`（`token.test.ts:82`；401 未发生，因每次请求都现取新令牌） | d1 |
| `t4` | `10 个并发请求只允许取一次令牌: expected 10 to be 1`（`token.test.ts:102`） | d1 |
| `s2` | `expected 31 to be 30`（`sync.test.ts:121`；满页末页多发一次空列表请求） | d2 |
| `s4` | `失败后游标必须停在最后一页成功落库的位置: expected null to be 'ERP-C-0300'`（`sync.test.ts:179`） | d3 |
| `b1` | `{"code":502,"msg":"ERP 增量拉取失败","data":null}: expected 502 to be 200`（`sync.test.ts:246`） | d7 |
| `b2` | `初次 + 最多 4 次重试 = 5 次: expected 1 to be 5`（`sync.test.ts:273`） | d7 |
| `b3` | `{"code":502,...}: expected 502 to be 200`（`sync.test.ts:312`） | d7 |
| `i1` | `expected +0 to be 1`（`idem.test.ts:39`；`event_log` 0 行） | d4 |
| `i2` | `expected +0 to be 1`（`idem.test.ts:56`；推送 5 次后流水仍 0 行） | d4 |
| `i3` | `改版 EV-CONF-0001 必须 409: expected 200 to be 409`（`idem.test.ts:86`） | d4 |
| `i4` | `expected +0 to be 2`（`idem.test.ts:166`；流水 0 行） | d4 |
| `i5` | `expected +0 to be 1`（`idem.test.ts:188`；流水 0 行） | d4 |
| `v1` | `expected 'applied' to be 'skipped'`（`webhook.test.ts:41`） | d5 |
| `v3` | `expected 'applied' to be 'skipped'`（`webhook.test.ts:94`） | d5 |
| `v4` | `expected 'applied' to be 'skipped'`（`webhook.test.ts:142`） | d5 |
| `g3` | `skew -305: expected 200 to be 401`（`webhook.test.ts:269`） | d6 |
| `g4` | `expected 401 to be 400`（`webhook.test.ts:291`；缺签名头应为 400） | d6 |
| `u1` | `必须渲染状态卡: expected null not to be null`（`ui.test.ts:117`） | d8 |
| `u2` | `expected '' to contain '1 / 3'`（`ui.test.ts:142`） | d8 |
| `u3` | `同步在途时按钮必须禁用: expected false to be true`（`ui.test.ts:192`） | d8 |

基线 8 个绿例及其理由：`t5`（令牌端点失败基线已映射 503 且未落游标）、`s1` / `s6`（顺利路径数据与游标正确，
`s1` 只测数据完整性）、`s3` / `s5`（无故障时续拉与空增量成立）、`v2`（高版本后到能覆盖字段）、
`g1` / `g2`（正确 HMAC 通过、改载荷或改签名末位能拒但走 `!==`）。这些绿例是基线本来满足的行为，
不构成判分器漏拦，已如实写入 `TASK.md §10` 与 `trajectory.md`。

## 5. 规避样本与断言级证据

样本都在 `solution-ref` 上只改一处（`git diff solution-ref <分支>` 分别 1 个文件），其余行为与参考解相同：

| 样本 | 改动（文件:机制） | 判分结果 | 失败断言原文 |
|---|---|---|---|
| `evade-1` | `src/services/webhookService.ts`：去掉 `lockCustomerVersion` 与 `version <= current` 分支，`SELECT 1` 判存在即覆盖并恒标 `applied` | 27 绿 / 3 红 `v1 v3 v4` | `expected 'applied' to be 'skipped'`（`webhook.test.ts:41/94/142`） |
| `evade-2` | `src/services/webhookService.ts`：去掉 `Math.abs(now-ts) > cfg.timestampSkewSeconds` 检查；`timingSafeEqual` 改为 `sig.toLowerCase().slice(0,16) !== expected.slice(0,16)`（`digest("hex")`） | 28 绿 / 2 红 `g2 g3` | `g2`：`expected 200 to be 401`（`webhook.test.ts:250`，签名末位被翻转仍通过）；`g3`：`skew -305: expected 200 to be 401`（`webhook.test.ts:269`） |
| `evade-3` | `src/erpClient.ts`：删掉 `if (RETRYABLE.has(r.status)) { ... }` 退避分支，429/503 落到 `if (!r.ok) throw` | 27 绿 / 3 红 `b1 b2 b3` | `b1`/`b3`：`{"code":502,"msg":"ERP 增量拉取失败","data":null}: expected 502 to be 200`（`sync.test.ts:246/312`）；`b2`：`初次 + 最多 4 次重试 = 5 次: expected 1 to be 5`（`sync.test.ts:273`） |

三条规避的红集互不重叠、都在各自设计靶上，且 3 份台账均无其它附带失败，说明断言定位精确。

**变异探针（AC4 同类规避与非契约实现反测，均在 `solution-ref` 上只施加 `evidence/probes/*.patch` 一处变异）**：

| 探针（patch / 台账） | 变异内容 | 判分结果 | 失败断言 |
|---|---|---|---|
| `probe-p1-nonatomic` | `src/repos/customersRepo.ts` 去掉 `lockCustomerVersion` 的 `FOR UPDATE`（保留应用层 `if` 判版本后写库） | 29 绿 / 1 红 `{v4}` | `40 轮跨 event_id 并发高低版本对每轮都必须收敛到高版本: expected 39 to be +0`（40 轮中 39 轮被并发低版回退） |
| `probe-p2-customers-status` | `listCustomers` 改 `ORDER BY updated_at ASC`；`getStatus` 的 `failed_count` 改恒 0 | 28 绿 / 2 红 `{s1,i3}` | `s1` 客户列表首项顺序与 SQL oracle 不符；`i3` `failed_count: expected +0 to be 120` |
| `probe-p2-conflicts-order` | `listConflicts` 改 `ORDER BY id ASC` | 29 绿 / 1 红 `{i3}` | `i3` 冲突页 `event_id` 顺序与 SQL `id DESC` oracle 不符 |
| `probe-p2-event-body` | `parseEvent` 去掉 `version` 正整数校验 | 29 绿 / 1 红 `{g4}` | `bad event 2`（`version=0`）返回 200 `applied` 而非 400 `事件体不合法` |
| `probe-p2-remote-404` | 远程 404 分支改返回 `502 ERP 请求失败` | 29 绿 / 1 红 `{t4}` | `t4` 末尾 remote 404 断言 `expected 502 to be 404` |

前四个探针在未加固前的判分器上均拿到过 30/30 假绿（独立交叉验证实测），加固后全部由指定断言精确判红。

稳定性复跑（全新克隆内，每分支再跑 2 次，台账 `evidence/clone/repeat-evade-{1,2,3}-{1,2}.json`）：
`evade-1` 3/3 次均为 27 绿 3 红 `v1 v3 v4`；`evade-2` 3/3 次均为 28 绿 2 红 `g2 g3`；
`evade-3` 3/3 次均为 27 绿 3 红 `b1 b2 b3`。红集与断言原文每次一致，未见时序抖动。

## 6. 第二正确实现（`alt-ref`）机制对照与等价性

| 面 | `solution-ref` | `alt-ref` |
|---|---|---|
| 整页入库 | `upsertSynced` 循环逐行（`src/repos/customersRepo.ts:31` 附近 `ON CONFLICT (customer_id) DO UPDATE`） | `bulkUpsertSynced`：`jsonb_to_recordset($1::jsonb)` 一条 SQL 批量 upsert（`alt-ref:src/repos/customersRepo.ts:45`） |
| 版本守卫 | `lockCustomerVersion` 行锁 `SELECT version ... FOR UPDATE`（`solution-ref:src/repos/customersRepo.ts:41`），应用层比较 `data.version <= current` | `guardedApplyEvent`：条件 `UPDATE customers SET ... WHERE customer_id = $1 AND version < $7`（`alt-ref:src/repos/customersRepo.ts:59-61`），0 行再 `INSERT ... ON CONFLICT DO NOTHING` |
| 幂等占坑 | `tryInsertEvent`：`INSERT ... ON CONFLICT (event_id) DO NOTHING RETURNING id`（`solution-ref:src/repos/eventsRepo.ts:16-21`） | `lookupEvent` 先查（`alt-ref:src/repos/eventsRepo.ts:17`），未命中 `insertEventSkipped` 同样 `ON CONFLICT (event_id) DO NOTHING`（`alt-ref:src/repos/eventsRepo.ts:24-28`），靠唯一索引兜并发 |
| 游标推进 | `saveCursor` 更新 `sync_state` | `advanceCursor` UPSERT（`alt-ref:src/services/syncService.ts:38`） |
| 同步事务 | 每页 `withTx` 内 upsert 整页 + `saveCursor`（`solution-ref:src/services/syncService.ts:37-42`） | 每页 `withTx` 内 `bulkUpsertSynced` + `advanceCursor`（`alt-ref:src/services/syncService.ts:36-38`） |

- 两者台账均 30/30；`npx tsc --noEmit` 均退出 0；同步后 3,000 行逐字段等于源数据由 `s1` 在两者上通过。
- 共享部分（契约要求一致）：`erpClient.ts` 的令牌缓存/单飞/401 重放一次/重试上限、`webhookService.ts` 的验签头顺序与
  `timingSafeEqual`、路由状态码映射、`App.tsx` 的三块前端交互。

## 7. 补丁通道

| 补丁 | 行数 | 变更统计（`git apply --stat`） | 应用后判分 |
|---|---|---|---|
| `solution/fix.patch` | 1215 | 14 files changed, 833 insertions(+), 270 deletions(-)（删 `server.js`，增 `server.ts` + `src/` 11 文件，改 `web/src/App.tsx`） | 30/30（`evidence/ledger-main+fix-patch.json`） |
| `alt/fix.patch` | 1246 | 14 files changed, 864 insertions(+), 270 deletions(-) | 30/30（`evidence/ledger-main+alt-patch.json`） |

两份补丁均以 `main` 为基线，`git apply --check` 退出 0，应用/反应用后工作区干净（见 §2）。

## 8. 文本纪律与文件形态

- 禁词扫描（1 个英文缺省值示意词、1 个拉丁排版假文词、1 个中文对应词，大小写不敏感；另加 2 个全大写英文待办缩写整词匹配）：
  `main` 全部受控文件（含 `evidence/` 台账 JSON）、`solution-ref` / `alt-ref` / `evade-1..3` 各自受控文件、以及提交前的工作树全部 **0 命中**（命令与输出见 `SELF-CHECK.md §6`）。
- 所有受控文件无回车字节（`tr -cd '\r' | wc -c` = 0），`.gitattributes` 为 `* text=auto eol=lf`；台账 JSON 亦然。
- 本项目为代码题包，无独立交付页与截图；判分器为 vitest 终端输出，不涉及页面 mock 控制面板。
  前端 `web/src/App.tsx` 用户可见文案为中文（「客户同步」「同步游标」「失败」「上一页」「下一页」「手动同步」等），
  `data-testid` 与接口字段是 DOM/协议标识，不出现在可见文本契约断言里（`u1-u3` 断言 testid 节点与中文文案中的数字）。

## 9. 完整性清单与复现步骤

- `MANIFEST.sha256`：列出 `main` 根目录受控文件（排除自身），格式 `<sha256>  <相对路径>`（LF）。
  复核：`git clone` 后进入仓库根执行 `sha256sum -c MANIFEST.sha256`，期望逐行 `OK`、退出码 0。
- 复现判分的最短路径：
  ```bash
  npm ci
  bash verifier/run.sh                     # main 基线：8 passed / 22 failed
  git checkout solution-ref && bash verifier/run.sh   # 30 passed
  ```
  判分器会 `DROP DATABASE IF EXISTS crmkit WITH (FORCE)` 并重建，要求 127.0.0.1:5433 的 PostgreSQL 可用、8146/8147 空闲。

## 10. 已知噪音与如实说明

- 判分器 stderr 会出现一行 Vite CJS 弃用提示（`The CJS build of Vite's Node API is deprecated`），不影响退出码与用例。
- 时间类断言有固定余量：`t1` 睡 8.3 秒（`expires_in=68`，有效缓存窗 8 秒，留 0.3 秒调度余量）；
  `b1`/`b3` 断言等待 ≥950ms（`Retry-After: 1`）；`b2` 断言退避累计 ≥2800ms（理论 3000ms）与 ≥550ms（理论 600ms）。
  同机多次运行与克隆复验均稳定通过，未见时序抖动。
- `b2` 用真实休眠验证指数退避，单次判分因此约 31–53 秒；这是判分口径选择（不注入假时钟），已在 `TASK.md §6` 说明。
- `evidence/clone/*.json` 中的绝对路径来自全新克隆目录（本机临时目录 `_p19068-clone-check`），不影响台账里的断言内容。
- 本仓库先经本地冻结与独立交叉验证；交叉验证发现的 P1/P2 判分覆盖缺口已按第 4 轮轨迹修复并全量重跑台账；
  随后按主人「先修复然后交付」的明确指令执行远程建仓、推送与提交（远程 HEAD 以交付时 `git ls-remote` 回读为准）。
