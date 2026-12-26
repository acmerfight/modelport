---
metadata:
  change-policy: >-
    Keep Markdown changes in a separate documentation-only pull request for review and approval.
---

# DSH 与 Codex GUI 共用网关的兼容性检查

> 本文记录改造前的状态。当前配置见[使用说明](../README.md)，改造后的验证见[共享网关复测](TEST-REPORT.md)。

本机检查日期为 2026-12-26。目标是同一台 Mac 上的 DSH 和 Codex GUI 都能用网关。线上 Web 实例未重启，未改动用户配置。探测使用临时凭证、临时工作区和模拟上游，不调用真实推理。下文的 400、429 和空闲超时都是本地测试结果。

## 最重要的结论

桌面端首先卡在请求解析。用 ChatGPT 应用随附的 Codex 0.180.0-alpha.5.1 启动独立 app-server，通过标准输入输出建立线程并发出首轮消息，使用临时本地 Key 和自定义 HTTP Responses 提供商。测试不包含 GUI 交互、真实模型返回和真实 ChatGPT 登录转发。

- 本机目录的 9 个模型都带了正确的临时 Key。所有首轮均包含类型为 `additional_tools` 的输入项。[gateway.mjs](../src/gateway.mjs#L30) 在发给上游之前就返回了 400，模拟上游收到 0 次调用。这个结果无法说明实际模型授权。
- 在 gpt-6.3-astra 的对照实验中，仅从测试副本中移除这一项，模拟上游返回固定文本，首轮与追问都完成。这样会丢失原生工具能力，不能作为生产修复。
- 目前 DSH 启动器每次换端口和 Key。手动固定模式为 18741，本次未运行。两个入口的认证和日志不共享。桌面应用还可能读不到终端里设置的环境变量。

## 建议按顺序处理

| 顺序 | 对齐项 | 验收方法 |
| --- | --- | --- |
| 1 | 分开客户端认证与上游授权。一个稳定的本机服务，保留共用本地 Key 的能力，最好支持按客户端单独撤销。每次会话绑定明确的账号和工作区，切换时阻断旧历史继续发送。 | 重启 DSH 后 GUI 仍能找到服务。换账号后旧会话停止，不能自动把历史送到新账号。两端凭证都能撤销。 |
| 2 | 为 Codex 增加保留原生工具和指令的处理路径。DSH 继续转换自身的函数协议。显式检查工具结果和调用 ID，兼容压缩边界。 | 9 个模型首轮通过。各端分别验证只读工具调用、结果回传、同线程追问、取消和压缩后继续。不得重复执行工具。 |
| 3 | 修正权限声明。DSH 的真实工作区权限和审批设置应与元数据一致。Codex 的权限由其运行时执行。 | 只读和工作区可写分别测试，确保模型看到的权限与执行权限一致。 |
| 4 | 区分收到数据、首个有效输出和后续进度。对长时间只有心跳的连接告警，保留现有 120 秒空闲保护。 | 正常长输出超过 120 秒不截断。心跳停滞、客户端主动取消、上游失败和客户端等待超时能分开追踪。 |
| 5 | 提供标准请求编号和限流等待时间。将本地限流与上游限流分开记录。 | 第 4 个并发请求有编号和日志。上游返回 Retry-After 时两个客户端能够看到等待时间。已经输出内容的请求不自动重放。 |
| 6 | 明确能力边界和参数降级策略。给 Codex 提供需要的模型元数据，DSH 按实际支持的档位和输入类型展示。 | 不认识的推理档位明确报错。无法执行的输出上限要告知调用方。图片仅在端到端验证后开放。 |

## 本地证据

- [direct.mjs](../src/direct.mjs#L14) 在每次 HTTP 调用时读取当前登录文件。[affinity.mjs](../src/affinity.mjs) 按模型和会话线索复用标识。替换临时目录中的虚构账号 A 为 B 后，后续请求使用 B，网关会话标识未变。未测试或声称真实用户数据已经泄露。缓存键无法充当账号隔离机制。
- 网关允许没有对应调用的结果、同一调用的重复结果和无效推理档位到达模拟上游。独立 Session 内有额外校验，DSH 转发路径未经过它。[Pi 的消息整理](https://github.com/earendil-works/pi/blob/99807607b652a36197568751315ed14405b5c9d4/packages/ai/src/api/transform-messages.ts#L179-L253) 会处理悬空调用。本网关宜优先报告缺失，避免补造成功结果。
- 模拟上游返回 HTTP 429 和 8 秒 Retry-After，客户端收到 429 却未收到等待时间。并发 4 次得到 3 次成功、1 次本地 429，监控仅记录 3 次。DSH 依赖标准 响应标头（`.local/node_modules/@deepseek-ai/dsh-llm-pi-ai/src/stream.ts#L124`），不会把当前的 x-local-request-id 当成 x-request-id。参考 [Pi 等待时间解析](https://github.com/earendil-works/pi/blob/99807607b652a36197568751315ed14405b5c9d4/packages/ai/src/api/openai-codex-responses.ts#L135-L162) 和 [OpenAI Node 客户端](https://github.com/openai/openai-node/blob/main/src/client.ts)。
- 真实 DSH 0.3.0-rc.4 headless 对接模拟流，测试中网关空闲阈值缩为 300 毫秒，DSH 阈值为 800 毫秒。在创建事件之后每 50 毫秒发心跳，DSH 明确报告等待超时，网关记录 client_cancelled。DSH 默认值（`.local/node_modules/@deepseek-ai/dsh-llm-pi-ai/src/config.ts#L51`） 为 300 秒。生产环境没有在这次测试中重现故障。仅靠网关无法判断取消原因，需要与客户端日志关联。
- 模拟流在 response.created 后立即失败，HTTP 已为 200，后续 SSE 有 error，网关记录 502。首事件不等于首个有效输出。参考 [CLIProxyAPI 可选保活与首字节前重试](https://github.com/router-for-me/CLIProxyAPI/blob/41c5a700726273757b3b754fea054f6ebc31e68d/config.example.yaml#L330-L337) 与[缓冲的代价](https://github.com/router-for-me/CLIProxyAPI/blob/41c5a700726273757b3b754fea054f6ebc31e68d/config.example.yaml#L514-L561)。本地优先保留流式转发，不建议无限缓冲。
- DSH 主任务及并行请求分别发送 max_output_tokens 128000 和 4096。网关会省略该参数，也会省略 temperature。对此不能承诺上限生效。[LiteLLM](https://docs.litellm.ai/docs/completion/drop_params) 允许配置丢弃或报错。[官方第三方预览限制](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations) 对这两个参数有明确限制。
- 本机模型缓存列出 9 个可见模型，网关能映射 9 个 ID。7 个模型有至少一个推理档未映射，图片消息在本地被拒绝。目录只说明能力声明，不能证明账号授权。已知模型名可使用客户端内置目录，自定义别名或独立目录要提供 Codex 需要的元数据。
- 14 个已有离线测试通过。额外探测保存在 `.local/peer-gui.mjs`、`.local/peer-check.mjs`、`.local/peer-dsh.mjs`，未并入运行代码。

## 两种授权路径不能混用

[官方 Codex 网关说明](https://learn.chatgpt.com/docs/enterprise/connect-to-a-gateway) 支持在组织网关中将本地网关认证与用户自己的 ChatGPT 登录分开。适用该模式时，第一方模型请求按用户凭证转发，不能用网关进程读取的固定登录态代替。自定义提供商也可使用独立的上游 API 凭证。对 DSH 这类第三方客户端，应核实是否符合 [Sign in with ChatGPT 接入条件](https://developers.openai.com/siwc/quickstart)，按[官方模型与推理指南](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)使用该应用获授权的凭证与公开接口，或使用平台 API。当前代理读本机 Codex 登录文件的做法与这两套流程都有区别。

[Codex 网关兼容要求](https://learn.chatgpt.com/docs/enterprise/gateway-compatibility)允许 HTTP/SSE 重放历史。WebSocket 可以后置，启用后再验证增量续传。[官方验收清单](https://learn.chatgpt.com/docs/enterprise/roll-out-a-gateway)要求在实际使用的每个客户端分别验证工具、追问和错误处理。
