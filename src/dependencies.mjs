import { existsSync } from "node:fs";
import { createRequire } from "node:module";

// Older installations kept their dependencies under .local.
export const localRequire = createRequire(
    existsSync(new URL("../node_modules/@deepseek-ai/dsh/package.json", import.meta.url))
        ? import.meta.url
        : new URL("../.local/package.json", import.meta.url),
);
