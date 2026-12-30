---
metadata:
  change-policy: >-
    Keep Markdown changes in a separate documentation-only pull request for review and approval.
---

# 本地网关与常见 OpenAI 兼容代理实测

> 本文记录优化前的历史版本。当前行为和 50 + 50 轮对照请查阅[优化报告](CACHE-OPTIMIZATION.md)。

2026-12-26 · macOS · 本地网关、LiteLLM 1.115.1、CLIProxyAPI v8 源码快照、New API 转换库

**接入时优先选原生 Responses，普通 Chat 客户端用 Chat Completions。** 三套运行中的测试网关都能交付基本对话、流、模型列表、工具调用和压缩对象。需要单独验收的地方是协议转换后的字段、流中错误、会话续传与缓存。支持同一个 URL 不能保证这些行为一致。

## 证据范围

| 层次 | 运行内容 | 如何解读 |
| --- | --- | --- |
| 真实上游 | 固定端口本地网关，gpt-6.3-astra、low，50 次缓存实验，另做真实参数探测及 Python SDK 验证 | 这些结果只代表本机、本模型、本次时间窗口 |
| 本地互操作 | 3 个独立网关 × 35 个用例，另做 2 组配置对照 × 35，共 175 条 HTTP 记录 | 模拟上游接收请求，核对实际字段、返回对象和 SSE。故意注入 400、401、429、缺少终态的 EOF。不是 175 个成功推理请求 |
| WebSocket | 3 个本机网关各两轮，检查第二次上游请求中有无原文和上一响应 ID | 模拟服务只检验传输和载荷，不评判语义记忆 |
| 代码与回归 | 本项目 39/39。New API 选跑 47 个顶层用例，全部通过 | New API 只测转换库，未部署其完整服务。Bifrost 仅查文档 |

跨代理使用空白测试目录、虚构凭证和回环模拟服务。其他网关没有收到本机 Codex 登录态、本地正式 Key 或用户对话。LiteLLM 使用 openai/ 提供商，CLIProxyAPI 使用 openai-compatibility，关闭额外重试。基线模型名 gpt-4o 仅供路由；本项目用可控测试目录与注入的 HTTP 上游，未用该名称调用真实模型。变体仅切换 CLIProxyAPI 的缓存键选项，或把 LiteLLM 模型名改成 gpt-5-mini。不同请求的 200 不表示真实模型支持对应能力。

175 行 HTTP 明细（`audit-results/proxy-matrix.csv`） · WS 传输（`audit-results/sockets.csv`） · 真实上游参数（`audit-results/provider.csv`） · 缓存逐轮数据（`audit-results/cache-50.csv`） · New API 测试名单（`audit-results/new-api-tests.txt`）

## 1. 协议与参数

| 用例 | 本地 | CLIProxyAPI 本次基线 | LiteLLM 本次基线 |
| --- | --- | --- | --- |
| 模型列表和详情 | 200 | 200 | 200 |
| Chat、Responses 文本及流 | 都交给 Responses 上游 | 都交给 Chat 上游 | 分别走原生接口 |
| 函数定义、返回调用 ID、回传结果 | 保留 | 保留 | 保留 |
| 无对应调用的工具结果 | 本地 400 | 发往上游 | 发往上游 |
| JSON Schema | 转为 text.format | 传 response_format | 传 response_format |
| Chat 输出上限 42 | max_output_tokens | max_tokens | max_completion_tokens |
| temperature=0、top_p=1 | 400，指出 temperature | 转发 | 转发。改成 gpt-5-mini 后本地 400 |
| reasoning.effort=low | 转发 | 转入 Chat | gpt-4o 本地 400，gpt-5-mini 转发 |
| stop、n=2、未知 fake_param | 分别 400 | 都转发 | 基线都转发，mini 拒绝 stop |
| 不存在的 previous_response_id | 400 | 转换后的 Chat 请求未带原 ID | 转交 Responses 上游 |
| 压缩 | 用原生压缩触发项生成摘要 | 请求 compact 端点 | 请求 compact 端点 |
| Chat 流用量 | 三套都保留了模拟返回的 2,048 个缓存 token | 同左 | 同左 |

