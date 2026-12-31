---
metadata:
  change-policy: >-
    Keep Markdown changes in a separate documentation-only pull request for review and approval.
---

# ModelPort 接入说明

## 其他 Agent 接入托管网关

使用 Codex 请先打开[配置页](https://chat.strayhum.com/setup)，无需手填地址。

其他客户端若支持自定义提供商，填写 `https://api.strayhum.com/v1` 和个人 Key。客户端自动追加 `/v1` 时填 `https://api.strayhum.com`。如果要求模型 ID，用这把 Key 请求 `GET /v1/models` 并选择已授权模型。把 Key 存入客户端提供的安全凭据存储。托管用户无需运行本机网关。

| 客户端支持什么 | 如何接入 | 如何确认工具生效 |
| --- | --- | --- |
| Codex CLI 或桌面端 | [配置与排障](CODEX.md) | 查看原生搜索记录和 ModelPort 的两项图片工具 |
| Responses 和托管工具 | 直接使用 `POST /v1/responses`，按需声明 `web_search` 或 `image_generation` | 检查搜索来源、图片结果及实际传入的参考图，详见[请求示例](#responses-托管工具) |
| 仅聊天或函数调用 | 按支持的协议接入对话，用 Agent 提供的工具执行接口调用网关 | 普通对话成功不能证明支持搜索和图片。客户端需要执行工具并展示结果 |
| Streamable HTTP MCP | 在支持远程工具的版本上连接 [远程 MCP](#远程-mcp)，使用个人 Key | 用 `tools/list` 查看授权范围内的工具 |

`GET /v1/capabilities` 可确认网关提供的能力。客户端还需要实现对应的请求、结果解码和展示。比如支持上传图片只说明能读图。改图需要在同一条 Responses 输入里同时提交参考图、修改描述和图片工具声明。共用 Key 时共用额度、并发和撤销状态，建议给不同使用者分别发放个人 Key。

## 服务速度与推理强度

ModelPort 只提供 **Standard**。保持客户端的速度设置为 Standard 即可。模型及推理强度可以独立选择，具体取值见 `GET /v1/capabilities` 中的 `reasoning_efforts`。该接口的 `service_tiers` 仅有 `default`，`default_service_tier` 也是 `default`。

| 接入方式 | 如何选择 Standard |
| --- | --- |
| Responses、压缩、Chat Completions、图片生成 | 省略 `service_tier`，或传 `"default"`、`"auto"`。网关将这三种输入统一为 Standard。 |
| Messages | 也接受此协议的 `service_tier: "standard_only"` 和 `speed: "standard"`。同时传多个选择时，每个值都要符合规则。 |
| Codex CLI 和桌面端 | 网关模型目录不提供加速选项。客户端若保留了旧选择，按[配置与排障](CODEX.md#遇到问题)切回 Standard。 |
| Web 和 MCP 工具 | 不提供速度参数。生成、搜索和改图沿用同一网关策略。 |

`fast`、`priority`、`ultrafast`、`flex`、未知值及非法类型都会收到 HTTP 400，错误码为 `unsupported_service_tier`，`error.param` 标明需修改的字段。WebSocket 的创建和预热帧返回相同状态与错误码。请先修正设置，再重新发送。被拒请求不会进入推理队列、调用模型、预留额度或扣点。兼容采样模式不放宽此规则。

[公开 API 的 Fast 文档](https://developers.openai.com/api/docs/guides/fast-mode)说明了 `priority` 与 `fast` 的关系。ModelPort 向公开 Responses API 显式发送 `service_tier: "default"`，避免继承项目的加速配置。Codex 原生协议则省略速度覆盖字段。两种上游都保留模型支持的推理强度。

## 远程 MCP

需要已部署 `/mcp` 的网关。从 1.1.0 起，[配置页](https://chat.strayhum.com/setup)提供的安装命令会自动配置远程图片工具。先完全退出 Codex，按提示输入个人 Key 后重新打开。CLI 和桌面端共用同一个 Codex 配置目录时只配置一次。搜索沿用 Codex 原生设置。

其他支持 Streamable HTTP 的 Agent 可连接 `https://api.strayhum.com/mcp`，在凭据管理器中设置 Bearer 认证，使用同一把个人 Key。模型接口仍用 `/v1`。请勿把 Key 放进 URL 或提示词。

| 操作 | 输入和结果 |
| --- | --- |
| `web_search` | 输入 `query`，检查返回的答案和来源链接。 |
| `generate_image` | 输入 `prompt`，获得图片、临时图片标识、预览和原图下载链接。 |
| `edit_image` | 输入 `prompt` 和 `image`。可以用同一把 Key 得到的 `img_` 标识，或上传 JPEG、PNG 的 Base64 数据 URI。不能传路径或网址。 |

在 Codex 里改本地图片时，先把图片拖入对话，或在 CLI 使用 `codex --image ./photo.jpg -- "请用 ModelPort 把球改成绿色"`。配置程序启用 `X-ModelPort-Image-References: v1` 后，网关给本轮用户附件添加临时改图标识。建议一次附一张不超过 5 MiB 的 JPEG 或 PNG。工具无权浏览你的文件系统。

图片不自动写入本地目录。未显示缩略图时点「查看图片」，用「下载原图」保存 JPEG。**拿到临时链接的人都能查看对应图片**，请勿转发。标识和链接在网关内存中最长保留 15 分钟，每把 Key 最多保留最近两张结果和两张附件。容量不足、服务重启、账号停用、Key 撤销或轮换都可能让它们提前失效。

搜索、生图和改图共用套餐和并发。查看与下载不会再次调用模型。自行接入的客户端可为每项新操作提供唯一的 UUID 作为 `request_id`。同一套餐账号重复提交已受理的标识会被拒绝，续期后也一样。遇到断线、超时或结果不确定，请先核对用量，不要自动重发。

## 本机开发网关

在支持自定义 OpenAI 端点的本机客户端中填写这两项。客户端如果要求指定模型，请从模型列表中选取。某些客户端默认会添加 `/v1`，这种情况下只填主机和端口。

| 项目 | 值 |
| --- | --- |
| Base URL | `http://127.0.0.1:18741/v1` |
| API Key | 套餐使用独立 Key。本机所有者可继续用 `apps/gateway/.local/dsh.token` |

先运行 `npm start`。SDK 使用 Bearer 认证，凭证不要放在 URL 或代码仓库。服务只接受回环地址，拒绝浏览器 Origin，未开放公网。原本机所有者 Key 不计点，不能作为套餐凭证分发。参见[月套餐](MONTHLY.md)。

## 选择协议

| 方法和路径 | 功能 |
| --- | --- |
| `POST /v1/files` | 上传单个音视频，multipart 的 file 字段，返回有时效的附件 ID |
| `DELETE /v1/files/{file_id}` | 删除当前账号下的附件引用 |
| `POST /v1/audio/transcriptions` | multipart 上传音频，使用本地 Whisper small 转写 |
| `POST /v1/images/generations` | 生成单张图片，返回 data[0].b64_json |
| `GET /v1/capabilities` | 模型能力表，包含输入类型、服务速度、推理档位、采样、缓存和续接策略 |
| `GET /v1/status` | 仅所有者可查各模型被动健康状态 |
| `POST /v1/messages` | Messages 子集，接受 x-api-key 或 Bearer，支持 JSON 和 SSE |
| `GET /v1/usage` | 本地扩展，返回当前套餐额度、用量、到期时间和待核对笔数 |
| `GET /v1/models` | `data[]` 中列出可用 ID，另保留 Codex 目录 `models[]` |
| `GET /v1/models/{id}` | 查询单个模型。没有创建时间的目录项以 0 标识未知 |
| `POST /v1/chat/completions` | 消息列表、函数调用、工具返回、内嵌图片、结构化输出、JSON 和 SSE |
| `POST /v1/responses` | Responses 输入项、原生工具、上下文、JSON 和 SSE |
| `POST /v1/responses/compact` | 非流式压缩已完成的历史。将返回的整个 `output` 数组放入下一次 `input` 开头 |
| `WS /v1/responses` | 仅本机 WebSocket 入站，同一连接可直接续接。跨连接须有同一身份和模型下通过 store=true 显式保存的响应。网关向上游使用 SSE |

### 官方 JavaScript SDK 示例

在此项目根目录运行。SDK 随根目录的开发依赖安装，示例读取本机凭证，默认不重试。以下请求会使用真实额度。

```js
import { readFileSync } from 'node:fs'
import OpenAI from 'openai'
const client = new OpenAI({
  baseURL: 'http://127.0.0.1:18741/v1',
  apiKey: readFileSync('apps/gateway/.local/dsh.token', 'utf8').trim(),
  maxRetries: 0,
})
const model = 'gpt-6.3-astra'
const stream = await client.chat.completions.create({
  model,
  messages: [{ role: 'user', content: '用一句话解释事件循环。' }],
  reasoning_effort: 'low',
  max_completion_tokens: 256,
  stream: true,
  stream_options: { include_usage: true },
})
for await (const chunk of stream) {
  process.stdout.write(chunk.choices[0]?.delta.content ?? '')
  if (chunk.usage) console.log(chunk.usage)
}
const result = await client.responses.create({
  model, input: '只回答 OK', reasoning: { effort: 'low' }, max_output_tokens: 128,
})
console.log(result.output_text)
```

## 参数和事件

- Chat 支持单个候选项。用 `reasoning_effort` 指定推理档位，用 `max_completion_tokens` 限制生成预算，兼容旧字段 `max_tokens`，两个字段不能同时传。Responses 使用 `reasoning.effort` 与 `max_output_tokens`。实际支持的档位以模型目录为准。
- 结构化输出使用 Chat 的 `response_format` 或 Responses 的 `text.format`。支持 `text`、`json_object`、`json_schema`，具体约束由模型验证。图片仅接受 PNG、JPEG、WebP 和 GIF 的 base64 数据 URL，不读取远程地址。
- Chat 使用 `tools[].function`、`tool_choice` 和 `parallel_tool_calls`。调用方按 `tool_calls[].index` 累积参数分片。仅在收到完整 `finish_reason=tool_calls` 且校验参数后执行工具。下一轮提交原 assistant 消息以及每个调用对应的 `role=tool`、`tool_call_id` 和 `content`。支持并行调用和乱序回传。
- Chat SSE 使用 `data:` 帧和 `[DONE]`。当 `stream_options.include_usage=true` 且上游提供用量时，最后一个 JSON 帧包含空的 `choices` 数组和用量。Responses 使用命名事件，过滤供应商私有事件并连续编号。不要在 SSE 已经输出文字或工具调用后自动重试。
- 遇到输出上限时保留部分内容及已报告的用量。Chat 返回 `finish_reason=length`，Responses 返回 `status=incomplete` 和 `incomplete_details`。内容过滤在 Chat 中为 `content_filter`。
- HTTP Responses 默认无状态。仅当请求显式设置 `store: true` 并完整成功时，网关在内存保留历史。下一轮用同一模型和 `previous_response_id` 续接。连续续接时每个需要被引用的请求都要设置 `store: true`。上一轮的顶层 instructions 不自动继承。最多保留 64 条、合计 32 MiB 序列化历史，单条 8 MiB，15 分钟过期。每账号最多 16 条、16 MiB。网关不会为了写入一个账号的历史而驱逐其他账号的历史。若本次无法保存，仍返回回答，终态 `store: false`，非流式返回 `x-local-store-warning`。此时下轮请发送完整历史。默认重启或淘汰后须重新发送历史。
- Chat 每次提交完整历史。压缩使用上游原生压缩触发项，返回 `response.compaction`。按公开协议提交 model 和 input 即可，额外支持通过 reasoning 指定低推理档。
- 不支持 `temperature`、`top_p`、非空 `stop`、后台任务、原生音频输出、旧式函数调用、非零频率或存在惩罚、Chat 持久存储。请关闭客户端自动发送的采样参数。未知非空顶层参数返回 400。可选的 `metadata`、`user`、`safety_identifier`、`client_metadata` 不转发，用 `x-local-omitted-params` 提示。开启 `X-Local-Strict: true` 可以让这些省略项也返回 400。

### 缺少会话标识时的缓存

优先使用已保存的 `previous_response_id`。否则按顺序读取 `prompt_cache_key`、`session-id`、`x-session-id`、`thread-id`、`x-thread-id`、`x-conversation-id`、`x-claude-code-session-id`。可以控制调用方时，给每个对话传一个稳定的随机值，保持工具顺序和前缀不变，动态内容放在最后。

缺少标识时，网关按已认证用户、客户端、模型、User-Agent 产品名以及可选的用户维度，结合工具定义、指令、长文开头或已重放的首条消息生成分组。响应头 `x-local-cache-source` 标明来源。使用 `X-Local-Auto-Cache: off` 可以禁用自动分组，仍保留显式标识。有工具的请求最多使用前 4096 个指令字符区分摘要与正常调用，已使用独立无工具摘要的 ai-sdk-openai-compatible 客户端及无工具请求维持原有 1024 个字符。压缩改变的内容需要重新建立缓存。分组不存储答案，也不恢复历史。输入过短且缺乏稳定特征时为 `independent`。WebSocket 默认有连接级标识。

### 采样兼容与 Messages

当前上游不接受温度和 top_p。Copilot Chat 的 Chat Completions 默认参数（GitHubCopilotChat 版本标识，temperature 缺省或 0.1，top_p 缺省或 1）会自动省略并记录。显式设置 `X-Local-Strict: true` 可关闭该例外。若客户端无法关闭它们，可以主动设置 `X-Local-Param-Policy: compatible`，仅允许略去合法范围内的这两个采样参数，查看 `x-local-omitted-params`。严格模式优先。输出预算和工具定义仍须通过校验。

Anthropic SDK 的 baseURL 填 `http://127.0.0.1:18741`，由 SDK 追加 /v1/messages。模型 ID 仍取自本机列表。支持 system、文本、内嵌图片、tool_use、tool_result、max_tokens 和 output_config.effort。只适配通用 Messages 子集，不提供 Claude 模型、扩展思考或供应商的显式缓存断点保证。见[真实 SDK 工具调用示例](../../apps/gateway/tools/acceptance/verify-messages.ts)。

## 可选的 HTTP 流续传

在客户端所在机器运行 `npm run client-link`，Base URL 改为 `http://127.0.0.1:18742/v1`，密钥沿用主代理的密钥。默认连接本机 18741。可通过 `LOCAL_GATEWAY_BASE` 指定可信的 HTTPS 网关地址，路径必须为 `/v1`。本地服务仅监听 IPv4 回环地址，使用 HTTP/SSE，不代理 WebSocket。直接使用原入口仍然可以在断开时取消生成。

本地服务维持客户端连接。收到响应头后，若本地服务与网关间的传输中断，它最多尝试三次读取同一条流，按写入本地连接的原始字节数继续，不重发生成请求。关闭客户端时尽力删除远端流。首包前断线、客户端退出、网关重启、上游生成失败、超出缓存范围均不能依赖该机制恢复。仅在收到完整工具参数和结束标记后才执行工具。

这是本项目的可选扩展。自有客户端可以在 SSE 请求上指定 `x-local-recovery: v1`，以响应中的 `x-local-stream-id` 为准。使用原账号的 Bearer 密钥和 `x-local-stream-offset` 十进制字节偏移，向 `GET /v1/streams/{id}` 读取剩余字节。保留未解析的 UTF-8 和 SSE 尾部，核对返回的流 ID 及偏移。单个进行中的流只允许一个读者。409 表示旧连接尚未释放，416 表示偏移不可用，404 表示不可访问。用 `DELETE /v1/streams/{id}` 取消或释放窗口。

内存中最多保留 32 个窗口，每条最多保存最近 1 MiB、4096 个块。断开或完成后保留最多 15 秒，满载时优先淘汰已完成窗口。没有可用窗口时按普通流处理。恢复期间原生成仍可能消耗额度，读取同一窗口不再创建扣费记录。

## 诊断

HTTP 错误采用 `{"error":{"message":"…","type":"invalid_request_error","param":"…","code":"…"}}`，响应头包含 `x-request-id`。流已经开始时无法改写 HTTP 状态，Chat 发送带 error 的数据帧，Responses 发送命名 error 事件并停止。失败流不补成功结束帧。

| HTTP | 处理建议 |
| --- | --- |
| 400 | 查看 param、code，检查模型、工具历史、输出预算和不支持的参数 |
| 401 | 核对本地 Key、Host 和 Origin |
| 402 | insufficient_quota 表示用尽，最多缓存 30 秒。request_exceeds_balance 仅针对本次预算，缩小输入或输出上限 |
| 403 | 订阅过期或无权限，核对账号状态 |
| 404 / 405 | 核对路径、模型 ID 或 HTTP 方法 |
| 413 / 415 | JSON 请求上限 8 MiB。音视频上传使用 multipart，单文件上限 25 MiB，检查容器格式 |
| 429 | 遵守 Retry-After。gateway_busy 队列已满，queue_timeout 等待超时，quota_reserved 额度正被其他请求预留 |
| 502 | 检查上游连接、登录状态或响应完整性 |
| 503 | 同一账号的同一模型连续三次上游 5xx 时暂停 15 秒，冷却后只放行一个探测请求。账本异常需检查本地服务 |
| 504 | 上游连续 120 秒无数据或 270 秒无有效进展 |

收到 `x-should-retry: false` 时先排查授权或额度。上游字段路径按白名单转换回客户端协议。Messages 使用自己的 error 事件，其他协议沿用上面的错误结构。网关不自动重放已开始的工具流。

监控页最多统计当前进程最近 300 条记录，可筛选匿名 Agent、模型、套餐、协议和缓存来源。同组首条是当前筛选范围内首次出现的有效用量。最近 20 条完成记录中有至少 3 条用量不完整或矛盾时显示提醒。

## 验证与参考

运行 `npm test` 做离线检查。运行 `node apps/gateway/tools/acceptance/verify-api.ts` 使用官方 Node SDK 对当前网关真实推理，`--temporary` 使用独立临时端口。可通过 `CASES=stream,tool` 选择用例。使用 `npm ci --ignore-scripts` 安装锁定的 SDK 版本。

对照 OpenAI 的 [Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create/)、[函数调用](https://developers.openai.com/api/docs/guides/function-calling/)、[流式事件](https://developers.openai.com/api/docs/guides/streaming-responses/)和[上下文压缩](https://developers.openai.com/api/reference/resources/responses/methods/compact/)。本页列出的是网关已适配的子集。


### Claude Code 兼容性

通过 Messages 使用网关时，`ANTHROPIC_BASE_URL` 填本机根地址，不含 `/v1`。用 `ANTHROPIC_API_KEY` 提供本地密钥。请显式选择目录中的模型。新版可以设置 `--effort low`。本机旧版 1.0.109 未指定推理档位时使用网关的模型默认值。

- 接受消息列表中的纯文本 system 环境说明，保持原有次序，映射到 developer 角色。这里拒绝图片、工具调用和工具返回。
- 支持 Claude Code 独立的会话头。它只在本地用于按账号和模型隔离缓存，不向上游转发原始会话标识。压缩后输入前缀发生改变，首条请求可能冷启动。
- 当 Claude CLI 1.x 发送默认的 `temperature=1` 或辅助请求的 `temperature=0` 且未传 top_p 时，Messages 在默认策略下允许省略上游不支持的采样参数。响应头 `x-local-omitted-params` 列明省略项。显式严格策略优先，其他客户端仍按一般规则处理。
- 短对话中，过早压缩可能增加输入。测试采用了带长度提示的原生指令 `/compact Keep the summary under 100 words. Preserve the permanent project ID and the latest reference exactly. Omit completed tasks, logs and examples.`。实际项目应替换成自己的保留要求。代理不改写用户的摘要指令。

## Responses 托管工具

在 `POST /v1/responses` 里明确声明需要的工具。下例强制执行一次搜索任务，并请求返回来源列表。按需将 `model` 改为套餐允许的模型。

```json
{
  "model": "gpt-6.3-astra",
  "input": "Find the release date of Node.js 24.0.0 on nodejs.org and cite the URL.",
  "tools": [{"type": "web_search", "external_web_access": true}],
  "tool_choice": "required",
  "include": ["web_search_call.action.sources"],
  "store": false
}
```

网关对显式声明的托管搜索和图片工具使用完整 Responses。检查已完成的 `web_search_call` 和回答中的引用。套餐用量中的 `web_search.count` 优先记录上游报告的正数请求量，缺少正数时按已完成的搜索调用统计。搜索次数本身不额外计费，模型用量正常结算。

生成图片时移除上例的 `include`，将工具列表换成 `[{"type":"image_generation","quality":"low","size":"1024x1024","output_format":"jpeg"}]`，将输入换成描述。改图时在同一条用户消息的 `content` 数组中提供 `input_text` 编辑要求和 `input_image` 参考图片，使用 `image_url` 传递图片数据 URL。读取已完成的 `image_generation_call.result` 并解码为图片。超时后先核对用量，不自动重发。

客户端需要主动声明工具并处理结果。[Codex CLI 和桌面端](CODEX.md)使用原生联网搜索，通过安装程序注册的图片工具处理生图和改图。个人 Key 的 `GET /v1/models` 仅返回套餐可用的模型，并在 Codex 目录中声明 `use_responses_lite: false`。安装程序将目录与 `GET /v1/capabilities` 交叉核对，要求支持图片输入、搜索和图片生成。所有者目录保留上游的协议偏好。

## 多模态实测

图片输入可通过 Responses 的 `input_image` 或 Chat 的 `image_url` 发送。生图可使用 `POST /v1/responses` 的 `image_generation` 工具，读取 `image_generation_call.result`，或使用上表的单图端点。套餐按实际用量计点。单图端点的 `usage` 返回上游图片工具用量，未报告时省略。`parent_usage` 另列父模型用量。查套餐实际扣点请使用 `GET /v1/usage`。

音视频可在用户消息中传入字节或引用已上传附件。发送音视频路径字符串不会自动读取本机文件。仅发送文本的客户端可先运行 `npm run media-upload -- ./video.mp4`，把返回的引用贴入同一账号的对话。附件默认 15 分钟过期，普通重启后失效。上传时可用 multipart 字段 `expires_after[seconds]` 或命令行变量 `MEDIA_TTL_SECONDS` 设置 60 至 7,200 秒有效期。详见[接入示例、限制和 DSH 等客户端验收](../archive/MEDIA-V2.md)。

## 多用户调度与重启

按认证身份轮转，每个身份内部按入队顺序执行。全局并发上限在 2 至 6 之间调整，每个身份最多执行 2 个，最多再排 8 个，全局等待队列最多 48 个，等待上限 20 秒。排队不发往模型，不占用预留。响应头 `x-local-queue-ms` 返回排队耗时。所有者可从 `GET /v1/status` 的 scheduling、unpriced_models、login_retry_ms 查看调度状态、缺少套餐定价的模型和登录冷却时间。WebSocket 全局最多 8 条，每个身份最多 3 条。并发解码全局最多 2 个，每个身份最多 1 个。

上游返回 429、503、504 或连续 3 个短请求的上游首段文字耗时超过 6 秒时降并发。连续 6 个短请求低于 4 秒后加 1，调整后冷却 10 秒。排队耗时不参与判定，已执行的请求不会中断。`scheduling.limit` 是当前上限，`reductions` 和 `recoveries` 是调整次数。

推理 JSON 在入队前完成解析和速度校验。每个网关进程最多同时读取 48 个 JSON 请求，读取和等待调度期间按正文大小合计限制为 32 MiB，解压后按展开大小计。超出并发或缓冲预算返回 429。执行、取消或拒绝后释放相应预算。文件上传仍在取得执行槽后读取。

上传、图片生成接口、上下文压缩、解码后正文超过 64 KiB 的请求按长任务处理。其余 JSON 若声明输出上限超过 1024 Token，也按长任务处理。跨账号优先调度短请求，当前上限为 6 且已有 4 个长任务执行时，新长任务最多让位 1.5 秒后可借用空位。等待满 5 秒则恢复正常轮转优先级，仍须等到有空位。

每个进程按全局 150 万、单身份 60 万 Token/分钟补充令牌，允许突发使用一分钟的量。`tokenRate` 显示补充速率和拒绝次数。发往模型前估算输入和输出，输出预留最多 4096，未指定时按 1024。完成后用实际用量校正，含缓存输入。用量缺失时保留估算，超出预留从后续余额抵扣。暂时不足返回 429 `token_rate_limited` 和 `Retry-After`，单次估算超出容量返回 413 `token_budget_too_large`。本地拒绝不扣套餐点数。以上均为本机试运行参数。

所有者状态接口的 `scheduling` 还包含自本次进程启动以来的统计。峰值执行数与峰值等待数分别是 `peakRunning`、`peakWaiting`。实际进入等待的累计次数是 `queued`，其中等待超时的次数是 `timedOut`。`rejectedUser`、`rejectedGlobal` 分别统计单账号队列和全局队列满时的本地拒绝次数，同时超限时优先记为单账号。上游限流、额度暂时被占用或转码繁忙不计入这两个值。详见[并发实测](../archive/CONCURRENCY.md)。

重启恢复默认关闭。仅在网关进程启动时设置 `LOCAL_RESTART_STATE=1`，在正常停止和下次启动时均使用该设置，才能保存并读取加密的 `apps/gateway/.local/restart-state.bin`。快照含主动保存的 Responses 历史及未过期附件的抽帧和转写，沿用原过期时间。下次启用恢复时读取后删除，停机期间加密文件会保留。需要原账号、原所有者 Key 及对应用户 Key。不会恢复正在生成的流、未保存对话或意外崩溃前的状态。请同时保护网关密钥和快照文件。

直接调用套餐推理接口时，每次新操作使用唯一的 `Idempotency-Key`。重试沿用原键。重复操作返回 409，不重放原结果。省略该键时，网关无法区分重试与新请求。个人 API 按上游返回的用量结算，外部客户端需自行保存结果。

详见[并发验收](../archive/FAIRNESS.md)和[预留、结算及幂等键](MONTHLY.md)。
