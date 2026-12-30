import { spawnSync } from "node:child_process";

import { generateKeyPairSync, privateDecrypt, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";
import { GatewayError } from "../../src/contracts/error.ts";
import { productionBase } from "../../src/provider/tool-client.ts";
import { cli, clientOptions, desktop, required } from "../support/codex-clients.ts";

function ensure(ok: unknown, code: string): asserts ok {
    if (!ok) {
        throw new GatewayError(code, "Codex verification failed");
    }
}
const local = process.argv[2] === "--local";
const port = process.argv[3];
ensure(
    local
        ? port && /^\d{1,5}$/.test(port)
        : process.argv[2] === "--production" && process.env["GITHUB_REF_PROTECTED"] === "true",
    "invalid_target",
);
const base = local ? `http://127.0.0.1:${port}/v1` : productionBase;
const root = required("RUNNER_TEMP");
function usage(key: string) {
    return fetch(`${base}/usage`, {
        headers: { authorization: `Bearer ${key}` },
        redirect: "error",
        signal: AbortSignal.timeout(15000),
    });
}
function installer(dir: string, command: string, key?: string) {
    const args = local && command === "setup" && port ? [command, "--local", port] : [command];
    const result = spawnSync(required("MODELPORT_BIN"), args, {
        ...clientOptions(dir),
        input: key ?? "",
        encoding: "utf8",
        timeout: 65000,
    });
    if (result.status !== 0) {
        const code = /^ModelPort \[([a-z_]+)\]/.exec(result.stderr ?? "")?.[1];
        throw new GatewayError(code ?? "installer_failed", "Installer failed");
    }
}
async function exercise(dir: string, key: string) {
    installer(dir, "setup", key);
    try {
        const config = join(dir, "config.toml");
        ensure(!readFileSync(config, "utf8").includes(key), "unexpected_secret");
        await cli(dir, new URL(base).origin);
        await desktop(dir, new URL(base).origin);
        const res = await usage(key);
        ensure(res.ok, "usage_failed");
        const bill = z
            .object({
                web_search: z.object({ count: z.number().min(2) }),
                image_generation: z.object({ count: z.literal(4) }),
                used_points: z.number().positive(),
                pending: z.literal(0),
                reserved_points: z.literal(0),
            })
            .parse(await res.json());
        console.log("Settled", JSON.stringify(bill));
    } finally {
        installer(dir, "uninstall");
        ensure(!readFileSync(join(dir, "config.toml"), "utf8").includes("modelport"), "uninstall_failed");
        console.log("Client configuration and credential removed");
    }
}
const receipt = join(root, "codex-trial-id");

function remote(id: string, recipient?: string) {
    ensure(z.uuid().safeParse(id).success, "invalid_trial");
    const operation = recipient ? `--issue-client ${id} ${recipient}` : `--revoke-client ${id}`;
    const command = `/usr/local/bin/node /app/apps/gateway/src/cli/verify-tools.ts ${operation}`;
    const result = spawnSync(
        "flyctl",
        ["ssh", "console", "-a", required("FLY_APP"), "--quiet", "--user", "node", "--command", command],
        { encoding: "utf8", timeout: 50000, stdio: ["ignore", "pipe", "ignore"] },
    );
    ensure(result.status === 0, recipient ? "trial_issue_failed" : "trial_revoke_failed");
    return result.stdout;
}
function issue() {
    const id = randomUUID();
    console.log("Disposable trial", `qa-codex-${id}`);
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    writeFileSync(receipt, id, { mode: 0o600, flag: "wx" });
    const recipient = publicKey.export({ type: "spki", format: "der" }).toString("base64url");
    const wrapped = /TRIAL ([A-Za-z0-9_-]+)/.exec(remote(id, recipient))?.[1];
    ensure(wrapped, "trial_missing");
    return privateDecrypt({ key: privateKey, oaepHash: "sha256" }, Buffer.from(wrapped, "base64url")).toString();
}
async function revoke(key?: string) {
    if (local || !existsSync(receipt)) {
        return;
    }
    ensure(remote(readFileSync(receipt, "utf8")).includes("REVOKED"), "revoke_failed");
    rmSync(receipt);
    if (key) {
        const denied = await usage(key);
        await denied.body?.cancel();
        ensure(denied.status === 401, "access_not_revoked");
        console.log("Temporary key revoked, verified HTTP 401");
    }
}
async function verify() {
    const dir = mkdtempSync(join(root, "codex-"));
    let key: string | undefined;
    try {
        key = local ? readFileSync(0, "utf8").trim() : issue();
        ensure(/^sk-month-[0-9a-f]{64}$/.test(key), "invalid_key");
        await exercise(dir, key);
    } finally {
        try {
            await revoke(key);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }
}
try {
    if (!local && port === "--cleanup") {
        await revoke();
    } else {
        await verify();
    }
} catch (e) {
    console.error(
        e instanceof GatewayError
            ? e.code
            : e instanceof z.ZodError
              ? `invalid_response_${e.issues[0]?.path.join("_")}`
              : "acceptance_failed",
    );
    process.exitCode = 1;
}
