# CRM→ERP 客户主数据同步联调（crmkit）任务说明

## 1. 题目背景

现有 CRM（crmkit）要把客户主数据同步到 ERP。ERP 是第三方 REST 服务，能力有三块：

1. OAuth2 `client_credentials` 取访问令牌（带 `expires_in`，会过期，会 401，也可能短时不可用）；
2. 客户增量分页拉取（`updated_since` 时间戳 + `cursor` 主键游标 + `limit`）；
3. 客户变更 webhook 回调（`X-ERP-Signature` HMAC-SHA256 + `X-ERP-Timestamp` 时间戳，防篡改、防重放）。

对端会 401（令牌过期）、429（带 `Retry-After`）和 503；回调会重推、并发重推、同 `event_id` 不同载荷、
乱序到达（高版本先到、低版本后到）。`main` 分支的 `server.js` 是旧联调版本，顺利路径能跑通，
但下列契约不满足；`web/` 的前端也只渲染了客户列表与冲突第一页。

任务：在**不改动判分资产**的前提下（见 §9），修复 `server.js`（或改写为 TypeScript 分层，入口
`server.ts` 即可，判分器按 `server.ts` 是否存在自动选入口），并补齐 `web/src/App.tsx`。

## 2. 现场症状（`main` 分支 `server.js` / `web/src/App.tsx`）

| 编号 | 症状 | 位置 |
|---|---|---|
| d1 | 每个 ERP 请求现取令牌，不缓存、不合并并发；401 不重取不重放；取令牌失败已被映射为 503 | `server.js:37-51`、`server.js:129`、`server.js:184-186` |
| d2 | 分页判停只看 `rows.length < PAGE_SIZE`，不认 `next_cursor` / `has_more`，满页末页多打一次空请求 | `server.js:152` |
| d3 | 游标只在整轮同步结束后落库（`if (last)` 在循环外），中途失败没有断点，重跑从头拉 | `server.js:154-160` |
| d4 | 幂等只在进程内 `Set` 里记 `event_id`，不落 `event_log` 表、无流水；同 `event_id` 不区分载荷是否一致都当重复 | `server.js:200-228` |
| d5 | webhook 无版本守卫，按到达顺序直接 `upsertSynced` 覆盖，旧版本会盖掉新版本 | `server.js:230-231` |
| d6 | 验签不校 300 秒时间窗；签名头缺失/格式错一律 401（契约要求 400）；签名用普通 `!==` | `server.js:204-210` |
| d7 | ERP 返回 429 / 503 直接抛错成 502，不重试不退避 | `server.js:133-138` |
| d8 | 前端缺状态卡（游标与失败数）、冲突列表分页、手动同步按钮在途禁用 | `web/src/App.tsx:1-70` |

## 3. 必须保留的既有契约

### 3.1 数据与迁移（`migrations/001_crmkit.sql`，不可改）

- `customers(customer_id PK, name, email, phone, tier, status, version integer, updated_at timestamptz, synced_at timestamptz nullable)`。
- `event_log(id bigserial PK, event_id text, type text, customer_id text, version integer, status text CHECK IN ('applied','skipped'), payload_hash text, received_at timestamptz default now())`，唯一索引 `uq_event_log_event_id(event_id)`。
- `event_conflicts(id bigserial PK, event_id text, reason text, received_hash text, stored_hash text, created_at timestamptz default now())`。
- `sync_state(id PK CHECK (id=1), cursor_ts timestamptz, cursor_id text, last_synced_at timestamptz, last_error text)`，初始一行 `id=1`。
- `scripts/migrate.js` 库不存在时创建 `crmkit`，再执行迁移 SQL。

### 3.2 对端 ERP 契约（`mock-erp/server.js` 实现；判分器通过测试夹具使用）

客户对象字段：`id, name, email, phone, tier, status, version(integer ≥ 1), updated_at(ISO 8601 UTC)`。

- `POST /oauth/token`，请求体 `{grant_type:"client_credentials", client_id, client_secret}`；
  200 返回 `{access_token, token_type:"Bearer", expires_in}`（秒）；凭据错回 401；可被配置为返回 5xx。
