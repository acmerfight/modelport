---
metadata:
  change-policy: >-
    Keep Markdown changes in a separate documentation-only pull request for review and approval.
---

# 全局并发上限 6，单账号并发上限 2

2026-12-27 · [调度器](../../apps/gateway/src/service/fair-scheduler.ts) · [状态与调用说明](../guides/API.md)

## 全局上限 5 和 6 的对照

使用 gpt-6.3-astra low 和独立内存账本，每组 132 次请求。10 用户突发按 5、6 和 6、5 两种顺序各测一轮，8 用户长短混合按 6、5 测一轮。两组均保留单账号上限 2 和自适应调度。

| 客户端首 Token P95（含排队） | 5/2 | 6/2 |
|---|---:|---:|
| 10 用户突发，第一轮 | 14.67 秒 | 7.90 秒 |
| 8 用户长短混合 | 8.93 秒 | 6.14 秒 |
| 10 用户突发，第二轮 | 12.98 秒 | 7.91 秒 |
| 合并全部请求 | 12.98 秒 | 7.53 秒 |

排队 P95 从 10.10 秒降至 5.33 秒，逐请求扣除排队后的首 Token P95 从 3.16 秒升至 3.64 秒。两组缓存命中率均为 85.85%，逐笔计费一致，最长输出均超过 177 秒。未观察到 429、超时或断流。结果仅反映本次负载。

## 全局上限 5 时的自适应调度实测

使用同版本独立网关和内存账本，向 gpt-6.3-astra low 发起真实 SSE 请求。每轮 8 个临时身份，4 个各跑一次长输出，其余 4 个每隔 13 秒发送一轮短请求，共 12 轮，无显式会话 ID。各跑一次，均无重试。首 Token 从客户端发出到收到首段非空文本，含本地排队，分位数取向上取整的顺序位置。缓存命中率为缓存输入 Token 总数除以输入 Token 总数。

| 指标 | 原版固定 5/2（`audit-results/adaptive/baseline.json`） | 自适应调度（`audit-results/adaptive/after.json`） |
| --- | ---: | ---: |
| 全量正确完成 | 52/52 | 52/52 |
| 全量缓存命中率 | 90.72% | 90.72% |
| 短请求第 2 至 12 轮缓存命中率 | 98.50% | 98.49% |
| 全量首 Token P50 / P95 | 3.272 / 9.179 秒 | 3.219 / 8.721 秒 |
| 短请求首 Token P50 / P95 | 3.322 / 9.179 秒 | 3.154 / 7.794 秒 |
| 短请求排队 P95 | 6.797 秒 | 5.556 秒 |
| 长请求最长排队 | 0 秒 | 6.343 秒 |
| 整轮用时 | 174.379 秒 | 174.669 秒 |
| 超时 / 断流 | 0 / 0 | 0 / 0 |

新版两条最长流从首段到末段分别持续 170.4 秒和 169.4 秒。两轮账本均逐账号回算通过，无遗留预留或待核对项。未触发上游过载降并发或本地 Token 拒绝，这两条路径另用可控测试验证。一次对照不足以证明长期收益。常驻端口 18741、18742 各另验一次真实流式推理，均通过。

本文的 `tools/` 命令均从 `apps/gateway` 目录运行。当时的对照先执行 `node --no-warnings tools/acceptance/verify-mixed.ts --baseline`，再执行 `node --no-warnings tools/acceptance/verify-mixed.ts`。前者关闭三项新策略。现在这两个命令使用新的默认并发上限。两次均消耗真实额度并覆盖上表原始文件。

## 早期固定并发对照

3 是此前本机网关为共享上游采用的保守值，没有证据表明这是上游的固定上限。本次只把全局执行位调至 5。每个认证账号最多执行 2 个、等待 8 个，全局最多等待 48 个，排队上限仍为 20 秒。两个入口共用同一主代理。使用同一 Key 的多个 Agent 共享限额。一个账号最多用 2 个位，两个账号最多用 4 个，至少三个账号才能用满 5 个位。

### 同一工作负载的真实对照

