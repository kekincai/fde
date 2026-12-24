# 架构治理（降熵）工作区

这里记录“把代码库收敛到理想形态”的持续工作：现状地图、规则、决策、任务池和进度。

| 文件 | 内容 |
|---|---|
| [architecture-map.md](architecture-map.md) | 架构地图、依赖方向、状态所有权、**由测试强制执行的规则** |
| [entropy-inventory.md](entropy-inventory.md) | 重复实现清单、技术方案清单、偏差清单（含已处理与未处理） |
| [task-pool.md](task-pool.md) | 优化任务池与**待确认事项**（需要产品决策 / 重大变更 / 破坏性迁移） |
| [progress.md](progress.md) | 每一批做了什么、怎么验证的 |
| [adr/](adr/) | 架构决策记录 |

## 每一批的做法

1. 扫描，找出熵源，查清真实调用方。
2. 列出几种方案，选总复杂度最低的，写成 ADR（小决策直接写在提交说明里）。
3. 先确认行为基线能覆盖要动的地方（`test/contract`），不够就先补。
4. 一次迁完全部调用方，删掉被替换的旧实现，不留新旧并存。
5. `npm run verify` 全绿，契约测试的 golden 文件没有变化（或变化是有意的并写进提交说明）。
6. 需要防回退的规则，加到 `test/architecture/architecture.test.ts`。
7. 更新本目录，继续下一批。

## 验证命令

```bash
npm run verify
```

它依次跑 lint、类型检查、Astro 检查、全部测试（单元、契约、架构）和构建。

改动了接口的**预期行为**时，重新录制 golden 并在提交说明里写清楚为什么变：

```bash
UPDATE_GOLDEN=1 npm test
```
