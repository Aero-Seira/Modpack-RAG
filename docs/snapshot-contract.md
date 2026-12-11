# 快照契约 v1

适用格式：`modpack-rag.snapshot`，版本 `1`。生产 DDL 的唯一来源为 [SnapshotSchema.java](../exporter/src/main/java/io/github/aeroseira/modpack_rag/db/SnapshotSchema.java)，固定副本为 [snapshot-schema.json](../exporter/validation/snapshot-schema.json)。schema 3 仅保留识别回归；新入口返回 `UNSUPPORTED_FORMAT` 并要求重新采集，不推测迁移语义。

## 身份与发布

数据库 `manifest` 保存 `format`、`format_version`、`capture_uuid`、`session_uuid`、`started_at`、`finished_at`、`minecraft_version`、`neoforge_version`、`exporter_version`、`environment`、`resource_generation`、`consistency_scope`、`enabled_packs`。值均为非空 TEXT；复合值为 JSON 文本。可观测代次绑定重载资源身份，不能代表任意模组动态内存状态。`resource_body_digest_status` 声明资源摘要能力。

发布目录为 `<root>/snapshots/<capture_uuid>/`，包含 `snapshot.sqlite` 与 `publication.json`；外部清单保存 `{format,version,uuid,sha256,database:"snapshot.sqlite"}`。SHA-256 在 checkpoint、关闭数据库后计算，数据库内部不存自身文件哈希。根目录 `latest.json` 保存相对 `publication` 路径和同一身份；解析后固定文件，后续查询不再读取指针。先原子发布独立目录，再原子替换指针；失败保持旧指针。禁止覆盖既有 UUID。

所有 SQLite 内部关联以外键校验；外部注册引用不存在时保留 `resolved=false` 及诊断。发布前核对完整性、外键、格式、必需 manifest、配方与对象清单、能力统计。事实文件查询只读，缓存和补充另存。未知值使用 SQL NULL；空字符串、空数组、零和 NULL 各有独立含义。

成功发布后原子写出可选 `timings.json`，绑定 `capture_uuid` 和 `snapshot_sha256`，不改变事实数据库或缓存身份。`inventory_dispatch_ms / database_setup_ms / pipeline_ms / commit_checkpoint_ms / validation_ms / file_hash_ms / atomic_publish_ms` 描述主要墙钟阶段；`server_read_ms / json_ms / resource_io_ms / resource_hash_ms / jdbc_enqueue_ms / jdbc_flush_ms` 是流水线内部工作耗时，阶段相互重叠，不能把所有数字相加。`writer_queue_wait_ms` 是后台等待采集数据的时间；`server_tick_ms` 为同 tick 多次采集回调的累计耗时；`producer_ticks / producer_dispatches / queue_high_water / prepared_statements / execute_batches / rows` 用于核查预算、背压与批量执行。计时文件失败只影响诊断回报，不撤销已校验发布的事实快照。

## 数据字典

所有 `status` 使用 `ok / partial / failed / unavailable`。`ok` 限于所声明读取或适配范围；不得推出全部游戏机制已解释。字符串 ID 保留命名空间，namespace 不等同于实际模组作者或修改来源。

