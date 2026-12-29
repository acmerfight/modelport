import { handle } from "./http/routes.mts";
import { modelPort } from "./provider/modelport.mts";
import { chatService } from "./service/chat.mts";
import { retrySuspensions } from "./service/suspensions.mts";
import { type Database, repository } from "./storage/repository.mts";

interface Env {
    DB: Database;
    ADMIN_PASSWORD: string;
    API_KEY_ENCRYPTION_KEY: string;
    MODELPORT_MANAGEMENT_KEY?: string;
    MODELPORT_URL: string;
    ASSETS: { fetch(request: Request): Promise<Response> };
}
export default {
    async fetch(request: Request, env: Env, ctx: { waitUntil(task: Promise<void>): void }) {
        const url = new URL(request.url);
        if (url.pathname.startsWith("/api/")) {
            const api = chatService(
                repository(env.DB),
                modelPort(env.MODELPORT_URL, (r) => fetch(r), env.MODELPORT_MANAGEMENT_KEY),
                {
                    admin: env.ADMIN_PASSWORD,
                    secret: env.API_KEY_ENCRYPTION_KEY,
                    management: env.MODELPORT_MANAGEMENT_KEY,
                },
                (task) => ctx.waitUntil(task),
            );
            return handle(request, api);
        }
        const asset = await env.ASSETS.fetch(request);
        const headers = new Headers(asset.headers);
        headers.set(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; img-src 'self' data: blob:; media-src 'self' blob:; worker-src 'self' blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'",
        );
        headers.set("X-Content-Type-Options", "nosniff");
        headers.set("Referrer-Policy", "no-referrer");
        if (headers.get("content-type")?.includes("text/html")) {
            headers.set("Cache-Control", "no-store");
        }
        return new Response(asset.body, { status: asset.status, headers });
    },
    async scheduled(event: { cron: string; scheduledTime: number }, env: Env) {
        const store = repository(env.DB);
        if (event.cron === "15 3 * * *") {
            await store.clean();
            return;
        }
        const port = modelPort(env.MODELPORT_URL, (r) => fetch(r), env.MODELPORT_MANAGEMENT_KEY);
        if (!(await retrySuspensions(store, port, env.API_KEY_ENCRYPTION_KEY, event.scheduledTime))) {
            throw new Error("access_pending");
        }
    },
};
