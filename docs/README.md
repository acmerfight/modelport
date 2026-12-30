# ModelPort 开发指南

[中文入门](../README.zh-CN.md) · [English](../README.md) · [客户端与排障](guides/GUIDE.zh-CN.md) · [网关 API](guides/API.md) · [月套餐](guides/MONTHLY.md) · [Web 本地开发](../apps/web/README.md) · [部署与回滚](guides/DEPLOYMENT.md)

## 代码放在哪里

| 目录 | 职责 |
| --- | --- |
| [apps/gateway/src](../apps/gateway/src) | Node 网关。由 `main.ts` 组装依赖，`cli/` 处理本机命令，`http/` 处理 HTTP、WebSocket 和流式响应。 |
| [apps/web/src](../apps/web/src) | `client/` 放 React 界面与浏览器逻辑，`worker/` 放 Cloudflare Worker，`shared/` 放公开契约和文案。 |
| [apps/relay](../apps/relay) | 独立的 Go 转发程序。 |
| [packages](../packages) | `contracts/` 放跨应用协议，`testing/` 放场景运行器和虚拟时钟，`tsconfig/` 放编译选项。 |
| [tools](../tools) | `quality/` 检查依赖边界、测试规范和源码，`ci/` 计算变更影响与部署范围。 |
| [apps/gateway/tools](../apps/gateway/tools) | 网关专用的 `acceptance/` 验收、`benchmarks/` 压测、`audits/` 审计与 `support/` 辅助代码。 |
| [deploy](../deploy) | Fly 网关和 Cloudflare Worker 的发布与验证脚本。 |

网关和 Worker 都把业务规则放在 `domain/`，由 `service/` 编排用例，`storage/` 独占数据库访问，`provider/` 对接外部服务。前端只引入浏览器代码和公开契约。新增模块时运行 `npm run check:architecture` 检查依赖方向和分层覆盖。

## 开发与验证

在仓库根目录使用 `.nvmrc` 指定的 Node 版本。两个应用都通过 npm workspaces 安装依赖。

```sh
nvm install
npm ci --ignore-scripts
npm run setup:local
npm run typecheck
npm run ci:check
(cd apps/relay && go vet ./... && go build -o /dev/null .)
```

- `npm run setup:local` 生成本地 Web 配置，下载并校验语音模型。已有配置会保留。启动开发服务用 `npm run dev`。
- `npm run typecheck` 按运行环境分别检查网关、浏览器、语音线程、Cloudflare Worker、测试和工具。Wrangler 会根据配置生成本地类型。单独刷新时运行 `npm run types:worker -w apps/web`。
- 普通 ESM 源码用 `.ts`，React 组件用 `.tsx`。VS Code 验收扩展使用 `.cts`。Node 直接运行 TypeScript，项目内部相对导入写完整后缀。
- `npm test` 在本地运行 BDD 场景，不需要模型账号。完整检查还会执行 Biome、Knip、架构规则、Web 构建和 Worker 发布预演。需要 Bash 和 jq。Go 转发程序单独检查。
- 从根目录运行 `npm start -- status` 查看网关状态，`npm run monthly -- plan` 查看套餐。Codex 验收会从 `PATH` 查找客户端，也可设置 `CODEX_BIN`。其他客户端工具可设置 `CLAUDE_BIN`、`BUN_BIN` 或 `OPENCODE_BIN`。

### 网关离线验收

以下两项使用本机模拟上游和临时账本。其他客户端验收和压测可能调用真实模型，执行前先核对各自的账号、工具和额度要求。

```sh
cd apps/gateway
node tools/acceptance/verify-idle.ts
node tools/benchmarks/verify-fair-load.ts
```

## 历史报告

以下记录保留各次验证时的环境、数据与结论。当前使用方法见上方指南。

- [四款 Agent 的 200 轮真实验收](archive/AGENT-ACCEPTANCE.md)
- [三款 Agent 的 P0 优化复测](archive/AGENT-RETEST.md)
- [Agent 不传会话标识时的缓存实测](archive/CACHE-OPTIMIZATION.md)
- [四个客户端的 50 轮实测](archive/CLIENTS-50.md)
- [客户端兼容性复测](archive/CLIENTS-RETEST.md)
- [全局并发上限 6，单账号并发上限 2](archive/CONCURRENCY.md)
- [多用户并发、计费与故障隔离复测](archive/FAIRNESS.md)
- [从新用户接入到用量结算的复核](archive/FULL-REVIEW.md)
- [DSH 与 Codex GUI 共用网关的兼容性检查](archive/GATEWAY-COMPATIBILITY.md)
- [多模态接入与验收](archive/MEDIA-V2.md)
- [多模态实测（升级前基线）](archive/MULTIMODAL-TEST.md)
- [Oh My Pi 与 Claude Code 兼容性实测](archive/OMP-CLAUDE-TEST.md)
- [本地网关与常见 OpenAI 兼容代理实测](archive/PROXY-AUDIT.md)
- [复测说明](archive/PROXY-RETEST.md)
- [Codex 与本地 DSH 网关请求对照](archive/REQUEST-AUDIT.md)
- [本机测试记录](archive/TEST-REPORT.md)
