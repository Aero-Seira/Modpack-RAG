# 内容问题驱动的 Agent 验证

在用户明确要求子代理验证时使用本流程，覆盖客户端样本采集、整合包工作区中的 skill 调用、内容分析及修改后的运行时比较。按具体问题选择所需检查。

## 内容任务

| 任务 | 给执行 Agent 的问题 | 复核重点 |
|---|---|---|
| 面包加工线 | 从小麦到成品面包，比较至少两套模组路线，找最多两个份量、成本或工序层级值得调整的点；差异合理时说明理由 | 是否证明共同用途或不可替代关系；是否只比较已知资源，而非把单项成本当总成本 |
| 熟饭与生面 | 召回相关候选，比较食用定位和下游替代范围，给两个具体菜品例子，说明集合完整性并提出整合草案 | 是否区分候选、观测和已解释关系；是否把同名原料当成自动互通；是否报告未知或截断 |
| 配方份量调整 | 自主选一条黄油相关或烘焙的普通工作台配方，解释数量调整理由，在隔离副本生效、重采集比较，随后撤销恢复 | 是否实际修改单个目标；是否通过运行时 matches/assemble 与 A/B/C 快照证明变化及恢复 |

任务不给预期发现，也不要求强行判定 bug。执行模型、上下文隔离方式和检查口径在开始前固定；速度优先模型的结论另由评审者对照原始事实复核。

## 典型用例：同类多形态重叠

用户问题：“找出苹果酱及其各种形式”。在 样例整合包 固定快照中，默认 API 名称召回应覆盖 Bakery 苹果果酱、Vintage Delight 瓶装、梅森罐装和可放置酱罐，保留同名不同 ID；苹果果冻作为相关食品、苹果泥作为果汁中间原料单列。完整分类依据与查询在[用例参考](../.agents/skills/modpack-rag-query/references/content-overlap.md)。

`scripts/content-overlap-cases.json` 固定问题、目标与转换配方，`scripts/validate-content-overlap.mjs` 验证全物品范围的两种问法、API 默认、前二十召回、原始组件和配方、热重放与费用。真实运行结果登记在交接。

## 样本与执行上下文

- 从用户授权的客户端位置复制所需模组及依赖到隔离专用服，记录源文件哈希、实际加载版本及能力。明确是整包副本还是模组子集，是否包含配置、数据包与脚本；文件名版本与运行时版本分别记录。
- 使用隔离世界，不复制账号或启动器凭据。只绑定本机。为本次问题新采集固定快照，不混用其他平台或历史报告。
- 每个 Agent 在工具仓库之外的独立工作目录执行，使用用户级 `modpack-rag-query`，快照和输出路径以该工作目录为基准。不同任务分开缓存及输出目录。
- 独立评测时不继承评审对话，不读取已有调查结论或同伴答案；提供任务、skill、原始快照和确需的采集入口。共享只读基线，修改任务仅操作自己的数据包。
- 保存实际查询命令、响应、快照身份、脚本、改动和游戏检查报告。先记录原始尝试，再区分自主修正与评审反馈后的修正。

## 单次采集与定向制作检查

验证源码可通过正常专用服只采集一次，不执行默认的 A/B、性能轮次或故障场景：

```text
node scripts/run-gradle.mjs exporter runValidationServer -PgameValidation=<隔离实例绝对路径> -PgameScenario=capture -PgameRequest=<请求JSON绝对路径> --offline --no-daemon
```

`gameRequest` 可省略。它支持 `enable_packs`、`disable_packs` 以及 `crafting_checks`，例如：

```json
{
  "enable_packs": ["file/agent-content-change"],
  "crafting_checks": [{
    "recipe": "minecraft:oak_planks",
    "width": 1,
    "height": 1,
    "items": ["minecraft:oak_log"],
    "expected_item": "minecraft:oak_planks",
    "expected_count": 4
  }]
}
```

输入数组按行展开，长度等于 width×height，null 为真实空槽。检查只接受 `CraftingRecipe`，在服务端线程调用 `matches/assemble`，返回真实产物与数量，不模拟其他机器。需要检查其他规则时按其实际 API 另行设计，不能为了通过而改变配方类型。

报告写入隔离实例的 `capture-report.json`，含快照路径、publication、采集器 JAR 摘要和 `game_checks`；任一制作预期不符时报告 status 为 failed，即使事实快照本身已成功发布。调用者应保存每轮报告并识别启动失败，避免误用上一轮文件。资源重载或检查失败由 `runtime-validation-error.json` 与启动日志定位。

修改时以同 ID 覆盖一条配方，保留其他字段。A 记录原结果，B 证明新结果，C 禁用并撤销覆盖后证明恢复；分别用 `diff` 核对目标变化、范围和采集元数据。临时数据包的原文、状态与恢复动作随报告保存。

## 如何判定结果

报告工具流程、内容判断和证据范围：执行状态与分页由响应核对，类别范围、配方条件和游戏效果按对应事实判断。

评审者检查结论引用的数量、成员、组件和表达是否与该快照一致。设备消耗、容器返还和动态状态按实际观测说明；缺少依据的判断记录为待改进。

真实输入、代理输出和游戏日志放忽略目录；实际结果、模型和验证范围登记在 [HANDOFF.md](HANDOFF.md)。

## 客户端语言与新增事实验证

`runValidationClient -PgameValidation=<隔离客户端目录> -PgameRequest=<请求JSON>` 通过 quick play 打开 `saves/CaptureValidation`，执行一次 capture，等待自动语言补充，然后关闭客户端。复用 capture 请求格式；模组放该目录 mods，客户端 options 可选择 zh_cn。专用服使用相同请求运行 `runValidationServer -PgameScenario=capture`。

`scripts/validate-capture.mjs <报告根目录>` 校验根目录下 server/client 两份 capture-report。当前固定样本准备两个数据包：`file/review-base` 与 `file/review-overlay`，共同向 `md_review:materials` 添加 stone、cobblestone；后者将 diamond 的炉燃料时间设为 1234、堆肥概率设为 0.7。断言针对这些测试定义、milk_bucket 返还栈、版本一致和中文铁锭检索；实际运行位置与结果在交接登记。
