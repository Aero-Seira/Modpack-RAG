# 快照契约 v1

格式为 `modpack-rag.snapshot`，版本为 `1`。读取 `schema 3` 返回 `UNSUPPORTED_FORMAT`，需重新采集。生产 DDL 与验收夹具分别见 [`SnapshotSchema.java`](../exporter/src/main/java/io/github/aeroseira/modpack_rag/db/SnapshotSchema.java) 和 [`snapshot-schema.json`](../exporter/validation/snapshot-schema.json)。

## 身份与发布

- **采集身份**：`manifest` 保存 `format`、`format_version`、`capture_uuid`、`session_uuid`、`started_at` 和 `finished_at`。在 SQLite 中所有值均为非空 `TEXT`，复合值以 JSON 文本保存。
- **运行上下文**：`minecraft_version`、`neoforge_version`、`exporter_version`、`environment` 和 `enabled_packs` 记录环境。`resource_generation` 与 `consistency_scope` 界定可观测的重载资源代次，`resource_body_digest_status` 声明资源摘要能力。
- **发布校验**：检查数据库完整性、内部外键、格式、必需的 `manifest` 键、配方与对象清单及能力统计。外部注册引用缺失时保留 `resolved=false` 和诊断。未知值写为 SQL `NULL`，与空字符串、空数组、零分别保存。
- **原子发布**：在检查点完成、数据库关闭后计算 SHA-256。将 `snapshot.sqlite` 和 `publication.json` 原子发布到新目录 `<root>/snapshots/<capture_uuid>/`。UUID 不可复用。文件哈希保存在外部清单 `{format,version,uuid,sha256,database:"snapshot.sqlite"}`。
- **最新指针**：目录发布后才原子替换根目录的 `latest.json`，其中含同一身份及相对的 `publication` 路径。失败时保留旧指针。读取端解析一次后固定文件，只读查询事实库，缓存和补充另存。

### 计时指标

成功发布后可原子写出 `timings.json`，以 `capture_uuid` 和 `snapshot_sha256` 关联快照。写入失败仅报告计时诊断，快照与缓存身份保持有效。

| 分组 | 字段与读法 |
|---|---|
| 主要阶段的墙钟耗时 | `inventory_dispatch_ms`、`database_setup_ms`、`pipeline_ms`、`commit_checkpoint_ms`、`validation_ms`、`file_hash_ms`、`atomic_publish_ms` |
| 流水线内部工作 | `server_read_ms`、`json_ms`、`resource_io_ms`、`resource_hash_ms`、`jdbc_enqueue_ms`、`jdbc_flush_ms`。各项可能重叠，不能相加求总耗时 |
| 队列与游戏线程 | `writer_queue_wait_ms` 为后台等待采集数据的时间。`server_tick_ms` 累计同一 tick 的采集回调耗时 |
| 预算、背压与批量执行 | `producer_ticks`、`producer_dispatches`、`queue_high_water`、`prepared_statements`、`execute_batches`、`rows` |

## 数据字典

- **状态**：`status` 取 `ok`、`partial`、`failed` 或 `unavailable`，描述该项声明范围内的读取或适配结果。
- **身份**：对象按 `kind` 和 `id` 区分，标签按 `registry` 和 `id` 区分。字符串 ID 保留命名空间，模组归属与修改来源另行记录。
- **来源**：`runtime_codec` 是运行时对象的重编码，`resource_text` 保存资源原文。选中资源与运行时对象的对应关系默认记作 `unverified`。