- `GET /api/v1/customers?updated_since=<ISO>&cursor=<id>&limit=<1..500>`，需 `Authorization: Bearer <token>`；
  令牌无效或过期回 401。结果按 `(updated_at, id)` 升序：`updated_at > updated_since`，或 `updated_at` 相等且 `id > cursor`
  （不传 `cursor` 则同一时刻只返回第一条之后的无法接续）。响应
  `{data:[...], next_cursor: <本页尾 id 或 null>, has_more: boolean}`；**满页末页**返回 `has_more:false, next_cursor:null`。
- `GET /api/v1/customers/:id` 返回 `{data: customer}`，不存在回 404。
- 控制面（判分器专用，业务代码不得依赖）：`/_control/reset`、`/_control/stats`、`/_control/stats/reset`、
  `/_control/tokens/invalidate`、`/_control/config`（`expires_in`、`token_fail`、`fault:{from,times,status,retry_after}`）、
  `/_control/customers`（注入或覆盖客户）。`fault` 按第 `from` 次列表请求起生效 `times` 次，`429` 会带 `Retry-After`。
- 统计计数：`token_calls, customer_list_requests, customer_get_requests, ok_list_responses, unauthorized_401,
  rate_limited_429, server_errors_5xx, saw_cursor_param, saw_updated_since, first_list_query, last_list_query`。

### 3.3 本服务 HTTP 接口

统一响应包：成功 `{code:0, msg:"ok", data:...}`；失败 `{code:<HTTP 状态码>, msg:<文案>, data:null}`。
列表接口 `data` 为 `{items, total, page, pageSize}`。

| 接口 | 契约 |
|---|---|
| `GET /api/status` | `data`: `cursor_ts`(ISO 或 null)、`cursor_id`、`last_synced_at`(ISO 或 null)、`customer_count`、`event_count`、`skipped_count`、`conflict_count`、`failed_count`（= skipped_count + conflict_count）、`last_error`(或 null) |
| `GET /api/customers?page&pageSize` | 默认 `page=1, pageSize=20`，`pageSize` 上限 100；按 `updated_at DESC, customer_id ASC` 排序；行字段 `customer_id, name, email, phone, tier, status, version, updated_at` |
| `GET /api/conflicts?page&pageSize` | 默认 `page=1, pageSize=10`，`pageSize` 上限 100；按 `id DESC` 排序；行字段 `id, event_id, reason, created_at` |
| `GET /api/customers/remote/:id` | 走令牌缓存客户端查 ERP 单客户并透传 `data`；404 → `404 "对端客户不存在"`；取令牌失败 → `503 "ERP 令牌获取失败"`；其他对端失败 → `502 "ERP 请求失败"` |
| `POST /api/sync` | 成功 `data`: `{pages, fetched, applied, cursor_ts, cursor_id}`；取令牌失败 → `503 "ERP 令牌获取失败"`；增量拉取失败（重试耗尽）→ `502 "ERP 增量拉取失败"` 且写 `sync_state.last_error`；失败均不得前移游标 |
| `POST /api/webhooks/erp/customer` | 读**原始请求体**；验签头 `x-erp-signature`（64 位十六进制）与 `x-erp-timestamp`（Unix 秒整数）；HMAC-SHA256 密钥 `WEBHOOK_SECRET`，待签串为 `` `${ts}.${rawBody}` `` |

Webhook 判定顺序与文案（逐字节按下列中文文案，判分器断言原文）：

