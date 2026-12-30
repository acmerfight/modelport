---
metadata:
  change-policy: >-
    Keep Markdown changes in a separate documentation-only pull request for review and approval.
---

# 复测说明

从 `apps/gateway` 目录运行。HTTP、WebSocket 对照只访问本机模拟上游。真实探测脚本会使用当前本机订阅额度，调用时不要并行跑其他实验。结果快照是本次留档，复测不会覆盖本目录。

- `audit-results/proxy-matrix.csv` 每行一个测试，configuration 为 comparison 表示基线，cli-cache 为开启缓存键选项，lite-mini 为更换模型目录名。peer 是网关。calls 和 path 来自模拟上游，paramsOut 只列出检查的字段，derived 表示存在但不等于测试键。id 表示有 x-request-id 头，done 表示看到了 SSE 的 [DONE]，terminal 表示存在 finish_reason 或 response.completed。auth 用例中 CLIProxyAPI 的 error 是字符串，errorFields 的数字索引为字符串位置。缓存用量 2048 是固定模拟值。
- `audit-results/sockets.csv` 记录 WebSocket 入站、上游路由及第二轮历史形式。`audit-results/provider.csv` 记录对真实供应端的探测。空白表示没有这一字段。
- `audit-results/cache-50.csv` 的前 30 行是主实验，后 10+10 行分别是会话头和写入实验。前 40 行未采集写入细分，空值不能按 0 统计。
- `audit-results/new-api-tests.txt` 是两个 Go 包按名称选取的顶层 PASS 清单。

## 真实本机

```sh
npm test
node tools/audits/audit-cache.ts
node tools/audits/audit-cache.ts --headers
node tools/audits/audit-cache.ts --writes
node tools/audits/audit-upstream.ts
```

## 隔离对照

开发环境为 Apple Silicon、Node 22.24.0、Go 1.27.5、Python 3.12.11。使用 uv 安装在项目临时目录。运行前检查 .local/interop 是否存在自己的同名文件。WS 测试使用项目已有的 .local/node_modules/ws。源码均按固定提交取自 GitHub。

```sh
mkdir -p .local/interop
(
  set -e
  cd .local/interop
  uv venv --python 3.12 .venv
  uv pip install --only-binary :all: 'litellm[proxy]==1.115.1' 'openai==3.76.1'
  mkdir -p cli new
  curl -fsSL https://codeload.github.com/router-for-me/CLIProxyAPI/tar.gz/41c5a700726273757b3b754fea054f6ebc31e68d | tar -xz -C cli --strip-components=1
  curl -fsSL https://codeload.github.com/QuantumNous/new-api/tar.gz/9f90e336892c37fa7b7db89b0f1fdad48eb3a207 | tar -xz -C new --strip-components=1
  (cd cli && go build -mod=readonly -o ../cli-proxy ./cmd/server)
  (cd new/relaykit && go test -mod=readonly -count=1 -v -run 'Cache|ToolCall|Reasoning|Previous|Stream|MaxTokens|Usage' ./relayconvert/internal/oai_chat ./relayconvert/internal/oai_responses)
)
node tools/audits/audit-proxies.ts
PEERS=cli CLI_CACHE=1 RESULT=cli-cache node tools/audits/audit-proxies.ts
PEERS=lite MOCK_MODEL=gpt-5-mini RESULT=lite-mini node tools/audits/audit-proxies.ts
SOCKETS=1 RESULT=sockets node tools/audits/audit-proxies.ts
```

代理脚本自动选择临时回环端口，结束时关闭子进程。原始对照结果在 .local/interop 下的 JSON 文件。LiteLLM 和 CLIProxyAPI 只收到随机虚构凭证。本地测试网关的 send 适配器用模拟上游替换供应端鉴权及 zstd 网络传输。它保留协议转换、SSE 解码和下游错误处理。上游 400 用例中的参数名也会被当前真实供应端适配器丢弃，见 [direct.ts](../../apps/gateway/src/provider/direct.ts)。

如需额外验证真实的 Python SDK，先完成上面虚拟环境安装，然后运行以下命令。这一步使用真实本地 Key，和虚构凭证对照分开。

```sh
.local/interop/.venv/bin/python tools/audits/audit-sdk.py
```
