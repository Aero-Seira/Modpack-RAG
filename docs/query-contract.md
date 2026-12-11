# 本地查询契约

运行 `node tools/scripts/agent-query.mjs <命令> [--参数 值]`。标准输出为一个 JSON 对象，成功退出码为 `0`，查询失败为 `1`。基础查询只依赖 Node.js 内置模块。

## 快照与工作区

- `use --snapshot <入口>` 接受 `snapshot.sqlite`、`publication.json`、`latest.json` 或目录。在当前工作区写入 `.modpack-rag/context.json` 及忽略规则，绑定解析后的数据库路径、UUID 和 SHA-256。
- 查询向上查找最近的绑定。没有绑定时，若当前目录存在 `modpack-rag/latest.json` 就自动绑定，否则返回 `SNAPSHOT_NOT_FOUND`。
- `--workspace <目录>` 指定工作区，`--snapshot` 为本次查询选择快照。绑定的数据库与记录的哈希不符时返回 `HASH_MISMATCH`。要切换到新发布的快照，重新运行 `use`。
- `--supplement <文件>` 选择语言补充，默认查找快照同目录的 `supplement.json`，按快照哈希校验。
- 缓存与账本默认存入绑定工作区的 `.modpack-rag/`。显式查询快照且没有绑定时使用系统临时目录，可用 `--cache-dir` 和 `--journal` 分别指定位置。

## MCP Server