| 表 | 主键 | 其他列与语义 |
|---|---|---|
| `manifest` | `key` | `value` 为 `TEXT`，记录格式与采集上下文 |
| `data_dictionary` | `table_name` | `description` 为 `TEXT`，记录表说明 |
| `mods` | `modid` | `version`、`name` 记录实际加载的模组 |
| `capabilities` | `domain` | `status`、`inventory_known`（0/1），非负计数 `attempted`、`retained`、`failed`、`partial`。`details_json` 记录分母、API、范围与缺口。清单已知时 `attempted=retained`，保留数含失败对象 |
| `objects` | `kind`、`id` | `namespace`、可空的 `translation_key`、`status`、`attributes_json`（全部可得属性）。类型含 `item`、`block`、`fluid`、`entity`、`recipe`、`loot_table`、`loot_modifier`、`data_map` 和下列世界生成类型 |
| `tags` | `registry`、`id` | `registry` 为注册表资源 ID，如 `minecraft:item`。`status` 和 `members_known`（0/1）区分已知空标签、成员未知与缺失行 |
| `tag_members` | `registry`、`tag_id`、`member_id` | 最终解析成员。外键指向 `tags`，成员目标按注册表核查 |
| `recipes` | `id` | `encoding_status` 记录编码状态。`runtime_type`、`serializer`、`width`、`height`、`group_name` 可空，对象身份另存于 `objects` |
| `sources` | `source_id` | `kind`、`relationship`、`details_json` 描述来源，`path`、`pack_id`、`body_sha256` 可空 |
| `expressions` | `kind`、`object_id`、`representation`、`pointer` | `acquisition`、`status` 记录获取方式与状态，`body`、`source_id` 可空。`representation` 取 `runtime_codec` 或 `resource_text`。`pointer` 遵循 RFC 6901。正文保留部分结果、未知字段及不可解析的 JSON |
| `observations` | `kind`、`object_id`、`pointer` | `api`、`status`、可空的 `value_json`。保存默认栈、运行时原料候选和展示产物等直接观测 |
| `bindings` | `kind`、`source_id`、`target_kind`、`target_id` | `resolved`（0/1）和 `evidence_json` 保存方块/实体战利品绑定及未解析目标 |
| `diagnostics` | `seq` | `kind`、`object_id`、`phase`、`status`、`pointer`、`code`、`message`。`seq` 仅在本快照内定位诊断 |

- **对象读取**：先固定 ID，再读属性。单项异常保留对象和诊断。
- **配方容错**：输入与产物分别尝试读取。运行时类型、`serializer` 与编码中的 `type` 冲突时记录诊断。
- **数量与形状**：保留零、负数与未知数量。网格按 `row * width + col` 定位，区分空槽、未知槽和同槽备选。

## 物品堆、燃料与资源贡献

- `item` 的 `/default_components` 保存默认组件，`/crafting_remainder` 保存默认栈调用 `ItemStack.getCraftingRemainingItem` 得到的返还栈。
- `recipe` 的 `/display_result` 保存 `Recipe.getResultItem` 的展示栈，`/result_remainder` 保存该栈的返还栈。栈字段为 `id`、`count`、`empty`、`components`，组件用完整的 `DataComponentMap.CODEC` 编码。动态成品需另按实际输入观测。
- `item` 的 `/fuel` 记录默认栈调用 `ItemStack.getBurnTime` 的结果，分别对应 `minecraft:smelting`、`minecraft:blasting`、`minecraft:smoking`。`fuel` 的 `attempted` 和 `retained` 按物品数统计，`failed` 记录读取失败的物品数。
- 物品、方块、配方、序列化器与自定义原料保留实现类。方块的 `property_context` 记录默认状态、主世界和取样位置 `(0,0,0)`。
- 标签通过 `getResourceStack` 读取各层，每层的 `source_id` 为 `tag:<registry>:<id>:<stack_index>`。`details_json` 保留正文和从零起算的贡献顺序，包身份 `pack_id` 与摘要另存。最终成员来自已解析注册表。读取端兼容旧快照无后缀的单来源 ID。
- 其他对象只保存选中资源的正文，在 `expressions` 中存一份。

## Data Maps

- **枚举**：`RegistryManager.getDataMaps()` 列出 NeoForge 与模组注册的类型。对各注册表调用 `getDataMap(type)`，使用类型公开的 codec 编码最终映射。
- **身份**：每张映射是一个 `data_map` 对象，ID 为 `<map命名空间>:<registry命名空间>/<registry路径>/<map路径>`，例如 `neoforge:minecraft/item/compostables`。
- **内容**：属性含 `registry`、`map_id`、`entries`、`implementation_class`。`runtime_codec` 根对象为 `{注册对象ID: 值}`，可读取合并后的堆肥、燃料等值。各包的合并与移除历史未采集。
- **统计**：`data_map` 统计对象清单，`data_maps` 声明机制范围。

## GLM 来源触发证据

- **清单**：从 `NeoForgeEventHandler.INSTANCE` 访问 `LootModifierManager.registeredLootModifiers`，按实际应用顺序枚举已启用的 `loot_modifier` 实例。固定版本的访问入口失效时，`global_loot_modifiers` 记为 `failed`，清单未知，并保存诊断。
- **属性与入口**：保存 `active`、从零起算的 `application_index`、`serializer` 和 `implementation_class`。`/activation` 记录启用状态与顺序。`hook` 指向本地版本源码确认的平台入口 `CommonHooks.modifyLoot`，实际触发情况需游戏观测。
- **表达与原文**：`IGlobalLootModifier.DIRECT_CODEC` 编码实例，保留条件、产物、子表字段和未知部分。同 ID 的选中 `loot_modifiers/*.json` 正文另存。查询可按原文引用召回，精确产出关系需语义适配。
- **能力范围**：沿用 v1 表结构。`loot_modifier` 统计对象清单，`global_loot_modifiers` 描述机制采集范围。未启用定义、注册列表各层原文及任意事件处理器均在范围外。代码内方块交互另列为 `block_interactions`，状态为 `unavailable`。

