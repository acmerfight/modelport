import { globSync } from "node:fs";
import { cruise, format } from "dependency-cruiser";
export async function checkArchitecture(
    layers: Readonly<Record<string, string>>,
    options: Parameters<typeof cruise>[1],
) {
    const sources = globSync("src/**/*.{mjs,cjs,js,ts,cts,mts,jsx,tsx}");
    const { output } = await cruise(["src"], options);
    if (typeof output === "string") {
        throw Error("Missing dependency graph");
    }
    const graph = new Set(
        output.modules.filter((m) => !m.couldNotResolve && !m.matchesDoNotFollow).map((m) => m.source),
    );
    const issues = output.summary.environment?.issues ?? [];
    for (const file of sources) {
        const matched = Object.values(layers).filter((pattern) => new RegExp(pattern).test(file));
        if (matched.length !== 1 || !graph.has(file)) {
            throw Error("Unclassified or unscanned module " + file);
        }
    }
    if (!sources.length || issues.length) {
        throw Error("Incomplete dependency graph " + JSON.stringify(issues));
    }
    const report = await format(output, { outputType: "err-long" });
    console.log(report.output);
    if (output.summary.error || output.summary.warn || report.exitCode) {
        process.exitCode = 1;
    }
}
