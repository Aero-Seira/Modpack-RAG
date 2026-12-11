# 本地查询契约

入口：`node tools/scripts/agent-query.mjs <命令> [--参数 值]`。stdout 为一个 JSON，成功退出 0，查询失败退出 1。基础查询仅依赖 Node 内置模块；向量与重排的配置见 [API 说明](../tools/semantic/README.md)。

## 快照与工作区

- `use --snapshot <snapshot.sqlite|publication.json|latest.json|目录>` 在当前目录创建 `.modpack-rag/context.json`，固定解析后的数据库路径、UUID 和 SHA-256。目录内自动建立忽略规则。
- 后续查询向上查找最近的工作区绑定。没有绑定而当前目录存在 `modpack-rag/latest.json` 时自动绑定；无入口返回 `SNAPSHOT_NOT_FOUND`。
- `--workspace <目录>` 指定工作区；`--snapshot` 覆盖当前绑定。绑定的数据库内容变化会返回 `HASH_MISMATCH`，不会静默切换到新的 latest。
- `--supplement <文件>` 显式选择语言补充；省略时自动读取快照同目录的 `supplement.json`，仍验证快照哈希。
- 缓存和账本默认放绑定工作区的 `.modpack-rag/`；显式快照查询也可用 `--cache-dir`、`--journal` 指定，未绑定时默认系统临时目录。

## 返回结构

所有响应包含 `snapshot / summary / results / pagination / coverage / execution`。快照身份带 UUID、SHA-256、格式、adapter/index 版本和补充哈希；离线 `current_game_state=not_checked`。

| 字段 | 含义 |
|---|---|
| summary.result_status | `complete` 从头完整返回；`truncated` 有分页或遍历停止；`page` 仅为末页；`error` 查询失败 |
| summary.scope | `response` 或 `export`；导出回执的计数指向文件内容 |
| pagination | `matched` 已计算匹配数、`returned` 返回数、`next_cursor` 续页 |
| coverage | 与本次问题相关的采集域、未解释规则数量及缺口 |
| execution | 计算是否结束、结果是否截断、限制和停止位置 |

`overview` 展示完整采集能力；普通事实查询只报告相关域，不构建语义索引。精确对象查询按该对象的状态报告，不受其他无关对象的读取失败影响。读取配方详情会解释目标规则；关联查询报告相关规则域的语义缺口。关系覆盖的分母是相关规则域，不承诺自然语言类别全集。没有创建的语义索引不会被 overview 声称为已完成分析。

显示名默认选择有效视图与采集时界面语言；`--name-view default|effective`、`--lang` 可覆盖。v2 的 language 是实际译文语言，requested_language 是请求语言，fallback 包括游戏内部逐键回退，source / contributions 保留来源和覆盖链。旧 v1 仅映射为有效视图，保留旧 language 字段，resolved_language 与逐键 fallback 为 null。无文本时返回对象 ID 与 available=false。find 默认搜索两视图，match.names 说明命中来源；show.names 返回全部译名。

`error:{code,message}` 表示查询失败。账本失败单独以 `recording:{status:'failed',message}` 回报，已完成的查询结果仍可使用。

## 命令

| 命令 | 参数和行为 |
|---|---|
| overview | 环境、数量、type/serializer 分布、采集诊断、adapter 清单；不预建索引 |
| find | `--kind --id --text --mod --tag --registry --type --property key=JSON --parameter key=JSON --component ID --has selector --where selector=JSON --lang` |
| show | `--kind --id`，ID 可逗号分隔；返回完整表达、观测、绑定、资源来源和目标投影；`--projection none` 只读事实 |
| inspect | `--kind item --id`，kind 默认 item；对象详情、标签、来源和用途概览；`--detail full` 展开完整规则 |
| sources / uses | kind 默认 item；返回已解释关系、展示候选及待阅读规则，附表达、命中证据和参数；`--detail full` 附完整 show |
| compare | kind 默认 item，至少两个逗号分隔的 ID；对象、属性差异、共同已解释用途和各自用途概览，pairwise 附同槽位、待核对条件、独有用途及属性差异；`--detail full` 展开 |
| similar | `--id <物品ID>` 或 `--text <描述>`；`--retrieval auto|hybrid|lexical|structural --profile balanced|name|function|properties --candidate-limit`，支持物品范围筛选 |
| duplicates | `--mod --tag --component` 等范围筛选；`--max-pairs`；按已验证同槽位／有实质内容的默认组件桶生成比较组 |
| tree | `--kind --id --direction upstream|downstream --max-depth --max-nodes --max-fanout --time-ms`，kind 默认 item |
| semantic-index | 按范围预建物品向量缓存；`--semantic-config <配置>` |
| references | `--kind --id --registry --direction in|out --level interpreted|display_candidate|raw_reference|all --detail summary|full|sources` |
| facets | `--facet mod|tag|type`；保留其他筛选，排除自身维度的精确筛选 |
| set | `--operation union|difference --left <筛选JSON> --right <筛选JSON>` |
| trace | `--kind --id --policy production-impact --max-depth --max-nodes --max-fanout --time-ms` |
| diff | `--before <A> --after <B> --kind --id`；`--detail summary` 按对象归并变化并给出字段位置；默认保留分层完整变化 |
| batch | `--input <JSON文件>`；共享同一个 Snapshot/Query，最多 1000 条请求 |

