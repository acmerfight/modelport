import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { zstdDecompressSync } from "node:zlib";
import { portOf } from "../../src/contracts/network.ts";
import { requestFor } from "../../src/contracts/request.ts";

// Optional reference measurement. No headers, instructions or tool details are saved.

const probe = "Compare the request shape only.";
const direct = requestFor(probe);
const dir = mkdtempSync(join(tmpdir(), "codex-compare-"));
let measured = false;

function compare(label: string, reference: Record<string, unknown>, sample: Record<string, unknown>) {
    const keys = Object.keys(reference).sort();
    const other = Object.keys(sample).sort();
    console.log(label, isDeepStrictEqual(keys, other) ? "same keys" : "different keys", keys.length, other.length);
    if (!isDeepStrictEqual(keys, other)) {
        console.log(
            "CLI only",
            keys.filter((k) => !other.includes(k)),
        );
        console.log(
            "Direct only",
            other.filter((k) => !keys.includes(k)),
        );
    }
}

const server = http.createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/backend-api/codex/responses" || measured) {
        res.writeHead(404).end();
        return;
    }
    try {
        const chunks = [];
        for await (const chunk of req) {
            chunks.push(chunk);
        }
        const data = Buffer.concat(chunks);
        const body = JSON.parse(
            (req.headers["content-encoding"] === "zstd" ? zstdDecompressSync(data) : data).toString(),
        );
        if (body.input.at(-1).content.at(-1).text !== probe) {
            throw Error();
        }
        compare("body", body, direct.body);
        compare("client_metadata", body.client_metadata, direct.body.client_metadata);
        compare(
            "turn metadata",
            JSON.parse(String(req.headers["x-codex-turn-metadata"])),
            JSON.parse(direct.headers["x-codex-turn-metadata"]),
        );
        for (const key of [
            "model",
            "reasoning",
            "tool_choice",
            "stream",
            "store",
            "include",
            "parallel_tool_calls",
            "text",
        ]) {
            console.log(key, isDeepStrictEqual(body[key], direct.body[key]) ? "equal" : "different");
        }
        for (const key of ["accept", "content-encoding", "content-type", "originator", "user-agent"]) {
            console.log(key, req.headers[key] === direct.headers[key] ? "equal" : "different");
        }
        console.log("input items CLI / direct", body.input.length, direct.body.input.length);
        measured = true;
    } catch {
        console.error("Could not compare this CLI request");
    }
    // Stop at the local test server. Never forward the probe.
    res.writeHead(400).end();
});

server.listen(0, "127.0.0.1", () => {
    const base = "http://127.0.0.1:" + portOf(server) + "/backend-api/codex";
    const cfg =
        'model_providers.relay={name="OpenAI",base_url="' +
        base +
        '",wire_api="responses",requires_openai_auth=true,supports_websockets=false,request_max_retries=0,stream_max_retries=0}';
    const child = spawn(
        "codex",
        [
            "exec",
            "--ignore-user-config",
            "--ephemeral",
            "--skip-git-repo-check",
            "--sandbox",
            "read-only",
            "--json",
            "-c",
            'web_search="disabled"',
            "-c",
            'model_provider="relay"',
            "-c",
            cfg,
            probe,
        ],
        { cwd: dir, stdio: "ignore", timeout: 15000 },
    );
    child.on("error", () => console.error("Unable to launch reference CLI"));
    child.on("close", () => {
        server.close();
        rmSync(dir, { recursive: true, force: true });
        if (!measured) {
            process.exitCode = 1;
        }
    });
});
