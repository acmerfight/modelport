---
metadata:
  change-policy: >-
    Keep Markdown changes in a separate documentation-only pull request for review and approval.
---

# ModelPort

English · [简体中文](README.zh-CN.md)

**Already have a personal key? [Set up Codex](https://chat.strayhum.com/setup)**

Quit Codex, paste the installation command into your terminal and enter your key when prompted. Reopen Codex and start a new conversation. You can skip the local gateway and provider settings. [Troubleshooting](docs/guides/CODEX.md) · [Other clients](docs/guides/API.md#其他-agent-接入托管网关)

## Self-host the gateway

ModelPort gives coding agents and scripts one local endpoint for OpenAI models. It supports Responses, Chat Completions, and a subset of Anthropic Messages. **Sign in to Codex in your browser without installing the Codex CLI.**

The gateway runs locally. OpenAI processes inference requests and counts them toward your account quota. Keep the gateway on loopback and the credentials, logs, and monitor links in `apps/gateway/.local/` private.

The [gateway](apps/gateway) manages keys and billing. The [chat and admin app](apps/web/README.md) runs separately. Both share protocol definitions and test tooling. Run the commands below from the repository root.

### Start the local gateway

Use Bash or Zsh with nvm to install the Node.js version pinned in this repository. Complete sign-in in the browser before starting the gateway.

```sh
git clone https://github.com/acmerfight/modelport.git
cd modelport
nvm install
npm ci --ignore-scripts
npm start -- login --codex-oauth
npm start -- --codex-oauth
```

The gateway runs in the background. After the first sign-in, `npm start` reuses this mode. ModelPort refreshes credentials automatically. Run `npm start -- status` to check sign-in, the active mode, and the process ID.

### Send a request

Run this in the repository root. It selects the first available model and prints its reply. You should see the model ID followed by `OK`.

```sh
node --input-type=module <<'JS'
import { readFileSync } from 'node:fs'
import OpenAI from 'openai'

const client = new OpenAI({
  baseURL: 'http://127.0.0.1:18741/v1',
  apiKey: readFileSync('apps/gateway/.local/dsh.token', 'utf8').trim(),
  maxRetries: 0,
})

const { data } = await client.models.list()
const model = data[0].id
const reply = await client.responses.create({ model, input: 'Reply only with OK.' })
console.log(model, reply.output_text)
JS
```

### Connect a client to the local gateway

| Client | Setup |
| --- | --- |
| OpenAI-compatible client | Set the base URL to `http://127.0.0.1:18741/v1` and the API key to the **contents** of `apps/gateway/.local/dsh.token`. Choose an ID from `GET /v1/models`. |
| DSH | Run `npm run dsh -- web`. The launcher supplies the key and opens the web UI. |
| Codex CLI or desktop | Run `npm run codex-local -- install` to add a provider to `~/.codex/config.toml`. Then run `codex -p local-dsh` or select **ModelPort** for a new desktop chat. |
| Pi | Follow the [Pi setup](docs/guides/GUIDE.zh-CN.md#pi) to launch a read-only profile. |

## Sign-in options

| Start command | Credentials | Features |
| --- | --- | --- |
| `npm start -- --codex-oauth` | Standalone Codex sign-in above | Output limits and monthly keys |
| `npm start -- --codex` | Existing Codex `auth.json` | Same features |
| `npm start -- --oauth` | Connect your ChatGPT plan with `npm start -- login` first | Owner only. Output limits are omitted by default. Image generation is unavailable. |

Before switching modes, [stop the gateway](docs/guides/GUIDE.zh-CN.md#常见问题) with `kill <PID>` after checking its process ID with `npm start -- status`. To sign out of standalone Codex, run `npm start -- logout --codex-oauth`. The owner key does not spend monthly points. Use [a separate monthly key](docs/guides/MONTHLY.md) to track a quota.

## What you can do

- **Run agent sessions.** Stream output, pass tool calls back to the client, and compact long conversations. Your client decides which tools to run.
- **Monitor usage.** The gateway queues requests by user and tracks usage per key. Open `apps/gateway/.local/monitor.html` to see latency, reported prompt cache hits, and token usage. Keep this link private.
- **Recover a stream.** Run `npm run client-link` and point the client at `http://127.0.0.1:18742/v1`. The helper can resume a buffered stream after a brief gateway connection loss without resending the prompt.
- **Work with media.** Send images or generate new ones. Optional local tools extract video frames and transcribe audio before inference.

Run `npm test` offline without signing in, or `npm run ci:check` for the full project checks. The Worker preview needs Bash and jq. See [deployment and rollback](docs/guides/DEPLOYMENT.md) for the protected release process.

**Guides in Chinese** · [API](docs/guides/API.md) · [Clients and troubleshooting](docs/guides/GUIDE.zh-CN.md) · [Media](docs/guides/API.md#多模态实测) · [Usage and quotas](docs/guides/MONTHLY.md)

[Contributing](docs/CONTRIBUTING.md) · [Support](SUPPORT.md) · [Security](SECURITY.md) · [Developer guide in Chinese](docs/README.md) · [MIT License](LICENSE)
