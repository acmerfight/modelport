---
metadata:
  change-policy: >-
    Keep Markdown changes in a separate documentation-only pull request for review and approval.
---

# ModelPort

ModelPort 是一个本地模型网关，可通过同一个回环地址接入 DSH、Codex、Pi 等客户端。支持 Responses、Chat Completions 和 Messages 子集，包含流式续传、缓存、并发调度和本机用量核算。

> 仅用于本机开发和验证。真实请求使用当前用户的 Codex 登录态并消耗额度。请勿公开运行目录、账本、监控入口或访问凭证，也不要将本机服务转发到公网。

[当前并发设置与对比](docs/CONCURRENCY.md) · [此前的并发和计费验收](docs/FAIRNESS.md) · [套餐操作](docs/MONTHLY.md)

[此前端到端复核与验收边界](docs/FULL-REVIEW.md)

月套餐试行价 **99 元/月，含 1,000 点**。[开通和续期](docs/MONTHLY.md)仅在本机生效。接入自选 Agent 请看[接口说明与 SDK 示例](docs/API.md)。

[音视频接入、生图计费与九条客户端路径验收](docs/MEDIA-V2.md) · DSH、Pi、Claude Code、Codex CLI、Codex GUI、Oh My Pi 列为 P0。

[此前五组实测与限制](docs/CLIENTS-RETEST.md)

## 开发与验收

按 [工程约定](AGENTS.md) 开发。新副本先用 `nvm use` 和 `npm ci --ignore-scripts` 安装锁定版本。需要在本地提交时执行检查，可运行 `git config --local core.hooksPath .githooks`。

- `npm test` 只运行重要的 Given–When–Then 场景。使用回环连接、临时账本和固定虚拟时钟，无需登录或消耗模型额度。
- `npm run ci:check` 执行 TypeScript 严格检查、Biome、源码与场景规则、依赖边界、Knip 和 BDD。严格类型检查覆盖已迁移的 TypeScript 模块，原有 JavaScript 由 Biome 和依赖规则检查。
- `npm run format` 应用格式和安全修复。文档和代码分开提交。
- 历史报告保留当时的测试数量和实测耗时。模拟超时脚本现在输出虚拟毫秒，真实客户端压测仅在手动运行时使用外部服务。

## 目录与启动

在项目根目录执行命令。安装依赖后可用 `npm start` 或 `node shared.mjs` 检查或启动代理，`node dsh.mjs web` 启动 DSH，`npm test` 只跑离线测试。原有三个 `.command` 入口保持可用。

- [src/](src/) 存放网关、客户端、计费、调度和媒体处理源码。根目录的同名命令是相对符号链接，修改源码只需编辑一处。
- [tests/](tests/) 仅存放 BDD 场景和共用测试环境。[scripts/](scripts/) 存放验收、对照和报告脚本，其中真实推理会消耗额度。[relay/](relay/) 是独立的 Go 对照实验。
- [docs/](docs/) 存放接口和测试说明。[config/](config/) 中的 DSH 配置供参考，启动时仍根据实际模型目录生成配置。
- `.local/` 存放密钥、账本、历史、运行配置和原有本地依赖。`audit-results/` 存放测试输出。两者均不提交，历史报告中标注的本机文件仅在保留原数据时可用。Git 不能替代账本和密钥备份。

新副本请保留 Git 符号链接，使用 Node 26.13.1 执行 `npm ci --ignore-scripts`，然后执行 `npm test`。真实推理依赖本机 Codex 登录状态。可选的多媒体环境见[音视频说明](docs/MEDIA-V2.md)。

## 客户端接入

仓库和 npm 包名为 `modelport`。安装 CLI 后可用 `modelport` 启动或检查网关。为保持已有会话、缓存和配置可用，保留 DSH 提供商 ID `local-codex`、Codex 提供商 ID `local_responses`、配置档 `local-dsh` 和原有环境变量。

