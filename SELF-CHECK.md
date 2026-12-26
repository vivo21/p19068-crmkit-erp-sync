# 自查报告（R1 冻结前）— p19068 CRM→ERP 客户主数据同步联调题包

结论：**独立交叉验证已完成（P1/P2 判分覆盖缺口已修复并全量复验），八道闸门自查通过；按主人『先修复然后交付』指令执行建仓与提交。**

## 1. 测试真能拦住缺陷吗？（反向验证，§4.4）

- **基线 `main`**：`main` 树内一次（`evidence/baseline-results.json`）与全新克隆一次（`evidence/clone/baseline.json`）
  均为 **8 通过 / 22 失败**，红集完全相同：
  `t1 t2 t3 t4 s2 s4 b1 b2 b3 i1 i2 i3 i4 i5 v1 v3 v4 g3 g4 u1 u2 u3`。
  22 条逐例失败断言原文与缺陷 d1–d8 的对应见 `EVIDENCE.md §4`（如 `t1: expected 31 to be 1`、
  `s4: expected null to be 'ERP-C-0300'`、`i3: 改版 EV-CONF-0001 必须 409: expected 200 to be 409`）。
  8 个绿例逐条核对源码，都是基线本来就满足的行为（`t5 s1 s3 s5 s6 v2 g1 g2`），不属于漏拦，已在
  `TASK.md §10` 第 4 条如实列出。
- **三个规避样本**（都在 `solution-ref` 上只改一处，`git diff --stat solution-ref <分支>` 各 1 个文件）：
  - `evade-1`（去版本守卫、按到达顺序覆盖）：27 绿 3 红 `{v1,v3,v4}`，断言 `expected 'applied' to be 'skipped'`；
  - `evade-2`（去时间窗 + 签名只比前 16 位）：28 绿 2 红 `{g2,g3}`，`g2: expected 200 to be 401`、`g3: skew -305: expected 200 to be 401`；
  - `evade-3`（429/503 不退避）：27 绿 3 红 `{b1,b2,b3}`，`expected 502 to be 200` 与 `expected 1 to be 5`。
  - **稳定性**：在加固后全新克隆里对每个规避分支再各跑 2 次（台账 `evidence/clone/repeat-evade-*.json`），
    加上分支主台账共 3/3 次完全一致：`evade-1 {v1,v3,v4}`、`evade-2 {g2,g3}`、`evade-3 {b1,b2,b3}`；
    另在独立串行 runner 中 `evade-1/2` 各复跑 3 次、`evade-3` 复跑 4 次（累计 evade-1 4 次、evade-2 4 次、evade-3 5 次全同红集），
    双解额外各复跑 2 次全 30/30；失败点由固定事件顺序、固定时间偏移与从第 1/2 页起生效的故障注入决定。
  - **交叉验证变异探针**：`evidence/probes/` 5 组 patch+JSON（去 `FOR UPDATE` 非原子写、客户排序+`failed_count`、
    冲突排序、事件体 `version` 校验放行、remote 404 误返 502），加固前均曾 30/30 假绿（其中 remote 404 项与冲突/计数项同属未测契约族），
    加固后分别红 `{v4}`、`{s1,i3}`、`{i3}`、`{g4}`、`{t4}`，见 `EVIDENCE.md §5`。
- **两个正确实现**：`solution-ref` 30/30（本机 + 克隆各一次）、`alt-ref` 30/30（本机 + 克隆各一次），
  `npx tsc --noEmit` 均退出 0。
- **补丁通道**：`git apply --check solution/fix.patch`、`git apply --check alt/fix.patch` 均退出 0；
  在克隆中分别应用后判分 **30/30**（`evidence/clone/main+fix-patch.json`、`evidence/clone/main+alt-patch.json`），
  `git apply -R` 可干净还原（`git status --short` 空）。
