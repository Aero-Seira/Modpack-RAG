# 安装、采集、查询与比较

## 1. 工具链与交付包

工具链要求见仓根 [toolchain.json](../toolchain.json)：Node.js ≥24.0.0、pnpm ≥9.0.0、完整 JDK 21。采集目标 Minecraft 1.21.1 + NeoForge，实际验证组合见 [HANDOFF.md](HANDOFF.md)。设置 `JAVA_HOME` 和 PATH 后检查：

```text
node scripts/check-environment.mjs
```

从源码首次安装，在 `tools/` 执行 `pnpm install --frozen-lockfile`，随后 `pnpm build`、`pnpm typecheck`；仓根执行 `node scripts/run-gradle.mjs exporter build`。首次构建需下载 Gradle 和编译依赖。

当前交付包含 1.2.0 采集器 JAR、已编译查询内核、项目 skill、契约和活跃模块源码，带 `delivery.json` 与 `checksums.json`。离线查询只需 Node.js，无运行时 npm 依赖。跨译名语义召回可按 [API 配置说明](../tools/semantic/README.md)设置嵌入与可选重排。真实模组、世界、快照、日志和密钥不进入归档。

### 在整合包工作区使用 Agent skill

准备好完整查询工具后，在工具目录使用符合版本要求的 Node 执行一次：

```text
node scripts/install-agent-skill.mjs
```

默认复制到当前用户的 `~/.agents/skills/modpack-rag-query`，记录工具绝对目录与 Node 路径。Windows 的 `~` 为用户主目录；脚本使用系统用户目录，无需创建软链接。之后以整合包目录为工作区，使用 `$modpack-rag-query` 并绑定一次快照即可；新安装在新会话生效。

更新工具目录、Node 或 skill 后，从新的工具目录执行 `node scripts/install-agent-skill.mjs --update`。只更新由此脚本安装的同名 skill，原目录保留备份，备份路径会回报在输出 JSON 中。查询工具目录需保持可用，源码检出还需保留已编译查询内核。

只想供某个整合包使用时，可指定完整目标：

```text
node scripts/install-agent-skill.mjs --dest <整合包目录>/.agents/skills/modpack-rag-query
```

skill 的 `scripts/query.mjs` 转发到工具 CLI，保留当前工作目录；相对快照、缓存和导出都以整合包为基准。可通过 `--print-tool-root` 查看绑定，通过 `--tool-root <工具目录>` 或 `MODPACK_RAG_HOME` 临时指定工具位置。skill 参考资料随目录复制，工具契约按实际工具根读取。

## 2. 先运行合成闭环

在解包目录执行，使用新的目标目录：

```text
node scripts/demo.mjs .local/demo
node tools/scripts/agent-query.mjs --snapshot .local/demo/A/snapshot.sqlite overview
node tools/scripts/agent-query.mjs diff --before .local/demo/A/snapshot.sqlite --after .local/demo/B/snapshot.sqlite
```

demo 生成两份人工数据库与四份 JSON 查询结果。完整源码验收另执行：

```text
node scripts/verify.mjs --suite synthetic --output .local/validation/<新目录>
```

报告分项记录源码哈希、版本、状态、耗时和失败日志，全部必验项通过后整体通过。

## 3. 在游戏中采集

将 `exporter/build/libs/modpack-rag-exporter-1.2.0.jar` 复制到选定测试实例的 `mods`，加载游戏与世界。服务端权限至少 2，执行：

```text
/modpack_rag dump
```

完成消息给出具体快照路径和总耗时，分阶段数据在该目录 `timings.json`；根目录为服务端工作目录下 `modpack-rag/`。保留整个 `snapshots/<UUID>/`，每次导出保留前一份，`latest.json` 指向最近成功发布的快照。并发请求被拒绝，重载或服务端停止会取消活动采集。文件系统不支持所需原子操作时本次发布失败，旧指针继续有效。

查询可传数据库、`publication.json`、`latest.json` 或快照根目录。latest 仅解析一次，响应始终回显实际 UUID 和哈希；原始 SQLite 没有外部清单时以计算出的哈希建立身份，存在发布清单时严格比对。