- Codex GUI 的新聊天在设置的 Model Providers & Gateways 中选择 ModelPort 后创建。仅在项目配置指定提供商有可能继续直连。核对网关监控中的模型、用量和请求时间。已有聊天保留原路由。复测后恢复了原来的默认提供商。
- Codex CLI 使用 `codex -p local-dsh`。运行 `node codex-local.mjs install` 可从本机代理刷新模型目录，原有自定义配置受到保护。
- Pi 使用 `node pi-local.mjs` 进入独立只读配置，默认 gpt-6.3-astra low。依赖安装命令为 `npm install --prefix .local/pi-test --ignore-scripts --no-audit --no-fund --save-exact @earendil-works/pi-coding-agent@1.12.0`。配置中保存环境变量名，未写入明文密钥。仅启用读取和搜索工具，未提供系统级隔离。
- DSH 默认使用本地标题回退，避免额外的模型标题请求。调用文件工具时建议给出明确的路径参数，例如 `{"file_path":"ticket.txt"}`。网关不修剪或猜测路径。

## 直接使用 DSH

项目锁定 DSH 0.3.0-rc.4。双击 **启动 DSH.command**，或者在项目目录运行以下命令。浏览器会使用 DSH 生成的本机登录链接打开，保留启动终端，按 Ctrl+C 仅关闭 DSH Web。独立网关仍可供 Codex 使用。启动链接包含登录信息，请勿分享。

```sh
node dsh.mjs web
```

也可以在工作目录调用启动脚本。请将下方的 `/path/to/modelport` 换成仓库的实际路径。默认模型是 **ModelPort / gpt-6-astra**。若浏览器没有打开，使用终端里完整的启动链接。只输入根地址时，DSH 可能提示登录。

```sh
node "/path/to/modelport/dsh.mjs" headless --permission-mode read-only "读取当前目录的 README.md，概括主要功能"
```

- 启动器复用 http://127.0.0.1:18741/v1 的网关，未运行时在后台启动它。固定 Token 通过 DSH_GATEWAY_API_KEY 传给本机子进程。DSH Web 的登录链接是另一种凭证。
- 独立客户端只读本机 Codex 登录文件，向固定第一方服务发请求。登录文件不写进 DSH 配置，不自动续期。访问凭证过期需用官方客户端重新登录。使用本机订阅额度。仅供当前用户在本机使用，未验证任何第三方分发授权。
- DSH 的独立配置和历史位于 `.local/dsh-home`，与原有 DSH 配置分开。Codex 的可选提供商单独注册。DSH 工作目录默认是启动目录。工具可以依照 DSH 权限访问本机，运行时请确认工作目录和审批设置。独立配置目录不提供 OS 级文件隔离。
- 网关支持模型列表、模型详情、Chat Completions、Messages 子集、Responses 和 Responses 压缩，支持文本、函数工具、流式和非流式输出。每次启动按 Codex 桌面版可选目录生成 DSH 模型选择器与网关白名单，在线读取失败时使用本机 Codex 缓存。隐藏条目不展示。最多 5 个并发请求，每个账号最多执行 2 个。JSON 请求上限 8 MiB。DSH 管理完整历史和工具执行，通过 HTTP/SSE 交互。可发送内嵌图片。未开放远程文件或任意 URL。
- 优先使用仓库根目录的锁定依赖。未在根目录安装 DSH 时兼容旧版 `.local/node_modules`。DSH 启动器优先使用 NVM 的 Node 26.13.1。网关也已在 Node 22.24.0 验证。

## 查看运行情况

启动 DSH Web 后，双击 **网关监控.command**。页面每 2 秒刷新，显示进行中的请求和本次启动最近 300 条结束记录。重启后需重新打开监控。入口文件 `.local/monitor.html` 含本次启动的只读凭证，请勿分享。

