import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { sharedGateway } from "../../src/cli/shared.ts";
import { events } from "../../src/contracts/events.ts";
import type { ResponseData } from "../../src/contracts/wire.ts";
import { replies } from "../support/responses.ts";

// Explicit live benchmark: 5 interleaved workloads, 10 turns each. Synthetic input only.

const phase = process.argv[2] ?? "";
if (!["before", "after"].includes(phase)) {
    throw Error("Choose before or after");
}
const dir = new URL("../../.local/", import.meta.url);
const path = new URL("pair-" + phase + ".json", dir);
if (existsSync(path)) {
    throw Error("Move the prior results before a new run");
}
const seedPath = new URL("pair-seed", dir);
if (phase === "before") {
    writeFileSync(seedPath, randomUUID(), { mode: 0o600 });
}
const seed = readFileSync(seedPath, "utf8");
const ticket = (key: string) =>
    createHash("sha256")
        .update(seed + key)
        .digest("hex")
        .slice(0, 8);
const { url, token, status } = await sharedGateway();
const model = "gpt-6.3-astra";
const rows = [];
const groups = ["R-instructions", "C-system", "R-tools", "C-history", "R-document"];
const role = (role: string, content: string) => ({ role, content });
const history: ReturnType<typeof role>[][] = groups.map(() => []);
for (let round = 1; round <= 10; round++) {
    for (const [i, group] of groups.entries()) {
        const prefix =
            "Reference " +
            ticket(group) +
            "\n" +
            Array.from(
                { length: 190 },
                (_, k) => "Entry " + k + " is a stable reference for this synthetic test.",
            ).join("\n") +
            "\nReturn only the requested code. Do not use tools.";
        const expected = ticket(group + round);
        const prompt = "Return only this exact code: " + expected;
        const chat = group.startsWith("C");
        const stream = round % 2 === 0;
        const messages = history[i];
        if (!messages) {
            throw Error("Missing history");
        }
        const body: Record<string, unknown> = {
            model,
            stream,
            ...(chat
                ? {
                      reasoning_effort: "low",
                      max_completion_tokens: 64,
                      ...(stream ? { stream_options: { include_usage: true } } : {}),
                  }
                : { reasoning: { effort: "low" }, max_output_tokens: 64 }),
        };
        if (i === 0) {
            Object.assign(body, { instructions: prefix, input: prompt });
        }
        if (i === 1) {
            body["messages"] = [role("system", prefix), role("user", prompt)];
        }
        if (i === 2) {
            Object.assign(body, {
                tools: [
                    {
                        type: "function",
                        name: "read_index",
                        description: "Read an entry by index",
                        parameters: { type: "object", properties: { index: { type: "integer" } } },
                    },
                ],
                input: [role("developer", prefix), ...messages, role("user", prompt)],
            });
        }
        if (i === 3) {
            body["messages"] = [...messages, role("user", (round === 1 ? prefix + "\n" : "") + prompt)];
        }
        if (i === 4) {
            body["input"] = prefix + "\n" + prompt;
        }
        const t = Date.now();
        const row: {
            phase: string;
            group: string;
            round: number;
            stream: boolean;
            ok: boolean;
            status?: number;
            source?: string | null;
            request?: string | null;
            firstTextMs?: number;
            ms?: number;
            input?: number;
            cached?: number;
            error?: string;
        } = { phase, group, round, stream, ok: false };
        try {
            const res = await fetch(url + (chat ? "/chat/completions" : "/responses"), {
                method: "POST",
                headers: {
                    authorization: "Bearer " + token,
                    "content-type": "application/json",
                    "user-agent": "FixtureAgent-" + i + "/1.0",
                },
                body: JSON.stringify(body),
                signal: AbortSignal.timeout(90000),
                redirect: "error",
            });
            row.status = res.status;
            row.source = res.headers.get("x-local-cache-source");
            row.request = res.headers.get("x-request-id");
            if (!res.ok) {
                throw Error("HTTP_" + res.status);
            }
            let result = "",
                u:
                    | (NonNullable<ResponseData["usage"]> & {
                          prompt_tokens?: number;
                          completion_tokens?: number;
                          prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
                      })
                    | undefined,
                done = false;
            if (stream) {
                for await (const e of events(res.body)) {
                    const delta = chat
                        ? e.choices?.[0]?.delta?.content
                        : e.type === "response.output_text.delta"
                          ? e.delta
                          : null;
                    if (delta) {
                        row.firstTextMs ??= Date.now() - t;
                        result += delta;
                    }
                    if (chat ? e.choices?.[0]?.finish_reason === "stop" : e.type === "response.completed") {
                        done = true;
                    }
                    u = e.response?.usage ?? e.usage ?? u;
                }
            } else {
                const data = replies.generation.parse(await res.json());
                result = chat
                    ? (data.choices?.[0]?.message.content ?? "")
                    : data.output
                          .flatMap((i) => i.content ?? [])
                          .map((c) => c.text ?? "")
                          .join("");
                done = chat ? data.choices?.[0]?.finish_reason === "stop" : data.status === "completed";
                u = data.usage ?? undefined;
            }
            const details = u?.input_tokens_details ?? u?.prompt_tokens_details;
            Object.assign(row, {
                ok: done && result.trim() === expected,
                input: u?.input_tokens ?? u?.prompt_tokens,
                cached: details?.cached_tokens,
                written: details?.cache_write_tokens,
                output: u?.output_tokens ?? u?.completion_tokens,
            });
        } catch (e) {
            if (!(e instanceof Error)) {
                throw e;
            }
            row.error = e.name;
        }
        row.ms = Date.now() - t;
        rows.push(row);
        if (i === 2 || i === 3) {
            messages.push(
                role("user", (i === 3 && round === 1 ? prefix + "\n" : "") + prompt),
                role("assistant", expected),
            );
        }
        writeFileSync(path, JSON.stringify({ pid: status.pid, rows }, null, 2), { mode: 0o600 });
        console.log(phase, rows.length, group, row.status, row.ok, row.cached, row.input, row.ms);
        if ([401, 403, 429].includes(row.status ?? 0) || rows.slice(-3).filter((r) => !r.ok).length === 3) {
            throw Error("Paused on errors");
        }
    }
}
