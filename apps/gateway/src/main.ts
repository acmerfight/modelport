import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { modelPortAuth } from "./auth/oauth.ts";
import { GatewayError } from "./contracts/error.ts";
import { createMonitor } from "./http/monitor.ts";
import { serveGateway } from "./http/server.ts";
import type { GatewayOptions } from "./http/types.ts";
import { currentAccount, post } from "./provider/direct.ts";
import { dshPatch, loadModels } from "./provider/models.ts";
import { toolClient } from "./provider/tool-client.ts";
import { webAccess } from "./provider/web-access.ts";
import { openMonthly } from "./service/monthly.ts";
import { requestJournal } from "./storage/diagnostics.ts";
import { restartState } from "./storage/restart-state.ts";

const portNumber = 18741;
export const sharedUrl = "http://127.0.0.1:" + portNumber + "/v1";

export const newToken = () => "local-" + randomBytes(32).toString("hex");
const base = new URL("../.local/", import.meta.url);
export const oauthProfile = modelPortAuth(fileURLToPath(new URL("oauth/", base)));
// Codex native OAuth uses a separate grant and never receives a ChatGPT plan token.
export const codexProfile = modelPortAuth(fileURLToPath(new URL("codex-oauth/", base)), {
    issuer: "https://auth.openai.com",
    resource: "https://chatgpt.com/backend-api/codex",
    codexClient: "app_EMoamEEZ73f0CkXaXp7hrann",
    port: 1455,
});
export function defaultMode() {
    if (codexProfile.status().state !== "unconfigured") {
        return "codex-oauth";
    }
    return !lstatSync(new URL("account.sha256", base), { throwIfNoEntry: false }) &&
        oauthProfile.status().state !== "unconfigured"
        ? "oauth"
        : "codex";
}
export function localToken() {
    mkdirSync(base, { recursive: true, mode: 0o700 });
    const path = new URL("dsh.token", base);
    try {
        writeFileSync(path, newToken() + "\n", { mode: 0o600, flag: "wx" });
    } catch (err) {
        if (!(err instanceof Error && "code" in err && err.code === "EEXIST")) {
            throw err;
        }
    }
    return readCredential(path, /^local-[a-f0-9]{64}$/);
}

function managementKey() {
    const env = process.env["MODELPORT_MANAGEMENT_KEY"];
    if (env !== undefined) {
        return env;
    }
    const path = new URL("management.token", base);
    return lstatSync(path, { throwIfNoEntry: false }) ? readCredential(path, /^mp-admin-[a-f0-9]{64}$/) : undefined;
}

function readCredential(path: URL, pattern: RegExp) {
    const st = lstatSync(path);
    if (!st.isFile() || st.uid !== process.getuid?.() || st.mode & 0o077) {
        throw new GatewayError("unsafe_token_file", "Private gateway token requires a user-owned 0600 file");
    }
    const token = readFileSync(path, "utf8").trim();
    if (!pattern.test(token)) {
        throw new GatewayError("invalid_gateway_token", "Invalid local gateway credential");
    }
    return token;
}

export async function startGateway(
    options: GatewayOptions & {
        readonly webOrigin?: string | undefined;
        readonly checkpointPath?: string | undefined;
        readonly oauth?: ReturnType<typeof modelPortAuth> | undefined;
    },
) {
    const web = webAccess(options.webOrigin, options.managementKey);
    const { token, expectedAccount, checkpointPath, send = post } = options;
    if (!token || token.length < 32) {
        throw new GatewayError("weak_gateway_token", "Expected a strong gateway token");
    }
    const { publicOrigin } = options;
    if (
        publicOrigin !== undefined &&
        (!publicOrigin.startsWith("https://") || URL.parse(publicOrigin)?.origin !== publicOrigin)
    ) {
        throw new GatewayError("invalid_public_origin", "Expected a public HTTPS origin");
    }
    if (options.oauth) {
        if (options.monthly && options.oauth.mode !== "codex-oauth") {
            throw new GatewayError("personal_gateway_required", "OAuth plan access requires a personal gateway");
        }
        const auth = await options.oauth.upstream();
        if (expectedAccount && auth.expectedAccount !== expectedAccount) {
            throw new GatewayError(
                "account_changed",
                "Account changed. Restore the bound login before starting this gateway.",
            );
        }
        const checkpoint = checkpointPath ? restartState(checkpointPath, token, auth.expectedAccount) : null;
        return serveGateway({
            ...options,
            toolClient,
            checkAccess: web?.checkAccess,
            saveImage: web?.saveImage,
            ...auth,
            checkpoint,
            authMode: options.oauth.mode,
        });
    }
    const models = options.models ?? (await loadModels());
    const checkpoint = checkpointPath ? restartState(checkpointPath, token, expectedAccount) : null;
    return serveGateway({
        ...options,
        toolClient,
        checkAccess: web?.checkAccess,
        saveImage: web?.saveImage,
        models,
        send,
        checkpoint,
    });
}
if (import.meta.main) {
    process.umask(0o077);
    const token = localToken();
    const mode = process.argv[2]?.slice(2) ?? defaultMode();
    if (!["codex", "oauth", "codex-oauth"].includes(mode)) {
        throw new GatewayError("unknown_gateway_mode", "Unknown gateway mode");
    }
    const oauth = mode === "oauth" ? oauthProfile : mode === "codex-oauth" ? codexProfile : undefined;
    let expectedAccount: string | undefined;
    if (mode !== "oauth") {
        const pin = new URL("account.sha256", base);
        expectedAccount = oauth ? oauth.boundAccount() : currentAccount();
        try {
            writeFileSync(pin, expectedAccount, { flag: "wx", mode: 0o600 });
        } catch (e) {
            if (!(e instanceof Error && "code" in e && e.code === "EEXIST")) {
                throw e;
            }
        }
        if (readFileSync(pin, "utf8") !== expectedAccount) {
            throw new GatewayError(
                "account_changed",
                "Account changed. Restore the bound login before starting this gateway.",
            );
        }
    }
    const monitor = createMonitor(fileURLToPath(base), requestJournal(fileURLToPath(base)));
    const monthly = mode === "oauth" ? undefined : await openMonthly();
    const reviews = monthly?.reviewCount();
    if (reviews) {
        console.warn("billing_pending_review", reviews);
    }
    const gateway = await startGateway({
        token,
        port: portNumber,
        publicOrigin: process.env["MODELPORT_PUBLIC_ORIGIN"],
        managementKey: managementKey(),
        webOrigin: process.env["MODELPORT_WEB_ORIGIN"] ?? "http://127.0.0.1:8787",
        oauth,
        checkpointPath:
            process.env["LOCAL_RESTART_STATE"] === "1"
                ? fileURLToPath(new URL(mode === "oauth" ? "oauth/restart-state.bin" : "restart-state.bin", base))
                : undefined,
        monitor,
        expectedAccount,
        sockets: true,
        monthly,
    });
    writeFileSync(new URL("dsh.patch.yml", base), dshPatch(gateway.models, gateway.url));
    console.log("ModelPort", gateway.url, gateway.models.length, "models");
    const stop = () => {
        gateway.close();
        process.exitCode = 0;
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
}
