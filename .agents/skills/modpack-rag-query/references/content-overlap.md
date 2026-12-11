# 典型用例：同类物品的多译名、多形态重叠

英文名称：Same-category overlap across names and forms。简称“同类多形态重叠”。同一类内容可能以不同译名、模组来源、包装或放置形式存在，需按内容家族召回后核对身份与关系。

## 用户问题

“找出苹果酱及其各种形式。”

与“中文译名完全重复”不同，这个问题要同时找到“苹果果酱”“苹果酱瓶”等异名对象，以及两个完全同名的酱罐。召回以类别含义为入口，最终分组依据对象属性和配方。

## 查询方法

1. 固定所选快照，复现本例时先配置 API 嵌入与重排，再执行名称召回：`similar --text "苹果酱及其各种形式" --profile name`。
2. 用 `find --text` 的中文名称、英文名称和 ID 补查候选；例如“苹果酱”字面匹配会漏掉“苹果果酱”。
3. 对候选 ID 批量 show，读取双视图名称、语言键、实现类、食物组件和返还容器。
4. sources/uses 核对转换与共同用途；需要阅读的规则直接使用附带 codec。将直接同类、包装／放置形式和相关类别分开，保留每个 ID。

Top K 用于建立候选集。用户要求“所有”时，结合名称、标签和关系补齐集合并处理分页；响应同时报告所用范围和候选预算。

## 固定样例与预期

样例：样例整合包，快照 `4c57c6e8-ad7b-4f5a-a8e5-380cf3ca4775`，2026-11-15 21:31（北京时间）。下表为该快照的有效中文译名；其他快照按实际数据重查。

| 分组 | 名称 | 完整物品 ID | 核对依据 |
|---|---|---|---|
| 直接同类 | 苹果果酱 | `bakery:apple_jam` | BlockItem；bakery:jam 与 c:jams 标签 |
| 瓶装 | 苹果酱瓶 | `vintagedelight:apple_sauce_bottle` | 食物组件、玻璃瓶返还、c:jam_bottles |
| 梅森罐装 | 苹果酱罐 | `vintagedelight:apple_sauce_mason_jar` | MasonJarItem、食物组件、梅森罐返还 |
| 放置形式 | 苹果酱罐 | `vintagedelight:apple_sauce_jar` | 独立 BlockItem，堆叠 64 |
| 相关食品 | 苹果果冻 | `brewinandchewin:apple_jelly` | Apple Jelly、JamJarItem、独立烹饪配方 |
| 加工中间原料 | 苹果泥 | `vinery:apple_mash` | apple_mashing 产物，apple_fermenting 输入，产出苹果汁 |

两个“苹果酱罐”共用 `block.vintagedelight.apple_sauce_jar` 语言键，仍保留两个物品身份。梅森罐与瓶装的转换为：

- `vintagedelight:jam/apple_sauce_jar_deconstruct`：1 罐苹果酱 + 3 个玻璃瓶 → 3 瓶苹果酱。
- `vintagedelight:jam/apple_sauce_jar`：3 瓶苹果酱 + 1 个空梅森罐 → 1 罐苹果酱。

两种酱罐的同名体现形式重叠；苹果果冻与苹果泥保留关联分类，具体用途分别读取配方。多个对象通过同一输入槽等量替换时，再记录对应替代关系。

## 验证入口

工具的 `scripts/content-overlap-cases.json` 固定两种问法、四个直接目标、相关项与转换配方。执行：

```text
node <工具目录>/scripts/validate-content-overlap.mjs --snapshot <该快照> --output <新目录>
```

检查默认 API、全物品范围前二十目标召回、同名不同 ID、原始组件、1:3 配方转换和热重放。查询结果附模型、用量和费用；实际结果登记在工具 `docs/HANDOFF.md`。
