---
metadata:
  change-policy: >-
    Keep Markdown changes in a separate documentation-only pull request for review and approval.
---

# 用个人 Key 配置 Codex

**[打开配置页](https://chat.strayhum.com/setup)**。请在已安装 Codex 桌面版或 CLI 的电脑上操作。无需登录 ModelPort 网页、添加网关或填写环境变量。

1. 保存工作，完全退出 Codex。Mac 上按 ⌘ Q。确认稍后仍能取到 Key，复制安装命令会覆盖剪贴板。
2. 选择电脑系统，点「复制安装命令」。在终端或 PowerShell 粘贴并回车。Mac 自动识别 Apple 芯片和 Intel。复制失败时展开「查看命令」，手动复制整段。
3. 等终端显示「ModelPort API Key」再粘贴个人 Key 并回车。输入时不显示字符。请勿将 Key 贴进网页、对话框或命令行参数。
4. 看到「个人 Key 验证通过」后，重新打开 Codex 并新建对话。桌面版和 CLI 使用相同配置目录时只需设置一次。

安装命令下载并校验指定版本的安装包。Key 存在系统凭据库里。安装会把 ModelPort 设为默认提供商，保留已有搜索偏好。请保留程序安装目录和 Codex 目录里的恢复记录。Windows 支持 x64。Linux 支持 x86-64 桌面，需要 OpenSSL 3、D-Bus 和已解锁的 Secret Service。

## 确认能用

配置检查不消耗点数。终端会显示模型、搜索设置、检测到的图片工具、可用点数和到期时间。时间按 UTC 显示，北京时间加 8 小时。之后的对话与工具调用共用套餐。

- **搜索**　试试「请联网查北京今天的天气，附上来源」。查看搜索记录和来源链接。
- **生图**　试试「请用 ModelPort 生成一张蓝底橙球的图片」。按 Codex 提示确认工具调用。如果没有缩略图，点「查看图片」。点「下载原图」保存 JPEG。
- **改图**　把一张本地 JPEG 或 PNG 拖入对话，输入「请用 ModelPort 把球改成绿色」。只上传有权处理的图片，单张不超过 5 MiB。

图片不会自动保存到本机。预览和原图链接最多保留 15 分钟，可能提前失效。请及时下载，勿转发链接。超时或断线后先[核对用量](API.md)，避免重复扣点。

## 服务速度

ModelPort 只支持 Standard。仍可选择当前模型支持的推理强度，例如 High。调整速度时无需更换 Key、模型或推理档位。Codex 显示哪些速度选项取决于客户端和模型目录，具体操作见 [Codex 速度设置](https://learn.chatgpt.com/docs/agent-configuration/speed)。

## 遇到问题

| 看到的情况 | 下一步 |
| --- | --- |
| 提示 `unsupported_service_tier` | 桌面端在模型或推理选择器中把速度设为 Standard。CLI 若已开启 `/fast` 或 `/ultrafast`，重复当前已开启的命令即可关闭。使用自定义配置时移除速度覆盖。被拒的这次请求不会扣点。 |
| 安装包暂时无法验证 | 点「重新检查」。请勿改用旧版或跳过校验。 |
| Key 无效 | 重新粘贴完整个人 Key，直接回车可退出。连续三次失败后可按下方说明重试。 |
| 提示缺少 `MODELPORT_API_KEY` | 完全退出后运行配置页的安装命令，再新建对话。不要把 Key 填进「API 密钥环境变量」。 |
| 已配置但没有工具 | 确认两个客户端使用同一 `CODEX_HOME`，通常是 `~/.codex`。检查网络和代理能否访问网关。搜索关闭时检查 Codex 的搜索偏好。 |
| 系统阻止安装或凭据库无法访问 | 解锁系统凭据库。受管设备请联系管理员。 |

## 重试、换 Key 或移除

完全退出 Codex。已下载程序时，先在[配置页](https://chat.strayhum.com/setup)选择电脑系统，展开「换 Key 或移除配置」，复制对应命令。换 Key 不需要重新下载。移除会恢复安装前受影响的设置并删除本机凭据。服务端撤销 Key 需单独操作。

[其他客户端接入方式](API.md#其他-agent-接入托管网关)
