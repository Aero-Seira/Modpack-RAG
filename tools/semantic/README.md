# 语义检索 API

语义召回支持 OpenAI 兼容嵌入接口和百炼。百炼默认使用 `qwen3.7-text-embedding`（1024 维）与 `qwen3.7-text-rerank`。词法、向量和结构候选在本地融合，文本编码与重排通过 Node 原生 HTTP 直连接口完成。事实库、索引和查询账本保存在本机。

## 一次配置

OpenAI 使用 `OPENAI_API_KEY`，默认模型为 `text-embedding-3-small`（1536 维）。在工具目录执行：

```sh
node tools/semantic/setup-api.mjs --provider openai --output .modpack-rag/semantic.json
```

OpenAI 默认只配置嵌入。兼容网关可用 `--base-url`、`--embedding-model` 和 `--dimensions` 指定服务。请求发送到 `/v1/embeddings`，正文包含 model、input 和 dimensions；配置 `send_dimensions: false` 可省略 dimensions。可用 `--rerank-base-url`、`--rerank-model`、`--rerank-protocol rerank-v1` 接入独立重排服务，默认路径为 `/v1/rerank`，可用 `--rerank-path` 修改。新配置中的跨域重排服务使用独立的 `RERANK_API_KEY`。任一提供方均可指定 `--no-rerank`。

百炼配置示例如下，密钥保存在私密文件，或设置 `DASHSCOPE_API_KEY`：

```sh
node tools/semantic/setup-api.mjs --provider dashscope \
  --output .modpack-rag/semantic.json \
  --base-url https://<百炼控制台提供的域名> \
  --key-file <密钥文件绝对路径> \
  --embedding-pricing <嵌入价格JSON> \
  --rerank-pricing <重排价格JSON>
```

省略 base-url 时使用百炼北京公共地址。配置只记录密钥文件路径／环境变量名，环境变量非空时优先。价格文件可稍后补入；缺少价格时查询仍可执行，费用显示未知。两项价格分别按模型和地域填写：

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

配置发现顺序：`--semantic-config` → `MODPACK_RAG_SEMANTIC_CONFIG` → 指定工作区或当前目录 `.modpack-rag/semantic.json` → 已绑定工作区配置 → 工具安装目录配置。整合包可覆盖共享配置；配置发现不要求先绑定快照。

旧配置可用 `--from <原配置> --output <新配置>` 提取两项 API 设置，保留模型身份、指令、凭据引用和缓存代次。检查新配置后替换原文件。配置器保留已有文件，输出路径须未使用。

## 查询

```text
node tools/scripts/agent-query.mjs use --snapshot <快照或latest.json>
node tools/scripts/agent-query.mjs similar --text '苹果酱及其各种形式' --profile name
node tools/scripts/agent-query.mjs similar --text '用于烘焙的谷物粉末'
node tools/scripts/agent-query.mjs semantic-index
```

`similar` 默认使用 auto，在有配置时使用 API 嵌入，配置重排器后对文本查询重排。首次请求构建所需描述向量；后续复用正文未变化的缓存。`profile=name` 用于译名与形态召回，balanced 合并属性与来源用途。`lexical`、`structural` 是显式事实对照模式。缺少配置时，auto 对文本使用词法召回，对 ID 结合词法与结构证据，响应给出配置入口。显式 hybrid 需要 API 配置。

## 请求与缓存

| 项目 | 嵌入 | 重排 |
|---|---|---|
| 百炼路径 | `/api/v1/services/embeddings/text-embedding/text-embedding` | `/api/v1/services/rerank/text-rerank/text-rerank` |
| 输入 | `input.texts`；parameters 中的 dimension、text_type、instruct | `input.query/documents`；parameters 中的 top_n、instruct |
| 默认预算 | 每批 20 行，并发 4；单段 64,000 字节，整批 96,000 字节 | 每次 500 段；单段 24,000 字节，查询与指令合计 4,000 字节 |
| 长文 | 按 Unicode 边界分段，归一化后按 UTF-8 字节数加权池化 | 每段保留物品身份，同批评分，取物品各段最高分 |
| 缓存单位 | 模型／worker／正文／query 或 document 角色 | 模型／worker／查询／完整有序候选批次 |
| 缓存数据 | api_vectors、embedding_spaces、embedding_calls | rerank_batches、inference_calls |

百炼 query 文本使用查询角色并附任务指令，底库使用 document 角色。向量返回后核对索引、数量、维数和有限非零值。每个文档批次带两条固定参考文本，查询前读取相同参考；与缓存的余弦相似度至少为 0.9999。发生 `EMBEDDING_SPACE_CHANGED` 时，使用新的 revision 重建向量库。单条损坏向量重算；参考记录损坏时重建该模型的向量。

重排候选按融合名次选取，精确 ID／译名优先；选中对象的全部分段进入同一请求。响应报告 selected_candidates、omitted_candidates 和实际预算停止原因。候选批次改变时重新评分，缓存默认有效期 24 小时。revision 表示缓存代次，服务模型身份由响应校验和空间参考共同跟踪。

429、500、502、503、504 及网络错误默认重试两次，每次请求超时 120 秒。已完成的嵌入批次保留，后续调用只补缺失文本；认证和参数错误直接返回。请求直连，完整错误与已发生计量随响应返回。

`inference.embedding` 和 `inference.rerank` 汇总耗时、请求数、token、估算费用与账本引用。费用包含参考文本、指令和可取得用量的重试；缺失用量或价格时标记不完整。热缓存为零次 API 请求。模型、维数、指令或 worker 改变会创建新的缓存身份。

## 验证与更换配置

API 协议由 validate-api-embedding、validate-api-rerank、validate-api-setup 三组脚本验证，随 synthetic 套件和干净安装运行。真实召回使用固定题目、明确目标及同一快照，记录排名、冷暖耗时和费用：

```text
node scripts/validate-semantic.mjs <采集报告> <API配置> <新目录> all
node scripts/validate-content-overlap.mjs --snapshot <样例整合包快照> --output <新目录>
```

同类多形态用例要求两个自然语言问题都在前 20 项召回全部四个目标、同名罐保留独立身份、转换配方成立；热重放排序相同且零请求。通用题组按分组目标 Recall@10 ≥80% 且不低于词法对照验收。实测结果在[交接](../../docs/HANDOFF.md)。