worldgen 与其他事实在同一轮采集，范围见[快照契约](snapshot-contract.md#worldgen-定义与有效设置)。修改 worldgen 数据包后重新打开世界或重启服务端，再执行 dump；`/reload` 不重载这些注册表。已有区块的生成结果另属世界数据。

## 4. 常用查询

在整合包目录执行一次，后续命令省略 `--snapshot`：

```text
node <工具目录>/tools/scripts/agent-query.mjs use --snapshot <A>
node <工具目录>/tools/scripts/agent-query.mjs inspect --id minecraft:iron_ingot
node <工具目录>/tools/scripts/agent-query.mjs sources --id minecraft:iron_ingot
node <工具目录>/tools/scripts/agent-query.mjs uses --id minecraft:iron_ingot
node <工具目录>/tools/scripts/agent-query.mjs compare --id minecraft:iron_ingot,minecraft:copper_ingot
node <工具目录>/tools/scripts/agent-query.mjs find --kind item --component minecraft:food
```

工作区固定解析后的快照，重新采集后用 `use` 切换。以下显式路径形式仍适合一次性检查。

所有命令 stdout 为单个 JSON，成功退出 0，错误退出 1。参数与方向完整定义见 [query-contract.md](query-contract.md)，可执行 `node tools/scripts/agent-query.mjs --help` 获取入口摘要。

```text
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

`references in` 查谁引用目标，`out` 查规则的直接引用。role 区分输入、产物、催化剂及战利品。`level=interpreted` 只取已解释关系；默认同时显示展示候选和原文线索。追踪沿输入→配方→产物展开，输入槽与条件保留在规则中。

默认 50 条、64 KiB UTF-8。用 `--cursor <next_cursor>` 在同一快照与条件下续页，或用 `--limit`、`--bytes` 调整预算。过大的完整条目给出 `next_action`；`--export <新文件>` 写出完整结果、快照和覆盖，`show --pointer /result` 按 JSON Pointer 下钻。先看 `summary` 的数量、结果状态和语义覆盖，再按需下钻 `execution`、`pagination`、`coverage`。

查询自动保存参数、响应和导出位置。绑定工作区默认使用 `.modpack-rag/queries`，无绑定时使用系统临时目录；`--journal <目录>` 可覆盖。账本写入失败只附带 recording 状态，保留查询结果。计数口径见[查询契约](query-contract.md#预算与记录)。

单人导出自动生成同目录 `supplement.json`，含当前语言、中文与英文的默认／有效两视图、加载包顺序和逐键来源；查询自动发现。远程服务端的快照复制到客户端机器后，在游戏执行 `/modpack_rag_language <snapshot.sqlite绝对路径>`。补充绑定快照哈希，语言读取失败不影响服务端快照；无补充时名称回退到 ID。图标尚未采集。

## 5. 修改、生效与比较

1. 固定并记录 A 的 UUID/哈希，保存将修改文件的原文及摘要。
2. Agent 选择数据包、配置、脚本或模组修改方式，并完成其需要的重载或重启。
3. 在新游戏状态采集 B，查询具体对象与表达。
4. 执行 `diff --before <A> --after <B> --detail summary`，核对对象、表达、投影、引用 tag 成员和覆盖变化；采集元数据单列。
5. 用游戏侧实际行为核查，再恢复测试修改并再次核查。

离线查询旧 A 始终是旧事实，`current_game_state=not_checked`。表达相同而 tag 成员变化时仍显示依赖变化。两侧用当前同版本适配器重建；已选适配器变化与无法解释的部分单独保留。

## 6. 无头真实验收

在隔离测试副本运行，复制指定实例的样本模组到副本 `mods`，准备专用服配置与 EULA，绑定本机地址。`src/gameValidation/` 只装入验证进程，实际采集器从打包 JAR 加载。harness 新建自己的测试数据包，保存 A/B 原文摘要，验证实际 recipe.matches/assemble，最终恢复并删除自己的改动。

本地配置放忽略目录，例如：

```json
{"gameDirectory":"<隔离副本绝对路径>","sourceInstance":"<用户指定实例>","selectedMods":["create-1.21.1-6.0.10.jar"],"minecraft":"1.21.1","neoforge":"21.1.233","mode":"dedicated","launch":true}
```

```text
node scripts/verify.mjs --suite game --config <环境配置路径> --output .local/validation/<新游戏报告目录>
```

该命令默认通过正常专用服调度运行 20 TPS，依次执行完整闭环与采集中停止，再离线查询和比较。四轮采集区分首轮与后三轮，记录实际 TPS、tick 间隔和每份快照的分阶段计时；GameTestServer 加速 tick 不作为性能通过依据。性能报告另含文件大小、游戏采样堆峰值、冷缓存构建和热查询延迟。

只重查已有运行报告时把 `launch` 设为 false；报告、JAR 哈希、快照与停止标记须对应同一次测试环境。数据与日志不可提交。

## 7. 打包和故障处理

完成构建和验收后：

```text
node scripts/package.mjs --output .local/releases/<新目录>
```

打包器生成归档及摘要，解包到含空格的干净目录，验证所有文件哈希，再重跑合成流程。若已有完整修改闭环报告，可另加 `--real-report <runtime-validation.json>` 重放其中的真实问题集。结果写入 `delivery-report.json`。

| 故障 | 处理 |
|---|---|
| 工具版本不符 | 按环境报告修正 PATH/JAVA_HOME；查询包只需 Node |
| PowerShell 报 `StandardOutputEncoding is only supported when standard output is redirected` | 检查被调用 Node 能否启动；下文说明如何区分启动失败与输出问题 |
| 单项读取/编码失败 | show 读取身份、表达及诊断，coverage 保留未解释范围 |
| 采集中重载/停止 | 继续使用旧 latest；游戏稳定后重新导出 |
| 哈希/格式/清单失败 | 不修改原快照，重新采集或恢复有效副本 |
| 缓存失败 | 检查 `--cache-dir`；原始事实详情仍可读，语义查询明确报错 |
| 响应预算不足 | 续页、下钻、提高预算或使用 `--export`；不静默丢弃整条记录 |

### Windows 查询启动诊断

PowerShell 的上述编码报错可能掩盖原生程序的启动失败。先将实际调用的 Node 单独接到管道，读取原始启动错误：`& '<绑定的 node.exe 完整路径>' --version | Out-String`。例如访问被拒绝时，需使用当前执行环境允许启动的运行时；只改输出编码不能解决启动权限问题。`--print-tool-root` 只返回定位与绑定配置，不执行绑定的 Node，也不验证查询能否运行。

已有另一个可执行的 Node 时，先用 `--version` 确认它满足 `toolchain.json` 中的 nodeMin，再在工具仓库中用该 Node 执行 `scripts/install-agent-skill.mjs --update`。安装器记录实际运行它的 Node 路径，并保留旧安装备份。随后通过用户级 `scripts/query.mjs` 对真实快照查询，核对退出码与 JSON；需要验证文件重定向时，将 stdout 和 stderr 分开保存。查询记录优先使用 CLI 的 `--journal`，完整结果使用 `--export`，避免把混入日志的合并输出当作 JSON。

## 8. Windows 手动测试清单

在 PowerShell 中进入仓库根目录，使用测试实例副本，准备 JDK 21、Node ≥24.0.0、pnpm ≥9.0.0，并记录 Minecraft、NeoForge 和主要模组版本。步骤与 §3—§5 一致，这里只列命令。

- [ ] **拉取并构建。** `JAVA_HOME` 指向 JDK 21，依次执行：

  ```powershell
  git pull --ff-only
  node scripts/check-environment.mjs
  pnpm --dir tools install --frozen-lockfile
  pnpm --dir tools build
  node scripts/run-gradle.mjs exporter build
  node scripts/demo.mjs .local/windows-demo
  ```

  demo 返回 `status: passed`；重复运行换新目录。

- [ ] **采集 A。** 把 `exporter/build/libs/modpack-rag-exporter-1.2.0.jar` 放入实例 `mods`，进入单人世界执行 `/modpack_rag dump`，确认快照目录、`latest.json` 与 `timings.json`。

- [ ] **查询 A。**

  ```powershell
  $A = Read-Host "A 的 snapshot.sqlite 完整路径"
  node tools/scripts/agent-query.mjs --snapshot "$A" overview
  node tools/scripts/agent-query.mjs --snapshot "$A" find --kind item --id minecraft:iron_ingot
  node tools/scripts/agent-query.mjs --snapshot "$A" show --kind recipe --id minecraft:iron_ingot_from_smelting_raw_iron
  node tools/scripts/agent-query.mjs --snapshot "$A" references --kind item --id minecraft:iron_ingot --level interpreted
  ```

  返回 JSON 与正确对象，离线状态为 `not_checked`；覆盖范围随响应返回。

- [ ] **重复采集。** 世界保持运行，至少三轮；比较两次未修改快照应无业务差异，采集时间、UUID 可变化。

- [ ] **修改闭环。** 保存原文件，把一条配方产物数量从 1 改为 2 并按机制重载或重启。游戏内合成确认后采集 B：

  ```powershell
  $B = Read-Host "B 的 snapshot.sqlite 完整路径"
  node tools/scripts/agent-query.mjs diff --before "$A" --after "$B"
  ```

  差异应包含该配方；恢复原文件、生效并确认游戏行为恢复。

- [ ] **中断恢复。** 分别测试导出中 `/reload` 与导出中退出世界：上一份快照仍可查询，重进世界后能再次导出。

反馈请附环境版本、通过/失败分项、失败操作与报错、相关 `latest.log`，以及 A/B 的完整快照目录（含 `publication.json`、`timings.json`）。专用服可另做一轮采集与中断恢复并单独标注。
