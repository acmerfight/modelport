---
metadata:
  change-policy: >-
    Keep Markdown changes in a separate documentation-only pull request for review and approval.
---

# ModelPort 月套餐

**每月 99 元，含 1,000 点，9 个模型共用。** 用完暂停，到期后手动续一个月。余点不结转，不超额收费，不自动扣款。月费是本地配置的标价，程序不处理收款、付款或发票。

## 本机操作

在项目目录的交互终端运行。将示例中的姓名和邮箱替换成已核对的用户信息。开通和续期都需人工确认收款后再执行。

| 操作 | 命令 |
| --- | --- |
| 查看套餐 | `npm run monthly -- plan` |
| 开通一个月 | `npm run monthly -- issue 小明 xiaoming@example.com` |
| 查已用点数、余量和到期日 | `npm run monthly -- status 小明` |
| 到期后续一个月，继续用原 Key | `npm run monthly -- renew 小明` |
| 列出最近 200 笔未结算记录，含跨期 | `npm run monthly -- pending 小明` |
| 永久停用该 Key | `npm run monthly -- revoke 小明` |

- 开通时只显示一次 Key，请妥善保管。只保存密钥摘要，撤销后原用户名不能重新开通。开通、续期和撤销立即生效，无需重启。每个 Key 可用自己的 Bearer 凭证访问 `GET /v1/usage`。本机所有者的原 DSH、Codex Key 不计点，不要分发。
- 从开通时刻起，按北京时间到下月同日同一时刻结束，没有同日时取月末。接口返回 UTC 时间。到期前不能重复开通。耗尽返回 `402 insufficient_quota` 和 `x-should-retry: false`，停止自动重试并查询 `GET /v1/usage`。同一账号的拒绝结果最多缓存 30 秒，至本期结束为止。短时限流仍为 429。到期返回 403 subscription_expired，撤销后返回 401。
- 固定地址仍为 `http://127.0.0.1:18741/v1`，只能本机访问。记录存于 `apps/gateway/.local/monthly.sqlite`，不记录提示词、工具结果或原始 Key。备份时一并保护账本。网关使用 Node 内置 SQLite。请使用仓库 `.nvmrc` 指定的版本。
- 运行 `npm test` 做离线回归。`node apps/gateway/tools/acceptance/verify-monthly.ts` 用隔离的内存账本和临时 Key 做一次低推理真实请求，消耗少量上游额度。

## 点数如何计算

