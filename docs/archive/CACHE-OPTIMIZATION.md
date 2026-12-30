---
metadata:
  change-policy: >-
    Keep Markdown changes in a separate documentation-only pull request for review and approval.
---

# Agent 不传会话标识时的缓存实测

2026-12-26 · 本机代理 · gpt-6.3-astra · low · 逐轮 CSV（`audit-results/cache-before-after.csv`） · [接口指南](../guides/API.md)

在 5 类具有重复长前缀的输入上，自动分组使缓存读取从 0 增加到 **88,450 个输入 Token**。五组首轮都未命中，其余 45 轮中 38 轮命中。未观察到整体加速。

| 指标 | 优化前 | 优化后 |
| --- | ---: | ---: |
| 完整结束且校验码正确 | 50/50 | 50/50 |
| 超时 / 断流 | 0 / 0 | 0 / 0 |
| 输入 / 输出 Token | 120,212 / 445 | 120,212 / 445 |
| 缓存读取 / 未命中输入 | 0 / 120,212 | 88,450 / 31,762 |
| 输入 Token 加权命中率 | 0% | **73.58%** |
| 去掉各组首轮的加权命中率 | 0% | **81.57%** |
| 有缓存读取的请求 | 0/50 | 38/50 |
| 端到端中位数 | 2,187 ms | 2,314 ms |
| 端到端 P95 | 3,225 ms | 3,118 ms |
| 最长请求 | 3,905 ms | 4,022 ms |
| 流式首个文本中位数（25 次） | 2,100 ms | 2,223 ms |
| 按现有规则回算的点数 | 97.9496 | 30.7276 |

命中率为缓存读取总数除以总输入，去首轮分母为 108,428。P95 取排序后第 48 个样本。两批写入字段均报告 0，不能从该值推断上游从未构建缓存。按[月套餐](../guides/MONTHLY.md)回算减少 68.63%，使用本机所有者 Key，不扣套餐点数。该比例不能推算为上游订阅额度或现金节省。

## 哪些输入收益高

前一版五组均为零命中。下表为优化后各 10 轮，包含首轮。

| 输入场景 | 命中轮次 | 缓存读取 / 输入 | 加权命中率 |
| --- | ---: | ---: | ---: |
| Responses 固定 instructions | 7 | 15,232 / 23,233 | 65.56% |
| Chat 固定 system | 8 | 17,408 / 23,385 | 74.44% |
| Responses 工具定义、开发者消息和递增历史 | 9 | 23,013 / 25,728 | 89.45% |
| Chat 首条长资料与递增历史 | 9 | 21,917 / 24,518 | 89.39% |
| Responses 同一长文更换末尾问题 | 5 | 10,880 / 23,348 | 46.60% |

最后一组的 5 次未命中都使用了自动分组。稳定路由仍可能未命中，现有记录无法区分上游淘汰、路由变化等原因。单组只有十条数据，不能据此断言协议优劣。

## 设计依据与边界

- [OpenAI 提示缓存指南](https://developers.openai.com/api/docs/guides/prompt-caching)建议保持公共前缀稳定。测试中不改变用户消息、工具顺序和对话内容。明确传入的会话标识优先，所有 Agent 都不必修改调用代码。
- 独立探测中，仅固定缓存键和合成前缀、轮换会话的 5 次请求均未命中。固定会话、继续轮换实际线程的另 5 次中有 3 次读取 2,048 Token。样本仅用于选择本机路由策略，未计入上表。公开 API 文档没有承诺该渠道的命中率。
- [自动分组实现](../../apps/gateway/src/service/affinity.ts)用服务端密钥计算 HMAC，区分套餐身份、客户端、模型、Agent 产品名和可选用户维度。依次考虑工具摘要、指令开头最多 1,024 个字符、长资料开头 512 个字符、重放历史中的首个短问题。生成缓存键和会话元数据，实际请求与线程仍独立。短单轮输入缺少依据时保持独立。两个客户端共享凭证且具有相同产品名和相同输入特征时，可能进入相同缓存分组。需隔离时使用独立凭证或显式会话标识。
- 缓存只复用上游的前缀计算。无隐式历史拼接、无答案缓存。需要续接时提交完整历史，或使用显式保存的响应 ID。参考 [WebSocket 指南](https://developers.openai.com/api/docs/guides/websocket-mode)。显式保存仅在本机内存中保留 15 分钟，重启清空。
- 参考 [LiteLLM 参数策略](https://docs.litellm.ai/docs/completion/drop_params)和 [Codex 网关兼容要求](https://learn.chatgpt.com/docs/enterprise/gateway-compatibility)，加入能力表、可选采样兼容、错误参数路径和重试提示。默认拒绝不支持的采样项，兼容模式会返回省略清单。补充 [Messages 流式事件](https://platform.claude.com/docs/en/build-with-claude/streaming)子集、模型健康状态、缓存写入与推理明细、按匿名 Agent 筛选和用量异常提示。

## 测试方法与复核

[对照脚本](../../apps/gateway/tools/benchmarks/compare-cache.ts)通过本机 HTTP 向真实上游串行推理。每版 5 个模拟 Agent 交错各发 10 轮，使用不同 User-Agent，同一批次共 30 个 Responses 和 20 个 Chat 请求。没有显式缓存键、会话头或上一响应 ID。每组偶数轮使用 SSE，奇数轮使用 JSON。两批使用相同合成资料、随机校验码、顺序和 64 Token 上限，逐条校验输出及终态。工具组保留工具定义但没有要求执行。每次客户端保护时限 90 秒，不自动重试。

两批先后运行，未清空上游缓存，存在时段和预热因素。这里模拟了五种请求形态，未逐一启动五种真实 Agent，也没有覆盖持续 120 秒的长输出或高并发压力。仅有五组首轮在统计时被排除。没有测出超时或断流，不能由此证明长流无故障。

[离线核对脚本](../../apps/gateway/tools/benchmarks/report-cache.ts)按请求编号与代理日志关联，核对模型、推理档位、结束状态及输入、缓存和输出。CSV 不含请求编号、凭证、原始 Agent 名或提示正文。运行 `node apps/gateway/tools/benchmarks/report-cache.ts` 可在日志轮转前重新生成。再次做上线前后比较时，先归档 .local 下的 pair-before.json、pair-after.json 和 pair-seed，再在旧版运行 `node apps/gateway/tools/benchmarks/compare-cache.ts before`，更换版本并重启后运行 `node apps/gateway/tools/benchmarks/compare-cache.ts after`，两步之间保留同一 seed。两批会消耗真实额度。仅关闭自动分组可用请求头 `X-Local-Auto-Cache: off`。

补充验收独立于上述统计。离线 49/49 通过，含隔离、计量、断流、熔断和显式保存后跨 WebSocket 连接续接。OpenAI Node SDK 9 项实测通过，覆盖函数、压缩、续接和错误处理。Anthropic Node SDK 完成流式工具调用及非流式结果回传。DSH headless 校验读取文件和重启恢复，Codex 桌面版内置 app-server 通过 WebSocket 完成两轮校验。最后一轮监控改动只增加匿名 Agent 记录和展示，重启后复测两个 SDK 的流和工具，未纳入 50 轮对照。
