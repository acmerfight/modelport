import { checkArchitecture } from "@modelport/quality/architecture";

const browser = "^src/client/";
const layers = {
    composition: "^src/worker/main\\.ts$",
    http: "^src/worker/http/",
    service: "^src/worker/service/",
    storage: "^src/worker/storage/",
    provider: "^src/worker/provider/",
    domain: "^src/(shared/|worker/(domain|contracts)/)",
    entry: "^src/client/main\\.tsx$",
    views: "^src/client/views/",
    components: "^src/client/components/",
    models: "^src/client/view-models/",
    services: "^src/client/services/",
};
const boundaries: [keyof typeof layers, (keyof typeof layers)[], boolean][] = [
    ["services", ["entry", "views", "models", "components"], true],
    ["models", ["entry", "views", "components"], true],
    ["views", ["entry", "services"], false],
    ["storage", ["service", "composition", "http", "provider"], true],
    ["service", ["composition", "http", "provider"], true],
    ["http", ["storage", "provider", "composition"], false],
    ["domain", ["http", "provider", "composition", "service", "storage"], true],
    ["provider", ["http", "composition", "storage", "service"], true],
];
const rules = {
    layers,
    forbidden: [
        {
            name: "components-render-inputs",
            severity: "error" as const,
            from: { path: layers.components },
            to: {
                path: [layers.entry, layers.views, layers.models, layers.services].join("|"),
                dependencyTypesNot: ["type-only" as const],
            },
        },
        {
            name: "rendering-does-not-validate-business-input",
            severity: "error" as const,
            from: { path: "^src/client/(views|components)/" },
            to: { path: "^src/shared/contracts/api\\.ts$|(^|/)zod(/|$)", dependencyTypesNot: ["type-only" as const] },
        },
        {
            name: "dom-utilities-are-independent",
            severity: "error" as const,
            from: { path: "^src/client/components/utils/" },
            to: { path: browser, pathNot: "^src/client/components/utils/" },
        },
        {
            name: "business-logic-is-react-free",
            severity: "error" as const,
            from: { path: "^src/(client/(services|view-models)|worker|shared)/" },
            to: { path: "(^|/)(react|react-dom)(/|$)" },
        },
        {
            name: "shared-contracts-are-independent",
            severity: "error" as const,
            from: { path: "^\\.\\./\\.\\./packages/contracts/" },
            to: { pathNot: "^\\.\\./\\.\\./packages/contracts/" },
        },
        {
            name: "no-production-tooling",
            severity: "error" as const,
            from: { path: "^src/" },
            to: { path: "@modelport/(testing|quality)|packages/testing/|^\\.\\./\\.\\./tools/" },
        },
        { name: "no-cycles", severity: "error" as const, from: {}, to: { circular: true } },
        { name: "no-unresolved", severity: "error" as const, from: {}, to: { couldNotResolve: true } },
        {
            name: "production-only",
            severity: "error" as const,
            from: { path: "^src/" },
            to: {
                pathNot: "^(src/|node:|(?:\\.\\./\\.\\./)?node_modules/|\\.\\./\\.\\./packages/contracts/)",
                dependencyTypesNot: ["core" as const],
            },
        },
        {
            name: "storage-owns-sqlite",
            severity: "error" as const,
            from: { pathNot: layers.storage },
            to: { path: "^(node:)?sqlite$" },
        },
        {
            name: "server-never-imports-browser",
            severity: "error" as const,
            from: { path: "^src/", pathNot: browser },
            to: { path: browser },
        },
        {
            name: "contracts-are-independent",
            severity: "error" as const,
            from: { path: "^src/(shared|worker)/contracts/" },
            to: { path: "^src/", pathNot: "^src/(shared|worker)/contracts/" },
        },
        {
            name: "shared-code-never-imports-worker",
            severity: "error" as const,
            from: { path: "^src/shared/" },
            to: { path: "^src/worker/" },
        },
        {
            name: "browser-uses-only-public-contracts",
            severity: "error" as const,
            from: { path: browser },
            to: { path: "^src/worker/", reachable: true },
        },
        {
            name: "web-never-imports-node",
            severity: "error" as const,
            from: { path: "^src/(client|shared|worker)/" },
            to: { dependencyTypes: ["core" as const] },
        },
        ...boundaries.map(([name, targets, reachable]) => ({
            name: `isolate-${name}`,
            severity: "error" as const,
            from: { path: layers[name] },
            to: { path: targets.map((t) => layers[t]).join("|"), ...(reachable ? { reachable: true } : {}) },
        })),
    ],
    options: {
        doNotFollow: { path: "node_modules" },
        tsPreCompilationDeps: true,
        tsConfig: { fileName: "tsconfig.client.json" },
        enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["import", "types", "default"] },
    },
};

export default rules;
if (import.meta.main) {
    await checkArchitecture(rules.layers, {
        ...rules.options,
        validate: true,
        ruleSet: { forbidden: rules.forbidden },
    });
}