| 表 | 主键 | 字段与语义 |
|---|---|---|
| manifest | key | value TEXT，格式和采集上下文 |
| data_dictionary | table_name | description TEXT，库内表说明 |
| mods | modid | version、name，精确加载清单 |
| capabilities | domain | status；inventory_known 0/1；attempted、retained、failed、partial 为非负整数；details_json 记录分母、API、范围和缺口。已知清单要求 attempted=retained，失败对象仍计 retained |
| objects | kind,id | namespace、translation_key 可空、status、attributes_json 完整可得属性。kind 为 item/block/fluid/entity/recipe/loot_table/loot_modifier/data_map 及下表 worldgen kinds |
| tags | registry,id | registry 为注册表资源 ID（例如 minecraft:item）；status；members_known 0/1。存在且零成员与缺失行可区分 |
| tag_members | registry,tag_id,member_id | 最终解析成员；内部外键指向 tags，成员目标按注册表核查 |
| recipes | id | runtime_type、serializer 可空；encoding_status；width、height、group_name 可空。身份另在 objects 中保留 |
| sources | source_id | kind、path、pack_id、body_sha256 可空；relationship、details_json。资源正文与运行时对象对应关系默认未知 |
| expressions | kind,object_id,representation,pointer | acquisition、status、body 可空、source_id 可空。representation=runtime_codec/resource_text；pointer 为 RFC 6901 JSON Pointer。body 原样保留，包括部分结果、未知字段和不可解析 JSON |
| observations | kind,object_id,pointer | api、status、value_json 可空。默认栈、运行时原料候选、展示产物等直接观测，不自动变成语义事实 |
| bindings | kind,source_id,target_kind,target_id | resolved 0/1、evidence_json，保存方块/实体战利品绑定及未解析目标 |
| diagnostics | seq | kind、object_id、phase、status、pointer、code、message；seq 仅是快照内定位值 |

对象读取先固定 ID，然后读取属性；单项异常保留对象和诊断。配方输入解释不影响产物尝试。数量保留原值；0、负数、未知均不得修正为 1。形状按原槽位 `row*width+col`；空槽、未知槽和同槽备选分别保留。recipe type、serializer 与编码 `type` 冲突记录诊断。

## 物品堆、燃料与资源贡献

`item` 的 `/default_components` 保存默认组件；`/crafting_remainder` 保存默认栈的 `ItemStack.getCraftingRemainingItem` 结果。`recipe` 的 `/display_result` 和 `/result_remainder` 分别保存 `Recipe.getResultItem` 展示栈及其返还栈。栈统一含 `id / count / empty / components`，组件使用完整 `DataComponentMap.CODEC` 编码。默认或展示栈观测不代表所有输入下的动态成品。

`item /fuel` 调用默认栈的 `ItemStack.getBurnTime`，分别记录 `minecraft:smelting / blasting / smoking`。燃料 capability 统计这些实际读取；自定义组件组合与其他机器的耗能机制不属于该观测。物品、方块、配方、serializer 和自定义原料保留实现类；方块属性的 `property_context` 记录默认状态、主世界和取样位置 `(0,0,0)`。

tag 资源读取使用 `getResourceStack`，每层以 `tag:<registry>:<id>:<stack_index>` 为 source_id。`details_json` 保留正文与零起始贡献顺序，pack_id 和摘要独立保存；最终成员仍来自已解析注册表。旧快照无后缀的单来源也可读取。其他对象资源只保存选中正文，正文在 expressions 中保存一次。

## Data Maps

通过 `RegistryManager.getDataMaps()` 枚举已注册类型，使用各 registry 的 `getDataMap(type)` 读取最终映射，并以该类型公开的 codec 编码。这包括 NeoForge 与模组注册的 map；数据包合并后的堆肥、燃料等值可直接读取，不必为每个 map 编写语义适配器。

每张 map 是一个 `data_map` 对象，ID 为 `<map命名空间>:<registry命名空间>/<registry路径>/<map路径>`；attributes 含 `registry / map_id / entries / implementation_class`。runtime codec 根对象为 `{注册对象ID: 值}`，例如 `neoforge:minecraft/item/compostables`。`data_map` 能力统计对象清单，`data_maps` 声明机制范围。它表达当前最终值，未包含各数据包的 merge/remove 历史。

## GLM 来源触发证据

`loot_modifier` 对象不改变 DDL 或事实格式版本；清单来自 NeoForge 当前启用的运行时实例，ID 与实际应用顺序读取 `NeoForgeEventHandler.INSTANCE / LootModifierManager.registeredLootModifiers`；该固定版本访问失败时，`global_loot_modifiers` 能力记为 failed、清单未知并保存诊断，不以资源文件清单冒充已生效实例。

