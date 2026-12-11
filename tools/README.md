# 本地快照查询

入口为 `scripts/agent-query.mjs`，活跃内核位于 `packages/snapshot/src/`。基础查询仅依赖 Node.js ≥24.0.0 内置模块；语义召回支持 API 嵌入与可选重排，配置见[语义检索](semantic/README.md)。

```text
pnpm install --frozen-lockfile
pnpm build
pnpm typecheck
node scripts/agent-query.mjs --help
```

工作区构建 snapshot 包，许可见 [NOTICES.md](NOTICES.md)。

| 模块 | 职责 |
|---|---|
| reader / common / types | 只读事实、身份校验与数据类型 |
| query / search | 按需事实查询、目标投影、分页和输出 |
| adapters | 已核对规则的语义解释 |
| cache / raw | 按 source/target 检索的派生 SQLite 索引、观测引用 |
| names | 默认／有效译名、逐键来源、旧补充兼容 |
| features / discovery / semantic | 物品特征、相近项、重复候选、混合召回和重排缓存 |
| tree | 上下游依赖图、环与汇合路径、规则证据和停止边界 |
| tasks | 来源、用途、对象比较和变化摘要 |
| workspace | 快照绑定、自动发现和工作目录 |
| trace / diff | 按节点追踪与快照比较 |
| summary / journal | 完整性摘要和尽力保存的查询账本 |

事实查询不创建缓存；单配方 show 直接解释目标。关联查询首次构建索引，后续按需读取记录；证据不再同时嵌入每个投影。标签成员按查询展开。完整 diff 是明确的批量分析，会读取全部相关投影。

用法见[查询契约](../docs/query-contract.md)，部署见[操作指引](../docs/operations.md)。验证入口为 `scripts/verify.mjs --suite synthetic`，包含原有语义验收、内容检查和实际 CLI 工作区流程。
