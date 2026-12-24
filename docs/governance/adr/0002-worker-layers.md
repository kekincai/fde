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
- 行为不变：契约测试的 golden 文件没有变化。唯一有意的差别：Passkey 登录后返回的收藏 id
  改为按收藏时间倒序（与 `/api/auth/me` 一致，原来无序）。
