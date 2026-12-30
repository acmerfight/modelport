import { globSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import ts from "typescript";

const errors: string[] = [];
const gateway = process.argv[2] === "gateway";
const localeExceptions = new Set([
    "tools/benchmarks/report-50.ts",
    "tools/acceptance/verify-media-edge.ts",
    "tests/recovery.bdd.test.ts",
]);

const scenarioModule = resolve("tests/support/scenario.ts");
const tests = globSync("tests/**/*.bdd.test.ts");
if (!tests.length) {
    throw Error("No BDD scenarios found");
}
const files = globSync("{tests,src,scripts,tools}/**/*.{mts,mjs,cjs,js,ts,tsx,jsx,cts}");
for (const path of files) {
    const text = readFileSync(path, "utf8");
    const exception = gateway ? path === "tools/acceptance/vscode-acceptance/extension.cts" : path.endsWith(".tsx");
    if (!path.endsWith(".ts") && !exception) {
        errors.push(path + ": Use .ts for modules, .tsx for Web components and .cts only for the VS Code extension");
    }
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    const issue = (node: ts.Node, message: string) =>
        errors.push(path + ":" + (source.getLineAndCharacterOfPosition(node.getStart()).line + 1) + " " + message);
    const support = path === "tests/support/scenario.ts" || path === "tests/support/clock.ts";
    const test = path.startsWith("tests/");
    const suite = tests.includes(path);
    if (test && !suite && !path.startsWith("tests/support/")) {
        issue(source, "Use a *.bdd.test.ts scenario or a fixture in tests/support");
    }
    if (gateway && !path.startsWith("src/locale/") && !localeExceptions.has(path) && /\p{Script=Han}/u.test(text)) {
        issue(source, "Move localized text to src/locale");
    }
    let scenarios = 0,
        entry = false;
    function visit(node: ts.Node) {
        if (ts.isStringLiteralLike(node) || ts.isJsxText(node) || ts.isTemplateLiteralToken(node)) {
            if (!gateway && !path.startsWith("src/shared/locale/") && /\p{Script=Han}/u.test(node.text)) {
                issue(node, "Move localized text to src/locale");
            }
            if (
                path.startsWith("src/") &&
                !path.startsWith(gateway ? "src/storage/" : "src/worker/storage/") &&
                /\b(?:SELECT [\s\S]+ FROM|INSERT (?:OR IGNORE )?INTO|DELETE FROM|UPDATE \w+ SET|CREATE TABLE)\b/i.test(
                    node.text,
                )
            ) {
                issue(node, "Only storage may issue SQL");
            }
        }
        if (
            (ts.isAsExpression(node) && node.type.getText() !== "const") ||
            ts.isTypeAssertionExpression(node) ||
            ts.isNonNullExpression(node)
        ) {
            issue(node, "Narrow the value instead of asserting its type");
        }
        if (ts.isTypeReferenceNode(node) && node.typeName.getText() === "Partial") {
            issue(node, "Specify the actual state variant");
        }
        if (test && !support) {
            if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
                const name = node.moduleSpecifier.text;
                if (
                    name === "@modelport/testing" ||
                    (gateway && name.startsWith(".") && resolve(dirname(path), name) === scenarioModule)
                ) {
                    const bindings = node.importClause?.namedBindings;
                    entry =
                        !!bindings &&
                        ts.isNamedImports(bindings) &&
                        bindings.elements.some(
                            (item) =>
                                item.name.text === "scenario" &&
                                !item.isTypeOnly &&
                                (item.propertyName ?? item.name).text === "scenario",
                        );
                }
                if (/^(?:node:)?(?:test|timers|perf_hooks)(?:$|\/)|^@sinonjs\//.test(name)) {
                    issue(node, "Use the shared scenario and its virtual clock");
                }
            }
            if (ts.isCallExpression(node)) {
                const call = node.expression.getText();
                if (call === "scenario") {
                    scenarios++;
                    const title = node.arguments[0];
                    if (
                        !suite ||
                        !title ||
                        !ts.isStringLiteral(title) ||
                        !/^Given .+, When .+, Then .+/.test(title.text)
                    ) {
                        issue(node, "Use a literal Given, When, Then title in a BDD file");
                    }
                }
                if (
                    /^(?:sleep|delay|(?:globalThis\.)?set(?:Timeout|Interval|Immediate)|Date\.now|performance\.now|process\.hrtime(?:\.bigint)?|AbortSignal\.timeout|t\.mock\..*)$/.test(
                        call,
                    )
                ) {
                    issue(node, "Use the virtual clock or wait for an observable event");
                }
            }
            if (ts.isNewExpression(node) && node.expression.getText() === "Date" && !node.arguments?.length) {
                issue(node, "Use the explicit scenario time");
            }
            if (
                ts.isBinaryExpression(node) &&
                node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
                node.left.getText().startsWith("globalThis.")
            ) {
                issue(node, "Use a controlled provider port");
            }
        }
        ts.forEachChild(node, visit);
    }
    visit(source);
    if (suite && (!entry || !scenarios)) {
        issue(source, "Use the shared scenario entry point");
    }
}
if (errors.length) {
    throw Error(errors.join("\n"));
}
console.log("Checked source policy and " + tests.length + " BDD suites");
