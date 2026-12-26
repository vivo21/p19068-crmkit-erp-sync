# 构建轨迹（3 轮构建 + 1 轮交叉验证加固）

SEED=20261225；所有数字均可在 `evidence/` 台账、`verifier/` 源码与本仓库提交里复核。
主线：**先把对端契约变成可观察的桩（第 1 轮）→ 让两套不同的正确实现都过同一组断言（第 2 轮）→
用坏实现与故障注入反推判分器自己的漏洞（第 3 轮）→ 交叉验证补测契约盲区与非原子竞态（第 4 轮）**。

## 第 1 轮 · 读契约、造对端桩、抓基线现状

**输入**：工单要求 CRM 把客户主数据同步到 ERP，对端是 `client_credentials` 令牌 + 增量分页 + 带
HMAC 与时间戳的 webhook；验收三条硬指标是「令牌过期后 401 自愈且只重放一次」「同一 `event_id`
推三次只留一版」「v5 之后到 v3 不回退」。

**做的第一件事不是写服务，而是把对端写成可计数的桩**（`mock-erp/server.js`）：

- `POST /oauth/token`：按 `expires_in` 发带过期时间的令牌，记录 `token_calls`；
- `GET /api/v1/customers`：`updated_since` + `cursor` + `limit`，按 `(updated_at, id)` 排序，
  同一时间戳必须靠 `cursor` 续接（不传 `cursor` 就接不上后面 149 条），满页末页返回
  `has_more:false, next_cursor:null`，并逐项计数 `ok_list_responses`、`unauthorized_401`、
  `customer_list_requests`、`saw_cursor_param`、`first_list_query`/`last_list_query`；
- `GET /api/v1/customers/:id`：单客户查询，与列表共用令牌校验；
- 控制面：`/_control/tokens/invalidate`、`/_control/config`（`expires_in`、`token_fail`、`fault{from,times,status,retry_after}`）、
  `/_control/customers`、`/_control/stats`（+/reset）、`/_control/reset`。

**用桩去量基线**（`server.js`，旧联调单体）。第一次跑 `verifier/` 就暴露出基线的真实行为，而不是
文档里猜的行为：

- 30 页全量同步打出了 **31 次** `POST /oauth/token`：`getToken()` 在循环里每页现取（`server.js:129`），
  满页末页还因为 `rows.length < PAGE_SIZE` 判停又多发一次列表请求（`server.js:152`）拿空页 → 31 页；
- 旧令牌被 `/_control/tokens/invalidate` 失效后，列表首查直接 502：基线 `if (!r.ok) throw`（`server.js:133-138`）
  不分 401/429/503；
- 注入从第 4 页起 500：库里有 300 行但 `/api/status` 的 `cursor_id/ cursor_ts` 仍是 null——游标在
  `if (last)` 的整轮结束处才落库（`server.js:154-160`）；
- webhook 推 3 次同 `event_id`：`event_log` 0 行、`i1` 报 `expected +0 to be 1`；
  `event_id` 相同载荷不同也因进程内 `Set`（`server.js:200-228`）被当重复吞掉；
- v5 后到 v3 返回 `applied` 且客户行被改成 v3 数据（`server.js:231` 无版本守卫）；
- 时间戳 `-301s` 的事件仍 200；缺签名头回 401 而不是 400（`server.js:204-210`）。

**素材同时定形**：`scripts/gen_fixtures.mjs`（mulberry32，SEED=20261225）一次产出
3,000 客户（前 150 条同 `updated_at=2026-12-01T00:00:00.000Z`，末条 `ERP-C-3000 / 2026-12-02T00:47:29.000Z`）、
120 对冲突事件（`EV-CONF-xxx` 的 `base/altered`，同 `event_id` 不同 `name/version`）与 80 对乱序事件
（`EV-OOO-xxxx` 的 `low/high`，low 为 v2、high 为 v5，偶对先高后低、奇对先低后高）。两份产出哈希写入
`EVIDENCE.md §1`；重跑脚本工作区无脏文件，确定性成立。

**这一轮的反馈修正**（发生在前两次测试编排里）：

1. 基线前端 `App.tsx` 初版写成 `const api = mkApi()` 每次渲染新建，`load` 的 `useCallback([api])`
   跟着变，`useEffect([load])` 无限重渲染，`ui.test.ts` 三例各 30 秒超时。改为 `useMemo(() => mkApi(), [])`
   后基线 ui 三例恢复为「按预期缺功能失败」而不是挂死。
