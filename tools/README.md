# 本地快照查询

CLI 入口为 `scripts/agent-query.mjs`，源码位于 `packages/snapshot/src/`。离线查询使用 Node.js ≥ 24.0.0 内置的 `node:sqlite`。

在 `tools/` 目录构建并查看命令帮助：

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm typecheck
node scripts/agent-query.mjs --help
```

| 模块 | 职责 |
|---|---|
| `reader` / `common` / `types` | 只读访问快照，校验身份，定义数据类型 |
| `query` / `search` | 查询、投影、分页与输出 |
| `adapters` | 解析已核对的配方规则 |
| `cache` / `raw` | 按来源或目标检索结构索引，读取观测引用 |
| `names` | 默认译名、生效译名及逐键来源 |
| `features` / `discovery` / `semantic` | 物品特征、相近项、重复候选、混合检索与重排缓存 |
| `tree` | 展开上下游依赖，保留环、汇合路径和规则证据 |
| `tasks` | 来源、用途、物品比较和变化摘要 |
| `workspace` | 发现和绑定工作区快照 |
| `trace` / `diff` | 按节点追踪关系，比较快照 |
| `summary` / `journal` | 完整性摘要与查询记录 |

事实查询直接读取快照。关系查询首次使用时构建结构索引，后续查询复用该索引。

在仓库根目录运行 `node scripts/verify.mjs --suite synthetic` 验证 CLI 和查询流程。[操作指引](../docs/operations.md) · [查询契约](../docs/query-contract.md) · [语义检索配置](semantic/README.md) · [许可声明](NOTICES.md)