1. 缺任一签名头或为空 → `400 "缺少签名头"`；
2. 时间戳非纯数字或签名非 64 位十六进制 → `400 "签名头格式错误"`；
3. 时间戳与本机当前秒差绝对值超过 300 秒（过去、未来都拒）→ `401 "时间戳超出允许窗口"`；
4. HMAC 不一致 → `401 "签名校验失败"`；
5. 请求体不是合法 JSON → `400 "请求体不是合法 JSON"`；
6. 事件体不合法（缺 `event_id`/`data`/`data.id`，`type` 非 `customer.created|customer.updated`，字符串字段缺失，`version` 非正整数，`updated_at` 不可解析）→ `400 "事件体不合法"`；
7. 幂等与冲突：同一 `event_id` 已接收（`event_log` 已有记录）时，原始请求体的 SHA-256 与既有 `payload_hash` 相同 → 200 `data.status="duplicate"`，不新增客户行、不新增流水；不同 → `409 "事件载荷与已接收记录不一致"`（`data.event_id`），原客户行不被改动，并在 `event_conflicts` 落一行（`reason="payload_mismatch"`，记 `received_hash`/`stored_hash`）；
8. 新 `event_id`：客户不存在 → 新建并 `applied`；客户已存在且事件 `version >` 当前版本 → 覆盖字段并 `applied`；事件 `version <=` 当前版本（同版本同载荷、同版本不同载荷、低版本迟到均属此类）→ 不改客户行、不新建，`event_log` 记 `skipped`，接口 200 `data.status="skipped"`；
9. 成功响应 `data`: `{status: "applied"|"skipped"|"duplicate", event_id, customer_id, version}`（`version` 取事件载荷版本）；冲突 409 的 `data` 为 `{event_id}`；
10. 同 `event_id` 并发（10 路）只能有一条 `applied`，其余 `duplicate`；流水表 `event_log(event_id)` 唯一索引是串行化锚点。

增量同步语义：

- 首轮从 `updated_since=1970-01-01T00:00:00.000Z` 起；续轮起点 = `sync_state` 里上次落库的 `cursor_ts` 与 `cursor_id`；
- 逐页拉取，**每页数据与游标在同一事务内提交**（页尾成功落库后游标才前移，下一轮从该游标续拉）；整轮失败时已成功页保留，失败页不落库、不回退；
- 空增量（0 条）不写库、不更新 `synced_at`、游标不变；
- 以 `has_more` / `next_cursor` 判停：满页末页（`has_more:false, next_cursor:null`）立即停，不得再请求下一页；
- 同一 `updated_at` 的一批客户（最多 150 条）跨页靠 `cursor` 续接，不丢不重；同步完成后 `customers` 字段与 ERP 源数据逐字段一致。

令牌、重试与退避语义：

- 令牌按 `expires_in` 缓存，并在**过期前 60 秒**进入刷新窗口（`expires_in=68` 时有效缓存约 8 秒）；
- 并发请求共享同一次取令牌（单飞）：10 个并发单客户查询在旧令牌失效后只允许 1 次 `POST /oauth/token`；
- 列表或单客户请求遇 401：强制换新令牌后**只重放一次**该请求；重放仍 401 则失败，不得死循环；
- 列表请求遇 429：等待响应头 `Retry-After` 指定秒数后重试同一请求；遇 502/503/504：按基数 200ms 指数退避
  （200 / 400 / 800 / 1600ms）；初次请求 + 最多 4 次重试（共 5 次），耗尽后按 502 契约返回；
- 单客户查询只要求 401 重放（t2/t3/t4），不要求对 429/503 退避。

### 3.4 常量（默认值；环境变量可覆盖）

| 常量 | 默认值 | 覆盖变量 |
|---|---|---|
| `CLIENT_ID` | `crmkit-client` | `CRM_CLIENT_ID` |
| `CLIENT_SECRET` | `crmkit-secret-20261225` | `CRM_CLIENT_SECRET` |
| `WEBHOOK_SECRET` | `crmkit-webhook-secret-20261225` | `CRM_WEBHOOK_SECRET` |
| `PAGE_SIZE` | `100` | `CRM_PAGE_SIZE` |
| `RETRY_BASE_MS` | `200` | `CRM_RETRY_BASE_MS` |
| `TIMESTAMP_SKEW_SECONDS` | `300` | `CRM_TIMESTAMP_SKEW_SECONDS` |
| 提前刷新秒数 | `60` | 可沿用 `CRM_TOKEN_REFRESH_AHEAD_SECONDS`（判分器不设，走默认） |
| ERP 基址 | `http://127.0.0.1:8146` | `CRM_ERP_BASE` |
| 服务端口 | `8147`（`--port=` 或 `PORT`） | 判分器传 `--port=8147` |
| PostgreSQL | `127.0.0.1:5433`，库 `crmkit` | `PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE`（默认值见 `scripts/migrate.js`） |

