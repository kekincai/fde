# ADR-0002 Worker 按功能分层，入口只做装配

- 状态：已采纳（2026-12-24）

## 背景

`worker/index.ts` 同时是路由、鉴权、SQL、采集管线、富化规则、归档和入口。任何改动都要读它，
多人（或多个 Agent）并行时必然冲突。同一条规则被写了多遍：紙面可见条件 4 处、
文章筛选逻辑 2 处、同源检查 9 处、登录检查 7 处、SHA-256 2 处、成功率公式 2 处。

## 方案比较

| 方案 | 说明 | 结论 |
|---|---|---|
| A. 按技术分层（routes/ services/ repositories/） | 传统三层 | 加一个功能要同时改三个目录，局部性差 |
| B. 按功能分目录，每个功能自带路由和读写 | 加功能只动一个目录 | **采用** |
| C. 保持平铺，只把大文件切成多个文件 | 改动最小 | 没有边界可以强制，很快回到原样 |

## 决定

- `articles/` `ingest/` `analytics/` `notifications/` `accounts/` 各自拥有自己的路由和表；
  `platform/` 放与业务无关的底座；`index.ts` `app.ts` `schedule.ts` 只负责装配。
- 依赖方向固定为 `platform ← articles ← ingest ← {analytics, notifications} ← accounts ← 入口`
  （详见 [architecture-map.md](../architecture-map.md)），由架构测试强制。
- 每张表只有一个写入模块，由架构测试强制。
- `intelligence.ts` 改名为 `ingest/review.ts`：它是 Hard Gate 和语义审查；“intelligence”同时还指
  规则富化（现在的 `ingest/enrich.ts`），一个词两个意思。

## 后果

- 文件从 1 个 1821 行变成 30 多个，最大的约 330 行。
- 行为不变：契约测试的 golden 文件没有变化。

## 独立评审（2026-12-24）

另起一个只读评审，把拆分前后的两个入口同时加载，喂完全相同的假 D1/KV/Queue/AI/外部请求，
比较每条 SQL、绑定参数、日志事件、响应和队列确认：HTTP 约 2.8 万个场景、列表查询 3000 个、
Cron 2080 个、Queue 720 个。结论是只有下面三处差别，都已接受：

| 差别 | 影响 | 处理 |
|---|---|---|
| Passkey 登录后返回的收藏 id 改为按收藏时间倒序 | 与 `/api/auth/me` 一致，原来无序 | 有意 |
| `POST /api/ingest/dispatch` 的请求体是字面量 `null` 时，两边都返回 500；原来在出错前已同步过一次来源登记表，现在没有 | 无：同步在每次正常调度时都会执行 | 接受 |
| 语义审查返回的支柱不是字符串（例如数组）时，原来会把它原样写入，现在回落为 Deploy | 更安全；输出受 JSON Schema 约束，实际不可达 | 有意 |

评审没有覆盖：HTML 列表解析与 API 类解析器的差分执行、Hyperdrive 归档路径、真实 Workers 运行时与边缘缓存。
