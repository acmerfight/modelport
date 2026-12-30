import ts from "typescript";

const hook = /^use(?:[A-Z0-9]|$)/;
const browserIO = new Set([
    "fetch",
    "WebSocket",
    "XMLHttpRequest",
    "EventSource",
    "localStorage",
    "sessionStorage",
    "indexedDB",
]);

function member(node: ts.Node) {
    if (ts.isPropertyAccessExpression(node)) {
        return node.name.text;
    }
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
        return node.argumentExpression.text;
    }
    if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
        const key = node.propertyName ?? node.name;
        if (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) {
            return key.text;
        }
    }
    return undefined;
}

export function clientPolicy(source: ts.SourceFile, issue: (node: ts.Node, message: string) => void) {
    const file = source.fileName;
    const view = file.startsWith("src/client/views/");
    const component = file.startsWith("src/client/components/");
    const model = file.startsWith("src/client/view-models/");
    const dom = file.startsWith("src/client/components/utils/");
    const service = file.startsWith("src/client/services/");
    const imports = new Map<string, string>();
    for (const item of source.statements) {
        if (
            !ts.isImportDeclaration(item) ||
            !ts.isStringLiteral(item.moduleSpecifier) ||
            item.importClause?.isTypeOnly
        ) {
            continue;
        }
        const module = item.moduleSpecifier.text;
        const bindings = item.importClause?.namedBindings;
        const named = bindings && ts.isNamedImports(bindings) ? bindings.elements.filter((x) => !x.isTypeOnly) : [];
        for (const spec of named) {
            const original = (spec.propertyName ?? spec.name).text;
            imports.set(spec.name.text, original);
            if (view && hook.test(original) && !(module === "zustand" && original === "useStore")) {
                issue(spec, "Views subscribe with Zustand useStore only");
            }
            if (!dom && original === "useLayoutEffect") {
                issue(spec, "Keep layout effects in DOM utilities");
            }
        }
        if (
            module.startsWith("zustand") &&
            !(model && module === "zustand/vanilla") &&
            !(
                view &&
                module === "zustand" &&
                named.length === 1 &&
                named[0]?.name.text === "useStore" &&
                !item.importClause?.name
            )
        ) {
            issue(item, "Create vanilla stores in view-models and read them with useStore in views");
        }
        if (view && module === "react" && (item.importClause?.name || !bindings || ts.isNamespaceImport(bindings))) {
            issue(item, "Use named React imports in views");
        }
        if ((view || component) && /^zod(?:\/|$)/.test(module)) {
            issue(item, "Validate business inputs outside rendering");
        }
    }
    return (node: ts.Node) => {
        const key = member(node);
        if (
            (view || component) &&
            (key === "location" || key === "cookie" || (ts.isIdentifier(node) && node.text === "location"))
        ) {
            issue(node, "Pass routing and session inputs to rendering as props");
        }
        if (model && ts.isCallExpression(node)) {
            const owner = ts.findAncestor(node, ts.isFunctionLike);
            const call = member(node.expression) ?? node.expression.getText();
            if (
                owner &&
                ts.isFunctionDeclaration(owner) &&
                owner.name?.text.startsWith("create") &&
                /^(?:addEventListener|setTimeout|setInterval|read|request)$/.test(imports.get(call) ?? call)
            ) {
                issue(node, "Start external work in an explicit lifecycle action");
            }
        }
        if (key === "subscribe" || (!model && (key === "getState" || key === "setState"))) {
            issue(node, "Use explicit view-model actions and render through useStore");
        }
        if (!dom && key === "useLayoutEffect") {
            issue(node, "Keep layout effects in DOM utilities");
        }
        if (view && key && hook.test(key)) {
            issue(node, "Views cannot call hooks through an object");
        }
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
            const name = node.expression.text;
            if (
                !component &&
                hook.test(imports.get(name) ?? name) &&
                !(view && name === "useStore" && imports.get(name) === "useStore")
            ) {
                issue(node, "Keep React hooks in components and business state in view-models");
            }
        }
        if (!service && ((ts.isIdentifier(node) && browserIO.has(node.text)) || (key && browserIO.has(key)))) {
            issue(node, "Move browser transport and persistence into services");
        }
        if (view && (ts.isAwaitExpression(node) || (ts.isModifier(node) && node.kind === ts.SyntaxKind.AsyncKeyword))) {
            issue(node, "Move asynchronous workflows into view-models or services");
        }
    };
}
