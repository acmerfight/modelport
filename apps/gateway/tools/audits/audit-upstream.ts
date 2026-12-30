import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { sharedGateway } from "../../src/cli/shared.ts";
import { normalize } from "../../src/http/protocol.ts";
import { currentAccount, post } from "../../src/provider/direct.ts";

// Probe provider support independently of local request validation, with synthetic text only.

mkdirSync(new URL("../../.local/interop/", import.meta.url), { recursive: true, mode: 0o700 });
const account = currentAccount();
const { models } = await sharedGateway();
const catalog = new Map(models.map((m) => [m.id, m]));
const rows = [];
for (const param of [
    {},
    { prompt_cache_options: { mode: "implicit" } },
    { prompt_cache_retention: "in_memory" },
    { temperature: 0 },
    { top_p: 1 },
    { max_output_tokens: 16 },
]) {
    const cap = param.max_output_tokens === 16;
    const request = normalize(
        {
            model: "gpt-6.3-astra",
            reasoning: { effort: "low" },
            input: cap ? "Write the numbers from 1 to 100." : "Return only OK.",
            max_output_tokens: 64,
        },
        catalog,
        randomUUID(),
    );
    Object.assign(request.body, param);
    request.expectedAccount = account;
    const field = Object.keys(param)[0] ?? "control";
    const row: { field: string; status?: unknown; error?: unknown } = { field };
    try {
        for await (const e of await post(request, AbortSignal.timeout(40000))) {
            if (["error", "response.failed", "response.completed", "response.incomplete"].includes(e.type)) {
                const r = e.response;
                Object.assign(row, {
                    event: e.type,
                    echo: Object.hasOwn(r ?? {}, field),
                    reason: r?.incomplete_details?.reason,
                    usage: r?.usage?.output_tokens,
                    details: Object.keys(r?.usage?.input_tokens_details ?? {}),
                });
            }
        }
    } catch (err) {
        if (!(err instanceof Error)) {
            throw err;
        }
        row.status = "status" in err ? err.status : undefined;
        row.error = "code" in err ? err.code : undefined;
    }
    console.log(row);
    rows.push(row);
    if (row.status === 429 || row.status === 401) {
        break;
    }
}
writeFileSync(new URL("../../.local/interop/provider.json", import.meta.url), JSON.stringify(rows, null, 2));
