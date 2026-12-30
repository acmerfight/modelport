import { checkArchitecture } from "@modelport/quality/architecture";

const layers = {
    composition: "^src/(main\\.ts$|cli/|auth/)",
    http: "^src/http/",
    service: "^src/service/",
    storage: "^src/storage/",
    provider: "^src/provider/",
    infrastructure: "^src/infrastructure/",
    domain: "^src/(domain|locale|contracts|config)/",
};
const boundaries: [keyof typeof layers, (keyof typeof layers)[], boolean][] = [
    ["storage", ["service", "composition", "http", "provider"], true],
    ["service", ["composition", "http", "provider"], true],
    ["http", ["storage", "provider", "composition"], false],
    ["domain", ["http", "provider", "composition", "service", "storage", "infrastructure"], true],
    ["infrastructure", ["http", "provider", "composition", "service", "storage"], true],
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
        tsConfig: { fileName: "tsconfig.node.json" },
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