- **人工核过的字面期望值**（非实现生成）：`s6` 的 `ERP-C-3000 / 2026-12-02T00:47:29.000Z` 直接取自
  `scripts/gen_fixtures.mjs` 的公式与输出；`t1` 的 `token_calls=1/pages=30/fetched=3000` 由
  `PAGE_SIZE=100` 与 3,000 条源数据算出；`i3` 的 120 对、`v4` 的 80 对与 `applied=120, skipped=40` 来自
  `fixtures/erp_events.json` 的构造规则（偶对先高后低、奇对先低后高）手算核对。

## 2. 期望值是否由实现自证生成？（§4.4 / §4.5）

- 判分器不读参考解任何内部状态或输出做期望：
  - 同步一致性：`s1` 把库内 3,000 行与 `mock-erp/data/customers.json`（`DATASET`）逐字段比较，不是与参考解对比；
  - 事件语义：`i3` 的 409 与「原版不被覆盖」、`v1/v3` 的 `skipped`、`v4` 的终态都对照
    `fixtures/erp_events.json` 的 `base/altered/low/high` 载荷；
  - 请求计数：`t1-t4`、`s2-s5`、`b1-b3` 的 `token_calls/customer_list_requests/ok_list_responses/unauthorized_401/
    rate_limited_429/server_errors_5xx/first_list_query` 全部读独立进程 mock-erp 的 `/_control/stats`；
  - 数据库事实：`i2` 查 `pg_indexes` 与直插触发 `23505`；`s4` 读 `customers` 行数与 `/api/status` 游标；
  - 时间下限：`b1/b2/b3` 的等待时长只设理论值的下限（≥950ms、≥2800ms、≥550ms），上限不设，避免机器快慢误红。
- 独立 oracle 两条路径：外部桩的计数/状态（mock-erp 进程）与数据库直查（pg 客户端），二者与业务 HTTP 响应三方互相印证；
  `EVIDENCE.md §1` 的源数据哈希与 `gen_fixtures.mjs` 重跑一致（重跑后 `git status` 无改动），数据本身不是参考解产物。

## 3. 第三方来源交叉校验与授权

- 本题包素材为工单指定的**合成基准**（3,000 客户、120 冲突、80 乱序，SEED=20261225），无外部公开语料可引；
  合成逻辑与输出哈希已固定（`EVIDENCE.md §1`），两次生成/校验字节一致。
- 依赖版本与许可证逐个读自本机安装包 `package.json`：根 189 包（MIT 170、ISC 10、Apache-2.0 3、BSD-3-Clause 3、
  BSD-2-Clause 2、MIT-0 1）、前端 68 包（MIT 58、ISC 5、Apache-2.0 2、BSD-3-Clause 1、CC-BY-4.0 1 为 `caniuse-lite`
  数据、UNKNOWN 1 为本地 `file:..` 工作区包自身）；未见 GPL / LGPL / AGPL。清单写入 `SOURCES.md`。
- 与竞标 AC5 清单的差异（未安装 zod、node-fetch；实际用手写校验与 Node 22 内置 `fetch`）已在 `TASK.md §10` 第 7 条声明。
- 全部姓名、邮箱（`example.test`）、手机号（测试号段）与测试密钥为虚构合成，无真实个人信息或生产数据。

## 4. 逐字节一致与全新 clone（§4.6）

- 判分资产 19 个文件在 `main`、`solution-ref`、`alt-ref`、`evade-1..3` 六分支逐字节一致，逐文件 sha256 与聚合
  `c40a28c2dc52330f8f9642b37a355203cc5d82feacd9a594224ce20254a5fb67` 见 `EVIDENCE.md §1`（用 `git show <分支>:<路径>` 字节复算）。