在本机单独运行两轮临时网关，使用独立 SQLite 测试账本，调用 gpt-6.3-astra low。每轮 6 个正常账号、1 个余额不足账号、1 个排队期间撤销的账号。先让一个账号发起 8 个请求，再让其余账号接入，随后分别验证跨账号历史、原账号回忆和 12 个混合请求。协议同时覆盖 HTTP JSON、SSE。每次生成最多输出 128 Token。

| 指标 | 3/2（`audit-results/concurrency5/live-3.json`） | 5/2（`audit-results/concurrency5/live-5.json`） |
| --- | ---: | ---: |
| 实测全局峰值 / 单账号峰值 | 3 / 2 | 5 / 2 |
| 正确回答 / 上游调用 | 31 / 31 | 31 / 31 |
| 整批用时 | 32.967 秒 | 24.977 秒 |
| 本批折算每分钟完成数 | 56.42 | 74.47 |
| 排队中位数 | 2.879 秒 | 2.119 秒 |
| 排队 P95 | 10.779 秒 | 7.536 秒 |
| 客户端总耗时 P95 | 14.623 秒 | 11.027 秒 |
| 扣除排队后的网关处理 P95 | 3.727 秒 | 4.498 秒 |
| 其余 5 个账号首次接入的排队中位数 | 2.797 秒 | 0 秒 |

每轮的 10 次预期拒绝包含 6 次跨账号历史引用、3 次请求超出余额和 1 次撤销。均未发往上游。未观察到上游 429、超时、自然断流或重复生成。逐账号扣费与用量回算一致，最终预留和待核对均为 0。

整批从突发开始计时，到最后一组混合请求完成为止，包含期间的控制操作，两轮均不计最初的 3 次低余额拒绝。折算吞吐提高约 32%，不能直接用作长期容量承诺。延迟分位数只统计 31 次成功推理，P95 为排序后第 30 项。处理耗时包含网关本地工作、上游响应和转发。各设置仅一轮，实际长输出和不同时间段仍可能有明显波动。

## 过载测试

回环 HTTP 压测（`audit-results/concurrency6/load.json`）使用可控模拟上游。96 个账号同时提交时，6 个执行，48 个等待，42 个收到带重试提示的本地 429。另一个场景中，单账号提交 24 个请求，其他 20 个账号各提交 2 个。超限账号的 14 个请求被拒，其余账号的 40 个请求全部成功。两组分别验证了全局和单账号拒绝计数。

## 设计参考与后续判断

- [LiteLLM 限流文档](https://github.com/BerriAI/litellm-docs/blob/main/docs/proxy/rate_limits.md)区分 Key 级在途请求数、RPM 和 TPM。本机按认证身份限制执行位，同一 Key 增加会话不会提高上限。若将来运行多个网关进程，需要额外协调跨进程计数。
- [Envoy 熔断与容量控制](https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/upstream/circuit_breaking)分开限制活动和等待请求。本次保留有界队列，并给所有者状态接口增加进程内峰值、排队超时及分类拒绝计数。
- [Envoy 自适应并发](https://www.envoyproxy.io/docs/envoy/latest/configuration/http/http_filters/adaptive_concurrency_filter)使用延迟样本寻找合适的执行位数量。本机仅采样短请求的上游首段文字耗时，避免把持续生成误判为拥堵。
- 参考 [Kubernetes 公平排队](https://kubernetes.io/docs/concepts/cluster-administration/flow-control/)按身份轮转，并在不同身份间优先短任务。
- 参考 [Envoy 令牌桶](https://www.envoyproxy.io/docs/envoy/latest/configuration/http/http_filters/local_rate_limit_filter) 与 [Azure API Management 的模型 Token 限速](https://learn.microsoft.com/en-us/azure/api-management/llm-token-limit-policy)，先预估再校正。阈值为本地试运行选择。

## 复测早期固定并发对照

`npm test` 与 `node --no-warnings tools/benchmarks/verify-fair-load.ts` 在本地运行。以下命令依次进行真实推理，会消耗额度并覆盖本次对照数据。

```sh
node --no-warnings tools/acceptance/verify-fair.ts --baseline
node --no-warnings tools/acceptance/verify-fair.ts
```
