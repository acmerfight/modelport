---
metadata:
  change-policy: >-
    Keep Markdown changes in a separate documentation-only pull request for review and approval.
---

# 多用户并发、计费与故障隔离复测

本文保留全局并发 3、单账号 2 的历史测试。当前为[全局 6、单账号 2](CONCURRENCY.md)。

2026-12-26 · gpt-6.3-astra · low · [接口](../guides/API.md) · [套餐账本](../guides/MONTHLY.md)

## 四个 P0 的结果

| 复现条件 | 修复前 | 修复后 |
|---|---|---|
| 主动保存的历史超过 8 MiB | 502，例子中仍扣 1.2 点 | 返回 200、完整结果、终态 store=false。非流式返回未保存原因。成功交付的生成按实际用量计一次 |
| 同一账号连续三次保存超限 | 另一账号同模型遇到 503 | 本地存储失败不触发模型熔断。模拟上游连续 503 也只熔断对应账号和模型 |
| 仅剩 0.004 点，连续提交 3 个高预算请求 | 三次都获准发往上游 | 三次都在网关返回 402，无模型调用，无扣点 |
| 单一账号突发 | 3 个执行位可被占满，其他账号收到 429 | 每账号最多执行 2 个，另有 8 个排队位，账号间轮转。每账号队列先进先出 |

当时的隔离回归覆盖两个独立数据库连接争用余额、预留续期和失效、结算写入重试、排队撤销、连接取消、等待超时、幂等键、加密恢复、附件过期、SSE 与非流式历史降级。全套 100 项离线测试通过。其中 1,000 个任务的调度器测试使用 100 个模拟账号，并将测试等待队列单独扩大至 1,000，验证调度顺序和并发上限。

## 三轮真实推理

每轮使用相同网关实现、临时端口和独立内存 SQLite，建立 6 个正常账号、1 个低余额账号和 1 个待撤销账号。使用真实模型、HTTP 与 SSE，固定一个相同的客户端缓存键，检查六个独立的上游缓存分区。服务端核对模型名，逐个请求检查随机码、计费和回忆结果。三轮分布在修改及重启过程中，最后一轮对应最终版本。没有使用正式客户余额。

| 数据 | 正常推理 | 预期拒绝 | 等待中位数 | 等待 P95 | 最大等待 | 测试账本实扣 |
|---|---:|---:|---:|---:|---:|---:|
| 第一轮（`audit-results/fair/first.json`） | 31 | 10 | 3.267 秒 | 11.030 秒 | 11.377 秒 | 2.4432 点 |
| 首次重启后（`audit-results/fair/second.json`） | 31 | 10 | 3.226 秒 | 12.318 秒 | 12.506 秒 | 2.4136 点 |
| 最终版本（`audit-results/fair/live.json`） | 31 | 10 | 3.760 秒 | 10.427 秒 | 13.288 秒 | 2.4280 点 |

- 每轮 41 个请求，31 次正确推理，6 次跨账号历史引用返回 400，3 次预算不足返回 402，1 次在排队期间撤销后返回 401。每轮只发出 31 次上游生成。没有观察到自然断流、超时、重复发送或跨账号历史泄露。
- 每轮一个账号先发 8 个，观察到 2 个执行、6 个排队。其他账号获得第三个执行位。之后六个账号分别续接自己的历史，再同时提交两份请求。全局峰值 3，单账号峰值 2。等待时间只统计成功请求，P95 按向上取整的顺序统计量计算。
- 每轮 6 份独立账单均按实际未缓存输入、缓存输入和输出回算一致。测试结束后预留、待核对均为 0。实测使用短回答和 128 Token 输出预算，不能推出长文、大附件或更高并发下相同的等待时间。

## 超载与客户端

HTTP 压测（`audit-results/fair/load.json`）使用真实回环 HTTP、临时账本及可控模拟上游。刻意占满执行位后才放行。

| 场景 | 完成 | 429 | 账本 |
|---|---:|---:|---|
| 一个账号发 24 个，其他 20 个账号各发 2 个 | 50 | 14 | 拒绝只发生在突发账号，其余 40 个全部完成 |
| 96 个账号各发 1 个 | 51 | 45 | 3 个执行、48 个排队，其余立即返回重试提示 |

共 101 次实际模拟生成和 101 笔结算。拒绝未扣费，重复扣费、挂起、残留预留均为 0。此处没有向真实上游同时发送 96 个请求。

DSH 固定端口（`audit-results/fair/dsh-fixed.json`）最终一轮 5/5，6 次请求，输入缓存命中 81.90%。首次重启后 OpenAI SDK 9 项、Anthropic SDK 2 项都通过，最终版本又复测了模型列表、流式、工具、压缩后回忆和错误参数。独立套餐接入（`audit-results/fair/customer.json`）验证了只配置地址及密钥、历史隔离与撤销。生图账本（`audit-results/fair/billing.json`）验证生图 2.1624 点、含父模型共 4.66 点。重复键返回 409，只有一次上游调用。

## 设计依据与边界

- 参考 [Kubernetes API 优先级与公平性](https://kubernetes.io/docs/concepts/cluster-administration/flow-control/)的有界排队原则，按认证账号轮转。具体并发和等待上限是本机选值，没有同步提高上游容量。
- 参考 [Azure Bulkhead](https://learn.microsoft.com/en-us/azure/architecture/patterns/bulkhead)的资源隔离原则，限制每个账号的执行位、历史、媒体解码和 WebSocket。多个账号仍共用主机、数据库和同一上游登录。单账号故障隔离无法消除共享依赖整体不可用的问题。
- 使用 [SQLite 的 BEGIN IMMEDIATE](https://www.sqlite.org/lang_transaction.html) 在同一写事务中核对并登记预留。参考 [AWS 关于重试与幂等](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/)，失败结算只重试账本写入。重复幂等键返回 409，不自动重放生成。
- 默认只在本机运行。登录失效后需要重新登录，网关不会更换绑定账号。未定价模型列在所有者状态里，不对套餐静默套价。预留是估算，平台仍可能承担超出预算的上游用量。用量缺失或冲突不自动追扣。重启恢复默认关闭，显式开启后只支持正常停机交接。上游推理中断无法从模型断点恢复。

## 复测

在 `apps/gateway` 目录运行以下命令。离线用 `npm test` 和 `node tools/benchmarks/verify-fair-load.ts`。下列测试使用上游额度。建议先保留原报告，重新运行会覆盖对应结果文件。

```sh
node tools/acceptance/verify-fair.ts
node tools/acceptance/verify-dsh-media.ts --review --fair
node tools/acceptance/verify-customer.ts --fair
node tools/acceptance/verify-media-billing.ts --review --fair
node tools/acceptance/verify-api.ts
node tools/acceptance/verify-messages.ts
```
