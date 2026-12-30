import assert from "node:assert/strict";
import { scenario } from "@modelport/testing";
import { setupRelease } from "../src/worker/http/setup.ts";

scenario(
    "Given an anonymous visitor, When the Codex release changes, Then only a complete pinned release offers installation",
    async () => {
        const request = new Request("https://chat.example.com/api/setup");
        const release = {
            tag_name: "codex-v1.1.0",
            draft: false,
            prerelease: false,
            assets: ["macos-arm64", "macos-x64", "windows-x64.exe", "linux-x64"].map((id) => ({
                name: "modelport-" + id,
                digest: "sha256:" + "d".repeat(64),
            })),
        };
        let published: unknown = { ...release, tag_name: "codex-v1.0.0" };
        const get = () => setupRelease(request, async () => published);
        assert.equal((await get()).status, 503);
        published = { ...release, assets: release.assets.slice(1) };
        assert.equal((await get()).status, 503);
        published = release;
        const result = await get();
        assert.equal(result.status, 200);
        assert.deepEqual(await result.json(), {
            version: "1.1.0",
            hashes: Object.fromEntries(release.assets.map((asset) => [asset.name, "d".repeat(64)])),
        });
        published = {
            ...release,
            assets: release.assets.map((asset) => ({ ...asset, digest: asset.digest + "; echo unsafe" })),
        };
        assert.equal((await get()).status, 503);
    },
);
