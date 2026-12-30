import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { GatewayError } from "../contracts/error.ts";
import { piProvider, piReadGuide, piReadTools } from "../provider/client-profiles.ts";
import { sharedGateway } from "./shared.ts";

// Optional read-only Pi profile. Use a separate agent directory, leave ~/.pi intact.

const base = fileURLToPath(new URL("../../.local/", import.meta.url));
const bin = join(base, "pi-test/node_modules/.bin/pi");
if (!existsSync(bin)) {
    throw new GatewayError("pi_missing", "Install the Pi package in .local/pi-test as documented in README.md");
}
const g = await sharedGateway();
const spec = g.models.find((m) => m.id === "gpt-6.3-astra");
if (!spec?.levels?.includes("low")) {
    throw new GatewayError("invalid_model", "Requested model is unavailable");
}
const home = join(base, "pi-readonly");
mkdirSync(home, { recursive: true, mode: 0o700 });
const config = join(home, "models.json");
writeFileSync(config, JSON.stringify({ providers: { local: piProvider(g.url, spec, "PI_LOCAL_KEY") } }), {
    mode: 0o600,
});
const args = [
    "--provider",
    "local",
    "--model",
    spec.id,
    "--thinking",
    "low",
    "--tools",
    piReadTools,
    "--no-extensions",
    "--no-mcp",
];
if (process.argv[2] === "--guide") {
    args.push("--append-system-prompt", piReadGuide);
}
const prompt = process.argv.slice(process.argv[2] === "--guide" ? 3 : 2).join(" ");
if (prompt) {
    args.push("--print", "--", prompt);
}
const child = spawn(bin, args, {
    stdio: "inherit",
    env: { ...process.env, PI_CODING_AGENT_DIR: home, PI_LOCAL_KEY: g.token, PI_SKIP_VERSION_CHECK: "1" },
});
const [code] = await once(child, "close");
process.exitCode = code ?? 1;
