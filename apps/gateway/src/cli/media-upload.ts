import { open } from "node:fs/promises";
import { basename } from "node:path";
import { GatewayError } from "../contracts/error.ts";
import { isRecord } from "../contracts/wire.ts";
import { deadline } from "../infrastructure/deadline.ts";
import { sharedGateway } from "./shared.ts";

// Small convenience client. The server never receives the path, only the chosen bytes.

export async function uploadFile(url: string, token: string, path: string, parent?: AbortSignal) {
    const signal = deadline(105000, parent);
    signal.throwIfAborted();
    const base = new URL(url);
    if (
        !((base.protocol === "http:" && base.hostname === "127.0.0.1") || base.protocol === "https:") ||
        base.username ||
        base.password ||
        base.search ||
        base.hash
    ) {
        throw new GatewayError("invalid_media_url", "Use a trusted HTTPS or loopback URL");
    }
    const handle = await open(path, "r");
    let bytes: Buffer<ArrayBuffer>;
    try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > 25 * 1024 * 1024) {
            throw new GatewayError("invalid_file", "Select a regular file up to 25 MiB");
        }
        bytes = await handle.readFile({ signal });
    } finally {
        await handle.close();
    }
    const form = new FormData();
    form.append("purpose", "user_data");
    if (process.env["MEDIA_TTL_SECONDS"]) {
        form.append("expires_after[seconds]", process.env["MEDIA_TTL_SECONDS"]);
    }
    form.append("file", new Blob([bytes]), basename(path));
    const r = await fetch(url.replace(/\/$/, "") + "/files", {
        method: "POST",
        headers: { authorization: "Bearer " + token },
        body: form,
        signal,
        redirect: "error",
    });
    const result = await r.json();
    const id = isRecord(result) && result["id"];
    if (!r.ok || typeof id !== "string" || !/^file-[a-f0-9]{40}$/.test(id)) {
        const error = isRecord(result) && result["error"];
        const code = isRecord(error) && error["code"];
        throw new GatewayError(
            "upload_failed",
            "Media upload " +
                r.status +
                " " +
                (typeof code === "string" && /^[a-z_]{1,60}$/.test(code) ? code : "failed"),
        );
    }
    return "[[media:" + id + "]]";
}
if (import.meta.main) {
    const url = process.env["MEDIA_BASE_URL"];
    const token = process.env["MEDIA_API_KEY"];
    if (Boolean(url) !== Boolean(token)) {
        throw new GatewayError("invalid_media_config", "Set MEDIA_BASE_URL and MEDIA_API_KEY together");
    }
    if (!process.argv[2]) {
        throw new GatewayError("invalid_file", "Choose an audio or video file");
    }
    const g = url && token ? { url, token } : await sharedGateway();
    for (const file of process.argv.slice(2)) {
        console.log(await uploadFile(g.url, g.token, file));
    }
}
