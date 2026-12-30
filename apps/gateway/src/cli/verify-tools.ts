import { randomUUID } from "node:crypto";
import { GatewayError } from "../contracts/error.ts";
import { newToken, startGateway } from "../main.ts";
import { productionBase, toolClient } from "../provider/tool-client.ts";
import { openMonthly } from "../service/monthly.ts";

const model = "gpt-6.3-astra";
const name = `qa-${randomUUID()}`;
const signal = AbortSignal.timeout(600_000);

async function confirmRevoked(base: string, key: string) {
    const res = await fetch(`${base}/usage`, {
        headers: { authorization: `Bearer ${key}` },
        redirect: "error",
        signal: AbortSignal.timeout(15000),
    });
    await res.body?.cancel();
    if (res.status !== 401) {
        throw new GatewayError("revoke_failed", "Expected 401");
    }
    console.log("Temporary key revoked, verified HTTP 401");
}
async function verify(db: Awaited<ReturnType<typeof openMonthly>>, base: string) {
    const { id, key } = db.issue(name, `${name}@example.test`, {
        trial: true,
        days: 1,
        models: [model],
        defaultModel: model,
        effort: "medium",
        points: 60,
        concurrency: 1,
    });
    const revoke = () => db.revoke(name);
    const stop = () => {
        revoke();
        process.exit(1);
    };
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
    try {
        console.log("Temporary trial created", name);
        const request = toolClient(base, key, model);
        const answer = await request(
            {
                type: "web_search",
                query: "Find the release date for Node.js 24.0.0 on the official nodejs.org website. Include its URL.",
            },
            signal,
        );
        if (!answer.includes("https://nodejs.org/") || !answer.includes("2025")) {
            throw new GatewayError("no_source", "Missing official source");
        }
        console.log("Search returned an official source");
        const image = await request(
            { type: "image_generation", prompt: "Draw one orange sphere on a solid blue background. No text." },
            signal,
        );
        if (!image.startsWith("/9j/") || image.length < 1024) {
            throw new GatewayError("no_image", "Missing JPEG");
        }
        console.log("Received JPEG", image.length);
        const edited = await request(
            {
                type: "image_generation",
                prompt: "Edit the reference image. Make the sphere bright green, preserving the blue background.",
                image: `data:image/jpeg;base64,${image}`,
            },
            signal,
        );
        if (!edited.startsWith("/9j/") || edited.length < 1024 || edited === image) {
            throw new GatewayError("no_edit", "Missing edit");
        }
        const bill = db.info(id);
        if (
            bill.web_search.count < 1 ||
            bill.image_generation.count !== 2 ||
            bill.pending !== 0 ||
            bill.reserved_points !== 0 ||
            !(bill.used_points > 0)
        ) {
            throw new GatewayError("unexpected_bill", "Unexpected usage");
        }
        console.log(
            "Received distinct edit",
            edited.length,
            "images",
            bill.image_generation.count,
            "searches",
            bill.web_search.count,
            "points",
            bill.used_points,
            "pending",
            bill.pending,
            "reserved",
            bill.reserved_points,
        );
    } finally {
        revoke();
        process.off("SIGTERM", stop);
        process.off("SIGINT", stop);
        await confirmRevoked(base, key);
    }
}
async function main() {
    const target = process.argv[2];
    if (target !== "--production" && target !== "--local") {
        throw new GatewayError("usage", "Select a target");
    }
    const local = target === "--local";
    const db = await openMonthly(local ? ":memory:" : undefined);
    try {
        const gateway = local ? await startGateway({ monthly: db, token: newToken() }) : undefined;
        try {
            await verify(db, gateway?.url ?? productionBase);
        } finally {
            gateway?.close();
        }
    } finally {
        db.close();
    }
}
await main().catch((error) => {
    console.error(error instanceof GatewayError ? error.code : "verification_failed");
    process.exitCode = 1;
});
