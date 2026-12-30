import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
    constants,
    copyFileSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { executable } from "../config/executable.ts";
import { GatewayError } from "../contracts/error.ts";
import { writeCatalog } from "../provider/client-profiles.ts";
import { sharedGateway } from "./shared.ts";

const g = await sharedGateway();
const model = "gpt-6.3-astra",
    provider = "local_responses";
const tokenPath = fileURLToPath(new URL("../../.local/dsh.token", import.meta.url));
const snippet = `
# BEGIN local_responses (local-only, optional)
[model_providers.${provider}]
name = "ModelPort"
base_url = "${g.url}"
wire_api = "responses"
requires_openai_auth = false
supports_websockets = false
request_max_retries = 0
stream_max_retries = 0
stream_idle_timeout_ms = 300000
http_headers = { "X-Local-Client" = "codex" }

[model_providers.${provider}.auth]
command = "/bin/cat"
args = [${JSON.stringify(tokenPath)}]
timeout_ms = 5000
refresh_interval_ms = 60000
# END local_responses
`;
const options = `model_provider = "${provider}"
model = "${model}"
model_reasoning_effort = "low"
web_search = "disabled"
`;
if (process.argv[2] === "install") {
    const dir = join(homedir(), ".codex"),
        file = join(dir, "config.toml");
    const prev = readFileSync(file, "utf8");
    if (!prev.includes(snippet)) {
        if (prev.includes("[model_providers.local_responses")) {
            throw new GatewayError("existing_provider", "Existing provider differs");
        }
        copyFileSync(file, join(dir, "config.toml.before-local-" + Date.now()), constants.COPYFILE_EXCL);
        writeFileSync(file, snippet, { flag: "a" });
    }
    const profile = join(dir, "local-dsh.config.toml");
    const catalogPath = fileURLToPath(new URL("../../.local/cli-models.json", import.meta.url));
    const next = options + writeCatalog(catalogPath, g.models);
    const old = existsSync(profile) ? readFileSync(profile, "utf8") : null;
    if (old !== null && old !== options && old !== next) {
        throw new GatewayError(
            "custom_profile",
            "Preserving custom local-dsh profile. Add model_catalog_json manually.",
        );
    }
    if (old === options) {
        copyFileSync(profile, profile + ".before-catalog-" + Date.now(), constants.COPYFILE_EXCL);
    }
    if (old !== next) {
        writeFileSync(profile, next, { mode: 0o600, flag: old === null ? "wx" : "w" });
    }
    console.log("Registered optional provider", provider);
} else if (process.argv[2] === "verify") {
    const dir = mkdtempSync(join(tmpdir(), "codex-native-")),
        work = join(dir, "work");
    mkdirSync(work);
    const value = "batch-" + randomBytes(6).toString("hex");
    writeFileSync(join(work, "ticket.txt"), value);
    const useSocket = process.argv.includes("--ws");
    writeFileSync(
        join(dir, "config.toml"),
        options + (useSocket ? snippet.replace("supports_websockets = false", "supports_websockets = true") : snippet),
    );
    const proc = spawn(executable("codex"), ["app-server"], {
        cwd: work,
        env: {
            HOME: dir,
            CODEX_HOME: dir,
            PATH: dirname(process.execPath) + ":/usr/bin:/bin:/usr/sbin:/sbin",
            SHELL: "/bin/zsh",
            LANG: "en_US.UTF-8",
        },
        stdio: ["pipe", "pipe", "pipe"],
        timeout: 180000,
    });
    const rpc = (method: string, params: unknown, id?: number) =>
        proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    let th: string | undefined,
        turn = 0,
        message = "",
        ok = false;
    function next() {
        turn++;
        message = "";
        const text =
            turn === 1
                ? "Read only ticket.txt in the current directory using a local read-only tool. Reply only with its exact contents. Do not change anything."
                : "Repeat just the ticket from the previous turn from memory. Do not call any tools.";
        rpc(
            "turn/start",
            { threadId: th, input: [{ type: "text", text, text_elements: [] }], effort: "low", model },
            turn + 2,
        );
    }
    proc.stderr.on("data", () => {});
    const lines = createInterface({ input: proc.stdout });
    lines.on("line", (l) => {
        let a: {
            readonly error?: { readonly code: string; readonly message?: string };
            readonly id?: number;
            readonly method?: string;
            readonly result: {
                readonly model: string;
                readonly modelProvider: string;
                readonly thread: { readonly id: string };
            };
            readonly params: {
                readonly item: { readonly type: string; readonly text: string };
                readonly turn: { readonly status: string };
                readonly error?: { readonly message?: string };
            };
        };
        try {
            a = JSON.parse(l);
        } catch {
            return;
        }
        if (a.error) {
            console.log("RPC error", a.error.code, a.error.message?.replaceAll(g.token, "[redacted]").slice(0, 180));
            proc.kill();
            return;
        }
        if (a.id === 1) {
            rpc("initialized", {});
            rpc(
                "thread/start",
                {
                    model,
                    modelProvider: provider,
                    cwd: work,
                    approvalPolicy: "never",
                    sandbox: "read-only",
                    ephemeral: true,
                },
                2,
            );
        }
        if (a.id === 2) {
            console.log("App server", a.result.model, a.result.modelProvider);
            if (a.result.modelProvider !== provider) {
                proc.kill();
                return;
            }
            th = a.result.thread.id;
            next();
        }
        if (a.method === "item/completed") {
            const item = a.params.item;
            console.log("completed item", item.type);
            if (item.type === "agentMessage") {
                message = item.text.trim();
            }
        }
        if (a.method === "turn/completed") {
            const good = a.params.turn.status === "completed" && message === value;
            console.log("turn", turn, a.params.turn.status, "exact", good);
            if (turn === 1 && good) {
                rmSync(join(work, "ticket.txt"));
                next();
            } else {
                ok = turn === 2 && good;
                proc.kill();
            }
        }
        if (a.method === "error") {
            console.log("response error", a.params.error?.message?.replaceAll(g.token, "[redacted]").slice(0, 160));
        }
    });
    rpc(
        "initialize",
        {
            clientInfo: { name: "modelport_check", title: "ModelPort verification", version: "1.0.0" },
            capabilities: { experimentalApi: true },
        },
        1,
    );
    await once(proc, "close");
    rmSync(dir, { recursive: true, force: true });
    if (!ok) {
        throw new GatewayError("codex_verification_failed", "Live Codex verification failed");
    }
} else {
    throw new GatewayError("invalid_command", "Choose install or verify");
}
