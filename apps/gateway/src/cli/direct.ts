import { GatewayError } from "../contracts/error.ts";
import { ask } from "../provider/session.ts";

if (import.meta.main) {
    try {
        const transport = process.argv[2] === "--ws" ? "ws" : "sse";
        const prompt = process.argv
            .slice(transport === "ws" ? 3 : 2)
            .join(" ")
            .trim();
        if (!prompt) {
            throw new GatewayError("invalid_command", 'Usage: npm run direct -- [--ws] "question"');
        }
        const result = await ask(prompt, { transport, onText: (t) => process.stdout.write(t) });
        console.log();
        console.error(
            "%s response.completed model=%s tokens=%s",
            result.transport,
            result.model,
            result.usage?.total_tokens ?? "unreported",
        );
    } catch (e) {
        console.error(e instanceof Error ? e.message : String(e));
        process.exitCode = 1;
    }
}
