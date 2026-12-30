---
metadata:
  change-policy: >-
    Keep Markdown changes in a separate documentation-only pull request for review and approval.
---

# 四款 Agent 的 200 轮真实验收

2026-12-26 · gpt-6.3-astra · low · 交互图表（`audit-results/agent-acceptance/clients-50.html`） · 逐轮明细（`audit-results/agent-acceptance/clients-50-turns.csv`） · 逐请求明细（`audit-results/agent-acceptance/clients-50-requests.csv`） · 断流、额度和并发核对（`audit-results/agent-acceptance/verification.json`）

四组分别保持同一会话，各 50 轮，合计 257 次推理请求。工具结果回传、原生压缩均计入。缓存读取 2,080,177 / 2,233,361 个输入 Token，合并命中率 93.14%。正式样本未发现超时、断流或截断。积分为一次性内存测试账本的记录，按网关权重复算，无实际扣款。

| 客户端 | 答对 | 请求 | 缓存读取 / 输入 | 命中率 | 工具调用 | 第 46 轮文本时长 | 压缩后首条 | 测试积分 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| OpenCode 1.19.6 | 50/50 | 64 | 283,921 / 304,264 | 93.31% | 13 | 166.07 秒 | 50.54% | 71.27524 |
| VS Code 1.151.1 · Copilot Chat 0.79.0 | 50/50 | 64 | 991,343 / 1,071,322 | 92.53% | 13 | 167.32 秒 | 47.61% | 150.44492 |
| Cline 3.0.77 | 50/50 | 65 | 395,265 / 415,408 | 95.15% | 14 | 167.69 秒 | 64.71% | 74.54500 |
| OpenClaw 2026.12.21 | 50/50 | 64 | 409,648 / 442,367 | 92.60% | 13 | 167.51 秒 | 0.00% | 87.70512 |

## 验收范围

- 四款真实客户端均使用 Chat Completions 和项目同版网关的隔离端口，指向真实上游。OpenCode 使用本地服务，OpenClaw 使用 Gateway，Cline 运行交互终端，VS Code 在隔离开发宿主中加载随安装包提供的 Copilot Chat。未切换用户的默认客户端。模型 ID 和 low 在发往上游前强制校验。VS Code 的全部请求以及 OpenCode 的压缩请求未显式指定档位，由测试网关默认 low。固定端口的默认档位可能不同。
- 每组读取 10 个随机文件并在下一轮复述，另有一次文件改写、一次执行 wc -c 并核对字节数。第 26 轮回答前调用客户端原生压缩，随后和末轮都能复述首轮编号。第 46 轮从 46001 到 48800 的 2,800 个整数逐个核对，计时从首个到最后一个上游文本分片。清理测试会话前核对了 VS Code 的 50 条最终回复长度、完整长输出、首轮与压缩后和末轮的编号、压缩成功事件及工具记录（11 次 view、1 次 edit、1 次 bash）。
- 所有模型目录探测均返回 200，包含目标模型。客户端使用显式模型 ID，正式运行未观察到自动取目录，不能宣称只填 URL 和 Token 就能发现模型。OpenCode 原生传会话标识，另三款主要由网关按工具和提示前缀自动分组。
- OpenCode、OpenClaw、Cline 正式请求无需参数兼容头。Cline 的 CLI 恢复方式未通过，使用同一个交互终端完成。VS Code 自定义端点首次尝试出现 401，显式指定 Authorization 后又因 temperature 和 top_p 被拒，最终使用本地 Bearer 认证和 X-Local-Param-Policy 兼容选项。代理省略不支持的采样值。测试未覆盖另外两种 VS Code 协议、所有插件或公网环境。

## 独立故障测试

每个客户端均另启一组会话。向客户端发送首批生成内容后，在本地切断这条 HTTP 流一次。验证中断当轮的完整输出，再追问断流前的指定编号。网络重试时间包含生成时间。额度测试人为用尽临时套餐，统计客户端发出的全部 429 请求，包含首次，不计入正常样本。

| 客户端 | 中断当轮 | 下一轮记忆 | 额度耗尽请求数 | 结束等待 |
| --- | --- | --- | ---: | ---: |
| OpenCode | 重发后完整，39.94 秒 | 正确 | 6 | 66.53 秒 |
| VS Code Copilot | 未补全 | 正确 | 6 | 17.61 秒 |
| Cline | 未补全 | 正确 | 4 | 16.00 秒 |
| OpenClaw | 重发后完整，11.91 秒 | 正确 | 1 | 1.52 秒 |

重发为重新生成。未测试工具已产生外部副作用时的自动重放。四组均返回 insufficient_quota，拒绝的请求未扣积分。客户端对不可重试提示的处理不同。每款客户端另有两个进程共用同一代理，两个临时账号并发保存和回忆各自的编号，均无串话，缓存分组不同，账本按各自用量核对，待结算数为零。

模拟上游使用真实计时。完全无数据在 120.014 秒时返回 504 upstream_idle_timeout。每隔 25 秒触发一次上游收包计时器、125.019 秒完成返回 200。心跳测试并未覆盖更长的无进展超时。

## Claude Code 修复与复测

Claude Code 2.1.358 普通模式按原顺序处理行内 system 说明，识别会话头。此前 5 轮有 4 次 400，修复后 5 轮零错误，另跑 27 轮全部答对。旧版 1.0.109 只对自带的两个温度默认值做兼容，在不加兼容头的情况下 5 轮通过。严格模式优先。

普通模式压缩前后使用相同的缓存标识。测试指令要求 100 个英文单词以内，压缩请求用时 5.30 秒，后续输入由 5,029 减至 3,804。压缩后首条缓存读取仍为 0，下一条恢复至 3,571 / 3,844。摘要长度由客户端指令控制，未在代理里强制改写。另做的元数据重排实验未改善冷启动，已撤回。固定端口重启后再次验证了 Claude Code 和 Oh My Pi 读文件。

## 复测入口

先在仓库根目录运行 `cd apps/gateway`。工作区提供 tools/acceptance/agent-acceptance.ts、tools/benchmarks/agent-concurrency.ts、tools/acceptance/check-acceptance.py 和 tools/acceptance/verify-idle.ts。四组使用本机隔离安装目录 .local/four。以下命令中除静默对照外会产生真实模型用量。

```sh
for client in opencode vscode cline openclaw
do
  node --no-warnings tools/acceptance/agent-acceptance.ts "$client" full > ".local/four/$client.full" 2>&1
  node --no-warnings tools/acceptance/agent-acceptance.ts "$client" fault > ".local/four/$client.fault" 2>&1
done
node --no-warnings tools/benchmarks/agent-concurrency.ts opencode openclaw cline vscode
node tools/acceptance/verify-idle.ts > .local/four/idle.log
python3 tools/acceptance/check-acceptance.py
```