### 3.5 前端 DOM 契约（`web/src/App.tsx`）

既有锚点（基线已有，必须保留）：`data-testid="sync-btn"`、`data-testid="sync-msg"`（同步文案）、
`data-testid="customer-row"`（客户行，含 `customer_id/name/tier/version`）、`data-testid="conflict-row"`（冲突行，含 `event_id/reason`）。
`web/src/api.ts` 的 `mkApi()` 已提供 `status/customers/conflicts/sync/remote`，勿改路径与返回结构。

需要补齐的锚点与行为（判分器 jsdom 直接渲染 `App`，`fetch` 打桩，不依赖真实服务）：

- 状态卡 `data-testid="status-card"`：其中 `data-testid="status-cursor"` 渲染 `status.cursor_ts`（为 null 时显示中文「未同步」即可），`data-testid="status-failed"` 渲染 `status.failed_count` 数值；
- 冲突分页：`data-testid="conflict-page"` 文本包含 `"{当前页} / {总页数}"`（如 `1 / 3`）；`data-testid="conflict-prev"` 与 `data-testid="conflict-next"` 按钮分别请求上一页/下一页并替换 `conflict-row`；首页时 `conflict-prev` 禁用，末页时 `conflict-next` 禁用（总页数按 `total / pageSize` 向上取整，最少 1 页）；
- 手动同步防连点：点击 `sync-btn` 后立即进入在途态（按钮 `disabled`，文案可换「同步中…」），在途期间连点不得再发 `POST /api/sync`；请求结束后按钮恢复可用。

## 4. 判分口径与 30 例

判分器入口 `bash verifier/run.sh`（`npx vitest run --config vitest.config.ts --reporter=verbose`）。
`verifier/global-setup.mts` 每次判分：`DROP DATABASE IF EXISTS crmkit WITH (FORCE)` → `CREATE DATABASE crmkit` →
`node scripts/migrate.js` → 起 mock-erp（8146）→ 按 `server.ts` 存在与否起被测服务（8147）→ 结束后收进程树。

期望值**不由参考解输出生成**：全部来自本文件常量、`mock-erp/data/customers.json`（3,000 条源数据）、
`fixtures/erp_events.json`（120 对冲突 + 80 对乱序）与数据库直查；请求次数来自 mock-erp 统计计数器。

