# 内容问题驱动的 Agent 验证

用户明确要求子代理验证时，按问题选择客户端采集、整合包工作区的技能查询、内容分析或修改后的运行时比较。

## 内容任务

| 任务 | 给执行 Agent 的问题 | 复核重点 |
|---|---|---|
| 面包加工线 | 从小麦到成品面包，比较至少两套模组路线。提出最多两个值得调整的份量、成本或工序差异，或说明现有差异的理由。 | 用途是否重合，哪些环节不可替代，成本比较涵盖哪些已知资源 |
| 熟饭与生面 | 召回候选，比较食用定位和下游替代范围。用两个具体菜品举例，说明集合完整性并提出整合草案。 | 区分候选、观测与已解释关系，按实际配方核对同名原料的互通性，标明未知项与截断 |
| 配方份量调整 | 自选一条黄油相关或烘焙的普通工作台配方，说明调整理由。在隔离副本修改份量，重采集比较后撤销。 | 单一目标的变化与恢复是否同时有 `matches`、`assemble` 结果和 A/B/C 快照支持 |

开始前固定执行模型、上下文隔离方式和检查口径。速度优先模型的结论由评审者对照原始事实复核。

## 典型用例：同类多形态重叠

“找出苹果酱及其各种形式”在固定快照中有四个直接目标：Bakery 苹果果酱，以及 Vintage Delight 的瓶装、梅森罐装和可放置酱罐。同名但 ID 不同的罐分别保留。苹果果冻归为相关食品，苹果泥归为果汁中间原料。[分类依据与查询步骤](../.agents/skills/modpack-rag-query/references/content-overlap.md)

`scripts/content-overlap-cases.json` 固定问法、目标和转换配方。`scripts/validate-content-overlap.mjs` 在全物品范围用默认 API 验证两种问法的前二十召回，核对原始组件、转换配方及热重放，并记录费用。[实际运行结果](HANDOFF.md)

## 样本与执行上下文

- **隔离副本**：从授权的客户端位置复制模组及依赖，使用仅绑定本机的隔离专用服与独立世界。排除账号及启动器凭据，记录源文件哈希、文件名版本、实际加载版本与能力，同时注明整包/模组子集以及配置、数据包、脚本的复制范围。
- **工作目录**：每个 Agent 在工具仓库外使用独立工作目录，调用用户级 `modpack-rag-query`。为本题新采集固定快照，以工作目录解析快照及输出路径，各任务的缓存和输出分开。
- **独立上下文**：执行者接收任务、技能、原始快照和必要的采集入口。评审对话、已有调查结论与同伴答案不进入上下文。各任务共享只读基线，修改限于自己的数据包。
- **过程留痕**：保存实际命令、响应、快照身份、脚本、改动及游戏检查报告。分别标记原始尝试、自主修正和评审反馈后的修正。

## 单次采集与定向制作检查

在正常专用服以 `capture` 场景执行一次采集。`-PgameRequest` 可省略，需要切换数据包或检查制作结果时传入请求文件。

```sh
node scripts/run-gradle.mjs exporter runValidationServer \
  -PgameValidation="<隔离实例绝对路径>" -PgameScenario=capture \
  -PgameRequest="<请求JSON绝对路径>" --offline --no-daemon
```

请求支持 `enable_packs`、`disable_packs` 和 `crafting_checks`。以下示例启用数据包，并检查一块橡木原木能否制成四块橡木木板。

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

### 制作检查与报告

- `items` 按行展开，长度须为 `width × height`，用 `null` 表示空槽。
- 检查入口接受 `CraftingRecipe`。在服务端线程调用 `matches`，匹配后调用 `assemble`，将真实产物与数量同 `expected_item`、`expected_count` 对照。其他机器配方按其实际制作 API 单独验证。
- 隔离实例的 `capture-report.json` 保存 `snapshot`、`publication`、`collector_jar_sha256` 和 `game_checks`。任一制作预期不符，报告记 `status=failed`。事实快照的发布结果按 `publication` 核对。
- 每轮单独归档报告并核对本次启动结果。启动失败时检查启动日志，重载或检查异常另查 `runtime-validation-error.json`，避免误读上一轮报告。

### A/B/C 修改与恢复

1. **A · 基线**　采集原配方，并记录运行时制作结果。
2. **B · 修改**　用临时数据包以同一 ID 覆盖单条配方，仅调整目标数量。重载、采集并验证新制作结果。
3. **C · 恢复**　禁用并撤销覆盖，重新采集并验证原制作结果。用 `diff` 比较 A/B、B/C 及恢复后的基线，分别核对目标字段、变化范围和采集元数据。随报告保存数据包原文、启用状态与恢复动作。

## 如何判定结果

1. **查询范围**　按响应核对执行状态、分页和截断，结合同一快照中的数量、成员、组件与表达复核类别范围及配方条件。
2. **游戏效果**　设备消耗、容器返还、动态状态和制作结果按实际观测判断。缺少依据的结论标记为待验证。
3. **记录**　真实输入、代理输出及游戏日志存入忽略目录，实际结果、执行模型与验证范围登记在[交接记录](HANDOFF.md)。

## 客户端语言与新增事实验证

- **客户端采集**：将模组放入隔离客户端的 `mods/`，可在客户端选项中选择 `zh_cn`。运行 `runValidationClient -PgameValidation=<隔离客户端目录> -PgameRequest=<请求JSON>`。客户端通过快速游玩打开 `saves/CaptureValidation`，采集一次，等待自动语言补充后关闭。
- **服务端对照**：用同一请求运行 `runValidationServer -PgameScenario=capture`。将两端当轮的 `capture-report.json` 分别保存在报告根目录的 `client/` 和 `server/`。
- **固定样本**：`file/review-base` 与 `file/review-overlay` 依次向 `md_review:materials` 贡献 `minecraft:stone`、`minecraft:cobblestone`。后者将 `minecraft:diamond` 的炉燃料时间设为 1234、堆肥概率设为 0.7。
- **两端断言**：`scripts/validate-capture.mjs <报告根目录>` 检查两份报告均通过，核对燃料观测、两张 Data Map 的最终值、标签的贡献顺序和最终成员，并从 `minecraft:milk_bucket` 的完整返还栈读取 `minecraft:bucket`。该固定样本要求 `manifest` 的 `exporter_version` 为 `1.1.0`，且与 `timings.json` 一致。
- **查询断言**：服务端执行 `find --kind data_map`。客户端执行 `find --kind item --text 铁锭`，须命中 `minecraft:iron_ingot` 并返回 `supplement_sha256`。[实际采集位置与结果](HANDOFF.md)