属性保存 `active`、零起始 `application_index`、serializer 和实现类；`/activation` 记录映射中的启用及顺序，hook 字段是本地版本源码核对的平台入口 `CommonHooks.modifyLoot`，不是一次执行观测。`IGlobalLootModifier.DIRECT_CODEC` 编码实例，保留条件、产物/子表字段及未知部分；同 ID 的选中 `loot_modifiers/*.json` 正文另存，来源对应关系仍为 unverified。未启用定义、注册列表各层原文、任意事件处理器和代码内方块交互不在本域覆盖内。`block_interactions` 单独声明 unavailable。

`loot_modifier` 与 `global_loot_modifiers` 能力分别描述对象清单及该机制的采集范围。采集成功不代表语义已解释或某条件在实际游戏中触发；查询保留原文引用，不自动生成精确产出关系。

## worldgen 定义与有效设置

采集来源为 `server.registryAccess()` 中的已加载注册表。每个条目仍以 `kind + id` 标识；同 ID 在不同注册表分别保留。属性 `registry` 保存完整注册表 ID，`implementation_class` 保存实现类，codec 根对象的字符串 `type` 存在时另记 `attributes.type`。这些对象沿用 v1 表结构。

| kind | 注册表 |
|---|---|
| biome | minecraft:worldgen/biome |
| configured_carver | minecraft:worldgen/configured_carver |
| configured_feature | minecraft:worldgen/configured_feature |
| placed_feature | minecraft:worldgen/placed_feature |
| structure | minecraft:worldgen/structure |
| structure_set | minecraft:worldgen/structure_set |
| processor_list | minecraft:worldgen/processor_list |
| template_pool | minecraft:worldgen/template_pool |
| noise_settings | minecraft:worldgen/noise_settings |
| noise | minecraft:worldgen/noise |
| density_function | minecraft:worldgen/density_function |
| world_preset | minecraft:worldgen/world_preset |
| flat_level_generator_preset | minecraft:worldgen/flat_level_generator_preset |
| multi_noise_biome_source_parameter_list | minecraft:worldgen/multi_noise_biome_source_parameter_list |
| dimension_type | minecraft:dimension_type |
| dimension | minecraft:dimension |
| biome_modifier | neoforge:biome_modifier |
| structure_modifier | neoforge:structure_modifier |

原版列表和元素 codec 来自 `RegistryDataLoader.WORLDGEN_REGISTRIES` 中的 worldgen 与 dimension_type 项及 `DIMENSION_REGISTRIES`；两类 NeoForge modifier 使用各自 DIRECT_CODEC。使用服务端 registry serialization context 编码，保留 Holder/tag 引用、内联定义、部分结果和诊断。资源路径通过 `Registries.elementsDirPath/tagsDirPath` 得出，包含 NeoForge 对非原版注册表的命名空间前缀；只保存当前选中 JSON。资源与运行时对象的对应关系仍为 unverified。

NeoForge 21.1 的 `Biome.DIRECT_CODEC` 和 structure codec 特意编码修改前设置。因此 `runtime_codec` 保留该表达，以下有效值单独写入 `observations`；每项带实际 API、编码状态及可得部分结果：

| 对象 / pointer | 观测 |
|---|---|
| biome / `/effective_generation_settings` | `Biome.getGenerationSettings`，特征和 carver |
| biome / `/effective_mob_spawn_settings` | `Biome.getMobSettings`，刷怪列表与成本 |
| biome / `/effective_climate` | `Biome.getModifiedClimateSettings` |
| biome / `/effective_effects` | `Biome.getModifiedSpecialEffects` |
| structure / `/effective_structure_settings` | `Structure.getModifiedStructureSettings`，biomes、spawn overrides、step、terrain adaptation |
| dimension / `/effective_chunk_generator` | 已加载 `ServerLevel` 的 `ServerChunkCache.getGenerator`，以 `ChunkGenerator.CODEC` 编码 |

biome/structure 的 `modifiers_applied` 表示 NeoForge 已建立 modified-info，不表示每条 modifier 都改变了该对象；维度的 `loaded` 表示当前存在对应 ServerLevel。尚未加载的维度只保存注册定义。modifier 清单是已加载规则定义，采集不调用 modifier、不记录某一次执行及其顺序。

