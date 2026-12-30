---
metadata:
  change-policy: >-
    Keep Markdown changes in a separate documentation-only pull request for review and approval.
---

# Morty 九项原则复核

本次从 ModelPort `2fdc30f` 出发，对照 Morty 的[工程规则](https://github.com/portalcrew/morty/blob/887914f7cb1028a64d1dbf2d8d9723e3073dfd8a/AGENTS.md)、[Web 约束](https://github.com/portalcrew/morty/blob/887914f7cb1028a64d1dbf2d8d9723e3073dfd8a/packages/web/AGENTS.md)、[审查顺序](https://github.com/portalcrew/morty/blob/887914f7cb1028a64d1dbf2d8d9723e3073dfd8a/docs/CODE_REVIEW.md)、[Biome 配置](https://github.com/portalcrew/morty/blob/887914f7cb1028a64d1dbf2d8d9723e3073dfd8a/biome.json)和[类型断言检查](https://github.com/portalcrew/morty/blob/887914f7cb1028a64d1dbf2d8d9723e3073dfd8a/config/lint/no-type-assertions.grit)。[代码 PR #40](https://github.com/acmerfight/modelport/pull/40) 中的改动覆盖浏览器、Worker、网关、共享契约、Go 转发器、Python 媒体进程、持久化和工程检查。

[工具 PR #42](https://github.com/acmerfight/modelport/pull/42) 把 HTTP 信号检查扩展到验收、基准测试和构建脚本。首次检查发现 16 处遗漏。工具还为本地代理、启动探测、子进程通信、媒体处理和报表生成设置了等待上限。

## 每条规则如何验证

| 原则 | 复核时发现的问题与处理 | 回归检查 |
| --- | --- | --- |
| 只保存无法计算的状态 | 调度器曾分别累加运行数、长请求数和等待数。现在从活动集合与各队列计算，峰值和累计拒绝数保留为历史事实。恢复会话缓存时重新计算字节数。 | 在网关目录执行 `node tools/benchmarks/verify-fair-load.ts`，核对每用户并发、过载和最终预留。检查缓存恢复与逐出。 |
| 拆开独立流程 | 管理页刷新名单时会干扰其他成员的余额与密钥查询。目录按成员保留仍有效的查询，单独取消离开名单的资源。生成占用与历史问答各有生命周期。 | 同时展开多个成员的资源，更新一位成员，检查其他成员的结果。取消一次生成后读取旧对话。 |
| 排除非法状态 | 模型列表的多个选中标记可互相矛盾。目录只返回一个可为空的选中值，校验唯一性、归属和推理档位。续传窗口用连接、断开、完成和释放四种状态。 | 移除偏好模型的使用权，确认目录不再选中它。测试重连、已连接时再次接入和过期回收。 |
| 业务计算用纯函数 | 令牌额度分配与结算、调度优先级、模型选择和交付凭据展示都从输入计算。计时器归基础设施，凭据生成归服务，入口向登录视图传入路由信息。 | 用虚拟时钟复现准入、超时和结算。对比管理员和成员入口在不同屏幕的显示。 |
| 每条规则只有一个所有者 | 存储偏好曾绕过发送时的权限判断。`modelGrant` 给出同一判定，Worker 每次用最新授权重算。浏览器只做预检。 | 直接保存已撤权模型或无效档位应失败，原有合法偏好仍可读取。 |
| 协议、领域值和端口只读 | 源码检查覆盖应用的显式类型与共享协议，拒绝可写属性、方法签名、可变集合和非空断言。状态变更通过所有者的操作完成。 | 用 `npm run lint` 与 `npm run typecheck` 检查接口。检查推断返回值和嵌套别名是否向调用方暴露可变工作副本。 |
| 外部工作可取消且有时限 | 首段后停住的读取可能永不结束，注销等待写锁时可能在取消后仍删除凭据。现在取消挂起读取，锁等待最多 12 秒。Go 模型查询限 30 秒，响应和升级连接限 30 分钟。 | 检查首段后冻结、迟到的查询结果、锁竞争时中止注销和 Go 超时响应。 |
| 错误有稳定代码 | Worker 与浏览器共享失败码和文案映射。Go 从结构化账号结果判断登录状态。[媒体进程](https://github.com/acmerfight/modelport/pull/43)区分输入格式错误、媒体超限、转写组件缺失和处理超时。 | 区分 499 取消、504 超时、409 已提交和上游失败。检查转发器的 JSON 错误与解码失败。 |
| 规范化及性能证据 | 0010 将未完成的请求和有答案的记录分表。账本的 `periods.used` 在结算事务内更新，可以从扣费明细重算。 | 检查升级后的非空约束、外键与完整性。用两份临时账本比较真实 HTTP 响应与耗时，见[验收与修复](TESTING.md)。 |

## 检查边界

[源码检查](../tools/quality/check-policy.ts)与[Web 边界检查](../tools/quality/web-boundaries.ts)补充 Biome 和依赖图。检查能拒绝明确的无效信号、按异常文案分支、领域计时器、渲染时读取路由和部分在工厂构造期间启动的副作用。检查器不能证明任意封装的信号都有截止时间，也无法识别所有语义等价的重复规则。审查人应从入口跟踪到实际读写点，分别验证取消发生在写入前和写入后时的结果。

SQLite 和 D1 保留可验证所有权的外键。已提交的回答、账期成交价和已发生的扣费属于历史。OAuth 刷新在取得写锁前允许取消，发出一次性凭据交换后由有独立时限的操作负责持久化结果。D1 已提交的写入无法通过断开连接撤销。对话客户端在结果不确定时查询历史，避免重放。

测试工具和持久化迁移可以直接操作临时数据库。产品层的数据库访问由存储模块负责。Go、Python、Shell 和嵌入 HTML 的脚本需要单独检查，TypeScript 规则不覆盖这些语言。历史迁移保持可重放，升级和故障处置见[部署指南](guides/DEPLOYMENT.md)。
