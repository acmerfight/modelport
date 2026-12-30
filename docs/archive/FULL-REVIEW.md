---
metadata:
  change-policy: >-
    Keep Markdown changes in a separate documentation-only pull request for review and approval.
---

# 从新用户接入到用量结算的复核

2026-12-26 · 本机 · Node 22.24.0 · 测试汇总（`audit-results/full-review/review.json`）

## 结论

在本机，支持设置 OpenAI Base URL 和 API Key 的客户端可以使用 `http://127.0.0.1:18741/v1` 加独立套餐 Key，按需选择模型。需要 HTTP 流续传时可选 `http://127.0.0.1:18742/v1`。它不提供 WebSocket。Messages 客户端按自身要求填根地址。两个端口只监听回环地址，其他电脑无法通过这个地址访问。上游仍使用本机登录状态，未部署公网服务，未进行独立第三方授权或真实收款验证。不要分发所有者 Key。

新用户测试（`audit-results/full-review/customer.json`）使用隔离网关及临时套餐。OpenAI SDK 只配置地址和密钥，成功获取 9 个模型、续接历史、查询余量、调用 Responses 与 Chat。跨账号读取返回 400，另一账号扣费为零。撤销后原 Key 返回 401。4 个请求实扣 2.72996 点，待核对 0。未传会话 ID 的重复 Chat 输入命中 1,545 / 1,548，单组重复样本仅用于检查缓存路由。

## 找到并修复的问题

当时新增的 7 项回归在修改前均失败，修改后连同原有 74 项共 81/81 通过。

1. 断流前的临时用量可能被扣费。模拟请求原扣 0.036 点，修复后不扣点，保留待核对。
2. 成功终态缺少用量时曾沿用中间快照。现在只采信完成或截断终态。
3. 总 Token 与输入、输出不符，或写缓存明细超出总量等异常，改为保留待核对。
4. 单图端点此前把父模型用量显示为图片用量。现在 `usage` 返回工具用量，`parent_usage` 单独返回父模型用量。依赖旧字段的调用方请同步更新。
5. 连续返回图片预览时可能误判为没有进展。有效预览现在会刷新进度计时。
6. 套餐耗尽后，上传和转写请求仍可能重复到达网关。两层均已对这些请求启用短期拦截，仍可查余量和删除附件。
7. Bearer 认证接受方案名的大小写和分隔空格差异。密钥内容仍然精确匹配。

另修复长输出测试只打印数字校验结果而不会因错序失败的问题。正式账本只读完整性检查通过，周期用量与扣点合计不符的记录为 0，待核对为 0。审阅时已有 409 条可核算日志的总 Token 均等于输入与输出之和。模拟缺陷不代表已发生真实误扣，未调整历史账单。

## 重启与客户端

固定 Key 未变。9 个模型在固定端口逐个以 low 调用，返回模型和随机码均匹配。OpenAI SDK 9 项通过，含结构化输出、流式、工具、输出截断、跨请求历史、压缩后回忆及错误参数。Anthropic SDK 两项工具调用通过。

九条路径（`audit-results/full-review/agents.json`）使用真实客户端、独立测试端口及隔离套餐。每条路径各测语音、视频、画面追问、读取文件和跨轮记忆，合计 45/45，54 次推理、9 次工具调用，全部结算，无自然断流或超时。输入缓存 360,967 / 430,713，合计 83.81%。上轮为 84.07%，样本中 DSH 少了一次工具调用，不能据此判断缓存退化或改善。

| 优先级 | 路径 | 正确轮次 | 输入缓存命中率 |
|---|---|---:|---:|
| P0 | DSH | 5/5 | 81.90% |
| P0 | Pi | 5/5 | 80.66% |
| P0 | Claude Code | 5/5 | 80.82% |
| P0 | Codex CLI | 5/5 | 82.53% |
| P0 | Codex 桌面内置 app-server | 5/5 | 93.91% |
| P0 | Oh My Pi | 5/5 | 81.70% |
| P1 | OpenCode | 5/5 | 81.37% |
| P1 | VS Code Copilot 扩展宿主 | 5/5 | 82.69% |
| P1 | OpenClaw | 5/5 | 81.66% |

DSH 另测固定端口（`audit-results/full-review/dsh-fixed.json`） 5/5，缓存 81.90%。Codex 桌面仅测了内置服务的 WebSocket 路径。系统限制窗口操作，未获新建桌面测试对话的明确授权。没有验证各客户端原生拖放上传。测试程序在同账号下上传合成样本，客户端使用附件引用。此轮未逐个重跑 50 轮。

## 长输出与中断

- 修改前启动的真实 6.3 Astra low 长工具流持续 173.235 秒，2,850 个数字逐项正确。模拟上游完全静默 120.014 秒按预期返回 504，每 25 秒收到数据时 125.017 秒正常完成。仍保留 270 秒无进展保护。
- 修复后以 OpenCode 演练 3 次，分别切断续传服务到网关的 HTTP 连接。每次均只发送一次生成请求，补读原流后得到 100 个连续数字，下一轮正确回忆。耗尽测试均返回 402，未发往上游。此机制不恢复上游模型服务已经中断的推理。
- 前两次断线轮客户端耗时 37.46、30.29 秒，网关分别耗时 8.01、8.05 秒。测试环境现在可从 `.local/four/opencode-deps` 预装与客户端版本相同的插件依赖，保留独立配置与会话。第三次客户端耗时 9.06 秒，网关耗时 8.28 秒。另测相同音频，首轮从 33.47 秒变为 3.21 秒。观察到等待缩短，尚不能确定所有差异都由依赖安装引起。

## 多媒体和计费

接口 15/15（`audit-results/full-review/api.json`）及边界 9/9（`audit-results/full-review/edge.json`）。中文样本仍有“带／戴”误差。音视频按本地抽帧和语音转写处理，单文件 25 MiB、120 秒，引用 15 分钟过期。本轮生图账本（`audit-results/full-review/billing.json`）报告工具输入 125、输出 515，图片 2.16 点，含父模型共 4.6432 点。相同幂等键返回 409，上游仅发送一次。已解码套餐测试图片（`audit-results/full-review/billed.png`）与接口图片（`audit-results/full-review/pear.png`）。

## 复测命令

仅在本机测试环境执行。从仓库根目录运行 `npm start`，确认 `npm run client-link` 已在端口 `18742` 启动，再进入 `apps/gateway` 目录。除离线测试和 Python 核对外，下列命令会消耗上游额度。

```sh
npm test
node tools/acceptance/verify-customer.ts
node tools/acceptance/verify-models.ts --shared --low
node tools/acceptance/verify-api.ts
node tools/acceptance/verify-messages.ts
node tools/acceptance/verify-monthly.ts
node tools/acceptance/verify-media-billing.ts --review
node tools/acceptance/verify-multimodal.ts --review
node tools/acceptance/verify-media-edge.ts --review
node tools/acceptance/verify-dsh-media.ts --review
bash tools/acceptance/verify-media-agents.sh --review
.local/mm/venv/bin/python tools/acceptance/check-media-v2.py --review
RECOVERY_LINK=1 node tools/acceptance/agent-acceptance.ts opencode fault
node tools/benchmarks/check-long.ts 2850
```

另可用 `node tools/acceptance/verify-idle.ts` 用虚拟时钟验证模拟上游的空闲超时。测试用的临时工作区、客户端配置和会话已清理，保留核对所需的统计和账本。
