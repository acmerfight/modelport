---
metadata:
  change-policy: >-
    Keep Markdown changes in a separate documentation-only pull request for review and approval.
---

# 多模态接入与验收

以下为首轮实测。最新的附件有效期、限额、预留和重启策略请看[接口文档](../guides/API.md)及[多用户复测](FAIRNESS.md)。

2026-12-26 · 本机 · gpt-6.3-astra · low

DSH 属于 P0。使用独立月套餐时通过 5 轮，重启后用本机所有者 Key 直连 `http://127.0.0.1:18741/v1` 又通过 5 轮。固定端口实测（`audit-results/media-v2/dsh-fixed.json`）共 6 次模型请求，输入 41,358 个 Token，缓存命中 33,872 个，命中率 81.90%。首次检查脚本误读了仅隔离测试会记录的返回模型字段。修正后从新会话完整重跑，固定端口核对请求模型、推理档位、实际回答和用量。

## 如何发送本地附件

账号和地址配置见[接入说明](../guides/API.md)。网关只监听本机。客户端支持内嵌输入时，直接发送附件字节。若客户端只会发送文本，在能访问原始文件的一端运行上传命令。

```sh
npm run media-upload -- ./meeting.mp4 ./voice.wav
```

默认使用本机所有者 Key。套餐用户要同时提供环境变量 `MEDIA_BASE_URL` 和 `MEDIA_API_KEY`，与目标 Agent 使用同一地址和 Key。逐行复制命令输出的 `[[media:file-…]]` 引用到用户消息中。这个文本标记是网关扩展。仅向 Agent 输入一个文件路径无法触发代理读取磁盘。

- `POST /v1/files` 使用 multipart 的 `file` 字段，每次一份。返回 ID 可在 Responses 里用 `{"type":"input_file","file_id":"file-…"}`，Chat 可用 `{"type":"file","file":{"file_id":"file-…"}}`。Messages 也能通过用户文本引用。可用 `DELETE /v1/files/{file_id}` 释放引用。
- 直接传字节可用 `{"type":"input_audio","input_audio":{"format":"wav","data":"<base64>"}}` 或 `{"type":"video_url","video_url":{"url":"data:video/mp4;base64,<base64>"}}`。音视频扩展由网关转换，部分客户端 SDK 可能限制输入类型。
- `POST /v1/audio/transcriptions` 支持 multipart 的 `file` 和 `model=local-whisper-small`，仅返回 JSON。兼容别名 `whisper-1` 和 `whisper-small` 都在本地执行。
- `POST /v1/images/generations` 可发送 `{"model":"gpt-6.3-astra","prompt":"白色桌面上的青梨","n":1}`。仅支持单张，读取 `data[0].b64_json`。模型名使用网关目录中的推理模型。本轮实测 6.3 Astra，其他模型未逐个验证生图。也可用 Responses 的 `image_generation` 工具。

### 处理和隐私边界

