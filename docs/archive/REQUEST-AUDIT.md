---
metadata:
  change-policy: >-
    Keep Markdown changes in a separate documentation-only pull request for review and approval.
---

# Codex 与本地 DSH 网关请求对照

> 本文记录改造前的状态。当前配置见[使用说明](../../README.md)，改造后的验证见[共享网关复测](TEST-REPORT.md)。

2026-12-26 在本机对比命令行安装的 Codex 0.154.0、ChatGPT 应用随附的 Codex CLI 0.180.0-alpha.5.1、本地 Node 22 独立客户端和 DSH 0.3.0-rc.4 headless 经过网关后的首轮请求。

## 对照条件和证据边界

- 同一个临时空目录、同一句不调用工具的英文提示、同一模型及 low 推理强度。官方 CLI 使用 exec、忽略用户配置、禁用搜索和 WebSocket，指定本机 HTTP 接收端。对照包含只读模式与工作区可写模式。DSH 用独立临时目录和测试配置，不复用 Web 会话。
- 本地接收端解压 zstd，按固定白名单汇总字段、类型、数量与长度后返回错误终止请求。仅在本机比较，未转发这些生成请求。独立客户端及 DSH 的上游序列化使用虚构测试凭证。未记录凭证值、完整消息、工具定义、原始会话标识或用户输入。
- 此次观察的是应用层首轮 HTTP 请求。未捕获桌面 GUI 默认流量、真实 TLS 握手、默认 WebSocket 帧或服务端风控行为。客户端的自报元数据不证明操作系统已经施加相应限制。
- 本地脱敏汇总保存在 `.local/audit-astra.json` 和 `.local/audit-63.json`。字节数包含测试时的路径与动态数据，重新运行会有浮动。

## gpt-6.3-astra，只读

| 观察项 | CLI 0.154.0 | 随附 CLI 0.180 | 独立客户端默认无工具 | DSH 经网关 |
|---|---:|---:|---:|---:|
| 正文顶层字段 | 12 | 11 | 11 | 11 |
| client_metadata 字段 | 7 | 9 | 7 | 7 |
| 轮次元数据字段 | 17 | 22 | 17 | 17 |
| input 项 | 3 | 7 | 4 | 5 |
| 工具声明 | 7 个函数和 12 个命名空间 | 3 个命名空间，共 12 个子项 | 0 | 23 个函数 |
| 解压后字节 | 241,555 | 56,422 | 2,151 | 26,802 |
| 压缩后字节 | 63,901 | 19,074 | 973 | 8,712 |
| parallel_tool_calls | true | false | false | false |
| reasoning | low，summary 为 auto | low，context 为 all_turns | 同左 | 同左 |
| text.verbosity | 未发送 | low | low | low |

- 四组均为 SSE、JSON 和 zstd，均设 `store=false`、`stream=true`、`tool_choice=auto`，并请求加密推理内容。每组的缓存键均与自身线程标识相同。动态值不跨客户端逐字比较。
- 旧 CLI 在这个模型上使用顶层 `instructions` 和 `tools`，随附 CLI 与当前网关通过输入项携带工具和开发者消息。切换到 gpt-6-astra 后，四组均为相同的 11 个正文顶层字段，所测生成参数一致。对应输入项数量为 7、7、4、5，解压后正文分别是 66,291、58,835、2,149、26,798 字节。
- 随附 CLI 比网关多 2 个客户端元数据字段和 5 个轮次字段，涉及来源、审批计量、分析设置、历史初始化、模型、推理强度和触发方式。独立客户端声明自身的 User-Agent 和来源。无需伪装成官方客户端或填报不存在的能力。
- 随附 CLI 注入环境、权限说明和多条开发者消息。独立客户端默认带工作目录、shell 和简短说明。网关移除独立客户端默认环境段，改用 DSH 的消息和工具。本次 DSH 请求含工作路径，未发现官方格式的环境段或 zsh 字样。提示与工具不同会影响模型行为和前缀复用。正文长度无法直接换算为计费用量。

## 权限与运行时

- 只读和可写两轮中，随附 CLI 的 sandbox 为 seatbelt，sandbox_mode 随启动参数变化。DSH 的持久化会话记录确认模式从 read-only 变成 workspace-write，网关上游两个字段始终为 read-only。可写样本正文还出现了 workspace-write，元数据和上下文存在矛盾。最近的日常 DSH Web 会话记录为 workspace-write，审批策略为 ask。本次未执行写文件测试。
- [request.ts](../../apps/gateway/src/contracts/request.ts) 固定填报工具运行环境、线程来源和审批状态。网关由 DSH 自己执行工具，安全边界由真实的权限、审批和操作系统隔离决定。应以 DSH 的可信配置为准，无法确认时省略可选声明。需要只读时应在工具端落实并独立验证。
- [server.ts](../../apps/gateway/src/http/server.ts) 使用 DSH 提供的历史并通过 HTTP/SSE 发送。[affinity.ts](../../apps/gateway/src/service/affinity.ts) 根据模型及显式会话键派生稳定的线程标识。独立 Session 还支持 WebSocket 及内联压缩。安装标识在 Node 进程启动时生成。本次没有对比跨进程的官方标识或多轮 WebSocket 行为。

## 接入风险与建议

1. [direct.ts](../../apps/gateway/src/provider/direct.ts) 读取本机 Codex 文件登录态并请求 ChatGPT 后端。官方 [第三方模型与推理指南](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference) 要求该流程使用应用自己获得授权的 OAuth 令牌和公开 Responses API，明确排除 ChatGPT 后端。当前实现不符合该公开流程。若应用符合 [接入条件](https://developers.openai.com/siwc/quickstart)，应独立注册并获得用户授权，再按 [支持范围](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations) 检查模型和工具。其他情况下可使用单独计费的 OpenAI API。不能只改 URL 并沿用 Codex 登录令牌。
2. [官方 Codex 认证说明](https://learn.chatgpt.com/docs/auth) 说明客户端具有自动续期与多种凭证存储方式。独立客户端只读文件，缺少独立刷新及撤销机制。凭证过期、切换账户或更换存储方式都可能导致请求失败或使用意外的账户。保持仅限本机，避免让工具读取认证目录，勿分享任何网关或登录凭证。
3. [个人使用条款](https://openai.com/policies/terms-of-use/) 限制共享账号、程序化提取输出和规避限制等行为。可用的协议与获准使用的范围需要分别核对。未获得服务端检测规则，无法根据本地请求判断封号概率或作安全保证。
