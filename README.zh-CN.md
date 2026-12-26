# ModelPort

[English](README.md) · 简体中文

ModelPort 是一个本地模型网关。编程助手和脚本只需连接同一个地址，就能调用你的 Codex 账号可用的模型。支持 OpenAI Responses、Chat Completions 和部分 Anthropic Messages 接口。

**网关在本机运行，模型请求会发往 OpenAI。** 请求使用你的 Codex 登录态并消耗账号额度。请只在本机访问网关，勿分享 `.local/` 下的文件。

## 快速开始

先在 Codex 中使用 ChatGPT 登录，确认凭证保存在 `~/.codex/auth.json` 或 `$CODEX_HOME/auth.json`。以下命令在 Bash 或 Zsh 中通过 nvm 安装 Node.js 26.13.1。

```sh
git clone https://github.com/acmerfight/modelport.git
cd modelport
nvm install
npm ci --ignore-scripts
npm start
```

网关在后台运行。`npm start` 会打印地址、进程 ID 和模型数量。再次运行可查看同一进程的状态。

### 发出第一个请求

在仓库根目录运行以下命令。它会选择第一个可用模型，预期输出为模型 ID 和 `OK`。

```sh
node --input-type=module <<'JS'
import { readFileSync } from 'node:fs'
import OpenAI from 'openai'

const client = new OpenAI({
  baseURL: 'http://127.0.0.1:18741/v1',
  apiKey: readFileSync('.local/dsh.token', 'utf8').trim(),
  maxRetries: 0,
})

const { data } = await client.models.list()
const model = data[0].id
const reply = await client.responses.create({ model, input: 'Reply only with OK.' })
console.log(model, reply.output_text)
JS
```

### 接入客户端

| 客户端 | 接入方式 |
| --- | --- |
| OpenAI 兼容客户端 | Base URL 填 `http://127.0.0.1:18741/v1`，API Key 填 `.local/dsh.token` 的**文件内容**。模型 ID 从 `GET /v1/models` 的返回结果中选择。 |
| DSH | 运行 `node dsh.mjs web`，启动器会自动传入密钥并打开网页。 |
| Codex CLI 或桌面版 | 运行 `node codex-local.mjs install`，将提供商添加到 `~/.codex/config.toml`。随后运行 `codex -p local-dsh`，或在桌面版新建对话时选择 **ModelPort**。 |
| Pi | 按 [Pi 接入说明](docs/GUIDE.zh-CN.md#pi) 启动只读配置。 |

## 常用功能

- **多轮对话**可使用流式输出、工具调用和长上下文压缩。客户端决定是否执行工具。
- **用量管理**支持按用户排队、按密钥统计。打开 `.local/monitor.html` 可查看延迟、提示缓存命中率和 Token 用量。请勿分享面板链接。
- **断流续传**可通过 `node client-link.mjs` 启用。将客户端地址改为 `http://127.0.0.1:18742/v1` 后，若续传服务与网关短暂断开，可从缓冲区续读，无需重新发送提示词。
- **多媒体处理**支持图片输入和生成。安装可选依赖后，可在本机提取视频帧、转写音频，再将结果发给模型。

运行 `npm test` 可离线测试，无需登录。运行 `npm run ci:check` 可执行完整的项目检查。

**详细文档** · [API](docs/API.md) · [客户端与排障](docs/GUIDE.zh-CN.md) · [多媒体](docs/MEDIA-V2.md) · [用量与额度](docs/MONTHLY.md)

[MIT 许可证](LICENSE)