`node tools/scripts/mcp-server.mjs` 通过 stdio 收发 JSON-RPC 2.0，每行一条消息。标准输出只承载协议消息，诊断写入标准错误。[客户端配置](../README.zh-CN.md#mcp-server)

- `initialize` 返回服务名 `modpack-rag`、版本 `1.3.0` 和 `tools` 能力。支持 `2025-06-18`、`2025-03-26`、`2024-11-05`，客户端请求其他版本时返回 `2025-03-26`。通知无响应，`ping` 返回 `{}`。
- 启动参数可设 `--workspace`、`--snapshot`、`--supplement`、`--semantic-config`、`--cache-dir`、`--journal`、`--lang` 和 `--name-view`。单次调用的同名参数优先。参数使用下划线，如 `name_view`、`max_paths`。用 `tools/list` 读取各工具的 `inputSchema`，只传声明的字段。
- `tools/call` 在 `result.structuredContent` 返回下文的查询对象，`result.content[0].text` 为同一对象的 JSON 文本。查询失败时 `result.isError=true`，读取 `structuredContent.error.code` 和 `message`。
- 协议错误使用 JSON-RPC 顶层 `error`。解析失败为 `-32700`，无效请求为 `-32600`，未知方法为 `-32601`，未知工具或参数类型错误为 `-32602`。

### 工具与命令

共 17 个工具。除 `modpack_bind_snapshot` 对应 `use` 外，去掉 `modpack_` 前缀即为 CLI 命令名。

| 用途 | 工具 | 关键参数 |
|---|---|---|
| 绑定与概览 | `modpack_bind_snapshot`、`modpack_overview` | 绑定时必传 `snapshot`，概览可直接读取工作区绑定 |
| 筛选与详情 | `modpack_find`、`modpack_show`、`modpack_inspect` | `find` 可按 `text` 筛选，`show` 必传 `kind` 和 `id`，`inspect` 必传 `id` |
| 来源与用途 | `modpack_sources`、`modpack_uses` | 必传 `id`，用 `detail` 选择详情 |
| 召回与比较 | `modpack_similar`、`modpack_compare`、`modpack_duplicates` | 召回传 `text` 或 `id`，比较用 `ids` 传字符串数组或逗号分隔的 ID，查重可限制 `max_pairs` |
| 依赖与路径 | `modpack_tree`、`modpack_path` | 关系树传 `id`，下游路径传 `from`、`to` |
| 槽位替代 | `modpack_substitutes` | 必传 `recipe`，可用整数 `slot` 选择槽位 |
| 快照检查 | `modpack_audit` | `checks` 接受字符串数组或逗号分隔的检查名，省略时运行全部六项 |
| 快照差异 | `modpack_diff` | 必传 `before` 和 `after` |
| 引用与分面 | `modpack_references`、`modpack_facets` | 引用传 `kind`、`id`，分面传 `facet` |

例如，初始化后发送以下单行请求，查找从粗铁到铁锭的下游路径。

```json
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"modpack_path","arguments":{"from":"minecraft:raw_iron","to":"minecraft:iron_ingot","max_paths":3}}}
```

`modpack_bind_snapshot` 写入工作区绑定。其余工具标注 `readOnlyHint=true`，读取的快照保持不变，自动绑定、缓存、账本和显式导出仍可能写入本地文件。`modpack_similar` 标注 `openWorldHint=true`，启用语义服务时可能调用外部 API。

## 返回结构

| 字段 | 含义 |
|---|---|
| `snapshot` | UUID、SHA-256、格式、适配器与索引版本、补充哈希 |
| `summary.result_status` | `complete` 从头完整返回，`truncated` 有分页或遍历停止，`page` 为续查的末页，`error` 为查询失败 |
| `summary.scope` | `response` 或 `export`。导出回执按文件内容计数 |
| `results` | 本页结果条目 |
| `pagination` | `matched` 为已计算匹配数，`returned` 为返回数，`next_cursor` 用于续页 |
| `coverage` | 本次问题涉及的采集域、未解释规则数及缺口 |
| `execution` | 计算是否结束、结果是否截断、限制与停止位置 |

### 覆盖范围

- `overview` 展示全部采集能力，投影索引标记为按需构建。普通事实查询只读相关域。
- 精确查询按目标对象的读取状态报告。配方详情只投影目标规则，关联查询按相关规则域统计语义覆盖及缺口。
- 离线查询的 `current_game_state` 为 `not_checked`。

### 显示名

- 默认使用有效视图与采集时的界面语言。`--name-view` 可选 `default` 或 `effective`，`--lang` 指定请求语言。
- v2 用 `requested_language` 和 `language` 分别记录请求语言与实际译文语言。`fallback` 包含逐键回退，`source` 与 `contributions` 保留来源和覆盖链。
- v1 只映射到有效视图，沿用旧 `language`，`resolved_language` 与逐键 `fallback` 为 `null`。无可用文本时返回对象 ID 和 `available=false`。
- `find` 默认搜索两个视图，`match.names` 标明命中来源。`show` 的 `names` 返回全部译名。

### 错误与记录状态

- 查询失败返回 `error`，含 `code` 与 `message`。
- 账本写入失败保留查询结果，另附 `recording`，其中 `status` 为 `failed`，`message` 给出原因。

## 命令

| 命令 | 参数与结果 |
|---|---|
| `overview` | 环境、数量、`type`/`serializer` 分布、采集诊断与适配器清单 |
| `find` | `--kind`、`--id`、`--text`、`--mod`、`--tag`、`--registry`、`--type`、`--property key=JSON`、`--parameter key=JSON`、`--component ID`、`--has selector`、`--where selector=JSON`、`--lang` |
| `show` | `--kind`、`--id`（可逗号分隔）。返回完整表达、观测、绑定、资源来源与目标投影。`--projection none` 只读事实 |
| `inspect` | `--kind item --id <ID>`，默认 `item`。返回对象、标签及来源和用途概览。`--detail full` 展开规则 |
| `sources` / `uses` | `--kind` 默认 `item`，`--id` 指定目标。返回已解释关系、展示候选、待读规则及其表达、证据与参数。`--detail full` 附完整 `show` 详情 |
| `compare` | `--kind` 默认 `item`，`--id` 至少指定两个逗号分隔的 ID。返回对象、属性差异、共同已解释用途和各自用途概览。`pairwise` 列同槽位、待核对条件、独有用途与属性差异。`--detail full` 展开 |
| `similar` | `--id <物品ID>` 或 `--text <描述>`。`--retrieval` 可选 `auto`、`hybrid`、`lexical`、`structural`。`--profile` 可选 `balanced`、`name`、`function`、`properties`。`--candidate-limit` 指定每路候选数，可加物品范围筛选 |
| `duplicates` | `--mod`、`--tag`、`--component` 等筛选范围，`--max-pairs` 限制比较对数。按已验证同槽位或有实质内容的相同默认组件生成候选 |
| `audit` | 默认执行全部六项检查。`--checks` 用逗号分隔检查名，`--mod` 限定命名空间，`--lang` 和 `--name-view` 选择同名检查的译名 |
| `substitutes` | `--recipe <配方ID>`（别名 `--id`）列出各输入槽的候选物品或流体。`--slot <非负整数>` 限定投影中的槽位编号 |
| `tree` | `--kind` 默认 `item`。`--id`、`--direction`（`upstream`/`downstream`）、`--max-depth`、`--max-nodes`、`--max-fanout`、`--time-ms` |
| `path` | `--from <ID> --to <ID>` 查下游路径。两端须存在，`--from-kind`、`--to-kind` 默认 `item`，标签端须指定对应的 `--from-registry` 或 `--to-registry` |
| `semantic-index` | 按范围预建物品向量缓存。`--semantic-config <配置>` 指定配置文件 |
| `references` | `--kind`、`--id`、`--registry`、`--direction`（`in`/`out`）、`--level`（`interpreted`/`display_candidate`/`raw_reference`/`all`）、`--detail`（`summary`/`full`/`sources`） |
| `facets` | `--facet` 取 `mod`、`tag` 或 `type`。统计时排除自身维度的精确筛选，保留其他筛选 |
| `set` | `--operation` 取 `union` 或 `difference`，`--left <筛选JSON>` 与 `--right <筛选JSON>` 分别指定集合 |
| `trace` | `--kind`、`--id`、`--policy production-impact`、`--max-depth`、`--max-nodes`、`--max-fanout`、`--time-ms` |
| `diff` | `--before <A> --after <B>`，可用 `--kind`、`--id` 筛选。默认返回完整分层变化，`--detail summary` 按对象归并并列出变化字段的位置 |
| `batch` | `--input <JSON文件>`。最多 1000 条请求，共享 `Snapshot` 和 `Query` |

`--kind` 支持 `item`、`block`、`fluid`、`entity`、`recipe`、`loot_table`、`loot_modifier`、`data_map`、`tag` 与[世界生成类型](snapshot-contract.md#worldgen-定义与有效设置)。标签身份需带 `registry`。`references` 还支持 `reference`，按字面 ID 召回。

### 字段筛选与详情

- `--property` 匹配 `attributes` 顶层属性，`--parameter` 匹配按需解释的配方参数，`--component` 匹配已读取默认组件的键。
- 观测选择器写作 `观测pointer#内部JSON Pointer`，字段名按 RFC 6901 转义。在工作区中可运行以下命令，将 `<tool-dir>` 换为工具目录。

```sh
query() { node "<tool-dir>/tools/scripts/agent-query.mjs" "$@"; }
query find --kind item --component minecraft:food
query find --kind item --where '/default_components#/minecraft:food/nutrition=6'
query find --kind item --has '/default_components#/minecraft:food'
query show --kind item --id minecraft:bread --observation /default_components --pointer /minecraft:food
query show --kind recipe --id minecraft:bread --pointer /result
```

- `show --pointer` 未指定 `--observation` 时下钻 `runtime_codec`，找不到字段返回 `FIELD_NOT_FOUND`。
- `--fields id,display_name.text` 选择响应或导出字段。输出键保留请求的完整点路径，完整详情入口可读其余字段。
- `inspect` 和 `compare` 的关系概览含总数、分类数、最多十条 `preview` 和后续查询参数。`preview_truncated` 仅指预览。完整规则列表可查 `sources`/`uses`，或用 `--detail full` 配合 `--export`。

### 快照检查

`audit` 按下表顺序、严重程度和对象标识稳定排序，每项发现对应一条结果。顶层 `audit` 返回 `checks_run`、`scope_mod`、分页前的 `total_findings`、`counts_by_check` 与 `counts_by_severity`。未知检查名返回 `INVALID_ARGUMENT`。

| 检查 | 判定与级别 |
|---|---|
| `missing_references` | `resolved=false` 的引用，已解释证据为 `error`，原文线索和展示候选为 `warning` |
| `empty_tags` | 证据的目标或 `via` 引用了已确认零成员的标签，按标签报告引用来源数及样例，`warning` |
| `duplicate_names` | 不同物品 ID 的可用非空译名完全相同，按名称列出整组 ID，`info` |
| `capture_diagnostics` | 快照中的逐条采集诊断，`warning` |
| `dangling_bindings` | 绑定目标未解析，`error` |
| `unverified_adapters` | 按适配器与未核对的模组版本组合汇总规则数及样例，`info` |

`--mod` 按来源对象或规则的命名空间筛选。空标签按标签 ID 筛选，同名组只要有一个 ID 命中就保留跨模组的全部成员。

### 关联与候选

- **引用方向**：证据通常以规则为 `source`，引用对象为 `target`。`references --direction in` 查谁引用目标，`out` 查来源引用什么。`role` 区分 `input`、`output`、`loot`、`container` 等用途。
- **证据集合**：`--detail summary` 默认按来源聚合，`full` 列每条证据，`sources` 附完整来源详情。`--id A,B` 取去重并集。物品、方块、流体等还按对应注册表的最终标签成员召回，`via` 保留标签路径。原文经标签命中仍为 `raw_reference`。
- **来源与用途**：`sources` 取 `output`/`loot`，`uses` 取 `input`/`catalyst`/`container`。已确认仅属相反方向的规则从结果中排除。方向未明的候选标为 `needs_reading`，附表达。战利品来源含直接方块/实体绑定及引用该表的 GLM，条件以表达返回，实际掉落与可制作性需另查。
- **绑定与资源**：`show` 的 `bindings` 字段来自事实库，`resolved` 表示目标存在于清单。`sources` 字段列已取得的资源来源。标签详情保留各数据包的贡献与顺序，最终成员取自运行时成员表。
- **原文索引**：Data Map 的键为注册对象 ID，引用位置为 `/ID/@key`。物品、方块、实体、流体的组件及其他观测同样纳入原文引用索引。`sources`/`uses` 默认只附命中的映射条目，标记 `scope=matching_entries`。`show` 或 `--detail full` 可读完整映射。
- **生产追踪**：`trace` 按已解释的 `input`/`catalyst`/`predicate` → `recipe` → `output` 扩张，按需读取当前节点的邻接证据。精确追踪排除标签候选。遍历预算见下表。

**槽位替代**

- `substitutes` 按槽位和候选身份逐条分页。`candidate`、`resolved`、`count`、`unit`（`item` 或 `mB`）、`via` 和 `conditions` 保留身份、数量、标签路径与条件。
- `match_status` 中，`verified` 表示快照证据支持该槽位匹配，组件仅核对默认栈。`conditional_runtime_stack` 表示默认栈不匹配，需核对实际栈。`conditional` 表示数量或谓词等尚未确定，`unresolved` 表示候选 ID 未解析。
- 顶层 `substitutes.evaluated_slots` 逐槽列出表达、分类计数、`opaque` 和 `evaluation_status`（`ok`、`partial`、`empty`、`unknown`）。无适配器时返回空结果、`explained=false`、`raw_expression` 和覆盖缺口。配方不存在或已解释配方缺少指定槽位时返回 `INVALID_ARGUMENT`。

### 相近、重复与关系树

**`similar` 的召回与排序**

- 名称/ID 词法、描述向量、名称向量、槽位/标签证据按排名融合。每路 `--candidate-limit` 默认 200（1–10000）。完整 ID 或任一译名精确命中优先，`exact_name_match` 标记命中，`matches` 给出各路依据和分数。
- 配置嵌入后，`auto` 和 `hybrid` 使用 API。无配置时，`auto` 按文本走词法检索，按 ID 还结合结构证据。`discovery` 和 `coverage` 报告 `semantic_fallback` 与配置提示。缺少嵌入配置时显式指定 `hybrid` 返回 `SEMANTIC_UNAVAILABLE`。`lexical` 和 `structural` 可作对照，后者要求 ID。
- `--profile name` 用于名称与形态，`function` 用于来源与用途，`properties` 用于属性，`balanced` 合并各视角。多形态查询保留不同 ID，再按直接同类、包装/放置形式、相邻类别核查。[苹果酱用例](../.agents/skills/modpack-rag-query/references/content-overlap.md)
- 文本查询配置重排后，按融合名次和精确命中选取预算内的候选。`score_kind=api_relevance` 表示重排分数，`reranker.selected_candidates`、`reranker.omitted_candidates` 与 `execution.limits` 报告实际取舍。

**模型与计量**

- `discovery.model` 回显模型身份、维数与 `backend`。`revision_kind` 对嵌入为 `cache_epoch_with_space_anchors`，对重排为 `cache_epoch`。向量空间变化返回 `EMBEDDING_SPACE_CHANGED`，需选择新修订并重建索引。`--embedding-backend` 与 `--rerank-backend` 支持 `api`。[API 配置与协议](../tools/semantic/README.md)
- `inference.embedding` 汇总耗时、请求数、费用和各次 `document`/`query` 操作。`operations` 中的 `generated`/`reused` 按去重正文计数，`call_ids` 对应账本。
- `inference.rerank` 记录请求与重试、token 用量、服务 `request_id`、缓存命中和估算费用。失败时保留已发生计量，缺用量或单价时费用未知。完全命中缓存时请求数为零。动态计量独立于 `result_identity` 和游标身份。

**比较与重复候选**

- `similar` 的 `comparison` 与 `compare` 的 `pairwise` 共用槽位比较。`shared_slots` 要求配方、槽位、角色、数量和单位相同且条件可确认。不同槽位的共现归入 `shared_recipes`，待核对的组件条件归入 `conditional_shared_slots`。
- `score` 用于相关性排序，替代关系按具体槽位核对。默认返回证据预览和 `details_query`，`--detail full` 展开。
- `duplicates` 遍历同槽位和相同默认组件的倒排桶，属性重复依据排除普通堆叠数、稀有度、修复成本与递归空组件。每对含 `review_pair`、`reasons` 和完整差异入口。
- `--max-pairs` 默认 10000（1–1000000）。达到 `max_pairs` 限制时提示缩小范围或增加预算。

**关系树、路径与遍历预算**

- `tree` 以节点和 `links` 返回多父路径与循环分组。上游沿物品 → 生产规则 → 原料，下游反向。方块/实体与 `loot_table` 的实际绑定也进入图。
- `recipe` 节点含全部输入槽与原料表达。标签成员用于导航，备选、交集、差集保留在原表达中。战利品分支、条件与函数保留在规则及证据中。
- 深度单位为图边，遍历计时从索引准备完成后开始。`tree` 在停止节点附 `frontier` 和 `continue_with`，语义缺口见 `coverage`。
- `path` 按边数从少到多返回路径，每条含 `path_index`、`edge_count`、`step_count`、`nodes` 和带证据的 `links`。物品 → 配方 → 物品算两条边、一步。起终点相同时返回一条零边路径。
- 顶层 `path` 汇总 `reachable`、`found_paths`、`shortest_edges`、`explored_nodes` 和 `cycles_avoided`。发现额外路径时才记录 `paths` 限制。若遍历受限或语义覆盖不全，`reachable=false` 仅表示本次未找到路径，需查看 `execution.limits`、`execution.stops` 与 `coverage`。

| 预算 | `trace` 默认 | `tree` 默认 | `path` 默认 | 允许范围 |
|---|---:|---:|---:|---|
| `--max-depth` | 4 | 4 | 8 | `path` 为 0–32，其余为 0–100 |
| `--max-paths` | — | — | 5 | 1–50 |
| `--max-nodes` | 1000 | 250 | 1000 | 1–100000 |
| `--max-fanout` | 100 | 100 | 100 | 1–100000 |
| `--time-ms`（毫秒） | 1000 | 5000 | 5000 | 0–60000 |

### 批量

```json
[
  {"command":"find","options":{"kind":"item","component":"minecraft:food","limit":20,"bytes":262144}},
  {"command":"show","options":{"kind":"recipe","id":"minecraft:bread"}}
]
```

- **类型**：`limit`、`bytes`、`max-depth`、`max-paths`、`max-nodes`、`max-fanout`、`time-ms`、`slot`、`candidate-limit`、`max-pairs` 接受 JSON 数字或数字字符串，范围同对应命令。其他选项使用字符串。
- **上下文**：子请求共享快照、语言、缓存和模型配置。`use`、`diff`、`batch` 仅可在外层运行，快照与导出路径也放在外层。
- **失败定位**：任一子请求无效则整批失败。错误标明从 1 起算的序号、命令与参数，如 `Batch request 2 (find): options.limit expects a number or numeric string; received array`。JSON 语法错误标明输入文件。
- **分页与导出**：每项有独立响应与分页。子请求截断会列入顶层停止信息，顶层也可分页。`batch --input requests.json --export results.json` 导出本批响应。获取完整子结果时需调高该项的 `limit`/`bytes` 或按其游标续查。

## 预算与记录

- **分页**：`--limit` 默认 50 条，范围 1–10000。`--bytes` 默认 65536 字节，范围 2048–16777216，包含 JSON 包装。
- **续页**：`--cursor` 绑定快照、补充、条件及适配器/索引版本。`audit` 和 `path` 还绑定分页前全部结果的摘要 `result_identity`。仅返回完整条目。单条超限时返回原位置游标，提示扩大预算或导出。
- **导出**：`--export <新文件>` 写入全部已计算结果，标准输出返回回执。已达到遍历预算的追踪仍保留其停止位置。
- **差异**：`diff` 分别比较对象、表达、观测、绑定、投影、标签成员和覆盖。采集时间等元数据单列，数组按原顺序比较。
- **账本**：CLI 和 MCP 工具自动记录实际参数、快照、摘要、响应文件及哈希，导出时另记导出路径及哈希。直接调用内核需自行留账。有留存要求的验收检查 `recording` 状态。
- **未知序列化器**：查询成功并保留完整表达。

| 稳定错误码分组 | 错误码 |
|---|---|
| 请求与字段 | `INVALID_ARGUMENT`、`FIELD_NOT_FOUND` |
| 快照与补充 | `SNAPSHOT_NOT_FOUND`、`UNSUPPORTED_FORMAT`、`INVALID_SNAPSHOT`、`HASH_MISMATCH`、`INVALID_SUPPLEMENT` |
| 分页 | `CURSOR_MISMATCH`、`INVALID_CURSOR` |
| 缓存与读写 | `CACHE_FAILED`、`IO_ERROR` |
| 语义服务 | `SEMANTIC_UNAVAILABLE`、`SEMANTIC_INVALID_VECTOR`、`SEMANTIC_INVALID_SCORE` |