例子很能说明问题。模拟服务收到 n=2 后故意只给一个 choice，两套转发网关返回 200，实际仍只有一个结果。测试中是否接受、上游是否收到、结果是否生效分开记录。是否支持推理档位也跟模型映射有关。[LiteLLM 参数策略](https://docs.litellm.ai/docs/completion/drop_params)允许主动丢弃不支持的参数，部分客户端有专门默认值。[Responses 文档](https://docs.litellm.ai/docs/response_api)区分原生转发与跨协议翻译。

**直接验证本机真实上游。** 以相同低推理请求作对照，每次只增加一个参数。无附加项正常完成，temperature=0、top_p=1、prompt_cache_options.mode=implicit、prompt_cache_retention=in_memory 各返回 400。max_output_tokens=16 实际产生 16 个输出 token，返回 response.incomplete 和正确原因。这个结果支持当前的显式报错策略，不能推出其他模型或公开 API 都拒绝这些参数。现有网关还会省略部分元数据并在响应头提示，严格模式会拒绝。

**SDK 验证。** OpenAI Python 3.76.1 对本地网关的六项断言通过，包括模型发现、两类 400、鉴权 401、Responses 流式聚合、Chat 流式聚合与 usage。两次生成都准确回显随机串。当前 Node SDK 的历史实测见[第一阶段记录](TEST-REPORT.md)。

**WebSocket 验证。** 都收到了两次 response.completed。本地把首轮历史拼进第二个 Responses HTTP 请求；CLIProxyAPI 将其拼进第二个 Chat HTTP 请求；LiteLLM 以 WS 向模拟端发出第二次请求，带 previous_response_id。公开的 [Codex 网关兼容要求](https://learn.chatgpt.com/docs/enterprise/gateway-compatibility)也允许依靠完整历史重放。现有本机 WS 只引用当前连接的上一次响应。断开后请回放完整历史。HTTP 需显式 store=true，内存期限 15 分钟，重启后丢失。

## 2. 错误与流终态

| 模拟场景 | 本地 | CLIProxyAPI | LiteLLM |
| --- | --- | --- | --- |
| 无效客户端凭证 | 401，结构化 error | 401，error 为字符串 | 401，结构化 error |
| 上游 401 | 502 upstream_authentication_failed | 401 | 401 |
| 上游 400 指出 input | 400，保留 invalid_value，param 丢失 | 400，保留 code 与 param | 400，保留 param，code 变成 400 |
| 上游 429，Retry-After 为 17 秒 | 429，保留 17 | 429，保留 17 | 429，本次未见该头 |
| Chat 有部分输出后提前 EOF | error，无成功结束帧 | error，无成功结束帧 | error 后还有 [DONE] |
| Responses 有部分输出后提前 EOF | error | 最后一条 JSON 是文字增量，随后 [DONE]，未见失败或完成事件 | response.failed |

在这些中断用例中，响应头均已发送，HTTP 状态仍为 200。测试用的是提前结束数据流，没有模拟 TCP RST、弱网或公网反代超时。客户端应检查 Chat 的 finish_reason、Responses 的 response.completed，并单独处理 incomplete、failed 和 error。不能只检查 200、[DONE] 或是否出现文字。工具调用已交付后自动重放，可能让调用方重复执行。

本地在测试的各条 HTTP 路径均附带 x-request-id，另两套在这次配置下没有这个同名头。其他专用追踪头不在本次统计范围内。建议本地只保留经过验证的上游参数路径，不回显原始错误文本。对于套餐耗尽和短时限流应分别提示。当前套餐耗尽会返回 insufficient_quota 及 x-should-retry: false，短时限流返回 Retry-After。[CLIProxyAPI 的 Retry-After 处理](https://github.com/router-for-me/CLIProxyAPI/blob/41c5a700726273757b3b754fea054f6ebc31e68d/internal/runtime/executor/openai_compat_executor.go#L1560-L1596)与 [Bifrost 的故障分类策略](https://docs.getbifrost.ai/features/retries-and-fallbacks)可作为后续设计参考。

## 3. 缓存实测

区分三种机制。提示词缓存复用已处理的输入前缀，仍会生成新回答。会话存储用来重放历史，不保证计算缓存命中。完整回答缓存可以不发上游请求，但可能复用过期的工具结果，本机未启用。LiteLLM 可另行配置[完整结果与语义缓存](https://docs.litellm.ai/docs/proxy/caching)。本轮代理对照未启用此功能。

**跨代理字段。** Chat 显式缓存键经 LiteLLM 和 CLIProxyAPI 两条 Chat 路径都能原样到达模拟端。本地按身份、客户端分组、模型与会话值生成派生键。Responses 转 Chat 时，CLIProxyAPI 基线丢失显式键；只把 support-prompt-cache-key 改为 true，模拟上游随即收到原键。此项没有恢复转换中丢失的 prompt_cache_retention 和 prompt_cache_options。LiteLLM 原生 Responses 路径转发了这两个字段。参见 [CLIProxyAPI 源码](https://github.com/router-for-me/CLIProxyAPI/blob/41c5a700726273757b3b754fea054f6ebc31e68d/internal/runtime/executor/openai_compat_executor.go#L1233-L1266)。

New API 曾有[字段丢失报告](https://github.com/QuantumNous/new-api/issues/6538)。当前检查的[转换函数](https://github.com/QuantumNous/new-api/blob/9f90e336892c37fa7b7db89b0f1fdad48eb3a207/relaykit/relayconvert/internal/oai_chat/to_oai_responses_req.go#L420-L445)明确复制 Chat 缓存键。本机运行其保留键的测试也通过，不能把旧 issue 直接当成当前版本缺陷。[New API 路由](https://github.com/QuantumNous/new-api/blob/9f90e336892c37fa7b7db89b0f1fdad48eb3a207/router/relay-router.go#L74-L113)和[压缩处理](https://github.com/QuantumNous/new-api/blob/main/relay/responses_handler.go)能证明接口存在；未对该网关做线上兼容性推断。

### 50 次真实请求

单并发、每组 5 轮、约 2,450 个输入 token。前缀是合成文本，每组开头放独立标记，每次末尾换随机校验串。主实验交错发送 6 组，随后分别追加 2 组会话头和 2 组缓存写入复测。50/50 返回正确结果，合计输入 123,007、输出 439。单次耗时 1.74–4.21 秒。本轮没有触及 120 秒空闲阈值。

| 实验条件 | 请求数 | 含首轮的缓存输入占比 | 各组去首轮后的占比 |
| --- | ---: | ---: | ---: |
| Responses 固定显式键 | 5 | 56.32% | 70.41% |
| Chat 固定显式键 | 5 | 37.35% | 46.68% |
| Responses 每次换键 | 5 | 0% | 0% |
| 两种协议均无键且无会话头 | 10 | 0% | 0% |
| Responses 固定键，每次换前缀开头 | 5 | 0% | 0% |
| 两种协议仅传固定 session-id | 10 | 56.18% | 70.23% |
| 两种协议固定显式键，复测写入字段 | 10 | 46.79% | 58.49% |

命中率按缓存输入总量除以输入总量计算。所有固定会话且前缀稳定的 30 次请求合计 36,864 / 73,837，即 49.93%。去掉六组各自的第一次后，24 次中有 16 次出现命中，按 token 加权为 36,864 / 59,068，即 **62.41%**。其余 20 次对照为 0 / 49,170。首轮只是按顺序排除，没有清空远端缓存。固定键也可能未命中，单组样本小、时间分批，不能认定会话头优于显式键或 Responses 优于 Chat。

本地有一个与接入体验直接相关的细节。[affinity.ts](../../apps/gateway/src/service/affinity.ts) 依次查找 prompt_cache_key、session-id、x-session-id、thread-id，全部缺失时每次生成新标识。对未传 previous_response_id 的普通 HTTP 请求，这会改变送往上游的键。建议每个会话固定一个随机 ID，新会话更换。不要给整个平台使用同一个 ID。稳定工具顺序、开发者消息和历史，动态问题放末尾。[公开缓存指南](https://developers.openai.com/api/docs/guides/prompt-caching)还区分隐式、显式断点及缓存写入。公开接口文档不能替代对实际供应渠道的测试。

**账本影响。** 额外 10 次复测均返回 cache_write_tokens 和 TTL 细分，值全部为 0，其中 5 次读到缓存。这个结果不能证明上游从不写入。当前 [readUsage](../../apps/gateway/src/domain/streaming.ts) 和[月套餐](../../apps/gateway/src/service/monthly.ts)只分缓存读取、其余输入与输出。固定会话的 30 次请求按现有权重回算消耗 32.08496 点；同样的输入输出若命中全部按零处理，算得 60.10160 点，差约 **46.62%**。这是同一批请求的点数反事实比较，未向任何套餐扣点，不等于真实费用节省。若未来收到非零写入，先单独记录，避免与普通输入重复计算。

## 4. 优先改进

1. **先让新 Agent 可诊断。** 在接入页给出 Chat、Responses 两份最小配置，展示会话键来源、无键占比、按协议区分的冷启动与后续命中率。对默认发送 temperature、top_p 的客户端明确提示如何关闭。不要悄悄丢弃输出上限。
2. **提高错误精度。** 上游有合法 param 时保留其字段路径并映射回用户协议。区分授权失败、配额耗尽、暂时限流与内容截断，保留请求 ID 和安全的等待时间。继续对中途断流显式报错。
3. **补齐计量。** 分开保留普通输入、缓存读取、不同期限的缓存写入、含推理的输出与待核对用量。单独告警高频缺失 usage 的情况。增加模型级参数能力表，测试通过后才放行新字段。
4. **扩展恢复能力。** 保留全量历史重放，只有确实需要跨连接续传时再增加可撤销、按用户隔离的持久会话。暂不建议默认整段答案缓存，或通过全局共享会话标识追求命中率。

本次只增加诊断脚本和证据，没有修改线上网关、重启服务、改变 Key、月套餐或默认路由。详见[复测步骤](PROXY-RETEST.md)。
