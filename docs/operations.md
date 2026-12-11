# 安装、采集、查询与比较

## 1. 工具链与交付包

源码构建需要 Node.js ≥ 24.0.0、pnpm ≥ 9.0.0 和完整 JDK 21。采集目标为 Minecraft 1.21.1 + NeoForge。版本要求见[工具链配置](../toolchain.json)，实测组合见[项目交接](HANDOFF.md)。设置 `JAVA_HOME` 与 `PATH` 后，在仓根检查环境。

```sh
node scripts/check-environment.mjs
```

首次构建需下载 Gradle 和编译依赖。在仓根执行以下命令。

```sh
cd tools
pnpm install --frozen-lockfile
pnpm build
pnpm typecheck
cd ..
node scripts/run-gradle.mjs exporter build
```

交付包包含 `1.3.0` 采集器 JAR、已编译查询内核、CLI 与 MCP 入口、项目 skill、契约和活跃模块源码，附 `delivery.json` 与 `checksums.json`。解包后离线查询只需 Node.js。跨译名检索可配置嵌入与可选重排。见[API 配置说明](../tools/semantic/README.md)。

### 在整合包工作区使用 Agent skill

在工具目录选择对应命令。先将示例中尖括号内的占位符替换为实际路径。

```sh
# 安装到当前用户目录
node scripts/install-agent-skill.mjs
# 仅安装到指定整合包
node scripts/install-agent-skill.mjs --dest <整合包目录>/.agents/skills/modpack-rag-query
# 工具目录、Node 或 skill 更新后，从新工具目录执行
node scripts/install-agent-skill.mjs --update
```

- 默认位置为 `~/.agents/skills/modpack-rag-query`，Windows 同样使用用户主目录。安装器记录工具与 Node 的绝对路径。更新仅作用于脚本安装的同名 skill，输出 JSON 给出备份路径。
- 在整合包目录开启新会话，使用 `$modpack-rag-query` 并绑定快照。`scripts/query.mjs` 保留当前工作目录，相对快照、缓存和导出路径都以整合包为基准。
- 用 `--print-tool-root` 查看绑定，用 `--tool-root <工具目录>` 或 `MODPACK_RAG_HOME` 临时指定工具位置。保留工具目录及已编译查询内核。参考资料随 skill 安装，契约从工具目录读取。

### 在 MCP 客户端连接工作区

