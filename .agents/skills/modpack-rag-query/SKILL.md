---
name: modpack-rag-query
description: "查询 Minecraft 整合包运行时快照，使用 API 语义召回查找同类与多形态物品，分析配方、来源用途、关系树和快照差异。"
---

# 分析整合包快照

工具负责事实检索、API 语义召回、关系整理、分页与记录；Agent 解释内容定位和取舍。

## 入口与快照

保持整合包工作目录，通过本 skill 的启动脚本查询：

```text
node <skill-dir>/scripts/query.mjs similar --text "苹果酱及其各种形式" --profile name
node <skill-dir>/scripts/query.mjs sources --id <物品ID>
node <skill-dir>/scripts/query.mjs show --kind recipe --id <完整配方ID>
```

首次使用 `use --snapshot <路径>` 绑定；当前目录有 `modpack-rag/latest.json` 时自动绑定。用户要求最新快照时，检查实例 latest 与现有绑定，选取最近成功发布并固定 UUID／哈希。单次 `--snapshot` 可覆盖绑定。

`--print-tool-root` 返回工具位置。API 配置按显式参数、环境变量、整合包工作区、工具安装目录依次发现；设置方法见工具的 `tools/semantic/README.md`。similar 默认使用 auto：未配置时按文本走词法召回，按 ID 结合结构证据；已配置时使用 OpenAI 兼容或百炼嵌入，文本重排可选，批次、缓存、重试与计量由工具处理。

## 按问题查询

| 问题 | 入口 |
|---|---|
| 按描述找物品 | `similar --text <描述>` |
| 同类多译名、多形态 | `similar --text <类别及各种形式> --profile name`；见[典型用例](references/content-overlap.md) |
| 中文译名完全重复 | `find --kind item --lang zh_cn --name-view effective --export <文件>`，按完整显示文本分组并保留不同 ID |
| 结构重复候选 | `duplicates --mod <模组>`；按共同槽位／组件生成物品对 |
| 找相近物品 | `similar --id <ID>` |
| 找对象／读详情 | `find --kind item --text <名称>`、`show --kind <类型> --id <ID>` |
| 来源／用途 | `sources --id <ID>`、`uses --id <ID>` |
| 对象全貌／两两比较 | `inspect --id <ID>`、`compare --id <ID1>,<ID2>` |
| 关系树 | `tree --id <ID> --direction upstream|downstream` |
| 快照变化 | `diff --before <A> --after <B> --detail summary` |
| 多项调查 | `batch --input <请求JSON>` |

批量、筛选、字段与导出见[查询参考](references/query-recipes.md)。类别全集见[类别召回](references/semantic-recall.md)，加工与替代关系见[内容审阅](references/content-review.md)，世界生成见[世界生成参考](references/worldgen.md)。

## 使用证据

- 以完整物品 ID 保持身份，名称同时读取默认／有效视图；`--name-view` 选择展示。旧补充缺少默认译名时，报告已有有效名称。
- `sources` / `uses` 附完整规则表达、type、serializer、命中位置和 tag 路径。标记 needs_reading 时直接阅读表达，按实际角色判断输入或产物。
- 同类审阅按直接同类、包装／放置形式、相关类别分组；用组件、转换配方和共同槽位解释差异。确定范围后完成回答，按问题需要展开关系。
- `summary`、`pagination`、`execution` 分别核对计数、续页和遍历停止；全集任务续取或导出全部候选。缺少译名的物品单列。
- 回答给出发现、完整 ID、关键证据和快照。实际未知部分紧贴对应结论说明；内容调整建议标为草案，已授权实施时完成改动与验证。