kind 包含 item、block、fluid、entity、recipe、loot_table、loot_modifier、data_map、[worldgen kinds](snapshot-contract.md#worldgen-定义与有效设置) 和 tag。tag 身份必须带 registry。references 还支持 `reference`，用于按字面 ID 召回。

### 字段筛选与详情

`--property` 匹配对象 attributes 的顶层属性，`--parameter` 匹配按需解释的配方参数。`--component` 匹配已读取默认组件中的键。

观测 selector 使用 `观测pointer#内部JSON Pointer`，字段名按 RFC 6901 转义。例如：

```text
find --kind item --component minecraft:food
find --kind item --where /default_components#/minecraft:food/nutrition=6
find --kind item --has /default_components#/minecraft:food
show --kind item --id minecraft:bread --observation /default_components --pointer /minecraft:food
show --kind recipe --id minecraft:bread --pointer /result
```

省略 `--observation` 时 show 的 pointer 下钻 runtime codec。找不到字段返回 `FIELD_NOT_FOUND`。`--fields id,display_name.text` 选择输出字段，输出键保留请求的完整点路径；其他字段保留在完整详情入口。该选项也适用于导出。

inspect/compare 的关系概览返回完整计数、分类数、最多十条 preview 及进一步查询参数；preview_truncated 只描述预览。需要完整规则列表时执行对应 sources/uses，或用 --detail full 配合 --export。

### 关联与候选

证据通常为 source=规则，target=引用对象。`references in` 查谁引用目标，`out` 查来源对象引用什么；input/output/loot/container 等 role 区分含义。默认 summary 按来源聚合，full 返回每条证据，sources 附该来源完整详情。

`--id A,B` 返回去重证据并集。物品、方块、流体等对象还通过对应注册表的最终 tag 成员关系召回规则；合成候选保留 `via` 标签路径。原文引用经标签展开后仍是 `raw_reference`，不提升为已解释关系。

`sources` 保留 output/loot 及未判明方向的规则，`uses` 保留 input/catalyst/container 及未判明方向的规则。能够解释对应方向且只存在相反用途时排除该规则；其余候选标为 `needs_reading`，附表达供 Agent 判断。战利品来源附直接 block/entity 绑定和引用它的 GLM。条件仍是表达，来源入口不执行掉落或求解可制作性。

show 的 `bindings` 来自事实库；resolved 表示目标在清单中存在。`sources` 字段给出已取得的资源来源。tag 详情保存多数据包贡献及顺序，最终成员仍以运行时成员表为准。

Data Map 的 codec 根对象以注册对象 ID 为键，引用扫描保留键位置 `/ID/@key`。普通 item/block/entity/fluid 的组件及其他观测也进入原文引用索引。sources/uses 默认只附命中的 Data Map 条目，标记 scope=matching_entries；完整 map 用 show 或 --detail full 读取。

trace 按已解释 input/catalyst/predicate → recipe → output 扩张，每次仅按需取当前节点的邻接证据。默认深度 4、节点 1000、扇出 100、遍历时间 1000ms。索引准备不计入遍历时间预算。tag 候选不进入精确追踪。

### 相近、重复与关系树

similar 将名称／ID 词法、API 描述向量、名称向量和槽位／标签证据按排名融合。每通道默认保留 candidate-limit=200 项，已配置重排器的文本查询再经 API 重排。完整 ID 或任一译名的精确匹配优先，exact_name_match 标明身份命中；matches 保留各通道依据和分数。

配置嵌入后 auto 和 hybrid 都使用 API，重排可选。`profile=name` 用于名称与形态，function 用于来源用途，properties 用于属性，balanced 合并各视角。缺少配置时 auto 回退到本地词法召回，按 ID 查询还结合结构证据；discovery 与 coverage 会报告 semantic_fallback 和配置提示。未配置嵌入时，显式 hybrid 返回 SEMANTIC_UNAVAILABLE；显式 lexical 和 structural 用于事实对照，后者须指定 ID。API 配置发现顺序与服务协议见[语义检索 API](../tools/semantic/README.md)。

重排正文包括对象身份、标签、自身属性、生产工序和三个向量选出的上下文段落。长文按服务字节预算分段，完整候选在同一请求中评分；工具按融合名次和精确身份选择服务预算可容纳的候选。`score_kind=api_relevance`，`reranker.selected_candidates/omitted_candidates` 与 execution.limits 报告实际取舍。

模型身份、维数与 backend 在 discovery.model 回显，嵌入 revision_kind 为 cache_epoch_with_space_anchors，重排为 cache_epoch。query/document 向量按角色隔离；明显空间漂移返回 EMBEDDING_SPACE_CHANGED，按新 revision 重建。完整有序候选批次是重排缓存单位，默认有效期 24 小时。

`inference.embedding` 汇总嵌入耗时、请求数、费用和每次 document/query 操作，operations 中 generated/reused 按去重正文计数，call_ids 对应账本。`inference.rerank` 记录请求／重试、token、服务 request_id、缓存命中和估算费用。失败仍附已发生计量，缺用量／单价时费用为未知；热缓存为零请求。动态计量不参与 result_identity 与游标身份。

相近项 comparison 与 compare.pairwise 共用计算：shared_slots 要求同一配方、槽位、角色、数量／单位且条件均可确认；同配方不同槽位放 shared_recipes，组件条件待核对时放 conditional_shared_slots。默认裁剪证据预览并给出 details_query，`--detail full` 展开。score 用于相关性排序，替代关系由具体槽位支持。

“同类多形态重叠”通过名称语义召回后，分别整理直接同类、包装／放置形式和相邻类别，保留不同 ID；[苹果酱用例](../.agents/skills/modpack-rag-query/references/content-overlap.md)给出完整查询与判定口径。

duplicates 遍历同槽位与相同默认组件的倒排桶，默认最多 10000 对。普通堆叠数、稀有度、修复成本和递归空组件不构成属性重复依据。每对返回 review_pair、reasons 和完整差异入口；它列出值得审阅的候选。max_pairs 截断附缩小范围／增加预算提示。

tree 返回节点和 links 构成的图，保留多父路径与循环分组。上游是物品→生产规则→原料，下游相反；也保留 block/entity 与 loot_table 的实际绑定。recipe 节点带全体输入槽和原料表达，tag 的具体成员用于导航，原表达表达备选／交集／差集。战利品分支、条件和函数保留在证据及规则中。深度单位为一条图边，默认深度 4、节点 250、扇出 100、遍历 5000ms；索引准备不计入遍历预算。停止节点附 frontier 和 continue_with，语义缺口仍由 coverage 报告。

### 批量

```json
[
  {"command":"find","options":{"kind":"item","component":"minecraft:food","limit":20,"bytes":262144}},
  {"command":"show","options":{"kind":"recipe","id":"minecraft:bread"}}
]
```

数量选项 limit、bytes、max-depth、max-nodes、max-fanout、time-ms、candidate-limit、max-pairs 接受 JSON 数字或字符串，沿用对应命令的整数范围；其他选项使用字符串。错误指出从 1 开始的请求序号、命令与参数，例如 `Batch request 2 (find): options.limit expects a number or numeric string; received array`。子请求的快照或导出选项会提示移到外层；JSON 语法错误会指出输入文件。

每项返回独立响应与分页。子请求共享父请求的快照、语言、缓存和模型配置；不接受 use/diff/batch 或独立快照、导出路径。任何无效子请求令本批查询失败；已有计算不会修改事实库。子请求截断会在顶层停止信息中标出，顶层本身也可分页。`batch --input requests.json --export results.json` 导出本批响应；需要完整子查询结果时，还需在各子请求设置足够的 limit/bytes 或续取其游标。

## 预算与记录

`--limit` 默认 50（1..10000）；`--bytes` 默认 65536（2048..16777216），包含 JSON 包装。游标绑定具体快照、补充、条件和 adapter/index 版本。只返回完整条目，单条超限时返回同位置游标与扩大预算/导出建议。

`--export <新文件>` 导出全部计算结果，stdout 返回回执；不能补完因遍历预算停止的追踪。diff 分开比较对象、表达、观测、绑定、投影、tag 成员和覆盖；采集时间等元数据单列。比较数组保留顺序。

CLI 自动记录实际参数、快照、摘要、响应文件及哈希，有导出时记录导出路径和哈希。直接内核调用不自动留账。账本不可写时结果继续返回并附 recording 失败；正式验收可检查该字段并判定记录要求未满足。

稳定错误码包括 `INVALID_ARGUMENT`、`SNAPSHOT_NOT_FOUND`、`UNSUPPORTED_FORMAT`、`INVALID_SNAPSHOT`、`HASH_MISMATCH`、`CURSOR_MISMATCH`、`INVALID_CURSOR`、`INVALID_SUPPLEMENT`、`CACHE_FAILED`、`FIELD_NOT_FOUND`、`SEMANTIC_UNAVAILABLE`、`SEMANTIC_INVALID_VECTOR`、`SEMANTIC_INVALID_SCORE`、`IO_ERROR`。未知 serializer 保留完整表达，查询成功。