## worldgen 定义与有效设置

### 采集与编码方式

- 从 `server.registryAccess()` 读取下列注册表。每个条目沿用 v1 的 `kind` 和 `id` 身份。属性 `registry`、`implementation_class` 保存注册表 ID 与实现类。codec 根对象含字符串 `type` 时另记 `attributes.type`。
- 原版元素 codec 来自 `RegistryDataLoader.WORLDGEN_REGISTRIES` 的世界生成与 `dimension_type` 项，以及 `DIMENSION_REGISTRIES`。两类 NeoForge 修改器各用其 `DIRECT_CODEC`。服务端注册表序列化上下文保留 `Holder`/标签引用、内联定义、部分结果及诊断。
- `Registries.elementsDirPath` 与 `Registries.tagsDirPath` 决定资源路径，包含 NeoForge 为非原版注册表添加的命名空间前缀。资源原文取当前选中 JSON。

| `kind` | 注册表 |
|---|---|
| `biome` | `minecraft:worldgen/biome` |
| `configured_carver` | `minecraft:worldgen/configured_carver` |
| `configured_feature` | `minecraft:worldgen/configured_feature` |
| `placed_feature` | `minecraft:worldgen/placed_feature` |
| `structure` | `minecraft:worldgen/structure` |
| `structure_set` | `minecraft:worldgen/structure_set` |
| `processor_list` | `minecraft:worldgen/processor_list` |
| `template_pool` | `minecraft:worldgen/template_pool` |
| `noise_settings` | `minecraft:worldgen/noise_settings` |
| `noise` | `minecraft:worldgen/noise` |
| `density_function` | `minecraft:worldgen/density_function` |
| `world_preset` | `minecraft:worldgen/world_preset` |
| `flat_level_generator_preset` | `minecraft:worldgen/flat_level_generator_preset` |
| `multi_noise_biome_source_parameter_list` | `minecraft:worldgen/multi_noise_biome_source_parameter_list` |
| `dimension_type` | `minecraft:dimension_type` |
| `dimension` | `minecraft:dimension` |
| `biome_modifier` | `neoforge:biome_modifier` |
| `structure_modifier` | `neoforge:structure_modifier` |

NeoForge 21.1 的 `Biome.DIRECT_CODEC` 与结构 codec 编码修改前的设置，存入 `runtime_codec`。修改后的有效值写入 `observations`，每项保留实际 API、编码状态及可得的部分结果。

| 对象 | `pointer` | 有效观测 |
|---|---|---|
| `biome` | `/effective_generation_settings` | `Biome.getGenerationSettings`，含特征与地形雕刻器 |
| `biome` | `/effective_mob_spawn_settings` | `Biome.getMobSettings`，含刷怪列表与成本 |
| `biome` | `/effective_climate` | `Biome.getModifiedClimateSettings` |
| `biome` | `/effective_effects` | `Biome.getModifiedSpecialEffects` |
| `structure` | `/effective_structure_settings` | `Structure.getModifiedStructureSettings`，含 `biomes`（生物群系）、`spawn_overrides`（刷怪覆盖）、`step`（生成阶段）与 `terrain_adaptation`（地形适配） |
| `dimension` | `/effective_chunk_generator` | 通过已加载 `ServerLevel` 的 `ServerChunkCache.getGenerator` 取得，以 `ChunkGenerator.CODEC` 编码 |

- `biome` 和 `structure` 的 `modifiers_applied` 表示 NeoForge 已建立修改信息。修改器清单保存已加载的规则定义，单条规则的执行顺序与实际影响未观测。
- 维度的 `loaded` 表示存在对应的 `ServerLevel`。尚未加载的维度只保存注册定义。

### 能力统计

- 每个 `kind` 独立统计，`details.aggregate=worldgen` 和 `details.registry` 标明归属。最终标签按 `tag:<完整registry>` 单独计数。
- `worldgen` 汇总对象状态与数量，`details.registries` 列出本次范围。注册表缺失时，该域记为 `unavailable`、清单未知，保留诊断，汇总为 `partial`。
- 已枚举对象读取失败仍保留 ID。后台资源读取失败同步更新所属类型及汇总的 `partial` 计数。语义投影状态为 `unsupported`。