所有 Key 均使用 [Standard 服务速度](API.md#服务速度与推理强度)。请求被网关以 `unsupported_service_tier` 拒绝时，不预留额度也不扣点。推理强度仍由客户端按模型能力选择，实际 Token 用量可能随推理强度变化。

采用 [GitHub Copilot 月度积分](https://docs.github.com/en/copilot/concepts/billing/billing-for-individuals)的思路。参考 [OpenAI 标准档价格](https://developers.openai.com/api/docs/pricing/)及各模型页制定下表，按每百万 Token 折算点数。此表是平台试行规则，月费和额度由平台确定，积分没有提现价值。公开 API 价格与个人订阅的实际成本不能直接等同。

| 模型 | 普通输入 | 缓存命中输入 | 输出 |
| --- | ---: | ---: | ---: |
| GPT-6.3 Astra、[6.2 Astra](https://developers.openai.com/api/docs/models/gpt-6.2-astra) | 800 | 40 | 4,000 |
| GPT-6.2 Sol、[6.1 Sol](https://developers.openai.com/api/docs/models/gpt-6.1-sol) | 200 | 10 | 1,000 |
| GPT-6.1 Terra | 100 | 5 | 500 |
| [GPT-6 Astra](https://developers.openai.com/api/docs/models/gpt-6-astra) | 1,000 | 100 | 5,000 |
| [GPT-6 Sol](https://developers.openai.com/api/docs/models/gpt-6-sol) | 200 | 20 | 1,000 |
| GPT-6 Luna | 10 | 1 | 50 |
| [GPT-5.6 Luna](https://developers.openai.com/api/docs/models/gpt-5.6-luna) | 20 | 2 | 120 |

普通输入取总输入减缓存命中。输出包含推理，不能重复扣点。单次输入含缓存超过 272,000 时，该请求全部输入权重乘 2，输出乘 1.5。缓存写入按普通输入计，除生成图片外，工具和服务档位不另加价。计量精度为百万分之一点。

套餐用户的 `GET /v1/usage` 中，`tokens` 汇总已结算记录。input 包含缓存命中 cached，written 和 write30m、write12h 是写入量及期限明细，output 包含 reasoning。requests 和 reported_writes 分别统计已结算请求数和报告写入的请求数。旧记录缺少明细时保留空值。写入和推理都不另扣点。基础计量缺失或明细冲突时保留待核对记录。

### 并发预留与结算

排队不占点。开始推理前，SQLite 在同一个写事务内检查账号、账期、幂等键、余额及其他请求的预留，再写入本次预留。结算使用原账期，不占用其他在途请求的预留。拒绝不扣点。运行中的预留有效期 120 秒，每 30 秒续期。

- **网页生成**。网关先保存结果及用量，最多等待 15 分钟。Worker 用 [D1 的事务批处理](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch) 一起保存历史和回执，按[事务发件箱模式](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html)重试确认。网关在一个事务内记录确认、清除暂存内容并结算。重复确认不会再次扣费。确认前禁止人工入账，取消或过期的未确认请求免扣。即使历史已保存，若回执始终未送达，网关也不会追扣。确认后用量缺失或冲突的记录需人工核对。
- **网页自动标题**。与网页生成使用同一套预留、回执和确认流程，每个标题是一笔独立的 GPT-6 Luna 扣费，通常不到 0.1 点。
- **个人 API**。网关根据完成或截断的终态用量结算，无法判断外部客户端是否保存或显示了结果。缺少可靠终态时不估扣，转入待核对。结算写入失败后最多重试三次，只写账本，不重发推理。

`GET /v1/usage` 中 `remaining_points` 是已结算后的余额，`reserved_points` 是生效的预留，`available_points` 是扣除预留后的可用点数。`pending` 包括执行中、等待交付确认和待复核的记录，`pending_review` 统计已无有效预留的待核对项。网关启动及每分钟清理过期的未确认记录。

预算按规范化请求的 UTF-8 字节数加 1,024 估算普通输入。内嵌图片去除数据 URL，每张另预估 4,096 输入 Token。提示中包含生图工具时另预留 32 点。输出依据明确的上限计入预算。套餐未指定上限时默认最多 32,768 Token，余额较低时自动降低，最低预留 64 Token。客户端可从 `x-local-output-limit` 读取实际发送的输出上限。显式上限不会静默降低。

预算可能偏高，长历史、高缓存或带生图工具的请求可能需缩小输入或输出上限。预估不能保证覆盖全部上游成本，工具费用或用量超出可扣额度的部分仍由平台承担。预留不等于实扣，也不构成上游硬性成本封顶。

- 402 `insufficient_quota` 表示已耗尽，停止重试。402 `request_exceeds_balance` 表示本次预算超出余额，可缩小请求，不缓存为账号耗尽。
- 429 `quota_reserved` 表示其他在途请求暂时占用额度。先等结算，再查询可用点数。
- 套餐推理请求支持 HTTP `Idempotency-Key`。同一账号的每个逻辑请求使用唯一键。网络重试须复用原键，续期后仍能识别重复请求。已登记的键重复提交会返回 409 和 `x-should-retry: false`。该保护不重放旧内容，失败后键也可能已被登记。未传键或使用所有者 Key 时，不保证跨请求去重。

## 图片和音视频

生图与文字共用每月的 1,000 点。独立生图工具按每百万输入 Token 800 点、输出 Token 4,000 点试行。工具费率是本站选定的权重。父模型输入、输出另按上表计量。若父输出已包含图像 Token，先减去重叠部分。预览图和中间事件不会重复扣点。图片已完成、仅后续文字达到输出上限时仍可计量，网页须先保存结果并确认交付。图片已返回但用量缺失或冲突时，保留待核对记录。


`GET /v1/usage` 的 `image_generation` 给出生成数量 count、工具输入 input_tokens、工具输出 tokens、已计入父输出的 included_in_output 和图片部分 measured_points。该部分已计入 used_points。上传、本地抽帧和转写暂不单独扣点，送给模型的画面和文字按返回用量结算。

实测账单（`audit-results/media-v2/billing.json`）中，图片工具输入 117、输出 515，合计 2.1536 点。父模型另计 2.4448 点。总计 4.5984 点，重复请求返回 409，只向上游发送一次。图片大小和实际用量会改变费用。

## 验证记录

2026-12-26 离线测试 39/39 通过。临时账本实测 gpt-6.3-astra low，输入 28、缓存 0、输出 5，扣除 0.0424 点，余 999.9576 点。此前 20 条真实低推理请求按试行规则回算为 10.35352 点，未追溯扣点。这组数据包含短输出和高缓存命中场景，不适合作为每月可用请求数承诺。
