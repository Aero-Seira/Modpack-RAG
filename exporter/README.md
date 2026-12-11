# 游戏内采集器 v1

Minecraft 1.21.1、Java 21、NeoForge 编译目标 21.1.233；模组 ID 为 `modpack_rag`，命令为 `/modpack_rag dump`（权限等级 2）。实际通过的运行组合见 [交接](../docs/HANDOFF.md)，元数据中的最低依赖版本不代表全部后续版本均已验证。

## 构建

仓根执行，`JAVA_HOME` 指向完整 JDK 21：

```text
node scripts/run-gradle.mjs exporter build
node scripts/check-snapshot-contract.mjs
```

产物：`build/libs/modpack-rag-exporter-1.2.0.jar`。Gradle 8.10.2、ModDevGradle 2.0.141、SQLite JDBC 3.53.2.0 以 [gradle.properties](gradle.properties) 为准；JDBC 通过 jar-in-jar 打包。首次构建需要下载固定依赖。

## 采集与发布

[RuntimeCapture.java](src/main/java/io/github/aeroseira/modpack_rag/export/RuntimeCapture.java) 在服务端线程枚举物品、独立方块、流体、实体类型、四类注册表 tag、配方、可重载战利品及绑定，并采集当前启用的 GLM 身份、执行顺序与完整表达。按每个游戏 tick 累计 4ms 的预算读取属性、codec 与展示候选，默认不限制为 64 项。后台消费释放队列后可使用同一 tick 的剩余预算；单个模组 API 调用不能抢占，实际 tick 采集耗时另行记录。

[WorldgenCapture.java](src/main/java/io/github/aeroseira/modpack_rag/export/WorldgenCapture.java) 在同一调度与发布流程中采集 18 类 worldgen 注册表、最终 tag、运行时 codec 与选中 JSON。NeoForge biome/structure codec 的原始设置与修改后的有效设置分别保存，已加载维度另观测实际 chunk generator。范围、对象 kind 与未知部分见[快照契约](../docs/snapshot-contract.md#worldgen-定义与有效设置)。采集不生成区块；修改 worldgen 数据包后需重新打开世界或重启服务端，再采集验证。

[DataMapCapture.java](src/main/java/io/github/aeroseira/modpack_rag/export/DataMapCapture.java) 枚举注册的 Data Map 类型，保存最终映射和 codec。物品另采集三种熔炉 recipe type 的有效燃料值；默认栈返还、展示产物与产物返还均保存完整组件。tag 资源保留有序资源栈，其他资源正文只存一份。

[ClientSupplement.java](src/main/java/io/github/aeroseira/modpack_rag/client/ClientSupplement.java) 读取实际加载的语言资源，生成当前语言、英文和中文翻译；远程快照可用客户端命令 `/modpack_rag_language <snapshot.sqlite绝对路径>` 补充。版本统一来自 gradle.properties 所生成的模组元数据。

[ExporterService.java](src/main/java/io/github/aeroseira/modpack_rag/export/ExporterService.java) 串行调度采集，通过两槽有界队列，把复制后的 JSON 树、普通值和独占资源输入流交给 [CapturedBatch.java](src/main/java/io/github/aeroseira/modpack_rag/export/CapturedBatch.java)。资源流在游戏线程取得，后台独占读取并关闭；JSON 渲染、资源正文哈希与 JDBC 批量写入在后台执行。语句按表复用，累计 1024 行执行批次，建表和事实合并在一次最终 FULL 提交中。采集中资源重载或服务端停止会取消；一致性限于声明的重载范围，任意模组可变状态不视为冻结。

[SnapshotDatabase.java](src/main/java/io/github/aeroseira/modpack_rag/db/SnapshotDatabase.java) 完成事务、检查 checkpoint 并关闭连接，独立只读校验后由 [SnapshotPublisher.java](src/main/java/io/github/aeroseira/modpack_rag/db/SnapshotPublisher.java) 发布：

```text
modpack-rag/
  latest.json
  snapshots/<采集 UUID>/
    snapshot.sqlite
    publication.json
```

每次采集创建新目录；失败保留旧指针。成功后的同目录 `timings.json` 记录各阶段耗时、队列等待、语句/行数与游戏线程预算；聊天和日志回报阶段及总耗时，长时间运行时另报进度或暂停状态。主数据库独立可读，封库后 SHA-256 在外部清单中，事实文件设为只读。服务端的语言/图标能力保持 unavailable；单人模式另由客户端自动生成绑定快照的 supplement.json，失败时服务端快照仍可用。图标尚未采集。独立补充格式及数据字典见 [快照契约](../docs/snapshot-contract.md)。

## 验收入口

`exporter/validation/` 包含生产发布器故障探针、Java 写库探针和采集批次探针。许可见 [NOTICES.md](NOTICES.md)。

正常 20 TPS 专用服通过 `runValidationServer -PgameValidation=<隔离副本绝对路径>` 验证；harness 记录实际 tick 间隔与 TPS。GameTestServer 保留功能测试入口，不用其加速 tick 结果推断正常游戏性能。无头真实 harness 在 `src/gameValidation/`，仅带 `-PgameValidation=<隔离副本绝对路径>` 时编译装载；它不进入采集器 JAR。通过真实 mods 目录加载 JAR，执行 A/B、实际 recipe.matches/assemble、重载、恢复、四轮采集和停止检查，详见 [操作指引](../docs/operations.md)。

内容问题仅需一次采集时，可指定 `-PgameScenario=capture`，并用可选 `-PgameRequest=<JSON绝对路径>` 提供数据包启停及普通合成检查。输出 `capture-report.json`；该入口不运行默认性能/故障轮次。请求格式和 Agent 任务设计见 [内容问题驱动验证](../docs/agent-validation.md)。

图形客户端的一次采集入口为 `runValidationClient -PgameValidation=<隔离客户端目录> -PgameRequest=<请求JSON>`。目录下须有 `saves/CaptureValidation` 世界；quick play 进入该世界，采集、语言补充与报告完成后退出。此运行同样从 mods 加载打包的采集器。