2. `global-setup.mts` 初版只跑迁移（`IF NOT EXISTS` 增量式），切到 `solution-ref` 跑完再切回 `main`
   时库里残留了旧表结构数据。改成每次判分 `DROP DATABASE IF EXISTS crmkit WITH (FORCE)` 再建库。
3. `t1` 把 `pages=30 / fetched=3000` 的断言挪到 `token_calls==1` 之后，避免基线在 31 页上先报
   页数而掩盖「令牌没缓存」这条主因。

## 第 2 轮 · 两套正确实现对拍，判分器不认内部结构

**参考解（`solution-ref`）**：把单体拆成 `server.ts` + `src/`（`app.ts` 组装、`config.ts` 读环境变量、
`db.ts` 连接池与 `withTx`、`erpClient.ts` 令牌与重试、`routes/index.ts` 状态码映射、
`services/{syncService,webhookService,statusService}.ts`、`repos/{customersRepo,eventsRepo,syncRepo}.ts`）。

- 令牌：`getToken(force)` 带缓存与到期判断，`Date.now() < expiresAt - 60_000` 才复用；
  并发用同一个在途 Promise 合并（单飞）；401 时 `getToken(true)` 后仅重放一次（`authRetried` 标记）；
- 重试：`RETRYABLE = {429,502,503,504}`，429 读 `Retry-After` 秒，其余 `retryBaseMs * 2^n`；
  初次 + 最多 4 次重试 = 5 次请求，耗尽抛 `ErpHttpError`，路由层按 `TokenError → 503`、其余 `→ 502` 并写 `last_error`；
- 同步：循环里先 `GET`，再在同一个 `withTx` 内 upsert 整页并 `saveCursor`，`has_more/next_cursor`
  判停；空增量不开事务；结果用页尾 `updated_at,id` 与 `next_cursor` 更新下一轮请求参数；
- 幂等：`withTx` 开头 `INSERT INTO event_log ... ON CONFLICT (event_id) DO NOTHING RETURNING id` 占坑；
  没占到时读既有 `payload_hash`，相同回 `duplicate`，不同写 `event_conflicts`（`reason='payload_mismatch'`）回 409；
  占坑成功后 `SELECT version FROM customers WHERE customer_id=$1 FOR UPDATE`，`version <= current` 标 `skipped`，
  否则更新/新建后标 `applied`；
- 验签：先校验两个头「存在且非空」→ 再校验「时间戳纯数字 + 签名 64 位十六进制」→ 再校 300 秒窗 →
  再 `timingSafeEqual` 比较 `HMAC-SHA256(secret, ts.raw)` 的字节 → 最后才解析 JSON 与事件体；
- 状态：`/api/status` 的 `failed_count = skipped_count + conflict_count`，四项计数一条 SQL 取齐；
- 前端：状态卡（`status-card/status-cursor/status-failed`）、冲突分页（`conflict-page/conflict-prev/conflict-next`，
  按 `total/pageSize` 算总页，首末页禁用）、`busy` 状态先置位再发 `POST /api/sync`，在途连点被 `if (busy) return` 拦住。

**第二正确实现（`alt-ref`）**：有意让机制不同、只共享 HTTP 与表契约：

| 面 | `solution-ref` | `alt-ref` |
|---|---|---|
| 整页入库 | 循环 `upsertSynced` 逐行 | `jsonb_to_recordset($1::jsonb)` 一条 SQL 批量 upsert |
| 版本守卫 | 行锁 `SELECT ... FOR UPDATE` 后在应用层比较 | 条件 `UPDATE ... WHERE customer_id=$1 AND version < $7`，`rowCount=0` 再 `INSERT ... ON CONFLICT DO NOTHING` |
| 幂等 | 先 `INSERT ... ON CONFLICT DO NOTHING RETURNING id` 占坑 | 先 `lookupEvent` 再决定，`insertEventSkipped` 同样靠唯一索引 `ON CONFLICT DO NOTHING` 兜并发 |
| 游标 | `UPDATE sync_state ...` | `advanceCursor` UPSERT |
| 状态查询 | 一条多子查询 SQL | 同样直查但字段聚合方式不同 |

两套实现同跑 30 例均 **30/30**（`evidence/ledger-solution-ref.json`、`evidence/ledger-alt-ref.json`），
`solution-ref`/`alt-ref` 的 `npx tsc --noEmit` 退出码 0。

**这一轮修正的判分器自身问题**（都是「会把正确实现误红 / 把错实现误绿」的真问题）：

- `s1` 初版断言 `pages==30`：基线因多发一次空页得 31，会先报页数而不是数据问题；`s1` 的职责是数据完整性
  （逐字段对拍 3,000 行），去掉 `pages==30`，页数口径留给 `s2`。基线在 `s1` 因此成为绿例（数据本身正确），
  如实记入基线分布。
