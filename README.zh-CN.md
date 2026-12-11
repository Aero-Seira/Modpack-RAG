[English](README.md) | [简体中文](README.zh-CN.md)

# Modpack-RAG

Modpack-RAG 将 Minecraft 整合包的运行时事实保存为不可变 SQLite 快照。玩家、整合包作者和 AI Agent 可以通过离线 CLI 和 Agent Skill 检查实际加载的配方、追踪物品来源与用途，并核对两次采集之间的变化。

| 组件 | 环境要求 |
|---|---|
| 游戏内采集器 | Minecraft 1.21.1、NeoForge、Java 21 |
| 离线查询 CLI | Node.js ≥ 24.0.0，使用内置的 `node:sqlite`，无运行时 npm 依赖 |
| 从源码构建 | 除 Node.js 外，还需完整 JDK 21 和 pnpm ≥ 9.0.0 |

## 零 API 离线模式

解包后即可查询快照中的物品、配方、战利品、Data Maps 和世界生成，展开依赖树、比较物品与快照，或执行批量查询。无需 API 密钥，服务费用为零。未配置 API 时，`similar` 默认按文本进行词法召回，按物品 ID 查询时还结合结构证据。

## 可选语义召回

跨译名、跨语言搜索可使用 OpenAI 兼容服务或百炼。设置相应的 `OPENAI_API_KEY` 或 `DASHSCOPE_API_KEY`，在工具目录选择一条命令执行。

```sh
node tools/semantic/setup-api.mjs --provider openai --output .modpack-rag/semantic.json
node tools/semantic/setup-api.mjs --provider dashscope --output .modpack-rag/semantic.json
```

OpenAI 兼容服务默认只配置嵌入，可接独立重排接口。百炼默认启用嵌入和重排。两者均可用 `--no-rerank` 只启用嵌入。CLI 自动分批请求、本地缓存并记录用量，配置价格后可估算费用。[API 配置说明](tools/semantic/README.md)

## 快速开始

1. 解压发布归档，或按[操作指引](docs/operations.md)从源码构建。
2. 将 `exporter/build/libs/modpack-rag-exporter-1.2.0.jar` 放入实例的 `mods/` 目录。进入世界，以权限等级 2 执行 `/modpack_rag dump`。
3. 在整合包工作目录绑定已发布的快照并查询。将 `<工具目录>` 替换为实际安装路径。

   ```text
   node <工具目录>/tools/scripts/agent-query.mjs use --snapshot modpack-rag/latest.json
   node <工具目录>/tools/scripts/agent-query.mjs find --kind item --id minecraft:iron_ingot
   node <工具目录>/tools/scripts/agent-query.mjs sources --id minecraft:iron_ingot
   ```

4. 如需 Agent Skill，在工具目录执行 `node scripts/install-agent-skill.mjs`。随后在整合包工作区开启新的 Agent 会话，使用 `$modpack-rag-query`。

绑定固定到具体快照，重新采集后再次执行 `use` 切换。单人游戏导出附带默认／有效译名。专用服快照可复制到装有本模组的客户端，执行 `/modpack_rag_language <snapshot.sqlite绝对路径>` 补充译名。

## 常用命令

在 `node <工具目录>/tools/scripts/agent-query.mjs` 后接以下命令。

| 任务 | 命令 |
|---|---|
| 检查配方或物品 | `show --kind recipe --id <配方ID>`、`inspect --id <物品ID>` |
| 查来源与用途 | `sources --id <物品ID>`、`uses --id <物品ID>` |
| 查看 Data Maps 或世界生成 | `find --kind data_map`、`find --kind biome` |
| 按名称找同类物品 | `similar --text "苹果酱及其各种形式" --profile name` |
| 展开依赖树 | `tree --id <物品ID> --direction upstream` |
| 比较物品或寻找重复候选 | `compare --id <ID1>,<ID2>`、`duplicates --mod <模组ID>` |
| 比较快照 | `diff --before <A> --after <B> --detail summary` |
| 批量调查 | `batch --input <请求.json>` |

## 文档

| 指引 | 内容 |
|---|---|
| [操作指引](docs/operations.md) | 构建、安装、采集与查询 |
| [快照契约](docs/snapshot-contract.md)与[查询契约](docs/query-contract.md) | 数据模型、证据及 CLI 结果 |
| [设计](docs/design.md)与[交接](docs/HANDOFF.md) | 实现、验证范围与限制 |
| [验收](docs/acceptance.md)与[内容验证](docs/agent-validation.md) | 测试套件与整合包调查 |

## 许可

Modpack-RAG 使用 GPL-3.0-only，Gradle Wrapper 使用 Apache-2.0。[项目许可](LICENSE) · [采集器声明](exporter/NOTICES.md)
