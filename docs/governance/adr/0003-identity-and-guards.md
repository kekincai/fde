# ADR-0003 身份惰性解析，守卫放在 platform

- 状态：已采纳（2026-12-24）

## 背景

几乎每个功能的路由都要判断“是否同源”“是否登录”“是否管理员”“是否持有运维令牌”。
会话存在 `accounts/` 的表里；如果守卫放在 `accounts/`，那么 `analytics/` `ingest/` 都要依赖 `accounts/`，
而收藏（`accounts/`）又要往 `analytics/` 写事件，目录之间成环。

## 方案比较

| 方案 | 说明 | 结论 |
|---|---|---|
| A. 守卫放 `accounts/`，接受目录级环 | 最直接 | 无法用“只依赖下层”这条规则约束 |
| B. 全局中间件提前读会话 | 简单 | 每个带 cookie 的公开读请求都多一次 D1 读，还可能多一次写（更新 last_seen_at），改变了行为和成本 |
| C. `accounts/` 注册一个惰性的 `identity()`，守卫在 `platform/` 里调用它 | 不改变任何请求的读写时机 | **采用** |

## 决定

`identityResolver`（`accounts/sessions.ts`）只在 `c.var` 上放一个带记忆的函数，不访问数据库；
`requireUser` 等守卫（`platform/http.ts`）在需要时才调用。各路由里检查的先后顺序与重构前一致
（同源 → 限流/参数 → 会话），由契约测试覆盖。
