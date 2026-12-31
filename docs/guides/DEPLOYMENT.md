---
metadata:
  change-policy: >-
    Keep Markdown changes in a separate documentation-only pull request for review and approval.
---

# ModelPort 发布与回滚

本地使用无需云账号。仓库的 [ModelPort quality](../../.github/workflows/quality.yml) 对所有 PR 保留同名的 `gateway` 必需检查。该检查要求[安全扫描](../../.github/workflows/security.yml)成功，并校验 PR 标题、文档分离和既有 D1 迁移。纯文档变更跳过应用依赖安装，业务改动按工作区检查，共享契约变更检查两端。锁文件按 npm 实际解析的依赖关系判断影响范围。PR 不读取生产密钥。

## 首次配置

1. 为 `main` 启用 PR 和必需检查 `gateway`，要求分支与主干同步。开启仓库的 Allow auto-merge 和 Squash merging。下表两个 GitHub Environment 仅允许 `main` 分支，关闭管理员绕过。自动发布模式不设置额外的发布审批人，合并前完成审查。
2. 在 Fly.io 准备单台网关和持久卷，确认已有 OAuth 登录及账本可用。空卷在私下完成授权并重启之前，`/healthz` 会返回 503。不要将 OAuth 文件或用户 Key 复制到 GitHub。
3. 在 Cloudflare 预留 `modelport-chat` Worker 和同名 D1。使用独立的账号 API Token，限定到该 Worker 的 Editor、目标域的 Workers Routes Write 和 Zone Read。D1 迁移需要账号级 D1 Write，多个产品共用账号时要考虑此权限范围。
4. 通过 GitHub 的环境设置填写变量与密钥。两个环境共用同一个 `MODELPORT_URL` 和 `MODELPORT_MANAGEMENT_KEY`。模型地址使用以 `/v1` 结尾的 HTTPS 地址。仅 Web 发布需要 `WEB_HOST` 裸域名。

| GitHub Environment | Variables | Secrets |
| --- | --- | --- |
| `gateway-production` | `FLY_APP`、`MODELPORT_URL` | 仅限目标应用的 `FLY_API_TOKEN`、`MODELPORT_MANAGEMENT_KEY` |
| `web-production` | `WEB_HOST`、`MODELPORT_URL` | `CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_API_TOKEN`、`D1_DATABASE_ID`、`ADMIN_PASSWORD`、`API_KEY_ENCRYPTION_KEY`、`MODELPORT_MANAGEMENT_KEY` |

部署令牌应设到期日，提前轮换。管理凭证采用 `mp-admin-` 加 32 个随机字节的十六进制编码。管理员密码和加密密钥分别独立生成，保存在受控的凭证库中。已有部署必须沿用原加密密钥，直接替换会使已存 Key 无法解密。

## 合并与发布

用户要求“提交、部署”时，一次指令覆盖当前任务的提交、推送、创建和合并 PR、发布受影响的服务及上线验收。代码与文档分开提 PR，同一任务的各步骤和各 PR 无需再次向用户申请批准。用户明确限定范围时，按其要求执行。

合并前核对发布范围、活动请求、持久卷快照及迁移兼容性。单机重启可能中断正在生成的回答。核对代码 PR 的提交后，在必需检查等待期间使用 GitHub 的 **Enable auto-merge** 或以下命令。

```sh
gh pr merge <PR编号> --auto --squash --match-head-commit <已核对的提交SHA>
```

合入受保护的 `main` 后，生产任务依次运行。网关和 Web 分别以上一次成功部署为基线，补上中断或跳过的发布。检查发布的提交仍是主干最新版本。两个服务都需更新时，先发布网关，健康检查通过后再发布 Web。确认两端的发布任务均已结束，再合并下一份 PR，避免发布中的版本失去主干最新提交身份。

| 改动 | 自动发布 |
| --- | --- |
| 网关源码、镜像、Fly 配置或网关运行依赖 | 网关 |
| Web 源码、静态资源、构建工具、D1 迁移或 Worker 配置 | Web |
| 共享生产契约 | 网关和 Web |
| 仅文档、测试、检查工具或工作流 | 无新增发布 |

首次部署或某个环境最近 30 条部署记录中找不到成功版本时，在 **Actions → ModelPort quality → Run workflow** 选择 `main`，按需依次指定 `gateway` 和 `web`。指定服务会在检查通过后直接部署。默认的 `check` 只做验证。手动重试前确认没有其他发布正在执行。

