# ModelPort

English · [简体中文](README.zh-CN.md)

ModelPort is a local gateway for coding agents and scripts. Connect them to one endpoint to use the models available through your Codex account. It supports OpenAI Responses, Chat Completions, and a subset of Anthropic Messages.

**Inference runs on OpenAI servers.** Requests use your Codex sign-in and count toward your quota. Keep the gateway on loopback and the contents of `.local/` private.

## Quick start

Sign in to Codex with ChatGPT. ModelPort reads the saved credentials (`~/.codex/auth.json` or `$CODEX_HOME/auth.json`). These commands use Bash or Zsh with nvm to install Node.js 26.13.1.

```sh
git clone https://github.com/acmerfight/modelport.git
cd modelport
nvm install
npm ci --ignore-scripts
npm start
```

The gateway runs in the background. `npm start` prints its URL, process ID, and model count. Run it again to check the same process.

### Send a request

Run this in the repository root. It selects the first available model and prints its reply. You should see the model ID followed by `OK`.

```sh
node --input-type=module <<'JS'
import { readFileSync } from 'node:fs'
import OpenAI from 'openai'

const client = new OpenAI({
  baseURL: 'http://127.0.0.1:18741/v1',
  apiKey: readFileSync('.local/dsh.token', 'utf8').trim(),
  maxRetries: 0,
})

const { data } = await client.models.list()
const model = data[0].id
const reply = await client.responses.create({ model, input: 'Reply only with OK.' })
console.log(model, reply.output_text)
JS
```

### Connect a client

| Client | Setup |
| --- | --- |
| OpenAI-compatible client | Set the base URL to `http://127.0.0.1:18741/v1` and the API key to the **contents** of `.local/dsh.token`. Choose an ID from `GET /v1/models`. |
| DSH | Run `node dsh.mjs web`. The launcher supplies the key and opens the web UI. |
| Codex CLI or desktop | Run `node codex-local.mjs install` to add a provider to `~/.codex/config.toml`. Then run `codex -p local-dsh` or select **ModelPort** for a new desktop chat. |
| Pi | Follow the [Pi setup](docs/GUIDE.zh-CN.md#pi) to launch a read-only profile. |

## What you can do

- **Run agent sessions.** Stream output, pass tool calls back to the client, and compact long conversations. Your client decides which tools to run.
- **Manage shared usage.** The gateway queues requests by user and tracks usage per key. Open `.local/monitor.html` to see latency, prompt cache hits, and token usage. Keep this link private.
- **Recover a stream.** Run `node client-link.mjs` and point the client at `http://127.0.0.1:18742/v1`. The helper can resume a buffered stream after a brief gateway connection loss without resending the prompt.
- **Work with media.** Send images or generate new ones. Optional local tools extract video frames and transcribe audio before inference.

Run `npm test` offline without signing in, or `npm run ci:check` for the full project checks.

**Guides in Chinese** · [API](docs/API.md) · [Clients and troubleshooting](docs/GUIDE.zh-CN.md) · [Media](docs/MEDIA-V2.md) · [Usage and quotas](docs/MONTHLY.md)

[MIT License](LICENSE)
