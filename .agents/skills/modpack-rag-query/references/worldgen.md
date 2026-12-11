# 世界生成查询

先读 overview 的 worldgen capability：`details.registries` 是当前快照实际声明的注册表范围。旧采集器的 worldgen unavailable 需要重新采集才能补齐。对象使用 `kind + id`，完整注册表在 `attributes.registry`；支持的 kind 和字段以工具目录 `docs/snapshot-contract.md` 的 worldgen 一节为准。

将 `<skill-dir>` 替换为本 skill 绝对目录，`<S>` 固定为本次快照。按问题选用命令，调查时附同一 `--journal <已忽略目录>/queries`；结果较大时用 `--export`。

```text
node <skill-dir>/scripts/query.mjs --snapshot <S> find --kind biome --mod <模组ID>
node <skill-dir>/scripts/query.mjs --snapshot <S> find --kind configured_feature --type minecraft:ore
node <skill-dir>/scripts/query.mjs --snapshot <S> show --kind placed_feature --id <放置特征ID>
node <skill-dir>/scripts/query.mjs --snapshot <S> show --kind configured_feature --id <配置特征ID>
node <skill-dir>/scripts/query.mjs --snapshot <S> references --kind placed_feature --id <放置特征ID> --direction in --detail full
node <skill-dir>/scripts/query.mjs --snapshot <S> show --kind biome --id <生物群系ID>
node <skill-dir>/scripts/query.mjs --snapshot <S> show --kind tag --registry minecraft:worldgen/biome --id <tag ID>
node <skill-dir>/scripts/query.mjs --snapshot <S> show --kind dimension --id minecraft:overworld
```

矿物和植被通常从 configured_feature 的实际方块/配置，接到 placed_feature 的放置规则，再读 biome 有效 features 或 biome_modifier 的条件。结构从 structure_set 的放置规则接到 structure 的生物群系、参数和 template_pool；模板 NBT 正文尚未采集。维度从 dimension 的 generator/biome source 接到 noise_settings、density_function 等定义。以实际字段和引用决定下一步，不必展开所有下游。

`references --kind block` 可召回配置中引用的方块；同 ID 也可能是物品、配置特征或放置特征，字面命中会返回多个类型候选，结合 source、pointer 和表达消歧。没有 interpreted 边仍可阅读定义；worldgen 尚无语义适配器，raw_reference 不证明该规则一定生成目标，production-impact 不追踪这些引用。

NeoForge 的 biome/structure codec 保留修改前设置。看已生效 features、carvers、spawns、biomes 或 spawn overrides 时，读取 show 的 observations：`/effective_generation_settings`、`/effective_mob_spawn_settings`、`/effective_structure_settings`；climate/effects 也有独立有效观测。`show --pointer` 只读 codec。有效观测的引用带 `representation=runtime_observation`、API 和以观测 pointer 开头的位置，可与 resource_text/runtime_codec 区分。`modifiers_applied` 只表示 modified-info 已建立，不能推定每条 modifier 都改变了对象。

维度 `loaded` 表示当前存在对应 ServerLevel；加载时另存 `/effective_chunk_generator`。codec 外的 biome source 调整、任意代码钩子和自定义注册表可能仍有缺口。定义与有效设置不能回答既有区块的实际矿脉坐标、结构位置或某次刷怪结果，采集也不搜索或生成区块。

worldgen 注册表在世界启动时加载。需要验证改动时，若用户已授权游戏操作，按改动重开世界或重启服务端再采集；单独 `/reload` 后的资源正文可能已变，运行时注册定义仍是旧值。用 diff 比较明确两份快照的表达、观测和 tag；现有区块不会因新定义重新生成。结论分别标明采集状态、语义未适配、实际生成未验证和离线 `current_game_state=not_checked`。
