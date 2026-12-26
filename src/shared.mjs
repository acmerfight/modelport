#!/usr/bin/env node
import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { localToken, sharedUrl } from "./gateway.mjs";
import { selectableModels } from "./models.mjs";
export async function sharedGateway() {
    const token = localToken();
    const get = (path) =>
        fetch(sharedUrl + path, {
            headers: { authorization: "Bearer " + token },
            signal: AbortSignal.timeout(3000),
            redirect: "error",
        }).then(async (r) => {
            if (!r.ok) {
                throw Error("Gateway HTTP " + r.status);
            }
            return r.json();
        });
    const ready = async () => {
        const status = await get("/status");
        if (status.service !== "local-responses-v2") {
            throw Error("Wrong gateway service");
        }
        return status;
    };
    let status;
    try {
        status = await ready();
    } catch (e) {
        if (e.cause?.code !== "ECONNREFUSED") {
            throw e;
        }
        const file = openSync(new URL("../.local/gateway.log", import.meta.url), "a", 0o600);
        const child = spawn(process.execPath, [fileURLToPath(new URL("./gateway.mjs", import.meta.url))], {
            cwd: fileURLToPath(new URL("../", import.meta.url)),
            detached: true,
            stdio: ["ignore", file, file],
        });
        child.unref();
        closeSync(file);
        for (let i = 0; i < 130; i++) {
            await wait(100);
            try {
                status = await ready();
                break;
            } catch (err) {
                if (err.cause?.code !== "ECONNREFUSED") {
                    throw err;
                }
            }
        }
        if (!status) {
            throw Error("Gateway failed to start. Check .local/gateway.log");
        }
    }
    return { token, models: selectableModels(await get("/models")), url: sharedUrl, status };
}
if (import.meta.main) {
    const g = await sharedGateway();
    console.log("ModelPort", g.url, "PID", g.status.pid, "active", g.status.active, "models", g.models.length);
}
