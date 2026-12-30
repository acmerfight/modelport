import { tag } from "../../shared/contracts/setup.ts";

export async function githubRelease(signal: AbortSignal): Promise<unknown> {
    const response = await fetch("https://api.github.com/repos/acmerfight/modelport/releases/tags/" + tag, {
        headers: { "User-Agent": "ModelPort", Accept: "application/vnd.github+json" },
        redirect: "manual",
        signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
        cf: { cacheEverything: true, cacheTtlByStatus: { "200": 3600, "404": 30, "500-599": 0 } },
    });
    if (!response.ok) {
        await response.body?.cancel();
        return undefined;
    }
    return response.json();
}