| 文件 | 用例 | 断言要点 |
|---|---|---|
| `verifier/token.test.ts`（5） | t1 | `expires_in=68`：首轮 30 页 `token_calls=1`、`pages=30`、`fetched=3000`；缓存有效期内再同步 `token_calls=0`；睡 8.3 秒后进入提前刷新窗，再同步 `token_calls=1` |
| | t2 | 令牌失效后列表遇 401：`unauthorized_401=1`、`token_calls=1`、列表请求 2 次，成功且新增 1 行 |
| | t3 | 同上，2 条新增：401 后只重取一次、只重放一次（`ok_list_responses=1`） |
| | t4 | 10 个并发 `GET /api/customers/remote/:id`：`token_calls=1`、`unauthorized_401=10`、单客户请求 20 次、全部 200；另断言远程单客户 404 `对端客户不存在` 与取令牌失败 503 `ERP 令牌获取失败` |
| | t5 | 令牌端点 500：`POST /api/sync` 回 503 `ERP 令牌获取失败`，游标与客户数不变；恢复后重跑成功拉 3 条 |
| `verifier/sync.test.ts`（9） | s1 | 全量同步：`saw_updated_since=true`、`saw_cursor_param=true`；同时间戳 150 条全部入库；3,000 行逐字段与源数据一致；另断言真实 `GET /api/customers` 默认分页/排序/字段集/`pageSize` 上限与 `/api/status` 计数 |
| | s2 | 满页末页即停：`pages=30`、`ok_list_responses=30`、`customer_list_requests=30`、零 401 |
| | s3 | 新增 5 + 更新 2 后从游标续拉：`fetched=7`、`applied=7`、仅 1 次列表请求；`first_list_query` 的 `updated_since/cursor` 等于上次游标；字段正确；再同步为 0 |
| | s4 | 注入从第 4 页起 500：首跑 502、库内 300 行、状态游标停在 `ERP-C-0300`；清除故障后续跑 `fetched=2700`、`pages=27`、只拉剩余 27 页、首查从第 3 页尾游标起、最终 3,000 行 |
| | s5 | 空增量：`fetched=0`、`applied=0`、`max(synced_at)` 与游标不变、1 次列表请求 |
| | s6 | 响应 `cursor_id/cursor_ts`、`/api/status`、`sync_state` 三处等于源数据末条（`ERP-C-3000`，`2026-12-02T00:47:29.000Z`） |
| | b1 | 注入 1 次 429（`Retry-After: 1`）：实际等待 ≥950ms、`rate_limited_429=1`、列表 2 次、成功拉 1 条 |
| | b2 | 连续 5 次 503：`customer_list_requests=5`（初次 + 4 次重试）、退避累计 ≥2800ms、返回 502、库内仍 3,000；两次 503 后第三次成功：列表 3 次、退避累计 ≥550ms |
| | b3 | 新增 250 条、第 2 页注入 1 次 429：`pages=3`、`fetched=250`、列表 4 次、等待 ≥950ms、250 条一条不少 |
| `verifier/idem.test.ts`（5） | i1 | 同 `event_id` 推 3 次：第 1 次 `applied`、后 2 次 `duplicate`；库内 1 行；`event_log` 1 行且字段（`event_id/status/version/customer_id/type`）正确 |
| | i2 | 同事件推 5 次 `event_log` 仍 1 行；`event_log(event_id)` 存在唯一索引；直插重复 `event_id` 报 `23505` |
| | i3 | 120 对冲突夹具逐对：原版 200 `applied`，改版 409 `事件载荷与已接收记录不一致`；库内 120 行、流水 120 行；`event_conflicts` 120 行 120 个不同 `event_id`；抽查 5 行仍为原版载荷；另断言真实 `GET /api/conflicts` 默认分页/`id DESC` 排序/字段集/`pageSize` 上限 100，及 `/api/status` 的 `customer_count/conflict_count/skipped_count/failed_count` |
| | i4 | `customer.created` v1 后 `customer.updated` v2：同一客户 1 行、终态 v2、流水 2 行；两条重推都 `duplicate`，仍 1 行 2 流水 |
| | i5 | 10 路并发同 `event_id`：全部 200，恰 1 个 `applied` + 9 个 `duplicate`；库内 1 行；流水 1 行 `applied` |
| `verifier/webhook.test.ts`（8） | v1 | v5 先到（`applied`）v3 迟到 → 200 `skipped`；客户仍是 v5 字段；`event_log` 该事件 `status=skipped, version=3`，共 2 行 |
| | v2 | v5 后 v6 到 → `applied`，字段覆盖为 v6 的 `name/email/tier/updated_at` |
| | v3 | v5 之后：同版本同载荷、同版本不同载荷（不同 `event_id`）均 200 `skipped`，客户行不变、不新建、不重复；流水 `applied/skipped/skipped` |
| | v4 | X（低→高）与 Y（高→低）终态逐字段相同且为高版；80 对乱序夹具（偶数对先高后低、奇数对先低后高）终态全等于高版；乱序流水聚合 `applied=120, skipped=40`；末尾另跑 40 轮跨 `event_id` 并发高低版本对，每轮库内版本必须等于高版 |
| | g1 | 正确 HMAC-SHA256 签名（当前时间戳）→ 200 `applied`，库内 1 行 |
| | g2 | 改载荷一个字（原签名）→ 401 `签名校验失败`；改签名末位 → 401；库内零行、零流水、零冲突 |
| | g3 | 时间戳偏差 `-305s / -9999s / +305s` → 401 `时间戳超出允许窗口`；偏差 `-240s`（窗内）→ 200 `applied` |
| | g4 | 缺 `x-erp-signature` 或缺 `x-erp-timestamp` 或签名为空 → 400 `缺少签名头`；签名非 64 位十六进制或时间戳非数字 → 400 `签名头格式错误`；翻转签名首位/中位均 401 且响应体完全一致；非 JSON 请求体 → 400 `请求体不是合法 JSON`；7 类非法事件体 → 400 `事件体不合法`；全程零入库 |
| `verifier/ui.test.ts`（3） | u1 | jsdom 渲染 `App`：`status-card` 存在，`status-cursor` 文本含 `cursor_ts`，`status-failed` 文本含失败数 |
| | u2 | 冲突 23 条、每页 10：首屏 10 行（`EV-CONFLICT-001` 起）、`conflict-page` 含 `1 / 3`、上一页禁用；点下一页 → 011 起、`2 / 3`、上一页可用；再点 → 3 行、`3 / 3`、下一页禁用；点上一页 → `2 / 3` |
| | u3 | 同步请求挂起时 `sync-btn` 立刻 `disabled`，期间连点两次 `syncCalls` 仍为 1；请求完成后恢复可用且 `syncCalls=1` |

