---
metadata:
  change-policy: >-
    Keep Markdown changes in a separate documentation-only pull request for review and approval.
---

# ModelPort Chat

每个邮箱对应一份套餐。用户通过邮箱和密码登录，可按轮选择模型，上传图片、文档、录音或视频，查询聊天记录和剩余额度。可选的个人 API Key 与网页共用额度，支持独立撤销。

[项目结构与类型检查](../../docs/README.md)

## 本地启动

从仓库根目录执行，使用 `.nvmrc` 中的 Node.js 版本。

```sh
npm ci --ignore-scripts
npm run setup:local
```

首次设置会在 `apps/web/.dev.vars` 生成本地凭证，并从 Hugging Face 下载固定版本的 [Whisper Tiny](https://huggingface.co/Xenova/whisper-tiny) 到 `apps/web/.local/voice`，约 42 MB，逐文件核验 SHA-256。可用 `npm run setup:voice -w apps/web` 续传。

仅在首次配置全新本地网关时执行以下命令。它将管理凭证写入仅当前用户可读写的文件，已有文件会阻止写入。已有网关请将其管理凭证填入 Web 的 `MODELPORT_MANAGEMENT_KEY`。此凭证可以管理账号，切勿交给用户。

```sh
(
  umask 077
  set -eC
  mkdir -p apps/gateway/.local
  sed -n 's/^MODELPORT_MANAGEMENT_KEY=//p' apps/web/.dev.vars > apps/gateway/.local/management.token
)
npm start -- login --codex-oauth
npm start -- --codex-oauth
npm run dev
```

再次启动时执行 `npm start` 和 `npm run dev`。开发服务器会构建前端、应用本地 D1 迁移并启动 Worker。修改前端后重新启动。Ctrl+C 停止 Web，网关独立在后台运行。

1. 打开[管理入口](http://127.0.0.1:8787/admin)，账号是 `admin`，密码为 `apps/web/.dev.vars` 中的 `ADMIN_PASSWORD`。
2. 核实邮箱归属，开通套餐或关联已有套餐。按需签发个人 API Key，明文仅显示一次。
3. 通过安全渠道把初始密码交给用户。在独立浏览器配置文件中打开[聊天页](http://127.0.0.1:8787/)，用邮箱和初始密码直接登录。登录后可在账号设置中改密。改密会结束当前会话，重新登录后再提问和核对额度。
4. 单独撤销个人 Key 后仍可使用网页。停用成员会同时停用网页和 API。停用中会自动重试，期间无法登录。启用中若网关结果不明，先手动完成停用，确认状态后再启用。

本地地址仅在运行服务的电脑可用。管理页与会员页使用同一个登录系统。没有公开注册。请勿把 Wrangler 开发端口暴露给公网。

## 选择模型和附件

输入框下方可切换本轮模型。点「添加附件」、拖放文件或粘贴图片，检查附件后发送。可在读取时取消，也可以移除已添加的文件。只发送附件时会自动请求概括要点。

| 类型 | 浏览器如何处理 |
| --- | --- |
| JPG、PNG、WebP、GIF | 缩放后发送静态图，动画只取首帧 |
| TXT、MD、CSV、TSV、JSON | 按 UTF-8 读取文本，原文件最多 200,000 字节 |
| DOCX、XLSX、PPTX | 提取文字和表格数据，忽略嵌入图片 |
| PDF | 1 至 5 页发送页面图和文字，6 至 24 页要求每页都有可提取文字，仅发送文字 |
| WAV、MP3、M4A、OGG、AAC、FLAC | 在浏览器内将语音转成文字，无法分析音乐和音色 |
| MP4、WebM、MOV、M4V | 按时间均匀抽取 2 至 6 帧并转写语音。若显示「仅画面」，回答不包含音轨信息 |

每轮最多 4 个不同文件名的附件，单个最大 25 MB，音视频每段最多 2 分钟。解码取决于浏览器支持的编码。处理后总计最多 48,000 个 UTF-16 码元和 10 张图，附件 JSON 最长 520 万个码元。长视频的短暂事件可能漏掉，建议截取重要片段。

发送后，网关会收到文件名、提取的内容和本轮问题。聊天历史保存问答、模型、引用、生成的图片以及附件的名称和类型。原文件和从中提取的内容不会单独保存。回答可能包含文件信息。若要再次核对原件，请重新添加附件。

## 数据和计费

- 当前选择按成员保存，每个模型的推理强度单独保存。切换模型不会清空其他模型的设置。重新登录时只展示网关当前授权的模型和可用档位。
- 管理员看到的成员状态分为已启用、已停用、启用中和停用中。两种过渡状态都会让旧会话失效。只有停用中记录重试时间和重试次数。
- 本地设置将 `MODELPORT_URL` 指向 `http://127.0.0.1:18741/v1`，与 `wrangler.jsonc` 中的本地默认值一致。改用自有网关时请指向可信的 `/v1` 地址。真实问答会将当前会话上下文发送给网关并消耗套餐额度。
- Worker 使用用户绑定的 Key 从 `GET /v1/models` 获取模型列表，从 `GET /v1/usage` 获取套餐，从 `GET /v1/capabilities` 获取工具与推理档位。保存偏好和发送消息时都会核验当前模型权限与所选档位。发送通过核验后调用 `POST /v1/responses`。ModelPort 负责额度预留、计费和结算。Web 仅展示网关返回的数据。余额不足以覆盖最低预留时，即使仍有余量也可能收到 402。
- 用户密码经加盐派生，登录 Cookie 为 HttpOnly。服务端保存会话摘要与按账号绑定的 AES-GCM 密文。管理员可查看用量，管理接口不提供用户对话读取能力。拥有主机、数据库或密码重置权限的人仍须受信任。
- 账号、会话及聊天文本保存在本机 `apps/web/.wrangler/state`。聊天文本不是端到端加密。请保护数据库与 `.dev.vars` 并分开备份。重复执行 `setup:local` 不覆盖已有文件，丢失 `API_KEY_ENCRYPTION_KEY` 将导致旧 Key 无法解密。
- 单次提问最多 12,000 个 UTF-16 码元，每个对话最多 100 轮，历史列表显示最近 200 个对话。生成中断不会自动重发。已生成的内容可能计费，重试前请先查看历史与额度。

生成期间每个对话只允许一个请求持有占用。点击停止只会释放本次占用。若回答已提交，服务端返回 `409 changed`，页面通过历史确认结果。遇到流中断或超时也先检查历史，避免重复发送和计费。

## 渲染与业务状态

以发送消息为例，组件收集输入并转发用户操作，视图订阅 Zustand 快照。视图模型根据草稿、模型、套餐和进行中的工作决定能否提交，发起请求，处理取消和不确定的结果。按钮是否可用从同一组事实计算。页面重新渲染不会重复发送消息。焦点、滚动和图片预览随 DOM 元素创建和释放。

具体约束见 [Web 工程规则](AGENTS.md)。修改此类交互后，按[浏览器验收](../../docs/TESTING.md#web-手工回归)复核刷新、切换账号与窄屏操作。

## 工程检查

```sh
npm run ci:check -w apps/web
```

检查包含严格 TypeScript、Biome、源码规则、依赖边界、Knip、BDD 和前端构建。BDD 使用统一虚拟时钟、内存数据库与有状态的测试网关，无需真实 Key。详见 [AGENTS.md](AGENTS.md)。

本地 D1 使用占位 ID。Web 全量检查需要 Bash 和 jq，发布预演使用示例域名。线上配置只在受保护的 GitHub 环境中注入。详见[发布与回滚](../../docs/guides/DEPLOYMENT.md)。
