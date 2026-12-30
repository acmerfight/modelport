---
metadata:
  change-policy: >-
    Keep Markdown changes in a separate documentation-only pull request for review and approval.
---

# ModelPort

[English](README.md) · 简体中文

**已有个人 Key？[配置 Codex](https://chat.strayhum.com/setup)**

完全退出 Codex，复制页面上的安装命令到终端，等提示出现再粘贴 Key。重新打开 Codex，新建对话即可使用。无需启动本地网关或手动添加提供商。[使用与排障](docs/guides/CODEX.md) · [其他客户端](docs/guides/API.md#其他-agent-接入托管网关)

## 自建网关

ModelPort 让编程助手和脚本通过同一个本地地址调用 OpenAI 模型。支持 Responses、Chat Completions 和部分 Anthropic Messages 接口。**可直接在浏览器完成 Codex 授权，无需安装 Codex CLI。**

网关在本机运行，推理请求发往 OpenAI，消耗所登录账号的额度。请只在本机使用，勿分享 `apps/gateway/.local/` 中的凭证、日志或监控链接。

网关与发 Key 服务位于 [apps/gateway](apps/gateway)，[网页聊天与管理端](apps/web/README.md) 位于 `apps/web`。两者共享协议和测试工具，可独立启动。以下命令在仓库根目录运行。

### 启动本地网关

在 Bash 或 Zsh 中使用 nvm 安装仓库指定的 Node.js 版本。运行登录命令后，在浏览器中确认授权，再启动网关。

```sh
git clone https://github.com/acmerfight/modelport.git
cd modelport
nvm install
npm ci --ignore-scripts
npm start -- login --codex-oauth
npm start -- --codex-oauth
```

网关在后台运行。首次授权后，直接运行 `npm start` 即可复用此模式。ModelPort 会自动刷新凭证。运行 `npm start -- status` 查看登录状态、当前模式和进程 ID。

### 发出第一个请求

在仓库根目录运行以下命令。它会选择第一个可用模型，预期输出为模型 ID 和 `OK`。

```sh
node --input-type=module <<'JS'
import { readFileSync } from 'node:fs'
import OpenAI from 'openai'

const client = new OpenAI({
  baseURL: 'http://127.0.0.1:18741/v1',
  apiKey: readFileSync('apps/gateway/.local/dsh.token', 'utf8').trim(),
  maxRetries: 0,
})

const { data } = await client.models.list()
const model = data[0].id
const reply = await client.responses.create({ model, input: 'Reply only with OK.' })
console.log(model, reply.output_text)
JS
```

### 接入本地网关

| 客户端 | 接入方式 |
| --- | --- |
| OpenAI 兼容客户端 | Base URL 填 `http://127.0.0.1:18741/v1`，API Key 填 `apps/gateway/.local/dsh.token` 的**文件内容**。模型 ID 从 `GET /v1/models` 的返回结果中选择。 |
| DSH | 运行 `npm run dsh -- web`，启动器会自动传入密钥并打开网页。 |
| Codex CLI 或桌面版 | 运行 `npm run codex-local -- install`，将提供商添加到 `~/.codex/config.toml`。随后运行 `codex -p local-dsh`，或在桌面版新建对话时选择 **ModelPort**。 |
| Pi | 按 [Pi 接入说明](docs/guides/GUIDE.zh-CN.md#pi) 启动只读配置。 |

## 登录方式

| 启动命令 | 凭证来源 | 功能 |
| --- | --- | --- |
| `npm start -- --codex-oauth` | 上面的独立 Codex 授权 | 支持输出上限和月套餐密钥 |
| `npm start -- --codex` | 复用本机 Codex 的 `auth.json` | 同上 |
| `npm start -- --oauth` | 先运行 `npm start -- login` 连接 ChatGPT 订阅 | 仅限本机所有者。默认忽略输出上限，不支持图片生成 |

切换模式前，先按[排障指南](docs/guides/GUIDE.zh-CN.md#常见问题)停止现有网关。退出独立 Codex 授权用 `npm start -- logout --codex-oauth`。本机所有者密钥不计套餐积分，按月计量请使用[独立套餐密钥](docs/guides/MONTHLY.md)。

## 常用功能

- **多轮对话**可使用流式输出、工具调用和长上下文压缩。客户端决定是否执行工具。
- **用量管理**支持按用户排队、按密钥统计。打开 `apps/gateway/.local/monitor.html` 可查看延迟、上游报告的缓存命中率和 Token 用量。请勿分享面板链接。
- **断流续传**可通过 `npm run client-link` 启用。将客户端地址改为 `http://127.0.0.1:18742/v1` 后，若续传服务与网关短暂断开，可从缓冲区续读，无需重新发送提示词。
- **多媒体处理**支持图片输入和生成。安装可选依赖后，可在本机提取视频帧、转写音频，再将结果发给模型。

运行 `npm test` 可离线测试，无需登录。运行 `npm run ci:check` 可执行完整的项目检查，Worker 预演需要 Bash 和 jq。线上环境请参阅[发布与回滚](docs/guides/DEPLOYMENT.md)。

**详细文档** · [API](docs/guides/API.md) · [客户端与排障](docs/guides/GUIDE.zh-CN.md) · [多媒体](docs/guides/API.md#多模态实测) · [用量与额度](docs/guides/MONTHLY.md)

[贡献](docs/CONTRIBUTING.md) · [使用支持](SUPPORT.md) · [安全报告](SECURITY.md) · [开发与验收](docs/README.md) · [MIT 许可证](LICENSE)