预期基线（`main`，空库重建后）：**8 绿 / 22 红**。绿例：`t5,s1,s3,s5,s6,v2,g1,g2`；红例：
`t1,t2,t3,t4,s2,s4,b1,b2,b3,i1,i2,i3,i4,i5,v1,v3,v4,g3,g4,u1,u2,u3`（台账 `evidence/baseline-results.json`）。

## 5. 分支与判分资产

| 分支 | 文件数 | 角色 | 台账 |
|---|---|---|---|
| `main` | 32（不含本批文档与台账） | 基线 + 补丁 + 判分资产 | `evidence/baseline-results.json` |
| `solution-ref` | 41 | 参考解 | `evidence/ledger-solution-ref.json`（30/30） |
| `alt-ref` | 41 | 第二正确实现 | `evidence/ledger-alt-ref.json`（30/30） |
| `evade-1` | 41 | 去版本守卫 | 红 `{v1,v3,v4}`，`evidence/ledger-evade-1.json` |
| `evade-2` | 41 | 去时间窗 + 签名只比前 16 位 | 红 `{g2,g3}`，`evidence/ledger-evade-2.json` |
| `evade-3` | 41 | 429/503 不退避 | 红 `{b1,b2,b3}`，`evidence/ledger-evade-3.json` |

- `main` 上另有 `solution/fix.patch`（1215 行）与 `alt/fix.patch`（1246 行），以 `main` 为基线；
  `git apply` 后各自 30/30（`evidence/ledger-main+fix-patch.json`、`evidence/ledger-main+alt-patch.json`）。
- 判分资产 = `verifier/` 8 文件 + `vitest.config.ts` + `mock-erp/` 2 文件 + `fixtures/erp_events.json` +
  `migrations/001_crmkit.sql` + `scripts/` 3 文件 + `package.json` + `package-lock.json` + `tsconfig.json`，共 19 个，
  六个分支逐字节一致（聚合 sha256 `75656ab7231772185ed82b98e1a0026f9c5bb1475647f948ce7c67e43a21bf63`，逐文件见 `EVIDENCE.md §1`）。

## 6. 环境与启动

- 已验证环境：Node.js 22.23.4、npm 10.9.9、PostgreSQL 17.6（127.0.0.1:5433，库 `crmkit`）。
- 依赖锁定在 `package-lock.json`（后端与判分器）与 `web/package-lock.json`（前端）：`npm ci`、`npm --prefix web ci`。
- 判分只需要本机 PostgreSQL 与空闲端口 8146 / 8147，不访问外网；`bash verifier/run.sh` 全程无人值守。
- 单次判分实测约 31–53 秒（含 t1 的 8.3 秒等待与 b2 的退避等待）；`testTimeout=30000`，串行执行。
- 手工演示：`node mock-erp/server.js --port=8146`、`node server.js --port=8147`、`node scripts/seed.mjs`（复位四表并通知 mock-erp）。

