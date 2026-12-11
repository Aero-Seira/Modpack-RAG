# 查询参考

以下命令接在 `node <skill-dir>/scripts/query.mjs` 后。工作区先用 `use --snapshot <路径>` 绑定一次；显式 `--snapshot` 可用于临时检查。工具的 `docs/query-contract.md` 是完整接口定义。

## 按问题查询

```text
find --kind item --text 面团
similar --text 用于烘焙的谷物粉末
similar --id create:wheat_flour
duplicates --mod create
tree --id create:brass_ingot --direction upstream --max-depth 4
inspect --id minecraft:iron_ingot
sources --id minecraft:iron_ingot
uses --id minecraft:iron_ingot
compare --id <物品A>,<物品B>
show --kind recipe --id <完整配方ID>
show --kind tag --registry minecraft:item --id c:foods
```

sources/uses 附带规则表达、命中位置和参数，优先直接阅读。未解释方向的规则标记 needs_reading；经 tag 召回的原文线索保留 via。表达足以支撑结论时可以据此判断，并说明依据。similar 和 compare 的 shared_slots 已核对同一输入槽及可判明条件；conditional_shared_slots 单列待核对条件。同配方不同槽位仅列为共同配方。按 details_query 可一次取得完整比较。

战利品来源附直接绑定及引用它的 GLM。需要继续追查时读取相关 loot_table/loot_modifier，核对条件和子表字段；`/random_sequence` 自引用不是外部调用。Data Map 默认只附命中的条目，完整映射用 show 读取。

底层证据查询：

```text
references --kind item --id <ID> --detail full
references --kind recipe --id <ID> --direction out --detail full
references --kind item --id <ID1>,<ID2> --detail sources
```

in 查谁引用对象，out 查对象引用什么。level 可为 interpreted、display_candidate、raw_reference 或 all；默认 all。未知规则的完整 ID、type、serializer 与表达都可读取，无需先写适配器。

## 相近检索与关系树

similar 使用 `--retrieval auto|hybrid|lexical|structural`；auto 有配置时调用 API 嵌入与可选文本重排，缺少配置时使用本地词法及可用结构证据；显式 hybrid 需要 API 配置。`--profile name|function|properties|balanced` 选择视角。配置在工作区 `.modpack-rag/semantic.json`，也可把 `--semantic-config` 放在 batch 外层。名称搜索同时涵盖默认和有效译名，show.names 可定位来源。

工具处理 API 分段、候选预算、重试、缓存与费用。`inference.embedding`、`inference.rerank` 汇总计量，selected_candidates/omitted_candidates 标明服务候选范围；评分用于当前候选批次排序。配置可放整合包工作区，也可复用工具安装目录的 `.modpack-rag/semantic.json`。

查同类多译名、多形态物品时使用 `similar --text "苹果酱及其各种形式" --profile name`，按[典型用例](content-overlap.md)核对包装转换和相邻类别。完全同名问题通过 find 全量导出按完整文本分组；duplicates 提供结构重复候选。

duplicates 返回 review_pair 与原因，适合先建立审阅范围；`--max-pairs` 控制预算。tree 直接附规则和证据，输入槽之间为共同要求，槽内保留原料表达，保留循环和汇合路径。需要继续时使用 frontier.continue_with，并按停止原因提高相应预算。

similar 的候选限制与响应分页分别报告；`--export` 导出已计算候选，扩大召回需调整 candidate-limit 或范围。排序分数用于召回，具体可替代性以共享槽位和条件为依据。

## 组件、观测与字段

```text
find --kind item --component minecraft:food
find --kind item --where /default_components#/minecraft:food/nutrition=6
find --kind item --has /default_components#/minecraft:food
show --kind item --id minecraft:bread --observation /default_components --pointer /minecraft:food
show --kind item --id minecraft:coal --observation /fuel --pointer /minecraft:smelting
show --kind recipe --id minecraft:bread --pointer /result
find --kind item --tag c:foods --fields id,display_name.text
```

`--property key=JSON` 查询 attributes 顶层属性；`--parameter key=JSON` 查询已解释参数。观测 selector 是 `观测pointer#内部JSON Pointer`，字段名中的 `/`、`~` 按 JSON Pointer 转义。无 observation 参数的 show pointer 读取 runtime codec。

## 集合与批量

```text
set --operation union --left '{"kind":"item","component":"minecraft:food"}' --right '{"kind":"item","tag":"c:drinks"}'
batch --input <请求JSON文件>
```

批量文件示例：

```json
[
  {"command":"find","options":{"kind":"item","text":"铁锭","limit":20}},
  {"command":"sources","options":{"id":"minecraft:iron_ingot","limit":100,"bytes":262144}}
]
```

数量参数可直接写 JSON 数字，也兼容字符串。子请求共享同一快照与缓存，每项保留独立分页；快照、导出等公共参数放在外层命令，例如 `batch --input requests.json --export results.json`。外层导出不会取消子请求分页，需要完整关系集时在对应子请求提高 limit/bytes。错误会指出从 1 开始的请求序号、命令和具体问题，修正请求文件后仍可批量执行。需要大量查询时优先 batch。JSON 参数需作为单个进程参数传入，路径含空格时加引号。

## 结果与修改比较

默认最多 50 条、64 KiB；看 summary 判断本次是否完整，有游标时续页，或 `--export <新文件>` 导出完整计算结果。先创建输出父目录，导出回执指向文件内容。`--fields` 可缩小输出；账本自动记录，通常无需指定 journal。

```text
trace --kind item --id minecraft:wheat --max-depth 3
diff --before <A> --after <B> --detail summary
```

trace 沿已解释输入→配方→产物扩张，A+B→C 不把 B 当作 A 的产物，也不求解可制作性。diff summary 按对象归并字段变化；需要完整表达时去掉 summary。数组顺序保留，已核实的集合字段可另做成员等价分析。

CLI 无法表达的特定组合条件，可对同一固定快照补充只读 SQL，并记录查询与身份。表定义见工具的 `docs/snapshot-contract.md`。普通组件、观测、批量和来源问题优先使用以上入口。

嵌入 API 负责完整分段、批次与部分失败续算，查询和文档向量按角色隔离；EMBEDDING_SPACE_CHANGED 表示参考向量已明显变化，需使用新的模型配置 revision 并执行 semantic-index 重建。工具保留旧空间，调用 Agent 无需自行合并向量或核对维数。
