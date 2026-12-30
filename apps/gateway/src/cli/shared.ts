#!/usr/bin/env node
import { spawn } from "node:child_process";
import { closeSync, existsSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { GatewayError } from "../contracts/error.ts";
import { isRecord } from "../contracts/wire.ts";
import { deadline } from "../infrastructure/deadline.ts";
import { codexProfile, defaultMode, localToken, oauthProfile, sharedUrl } from "../main.ts";
import { selectableModels } from "../provider/models.ts";
import { openStartupLog } from "../storage/diagnostics.ts";

const profileFor = (mode: string | undefined) =>
    mode === "codex-oauth" ? codexProfile : mode === "oauth" ? oauthProfile : undefined;
class SetupError extends Error {
    readonly code: "login_required" | "start_failed" | "mode_conflict";
    constructor(code: SetupError["code"], message: string) {
        super(message);
        this.code = code;
    }
}
function ensureLogin(mode: string | undefined) {
    const profile = profileFor(mode);
    if (profile && !["connected", "refresh_due"].includes(profile.status().state)) {
        throw new SetupError(
            "login_required",
            "Run modelport login" + (mode === "codex-oauth" ? " --codex-oauth" : "") + " first",
        );
    }
}
type Status = {
    readonly pid: number;
    readonly auth_mode?: string;
    readonly models: readonly string[];
    readonly active: number;
    readonly service: string;
};
function isStatus(value: unknown): value is Status {
    return (
        isRecord(value) &&
        value["service"] === "local-responses-v2" &&
        typeof value["pid"] === "number" &&
        typeof value["active"] === "number" &&
        (value["auth_mode"] === undefined || typeof value["auth_mode"] === "string") &&
        Array.isArray(value["models"]) &&
        value["models"].every((m) => typeof m === "string")
    );
}
export function sharedGateway(mode: "status"): Promise<{ readonly status: Status } | null>;
export function sharedGateway(mode?: string): Promise<{
    readonly token: string;
    readonly url: string;
    readonly models: ReturnType<typeof selectableModels>;
    readonly status: Status;
}>;
export async function sharedGateway(mode?: string, parent?: AbortSignal) {
    const signal = deadline(45000, parent);
    signal.throwIfAborted();
    if (mode === "status" && !existsSync(new URL("../../.local/dsh.token", import.meta.url))) {
        return null;
    }
    const token = localToken();
    const get = (path: string) =>
        fetch(sharedUrl + path, {
            headers: { authorization: "Bearer " + token },
            signal: deadline(3000, signal),
            redirect: "error",
        }).then(async (r) => {
            if (!r.ok) {
                throw new GatewayError("gateway_unavailable", "Gateway HTTP " + r.status);
            }
            return r.json();
        });
    const ready = async () => {
        const status = await get("/status");
        if (!isStatus(status)) {
            throw new GatewayError("wrong_gateway", "Wrong gateway service");
        }
        return status;
    };
    let status: Status | undefined;
    try {
        status = await ready();
    } catch (e) {
        if (!(e instanceof Error && e.cause instanceof Error && "code" in e.cause && e.cause.code === "ECONNREFUSED")) {
            throw e;
        }
        if (mode === "status") {
            return null;
        }
        const selected = mode ?? defaultMode();
        ensureLogin(selected);
        const file = openStartupLog(fileURLToPath(new URL("../../.local/", import.meta.url)));
        const child = spawn(
            process.execPath,
            [fileURLToPath(new URL("../main.ts", import.meta.url)), "--" + selected],
            {
                cwd: fileURLToPath(new URL("../../", import.meta.url)),
                detached: true,
                stdio: ["ignore", file ?? "ignore", file ?? "ignore"],
            },
        );
        let failed = false;
        child.on("error", () => {
            failed = true;
        });
        child.unref();
        if (file !== undefined) {
            closeSync(file);
        }
        for (let i = 0; i < (selected !== "codex" ? 300 : 130); i++) {
            await wait(100, undefined, { signal });
            if (failed || child.exitCode !== null || child.signalCode !== null) {
                break;
            }
            try {
                status = await ready();
                break;
            } catch (err) {
                if (
                    !(
                        err instanceof Error &&
                        err.cause instanceof Error &&
                        "code" in err.cause &&
                        err.cause.code === "ECONNREFUSED"
                    )
                ) {
                    throw err;
                }
            }
        }
        if (!status) {
            throw new SetupError(
                "start_failed",
                "Gateway failed to start. Run modelport login or check .local/gateway.log",
            );
        }
    }
    if (mode === "status") {
        return { status };
    }
    if (mode && mode !== (status.auth_mode ?? "codex")) {
        throw new SetupError(
            "mode_conflict",
            "Another authentication mode is active. Stop the current gateway before switching.",
        );
    }
    ensureLogin(status.auth_mode);
    return { token, models: selectableModels(await get("/models")), url: sharedUrl, status };
}
async function launchBrowser(url: string, signal: AbortSignal) {
    console.log("Continue with ChatGPT in your browser. This request expires in three minutes.");
    const child = spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], {
        stdio: "ignore",
        signal,
        timeout: 10000,
    });
    child.unref();
    await new Promise<void>((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", (code) =>
            code === 0 ? resolve() : reject(new GatewayError("browser_launch_failed", "Browser failed to launch")),
        );
    }).catch(() => {
        signal.throwIfAborted();
        if (!process.stdout.isTTY) {
            throw new GatewayError("invalid_command", "Invalid command");
        }
        console.log("Open this one-time authorization link on this machine:", url);
    });
}
async function cli([command = "start", flag, ...rest]: string[]) {
    if (!flag && command.startsWith("--") && command !== "--help") {
        flag = command;
        command = "start";
    }
    if (
        rest.length ||
        (flag &&
            !(command === "start" && ["--oauth", "--codex", "--codex-oauth"].includes(flag)) &&
            !(["login", "logout"].includes(command) && flag === "--codex-oauth"))
    ) {
        throw new GatewayError("invalid_command", "Invalid command");
    }
    const auth = flag === "--codex-oauth" ? codexProfile : oauthProfile;
    if (command === "login" || command === "logout") {
        const controller = new AbortController();
        const cancel = () => controller.abort();
        process.once("SIGINT", cancel);
        try {
            if (command === "logout") {
                if (await auth.logout(controller.signal)) {
                    console.log("ModelPort OAuth signed out.");
                } else {
                    console.error(
                        "Local credentials cleared. Remote revocation unconfirmed. Disconnect ModelPort in ChatGPT Settings.",
                    );
                    process.exitCode = 1;
                }
                return;
            }
            await auth.login((url) => launchBrowser(url, controller.signal), controller.signal);
            console.log("Signed in. Stop any existing gateway before starting modelport start --" + auth.mode + ".");
        } finally {
            process.off("SIGINT", cancel);
        }
    } else if (command === "status") {
        const profile = oauthProfile.status();
        console.log("Codex OAuth:", codexProfile.status().state);
        console.log("ModelPort OAuth:", profile.state, profile.expires ?? "");
        const gateway = await sharedGateway("status");
        if (gateway) {
            const { pid, models, auth_mode } = gateway.status;
            console.log("Gateway", auth_mode ?? "codex", "PID", pid, "models", models.length);
        } else {
            console.log("Gateway stopped");
        }
    } else if (command === "start") {
        const g = await sharedGateway(flag?.slice(2));
        console.log(
            "ModelPort",
            g.url,
            "PID",
            g.status.pid,
            g.status.auth_mode ?? "codex",
            "active",
            g.status.active,
            "models",
            g.models.length,
        );
    } else if (command === "--help" || command === "help") {
        console.log(
            "modelport login [--codex-oauth] | status | logout [--codex-oauth] | start [--oauth | --codex | --codex-oauth]",
        );
        console.log(
            "Standalone Codex: modelport login --codex-oauth, then modelport start --codex-oauth. This becomes the default mode.",
        );
        console.log(
            "--oauth omits unsupported output limits and truncation (strict requests reject them). Use --codex-oauth or --codex for image generation or monthly keys.",
        );
        console.log(
            "Use npm start -- <command> from a checkout. --oauth is personal only. --codex uses your existing Codex login.",
        );
    } else {
        throw new GatewayError("invalid_command", "Invalid command");
    }
}
if (import.meta.main) {
    try {
        await cli(process.argv.slice(2));
    } catch (e) {
        const code = e instanceof Error && "code" in e && typeof e.code === "string" ? e.code : "";
        const message =
            code.startsWith("oauth_") || ["account_changed", "upstream_authentication_failed"].includes(code)
                ? code
                : e instanceof SetupError
                  ? e.message
                  : "Command failed. Run modelport --help.";
        console.error(message);
        process.exitCode = 1;
    }
}
