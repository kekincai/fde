# 架构地图

> 规则部分由 `test/architecture/architecture.test.ts` 在每次 `npm test` 时强制检查。
> 修改规则时，测试里的表和本文件一起改。

## 1. 三个区域

```mermaid
flowchart LR
  src["src/ 读者端（Astro + React）"] --> shared["shared/ 前后端共同词汇"]
  worker["worker/ Cloudflare Worker"] --> shared
```

- `shared/` 不依赖任何一方。
- `src/` 与 `worker/` 互不引用，只通过 HTTP 接口和 `shared/` 对齐。

| 目录 | 职责 |
|---|---|
| `shared/site.ts` | 站点名称、域名、仓库地址 |
| `shared/taxonomy.ts` | 五大支柱及日文名、优先级、地域、频道、排序、内容类型、来源类型、主题层、日本视角 |
| `shared/analytics.ts` | 读者端可上报的事件、版面、设备类型 |
| `shared/api.ts` | 读者端接口的请求参数与响应形状（文章行、分页、总览、章节覆盖、账户、会话、统计事件、管理报表） |

## 2. Worker 的分层

```mermaid
flowchart TB
  entry["入口：index.ts · app.ts · schedule.ts"]
  accounts["accounts/ 会话、Passkey、收藏"]
  analytics["analytics/ 事件日志、管理报表"]
  notifications["notifications/ 邮件"]
  ingest["ingest/ 采集管线"]
  articles["articles/ 文章读取模型"]
  platform["platform/ 绑定、HTTP 守卫、哈希、D1、文本、时间"]
  entry --> accounts & analytics & notifications & ingest & articles
  accounts --> analytics & articles
  analytics --> ingest & articles
  notifications --> ingest & articles
  ingest --> articles
  accounts & analytics & notifications & ingest & articles --> platform
```

规则：一层只能引用自己、图中箭头指向的层、以及 `shared/`。入口模块负责装配，谁也不引用它。

| 层 | 对外接口（其他层可以用的东西） | 内部细节 |
|---|---|---|
| `platform/` | `Env`、`newRouter` 与路由守卫（`sameOriginOnly` `requireUser` `requireAdmin` `requireOperator` `requireOperatorOrAdmin`）、`sha256`、`errorMessage`、`chunks`/`runInBatches`、`cleanText`、`jstDay`、`readSnapshot`、请求体上限与限流 | — |
| `articles/` | `visibleArticles()`（紙面可见规则）、`channelCondition()`、`listArticles()`/`readArticle()`、`readOverview()`/`readCoverage()`、章节定义、FTS 分词、`articleRoutes` | SQL 拼接、排序表达式 |
| `ingest/` | `dispatchDueSources` `dispatchManually` `dispatchBackfill`、`consumeIngestBatch`、`ingestRoutes`、`FETCH_RUN_TOTALS`/`fetchSuccessRate` | 抓取、解析、富化、Hard Gate、语义审查、候选记录、发布、归档 |
| `analytics/` | `recordBookmarkEvent`、`analyticsRoutes` | 事件校验、报表 SQL |
| `notifications/` | `monitorIngestionHealth` `sendDailyDigest`、`notificationRoutes` | 邮件渲染、Resend 调用 |
| `accounts/` | `identityResolver`、`purgeExpiredSessions`、`authRoutes`、`bookmarkRoutes` | 会话 cookie、WebAuthn 流程 |

### 身份的传递方式（ADR-0003）

`accounts/sessions.ts` 的 `identityResolver` 给每个 `/api/` 请求挂上惰性的 `c.var.identity()`；
`platform/http.ts` 里的守卫只依赖这个函数，不依赖 `accounts/`。因此任何功能的路由都只需要 `platform/`。

## 3. 状态所有权

每张表只有一个模块可以写（测试强制）。读取不受限，但读“紙面可见文章”必须用 `visibleArticles()`。