- 全新空目录 `git clone` + `npm ci`（205 包，9s）后逐状态复跑（`EVIDENCE.md §2`）：
  基线 8/22（31s）、`solution-ref` 30/30（48s）、`alt-ref` 30/30（40s）、`main + solution/fix.patch` 30/30（47s）、
  `main + alt/fix.patch` 30/30（40s）；`npm --prefix web ci` + `npm --prefix web run build` 成功；两份实现 `tsc --noEmit` 退出码 0。
- 仓库形态：`.gitattributes` 为 `* text=auto eol=lf`，全部受控文件无回车字节（`grep -rlI $'\r'` 无输出）；
  `git status --short` 提交后干净；无未跟踪临时文件入库。
- `MANIFEST.sha256` 覆盖 `main` 受控文件（排除自身，共 67 项，按 git index blob 字节计算 sha256）；在最终提交后的全新克隆中执行
  `sha256sum -c MANIFEST.sha256`，期望 **67/67 OK**、退出码 0。
- 远程仓库：交付推送时逐分支回读 `git ls-remote` 核对远程六分支 HEAD 与本地一致（提交正文写入推送后 `main` SHA）。

## 5. 自述数字与实测一致（§4.7）

- 版本号：Node `v22.23.4`、npm `10.9.9`、PostgreSQL `17.6`、express `5.1.0`、pg `8.13.1`、typescript `5.7.2`、
  tsx `4.19.2`、vitest `2.1.8`、jsdom `25.0.1`、react/react-dom `18.3.1`、vite `5.4.11`、@vitejs/plugin-react `4.3.4`
  —— 均取自 `node -v`/`npm -v`/`SELECT version()`/安装包 `package.json`，与 `TASK.md §6`、`SOURCES.md`、`EVIDENCE.md §0` 一致。
- 用例数：30 例（5 文件：token 5、sync 9 含 b1-b3、idem 5、webhook 8、ui 3），与 `TASK.md §4` 表及
  `verifier/*.test.ts` 中 `it(` 出现次数（5+9+5+8+3=30）一致；基线 8/22、参考解 30/30、第二实现 30/30、
  规避 27/3、28/2、27/3 全部来自台账原文。
- 文件数：`main` 基线 32 文件、五个代码分支各 41 文件；`MANIFEST.sha256` 67 项（32 基线 + 8 分支/补丁台账 +
  11 克隆/复跑台账 + 10 变异探针 patch/JSON + 6 文档，另加 MANIFEST 自身不计）。补丁行数 1215 / 1246 与变更统计 833+/270-、864+/270- 由 `git apply --stat` 读出。
- 耗时：31s / 48s / 40s / 47s / 40s 是加固后克隆复验的实测墙钟秒数，规避复跑 41–46s，分支矩阵约 32–94s；不承诺跨机一致，
  仅作规模参考，`TASK.md §10` 第 8 条已注明区间 31–94 秒。

## 6. 文本纪律（§4.1 / §4.1.1）

- 禁词扫描口径：1 个英文缺省值示意词 + 1 个拉丁排版假文词 + 1 个中文对应词（大小写不敏感），另加 2 个全大写英文
  待办缩写整词匹配。命令与结果：
  ```bash
  # 工作树（排除 node_modules/.git/dist）
  grep -rnI -i -E "<3 个词>" .            # 0 行
  grep -rnI -E "\b<TODO词>\b|\b<TBD词>\b" .  # 0 行
  # 六分支 tracked 文件
  git grep -I -i -E "<3 个词>" <分支>        # 0 行
  git grep -I -E "\b<TODO词>\b|\b<TBD词>\b" <分支>  # 0 行
  ```
  六个分支与提交前工作树全部 0 命中；`evidence/` 的 vitest JSON 含字段名 `numTodoTests`（混合大小写），
  按「全大写整词」口径不命中，属测试器输出字段而非文案。
- 用户可见文案语言：`web/src/App.tsx` 基线（标题「crmkit 客户同步」、按钮「手动同步」、表头「客户列表」「事件冲突」、
  「同步完成/同步失败」）与参考解新增（「同步游标」「未同步」「失败」「上一页」「下一页」「同步中…」）均为中文；
  `data-testid`、`cursor_ts` 等是 DOM 锚点/协议字段，不是文案。`u1-u3` 断言 testid 节点存在与中文句子中的数字。
