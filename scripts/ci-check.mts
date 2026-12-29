import { spawn } from "node:child_process";
import { once } from "node:events";

async function run(task: string) {
    const child = spawn(process.execPath, ["--run", task], { stdio: "inherit" });
    const [code, signal] = await once(child, "close");
    if (code !== 0) {
        console.error(task, "failed", signal ?? code);
        process.exitCode = 1;
    }
}

await Promise.all(["typecheck", "lint", "test", ...process.argv.slice(2)].map(run));
