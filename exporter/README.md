# 游戏内采集器

`modpack_rag` 面向 Minecraft 1.21.1 和 Java 21，编译目标为 NeoForge 21.1.233。进入世界后，以权限等级 2 运行 `/modpack_rag dump` 即可采集快照。[已验证的游戏环境](../docs/HANDOFF.md)

## 构建

将 `JAVA_HOME` 指向完整的 JDK 21，在仓库根目录运行：

```sh
node scripts/run-gradle.mjs exporter build
node scripts/check-snapshot-contract.mjs
```

首次构建会下载 Gradle 8.10.2、ModDevGradle 2.0.141 和 SQLite JDBC 3.53.2.0 等依赖。产物为 `exporter/build/libs/modpack-rag-exporter-1.2.0.jar`，内含 JDBC 驱动。模组与依赖版本见 [`gradle.properties`](gradle.properties)。

## 采集与发布

| 组件 | 职责 |
|---|---|
| [`RuntimeCapture.java`](src/main/java/io/github/aeroseira/modpack_rag/export/RuntimeCapture.java) | 在服务端线程读取物品、方块、流体、实体类型、四类注册表标签、配方、战利品及全局战利品修改器。每个 tick 的采集预算合计 4 ms。 |
| [`WorldgenCapture.java`](src/main/java/io/github/aeroseira/modpack_rag/export/WorldgenCapture.java) | 采集 18 类世界生成注册表、最终标签、codec 和选中的 JSON，分别记录原始设置、修改后生效的设置及已加载维度的区块生成器。 |
| [`DataMapCapture.java`](src/main/java/io/github/aeroseira/modpack_rag/export/DataMapCapture.java) | 枚举已注册的 Data Map 类型，保存最终映射和 codec。 |
| [`ClientSupplement.java`](src/main/java/io/github/aeroseira/modpack_rag/client/ClientSupplement.java) | 从客户端语言资源读取当前语言、英文和中文译名。专用服快照可用 `/modpack_rag_language <snapshot.sqlite绝对路径>` 补充译名。 |
| [`ExporterService.java`](src/main/java/io/github/aeroseira/modpack_rag/export/ExporterService.java) / [`CapturedBatch.java`](src/main/java/io/github/aeroseira/modpack_rag/export/CapturedBatch.java) | 串行调度采集，通过两槽队列向后台传递数据副本与资源流。后台读取并关闭资源流，计算哈希并写库。 |
| [`SnapshotDatabase.java`](src/main/java/io/github/aeroseira/modpack_rag/db/SnapshotDatabase.java) | 复用写入语句，每累计 1024 行执行一批，完成事务提交和 checkpoint，关闭数据库。 |
| [`SnapshotPublisher.java`](src/main/java/io/github/aeroseira/modpack_rag/db/SnapshotPublisher.java) | 独立只读校验通过后，原子发布快照，再更新 `latest.json`。采集中重载资源或停服会取消本次发布，保留上次快照。 |

物品记录含三种熔炉配方类型的燃料值，返还栈和展示产物保留完整组件。标签保留资源包贡献顺序。更改世界生成数据包后，须重新打开世界或重启服务端再采集。[世界生成的定义与有效设置](../docs/snapshot-contract.md#worldgen-定义与有效设置)

```text
modpack-rag/
  latest.json
  snapshots/<采集 UUID>/
    snapshot.sqlite
    publication.json
    timings.json
```

`snapshot.sqlite` 发布后只读，外部清单记录其 SHA-256。`timings.json` 记录阶段耗时、队列等待、写入量和游戏线程预算，聊天与日志显示采集进度。

单人模式会自动生成绑定快照的语言补充清单 `supplement.json`。当前不采集图标。[快照契约](../docs/snapshot-contract.md)

## 验收入口

- **写库与发布**：`exporter/validation/` 包含采集批次、写库和发布故障探针。
- **专用服**：`runValidationServer -PgameValidation=<隔离副本绝对路径>` 从 `mods/` 加载打包的采集器，检查配方匹配与合成、重载、恢复、四轮采集和停服。验证程序位于 `src/gameValidation/`，记录正常 20 TPS 专用服的实际 tick 间隔与 TPS。[操作指引](../docs/operations.md)
- **单次采集**：加上 `-PgameScenario=capture` 可生成 `capture-report.json`。可选的 `-PgameRequest=<JSON绝对路径>` 指定数据包启停和普通合成检查。[内容问题驱动验证](../docs/agent-validation.md)
- **图形客户端**：`runValidationClient -PgameValidation=<隔离客户端目录> -PgameRequest=<请求JSON>` 进入该目录下已有的 `saves/CaptureValidation` 世界，完成采集、语言补充和报告后退出。

第三方许可见 [`NOTICES.md`](NOTICES.md)。
