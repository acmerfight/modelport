# ModelPort 发布与回滚

本地使用无需云账号。仓库的 [ModelPort quality](../.github/workflows/quality.yml) 对所有 PR 保留同名的 `gateway` 必需检查。文档变更跳过安装，业务改动按工作区检查，共享契约和锁文件变更检查两端。PR 不读取生产密钥。

## 首次配置

1. 为 `main` 启用 PR 和必需检查 `gateway`，要求分支与主干同步。创建下表的两个 GitHub Environment，仅允许分支 `main`，指定审批人并关闭管理员绕过。有独立发布人时，启用禁止自审。
2. 在 Fly.io 准备单台网关和持久卷，确认已有 OAuth 登录及账本可用。空卷在私下完成授权并重启之前，`/healthz` 会返回 503。不要将 OAuth 文件或用户 Key 复制到 GitHub。
3. 在 Cloudflare 预留 `modelport-chat` Worker 和同名 D1。使用独立的账号 API Token，限定到该 Worker 的 Editor、目标域的 Workers Routes Write 和 Zone Read。D1 迁移需要账号级 D1 Write，多个产品共用账号时要考虑此权限范围。
4. 通过 GitHub 的环境设置填写变量与密钥。两个环境的 `WEB_HOST`、`MODELPORT_URL` 和 `MODELPORT_MANAGEMENT_KEY` 必须一致。前两者分别使用裸域名和以 `/v1` 结尾的 HTTPS 地址。

| GitHub Environment | Variables | Secrets |
| --- | --- | --- |
| `gateway-production` | `FLY_APP`、`WEB_HOST`、`MODELPORT_URL` | 仅限目标应用的 `FLY_API_TOKEN`、`MODELPORT_MANAGEMENT_KEY` |
| `web-production` | `WEB_HOST`、`MODELPORT_URL` | `CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_API_TOKEN`、`D1_DATABASE_ID`、`ADMIN_PASSWORD`、`API_KEY_ENCRYPTION_KEY`、`MODELPORT_MANAGEMENT_KEY` |

部署令牌应设到期日，提前轮换。管理凭证采用 `mp-admin-` 加 32 个随机字节的十六进制编码。管理员密码和加密密钥分别独立生成，保存在受控的凭证库中。已有部署必须沿用原加密密钥，直接替换会使已存 Key 无法解密。

## 每次发布

合入 `main` 后，受影响的服务在 CI 成功后等待审批。两个服务都变更时先发布网关，健康检查通过后再发布 Web。仅修改测试或工作流不会触发发布。审批前核对提交、活动请求、持久卷快照和 D1 迁移，确认变更允许当前版本继续读取数据。单机重启可能中断正在生成的回答。

在 **Actions → ModelPort quality → Run workflow** 可指定 `main` 上的 `gateway` 或 `web` 单独重新检查并申请发布。`check` 只做检查。若等待期间主干已更新，旧提交会停止发布，需从最新主干重新发起。

- 网关使用固定版本和校验值的 flyctl，在现有卷上滚动更新。检查 `/healthz` 和无凭证的 `/v1/models`，预期分别为 200 和 401。
- Web 构建会下载并校验语音资源。预演成功后先执行 D1 迁移，再发布 Worker 和静态资源。检查登录页及无会话的 `/api/me`，预期分别为 200 和 401。
- 首次发布后，使用独立测试账号检查登录、流式回答、用量和停用。不要用真实用户账号做冒烟测试。

## 故障恢复

暂停后续审批，记录出错的提交、Fly 镜像和 Worker 版本。先检查已应用的迁移及暂存的 Fly Secrets。数据库迁移与应用版本不会一起回滚。确认旧程序能读取现有数据后，在 GitHub 发起回退 PR，检查通过后按上述流程发布。若旧版本无法兼容，保留数据并提交向前修复。切勿以重建卷或清空 D1 代替回滚。
