---
metadata:
  change-policy: >-
    Keep Markdown changes in a separate documentation-only pull request for review and approval.
---

# Oh My Pi 与 Claude Code 兼容性实测

2026-12-26 · gpt-6.3-astra · low · 交互图表（`audit-results/omp-claude/clients-50.html`） · 100 轮明细（`audit-results/omp-claude/clients-50-turns.csv`） · 122 次请求（`audit-results/omp-claude/clients-50-requests.csv`）

两组各 50 轮，逐轮核对输出（空白归一化），全部匹配。每组 61 次请求，含 10 次额外的工具结果回传和 1 次压缩。122 次均正常结束，无超时、断流、截断或取消。两个客户端使用同一个上游模型。Claude Code 使用 Messages 接口，未调用 Claude 模型。

| 客户端 | 缓存读取 / 输入 | 加权命中率 | 未命中输入 | 工具回传 | 第 46 轮文本时长 | 最大收包间隔 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Oh My Pi 19.8.14 · Responses | 272,079 / 290,325 | 93.72% | 18,246 | 10/10 | 160.09 秒 | 3.28 秒 |
| Claude Code 2.1.358 · Messages · `--bare` | 167,328 / 193,928 | 86.28% | 26,600 | 10/10 | 161.59 秒 | 2.53 秒 |

## 缓存与压缩

- 两组均在第 26 轮回答前手动触发客户端原生压缩，收到了完成事件。压缩后仍能复述首轮随机编号，末轮也正确。比较第 25 和 26 轮相同问题的实际输入，可排除压缩请求本身。
- Oh My Pi 的常规请求沿用同一缓存标识，第 2 轮首次命中。压缩请求单独分组，用时 3.90 秒。输入从 5,218 降至 3,670，压缩后首条命中 2,944，下一轮命中 3,667 / 3,710。
- Claude Code 首轮只有 448 输入 Token，第 13 轮工具回传首次命中。代理按工具自动分组，压缩后分组改变。摘要请求耗时 50.11 秒，生成 2,415 个输出 Token。后续输入从 2,489 增至 3,167，首条命中 0，下一轮恢复到 3,164 / 3,207。这次短会话提早压缩增加了开销，不宜据此推断长上下文的收益。
- 每组实际读取 10 个带随机内容的文件，分别核对调用、结果回传和下一轮记忆。第 46 轮从 46001 到 48700 的 2,700 个数字完整匹配。时长从上游首个文本分片计到最后一个。第 47 轮再次成功读文件。没有模拟 120 秒无数据或强制断网重连。

## 另测的接入方式

两组长测在独立目录和临时端口运行，使用项目网关和真实上游，逐请求检查模型和推理档位。另在固定端口 127.0.0.1:18741 验证两款客户端，各 2 次请求完成一次随机文件读回。Oh My Pi 的 base URL 带 /v1，Claude Code 的 ANTHROPIC_BASE_URL 不带 /v1。

- Claude Code 2.1.358 普通模式（限制工具和配置来源）5/5 轮通过。11 次请求中 7 次成功，首轮和压缩后各有 2 次 HTTP 400。诊断发现客户端会把 system 放进 messages 数组，网关返回 invalid_message_role。客户端重试成功。不能把普通模式计作零错误。
- 本机 Claude Code 1.0.109 严格模式首轮 3 次因 temperature 被拒。仅在测试进程设置 `ANTHROPIC_CUSTOM_HEADERS='X-Local-Param-Policy: compatible'` 后 5/5 轮通过，网关忽略 temperature。旧版由测试网关指定 low，没有确认原生压缩完成事件。
- 主测限制可用工具和扩展。Claude Code 用 `--bare --effort low`、只读工具、600 秒客户端超时。未修改现有客户端配置或线上监听参数。未验证所有插件、并发多用户和公网访问。

## 复测

在 `apps/gateway` 目录运行以下命令。隔离安装位于 .local/omp-test 和 .local/claude-test。以下命令会发出真实模型请求。离线汇总只需原始统计目录中的 JSONL。

```sh
node tools/acceptance/verify-client-pair.ts
node tools/benchmarks/client-bench.ts omp
node tools/benchmarks/client-bench.ts claude
node tools/benchmarks/client-bench.ts claude regular-probe
node tools/benchmarks/client-bench.ts claude legacy-probe
python3 tools/benchmarks/report-clients.py .local/fifty-omp-sQuC7R .local/fifty-claude-Lma3zN
```
