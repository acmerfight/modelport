---
metadata:
  change-policy: >-
    Keep Markdown changes in a separate documentation-only pull request for review and approval.
---

# 用 ModelPort API Key 在 Codex 里搜索、生图和改图

已有可用的 ModelPort API Key 就可以继续用。Codex CLI 和桌面端通过同一个模型提供商对话，再通过 ModelPort 的本地 [MCP 服务](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)调用三项工具。只填 API 地址和 Key 不能保证 Codex 会发起这些工具调用。无需改动 Codex，也不用在本机登录或启动网关。

## 1. 准备密钥和模型

让启动 Codex 的进程能读取环境变量 `MODELPORT_API_KEY`。建议使用本机的密钥管理工具。不要把密钥写进仓库、配置示例、提示词或命令历史。macOS 从 Dock 启动的应用可能读不到终端里的环境变量。完全退出应用，从已获得密钥的环境启动，或为应用单独配置安全的环境变量注入。

已经配好 ModelPort 的用户可以保留原有提供商设置，确保工具也能读到同一把 Key，然后直接做第 2 步。新用户在 `~/.codex/config.toml` 中合并以下配置。如已设置 `CODEX_HOME`，编辑该目录下的 `config.toml`。前三行是顶层设置，放在第一个表头之前。已有同名设置时修改原值，避免重复定义。

```toml
model_provider = "modelport"
model = "gpt-6.3-astra"
model_reasoning_effort = "medium"

[model_providers.modelport]
name = "ModelPort"
base_url = "https://api.strayhum.com/v1"
wire_api = "responses"
env_key = "MODELPORT_API_KEY"
request_max_retries = 0
stream_max_retries = 0
stream_idle_timeout_ms = 300000
```

对话和工具都需要选套餐允许的模型。工具默认使用 `gpt-6.3-astra`。如果只开通了 `gpt-6.2-sol`，将上面的 `model` 和环境变量 `MODELPORT_MODEL` 都设为 `gpt-6.2-sol`。在对话中切换模型不会自动切换工具模型。

## 2. 安装一次工具

下面以 macOS 或 Linux、Git 和 nvm 为例。先核对仓库和版本。这个本地服务会接触你的 Key，并把工具请求发给 `https://api.strayhum.com/v1`。在自己的私人目录安装，保留这个目录和 Node 版本。

```sh
git clone https://github.com/acmerfight/modelport.git "$HOME/modelport"
cd "$HOME/modelport"
git switch --detach 8259742c12ccb0ebec9f31e3757c14ee84d105f6
nvm install
npm ci --workspace apps/gateway --omit=dev --ignore-scripts
node apps/gateway/src/cli/codex-tools.ts --config
```

最后一条命令只打印包含本机绝对路径的 `[mcp_servers.modelport]` 配置。将输出完整放在同一份 `config.toml` 末尾，已有同名区块时替换它。更换安装目录或 Node 版本后重新生成。升级时先核对新提交，再重新安装锁定的依赖并生成配置。

执行 `codex mcp list` 确认 `modelport` 已启用。重启桌面应用并新建对话。两个客户端使用同一个 `CODEX_HOME` 时只需配置一次。如果希望仅在 ModelPort 对话使用这些工具，可使用专用的 `CODEX_HOME`。同一配置内的其他提供商也可能看到 MCP 工具。按需批准具体调用，尤其要核对上传的文件和搜索内容。

## 3. 验证三项任务

以下操作会消耗套餐点数。先确认工具调用记录里出现了 `modelport`，再看结果。

| 在同一对话中发送 | 应看到的结果 |
| --- | --- |
| 请通过 ModelPort 的 `web_search` 查询 Node.js v24.0.0 的发布日期，附上官网链接。 | 答案附有可打开的 nodejs.org 来源。 |
| 请通过 ModelPort 的 `generate_image` 生成一张蓝色背景的橙色球图片，给出本地路径。 | 返回新 JPEG 的绝对路径，可以在本机打开。 |
| 请通过 ModelPort 的 `edit_image` 编辑刚才那张图，把球改成绿色，保留蓝色背景。 | 返回另一个 JPEG 路径，原图保留。 |

图片写入当前用户的 `~/.modelport-images/`。编辑已有图片时，把允许上传的 PNG 或 JPEG 文件复制到这个私人目录，只传文件名，例如 `ball.jpg`。文件不超过 5 MiB，主文件名限 1 到 96 个英文字母、数字、下划线或连字符，扩展名为 `.png`、`.jpg` 或 `.jpeg`。不接受路径、符号链接或多重硬链接。对话附件不会自动复制到这个目录。清理本地图片时只删除自己不再需要的文件。

## 无人值守的 CLI 任务

交互式 `codex` 会展示待执行的工具和参数。核对后选择本次允许即可。`codex exec` 没有交互确认窗口。工具被取消时，模型仍可能返回文字或链接，进程也可能正常退出。自动化应核对 `--json` 事件中 `mcp_tool_call` 的服务名、工具名、完成状态和实际结果。

以 Codex CLI 0.177.4 为例，仅在可信的自动化任务中，使用[独立配置和单工具授权](https://learn.chatgpt.com/docs/config-file/config-reference)。在 `config.toml` 同目录新建 `mp-search.config.toml`，先放入第 2 步打印的完整 `[mcp_servers.modelport]` 区块，紧接着追加以下内容。不要把这段持久授权写入日常使用的配置。

```toml
enabled_tools = ["web_search"]

[mcp_servers.modelport.tools.web_search]
approval_mode = "approve"
```

在可信的项目目录运行以下命令。仅在选用该配置时，ModelPort 工具中只有搜索可用且无需交互确认。其他 MCP 服务和客户端内置工具保留各自的权限设置。

```sh
codex exec -p mp-search --sandbox read-only --json '只用 ModelPort 的 web_search 查询 Node.js v24.0.0 发布日期，附官网链接。'
```

需要自动生图或改图时，分别创建 `mp-image.config.toml` 或 `mp-edit.config.toml`，使用同样的完整服务区块，把上例两处 `web_search` 都换成 `generate_image` 或 `edit_image`，启动时选 `-p mp-image` 或 `-p mp-edit`。自动改图允许读取并上传私人图片目录中符合条件的图片。仅在该目录只含获准上传的文件、输入可信且有消费上限时使用。任务结束后删除不再需要的专用配置。

## 常见问题

- **能聊天但没有工具**。检查当前使用的配置文件、MCP 区块、Node 和脚本路径，以及启动进程能否读取非空的 `MODELPORT_API_KEY`。`codex mcp list` 能确认注册情况，实际调用才能验证额度和权限。
- **模型拒绝或额度不足**。确认 Key 仍有效、模型已开通，并查看[套餐用量](MONTHLY.md)。对话和工具各自发出请求并按实际用量结算，图片工具也会计入用量。
- **改图失败**。确认图片归当前用户所有，目录只有当前用户可访问，文件符合上面的格式和大小要求。工具不读取其他目录。
- **取消或超时**。先检查输出目录和 `GET /v1/usage` 的待结算情况。上游可能已经开始推理，避免立即重发造成重复消费。
- **停止使用**。从配置移除 `[mcp_servers.modelport]` 并重启客户端，再按需清理安装目录。保留提供商配置即可继续对话。