每类 kind 有独立 capability，`details.aggregate=worldgen`、`details.registry` 标明归属；最终 tag 使用 `tag:<完整registry>` 单独计数。`worldgen` 汇总对象读取状态与数量，`details.registries` 固定本次范围。注册表缺失时保留该域 unavailable/清单未知及诊断，汇总为 partial；已枚举对象读取失败仍保留 ID。后台资源读取失败会同步对应 kind 及汇总的 partial 计数。采集状态 ok 只针对声明范围，语义投影仍 unsupported。

不采集已生成区块坐标、结构模板 NBT 正文、种子搜索、任意代码钩子及上述列表外的自定义数据包注册表。biome source 或模组代码可能在 codec 外调整选择逻辑，编码成功不证明所有生物群系实际可选，也不能据注册定义断言矿物、结构或生物实际出现。worldgen 注册表在世界启动时加载；`/reload` 可改变资源正文，但不能证明新定义已进入注册表。修改后重新打开世界或重启服务端，再导出并分别比较表达与有效观测；现有区块不因此重新生成。

## 查询投影与补充

投影不写入事实库。接口见 [types.ts](../tools/packages/snapshot/src/types.ts)：每个对象含 adapter、input_status、output_status、parameter_status、inputs、outputs、parameters、unknown、evidence。证据含有类型 source/target、level、role、slot、branch、pointer/API、count、unit、conditions、functions、via、resolved。ingredient 节点保留 item/tag/alternatives/intersection/difference/components/empty/opaque；未知节点有原表达与原因。产物声明 fixed/display/dynamic；未经确认的通用 JSON 字段仅为线索。

语义缓存身份由 snapshot_sha256、adapter_version 与 index_version 的规范化 JSON 哈希决定。证据按来源与目标索引，投影不重复嵌入证据；读取校验记录摘要，损坏文件隔离重建。逻辑表达指纹递归排序对象键，保留数组顺序；解析失败保留原文并附诊断。

可选补充为独立 JSON，当前格式为 `modpack-rag.supplement` v2，仍绑定 snapshot_sha256。translations 结构为 `{default:{语言:{翻译键:条目}},effective:{语言:{翻译键:条目}}}`，条目含 text、language（实际语言或 null）、fallback、source、provenance、acquisition 与按解析顺序保存的 contributions。translation_key 仍从事实对象关联，不改变对象 ID。

context 保存 side、当前 language、languages、captured_at、default_packs、effective_packs、default_policy 与 resource_body_sha256。包条目保存 id、零起始 priority 与 implementation；后加载的贡献优先。默认视图按原版、已安装模组基础包的顺序建立独立资源管理器，执行过滤与 overlay 规则；当前有效视图使用实际加载资源管理器。当前界面语言从 Language.getInstance 直接观测，其他视图／语言由 ClientLanguage.loadFrom 解析，不修改玩家配置。

resources 以资源身份摘要为键，保存 pack、location 与正文 SHA-256；逐键 source / contributions 引用该键，也保留 loader 贡献。按英文→请求语言解析，实际最终文本与贡献链一致时 provenance=resource_resolution，否则保留 client_observation 且未知来源／语言为 null。正文总摘要覆盖两视图扫描的语言资源。捕获完成时核对 Language 实例、当前语言和加载包上下文，变化则拒绝发布本次补充。

读取端兼容 v1 `{translations:{语言:{翻译键:文本}}}`，只映射到有效视图，默认视图和逐键来源／实际回退为未采集。补充文件自身 SHA-256 绑定响应与游标；结构索引不受译名影响，名称向量按实际输入正文另行失效。没有补充时使用 ID，资源摘要缺失则失效判断为 unknown。

单人导出成功后自动生成同目录 supplement.json；远程快照可在客户端通过 `/modpack_rag_language <snapshot.sqlite绝对路径>` 生成。语言补充失败不撤销服务端发布，客户端消息／日志报告错误。图标、物品堆自定义名和任意组件驱动动态显示名尚未采集。

最小对象示例：`{"kind":"item","id":"minecraft:iron_ingot","status":"ok","attributes":{}}`。最小空 tag 为 `registry=minecraft:item,id=demo:empty,status=ok,members_known=1` 且无成员行。
