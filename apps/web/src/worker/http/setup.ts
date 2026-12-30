import { z } from "zod";
import { assets, release, tag, version } from "../../shared/contracts/setup.ts";

const published = z.object({
    tag_name: z.literal(tag),
    draft: z.literal(false),
    prerelease: z.literal(false),
    assets: z.array(z.object({ name: z.string(), digest: z.string().nullable() })),
});

export async function setupRelease(request: Request, load: (signal: AbortSignal) => Promise<unknown>) {
    const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
    if (request.method !== "GET") {
        return new Response(null, { status: 405, headers: { ...headers, Allow: "GET" } });
    }
    const data = await load(request.signal).catch(() => undefined);
    const result = published.safeParse(data);
    if (result.success) {
        const files = result.data.assets.filter((item) => assets.safeParse(item.name).success);
        const hashes = Object.fromEntries(
            files.map(({ name, digest }) => [name, digest?.startsWith("sha256:") ? digest.slice(7) : null]),
        );
        const verified = release.safeParse({ version, hashes });
        if (verified.success && files.length === assets.options.length) {
            return Response.json(verified.data, { headers });
        }
    }
    return Response.json({ error: "unavailable" }, { status: 503, headers });
}
