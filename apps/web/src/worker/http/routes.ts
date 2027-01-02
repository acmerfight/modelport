import { answerLimit } from "../../shared/contracts/api.ts";
import { Fault, fault } from "../domain/error.ts";
import type { chatService } from "../service/chat.ts";

type Service = ReturnType<typeof chatService>;
async function body(r: Request, max = 65536) {
    if (r.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json" || !r.body) {
        throw new Fault(400, "invalid");
    }
    const reader = r.body.getReader();
    const decoder = new TextDecoder();
    let text = "",
        bytes = 0;
    for (;;) {
        const chunk = await reader.read();
        if (chunk.done) {
            break;
        }
        bytes += chunk.value.length;
        if (bytes > max) {
            await reader.cancel();
            throw new Fault(413, "invalid");
        }
        text += decoder.decode(chunk.value, { stream: true });
    }
    try {
        const data: unknown = JSON.parse(text + decoder.decode());
        return data;
    } catch {
        throw new Fault(400, "invalid");
    }
}
const sessionCookie = (value: string, secure: boolean, maxAgeSeconds: number | null) =>
    `mpchat=${value}; HttpOnly; SameSite=Strict; Path=/` +
    (secure ? "; Secure" : "") +
    (maxAgeSeconds === null ? "" : `; Max-Age=${maxAgeSeconds}`);
async function route(r: Request, api: Service) {
    const url = new URL(r.url);
    const secure = url.protocol === "https:";
    const path = url.pathname.slice(4);
    const post = r.method === "POST",
        get = r.method === "GET";
    const signal = r.signal;
    signal.throwIfAborted();
    const noContent = () => new Response(null, { status: 204 });
    const signedOut = () =>
        new Response(null, { status: 204, headers: { "Set-Cookie": sessionCookie("", secure, 0) } });
    const origin = r.headers.get("Origin");
    if ((origin && origin !== url.origin) || (!get && (origin !== url.origin || r.headers.get("X-Chat") !== "1"))) {
        throw new Fault(403, "forbidden");
    }
    if (path === "/login" && post) {
        const { account, value, maxAgeSeconds } = await api.login(
            await body(r),
            r.headers.get("cf-connecting-ip") ?? "local",
        );
        return Response.json(account, { headers: { "Set-Cookie": sessionCookie(value, secure, maxAgeSeconds) } });
    }
    const cookie = r.headers.get("Cookie")?.match(/(?:^|;\s*)mpchat=([a-f0-9]{64})(?:;|$)/)?.[1] ?? "";
    const expected = r.headers.get("X-Account");
    const a = await api.current(cookie, expected);
    if (path === "/me" && get) {
        return Response.json({ name: a.name, admin: a.admin, email: a.email });
    }
    if (!expected) {
        throw new Fault(409, "account_changed");
    }
    const image = /^\/images\/([^/]+)$/.exec(path);
    if (image && get) {
        const bytes = await api.image(a, image[1] ?? "");
        return new Response(bytes, {
            headers: {
                "Content-Type": "image/jpeg",
                "Content-Disposition": 'inline; filename="modelport.jpg"',
                "Cross-Origin-Resource-Policy": "same-origin",
                "Content-Security-Policy": "default-src 'none'; sandbox",
            },
        });
    }
    if (path === "/password" && post) {
        await api.password(a, await body(r, 1024));
        return signedOut();
    }
    if (path === "/logout" && post) {
        await api.logout(a);
        return signedOut();
    }
    if (path === "/members") {
        if (get) {
            return Response.json(await api.list(a));
        }
        if (post) {
            return Response.json(await api.create(a, await body(r, 2048), signal), { status: 201 });
        }
    }
    const member = /^\/members\/([^/]+)(\/usage|\/key)?$/.exec(path);
    if (member?.[1]) {
        if (get && member[2] === "/key") {
            return Response.json(await api.keyStatus(a, member[1], signal, url.searchParams.get("versioned") === "1"));
        }
        if (get && member[2]) {
            return Response.json(await api.usage(a, signal, member[1]));
        }
        if (post && !member[2]) {
            const result = await api.update(a, member[1], await body(r, 1024), signal);
            return result ? Response.json(result) : noContent();
        }
    }
    if (path === "/models" && get) {
        return Response.json(await api.models(a, signal, url.searchParams.get("details") === "1"));
    }
    if (path === "/preferences" && post) {
        await api.prefer(a, await body(r, 1024), signal);
        return noContent();
    }
    if (path === "/usage" && get) {
        return Response.json(await api.usage(a, signal));
    }
    // 搜索词可能包含私人内容，放在请求体中以免出现在访问日志里。
    if (path === "/chats/search" && post) {
        return Response.json(await api.search(a, await body(r)));
    }
    if (path === "/chats/cancel" && post) {
        const outcome = await api.cancel(a, await body(r, answerLimit * 4));
        return outcome ? Response.json(outcome) : noContent();
    }
    if (path === "/chats") {
        if (get) {
            return Response.json(await api.threads(a, signal));
        }
        if (post) {
            const generation = await api.send(a, await body(r, 5500000), signal, r.headers.get("X-Request-ID"));
            const encoder = new TextEncoder();
            const stream = new ReadableStream<Uint8Array>({
                async pull(controller) {
                    const event = await generation.next();
                    controller.enqueue(encoder.encode("data: " + JSON.stringify(event) + "\n\n"));
                    if (event.type === "done" || event.type === "error") {
                        controller.close();
                    }
                },
                cancel: () => generation.cancel(),
            });
            return new Response(stream, { headers: { "content-type": "text/event-stream; charset=utf-8" } });
        }
    }
    const entitled = /^\/chats\/([^/]+)\/title$/.exec(path)?.[1];
    if (entitled && post) {
        return Response.json(await api.entitle(a, entitled));
    }
    const id = /^\/chats\/([^/]+)$/.exec(path)?.[1];
    if (id) {
        if (get) {
            return Response.json(await api.history(a, id));
        }
        if (post) {
            await api.rename(a, id, await body(r, 1024));
            return noContent();
        }
        if (r.method === "DELETE") {
            await api.remove(a, id, url.searchParams.getAll("revision"));
            return noContent();
        }
    }
    throw new Fault(404, "missing");
}
export async function handle(request: Request, api: Service) {
    let response: Response;
    try {
        response = await route(request, api);
    } catch (error) {
        const e = request.signal.aborted ? new Fault(499, "cancelled", error) : fault(error);
        response = Response.json({ error: e.code }, { status: e.status });
    }
    response.headers.set("Cache-Control", "no-store, no-transform");
    response.headers.set("X-Content-Type-Options", "nosniff");
    return response;
}
