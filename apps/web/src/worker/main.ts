import { Fault } from "./domain/error.ts";
import { handle } from "./http/routes.ts";
import { setupRelease } from "./http/setup.ts";
import { modelPort } from "./provider/modelport.ts";
import { githubRelease } from "./provider/release.ts";
import { chatService } from "./service/chat.ts";
import { recoverDeliveries } from "./service/delivery.ts";
import { retrySuspensions } from "./service/suspensions.ts";
import { repository } from "./storage/repository.ts";

interface Bindings extends Omit<Env, "MODELPORT_MANAGEMENT_KEY"> {
    readonly ADMIN_PASSWORD: string;
    readonly API_KEY_ENCRYPTION_KEY: string;
    readonly MODELPORT_MANAGEMENT_KEY?: string;
}
function storage(db: D1Database) {
    return repository<D1PreparedStatement>({
        prepare: (sql) => db.prepare(sql),
        batch: (statements) => db.batch([...statements]),
    });
}
export default {
    async fetch(request: Request, env: Bindings, ctx: ExecutionContext) {
        const url = new URL(request.url);
        if (url.pathname === "/api/setup") {
            return setupRelease(request, githubRelease);
        }
        if (url.pathname.startsWith("/api/")) {
            const api = chatService(
                storage(env.DB),
                modelPort(env.MODELPORT_URL, (r) => fetch(r, { signal: r.signal }), env.MODELPORT_MANAGEMENT_KEY),
                {
                    admin: env.ADMIN_PASSWORD,
                    secret: env.API_KEY_ENCRYPTION_KEY,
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
    async scheduled(event: ScheduledController, env: Bindings) {
        const store = storage(env.DB);
        if (event.cron === "15 3 * * *") {
            await store.clean();
            return;
        }
        const port = modelPort(env.MODELPORT_URL, (r) => fetch(r, { signal: r.signal }), env.MODELPORT_MANAGEMENT_KEY);
        const [confirmed] = await Promise.all([
            retrySuspensions(store, port, env.API_KEY_ENCRYPTION_KEY, event.scheduledTime),
            recoverDeliveries(store, port, env.API_KEY_ENCRYPTION_KEY),
            store.cleanCitations(),
        ]);
        if (!confirmed) {
            throw new Fault(503, "access_pending");
        }
    },
} satisfies ExportedHandler<Bindings>;
