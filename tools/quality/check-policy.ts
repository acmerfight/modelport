import { globSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import ts from "typescript";
import { clientPolicy } from "./web-boundaries.ts";

function isMessage(node: ts.Node) {
    return (
        (ts.isPropertyAccessExpression(node) && node.name.text === "message") ||
        (ts.isElementAccessExpression(node) &&
            ts.isStringLiteralLike(node.argumentExpression) &&
            node.argumentExpression.text === "message")
    );
}
function hasSignal(init: ts.Expression | undefined) {
    if (!init || !ts.isObjectLiteralExpression(init)) {
        return false;
    }
    const property = init.properties.findLast((p) => p.name?.getText() === "signal");
    if (!property) {
        return false;
    }
    if (ts.isShorthandPropertyAssignment(property)) {
        return true;
    }
    if (!ts.isPropertyAssignment(property)) {
        return false;
    }
    const value = property.initializer;
    return (
        value.kind !== ts.SyntaxKind.NullKeyword &&
        !ts.isVoidExpression(value) &&
        value.getText() !== "undefined" &&
        !(
            ts.isPropertyAccessExpression(value) &&
            ts.isNewExpression(value.expression) &&
            value.expression.expression.getText() === "AbortController"
        )
    );
}
function literalFailure(node: ts.Expression | undefined) {
    return (
        !node ||
        ts.isStringLiteralLike(node) ||
        ts.isTemplateExpression(node) ||
        ts.isNumericLiteral(node) ||
        node.kind === ts.SyntaxKind.NullKeyword ||
        node.getText() === "undefined"
    );
}

const errors: string[] = [];
const target = process.argv[2];
if (target !== "gateway" && target !== "web" && target !== "shared") {
    throw Error("Expected gateway, web or shared");
}
const gateway = target === "gateway";
const shared = target === "shared";
const scenarioModule = resolve("tests/support/scenario.ts");
const tests = globSync("tests/**/*.bdd.test.ts");
if (!shared && !tests.length) {
    throw Error("No BDD scenarios found");
}
const roots = shared ? ["packages/**/*", "tools/**/*"] : ["{tests,src,scripts,tools}/**/*", "*"];
const files = globSync(
    roots.map((root) => root + ".{mts,mjs,cjs,js,ts,tsx,jsx,cts}"),
    { exclude: ["**/node_modules/**", "worker-configuration.d.ts"] },
);
if (!files.length) {
    throw Error("No source files found");
}
for (const path of files) {
    const text = readFileSync(path, "utf8");
    const exception = gateway
        ? path === "tools/acceptance/vscode-acceptance/extension.cts"
        : target === "web" && path.startsWith("src/client/") && path.endsWith(".tsx");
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
    if (
        gateway &&
        !path.startsWith("src/locale/") &&
        path !== "tests/recovery.bdd.test.ts" &&
        /\p{Script=Han}/u.test(text)
    ) {
        issue(source, "Move localized text to src/locale");
    }
    const browser = target === "web" && path.startsWith("src/client/") ? clientPolicy(source, issue) : undefined;
    const contract = path.startsWith("src/") || path.startsWith("packages/contracts/");
    let scenarios = 0,
        entry = false;
    function visit(node: ts.Node) {
        browser?.(node);
        if (
            contract &&
            (ts.isArrayTypeNode(node) || ts.isTypeReferenceNode(node)) &&
            ts.findAncestor(node, (n) => ts.isPropertySignature(n) || ts.isTypeAliasDeclaration(n))
        ) {
            if (
                ts.isArrayTypeNode(node) &&
                !(ts.isTypeOperatorNode(node.parent) && node.parent.operator === ts.SyntaxKind.ReadonlyKeyword)
            ) {
                issue(node, "Use readonly arrays in interface and domain types");
            }
            if (ts.isTypeReferenceNode(node)) {
                const kind = node.typeName.getText();
                if (
                    ["Array", "Map", "Set"].includes(kind) ||
                    (kind === "Record" &&
                        !(ts.isTypeReferenceNode(node.parent) && node.parent.typeName.getText() === "Readonly"))
                ) {
                    issue(node, "Use readonly collections in interface and domain types");
                }
            }
        }
        if (!test && (ts.isCallExpression(node) || ts.isNewExpression(node))) {
            const name = node.expression.getText();
            if (
                /^(?:(?:globalThis|window|self)\.)?fetch$/.test(name) ||
                (ts.isNewExpression(node) && /^(?:globalThis\.)?Request$/.test(name))
            ) {
                if (!hasSignal(node.arguments?.[1])) {
                    issue(node, "Pass a cancellation signal with a deadline to fetch");
                }
            }
        }
        if (contract && (ts.isCallExpression(node) || ts.isNewExpression(node))) {
            const name = node.expression.getText();
            if (name === "Error") {
                issue(node, "Construct a typed error with a stable code");
            }
            if (name === "Promise.reject" && literalFailure(node.arguments?.[0])) {
                issue(node, "Reject with a typed error");
            }
            if (
                ts.isPropertyAccessExpression(node.expression) &&
                ((/^(?:includes|startsWith|endsWith|match|search|indexOf)$/.test(node.expression.name.text) &&
                    isMessage(node.expression.expression)) ||
                    (/^(?:test|exec)$/.test(node.expression.name.text) && node.arguments?.some(isMessage)))
            ) {
                issue(node, "Branch on a stable error code");
            }
            if (
                /^src\/(?:worker\/)?domain\//.test(path) &&
                (/^(?:globalThis\.)?(?:Date\.now|performance\.now|Math\.random|crypto\.(?:randomUUID|getRandomValues)|fetch|setTimeout|setInterval|AbortSignal\.timeout)$/.test(
                    name,
                ) ||
                    (name === "Date" && !node.arguments?.length))
            ) {
                issue(
                    node,
                    "Pass the time and sampled inputs into domain rules. Keep I/O and timers outside the domain",
                );
            }
        }
        if (contract && ts.isThrowStatement(node) && literalFailure(node.expression)) {
            issue(node, "Throw a typed error with a stable code");
        }
        if (
            contract &&
            ((ts.isSwitchStatement(node) && isMessage(node.expression)) ||
                (ts.isBinaryExpression(node) &&
                    [node.left, node.right].some(isMessage) &&
                    [
                        ts.SyntaxKind.EqualsEqualsToken,
                        ts.SyntaxKind.ExclamationEqualsToken,
                        ts.SyntaxKind.EqualsEqualsEqualsToken,
                        ts.SyntaxKind.ExclamationEqualsEqualsToken,
                    ].includes(node.operatorToken.kind)))
        ) {
            issue(node, "Compare stable error codes, not messages");
        }

        if (
            contract &&
            (ts.isMethodSignature(node) ||
                ((ts.isPropertySignature(node) || ts.isIndexSignatureDeclaration(node)) &&
                    !node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword)))
        ) {
            issue(node, "Use readonly properties and function-valued ports");
        }
        if (ts.isStringLiteralLike(node) || ts.isJsxText(node) || ts.isTemplateLiteralToken(node)) {
            if (
                !(gateway
                    ? path.startsWith("src/locale/") ||
                      (path === "tests/recovery.bdd.test.ts" && /^\p{Script=Han}🙂\p{Script=Han}$/u.test(node.text))
                    : path.startsWith("src/shared/locale/")) &&
                /\p{Script=Han}/u.test(node.text)
            ) {
                issue(node, "Move localized text to the locale module");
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
