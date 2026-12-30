import { z } from "zod";

export const version = "1.1.0";
export const tag = "codex-v" + version;
export const assets = z.enum([
    "modelport-macos-arm64",
    "modelport-macos-x64",
    "modelport-windows-x64.exe",
    "modelport-linux-x64",
]);
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
export const release = z
    .strictObject({
        version: z.literal(version),
        hashes: z.record(assets, sha256).readonly(),
    })
    .readonly();
export type Release = z.infer<typeof release>;