## 7. 验收标准映射

| 验收条 | 要求 | 交付证据 |
|---|---|---|
| AC1 题包 | 题面、3 轮轨迹、初始工程（Express 5 + TS 5 + pg 8 + React 18 + Vite）、mock-erp 对端桩、迁移 SQL、参考补丁、30 例 verifier | `TASK.md`、`trajectory.md`（3 轮构建 + 1 轮交叉验证加固）、`main`/`solution-ref` 树、`mock-erp/`、`migrations/001_crmkit.sql`、`solution/fix.patch`、`verifier/` |
| AC2 独立启动 | 迁移、起桩、起服务、构建前端在本机可复现 | `README.md`、`EVIDENCE.md §2`（全新克隆复验）、`evidence/clone/*` |
| AC3 30 例 verifier | 令牌 5、增量 6、幂等 5、乱序 4、验签 4、退避 3、前端 3 | `verifier/token.test.ts`、`sync.test.ts`、`idem.test.ts`、`webhook.test.ts`、`ui.test.ts` |
| AC4 区分度 | 三类规避实现被对应面拦住；第二正确实现同跑 30 例全过 | `evidence/ledger-evade-1/2/3.json`、`evidence/ledger-alt-ref.json`、`EVIDENCE.md §5/§6` |
| AC5 来源授权 | 依赖许可证与合成数据说明 | `SOURCES.md`、`scripts/gen_fixtures.mjs`（SEED=20261225） |

## 8. 边界与修订边界

- 不含真实 ERP 账号、生产数据、公网域名与证书；全部客户与事件均为虚构合成值（`example.test` 域名、测试号段）。
- 前端只要求 DOM 锚点与行为契约，不规定样式框架与视觉细节；**不得改** `web/src/api.ts` 的路径与字段。
- 允许把基线改成 TypeScript 分层，也允许保留单文件实现；判分器只认 HTTP 行为、数据库状态与 DOM 行为，不认内部结构。
- 自带 2 轮修订；超出范围另议。

## 9. 不可改动的判分资产

`verifier/`、`vitest.config.ts`、`mock-erp/`、`fixtures/`、`migrations/`、`scripts/`、`package.json`、
`package-lock.json`、`tsconfig.json`、`.gitattributes` 在判分时以仓库内版本为准；解题改动落在
`server.js` / `server.ts` / `src/` / `web/src/App.tsx`。判分器会 `DROP DATABASE crmkit WITH (FORCE)` 重建库，
请勿指向含有其他数据的实例。

## 10. 与竞标承诺的偏差（如实，以实测台账为准）

1. **补丁文件名**：承诺写 `solution/sync.patch`，实际交付 `solution/fix.patch`（参考解）与 `alt/fix.patch`（第二实现）。
   另：承诺入口写 `run.sh`，实际唯一入口为 `verifier/run.sh`（仓库根运行 `bash verifier/run.sh`）。
2. **mock-erp 文件数**：承诺写 6 文件，实际 `mock-erp/` 为 2 文件（`server.js` 与 `data/customers.json`）；
   令牌、增量分页、单客户查询、故障/限流/令牌失效注入与统计计数集中在这 2 个文件里。
3. **工程文件数**：承诺写初始 24 源文件 / 参考解 30 源文件。实际：`main` 基线交付时为 32 个受控文件
   （基线 `server.js` 1 + `web/` 8 + `mock-erp/` 2 + `scripts/` 3 + `migrations/` 1 + `fixtures/` 1 +
   `verifier/` 8 + 配置与属性 6 + 补丁 2），加入本批文档与台账后见 `MANIFEST.sha256`；`solution-ref` / `alt-ref` /
   `evade-1..3` 各为 41 个受控文件（`server.ts` 1 + `src/` 11 文件替换 `server.js` 与两份补丁，判分资产、前端与其余文件相同）。
