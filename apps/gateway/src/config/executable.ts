import { accessSync, constants, statSync } from "node:fs";
import { delimiter, resolve } from "node:path";

// Resolve before launching clients with a restricted environment.
export function executable(name: "codex" | "claude" | "bun" | "opencode") {
    const option = name.toUpperCase() + "_BIN";
    const custom = process.env[option];
    const paths = custom
        ? [resolve(custom)]
        : (process.env["PATH"] ?? "")
              .split(delimiter)
              .filter(Boolean)
              .map((dir) => resolve(dir, name));
    for (const path of paths) {
        try {
            accessSync(path, constants.X_OK);
            if (statSync(path).isFile()) {
                return path;
            }
        } catch {}
    }
    throw new Error("Set " + option + " or install " + name + " on PATH");
}