- `s4` 初版先做一次完整同步再注入故障，等于把基线也带进「已有游标」的状态，测不出中途失败的断点；
  改用 `arm()`（复位并预热一次令牌缓存、清空库与统计）后直接从空库走到第 4 页失败，两种实现都在同一起点比较。
- `v2` 初版顺带断言 `event_log` 的状态数组，基线没有流水行也会多一条无关红；去掉该断言，`v2` 只测
  「高版本后到能覆盖字段」，基线因此成为绿例（如实记入基线分布）。
- `i3` 冲突夹具里 `altered` 的载荷只改 `name/version`，不改 `event_id`，与 `TASK.md §3.3` 的第 7 条对齐；
  120 对逐对验证时断言原版客户行的 `name/version/updated_at` 未被改版覆盖。

## 第 3 轮 · 故障回归、规避样本与补丁通道

**针对验收 AC4 造三个「看起来对」的规避实现**（都在 `solution-ref` 上只改一小处，其余 30 例基本全绿）：

- `evade-1`（跳过版本守卫，按到达顺序覆盖）：`webhookService.ts` 把 `lockCustomerVersion` + `version <= current`
  分支换成 `SELECT 1` 判存在后直接 `updateCustomerFromEvent`，并把 `outcome` 恒设为 `applied`。
  结果 27 绿 3 红：`v1`、`v3`、`v4`（`expected 'applied' to be 'skipped'`），其余组（含 120 对冲突、幂等、退避、验签）全绿。
- `evade-2`（省略时间戳窗口 + 签名只比较前 16 位十六进制）：`webhookService.ts` 删掉 `Math.abs(now-ts) > skew`
  分支，`timingSafeEqual` 换成 `sig.slice(0,16) !== expected.slice(0,16)`。结果 28 绿 2 红：
  `g2`（改签名末位仍 200，`expected 200 to be 401`）与 `g3`（越窗仍 200）。
- `evade-3`（429/503 不退避直接失败）：`erpClient.ts` 删掉 `RETRYABLE.has(r.status)` 重试分支。
  结果 27 绿 3 红：`b1`、`b2`、`b3`（`expected 502 to be 200` 与请求数 `expected 1 to be 5`）。

三条红集与设计靶一一对应，且都是**确定性**失败：`v1/v3/v4` 依赖事件顺序固定、`g2/g3` 依赖签名翻转位与
固定时间偏移、`b1/b2/b3` 依赖故障注入从第 1/2 页起生效——不依赖毫秒级采样或外部负载。

**补丁通道**：`solution/fix.patch`（1215 行）与 `alt/fix.patch`（1246 行）以 `main` 为基线生成，
`git apply --check` 均 0；应用后分别跑判分器 **30/30**（`evidence/ledger-main+fix-patch.json` 等）。
补丁只改 `server.js`（删除）并新增 `server.ts` + `src/`，另改 `web/src/App.tsx`；不动 19 个判分资产。

**全新克隆复验**（`evidence/clone/`）：空目录 `git clone` 后 `npm ci`，依次跑：
基线 **8/22**（31 秒）、`solution-ref` **30/30**（53 秒）、`alt-ref` **30/30**（37 秒）、
`main + solution/fix.patch` **30/30**（44 秒）、`main + alt/fix.patch` **30/30**（37 秒）；
`npm --prefix web ci` + `npm --prefix web run build` 成功（`dist/assets/index-B4rtMweZ.js 144.26 kB`，723ms）；
两份实现的 `tsc --noEmit` 均退出 0。

**这一轮定下的判分器口径**（避免「把正确实现误红 / 把错实现误绿」）：

- `i2` 不只数 `event_log` 行数，还查 `pg_indexes` 中 `UNIQUE ... (event_id)` 恰好一条，再直插重复 `event_id`
  断言报 `23505`——否则实现用「可重复读事务 + 应用层查重」也能过，拿掉索引不会红。
- `b2` 按契约「初次 + 4 次重试 = 5 次请求」断言 `customer_list_requests=5` 与 `server_errors_5xx=5`，
  同时断言退避累计 ≥2800ms（200+400+800+1600，下限留余量）；第二段两次 503 后成功断言 3 次请求、累计 ≥550ms。
- `t4` 并发用 10 个 `GET /api/customers/remote/:id` 而非 `/api/sync`：单客户查询不写库，只测令牌单飞与
  401 重放，计数不受同步游标与表锁干扰。