| 状态 | 唯一写入方 | 说明 |
|---|---|---|
| `articles`、`articles_fts` | `ingest/publish.ts` | 以及迁移脚本 |
| `ingest_candidates` | `ingest/candidates.ts` | 以及迁移脚本 |
| `sources` | `ingest/sources.ts` | 配置来自登记表，运行状态由采集写入 |
| `fetch_runs`、`source_quality_daily` | `ingest/pipeline.ts` | |
| `users`、`passkey_credentials` | `accounts/authRoutes.ts` | |
| `auth_challenges`、`user_sessions` | `accounts/authRoutes.ts`、`accounts/sessions.ts` | |
| `user_bookmarks` | `accounts/bookmarks.ts` | |
| `analytics_events` | `analytics/events.ts` | |
| `request_rate_limits` | `platform/securityControls.ts` | |
| PostgreSQL `fde.source_archives`（或 R2） | `ingest/archive.ts` | 原始抓取结果 |
| KV `snapshot:overview` / `snapshot:coverage` | `articles/siteSummary.ts` | 15 分钟快照 |
| KV `email:daily:*` / `email:failure-cooldown:*` | `notifications/email.ts` | 发送标记与冷却 |
| Cache API `fde-public-api` | `articles/routes.ts` | 公开读接口的边缘缓存 |
| 来源配置 | `ingest/sourceRegistry.ts` | 代码即配置，默认值只在 `defineSource()` 里决定一次；管线只读登记表。`sources` 表里的配置列是给 SQL（到期判断、报表）用的副本，每次调度同步 |
| 来源运行状态（缓存校验值、连续失败次数、退避） | `ingest/sources.ts`（`sources` 表） | 以 `TrackedSource.state` 传给管线 |
| Cron 字符串 | `worker/schedule.ts` | 与 `wrangler.toml` 的一致性由 `schedule.test.ts` 检查 |
| 读者端 URL 状态 | `src/components/radar/useRadarState.ts` | 视图与筛选条件都映射到 URL |
| 读者端会话、收藏、总览、章节覆盖 | `src/components/RadarApp.tsx` | 通过 `PaperProvider` 下发 |

## 4. 一次请求 / 一次采集怎么走

```mermaid
flowchart LR
  req["/api/* 请求"] --> app["app.ts"] --> routes["各层 routes"] --> store["各层的读写函数"] --> d1[("D1 / KV")]
  cron["Cron 0 */6"] --> schedule["schedule.ts"] --> dispatch["ingest/dispatch.ts"] --> queue[("Queue")]
  queue --> consumer["ingest/queue.ts"] --> pipeline["ingest/pipeline.ts"]
  pipeline --> fetch["fetchSource → parsers → enrich"]
  pipeline --> gate["review: Hard Gate + Workers AI"]
  pipeline --> publish["publish.ts → articles + FTS + candidates"]
```

## 5. 由测试强制的规则一览

| 规则 | 测试 |
|---|---|
| `worker`/`src`/`shared` 单向依赖 | `architecture.test.ts` |
| Worker 各层只依赖下层 | 同上 |
| 无 import 环 | 同上 |
| 每张表只有所有者模块写入 | 同上 |
| 紙面可见规则只定义一次 | 同上 |
| `/api/` 路由只注册在路由模块里 | 同上 |
| 不按来源 id 写特例；来源默认值只在登记表里决定 | 同上 |
| 读者端只通过 `src/lib/api.ts` 访问 Worker | 同上 |
| 所有接口、Cron、Queue 的外部行为不变 | `test/contract/*.contract.test.ts` + golden |
| Cron 字符串与 `wrangler.toml` 一致 | `worker/schedule.test.ts` |
| Queue 重试次数与 `wrangler.toml` 一致 | `worker/ingest/fetchPolicy.test.ts` |
| 标签表覆盖所有内容类型/来源类型/日本视角 | TypeScript（`satisfies`） |
