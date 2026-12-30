---
metadata:
  change-policy: >-
    Keep Markdown changes in a separate documentation-only pull request for review and approval.
---

# 多模态实测（升级前基线）

后续已加入转写、视频抽帧、单图端点和套餐计量。当前支持范围请看[新版验收记录](MEDIA-V2.md)。

2026-12-26 · gpt-6.3-astra · low · 请求结果（`audit-results/multimodal/api.json`） · 图片解码与客户端记录（`audit-results/multimodal/verification.json`）

## 生成图片

通过主代理 18741 的 Responses 接口测试。普通请求原先返回 400 invalid_value（`audit-results/multimodal/generation-before.json`）。上游检查附加工具块的 ID 格式，代理合成的 UUID 不符合要求。现将 image_generation 放在顶层 tools，省略这条路径上由代理生成的前缀 ID，保留客户端显式传入的条目。修复前后的样本共得到三张真实图片，均已解码为 1254 × 1254 PNG。

| 调用 | 结果 | 用时 |
| --- | --- | ---: |
| 携带原生工具块的诊断请求 | 图片（`audit-results/multimodal/native.png`） · 记录（`audit-results/multimodal/generation-native.json`） | 23.73 秒 |
| 标准 Responses | 图片（`audit-results/multimodal/generated.png`） · 记录（`audit-results/multimodal/generation.json`） | 29.47 秒 |
| 18742 续传入口上的标准 Responses SSE | 图片（`audit-results/multimodal/generated-stream.png`） · 事件类型（`audit-results/multimodal/generation-stream.json`） | 29.98 秒 |

三次用同一提示词。标准请求得到的 PNG 重新作为输入发送，模型正确识别兔子和橙子。SSE 收到 image_generation_call.completed、output_item.done、response.completed 和结束标记。没有人为切断生图流，单张结果可能超过 1 MiB 的续传窗口。三次调用均走本机代理，未用其他生成服务替代。

> Use the image generation tool to generate one square image. A small white ceramic rabbit figurine beside a single bright orange on a matte teal background, gentle side lighting and long shadows, minimalist studio product photo, no text.

使用 POST /v1/responses，读取 output 数组中 type 为 image_generation_call 的 result 并按 Base64 解码。独立的 /v1/images/generations 实测 404。此处验证的是代理能力，未验证每个 Agent 的 UI 都有生图工具。生图使用主代理本机凭证。当前账本按模型上报的 Token 用量计点，未单独核算图片工具成本，不能据此估算套餐生图成本。

```json
{
  "model": "gpt-6.3-astra",
  "reasoning": {"effort": "low"},
  "input": "Generate a picture of a white ceramic rabbit beside an orange.",
  "tools": [{"type": "image_generation"}],
  "tool_choice": {"type": "image_generation"},
  "stream": false
}
```

## 本地媒体

| 测试内容 | 实际结果 |
| --- | --- |
| 单图（`audit-results/multimodal/card.png`） | Responses、Chat Completions、Messages 均返回 KX-572 BLUE TRIANGLE |
| JPEG（`audit-results/multimodal/second.jpg`） 与 PNG 多图输入 | 经 18742 正确返回 RB-381、KX-572，顺序正确 |
| 6 秒 MP4（`audit-results/multimodal/clip.mp4`） | Chat video_url、Responses input_video 和 input_file 均为 400 |
| WAV 语音（`audit-results/multimodal/voice.wav`） | Chat 和 Responses 的 input_audio 为 400，/v1/audio/transcriptions 为 404 |
| 本机抽帧 | FFmpeg 读取视频第 1、3、5 秒。三张图的编号、颜色和形状全部正确 |
| 本机转写 | faster-whisper small 分别转写 WAV 和 MP4 音轨，两次结果（`audit-results/multimodal/transcript.json`）均包含 Silver Mountain 和发车时间 7 |
| 画面与声音结合 | 提交三帧和音轨转写，正确回答中间帧编号 TM-639、口令和时间 |

所有素材均为新建测试数据。原始视频和音频请求在本地被拒绝。抽帧后的图片和转写文本会发送到模型。抽帧与转写在测试脚本里完成，代理不会自动解码媒体，也没有验证长视频、快速运动、多人对话或实时音频。

## 真实客户端

OpenCode、VS Code Copilot、OpenClaw 各跑四轮、各 10 次请求。使用隔离配置、Chat Completions 和临时账本，显式启用视觉能力。三者均通过读文件工具识别单图，都无法直接从 MP4 与 WAV 读取目标信息。提供三张抽帧图片和音轨转写后，均按顺序给出 PN-284、TM-639、JV-417、SILVER MOUNTAIN、7。三组无待结算项。图像计数包含重放的历史图片。

Copilot 首次把图片放在 tool 消息中时触发 400 和重试。已修复工具结果转换，保留原调用 ID，继续拒绝远程图片地址。复测图片轮一次工具调用、两次成功请求。三个客户端的测试均只修改临时配置。

## 复测

以下脚本从 `apps/gateway` 目录运行。

- 使用现有样本可直接运行 `node tools/acceptance/verify-multimodal.ts`。它会向真实上游发起请求，并检查不支持的端点和内容类型是否被拒绝。
- 生图使用 `node tools/acceptance/verify-image-generation.ts`，可加 `--stream` 测试 18742，或加 `--native` 测试原生工具块。会消耗额度并覆盖对应的测试输出。
- 在 macOS 重新生成素材可用 `.local/mm/venv/bin/python tools/acceptance/media-fixtures.py`。依赖 Pillow、imageio-ffmpeg、faster-whisper、NumPy、系统语音和已缓存的 small 模型。
- 运行 `node tools/acceptance/agent-acceptance.ts opencode media`，另两款替换为 vscode 和 openclaw。将三次打印的目录按 opencode、vscode、openclaw 的顺序传给 `.local/mm/venv/bin/python tools/acceptance/check-multimodal.py`。检查器会核对代理响应、实际输出、图片解码和账本。