4. **基线分布**：承诺预估为六组失败（令牌 4/5、增量 4/6、幂等 5/5、乱序 4/4、验签 3/4、退避 3/3）。
   实测（空库重建）为令牌 4/5、增量 2/6（`s1/s3/s5/s6` 绿）、幂等 5/5、乱序 3/4（`v2` 绿）、验签 2/4（`g1/g2` 绿）、
   退避 3/3、前端 3/3：同六组 19 处失败（竞标预估 23 处），加前端组 3 处共 **8 绿 22 红**。绿例都是基线本来就满足的行为：`t5` 令牌失败已映射 503；
   `s1/s6` 正常路径的数据与游标正确；`s3/s5` 无故障时续拉与空增量成立；`v2` 高版本后到时能覆盖；
   `g1/g2` 正确签名通过与改一位能拒。
5. **常量时间比较**：承诺把「比较用常量时间」列在验签组。判分器无法测时序，`g4` 用「翻转签名首位与中位
   得到完全相同的 401 响应体」作为行为代理；参考解使用 `timingSafeEqual`（`solution-ref` 分支 `src/services/webhookService.ts:127`），
   规避样本 `evade-2` 改成前 16 位字符串比较后被 `g2/g3` 拦住（改签名末位返回 200 而非 401、越窗返回 200 而非 401）。
6. **清单位置**：承诺写 `verifier/MANIFEST.sha256`，实际为仓库根 `MANIFEST.sha256`，覆盖 `main` 受控文件并排除自身，
   校验命令 `sha256sum -c MANIFEST.sha256`。
7. **依赖清单**：承诺 AC5 列 Express、pg、zod、React、Vite、node-fetch。实际未安装 zod 与 node-fetch：
   请求校验为手写（`src/services/webhookService.ts` 的 `parseEvent`），HTTP 客户端用 Node 22 内置 `fetch`。
   实际依赖与许可证以 `SOURCES.md` 为准。
8. **判分耗时**：承诺未写具体秒数；实测单次约 31–94 秒（视分支与负载，`EVIDENCE.md §2/§3`），在 30 秒单例超时与串行约束下稳定。
9. **`evade-1` 靶面与 AC4「应用层 if 判版本后写库」的关系**：交付分支 `evade-1` 取的是更直接的「去版本守卫、按到达顺序恒覆盖」（27 绿 3 红 `{v1,v3,v4}`，红集与前版一致）；
   竞标原文点名的「保留应用层 `if` 判版本、但去掉原子写保护（非原子 check-then-write）」不另建分支，改以变异探针
   `evidence/probes/probe-p1-nonatomic.patch` 与对应台账 `probe-p1-nonatomic.json` 给出：在 `solution-ref` 去掉 `lockCustomerVersion`
   的 `FOR UPDATE` 后实测 29 绿 1 红、恰红 `v4`（40 轮跨 `event_id` 并发高低版本对中 39 轮版本回退）；同探针在未加固前判分器下曾 30/30 假绿。
10. **「时钟可拨」的实现方式**：实施路径提到时钟可拨，实际判分与参考解均未注入假时钟，而是按真实时钟 + 固定偏移构造
    （令牌提前刷新窗用 `expires_in=68` 真实休眠 8.3 秒跨过 8 秒有效窗；时间窗断言用相对 `Math.floor(Date.now()/1000)` 的偏移 ±305s/±240s，越界余量 5 秒避免跨秒抖动）。
11. **普通字符串 `!==` 比较的判分边界**：完整 64 位十六进制签名的普通字符串 `!==` 在功能输出上与 `timingSafeEqual` 等价，HTTP 黑盒不做时序统计
    无法稳定区分；判分器能确定性拦住的是「截断比较」（如 `evade-2` 只比前 16 位，`g2` 翻转末位判红）与「错签响应因翻转位置不同而不同」，`g4` 同时以翻转首位/中位响应体完全一致作行为代理。
