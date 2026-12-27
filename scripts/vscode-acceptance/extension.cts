// Runs only in a disposable VS Code extension development host.
const vscode: typeof import("vscode") = require("vscode"),
    fs: typeof import("node:fs") = require("node:fs"),
    path: typeof import("node:path") = require("node:path");
exports.activate = (ctx: import("vscode").ExtensionContext) => {
    setTimeout(() => run(ctx), 1400);
};
async function run(ctx: import("vscode").ExtensionContext) {
    const dir = process.env["ACCEPTANCE_HOME"];
    if (
        !dir ||
        ctx.extensionMode !== vscode.ExtensionMode.Development ||
        vscode.workspace.workspaceFolders?.[0]?.uri.fsPath !== path.join(dir, "work")
    ) {
        return;
    }
    const log = (name: string, data: unknown) => fs.appendFileSync(path.join(dir, name), JSON.stringify(data) + "\n");
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const selector = { vendor: "customendpoint", id: "gpt-6.3-astra" };
    try {
        const cp = vscode.extensions.getExtension("GitHub.copilot-chat");
        log("client.log", { version: vscode.version, cp: cp?.packageJSON.version });
        const cmd = await vscode.commands.getCommands(true);
        log(
            "commands.json",
            cmd.filter((x) => /chat.*(setup|manage|enable|model|local)|copilot.*(setup|enable)/i.test(x)),
        );
        if (cp) {
            cp.activate().then(
                () => log("client.log", { activated: true }),
                (e) => log("client.log", { failure: e.message.slice(0, 90) }),
            );
        } else {
            await vscode.commands.executeCommand("workbench.action.chat.open", { query: "", isPartialQuery: true });
            await sleep(1250);
        }

        for (let i = 0; i < 8; i++) {
            const models = await Promise.race([
                vscode.lm.selectChatModels({ vendor: "customendpoint" }),
                sleep(2500).then(() => []),
            ]);
            if (i % 5 === 0 || models.length) {
                log("client.log", {
                    cp: vscode.extensions.getExtension("github.copilot-chat")?.packageJSON.version,
                    models: models.map((m) => [m.vendor, m.id, m.name]),
                });
            }
            if (models.find((m) => m.id === selector.id)) {
                break;
            }
            await sleep(500);
        }
        log("client.log", { ready: true });
        let last = 0;
        while (true) {
            await sleep(100);
            let req: { n: number; text: string };
            try {
                req = JSON.parse(fs.readFileSync(path.join(dir, "job.json"), "utf8"));
            } catch {
                continue;
            }
            if (req.n <= last) {
                continue;
            }
            last = req.n;
            const t = Date.now();
            try {
                const result = await vscode.commands.executeCommand<{
                    errorDetails?: { message?: string };
                    type?: string;
                }>("workbench.action.chat.open", {
                    mode: "agent",
                    modelSelector: selector,
                    query: req.text,
                    blockOnResponse: true,
                    toolsInclude: [
                        "copilot_readFile",
                        "copilot_replaceString",
                        "copilot_applyPatch",
                        "run_in_terminal",
                    ],
                });
                log("result.jsonl", {
                    n: last,
                    ms: Date.now() - t,
                    error: result?.errorDetails?.message?.slice(0, 300),
                    type: result?.type,
                    keys: Object.keys(result || {}),
                });
            } catch (e) {
                if (!(e instanceof Error)) {
                    throw e;
                }
                log("result.jsonl", { n: last, error: e.message.slice(0, 360) });
            }
        }
    } catch (e) {
        if (!(e instanceof Error)) {
            throw e;
        }
        log("client.log", { error: e.message.slice(0, 350) });
    }
}