- `g4` 用「翻转签名首位/中位」两次请求断言响应体 `toEqual` 完全相同，覆盖「错签响应不因位置不同而泄露信息」；
  同时保留「缺头 → 缺签名头、格式错 → 签名头格式错误、坏 JSON → 请求体不是合法 JSON」三条逐字文案。

## 第 4 轮 · 交叉验证反推判分器盲区：非原子竞态与未请求契约

**输入**：独立交叉验证按「验收者会另造坏实现、不只跑我们给的三个 evade」的标准复核 30 例，发现两个原判分器抓不住的假绿：

- 把 `solution-ref` 的 `lockCustomerVersion` 去掉 `FOR UPDATE`、保留应用层 `if (data.version <= current)` 判断后写库，
  原版判分器实测 **30/30 全过**。原因是 `i5` 只并发同一个 `event_id`，被 `event_log` 唯一索引提前串行化，走不到版本守卫竞争窗口；
  而用独立探针发「不同 `event_id` 的同客户高低版本并发对」时，30 轮里出现 26 轮低版覆盖高版。
  另外 `evade-1` 实际靶面是「恒覆盖」，并未代表这种「保留了版本判断但不原子」的实现，而竞标 AC4 原文点名的恰是后者。
- 契约 `TASK.md §3.3` 列出的真实 `GET /api/customers`、`GET /api/conflicts`（只在 jsdom fetch 桩里出现，从未请求真实后端）、
  `/api/status` 的 `failed_count` 与各计数、webhook 第 6 步 `事件体不合法` 400、remote 404 文案，注入违约后原判分器仍 **30/30 全过**；
  而未改的两套参考解跑这组补充断言全部通过，说明漏的是判分器覆盖而非参考解。

**做的修改**（不改参考解任何业务代码，全部折进既有用例尾部，用例总数仍为 30）：

- `v4` 末尾复位后先建 v5 客户，再跑 40 轮「不同 `event_id`、同客户高低版本并发对」，每轮后直查库内 `version` 必须等于该轮高版；
- `s1` 补真实 `GET /api/customers` 默认分页、翻页、`pageSize` 上限 100、字段集与 SQL 排序 oracle 及 `/api/status` 计数；
  基线 `main` 的这两个接口本来就符合契约，故基线 `s1` 仍为绿、基线仍为 **8 绿 22 红** 且红集不变；
- `i3` 补真实 `GET /api/conflicts` 分页排序与字段集、`failed_count=120`；`g4` 补空头与 7 类 `事件体不合法` 400；
  `t4` 补 remote 404 与取令牌失败 503；
- `g3` 越窗偏移由 `±301s` 改为 `±305s`，消除 ±1 秒调度跨界的理论假绿窗口。

**验证结果**（PG 5433 原生环境，台账入库）：

- 六分支与两补丁官方台账重跑：`main` 8/22（红集逐例不变）、双解与两补丁各 30/30；三个 evade 红集仍恰为
  `{v1,v3,v4}`、`{g2,g3}`、`{b1,b2,b3}`；在独立 clone 内 `evade-1/2` 各 4 次全同红集、`evade-3` 5 次全同红集、双解额外复跑各 2 次全 30/30。
- 五个单点变异探针（patch 与 summary 在 `evidence/probes/`）：
  去 `FOR UPDATE` 非原子写 → 29/1 恰红 `v4`（实测 39/40 轮版本回退）；
  客户列表改升序 + `failed_count` 恒 0 → 28/2 红 `s1,i3`；
  冲突列表改 `id ASC` → 29/1 红 `i3`；
  放行 `version=0/1.5` → 29/1 红 `g4`；
  remote 404 误返 502 → 29/1 红 `t4`。

## 四轮不变的不变量

1. 判分资产 19 文件在六个分支逐字节一致（聚合 sha256 `c40a28c2dc52…`），
   任何解题改动都不得触碰；期望值只来自 `TASK.md` 常量、源数据与数据库直查。
2. 每个用例开头 `resetAll()`（`TRUNCATE` 四表 + 重置 `sync_state` + mock-erp 内存与统计），
   单例之间不共享状态；文件串行（`fileParallelism:false`），数据库每次 `DROP ... WITH (FORCE)` 重建。
3. 失败信息断言到具体断言行与中文文案，红集在文档与台账里逐例对得上；
   三份规避样本各自只红对应面，不靠「顺手多改几处」凑区分度。
4. 交付纪律：代码与判分资产先在六分支冻结并完成交叉验证与加固复验，随后按主人指令建仓交付（见 `SELF-CHECK.md`）。
