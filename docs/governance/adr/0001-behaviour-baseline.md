# ADR-0001 用契约测试和 golden 文件固定行为基线

- 状态：已采纳（2026-12-24）

## 背景

重构的硬约束是“现有功能、数据兼容性和外部契约不变”。重构前只有纯函数的单元测试，
HTTP 接口、Cron、Queue 消费和写库结果没有任何测试；`worker/index.ts` 一个文件 1821 行。

## 方案比较

| 方案 | 优点 | 缺点 |
|---|---|---|
| A. 只靠现有单元测试 + 人工点页面 | 零成本 | 改 SQL、改检查顺序时没有保护 |
| B. 为每个接口手写断言 | 精确 | 量大，写的时候就会漏掉没想到的字段 |
| C. 真实 Worker + 本地 D1/KV，录制整份响应和表内容为 golden | 覆盖面最大，改动成本最低 | 要处理时间、UUID 等不稳定值 |

## 决定

采用 C。`test/support/platform.ts` 用 wrangler 的 `getPlatformProxy` 启动本地 D1/KV 并应用全部迁移，
桩掉上游抓取、Workers AI、Queue 和 Resend；`test/support/golden.ts` 把 UUID、时间戳归一化后与
`test/contract/golden/` 比较。行为有意变化时用 `UPDATE_GOLDEN=1` 重录，并在提交说明里解释。

## 覆盖不到的地方（照实记录）

- 成功的 Passkey 注册/登录（需要真实的 WebAuthn 签名）。
- HTML 列表页解析（依赖 Workers 的 `HTMLRewriter`，Node 里没有）。
- Hyperdrive / R2 归档路径、边缘缓存、真实的 Workers AI 输出。
- D1 故障时的 503 分支。
