[English](README.md) | [简体中文](README.zh-CN.md)

# Modpack-RAG

Modpack-RAG 将运行中的 Minecraft 整合包导出为不可变的 SQLite 快照。用 CLI、Agent Skill 或 MCP 服务器即可离线查看实际加载的配方，追踪物品来源、用途和依赖关系，比较两次采集的变化。

| 组件 | 环境要求 |
|---|---|
| 游戏内采集器 | Minecraft 1.21.1、NeoForge、Java 21 |
| CLI 与 MCP 服务器 | Node.js ≥ 24.0.0，使用内置的 `node:sqlite`，运行时无第三方 npm 依赖 |
| 从源码构建 | 除 Node.js 外，还需完整 JDK 21 和 pnpm ≥ 9.0.0 |

## 快速开始

1. 解压发布归档，或按[操作指引](docs/operations.md)从源码构建。
2. 将 `exporter/build/libs/modpack-rag-exporter-1.3.0.jar` 放入实例的 `mods/` 目录。进入世界，以权限等级 2 执行 `/modpack_rag dump`。
3. 在整合包工作目录绑定已发布的快照并查询。将 `<tool-dir>` 替换为实际安装路径。

   ```sh
   node "<tool-dir>/tools/scripts/agent-query.mjs" use --snapshot modpack-rag/latest.json
   node "<tool-dir>/tools/scripts/agent-query.mjs" find --kind item --id minecraft:iron_ingot
   node "<tool-dir>/tools/scripts/agent-query.mjs" sources --id minecraft:iron_ingot
   ```

4. 如需 Agent Skill，在工具目录执行 `node scripts/install-agent-skill.mjs`。随后在整合包工作区开启新的 Agent 会话，使用 `$modpack-rag-query`。

- 重新采集后，再次执行 `use` 切换到新快照。
- 单人模式自动导出默认译名和当前资源包生效的译名。专用服快照可复制到装有采集器的客户端，执行 `/modpack_rag_language <absolute-path-to-snapshot.sqlite>` 补充译名。

## MCP Server

在 MCP 客户端配置中添加以下 stdio 服务器，将两个占位符替换为绝对路径。

```json
{
  "mcpServers": {
    "modpack-rag": {
      "command": "node",
      "args": ["<tool-dir>/tools/scripts/mcp-server.mjs", "--workspace", "<modpack-dir>"]
    }
  }
}
```

调用 `modpack_overview` 核对工作区绑定的快照。重新采集后，调用 `modpack_bind_snapshot`，将 `snapshot` 设为 `modpack-rag/latest.json` 的绝对路径。[MCP 工具与参数](docs/query-contract.md#mcp-server)

## 常用命令

物品、配方、战利品、Data Maps、世界生成及其关联都可离线查询。在 `node "<tool-dir>/tools/scripts/agent-query.mjs"` 后接以下命令。

| 任务 | 命令 |
|---|---|
| 检查配方或物品 | `show --kind recipe --id <recipe-id>`、`inspect --id <item-id>` |
| 查来源与用途 | `sources --id <item-id>`、`uses --id <item-id>` |
| 查看 Data Maps 或世界生成 | `find --kind data_map`、`find --kind biome` |
| 按名称找同类物品 | `similar --text "苹果酱及其各种形式" --profile name` |
| 展开依赖树 | `tree --id <item-id> --direction upstream` |
| 查两种物品之间的下游路径 | `path --from <item-id> --to <target-id>` |
| 列出配方指定槽位的替代候选 | `substitutes --recipe <recipe-id> --slot 0` |
| 执行全部六项快照检查 | `audit` |
| 比较物品或寻找重复候选 | `compare --id <id1>,<id2>`、`duplicates --mod <mod-id>` |
| 比较快照 | `diff --before <A> --after <B> --detail summary` |
| 批量调查 | `batch --input <request.json>` |

## 可选语义召回

跨译名、跨语言搜索可使用 OpenAI 兼容服务或百炼。设置相应的 `OPENAI_API_KEY` 或 `DASHSCOPE_API_KEY`，在工具目录选择一条命令执行。

```sh
node tools/semantic/setup-api.mjs --provider openai --output .modpack-rag/semantic.json
node tools/semantic/setup-api.mjs --provider dashscope --output .modpack-rag/semantic.json
```

OpenAI 兼容服务可接独立重排接口，百炼默认启用重排。只需嵌入时，加上 `--no-rerank`。[API 配置说明](tools/semantic/README.md)

## 文档

| 指引 | 内容 |
|---|---|
| [操作指引](docs/operations.md) | 构建、安装、采集与查询 |
| [快照契约](docs/snapshot-contract.md)与[查询契约](docs/query-contract.md) | 数据模型、证据及 CLI 和 MCP 结果 |
| [设计](docs/design.md)与[交接](docs/HANDOFF.md) | 实现、验证范围与限制 |
| [验收](docs/acceptance.md)与[内容验证](docs/agent-validation.md) | 测试套件与整合包调查 |

## 许可

Modpack-RAG 使用 GPL-3.0-only，Gradle Wrapper 使用 Apache-2.0。[项目许可](LICENSE) · [采集器声明](exporter/NOTICES.md)
