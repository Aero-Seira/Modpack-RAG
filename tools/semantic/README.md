# 语义检索 API

`similar` 在本地合并词法、向量和结构匹配结果。向量由 OpenAI 兼容服务或阿里云百炼生成，文本查询还可使用重排服务调整候选顺序。

## 配置

在工具目录运行下列命令。配置文件只记录密钥文件路径或环境变量名，读取密钥时优先使用非空环境变量。`--output` 须指向新文件。

### OpenAI 兼容服务

设置 `OPENAI_API_KEY` 后生成配置。默认模型为 `text-embedding-3-small`（1536 维）。

```sh
node tools/semantic/setup-api.mjs --provider openai --output .modpack-rag/semantic.json
```

用 `--base-url`、`--embedding-model` 和 `--dimensions` 指定兼容网关、模型和维数。接口路径为 `/v1/embeddings`，请求包含 `model`、`input` 和 `dimensions`。网关不接受维数参数时，在配置中设置 `send_dimensions: false`。

### 独立重排服务

生成配置时加上 `--rerank-base-url`、`--rerank-model` 和 `--rerank-protocol rerank-v1`。默认路径为 `/v1/rerank`，可用 `--rerank-path` 修改。新配置中，跨域重排服务使用独立的 `RERANK_API_KEY`。两个提供方均支持用 `--no-rerank` 只配置嵌入。

### 阿里云百炼

默认使用北京公共地址、`qwen3.7-text-embedding`（1024 维）和 `qwen3.7-text-rerank`。可设置 `DASHSCOPE_API_KEY`，也可用 `--key-file` 读取密钥。以下示例同时指定服务地址和价格文件：

```sh
node tools/semantic/setup-api.mjs --provider dashscope \
  --output .modpack-rag/semantic.json \
  --base-url 'https://<百炼控制台提供的域名>' \
  --key-file '<密钥文件绝对路径>' \
  --embedding-pricing '<嵌入价格JSON>' \
  --rerank-pricing '<重排价格JSON>'
```

### 价格文件

要估算费用，可分别为嵌入和重排提供价格 JSON。按实际模型和地域填写单价与来源：

```json
{
  "currency": "CNY",
  "unit": "total_tokens",
  "input_per_million": 0.5,
  "output_per_million": 0,
  "source": "所用模型与地域的价目来源",
  "checked_at": "2026-11-17"
}
```

### 配置查找顺序

1. 命令行参数 `--semantic-config`
2. 环境变量 `MODPACK_RAG_SEMANTIC_CONFIG`
3. 指定工作区或当前目录下的 `.modpack-rag/semantic.json`
4. 已绑定工作区的配置
5. 工具安装目录的共享配置

### 迁移已有配置

运行 `setup-api.mjs` 时指定 `--from <原配置> --output <新配置>`，可提取嵌入和重排设置，保留模型身份、指令、凭据引用和缓存代次。核对新文件后再替换原配置。

## 查询

```sh
node tools/scripts/agent-query.mjs use --snapshot '<快照或latest.json>'
node tools/scripts/agent-query.mjs similar --text '苹果酱及其各种形式' --profile name
node tools/scripts/agent-query.mjs similar --text '用于烘焙的谷物粉末'
node tools/scripts/agent-query.mjs semantic-index
```

- `--retrieval auto` 为默认模式。有 API 配置时使用嵌入，文本查询可再重排。无配置时按文本做词法匹配，按物品 ID 查询还会结合结构证据。
- `hybrid` 要求配置 API。`lexical` 用于词法匹配，`structural` 需要物品 ID，按结构关系查找候选。
- `--profile name` 适合查找不同译名和形态。`properties` 侧重属性，`function` 侧重用途，`balanced` 综合多个方面。

## 协议与缓存

| 项目 | 嵌入 | 重排 |
|---|---|---|
| 百炼路径 | `/api/v1/services/embeddings/text-embedding/text-embedding` | `/api/v1/services/rerank/text-rerank/text-rerank` |
| 百炼输入 | `input.texts`，以及 `parameters` 中的 `dimension`、`text_type`、`instruct` | `input.query`、`input.documents`，以及 `parameters` 中的 `top_n`、`instruct` |
| 默认预算 | 每批 20 行，并发 4，单段 64,000 字节，整批 96,000 字节 | 每次最多 500 段，单段 24,000 字节，查询与指令合计 4,000 字节 |
| 长文本 | 按 Unicode 边界分段，将归一化向量按 UTF-8 字节数加权合并 | 每段保留物品身份，取同一物品各段的最高分 |
| 缓存单位 | 模型、worker、正文及 `query` 或 `document` 角色 | 模型、worker、查询和完整有序候选批次 |
| 缓存表 | `api_vectors`、`embedding_spaces`、`embedding_calls` | `rerank_batches`、`inference_calls` |

- **向量校验**：百炼查询使用 `query` 角色并附任务指令，底库使用 `document`。返回时核对索引、数量、维数、数值有限性及非零范数。每个文档批次附两条固定参考文本，查询前也核对参考向量，余弦相似度须达到 0.9999。遇到 `EMBEDDING_SPACE_CHANGED` 时换用新的 `revision` 重建向量库。
- **重排范围**：按融合排名选取候选，精确匹配的 ID 和译名优先。同一候选的所有分段放在同一请求中评分。响应列出 `selected_candidates`、`omitted_candidates` 和达到的预算限制。
- **超时与重试**：单次请求超时为 120 秒。网络错误和 HTTP `429` 默认最多重试两次。嵌入请求还会重试所有 `5xx` 响应，重排请求会重试 `500`、`502`、`503`、`504`。认证和参数错误直接返回。已完成的嵌入批次可复用。
- **缓存与计量**：模型、维数、指令或 worker 变化时使用新缓存。单条向量损坏时单独重算，参考记录损坏时重建该模型的向量。重排批次改变时重新评分，默认有效期为 24 小时。`inference.embedding` 和 `inference.rerank` 分别记录耗时、请求数、token 用量、估算费用及账本引用，计入参考文本、指令和有用量记录的重试。

## 验证

合成套件覆盖嵌入、重排和配置协议。以下命令在仓库根目录运行，使用固定题目和同一快照核对召回排名、冷暖耗时与费用。[验收标准](../../docs/acceptance.md) · [实测结果](../../docs/HANDOFF.md)

```sh
node scripts/validate-semantic.mjs '<采集报告>' '<API配置>' '<新目录>' all
node scripts/validate-content-overlap.mjs --snapshot '<样例整合包快照>' --output '<新目录>'
```
