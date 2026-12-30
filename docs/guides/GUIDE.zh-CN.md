---
metadata:
  change-policy: >-
    Keep Markdown changes in a separate documentation-only pull request for review and approval.
---

# ModelPort 客户端与排障指南

[快速开始](../../README.zh-CN.md) · [接口与错误码](API.md) · [并发与调度](../archive/CONCURRENCY.md) · [缓存](../archive/CACHE-OPTIMIZATION.md) · [计费与隔离](../archive/FAIRNESS.md)

已有托管服务的个人 Key？请直接[配置 Codex](https://chat.strayhum.com/setup)或查看[其他客户端接入方式](API.md#其他-agent-接入托管网关)。

以下命令供自建网关使用，均从仓库根目录运行。真实请求消耗当前账号额度。Codex 模式首次启动时绑定账号。若需重新授权，使用原账号和工作区，独立登录请运行 `npm start -- login --codex-oauth`。

## 常见问题

| 现象 | 检查方法 |
| --- | --- |
| `npm start` 返回后终端没有持续输出 | 网关在后台运行。再次运行该命令查看地址、PID 和模型数量。需要停止时，确认 PID 对应本仓库的网关，再执行 `kill <PID>`，将占位符换成实际数字。 |
| 网关启动失败 | 运行 `npm start -- status` 检查授权和启动模式，核对 `apps/gateway/.local/gateway.log` 和端口 18741。若使用了其他仓库副本，确认正在运行的进程和本地密钥属于同一副本。 |
| 客户端返回 401 | 确认 API Key 是 `apps/gateway/.local/dsh.token` 的内容，去掉末尾换行。不要填文件路径或 Codex 登录凭证。 |
| 找不到模型 | 先查询 `GET /v1/models`。目录取决于当前账号，重启网关可以重新加载。 |
| Codex 没有经过网关 | 在桌面版选择 **ModelPort** 后新建对话，核对监控面板中的请求。已有对话保留原路由。 |

## Pi

只读配置需要模型目录包含支持 `low` 的 `gpt-6.3-astra`。安装一次后，只需执行第二条命令。

```sh
npm install --prefix apps/gateway/.local/pi-test --ignore-scripts --no-audit --no-fund --save-exact @earendil-works/pi-coding-agent@1.12.0
npm run pi-local
```

Pi 使用独立配置目录，配置文件只保存密钥环境变量名。工具仅限读取和搜索，进程仍具有当前用户的系统权限。

## 直接使用 DSH

项目锁定 DSH 0.3.0-rc.4。在仓库根目录运行以下命令。浏览器会使用 DSH 生成的本机登录链接打开，保留启动终端，按 Ctrl+C 仅关闭 DSH Web。独立网关仍可供 Codex 使用。启动链接包含登录信息，请勿分享。

```sh
npm run dsh -- web
```

也可以在工作目录调用启动脚本。请将下方的 `/path/to/modelport` 换成仓库的实际路径。默认模型是 **ModelPort / gpt-6-astra**。若浏览器没有打开，使用终端里完整的启动链接。只输入根地址时，DSH 可能提示登录。

```sh
node "/path/to/modelport/apps/gateway/src/cli/dsh.ts" headless --permission-mode read-only "读取当前目录的 README.md，概括主要功能"
```

- 启动器复用 http://127.0.0.1:18741/v1 的网关，未运行时在后台启动它。固定 Token 通过 DSH_GATEWAY_API_KEY 传给本机子进程。DSH Web 的登录链接是另一种凭证。
- 独立客户端只读本机 Codex 登录文件，向固定第一方服务发请求。登录文件不写进 DSH 配置，不自动续期。访问凭证过期需用官方客户端重新登录。使用本机订阅额度。仅供当前用户在本机使用，未验证任何第三方分发授权。
- DSH 的独立配置和历史位于 `apps/gateway/.local/dsh-home`，与原有 DSH 配置分开。Codex 的可选提供商单独注册。DSH 工作目录默认是启动目录。工具可以依照 DSH 权限访问本机，运行时请确认工作目录和审批设置。独立配置目录不提供 OS 级文件隔离。
- 网关支持模型列表、模型详情、Chat Completions、Messages 子集、Responses 和 Responses 压缩，支持文本、函数工具、流式和非流式输出。每次启动按 Codex 桌面版可选目录生成 DSH 模型选择器与网关白名单，在线读取失败时使用本机 Codex 缓存。隐藏条目不展示。最多 6 个并发请求，每个账号最多执行 2 个。JSON 请求上限 8 MiB。DSH 管理完整历史和工具执行，通过 HTTP/SSE 交互。可发送内嵌图片。未开放远程文件或任意 URL。
- 在仓库根目录运行 `npm ci --ignore-scripts` 安装锁定的 DSH 依赖。DSH 子进程复用启动命令的 Node 可执行文件。

## 固定网关与 Codex 桌面版

运行 `npm start` 启动或检查共享服务。它只监听 `http://127.0.0.1:18741/v1`，独立于 DSH。没有设为开机自启。凭证在项目的 `apps/gateway/.local/dsh.token`，权限 0600，无需手动复制。每次请求校验启动时绑定的 Codex 账号 ID，跨重启保留绑定摘要。账号变更会阻止继续使用，避免将会话历史送往其他账号。该机制不隔离同一系统用户下的进程。

- 首次接入前运行 `npm run codex-local -- install`。它向 `~/.codex/config.toml` 追加可选的 **ModelPort** 提供商，使用凭证命令读取本地 Token。保留原有默认提供商并在同目录创建备份。移动项目后，同步更新提供商认证命令和 `~/.codex/local-dsh.config.toml` 的模型目录路径。
- 在 Codex 桌面设置的模型提供商与网关中选择 **ModelPort**，开始新会话。如果桌面应用尚未加载该提供商，请在当前工作完成后重新启动应用。也可用配套 CLI 的 `-p local-dsh` 加载 `~/.codex/local-dsh.config.toml`，选择 gpt-6.3-astra 和 low。现有 DSH 会话保留原模型与推理设置。
- 默认使用 HTTP/SSE 并回放完整历史。可选的本机 WebSocket 入口为 `ws://127.0.0.1:18741/v1/responses`，仅允许同一连接同一模型上的上一条响应续传。它通过网关的 HTTP/SSE 路径调用上游，保留最近一组不超过 8 MiB 的历史，关闭连接后释放。
- `GET /v1/models` 同时提供 ID 清单与 Codex 模型目录。DSH 的选项受自身支持的推理档限制。内嵌图片限 PNG、JPEG、WebP 或 GIF 的 base64 数据 URL，请求总大小受 8 MiB 限制。网关不声称工具是只读的，工具权限由 DSH 或 Codex 自己执行。
- 已传递输出预算参数。达到上限时返回部分内容和截断原因。当前上游不支持 temperature 和 top_p，除已验证的 Copilot Chat 和 Claude CLI 1.x 默认值外，默认返回 400。明确选择兼容模式可省略这两个参数并返回提示。元数据省略提示、会话存储期限、协议差异和错误码见[接口说明](API.md)。
- 这是本地实验。DSH 与 Codex共用本机所有者 Key，独立套餐 Key 按认证身份核算，客户端标记仅供分类。仍沿用本机 Codex 文件登录态，未完成独立的第三方 OAuth 注册。不要对外分发或将网关暴露到局域网。参见[第三方接入说明](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)与[官方网关配置](https://learn.chatgpt.com/docs/enterprise/connect-to-a-gateway)。

## 查看运行情况

启动网关后，用浏览器打开本机文件 `apps/gateway/.local/monitor.html`。页面每 2 秒刷新，显示进行中的请求和本次启动最近 300 条结束记录。重启后需重新打开监控。该文件含本次启动的只读凭证，请勿分享。

- 网关和独立客户端默认在上游连续 120 秒没有数据时超时。等待首个响应也计时。SSE 数据块（包括心跳）、工具参数分片和 WebSocket 消息都会重置计时。网关另设 270 秒有效进展超时，仅心跳不能重置该计时，DSH 自身的流空闲阈值设为 300 秒。流中断后不会自动重发生成请求。需要断线续传时可启用[本地 HTTP 续传服务](API.md#可选的-http-流续传)，详见[三款客户端复测](../archive/AGENT-RETEST.md)。
- 优先采用显式会话标识。没有标识时，网关按用户、客户端、Agent、模型和稳定输入前缀自动分组。短单轮且没有可靠前缀时仍独立处理。分组只影响提示缓存，不会为请求补入其他对话。可用 `X-Local-Auto-Cache: off` 关闭。详见[无会话标识实测](../archive/CACHE-OPTIMIZATION.md)。
- 缓存命中率为上游报告的缓存输入 token 总数除以对应输入 token 总数。缺失缓存数据的请求不参与计算。DSH 历史会话与网关本次启动的统计范围不同。首事件耗时包含等待流开始的时间，可能早于第一个文本片段。
- 通过请求编号在 `apps/gateway/.local/requests.jsonl` 核对耗时、用量和失败原因。日志超过 5 MiB 后轮转，保留一份旧记录。日志不保存提示词、回答、工具参数或登录凭证。中断且缺少总用量的请求标为待核对，无法据此确定实际扣量。

## 独立客户端

```sh
npm run direct -- "简述事件循环"
npm run direct -- --ws "简述事件循环"
```

```js
import { Session } from './apps/gateway/src/provider/session.ts'

const session = new Session({ transport: 'auto', compactAfter: 60 })
try {
  await session.send('记住代号 Q17')
  await session.compact()
  session.disconnect()
  const result = await session.send('之前的代号是什么？')
  console.log(result.text, result.usage)
} finally {
  session.disconnect()
}
```

- 每个 Session 使用独立的内存历史。WebSocket 优先在原连接上引用前次响应，换连接时发送已提交的历史。auto 只在 WS 未提交请求就失败时回退到 SSE。若上游明确拒绝旧响应 ID 且尚未输出事件，使用完整历史重试一次。流中断不自动重发，下一轮从上次完成的位置继续。外部调用可以传入 AbortSignal。
- 用 `new Session({ tools, instructions })` 声明函数。检查返回的 `calls`，验证名称和参数后由调用方执行，再通过 `session.submit([{ call_id, output }])` 回传字符串结果。只要存在未完成的调用，就不能添加用户消息或压缩。完整可运行的示例见 apps/gateway/tools/benchmarks/marathon.ts。
- compactAfter 是触发自动压缩的历史项目数，默认 0 代表关闭。也可以用 compact() 显式触发。单独的 compact 路径在本机上游返回 404，实际采用 Responses 内联 compaction_trigger。拿到有效的 compaction 项后才替换旧历史，随后重新附加工具与环境。压缩可能丢失细节，关键数据另行保存。
- 直连路径采用自有客户端名和明确声明的工具，默认带入当前目录、shell 和简短开发者说明。未复制官方客户端的工具集、系统提示、身份标识、连接预热或全部元数据值。模型及接口可用性可能随账户或版本变化。

## 开发与验收

先看[项目结构和检查命令](../README.md)，再按[工程约定](../../AGENTS.md) 开发。新副本先用 `nvm use` 和 `npm ci --ignore-scripts` 安装锁定版本。需要在本地提交时执行检查，可运行 `git config --local core.hooksPath .githooks`。

- 普通 TypeScript 模块使用 `.ts`，Web 组件使用 `.tsx`，VS Code 验收扩展使用 `.cts`。包内通过 `package.json` 的 `"type": "module"` 声明 ESM。Node 直接运行源码，相对导入要写完整扩展名，例如 `import { startGateway } from "./apps/gateway/src/main.ts"`。
- `npm test` 只运行重要的 Given–When–Then 场景。使用回环连接、临时账本和固定虚拟时钟，无需登录或消耗模型额度。
- `npm run ci:check` 执行 TypeScript 严格检查、Biome、源码与场景规则、依赖边界、Knip 和 BDD。严格类型检查覆盖网关、命令行入口、脚本、BDD 场景和依赖规则配置。
- `npm run format` 应用格式和安全修复。文档和代码分开提交。
- 历史报告保留当时的测试数量和实测耗时。模拟超时脚本现在输出虚拟毫秒，真实客户端压测仅在手动运行时使用外部服务。

## 验证

| 命令 | 覆盖场景 |
| --- | --- |
| `npm test` | 递归运行离线 BDD 场景，覆盖鉴权、计费、工具调用、压缩和断流恢复 |
| `node apps/gateway/tools/acceptance/inspect.ts` | 只在本机截停官方 CLI 构造的对照请求，比较字段，独立客户端正常运行无需 CLI |
| `node apps/gateway/tools/benchmarks/marathon.ts ws` | 22 轮 WS，函数、记忆、内联压缩、断开后重连 |
| `node apps/gateway/tools/benchmarks/marathon.ts sse` | 22 轮 HTTP/SSE，回传历史、函数和压缩 |
| `node apps/gateway/tools/acceptance/reconnect.ts` | 真实 WS 首个文本分片后强制断开，校验不重发以及后续记忆 |
| `node apps/gateway/tools/acceptance/verify-api.ts` | 官方 Node SDK 低推理实测，覆盖两种协议、函数调用、压缩和续接 |
| `npm run codex-local -- verify` | 通过 `PATH` 中的 `codex` 或 `CODEX_BIN` 指向的可执行文件启动 app-server，测试真实只读工具和同线程追问。加 `--ws` 测试 WebSocket 入站 |
| `npm run dsh -- verify` | 临时工作区生成随机文件，真实 DSH 工具读取，删除文件，再启动进程恢复原会话 |
| `node apps/gateway/tools/benchmarks/dsh-50.ts` | 在独立 DSH 目录中用 gpt-6-luna 低推理档连续测试 50 轮，包含 10 次只读工具任务和 3 段长输出 |
| `node apps/gateway/tools/benchmarks/check-cache.ts` | 交替测试固定和轮换会话标识，各 5 次真实请求 |
| `node apps/gateway/tools/benchmarks/check-long.ts` | 生成并校验长函数参数，检查是否持续超过 120 秒，耗时取决于生成速度 |
| `node apps/gateway/tools/acceptance/verify-models.ts` | 对每个可选模型各发一次真实短请求，比对上游返回的模型 ID 和文本 |
| `node apps/gateway/tools/acceptance/verify.ts ws` 或 `node apps/gateway/tools/acceptance/verify.ts sse` | 单次随机回显 |
| `go run ./relay` | 早期官方 CLI 转发对照实验，和 DSH 网关独立 |

除离线测试和仅本地比较的 inspect 以外，以上验证会发真实推理请求。

### 复核 50 轮实测

`node apps/gateway/tools/benchmarks/dsh-50.ts` 在项目的 `apps/gateway/.local/bench50-*` 下建立临时工作区、独立配置和会话记录。它使用本机 DSH 0.3.0-rc.4 和当前 Node 环境，每轮启动一次 headless 并恢复同一会话。单独启动相同代码的网关，保持 Web 会话和网关面板数据独立。拒绝提升工具权限，禁用自动重试。每轮测试进程有 10 分钟保护时限。第 49 轮根据前两段输出速度估算序列长度，限制在 1,800 至 5,000 个数之间，实际时长由模型决定。

在终端运行 `node apps/gateway/tools/benchmarks/report-50.ts "测试输出目录"`，将引号中的路径换成第一行 Results 后的目录。该命令只在本机用 `zstd` 读取 DSH 记录，并按轮次和用量与网关逐条比对。50 轮结束后生成可筛选的离线报告 `report.html`、汇总 `summary.json` 和逐轮数据 `rounds.csv`。主会话统计包含每次工具结果回传后的生成。额外请求、未完成请求和未能对上的记录单独列出。冷启动指该会话首个请求，缓存占比按输入 token 加权。输出校验会忽略首尾空白，并将连续空白折叠成一个空格。

## 历史验收

[客户端对照](../archive/CLIENTS-RETEST.md) · [多用户并发](../archive/FAIRNESS.md) · [端到端复核](../archive/FULL-REVIEW.md) · [媒体处理](../archive/MEDIA-V2.md)

## 设计参考

- [Pi 的 Codex Responses 客户端](https://github.com/earendil-works/pi/blob/main/packages/ai/src/api/openai-codex-responses.ts) 中的分阶段回退与会话复用。
- [CLIProxyAPI #2266](https://github.com/router-for-me/CLIProxyAPI/pull/2266) 处理压缩后历史替换与工具配对的修复。
- [OpenAI 上下文压缩](https://developers.openai.com/api/docs/guides/compaction) 和 [WebSocket 续传](https://developers.openai.com/api/docs/guides/websocket-mode)。
- [DSH 的自定义提供商配置](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/providers.zh.md)。