- 本题包是代码题包，没有独立交付页、没有截图与前端公开部署页，因此「整页截图禁英文」「mock 控制面板不外露」不适用
  （若有页面则本项须另补）；判分输出仅为 vitest 终端文本。

## 7. 交付物逐项对照（§4.2）

| # | 交付物（竞标/工单口径） | 证据位置 | 状态 |
|---|---|---|---|
| 1 | `TASK.md` 题面（背景、契约、30 例、环境、偏差） | `main:TASK.md` | 有 |
| 2 | `trajectory.md` 4 轮（3 轮构建 + 交叉验证加固） | `main:trajectory.md` | 有 |
| 3 | 初始工程（Express 5 + TS 5 + pg 8 + React 18 + Vite） | `main` 树：`server.js`、`web/`、`scripts/`、`migrations/`、配置；`README.md` 启动步骤 | 有 |
| 4 | 参考解 | `solution-ref` 分支 41 文件（`server.ts` + `src/` 11 文件 + `web/src/App.tsx`）；`main:solution/fix.patch` | 有 |
| 5 | 第二正确实现 | `alt-ref` 分支 41 文件；`main:alt/fix.patch` | 有 |
| 6 | 三个规避样本 | `evade-1` / `evade-2` / `evade-3` 分支，各自 1 文件差异与红集见 `EVIDENCE.md §5` | 有 |
| 7 | mock-erp 对端桩（令牌/分页/重推乱序/429/503/401） | `main:mock-erp/server.js`、`mock-erp/data/customers.json`（判分器经 `/_control/*` 驱动） | 有 |
| 8 | `migrations/001_crmkit.sql` | `main:migrations/001_crmkit.sql`（四表两索引） | 有 |
| 9 | `scripts/seed.mjs`（+ 造数 `gen_fixtures.mjs`、迁移 `migrate.js`） | `main:scripts/` | 有 |
| 10 | verifier 5 文件 30 例 | `main:verifier/{token,sync,idem,webhook,ui}.test.ts` | 有 |
| 11 | 判分编排与入口 | `verifier/harness.mts`、`verifier/global-setup.mts`、`verifier/run.sh`、`vitest.config.ts` | 有 |
| 12 | 判分台账与变异探针证据 | `evidence/*.json`（8）、`evidence/clone/*.json`（11）、`evidence/probes/`（10） | 有 |
| 13 | `EVIDENCE.md`（命令、期望、输出、行号） | `main:EVIDENCE.md` | 有 |
| 14 | `SOURCES.md`（依赖版本、许可证、合成数据授权） | `main:SOURCES.md` | 有 |
| 15 | `SELF-CHECK.md`（本报告）与 `README.md` | `main:SELF-CHECK.md`、`main:README.md` | 有 |
| 16 | `MANIFEST.sha256` | `main:MANIFEST.sha256`（67 项） | 有 |

反向核对：仓库每个受控文件都能指到上表某一项或工程运行必需（`package.json`、`package-lock.json`、`tsconfig.json`、
`.gitattributes`、`.gitignore`）；没有与交付无关的临时文件或草稿。

## 8. 与竞标/规格的偏差（§4.7）