- 网关使用固定版本和校验值的 flyctl，在现有卷上滚动更新。检查 `/healthz` 和无凭证的 `/v1/models`，预期分别为 200 和 401。
- Web 构建会下载并校验语音资源。预演成功后先执行 D1 迁移，再发布 Worker 和静态资源。比对线上登录页引用的入口脚本及其内容，确认无会话的 `/api/me` 返回 401。
- 首次发布后，使用独立测试账号检查登录、流式回答、用量和停用。不要用真实用户账号做冒烟测试。

### 将推理授权切换到网关

网关使用原 SQLite 中的成员、Key 摘要、有效期、模型策略和账期。无需重新发 Key 或修改客户端。Worker 使用独立的服务凭据管理成员，使用会员的网页凭据访问模型。个人 Key 的推理请求、WebSocket 和 MCP 均由网关独立授权。用户安装 Codex 请直接访问[配置页](https://chat.strayhum.com/setup)。

1. 切换前避开进行中的生成和管理操作。确保停用重试已完成。启用状态不明时，由管理员先完成停用，再按实际授权决定是否启用。
2. 首次切换必须走受保护的主干推送。Web 任务只读 D1，输出绑定的整体摘要和停用绑定的校验值。网关任务检查 SQLite 完整性和外键，核对 D1 中每个成员的编号、网页凭据摘要和启停状态。网关的所有启用绑定都必须在 D1 中有对应记录。仅留在网关的已停用记录须保留并参与发布前后的凭据比对。遇到过渡状态或摘要不一致，先停止切换并核对两端记录。比对通过后再申请持久卷快照。
3. 发布网关后再次比较凭据、有效期、策略、账期和授权状态。随后发布 Worker。Worker 主动取回并确认结果，网关不回调 Web。新版交付流程见下文的迁移 0012。
4. 升级中断时保留当前账本，优先修复失败的步骤。必须退回回调架构时，先恢复提供回调的旧 Worker，再恢复对应网关，复核期间发生的停用、轮换和结算。不要用旧快照覆盖新账目。

### 托管工具上线验收

网关发布成功且健康检查通过后，可在 **ModelPort quality** 对受保护的 `main` 手动运行 `verify-tools`。该任务会产生真实推理费用，常规 PR 和推送不会触发它。该任务不发布服务。确认部署版本包含验收脚本，生产环境的 Fly 凭据能以 `node` 用户在目标应用执行命令。

验收脚本在网关主机上创建仅限一个模型、并发 1、有效期 1 天、额度 60 点的临时试用 Key。它在网关绑定一个 D1 中不存在的独立测试身份，验证两种凭据均可读取用量，再通过公开 API 验证来源链接、JPEG 生成和基于原图的编辑，核对用量、待结算数和预留点数。最后撤销个人 Key 并停用临时成员，两种凭据请求 `GET /v1/usage` 均应返回 401。图片仅在内存中处理。保留已撤销的记录和结算凭据。

如果任务被中断，先检查运行时间内创建的专用试用记录和撤销结果。未确认撤销时，在网关主机的 `/app/apps/gateway` 目录以 `node` 用户执行 `node src/cli/monthly.ts status <试用名称>`，必要时用 `node src/cli/monthly.ts revoke <试用名称>` 停用该试用。按[套餐指南](MONTHLY.md)核对待结算项，避免直接重跑产生重复费用。

### 成员状态迁移 0009

该变更同时更新 D1、Worker 和 Web 资源。发布前用 `npm run verify:upgrade -w apps/web` 验证带数据的升级。迁移先复制模型偏好并转换访问状态，再删除旧列。旧版临时凭据会失效，相关成员需要管理员重置密码。普通密码、会话记录和聊天历史保留。

在 Worker 发布步骤先应用 D1 迁移，随后立即发布同一提交的 Worker 和前端资源。旧 Worker 依赖已删除的列，切换期间可能短暂不可用。核对迁移结果、登录页资源和未授权访问响应。若迁移成功而发布失败，重新发布对应版本或向前修复。避免将旧 Worker 单独回滚到新库上。

### 生成占用迁移 0010

先部署网关，再应用 0010 并发布配套的 Worker 和静态资源。迁移将没有答案的记录移到 `generation_claims`，保留会话、请求和生成尝试的标识。已完成的问答仍在 `turns`，答案不能为空。两类记录各有自己的约束。旧 Worker 写入的列已删除，迁移与发布之间可能短暂无法发送消息。

核对迁移日志、未登录响应、登录页脚本与内容摘要。旧页面应刷新后再继续。用测试账号验证发送和停止。若停止时已写入答案，客户端应读取历史，不能重发。若迁移已完成而发布中断，保留 D1，重新发布配套版本或向前修复。不得仅将 Worker 退回到 0010 之前。

### 网页交付迁移 0012

1. 尽量等已有网页请求结束。先部署网关并核验健康与未授权响应，再应用 D1 迁移 0012，随即发布同一版本的 Worker。旧网页凭据调用普通生成接口时会被拦截，新 Worker 也不能在旧网关上发起生成。切换期间网页可能短暂无法提交请求。个人 Key 继续由网关独立授权。
2. 网关在 `generation_deliveries` 保存待确认结果，确认、取消或过期后清除内容，保留去重和结算记录。D1 在 `delivery_receipts` 保存待发送的回执。升级保留有效账号、凭据、已保存的问答和账单。旧版已发起的生成没有新回执，不能套用新协议自动补账。
3. 如果迁移成功而发布失败，保留两边的数据并向前修复。检查 `delivery_confirmation_pending`、`delivery_recovery_failed` 和 `delivery_cleanup_failed`。核对原请求，不重发推理。网关最多等待确认 15 分钟，过期未确认的账单免扣。

### 网页交付上线验收

两个服务发布成功后，在 **ModelPort quality** 对受保护的 `main` 手动运行 `verify-delivery`。任务会消耗真实推理额度。它创建独立临时账号，用网页生成一张图片，读取历史和原图，核对只有一张图、一笔已结算请求、零预留和零待结算。重复提交须返回 409，扣点总数保持不变。

完成后，任务撤销个人 Key、停用账号、检查原 Key 返回 401，按本次随机邮箱和成员编号清理 D1 中的测试会话、回执、占用、历史与成员。网关保留已失效的授权记录和账目。若执行器意外中断，先按执行时段和 `qa-delivery-<UUID>@example.test` 核实专用成员，确认撤销、停用和清理结果，再决定是否重新运行。不得按前缀批量删除。

## 发布和验收 Codex 客户端

先完成网关发布并确认 `/healthz` 为 200，无凭据的 `/v1/models` 为 401。确认 Web 的 `/setup` 无需登录，网关提供完整 Responses 模型目录、`/v1/capabilities` 和 `/mcp`。保留旧网关的部署记录，以便通过 PR 回退。

1. 在 `apps/codex/Cargo.toml` 更新版本及锁文件，同步 `apps/web/src/shared/contracts/setup.ts` 的版本。安装页仅在 GitHub 正式发布指定版本且四个安装包的 SHA-256 信息完整后提供复制按钮。不要将预发布包或旧版交给新用户。通过代码 PR 的四个平台构建、测试、Clippy 和 RustSec 审计。仓库按完整 SHA 限制 Actions。版本变更时逐项核对 `client.yml` 引用的 `actions/upload-artifact`、`actions/download-artifact` 和 `actions/attest`，同步更新精确允许列表。
2. 在受保护的 `main` 上手动运行 **Codex client**。工作流检查原生目标架构，生成四个文件及 `SHA256SUMS`，签发 GitHub 构建来源证明并创建 `codex-v<版本>` 发布。版本标签不得覆盖。更新[安装指南](CODEX.md)前下载并核验产物。GitHub 构建来源证明和 Apple 公证是不同的验证机制。
3. 手动运行 **Verify released Codex client**。该任务会消耗推理额度，仅在发布验证时执行。它在独立的 macOS runner 中下载发布包、验证来源，运行固定版本的官方 CLI 及桌面 app-server。通过 Fly SSH 生成只限一个模型、并发 2、有效期 1 天、220 点的试用 Key。网关只输出加密给本次 runner 的密文，私钥只在内存中。临时账户名称可用于查账。
4. 两端都要取得原生搜索结果和官方链接，完成一次生图及一次改图。验证文件可读且结果不同，账本合计应为四张图、至少两次搜索、无待结算、无预留。脚本卸载配置、移除测试图片并撤销 Key，要求 `GET /v1/usage` 返回 401。工作流有单独的撤销和测试钥匙串清理步骤。
5. 任务中断时先按日志里的 `qa-codex-<UUID>` 查账。在网关主机的 `/app/apps/gateway` 以 `node` 用户执行 `node src/cli/verify-tools.ts --revoke-client <UUID>` 可重复撤销。保留已撤销的账本记录。先核查待结算和生成结果，再决定是否重新验收。

## 故障恢复

暂停后续合并，记录出错的提交、Fly 镜像和 Worker 版本。先检查已应用的迁移及暂存的 Fly Secrets。数据库迁移与应用版本不会一起回滚。确认旧程序能读取现有数据后，在 GitHub 发起回退 PR，检查通过后按上述流程发布。若旧版本无法兼容，保留数据并提交向前修复。切勿以重建卷或清空 D1 代替回滚。