### 未覆盖范围与 `/reload` 注意点

- 快照覆盖注册定义与上述有效设置。已生成区块的坐标、结构模板 NBT 正文、种子搜索、任意代码钩子及表外自定义注册表均未采集。
- 生物群系来源和模组代码可在 codec 外调整选择逻辑。生物群系的实际可选范围，以及矿物、结构和生物的实际出现位置，需结合世界观测。
- 世界启动时加载这些注册表。`/reload` 可更新资源正文。修改定义后重新打开世界或重启服务端，再导出并分别比较表达与有效观测。已有区块保留原生成结果。

## 查询投影与补充

### 查询投影与缓存身份

- **投影**：查询端生成 `adapter`、`input_status`、`output_status`、`parameter_status`、`inputs`、`outputs`、`parameters`、`unknown`、`evidence`，独立于事实库保存。接口见 [`types.ts`](../tools/packages/snapshot/src/types.ts)。
- **证据**：含有类型的 `source`/`target`、`level`、`role`、`slot`、`branch`、`pointer`、可选的 `api`、`count`、`unit`、`conditions`、`functions`、`via`、`resolved`。
- **原料与产物**：原料节点保留 `item`、`tag`、`alternatives`、`intersection`、`difference`、`components`、`empty`、`opaque`。未知节点附原表达与原因。产物标为 `fixed`、`display` 或 `dynamic`。未经确认的通用 JSON 字段作为原文线索。
- **身份与校验**：`snapshot_sha256`、`adapter_version`、`index_version` 的规范化 JSON 哈希决定缓存身份。证据单独按来源与目标索引。读取时校验记录摘要，损坏文件隔离重建。
- **表达指纹**：递归排序对象键，保留数组顺序。解析失败时保留原文和诊断。

### 语言补充（`modpack-rag.supplement` v2）

- **格式**：独立 JSON 绑定 `snapshot_sha256`。`translations` 按 `default`/`effective` → 语言 → 翻译键组织，通过事实对象的 `translation_key` 关联。条目含 `text`、`language`（实际语言或 `null`）、`fallback`、`source`、`provenance`、`acquisition` 及按解析顺序排列的 `contributions`。
- **上下文**：`context` 保存 `side`、当前 `language`、`languages`、`captured_at`、`default_packs`、`effective_packs`、`default_policy`、`resource_body_sha256`。每个包记录 `id`、从零起算的 `priority` 及 `implementation`。后加载的贡献优先。
- **视图**：默认视图按原版、已安装模组基础包的顺序建立独立资源管理器，执行过滤与覆盖层规则。有效视图使用实际加载的资源管理器。当前界面译文直接读取 `Language.getInstance`，其他视图或语言通过 `ClientLanguage.loadFrom` 解析，沿用玩家配置。
- **来源**：`resources` 以资源身份摘要为键，保存 `pack`、`location` 与正文 SHA-256。逐键 `source` 和 `contributions` 引用该键，并保留加载器贡献。正文总摘要覆盖两视图扫描的语言资源。
- **回退与一致性**：先解析英文，再解析请求语言。最终观测文本与贡献链一致时记 `provenance=resource_resolution`，否则记 `client_observation`，未知来源或语言为 `null`。捕获结束时复核 `Language` 实例、当前语言和加载包，任一变化即拒绝发布本次补充。
- **兼容与缓存**：v1 的 `{translations:{语言:{翻译键:文本}}}` 映射为有效视图，默认视图、逐键来源与实际回退均为未采集。补充文件的 SHA-256 绑定响应及游标。结构索引独立复用，名称向量按实际正文失效。缺少补充时显示 ID，资源摘要缺失时失效判断为 `unknown`。
- **生成**：单人导出成功后自动生成同目录的 `supplement.json`。专用服快照可复制到装有采集器的客户端，运行 `/modpack_rag_language <snapshot.sqlite绝对路径>`。补充失败由客户端消息和日志报告，已发布的事实快照仍可查询。图标、栈自定义名及组件驱动的动态显示名尚未采集。

**最小对象**

```json
{"kind":"item","id":"minecraft:iron_ingot","status":"ok","attributes":{}}
```

**已知空标签**　在 `tags` 中有一行 `registry=minecraft:item`、`id=demo:empty`、`status=ok`、`members_known=1`，在 `tag_members` 中有零行成员。