1. 将[服务器配置](../README.zh-CN.md#mcp-server)加入客户端。用绝对路径指定工具目录和整合包工作区。客户端找不到 `node` 时，将 `command` 改为 Node.js 可执行文件的绝对路径。
2. 由客户端通过 stdio 启动 `tools/scripts/mcp-server.mjs`，调用 `modpack_overview` 核对快照 UUID 和 SHA-256。首次查询可自动绑定工作区的 `modpack-rag/latest.json`。
3. 切换快照时，用 `modpack_bind_snapshot` 的 `snapshot` 参数传入新快照入口的绝对路径。若只想临时查询另一份快照，直接在查询工具中传入 `snapshot`。启动参数 `--snapshot` 会优先于工作区绑定，需跟随绑定时请省略它。

工具清单、参数和错误处理见[查询契约](query-contract.md#mcp-server)。

## 2. 运行合成闭环

在解包目录运行示例，目标使用新目录。

```sh
node scripts/demo.mjs .local/demo
node tools/scripts/agent-query.mjs --snapshot .local/demo/A/snapshot.sqlite overview
node tools/scripts/agent-query.mjs diff --before .local/demo/A/snapshot.sqlite --after .local/demo/B/snapshot.sqlite
```

示例生成两份人工数据库与四份 JSON 查询结果。在源码仓根运行完整合成验收。

```sh
node scripts/verify.mjs --suite synthetic --output .local/validation/<新目录>
```

报告分项记录源码哈希、版本、状态、耗时和失败日志。

## 3. 在游戏中采集

1. 将 `exporter/build/libs/modpack-rag-exporter-1.3.0.jar` 复制到实例的 `mods/`，加载世界，以至少 2 级权限执行 `/modpack_rag dump`。
2. 完成消息给出快照路径和总耗时。在服务端工作目录的 `modpack-rag/` 下保留整个 `snapshots/<UUID>/`，分阶段计时见其中的 `timings.json`。`latest.json` 指向最近成功发布的快照，旧快照仍可用。
3. 修改 worldgen 数据包后，重新打开世界或重启服务端，再执行 `/modpack_rag dump`。`/reload` 不重载这些注册表。采集范围见[世界生成定义与有效设置](snapshot-contract.md#worldgen-定义与有效设置)。

同一时间只能运行一次采集。重载或停服会取消活动采集，待游戏稳定后可重新导出。

## 4. 常用查询

### 绑定工作区

在整合包目录绑定快照，后续命令可省略 `--snapshot`。重新采集后，再执行一次 `use` 切换快照。

```sh
node <工具目录>/tools/scripts/agent-query.mjs use --snapshot <A>
node <工具目录>/tools/scripts/agent-query.mjs inspect --id minecraft:iron_ingot
node <工具目录>/tools/scripts/agent-query.mjs sources --id minecraft:iron_ingot
node <工具目录>/tools/scripts/agent-query.mjs uses --id minecraft:iron_ingot
node <工具目录>/tools/scripts/agent-query.mjs compare --id minecraft:iron_ingot,minecraft:copper_ingot
node <工具目录>/tools/scripts/agent-query.mjs find --kind item --component minecraft:food
```

### 检查快照、追踪路径与核对槽位

在已绑定的工作区执行。以下示例使用原版 ID，整合包修改过配方时先用 `sources` 确认完整配方 ID。

```sh
node "<工具目录>/tools/scripts/agent-query.mjs" audit --checks missing_references,empty_tags
node "<工具目录>/tools/scripts/agent-query.mjs" path --from minecraft:raw_iron --to minecraft:iron_ingot
node "<工具目录>/tools/scripts/agent-query.mjs" substitutes --recipe minecraft:iron_ingot_from_smelting_raw_iron --slot 0
```

`audit` 省略 `--checks` 时执行全部六项检查。`path` 只追踪已解释的下游关系，需另查其他原料和加工条件。`substitutes` 省略 `--slot` 时列出各槽位的候选，结合 `match_status` 与 `conditions` 判断哪些还需在游戏中核对。

### 显式指定快照

一次性查询可传 SQLite 数据库、`publication.json`、`latest.json` 或快照根目录。查询解析一次快照路径，返回实际 UUID 和哈希。

标准输出为单个 JSON，成功退出码为 `0`，错误为 `1`。用 `node tools/scripts/agent-query.mjs --help` 查看命令摘要，完整参数见[查询契约](query-contract.md)。

```sh
node tools/scripts/agent-query.mjs --snapshot <A> find --kind item --id minecraft:iron_ingot
node tools/scripts/agent-query.mjs --snapshot <A> find --kind item --text 铁锭 --supplement <客户端补充.json>
node tools/scripts/agent-query.mjs --snapshot <A> show --kind recipe --id minecraft:iron_ingot_from_smelting_raw_iron
node tools/scripts/agent-query.mjs --snapshot <A> show --kind tag --registry minecraft:item --id minecraft:planks
node tools/scripts/agent-query.mjs --snapshot <A> references --kind item --id minecraft:iron_ingot --direction in --detail full
node tools/scripts/agent-query.mjs --snapshot <A> facets --kind item --facet tag
node tools/scripts/agent-query.mjs --snapshot <A> trace --kind item --id minecraft:iron_ingot --policy production-impact --max-depth 4
node tools/scripts/agent-query.mjs --snapshot <A> find --kind biome --registry minecraft:worldgen/biome
node tools/scripts/agent-query.mjs --snapshot <A> show --kind placed_feature --id minecraft:ore_diamond
```

- **引用**：`references --direction in` 查谁引用目标，`--direction out` 查规则直接引用的对象。`role` 区分输入、产物、催化剂和战利品。默认包含展示候选和原文线索，用 `--level interpreted` 筛选已解释关系。生产追踪沿“输入 → 配方 → 产物”展开。
- **分页**：默认预算为 50 条、64 KiB UTF-8。先读 `summary`，按需查看 `execution`、`pagination` 与 `coverage`。用 `--cursor <next_cursor>` 在同一快照与条件下续页，或用 `--limit`、`--bytes` 调整预算。
- **下钻与导出**：单条过大时查看 `next_action`。用 `show --pointer /result` 按 JSON Pointer 下钻，用 `--export <新文件>` 写出完整结果、快照身份和覆盖范围。
- **账本**：参数、响应和导出位置默认保存在绑定工作区的 `.modpack-rag/queries`，无绑定时使用系统临时目录。`--journal <目录>` 可指定位置。写入失败时查询仍返回结果，状态见 `recording`。见[预算与记录](query-contract.md#预算与记录)。
- **语言补充**：单人导出自动生成同目录的 `supplement.json`，包含当前语言、中文与英文的默认/有效译名、包顺序及逐键来源。查询自动发现与快照哈希匹配的补充。专用服快照需复制到客户端机器，在游戏中执行 `/modpack_rag_language <snapshot.sqlite绝对路径>`。缺少补充时以 ID 显示名称。

## 5. 修改、生效与比较

1. 固定并记录 A 的 UUID/哈希，保存将修改文件的原文及摘要。
2. Agent 选择数据包、配置、脚本或模组修改方式，并完成其需要的重载或重启。
3. 在新游戏状态采集 B，查询具体对象与表达。
4. 执行 `diff --before <A> --after <B> --detail summary`，核对对象、表达、投影、引用标签成员和覆盖变化。采集元数据单列。
5. 用游戏侧实际行为核查，再恢复测试修改并再次核查。

- 离线查询报告 `current_game_state=not_checked`。查询 A 读取的是 A 采集时的事实。
- 两侧投影使用同一版本的适配器重建，报告单列适配器选择差异与未解释部分。即使配方表达相同，引用标签的成员变化也会产生依赖差异。

## 6. 无头真实验收

准备隔离的测试副本，将指定实例的样本模组复制到副本的 `mods/`，配置专用服与 EULA，绑定本机地址。验证进程加载 `src/gameValidation/` 和打包的采集器 JAR。

将环境配置保存在忽略目录。

```json
{
  "gameDirectory": "<隔离副本绝对路径>",
  "sourceInstance": "<用户指定实例>",
  "selectedMods": [
    "create-1.21.1-6.0.10.jar"
  ],
  "minecraft": "1.21.1",
  "neoforge": "21.1.233",
  "mode": "dedicated",
  "launch": true
}
```

```sh
node scripts/verify.mjs --suite game --config <环境配置路径> --output .local/validation/<新游戏报告目录>
```

- 验证程序创建测试数据包，记录 A/B 原文摘要，验证配方的 `matches` 与 `assemble`，结束后恢复并清理测试改动。
- 专用服按目标 20 TPS 调度，依次完成修改闭环、采集中停服、离线查询与比较。首轮和后三轮热采集分别计时，记录实际 TPS、tick 间隔和分阶段耗时。性能检查涵盖文件大小、游戏采样堆峰值、冷缓存构建和热查询延迟。
- 仅重查已有报告时，将 `launch` 设为 `false`，使用同次测试的报告、JAR 哈希、快照与停止标记。数据与日志保存在忽略目录。

## 7. 打包和故障处理

完成构建和验收后，在仓根打包。

```sh
node scripts/package.mjs --output .local/releases/<新目录>
```

打包器生成归档及摘要，解包到含空格的干净目录，验证所有文件哈希，再重跑合成流程。若已有完整修改闭环报告，可另加 `--real-report <runtime-validation.json>` 重放其中的真实问题集。结果写入 `delivery-report.json`。

| 故障 | 处理 |
|---|---|
| 工具版本不符 | 按环境报告修正 `PATH` 和 `JAVA_HOME`。解包查询只需 Node.js |
| PowerShell 报 `StandardOutputEncoding is only supported when standard output is redirected` | 按下方步骤检查绑定的 Node 能否启动 |
| 单项读取/编码失败 | 用 `show` 读取身份、表达及诊断，`coverage` 保留未解释范围 |
| 采集中重载/停止 | 继续使用原 `latest.json`，游戏稳定后重新导出 |
| 哈希/格式/清单失败 | 不修改原快照，重新采集或恢复有效副本 |
| 缓存失败 | 检查 `--cache-dir`。原始事实详情仍可读，语义查询明确报错 |
| 响应预算不足 | 续页、下钻、提高预算或使用 `--export` |

### Windows 查询启动诊断

1. 用 `--print-tool-root` 查看绑定路径，再单独运行绑定的 Node，读取启动错误。

   ```powershell
   & '<绑定的 node.exe 完整路径>' --version | Out-String
   ```

2. 若访问被拒绝，选择当前环境可执行的 Node，用 `--version` 核对其满足 `toolchain.json` 的 `nodeMin`。在工具目录用该 Node 运行 `scripts/install-agent-skill.mjs --update`，更新绑定并备份旧安装。
3. 通过用户级 `scripts/query.mjs` 查询真实快照，核对退出码与 JSON。测试重定向时分别保存 `stdout` 和 `stderr`，用 `--journal` 保存记录，用 `--export` 导出结果。

## 8. Windows 手动测试清单

在 PowerShell 中进入仓根，准备测试实例副本、JDK 21、Node.js ≥ 24.0.0 和 pnpm ≥ 9.0.0。记录 Minecraft、NeoForge 和主要模组版本。

- [ ] **拉取并构建。** `JAVA_HOME` 指向 JDK 21。在仓根依次运行以下命令。

  ```powershell
  git pull --ff-only
  node scripts/check-environment.mjs
  pnpm --dir tools install --frozen-lockfile
  pnpm --dir tools build
  node scripts/run-gradle.mjs exporter build
  node scripts/demo.mjs .local/windows-demo
  ```

  示例应返回 `status: passed`。重复运行换新目录。

- [ ] **采集 A。** 把 `exporter/build/libs/modpack-rag-exporter-1.3.0.jar` 放入实例 `mods/`，进入单人世界执行 `/modpack_rag dump`，确认快照目录、`latest.json` 与 `timings.json`。

- [ ] **查询 A。**

  ```powershell
  $A = Read-Host "A 的 snapshot.sqlite 完整路径"
  node tools/scripts/agent-query.mjs --snapshot "$A" overview
  node tools/scripts/agent-query.mjs --snapshot "$A" find --kind item --id minecraft:iron_ingot
  node tools/scripts/agent-query.mjs --snapshot "$A" show --kind recipe --id minecraft:iron_ingot_from_smelting_raw_iron
  node tools/scripts/agent-query.mjs --snapshot "$A" references --kind item --id minecraft:iron_ingot --level interpreted
  ```

  核对 JSON 中的对象、覆盖范围和 `current_game_state=not_checked`。

- [ ] **重复采集。** 保持世界运行，至少采集三轮。比较两次未修改的快照，应无业务差异，允许采集时间和 UUID 变化。

- [ ] **修改闭环。** 保存原文件，把一条配方产物数量从 1 改为 2 并按机制重载或重启。在游戏中合成确认，采集 B 并比较。

  ```powershell
  $B = Read-Host "B 的 snapshot.sqlite 完整路径"
  node tools/scripts/agent-query.mjs diff --before "$A" --after "$B"
  ```

  确认差异包含该配方。恢复原文件并使其生效，再次核对游戏行为。

- [ ] **中断恢复。** 分别在导出中执行 `/reload` 和退出世界。确认上一份快照仍可查询，重进世界后可再次导出。

反馈请附环境版本、通过/失败分项、失败操作与报错、相关 `latest.log`，以及 A/B 的完整快照目录（含 `publication.json`、`timings.json`）。专用服可另做一轮采集与中断恢复并单独标注。
