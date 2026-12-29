import { checkArchitecture } from "@modelport/quality/architecture";

const layers = {
    composition: "^src/worker\\.mts$",
    http: "^src/http/",
    service: "^src/service/",
    storage: "^src/storage/",
    provider: "^src/provider/",
    domain: "^src/(domain|locale|contracts)/",
    ui: "^src/ui/",
};
const boundaries: [keyof typeof layers, (keyof typeof layers)[], boolean][] = [
    ["ui", ["service", "storage", "provider", "http", "composition"], true],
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
            name: "shared-contracts-are-independent",
            severity: "error" as const,
            from: { path: "^\\.\\./\\.\\./packages/contracts/" },
            to: { pathNot: "^\\.\\./\\.\\./packages/contracts/" },
        },
        {
            name: "no-production-tooling",
            severity: "error" as const,
            from: { path: "^src/" },
            to: { path: "@modelport/(testing|quality)|packages/testing/|^\\.\\./\\.\\./scripts/" },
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
            from: { path: "^src/", pathNot: layers.ui },
            to: { path: layers.ui },
        },
        {
            name: "contracts-are-independent",
            severity: "error" as const,
            from: { path: "^src/contracts/" },
            to: { path: "^src/", pathNot: "^src/contracts/" },
        },
        {
            name: "browser-uses-only-public-contracts",
            severity: "error" as const,
            from: { path: layers.ui },
            to: { path: "^src/(domain/|contracts/ports\\.mts$)", reachable: true },
        },
        {
            name: "browser-never-imports-node",
            severity: "error" as const,
            from: { path: "^src/(ui|contracts|domain|locale)/" },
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
        tsConfig: { fileName: "tsconfig.json" },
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
