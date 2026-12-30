---
metadata:
  change-policy: >-
    Keep Markdown changes in a separate documentation-only pull request for review and approval.
---

# 用一把 ModelPort Key 配好 Codex CLI 和桌面端

准备好个人 API Key，完全退出本机的 Codex。选下面对应系统的命令，整段复制到终端运行一次。提示输入时粘贴 Key 并回车，输入不会回显。重启 CLI 和桌面应用，在新对话里使用。不要把 Key 发给模型、贴进命令行或写进项目。

安装程序会验证 Key、套餐和可用工具，自动选择支持搜索、生成和编辑图片的模型。已有 Codex 客户端的用户无需安装 Node、克隆仓库、填写 Base URL、编辑 TOML 或另行注册 MCP。图片工具的调用仍由 Codex 按你的权限策略征求同意。

使用其他 Agent 时，请先看[托管网关接入方式](API.md#其他-agent-接入托管网关)。

## 下载和配置

以下命令下载 [v1.0.0 发布包](https://github.com/acmerfight/modelport/releases/tag/codex-v1.0.0)，先用固定的 SHA-256 校验，再从用户目录运行。无需管理员权限。只在自己信任的终端执行。若系统或组织策略禁止运行，请联系管理员。

### macOS 和 Linux

在 macOS 的「终端」或 Linux 的 Bash 中运行。支持 Apple 芯片和 Intel Mac。Linux 版面向 x86-64 桌面，需要 OpenSSL 3、D-Bus 和已解锁的 Secret Service。

```sh
(
  set -eu
  umask 077
  case "$(uname -s)-$(uname -m)" in
    Darwin-arm64) asset=macos-arm64; sha=e0d349dc1538df06a5210a0446d8c602e7e29c17b0c96fbcd87db1be4506851e ;;
    Darwin-x86_64) asset=macos-x64; sha=9963a21cdcd8b6ae1e1df94b0eb50c6e70de0b44db07b49fe33e875fc75f0807 ;;
    Linux-x86_64) asset=linux-x64; sha=899eca1c424f2676def7017461452dd0ae2b892fe15f2aad9e76d75c7fb21ad5 ;;
    *) echo "Unsupported platform"; exit 1 ;;
  esac
  dir="$HOME/.local/share/modelport-codex"
  mkdir -p "$dir"
  tmp=$(mktemp "$dir/download.XXXXXXXX")
  trap 'if [ -f "$tmp" ]; then unlink "$tmp"; fi' EXIT
  curl -fsSL --proto '=https' --max-time 180 "https://github.com/acmerfight/modelport/releases/download/codex-v1.0.0/modelport-$asset" -o "$tmp"
  if [ "$(uname -s)" = Darwin ]; then
    printf '%s  %s\n' "$sha" "$tmp" | shasum -a 256 -c -
  else
    printf '%s  %s\n' "$sha" "$tmp" | sha256sum -c -
  fi
  chmod 700 "$tmp"
  mv -f "$tmp" "$dir/modelport"
  "$dir/modelport" setup
)
```

### Windows x64

在 PowerShell 中运行。

```powershell
& {
    $ErrorActionPreference = 'Stop'
    $dir = Join-Path $env:LOCALAPPDATA 'ModelPort-Codex'
    New-Item -Path $dir -ItemType Directory -Force | Out-Null
    $tmp = Join-Path $dir ([guid]::NewGuid().ToString())
    $exe = Join-Path $dir 'modelport.exe'
    try {
        Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/acmerfight/modelport/releases/download/codex-v1.0.0/modelport-windows-x64.exe' -OutFile $tmp -TimeoutSec 180
        if ((Get-FileHash -Path $tmp -Algorithm SHA256).Hash -ne 'ac8c4b69fc24f2796f80371ab3ba1bf243635bf2bddf860c0230492ebbcc5758') {
            throw 'Checksum mismatch'
        }
        Move-Item -LiteralPath $tmp -Destination $exe -Force
        & $exe setup
    } finally {
        if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp }
    }
}
```

## 试一次

1. 在 CLI 或桌面端输入「请联网查 Node.js 24.0.0 的发布日期，附上 nodejs.org 的官方链接」。检查原生搜索记录和来源。
2. 输入「请用 ModelPort 生成一张蓝底橙色球体的图片，给出保存路径」。确认工具名为 `generate_image`。
3. 继续输入「用 ModelPort 把刚才的橙球改成绿色，保留蓝色背景」。确认工具名为 `edit_image`，并核对新文件与原图。也可以在另一个客户端提供第一张图的文件名。

每次调用会消耗同一套餐的点数。图片另存为本机 `~/.modelport-images/` 中的 JPEG。要编辑已有图片，请将要上传的文件复制到该目录，再指定文件名。支持单张不超过 5 MiB 的 JPEG 或 PNG，扩展名前可用 1 到 96 个英文字母、数字、下划线或短横线。不能传绝对路径、子目录、符号链接或硬链接。改图会上传所选图片，请先确认有权处理。

## 配置范围和排查

- 两端读取同一个 `CODEX_HOME` 时只需要配置一次，通常是 `~/.codex`。从 Dock 启动的应用可能不继承终端里的自定义目录。远程主机和独立用户账户各有自己的凭据存储。
- 客户端的 [provider auth 命令](https://developers.openai.com/codex/config-reference/)读取 macOS 钥匙串、Windows 凭据管理器或 Linux Secret Service。配置文件只引用客户端的绝对路径和本地标识。请保留安装目录和 Codex 目录里的 `.modelport-*.json` 恢复记录。
- 新配置默认启用实时搜索。已有的 `web_search` 偏好会保留。如果搜索不可用，请检查它是否为 `disabled`、项目策略和当前模型授权。图片通过 [Codex 支持的 MCP](https://developers.openai.com/codex/mcp/) 调用，可用 `codex mcp list` 检查 `modelport`。同一配置中切换提供商后图片工具仍可能可见。
- 收到 `invalid_api_key` 时先确认 Key 有效。`no_compatible_model` 表示套餐没有同时满足三项要求的模型。遇到凭据存储未解锁、配置冲突或受管策略限制时，先检查本机配置。不在命令中传密钥。
- 只有网关明确拒绝预留且尚未发起推理的 `quota_reserved` 请求会以原幂等键有限重试。超时、断线或结果不确定时，请先核对图片目录和 [用量](API.md)，避免重复消费。

## 换 Key 或移除

重新运行安装命令可更换 Key。移除时完全退出 Codex，然后运行对应命令。

```sh
"$HOME/.local/share/modelport-codex/modelport" uninstall
```

```powershell
& "$env:LOCALAPPDATA\ModelPort-Codex\modelport.exe" uninstall
```

移除操作恢复安装前受影响的设置并删除本机凭据，保留图片和其他配置。确认成功后可删除安装目录。服务端撤销 Key 需要单独操作。
