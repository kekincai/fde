# 熵源清单

状态：✅ 已收敛　🔧 进行中 / 已排入任务池　⏸ 已决定保持现状（见 [task-pool.md](task-pool.md)）

## 1. 重复实现

| # | 概念 | 重构前 | 现在的唯一实现 | 状态 |
|---|---|---|---|---|
| D1 | 紙面可见规则（已发布且分数 ≥ 40） | 4 种写法散在 `index.ts`、邮件模块 | `articles/visibility.ts` `visibleArticles()` | ✅ |
| D2 | 文章列表筛选、分页、全文检索 | `/api/articles` 与 `/api/bookmarks` 各写一遍 | `articles/query.ts` `listArticles()` | ✅ |
| D3 | “実務频道 = 不是论文/报告/求人” | SQL 5 处 + JS 1 处 | `articles/channels.ts` | ✅ |
| D4 | 同源 / 登录 / 管理员 / 运维令牌检查 | 9 + 7 + 2 + 4 处内联 | `platform/http.ts` 路由守卫 | ✅ |
| D5 | SHA-256 | `index.ts` 的 `sha256` 与邮件模块的 `digest` | `platform/hash.ts` | ✅ |
| D6 | JST 日期 | `jstDay()`、`Intl` 版、SQL 版 | `platform/time.ts`（SQL 版留在报表内，属于查询本身） | ✅ |
| D7 | 抓取成功率公式、运行汇总列 | 管理报表与日报各一份 | `ingest/runs.ts` | ✅ |
| D8 | 访客身份表达式、JST 窗口起点 | 报表 SQL 里重复 9 次 / 8 次 | `analytics/report.ts` 内的 `visitor()`、`WINDOW_START` | ✅ |
| D9 | 五大支柱列表、支柱日文名 | Worker 3 处 + 前端 2 处 | `shared/taxonomy.ts` | ✅ |
| D10 | 主题层、日本视角、优先级、地域、排序、频道 | 前后端各一份 | `shared/taxonomy.ts` | ✅ |
| D11 | 分析事件名、版面、设备类型 | 前后端各一份 | `shared/analytics.ts` | ✅ |
| D12 | 站点名、域名 | 前端文件被 Worker 反向引用；`ＦＤＥレーダー` 字面量 7 处、`FDE Radar` 7 处 | `shared/site.ts`（`SITE_NAME` `SITE_NAME_LATIN` `SITE_TITLE` `pageTitle()`），架构测试禁止别处再写 | ✅ |
| D13 | 来源配置的默认值（`?? 'required'` ×4、`?? 20` ×3、`enabled !== false` ×4） | 每个使用处各自兜底 | `ingest/sourceRegistry.ts` `defineSource()` | ✅ |
| D14 | 来源配置的读取 | 一半字段读 D1 行、一半读登记表再合并；运行状态混在配置类型里 | 配置只来自登记表；运行状态是独立的 `SourceState` | ✅ |
| D15 | 针对单个来源的特例（arXiv 条目上限与限流冷却、Qiita 响应格式、Yahoo 综合新闻过滤） | 按来源 id 写死在管线和解析器里 | 登记表上的字段 `feedEntryLimit` `rateLimitCooldownHours` `apiFormat` `generalNews` | ✅ |
| D16 | 接口请求/响应类型 | 前端手写 `ApiArticle`、`AdminData` 等，Worker 端无类型 | `shared/api.ts`，两端都引用 | ✅ |
| D17 | 前端里的接口地址、fetch 选项、行→文章的转换 | 散在 8 个文件；`map(fromApi).filter(…)` 重复 4 次 | `src/lib/api.ts` | ✅ |
| D18 | 分析版面（section）的推导 | `RadarApp` 里 3 处，且“页面浏览”与“切换版面”对三面、日本レンズ的归类不一致 | 统一即改变统计口径 | ⏸ P8 |
| D19 | 内容类型的日文标签 | Worker 摘要句一套，界面一套，用词不同 | — | ⏸ |

## 2. 技术方案清单（同一类问题用了几种做法）

| 问题 | 现有做法 | 规范做法 | 状态 |
|---|---|---|---|
| 路由鉴权 | 内联 `if` | 路由守卫中间件 | ✅ |
| SQL 批量写 | `for` + `slice(…, 20)`、`chunks(…, 50)`、`chunks(…, 90)` | `platform/d1.ts` 的 `chunks` / `runInBatches` | ✅ |
| 日志 | 大多是 `console.error({ event, … })` 结构化；`semantic review failed` 一处是纯字符串 | 全部结构化（架构测试检查） | ✅ |
| 错误响应 | 公开读接口 503 + 空数据；账户接口 `{ error }`；分析接口 `{ ok: false }` | 属于对外契约，保持 | 不改 |
| 快照/缓存 | KV 快照（总览、覆盖）+ Cache API（公开读）+ 浏览器 `no-cache` | 各有明确用途，已在架构地图登记 | 不改 |
| 测试 | 纯函数单测；契约测试 + golden；架构测试 | 三层都保留 | ✅ |
| 前端取数 | `fetch`、`fetchPublic`、各组件自拼 URL | `src/lib/api.ts`（架构测试禁止别处写接口路径或调用 fetch） | ✅ |
| 前端状态 | URL 状态 hook + `RadarApp` 内 useState + Context | 保持；`RadarApp`（296 行）评估后不拆，理由见任务池 | 不改 |

## 3. 偏差清单（代码、配置、文档互相不一致）

| # | 偏差 | 状态 |
|---|---|---|
| V1 | `wrangler.toml` 已不调度日报，但测试要求它存在（主分支测试失败） | ✅ 测试改为“已调度的必须有处理器，采集与健康检查必须调度” |
| V2 | 日报定时已关，`docs/operations.md`、`docs/architecture.md` 和测试邮件正文仍写“每天 18:30 发送日报” | 文档已按事实更正为“定时发送停止中”；测试邮件正文 ⏸ 取决于日报去留（P1） |
| V3 | `docs/architecture.md` 的目录结构仍是重构前的平铺文件 | ✅ 架构、开发、接口、采集、运维文档已同步 |
| V4 | 没有任何 CI；推送到 `main` 即部署，测试失败也会上线 | 🔧 加 `npm run verify` 与工作流；是否作为部署门禁 ⏸ |
| V5 | `/api/articles` 返回 `articles` 表全部列（`a.*`），包含读者端不用的内部字段 | ✅ 只返回契约类型里的 27 个字段，字段清单由类型约束为一处 |
| V6 | 规则直接发布的候选记录 `semantic_decision = 'pending'`（应为“未审查”语义） | ⏸ 改动会影响存量数据的含义 |
| V7 | Qiita 回填的起始日取 UTC 日期（JST 基线日的前一天） | ⏸ 行为差一天，无害但不精确 |
| V8 | HTML 列表页解析没有自动化测试（依赖 Workers 运行时） | 🔧 可用 `wrangler dev` 手动验证；长期需 workerd 测试 |