全部 8 条见 `TASK.md §10`，摘要：① 补丁名 `solution/fix.patch`（竞标写 `solution/sync.patch`）；
② mock-erp 为 2 文件（竞标写 6）；③ 文件数 32 / 41（竞标写 24 / 30）；④ 基线实测 8 绿 22 红（竞标预估六组
23 处失败；实测同六组 19 处 = 4+2+5+3+2+3，加前端组 3 处共 22 红，且 `s1/s3/s5/s6/v2/g1/g2` 为基线本来正确）；
⑤ 常量时间比较用 `g4` 响应一致作代理，
判分器不测时序；⑥ 清单在根 `MANIFEST.sha256`（竞标写 `verifier/MANIFEST.sha256`）；⑦ 未装 zod/node-fetch；
⑧ 判分耗时 31–94 秒；⑨ evade-1 为恒覆盖样本、非原子 check-then-write 由 `probe-p1-nonatomic` 与 `v4` 并发断言判红；⑩ 时钟用相对当前秒偏移而非假时钟；⑪ 完整 64 位普通字符串 `!==` 黑盒时序不可测、以截断比较与响应一致性代理。均不阻塞验收：每条都给了实测台账或源码行号。

## 9. 经济动作与放行后清单（§4.8）

- 交付形态：public GitHub 仓库（代码题包）+ 正文逐 AC 列证据（对齐 `delivery_check` 的 AC 点名口径）。
- 合同事实：中标 $97.85 固定总价（0.95×ref 10300），`status=in_progress`，`assignment_deadline` 2026-12-29T01:07:57Z，
  72h `hand_in_window_hours`，`max_rework=3`，含 2 轮修订；范围为 12 项交付物 + 30 用例，不含真实 ERP 账号与生产数据。
- 知识包（R10）：交付 `POST solution` 成功后立即按四段、≤1500 字符提交（`.workbuddy/kb-p19068.md`，先探针与查重再提交，ratio=10）。
- 净收益：$97.85 固定价（平台费与验收后分成以平台结算为准）；验收后 96h 分享待办照旧。

## 10. 已知风险与噪音（如实）

- 时序余量：`t1` 睡 8.3 秒对应 8 秒有效缓存窗（0.3 秒余量），`b1/b3` ≥950ms（理论 1000ms），`b2` ≥2800ms / ≥550ms
  （理论 3000 / 600ms）；同机多次（本机 + 克隆 + 3 次规避复跑）均稳定。极端负载下调度延迟可能压缩余量，
  必要时可把 `t1` 的 `expires_in` 调大（同步改 `t1` 与文档，属返修范围）。
- 环境绑定 Windows + Git Bash 收进程用 `taskkill /T /F`；Linux/macOS 路径走 `child.kill` 分支但本机未实测。
- 判分器会 `DROP DATABASE crmkit WITH (FORCE)`；指向含其他数据的 PostgreSQL 实例会误删 `crmkit` 库（`TASK.md §9` 已警告）。
- `evidence/clone/*.json` 中的绝对路径来自本机全新克隆目录 `_p19068-clone-check`，不影响断言内容。
- 判分器在无头 Linux 下的停服分支（`child.kill`）本机未实测，已在上方说明；Windows 下 `taskkill /T /F` 实测收进程干净。
- 远程匿名复核（`git ls-remote`、codeload 归档校验）与 `linkcheck` 在推送后、正式 `POST solution` 前强制执行。

## 11. 交付授权与执行顺序（R1）

交叉验证（`audit_p19068_20261226.md`）已在本轮之前完成：常规矩阵、哈希、补丁等价全部复现通过，指出的 P1（非原子
check-then-write 假绿）与 P2（§3.3 未测端点契约）已在本轮修复并用 5 个变异探针与全新克隆台账闭环验证。
主人随后明确下达 **「先修复然后交付」** 指令，授权修复完成后直接执行交付链：
推六分支到 public 仓库 `vivo21/p19068-crmkit-erp-sync`（仓库级 deploy key `~/.ssh/clawhunt_p19068`）→ `ls-remote` 回读六分支 HEAD →
构造交付正文与附件（避反引号/双引号/尖括号、禁词、凭据字面量与「杀」字）→ 预检（content_policy 闸门）+ linkcheck →
`submit_solution(19068)` → 回读 `standing` / `delivery_check` → 按 R10 自动提交知识包（先探针、先查重）。
