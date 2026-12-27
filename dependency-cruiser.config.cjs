const layers = {
    composition: "^src/(gateway|monthly|shared|codex-local|dsh|pi-local|media-upload|oauth|oauth-login)\\.mjs$",
    http: "^src/(http/|(?:inbound|messages|chat|protocol|capabilities|client-link|monitor)\\.mjs$)",
    service: "^src/(service/|(?:response-state|resume|health|fair-scheduler|token-rate|media|affinity)\\.mjs$)",
    storage: "^src/(storage/|restart-state\\.mjs$)",
    provider: "^src/(?:direct|models|client-profiles)\\.mjs$",
    domain: "^src/(domain/|locale/|contracts/|(?:streaming|image-usage|api-errors|dependencies)\\.mjs$)",
};
const boundaries = [
    ["storage", ["service", "composition", "http", "provider"], true],
    ["service", ["composition", "http", "provider"], true],
    ["http", ["storage", "provider", "composition"], false],
    ["domain", ["http", "provider", "composition", "service", "storage"], true],
    ["provider", ["http", "composition", "storage", "service"], true],
];
module.exports = {
    forbidden: [
        { name: "no-cycles", severity: "error", from: {}, to: { circular: true } },
        { name: "no-unresolved", severity: "error", from: {}, to: { couldNotResolve: true } },
        {
            name: "production-only",
            severity: "error",
            from: { path: "^src/" },
            to: { pathNot: "^(src/|node:|node_modules/)", dependencyTypesNot: ["core"] },
        },
        {
            name: "storage-owns-sqlite",
            severity: "error",
            from: { pathNot: layers.storage },
            to: { path: "^(node:)?sqlite$" },
        },
        ...boundaries.map(([name, targets, reachable]) => ({
            name: "isolate-" + name,
            severity: "error",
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
Object.defineProperty(module.exports, "layers", { value: layers });