代理在本地解码，音轨用 Whisper small 离线转写，画面一般每秒抽一帧，较长片段等距采样，最多 12 帧，长边最多 768 像素。只有问答时才把转写文本和抽帧图片送入模型。无法保证捕捉瞬时事件、背景音、说话人身份或逐字准确。抽帧取舍可参见 [Google 视频理解文档](https://aistudio.google.com/docs/video-understanding)。

支持 WAV、MP3、FLAC、Ogg、M4A、MP4 和 WebM 容器，具体编码仍依赖本机解码器。参考 [OWASP 文件上传指引](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html)，限制格式、文件头、协议和资源，拒绝 URL 和路径。解码器运行在本地子进程中，未做操作系统级沙箱隔离。

| 项目 | 当前限制 |
| --- | --- |
| 请求大小 | JSON 整体 8 MiB，multipart 整体 26 MiB、单文件 25 MiB |
| 处理 | 每份媒体时长上限 120 秒，单个解码任务最多 90 秒，同一网关同时处理 2 个任务 |
| 单次请求 | 包括重放历史在内最多 6 份附件，转换结果合计 7 MiB |
| 临时附件 | 按账号隔离，单账号 16 个，全局最多 64 个、64 MiB，只把衍生内容保存在内存中 |
| 过期 | 15 分钟或重启后失效。旧历史若重放失效引用会返回 404，需要替换引用或开启新对话 |
| 重复转换 | 按账号、格式和内容摘要缓存，最多 15 分钟、32 项、32 MiB。删除引用不撤回已发送内容或其他历史副本 |

120 秒是媒体时长限制。下面的短对话没有验证长输出或主动断线重连。

## 客户端实测

使用实际客户端、临时网关端口和独立套餐账本。测试程序为各账号上传两份合成样本，再由客户端发送引用。五轮按次序核对独立语音、带音轨视频的三个码及语音、画面形状和颜色、实际工具读取、跨轮回忆。比较前统一大小写和空白。桌面路径使用 Codex 随附的 app-server，系统限制直接操作窗口，未取得创建桌面测试对话的明确授权。没有验证桌面窗口或各客户端原生拖放。生图是独立 API 验收。

| 优先级 | 路径 | 正确轮次 | 请求 | 工具调用 | 输入缓存命中率 |
| --- | --- | ---: | ---: | ---: | ---: |
| P0 | DSH headless | 5/5 | 7 | 2 | 84.53% |
| P0 | Pi | 5/5 | 6 | 1 | 80.66% |
| P0 | Claude Code | 5/5 | 6 | 1 | 80.82% |
| P0 | Codex CLI | 5/5 | 6 | 1 | 82.53% |
| P0 | Codex 桌面内置服务，WebSocket | 5/5 | 6 | 1 | 93.92% |
| P0 | Oh My Pi | 5/5 | 6 | 1 | 81.70% |
| P1 | OpenCode | 5/5 | 6 | 1 | 81.37% |
| P1 | VS Code Copilot 扩展宿主 | 5/5 | 6 | 1 | 82.69% |
| P1 | OpenClaw | 5/5 | 6 | 1 | 81.66% |

逐客户端数据（`audit-results/media-v2/agents.json`）共 45 轮、55 次模型请求、18 次上传。55 次请求均完成，未观察到超时或断流，最慢 4.825 秒。输入 Token 加权命中率为 368,428 / 438,246 = 84.07%。这是模型报告的前缀缓存，和本地转码缓存分别计算。逐笔回算与账本吻合，待核对 0 笔。固定端口的额外 DSH 会话单列，不计入这一汇总。

## 接口和费用

- 接口实测（`audit-results/media-v2/api.json`） 15/15，覆盖两个端口、内嵌音视频、图片顺序、转写、生成单图（`audit-results/media-v2/pear.png`）和图片读回。
- 边界用例（`audit-results/media-v2/edge.json`） 9/9。中文语音将“带”写成“戴”，问答保留上海、下午三点和蓝色。无声视频提取 6 帧并按顺序读出三个码。删除后访问返回 404，121 秒音频和伪造 WAV 返回 422，远程地址返回 415。
- 生图账本（`audit-results/media-v2/billing.json`）单独使用临时套餐，验证了实际生成文件（`audit-results/media-v2/billed.png`）。实测父响应之外的 `tool_usage.image_gen` 记录 117 输入和 515 输出。图片 2.1536 点，加上父模型共 4.5984 点。同一幂等键重复提交返回 409，实际只发送一次。计量参考 [OpenAI 图片生成文档](https://developers.openai.com/api/docs/guides/image-generation)，费率使用[本站套餐规则](../guides/MONTHLY.md)。没有对本机正式套餐追扣测试费用。

## 复测

本机使用 Node 22.24、`.local/mm/venv/bin/python`、PyAV 19.1.0、faster-whisper 1.2.1、Pillow 13.0.0、NumPy 2.5.5 和已缓存的 Systran/faster-whisper-small。Worker 禁用在线下载。重建环境时需先准备这些依赖和模型。在 `apps/gateway` 目录执行下列命令。实测会使用上游额度，并更新对应结果文件。

```sh
npm test
node tools/acceptance/verify-multimodal.ts
node tools/acceptance/verify-media-edge.ts
node tools/acceptance/verify-media-billing.ts
bash tools/acceptance/verify-media-agents.sh
node tools/acceptance/verify-dsh-media.ts
.local/mm/venv/bin/python tools/acceptance/check-media-v2.py
```

只复测套餐 DSH 可用 `bash tools/acceptance/verify-media-agents.sh dsh`。离线校验读取本机隔离日志和脱敏账本，重新核算用量、核对答案与异常码并解码 PNG。验收时共 74 项离线测试通过。