- 网关和独立客户端默认在上游连续 120 秒没有数据时超时。等待首个响应也计时。SSE 数据块（包括心跳）、工具参数分片和 WebSocket 消息都会重置计时。网关另设 270 秒有效进展超时，仅心跳不能重置该计时，DSH 自身的流空闲阈值设为 300 秒。流中断后不会自动重发生成请求。需要断线续传时可启用[本地 HTTP 续传服务](docs/API.md#可选的-http-流续传)，详见[三款客户端复测](docs/AGENT-RETEST.md)。
- 优先采用显式会话标识。没有标识时，网关按用户、客户端、Agent、模型和稳定输入前缀自动分组。短单轮且没有可靠前缀时仍独立处理。分组只影响提示缓存，不会为请求补入其他对话。可用 `X-Local-Auto-Cache: off` 关闭。详见[无会话标识实测](docs/CACHE-OPTIMIZATION.md)。
- 缓存命中率为上游报告的缓存输入 token 总数除以对应输入 token 总数。缺失缓存数据的请求不参与计算。DSH 历史会话与网关本次启动的统计范围不同。首事件耗时包含等待流开始的时间，可能早于第一个文本片段。
- 通过请求编号在 `.local/requests.jsonl` 核对耗时、用量和失败原因。日志超过 5 MiB 后轮转，保留一份旧记录。日志不保存提示词、回答、工具参数或登录凭证。中断且缺少总用量的请求标为待核对，无法据此确定实际扣量。

## 固定网关与 Codex 桌面版

双击 **启动代理.command** 或运行 `node shared.mjs` 启动或检查共享服务。它只监听 `http://127.0.0.1:18741/v1`，独立于 DSH。没有设为开机自启。凭证在项目的 `.local/dsh.token`，权限 0600，无需手动复制。每次请求校验启动时绑定的 Codex 账号 ID，跨重启保留绑定摘要。账号变更会阻止继续使用，避免将会话历史送往其他账号。该机制不隔离同一系统用户下的进程。

- 首次接入前运行 `node codex-local.mjs install`。它向 `~/.codex/config.toml` 追加可选的 **ModelPort** 提供商，使用凭证命令读取本地 Token。保留原有默认提供商并在同目录创建备份。移动项目后，同步更新提供商认证命令和 `~/.codex/local-dsh.config.toml` 的模型目录路径。已注册旧版的用户可将提供商显示名改为 `ModelPort`，保留 ID。
- 在 Codex 桌面设置的模型提供商与网关中选择 **ModelPort**，开始新会话。如果桌面应用尚未加载该提供商，请在当前工作完成后重新启动应用。也可用配套 CLI 的 `-p local-dsh` 加载 `~/.codex/local-dsh.config.toml`，选择 gpt-6.3-astra 和 low。现有 DSH 会话保留原模型与推理设置。
- 默认使用 HTTP/SSE 并回放完整历史。可选的本机 WebSocket 入口为 `ws://127.0.0.1:18741/v1/responses`，仅允许同一连接同一模型上的上一条响应续传。它通过网关的 HTTP/SSE 路径调用上游，保留最近一组不超过 8 MiB 的历史，关闭连接后释放。
- `GET /v1/models` 同时提供 ID 清单与 Codex 模型目录。DSH 的选项受自身支持的推理档限制。内嵌图片限 PNG、JPEG、WebP 或 GIF 的 base64 数据 URL，请求总大小受 8 MiB 限制。网关不声称工具是只读的，工具权限由 DSH 或 Codex 自己执行。
- 已传递输出预算参数。达到上限时返回部分内容和截断原因。当前上游不支持 temperature 和 top_p，除已验证的 Copilot Chat 和 Claude CLI 1.x 默认值外，默认返回 400。明确选择兼容模式可省略这两个参数并返回提示。元数据省略提示、会话存储期限、协议差异和错误码见[接口说明](docs/API.md)。
- 这是本地实验。现有两个客户端共用本机所有者 Key，独立套餐 Key 按认证身份核算，客户端标记仅供分类。仍沿用本机 Codex 文件登录态，未完成独立的第三方 OAuth 注册。不要对外分发或将网关暴露到局域网。参见[第三方接入说明](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)与[官方网关配置](https://learn.chatgpt.com/docs/enterprise/connect-to-a-gateway)。

## 独立客户端

```sh
node direct.mjs "简述事件循环"
node direct.mjs --ws "简述事件循环"
```

```js
import { Session } from './direct.mjs'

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
- 用 `new Session({ tools, instructions })` 声明函数。检查返回的 `calls`，验证名称和参数后由调用方执行，再通过 `session.submit([{ call_id, output }])` 回传字符串结果。只要存在未完成的调用，就不能添加用户消息或压缩。完整可运行的示例见 scripts/marathon.mjs。
- compactAfter 是触发自动压缩的历史项目数，默认 0 代表关闭。也可以用 compact() 显式触发。单独的 compact 路径在本机上游返回 404，实际采用 Responses 内联 compaction_trigger。拿到有效的 compaction 项后才替换旧历史，随后重新附加工具与环境。压缩可能丢失细节，关键数据另行保存。
- 直连路径采用自有客户端名和明确声明的工具，默认带入当前目录、shell 和简短开发者说明。未复制官方客户端的工具集、系统提示、身份标识、连接预热或全部元数据值。模型及接口可用性可能随账户或版本变化。

## 验证

| 命令 | 覆盖场景 |
| --- | --- |
| `npm test` | 递归运行离线 BDD 场景，覆盖鉴权、计费、工具调用、压缩和断流恢复 |
| `node scripts/inspect.mjs` | 只在本机截停官方 CLI 构造的对照请求，比较字段，独立客户端正常运行无需 CLI |
| `node scripts/marathon.mjs ws` | 22 轮 WS，函数、记忆、内联压缩、断开后重连 |
| `node scripts/marathon.mjs sse` | 22 轮 HTTP/SSE，回传历史、函数和压缩 |
| `node scripts/reconnect.mjs` | 真实 WS 首个文本分片后强制断开，校验不重发以及后续记忆 |
| `node scripts/verify-api.mjs` | 官方 Node SDK 低推理实测，覆盖两种协议、函数调用、压缩和续接 |
| `node codex-local.mjs verify` | 通过桌面应用随附的 app-server 测试真实只读工具和同线程追问。加 `--ws` 测试 WebSocket 入站 |
| `node dsh.mjs verify` | 临时工作区生成随机文件，真实 DSH 工具读取，删除文件，再启动进程恢复原会话 |
| `node scripts/dsh-50.mjs` | 在独立 DSH 目录中用 gpt-6-luna 低推理档连续测试 50 轮，包含 10 次只读工具任务和 3 段长输出 |
| `node scripts/check-cache.mjs` | 交替测试固定和轮换会话标识，各 5 次真实请求 |
| `node scripts/check-long.mjs` | 生成并校验长函数参数，检查是否持续超过 120 秒，耗时取决于生成速度 |
| `node scripts/verify-models.mjs` | 对每个可选模型各发一次真实短请求，比对上游返回的模型 ID 和文本 |
| `node scripts/verify.mjs ws` 或 `node scripts/verify.mjs sse` | 单次随机回显 |
| `go run ./relay` | 早期官方 CLI 转发对照实验，和 DSH 网关独立 |

除离线测试和仅本地比较的 inspect 以外，以上验证会发真实推理请求。

### 复核 50 轮实测

`node scripts/dsh-50.mjs` 在项目的 `.local/bench50-*` 下建立临时工作区、独立配置和会话记录。它使用本机 DSH 0.3.0-rc.4 和 NVM 下的 Node 26.13.1，每轮启动一次 headless 并恢复同一会话。单独启动相同代码的网关，保持 Web 会话和网关面板数据独立。拒绝提升工具权限，禁用自动重试。每轮测试进程有 10 分钟保护时限。第 49 轮根据前两段输出速度估算序列长度，限制在 1,800 至 5,000 个数之间，实际时长由模型决定。

在终端运行 `node scripts/report-50.mjs "测试输出目录"`，将引号中的路径换成第一行 Results 后的目录。该命令只在本机用 `zstd` 读取 DSH 记录，并按轮次和用量与网关逐条比对。50 轮结束后生成可筛选的离线报告 `report.html`、汇总 `summary.json` 和逐轮数据 `rounds.csv`。主会话统计包含每次工具结果回传后的生成。额外请求、未完成请求和未能对上的记录单独列出。冷启动指该会话首个请求，缓存占比按输入 token 加权。输出校验会忽略首尾空白，并将连续空白折叠成一个空格。

## 设计参考

- [Pi 的 Codex Responses 客户端](https://github.com/earendil-works/pi/blob/main/packages/ai/src/api/openai-codex-responses.ts) 中的分阶段回退与会话复用。
- [CLIProxyAPI #2266](https://github.com/router-for-me/CLIProxyAPI/pull/2266) 处理压缩后历史替换与工具配对的修复。
- [OpenAI 上下文压缩](https://developers.openai.com/api/docs/guides/compaction) 和 [WebSocket 续传](https://developers.openai.com/api/docs/guides/websocket-mode)。
- [DSH 的自定义提供商配置](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/providers.zh.md)。
