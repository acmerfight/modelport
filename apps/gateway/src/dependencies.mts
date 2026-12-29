import { createRequire } from "node:module";

export const localRequire = createRequire(import.meta.url);
