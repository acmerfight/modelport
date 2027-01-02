import assert from "node:assert/strict";
import { scenario } from "@modelport/testing";
import { renderToStaticMarkup } from "react-dom/server";
import { z } from "zod";
import { copyConversation, renderAnswer } from "../src/client/components/answer.ts";
import { history, threads } from "../src/shared/contracts/api.ts";
import { zh } from "../src/shared/locale/zh.ts";
import { first, password, type Session, second, setup, signIn } from "./support/chat.ts";

scenario(
    "Given an anonymous visitor, When reading conversations, Then the data is private and never cached",
    async (t) => {
        const { call } = setup(t);
        const r = await call(null, "/chats");
        assert.equal(r.status, 401);
        assert.match(r.headers.get("cache-control") ?? "", /no-store/);
        assert.equal((await call(null, "/register", {})).status, 401);
    },
);
scenario(
    "Given a member and an administrator, When signing in, Then only the member gets a persistent cookie and neither session renews on use",
    async (t, clock) => {
        const { call, admin, create } = setup(t);
        const owner = await admin();
        const member = await create(owner, "alice", first);
        const expiry = (attribute: string) => /^(Max-Age|Expires)=/i.test(attribute);
        assert.deepEqual(owner.attributes.filter(expiry), []);
        assert.deepEqual(member.attributes.filter(expiry), ["Max-Age=2592000"]);
        const hour = 3_600_000;
        const day = 24 * hour;
        clock.tick(8 * hour - 1);
        assert.equal((await call(owner, "/me")).status, 200);
        clock.tick(1);
        assert.equal((await call(owner, "/me")).status, 401);
        clock.tick(7 * day - 8 * hour);
        const chats = await call(member, "/chats");
        assert.equal(chats.status, 200);
        assert.equal(chats.headers.has("set-cookie"), false);
        clock.tick((30 - 7) * day - 1);
        const restored = await call(member, "/me");
        assert.equal(restored.status, 200);
        assert.equal(restored.headers.has("set-cookie"), false);
        clock.tick(1);
        assert.equal((await call(member, "/me")).status, 401);
    },
);
scenario(
    "Given an administrator, When assigning keys, Then members cannot claim another plan or see credentials",
    async (t) => {
        const { call, admin, create } = setup(t);
        const owner = await admin();
        const a = await create(owner, "alice", first);
        assert.equal((await call(owner, "/members", { name: "other", password, key: first })).status, 400);
        assert.equal(
            (await call(owner, "/members", { email: "ALICE@example.test", api: true, verified: true })).status,
            409,
        );
        assert.equal((await call(a, "/members")).status, 403);
        assert.equal((await call(a, "/members/bob", { key: second })).status, 403);
        assert.equal((await call(owner, "/chats")).status, 403);
        assert.equal((await call(a, "/me", undefined, { "X-Account": "bob" })).status, 409);
        assert.equal((await call(a, "/logout", {}, { Origin: "https://elsewhere.invalid" })).status, 403);
        assert.equal((await call(a, "/logout", {}, { "X-Chat": "bad" })).status, 403);
        for (const r of [await call(owner, "/members"), await call(a, "/me"), await call(a, "/usage")]) {
            assert.equal(r.status, 200);
            assert.doesNotMatch(await r.text(), /sk-month-|password|cipher|digest/i);
        }
        const logout = await call(a, "/logout", {});
        assert.equal(logout.status, 204);
        assert.ok(logout.headers.get("set-cookie")?.includes("Max-Age=0"));
        assert.equal((await call(a, "/me")).status, 401);
    },
);
scenario(
    "Given a signed-in member, When the administrator resets access, Then the previous sessions and passwords stop without changing who pays",
    async (t, clock) => {
        const { call, admin, create, peer } = setup(t);
        const owner = await admin();
        const a = await create(owner, "alice", first);
        const name = "alice@example.test";
        const reset = await call(owner, "/members/" + a.name, { reset: true });
        const issued = z.object({ password: z.string() }).parse(await reset.json()).password;
        assert.equal((await call(a, "/usage")).status, 401);
        assert.equal((await call(null, "/login", { name, password: a.password })).status, 401);
        clock.tick(2 * 86400000);
        const current = await signIn(call, name, issued);
        const secondDevice = await signIn(call, name, issued);
        assert.equal((await call(current, "/password", { password: a.password, newPassword: password })).status, 400);
        const change = await call(current, "/password", { password: issued, newPassword: password });
        assert.equal(change.status, 204);
        assert.ok(change.headers.get("set-cookie")?.includes("Max-Age=0"));
        assert.equal((await call(current, "/me")).status, 401);
        assert.equal((await call(secondDevice, "/me")).status, 401);
        assert.equal((await call(null, "/login", { name, password: issued })).status, 401);
        const changed = await signIn(call, name, password);
        assert.match(
            await (await call(changed, "/chats", { id: crypto.randomUUID(), revision: 0, text: "hello" })).text(),
            /done/,
        );
        assert.equal(peer.used(first), 1);
    },
);
scenario(
    "Given reserved points and interrupted requests, When viewing the plan, Then the member and administrator see the same available points and reviews",
    async (t) => {
        const { admin, create, call, peer } = setup(t);
        const owner = await admin();
        const a = await create(owner, "alice", first);
        const b = await create(owner, "bob", second);
        const held = { reserved_points: 2.75, available_points: 7.25, pending_review: 2 };
        peer.holds.set(first, held);
        const summary = z.object({
            remaining_points: z.number(),
            reserved_points: z.number(),
            available_points: z.number().optional(),
            pending_review: z.number().optional(),
        });
        for (const response of [await call(a, "/usage"), await call(owner, "/members/" + a.name + "/usage")]) {
            assert.deepEqual(summary.parse(await response.json()), { remaining_points: 10, ...held });
        }
        assert.deepEqual(summary.parse(await (await call(b, "/usage")).json()), {
            remaining_points: 10,
            reserved_points: 0,
        });
    },
);
scenario(
    "Given two customers using one chat identifier, When both send and delete, Then answers and charges stay separate",
    async (t) => {
        const { admin, create, call, peer } = setup(t);
        const owner = await admin();
        const a = await create(owner, "alice", first),
            b = await create(owner, "bob", second);
        const id = crypto.randomUUID();
        const body = { id, revision: 0, text: "violet" };
        assert.equal((await call(a, "/chats", { ...body, key: second })).status, 400);
        const res = await call(a, "/chats", body, { Authorization: "Bearer " + second, "X-Api-Key": second });
        assert.equal(res.status, 200);
        assert.match(await res.text(), /done/);
        assert.equal(peer.used(first), 1);
        assert.equal(peer.used(second), 0);
        assert.equal((await call(a, "/chats", body)).status, 409);
        assert.equal((await call(b, "/chats/" + id)).status, 404);
        assert.equal((await call(b, "/chats/" + id, undefined, {}, "DELETE")).status, 404);
        assert.match(await (await call(b, "/chats", { ...body, text: "green" })).text(), /done/);
        assert.match(await (await call(a, "/chats", { ...body, revision: 1, text: "repeat" })).text(), /violet/);
        assert.doesNotMatch(await (await call(b, "/chats/" + id)).text(), /violet/);
        const remove = (revision: string) => call(a, "/chats/" + id + "?revision=" + revision, undefined, {}, "DELETE");
        assert.equal((await remove("1")).status, 409);
        assert.equal((await remove("2.0")).status, 400);
        assert.match(await (await call(a, "/chats/" + id)).text(), /repeat/);
        assert.equal((await remove("2")).status, 204);
        assert.match(await (await call(b, "/chats/" + id)).text(), /green/);
        assert.equal(peer.used(first), 2);
        assert.equal(peer.used(second), 1);
    },
);
scenario(
    "Given a bounded plan, When a stream breaks or the allowance runs out, Then no fallback or automatic replay occurs",
    async (t) => {
        const { admin, create, call, peer } = setup(t);
        const a = await create(await admin(), "alice", first);
        const id = crypto.randomUUID();
        peer.interrupt = true;
        const broken = await call(a, "/chats", { id, revision: 0, text: "test" });
        assert.match(await broken.text(), /interrupted/);
        assert.equal((await call(a, "/chats/" + id)).status, 404);
        peer.budget = "request_exceeds_balance";
        const oversized = await call(a, "/chats", { id, revision: 0, text: "test" });
        assert.equal(oversized.status, 402);
        assert.deepEqual(await oversized.json(), { error: "request_exceeds_balance" });
        peer.budget = "quota_reserved";
        const held = await call(a, "/chats", { id, revision: 0, text: "test" });
        assert.equal(held.status, 429);
        assert.deepEqual(await held.json(), { error: "quota_reserved" });
        peer.budget = undefined;
        assert.equal((await call(a, "/chats/" + id)).status, 404);
        peer.exhaust(first);
        const limited = await call(a, "/chats", { id, revision: 0, text: "test" });
        assert.equal(limited.status, 402);
        assert.deepEqual(await limited.json(), { error: "quota" });
        assert.equal(peer.requests, 4);
    },
);
scenario("Given an idle member, When returning after 30 days, Then sign-in is required", async (t, clock) => {
    const { call, admin, create } = setup(t);
    const a = await create(await admin(), "alice", first);
    clock.tick(30 * 86400000);
    assert.equal((await call(a, "/me")).status, 401);
});
scenario(
    "Given a paused balance check, When another request repeats or an administrator disables the account, Then no generation is started",
    async (t) => {
        const { admin, create, call, peer } = setup(t);
        const owner = await admin(),
            a = await create(owner, "alice", first);
        const hit = Promise.withResolvers<void>(),
            resume = Promise.withResolvers<void>();
        peer.pause = { hit: hit.resolve, resume: resume.promise };
        const data = { id: crypto.randomUUID(), revision: 0, text: "hello" };
        const pending = call(a, "/chats", data);
        await hit.promise;
        assert.equal((await call(a, "/chats", data)).status, 409);
        assert.equal((await call(owner, "/members/" + a.name, { active: false })).status, 204);
        resume.resolve();
        assert.equal((await pending).status, 403);
        assert.equal(peer.requests, 0);
    },
);
scenario(
    "Given a stopped follow-up before the first byte, When the user asks another question, Then the conversation is available without waiting for the old request",
    async (t) => {
        const { admin, create, call, peer } = setup(t);
        const a = await create(await admin(), "alice", first);
        const id = crypto.randomUUID();
        assert.match(await (await call(a, "/chats", { id, revision: 0, text: "hello" })).text(), /done/);
        const hit = Promise.withResolvers<void>(),
            resume = Promise.withResolvers<void>();
        peer.pause = { hit: hit.resolve, resume: resume.promise };
        const stop = new AbortController();
        const pending = call(a, "/chats", { id, revision: 1, text: "discard" }, {}, "POST", stop.signal);
        await hit.promise;
        peer.pause = undefined;
        stop.abort();
        const next = await call(a, "/chats", { id, revision: 1, text: "keep" });
        const reply = await next.text();
        resume.resolve();
        await (await pending).text();
        assert.equal(next.status, 200);
        assert.match(reply, /done/);
        const history = await (await call(a, "/chats/" + id)).text();
        assert.match(history, /keep/);
        assert.doesNotMatch(history, /discard/);
        assert.equal(peer.used(first), 2);
    },
);
scenario(
    "Given an unresponsive stream, When Stop arrives separately, Then only the initiating session can free that attempt and late events cannot replace the new answer",
    async (t) => {
        const { admin, create, call, peer } = setup(t);
        const owner = await admin();
        const a = await create(owner, "alice", first);
        const b = await create(owner, "bob", second);
        const other = await signIn(call, "alice", a.password);
        const id = crypto.randomUUID();
        const old = { id, revision: 0, request_id: crypto.randomUUID() };
        const fresh = { id, revision: 0, text: "replacement" };
        const requestId = crypto.randomUUID();
        const hit = Promise.withResolvers<void>(),
            resume = Promise.withResolvers<void>();
        peer.streamPause = { hit: hit.resolve, resume: resume.promise };
        const slow = await call(a, "/chats", { id, revision: 0, text: "discard" }, { "X-Request-ID": old.request_id });
        assert.equal(slow.status, 200);
        await hit.promise;
        peer.streamPause = undefined;
        assert.equal((await call(owner, "/chats/cancel", old)).status, 403);
        for (const session of [b, other]) {
            assert.equal((await call(session, "/chats/cancel", old)).status, 204);
        }
        assert.equal((await call(other, "/chats", fresh)).status, 409);
        assert.equal((await call(a, "/chats/cancel", old)).status, 204);
        const next = await call(a, "/chats", fresh, { "X-Request-ID": requestId });
        assert.equal((await call(a, "/chats/cancel", old)).status, 204);
        resume.resolve();
        assert.match(await slow.text(), /error/);
        assert.match(await next.text(), /done/);
        assert.equal((await call(a, "/chats/cancel", { id, revision: 0, request_id: requestId })).status, 409);
        const saved = history.parse(await (await call(a, "/chats/" + id)).json());
        assert.deepEqual(
            saved.map((turn) => turn.question),
            ["replacement"],
        );
        assert.equal(peer.requests, 2);
    },
);
scenario(
    "Given a cancelled stream, When the client explicitly resends, Then no partial answer or lock remains",
    async (t) => {
        const { admin, create, call } = setup(t);
        const a = await create(await admin(), "alice", first);
        const data = { id: crypto.randomUUID(), revision: 0, text: "hello" };
        const pending = await call(a, "/chats", data);
        await pending.body?.cancel();
        assert.equal((await call(a, "/chats/" + data.id)).status, 404);
        assert.match(await (await call(a, "/chats", data)).text(), /done/);
    },
);
scenario(
    "Given a partly streamed answer, When the member stops it, Then the text they read is kept undelivered and the conversation can continue",
    async (t) => {
        const { admin, create, call, peer } = setup(t);
        const a = await create(await admin(), "alice", first);
        const other = await signIn(call, "alice", a.password);
        const id = crypto.randomUUID();
        const attempt = { id, revision: 0, request_id: crypto.randomUUID() };
        const hit = Promise.withResolvers<void>(),
            resume = Promise.withResolvers<void>();
        peer.streamPause = { hit: hit.resolve, resume: resume.promise };
        const slow = await call(
            a,
            "/chats",
            { id, revision: 0, text: "hello" },
            { "X-Request-ID": attempt.request_id },
        );
        await hit.promise;
        peer.streamPause = undefined;
        const stop = async (session: Session, answer: string) =>
            (await call(session, "/chats/cancel", { ...attempt, answer })).json();
        assert.deepEqual(await stop(other, "forged"), { kept: false });
        assert.equal((await call(a, "/chats/" + id)).status, 404);
        assert.deepEqual(await stop(a, "intro"), { kept: true });
        resume.resolve();
        assert.match(await slow.text(), /error/);
        const kept = history.parse(await (await call(a, "/chats/" + id)).json());
        assert.deepEqual(
            kept.map(({ question, answer, stopped }) => ({ question, answer, stopped })),
            [{ question: "hello", answer: "intro", stopped: true }],
        );
        assert.equal(peer.delivered.size, 0);
        assert.match(await (await call(a, "/chats", { id, revision: 1, text: "go on" })).text(), /done/);
        const saved = history.parse(await (await call(a, "/chats/" + id)).json());
        assert.deepEqual(
            saved.map((turn) => turn.stopped),
            [true, undefined],
        );
        assert.equal(peer.delivered.size, 1);
    },
);
scenario(
    "Given two answered questions, When the member edits or regenerates the last one, Then it is replaced only after a new answer completes",
    async (t) => {
        const { admin, create, call, peer } = setup(t);
        const a = await create(await admin(), "alice", first);
        const id = crypto.randomUUID();
        const read = async () => history.parse(await (await call(a, "/chats/" + id)).json());
        assert.match(await (await call(a, "/chats", { id, revision: 0, text: "hello" })).text(), /done/);
        const lookup = { id, revision: 1, text: "lookup", mode: "search" };
        assert.match(await (await call(a, "/chats", lookup)).text(), /done/);
        const before = await read();
        assert.ok(before[1]?.sources?.length);
        const edited = { id, revision: 1, replace: true, text: "edited" };
        for (const revision of [0, 2]) {
            assert.equal((await call(a, "/chats", { ...edited, revision })).status, 409);
        }
        peer.interrupt = true;
        assert.match(await (await call(a, "/chats", edited)).text(), /error/);
        assert.deepEqual(await read(), before);
        peer.interrupt = false;
        assert.match(await (await call(a, "/chats", edited)).text(), /done/);
        const after = await read();
        assert.deepEqual(
            after.map(({ seq, question, sources }) => ({ seq, question, sources })),
            [
                { seq: 0, question: "hello", sources: undefined },
                { seq: 1, question: "edited", sources: undefined },
            ],
        );
        assert.match(await (await call(a, "/chats", { id, revision: 2, text: "next" })).text(), /done/);
    },
);
scenario(
    "Given a paused follow-up, When its owner deletes the conversation, Then the missing request is never charged",
    async (t) => {
        const { admin, create, call, peer } = setup(t);
        const a = await create(await admin(), "alice", first);
        const id = crypto.randomUUID();
        assert.match(await (await call(a, "/chats", { id, revision: 0, text: "hello" })).text(), /done/);
        const hit = Promise.withResolvers<void>(),
            resume = Promise.withResolvers<void>();
        peer.pause = { hit: hit.resolve, resume: resume.promise };
        const pending = call(a, "/chats", { id, revision: 1, text: "follow-up" });
        await hit.promise;
        assert.equal((await call(a, "/chats/" + id + "?revision=1", undefined, {}, "DELETE")).status, 409);
        assert.equal((await call(a, "/chats/" + id, undefined, {}, "DELETE")).status, 204);
        resume.resolve();
        assert.equal((await pending).status, 403);
        assert.equal(peer.used(first), 1);
        assert.equal((await call(a, "/chats/" + id)).status, 404);
    },
);
scenario(
    "Given a reported exhausted plan, When sending a new question, Then no model request or turn is recorded",
    async (t) => {
        const { admin, create, call, peer } = setup(t);
        const a = await create(await admin(), "alice", first);
        peer.exhausted = true;
        const id = crypto.randomUUID();
        const result = await call(a, "/chats", { id, revision: 0, text: "hello" });
        assert.equal(result.status, 402);
        assert.deepEqual(await result.json(), { error: "quota" });
        assert.equal(peer.requests, 0);
        assert.equal((await call(a, "/chats/" + id)).status, 404);
    },
);
scenario(
    "Given a shared network, When login throttling expires, Then valid users can sign in again",
    async (t, clock) => {
        const { call, admin } = setup(t);
        for (let i = 0; i < 20; i++) {
            assert.equal((await call(null, "/login", { name: "unknown@example.test", password })).status, 401);
        }
        assert.equal((await call(null, "/login", { name: "admin", password })).status, 429);
        clock.tick(60000);
        assert.equal((await call(await admin(), "/me")).status, 200);
    },
);
scenario(
    "Given different model grants, When choosing a model, Then a member can only send to their own catalog",
    async (t) => {
        const { admin, create, call, peer } = setup(t);
        const owner = await admin(),
            a = await create(owner, "alice", first),
            b = await create(owner, "bob", second);
        assert.deepEqual(await (await call(a, "/models")).json(), ["test-model", "vision"]);
        assert.deepEqual(await (await call(b, "/models")).json(), ["test-model"]);
        const req = { id: crypto.randomUUID(), revision: 0, text: "describe", model: "vision" };
        assert.equal((await call(b, "/chats", req)).status, 403);
        assert.equal(peer.requests, 0);
        const r = await call(a, "/chats", req);
        assert.match(await r.text(), /vision/);
        assert.equal(peer.used(first), 1);
        assert.equal(peer.used(second), 0);
    },
);
scenario(
    "Given a saved effort the Web no longer offers, When the Web catalog reloads, Then the model defaults safely and other choices survive",
    async (t) => {
        const { admin, create, call, peer, storage } = setup(t);
        const user = await create(await admin(), "alice", first);
        assert.equal((await call(user, "/preferences", { model: "test-model", reasoning_effort: "high" })).status, 204);
        assert.equal((await call(user, "/preferences", { model: "vision" })).status, 204);
        storage.seedEffort(user.name, "vision", "ultra");
        const catalog = await call(user, "/models?details=1");
        assert.equal(catalog.status, 200);
        assert.deepEqual(await catalog.json(), {
            selected: "vision",
            items: [
                {
                    id: "test-model",
                    images: false,
                    hosted_tools: ["web_search", "image_generation"],
                    reasoning_efforts: peer.efforts,
                    default_effort: "low",
                    preferred_effort: "high",
                },
                { id: "vision", images: true, reasoning_efforts: ["low", "high", "max"], default_effort: "low" },
            ],
        });
        const turn = { model: "vision", id: crypto.randomUUID(), revision: 0, text: "walk" };
        for (const reasoning_effort of ["ultra", "persistent"]) {
            const retired = { model: "vision", reasoning_effort };
            assert.equal((await call(user, "/preferences", retired)).status, 400);
            assert.equal((await call(user, "/chats", { ...turn, ...retired })).status, 400);
        }
        assert.equal(peer.used(first), 0);
        assert.match(await (await call(user, "/chats", turn)).text(), /vision:walk/);
        assert.equal(peer.used(first), 1);
    },
);
scenario(
    "Given model-specific reasoning levels, When changing effort between turns, Then only an available choice reaches the gateway and defaults remain implicit",
    async (t) => {
        const { admin, create, call, peer } = setup(t);
        const a = await create(await admin(), "alice", first);
        const b = await create(await admin(), "bob", second);
        const details = async (user: Session) => (await call(user, "/models?details=1")).json();
        const base = {
            id: "test-model",
            images: false,
            hosted_tools: ["web_search", "image_generation"],
            reasoning_efforts: ["low", "medium", "high"],
            default_effort: "low",
        };
        assert.deepEqual(await details(a), {
            selected: null,
            items: [
                base,
                { id: "vision", images: true, reasoning_efforts: ["low", "high", "max"], default_effort: "low" },
            ],
        });
        assert.deepEqual(await details(b), { selected: null, items: [base] });
        assert.deepEqual(await (await call(a, "/models")).json(), ["test-model", "vision"]);
        const req = { id: crypto.randomUUID(), text: "walk", revision: 0 };
        for (const reasoning_effort of ["persistent", "unsupported", 42, { level: "low" }]) {
            assert.equal((await call(a, "/chats", { ...req, reasoning_effort })).status, 400);
        }
        assert.equal(peer.requests, 0);
        assert.match(
            await (await call(a, "/chats", { ...req, reasoning_effort: "high" })).text(),
            /test-model:high:walk/,
        );
        peer.efforts = ["low"];
        assert.equal((await call(a, "/chats", { ...req, revision: 1, reasoning_effort: "high" })).status, 400);
        assert.match(
            await (await call(a, "/chats", { ...req, model: "vision", revision: 1, reasoning_effort: "max" })).text(),
            /vision:max:walk/,
        );
        peer.capabilitiesAvailable = false;
        assert.deepEqual(await details(a), {
            selected: null,
            items: ["test-model", "vision"].map((id) => ({ id, reasoning_efforts: [], default_effort: null })),
        });
        assert.equal((await call(a, "/chats", { ...req, revision: 2, reasoning_effort: "low" })).status, 400);
        assert.match(await (await call(a, "/chats", { ...req, revision: 2 })).text(), /test-model:walk/);
        assert.equal(peer.requests, 3);
    },
);
scenario(
    "Given two members, When one switches models and signs back in, Then only their permitted choices return with separate efforts",
    async (t) => {
        const { admin, create, call, peer } = setup(t);
        const owner = await admin();
        const a = await create(owner, "alice", first);
        const b = await create(owner, "bob", second);
        const details = async (user: Session) => (await call(user, "/models?details=1")).json();
        const base = await details(b);
        const sol = { model: "test-model", reasoning_effort: "medium" };
        const vision = { model: "vision", reasoning_effort: "max" };
        assert.equal((await call(a, "/preferences", sol)).status, 204);
        assert.equal((await call(a, "/preferences", vision)).status, 204);
        assert.equal((await call(b, "/preferences", sol, { "X-Account": a.name })).status, 409);
        assert.equal((await call(b, "/preferences", { ...sol, name: a.name })).status, 400);
        assert.equal((await call(owner, "/preferences", sol)).status, 403);
        assert.deepEqual(await details(b), base);
        await call(a, "/logout", {});
        assert.equal((await call(a, "/preferences", sol)).status, 401);
        const next = await signIn(call, "alice", a.password);
        const one = {
            id: "test-model",
            images: false,
            hosted_tools: ["web_search", "image_generation"],
            reasoning_efforts: peer.efforts,
            default_effort: "low",
        };
        const two = { id: "vision", images: true, reasoning_efforts: ["low", "high", "max"], default_effort: "low" };
        assert.deepEqual(await details(next), {
            selected: "vision",
            items: [
                { ...one, preferred_effort: "medium" },
                { ...two, preferred_effort: "max" },
            ],
        });
        assert.deepEqual(await (await call(next, "/models")).json(), ["test-model", "vision"]);
        await call(next, "/preferences", { model: "test-model" });
        assert.deepEqual(await details(next), {
            selected: "test-model",
            items: [
                { ...one, preferred_effort: "medium" },
                { ...two, preferred_effort: "max" },
            ],
        });
        await call(next, "/preferences", { model: "vision", reasoning_effort: null });
        assert.deepEqual(await details(next), {
            selected: "vision",
            items: [{ ...one, preferred_effort: "medium" }, { ...two }],
        });
        peer.grants = ["test-model"];
        peer.efforts = ["low"];
        assert.deepEqual(await details(next), { selected: null, items: [{ ...one, reasoning_efforts: ["low"] }] });
        assert.equal(peer.requests, 0);
    },
);
scenario(
    "Given documents and frames, When asking about them again, Then the model gets only the conversation and knows the originals are unavailable",
    async (t) => {
        const { admin, create, call, peer } = setup(t);
        const a = await create(await admin(), "alice", first);
        const req = { id: crypto.randomUUID(), revision: 0, text: "describe", model: "vision" };
        const photo = {
            name: "sample.jpg",
            kind: "image",
            images: ["data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2Q=="],
            text: "",
        };
        const doc = { name: "file.txt", kind: "document", text: "orchid", images: [] };
        for (const file of [
            { ...photo, images: ["https://invalid.example/file"] },
            { ...photo, images: ["data:image/jpeg;base64,YWJj"] },
            { ...doc, name: "../file.txt" },
            { ...doc, text: "" },
            { ...doc, text: "x".repeat(50001) },
        ]) {
            assert.equal((await call(a, "/chats", { ...req, files: [file] })).status, 400);
        }
        assert.equal(peer.requests, 0);
        const r = await call(a, "/chats", { ...req, files: [doc, photo] });
        assert.match(await r.text(), /vision:orchid:1/);
        const res = await call(a, "/chats/" + req.id);
        const saved = await res.text();
        assert.match(saved, /file.txt/);
        assert.match(saved, /sample.jpg/);
        assert.match(saved, /vision/);
        assert.doesNotMatch(saved, /base64|image_url/);
        const followUp = await call(a, "/chats", { ...req, revision: 1, text: "read the original file again" });
        assert.match(await followUp.text(), /"type":"done"/);
    },
);
scenario(
    "Given a file sent earlier, When the page includes it with a follow-up, Then the model reads it next to its own question and history still keeps only its name",
    async (t) => {
        const { admin, create, call, peer } = setup(t);
        const a = await create(await admin(), "alice", first);
        const req = { id: crypto.randomUUID(), text: "describe", model: "vision" };
        const images = ["data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2Q=="];
        const photo = { name: "sample.jpg", kind: "image", images, text: "" };
        const doc = { name: "file.txt", kind: "document", text: "orchid", images: [] };
        assert.match(await (await call(a, "/chats", { ...req, revision: 0, files: [doc, photo] })).text(), /done/);
        const ask = (earlier: object[], files: object[] = []) =>
            call(a, "/chats", { ...req, revision: 1, text: "look at the files again", files, earlier });
        for (const [earlier, files, status] of [
            [[{ seq: 1, files: [doc] }], [], 409],
            [[{ seq: 0, files: [{ ...doc, name: "other.txt" }] }], [], 409],
            [[{ seq: 0, files: [{ ...doc, text: "x".repeat(30000) }] }], [{ ...doc, text: "x".repeat(30000) }], 400],
        ] as const) {
            assert.equal((await ask([...earlier], [...files])).status, status);
        }
        assert.equal(peer.requests, 1);
        assert.match(await (await ask([{ seq: 0, files: [doc, photo] }])).text(), /vision:orchid:1/);
        const saved = await (await call(a, "/chats/" + req.id)).text();
        assert.deepEqual(
            history.parse(JSON.parse(saved)).map((turn) => turn.files?.length),
            [2, 0],
        );
        assert.doesNotMatch(saved, /base64|image_url/);
    },
);
scenario(
    "Given a narrower plan than the catalog, When opening the model picker, Then it only offers permitted models and uses a valid default",
    async (t) => {
        const { admin, create, call, peer } = setup(t);
        const a = await create(await admin(), "alice", first);
        peer.grants = ["vision", "unlisted"];
        assert.deepEqual(await (await call(a, "/models")).json(), ["vision"]);
        const req = { id: crypto.randomUUID(), revision: 0, text: "hello" };
        assert.equal((await call(a, "/chats", { ...req, model: "test-model" })).status, 403);
        assert.match(await (await call(a, "/chats", req)).text(), /vision:hello/);
        assert.equal(peer.requests, 1);
    },
);
scenario(
    "Given a live response, When an administrator disables its owner during a pause, Then only a fresh login can continue and late text is withheld",
    async (t, clock) => {
        const { admin, create, call, peer } = setup(t);
        const owner = await admin(),
            a = await create(owner, "alice", first);
        const hit = Promise.withResolvers<void>(),
            resume = Promise.withResolvers<void>();
        peer.streamPause = { hit: hit.resolve, resume: resume.promise };
        const data = { id: crypto.randomUUID(), revision: 0, text: "private-tail" };
        const r = await call(a, "/chats", data);
        await hit.promise;
        const reader = r.body?.getReader();
        assert.ok(reader);
        assert.match(new TextDecoder().decode((await reader.read()).value), /intro/);
        assert.equal((await call(owner, "/members/" + a.name, { active: false })).status, 204);
        assert.equal((await call(owner, "/members/" + a.name, { active: true })).status, 204);
        const next = await signIn(call, "alice", a.password);
        assert.equal((await call(next, "/chats/" + data.id)).status, 404);
        peer.streamPause = undefined;
        const fresh = await call(next, "/chats", { ...data, text: "continue" });
        clock.tick(3000);
        resume.resolve();
        const message = new TextDecoder().decode((await reader.read()).value);
        assert.doesNotMatch(message, /private-tail/);
        assert.match(message, /forbidden/);
        assert.equal((await reader.read()).done, true);
        assert.match(await fresh.text(), /done/);
        const saved = history.parse(await (await call(next, "/chats/" + data.id)).json());
        assert.deepEqual(
            saved.map((turn) => turn.question),
            ["continue"],
        );
        assert.equal(peer.requests, 2);
    },
);
scenario(
    "Given pending account details, When the administrator disables access, Then the old session cannot receive the previous balance or models",
    async (t) => {
        const { admin, create, call, peer } = setup(t);
        const owner = await admin(),
            a = await create(owner, "alice", first);
        const hit = Promise.withResolvers<void>(),
            resume = Promise.withResolvers<void>();
        peer.pause = { hit: hit.resolve, resume: resume.promise };
        const balance = call(a, "/usage");
        await hit.promise;
        const listed = Promise.withResolvers<void>();
        peer.pause = { hit: listed.resolve, resume: resume.promise };
        const catalog = call(a, "/models?details=1");
        await listed.promise;
        peer.pause = undefined;
        assert.equal((await call(owner, "/members/" + a.name, { active: false })).status, 204);
        resume.resolve();
        for (const result of await Promise.all([balance, catalog])) {
            assert.equal(result.status, 401);
            assert.deepEqual(await result.json(), { error: "login_required" });
        }
        assert.equal((await call(null, "/login", { name: "alice@example.test", password: a.password })).status, 401);
    },
);
scenario(
    "Given a member remembers a later question, an answer or a file name, When searching, Then only their matching conversation titles are returned",
    async (t) => {
        const { admin, create, call, peer } = setup(t);
        const owner = await admin(),
            a = await create(owner, "alice", first),
            b = await create(owner, "bob", second);
        const id = crypto.randomUUID();
        const files = [{ name: "April_plans.txt", kind: "document", text: "orchid private-file", images: [] }];
        const send = async (revision: number, text: string) => {
            const r = await call(a, "/chats", { id, revision, text, files: revision === 0 ? files : [] });
            assert.match(await r.text(), /done/);
        };
        await send(0, "Write a notice");
        await send(1, "Check Saturday");
        const search = (q: string) => call(a, "/chats/search", { q });
        const list = await (await call(a, "/chats")).json();
        for (const q of [" saturday ", "Orchid", "april_plans.txt", "notice"]) {
            const found = await search(q);
            assert.equal(found.status, 200);
            assert.deepEqual(await found.json(), list);
            assert.deepEqual(await (await call(b, "/chats/search", { q })).json(), []);
        }
        assert.equal((await call(owner, "/chats/search", { q: "orchid" })).status, 403);
        for (const q of ["private-file", "%", "april%plans"]) {
            assert.deepEqual(await (await search(q)).json(), []);
        }
        assert.equal((await search("  ")).status, 400);
        assert.equal((await search("x".repeat(91))).status, 400);
        assert.equal((await call(a, "/chats/" + id, undefined, {}, "DELETE")).status, 204);
        assert.deepEqual(await (await search("orchid")).json(), []);
        assert.equal(peer.requests, 2);
    },
);
scenario(
    "Given a member with a long history, When they rename a conversation, Then only their list and search use the new title until it is cleared or deleted",
    async (t) => {
        const { admin, create, call } = setup(t);
        const owner = await admin();
        const a = await create(owner, "alice", first);
        const b = await create(owner, "bob", second);
        const id = crypto.randomUUID();
        const titles = async (term?: string) =>
            threads
                .parse(await (await call(a, term ? "/chats/search" : "/chats", term ? { q: term } : undefined)).json())
                .map((item) => item.title);
        const rename = async (session: Session, title: string) =>
            (await call(session, "/chats/" + id, { title })).status;
        assert.equal(await rename(a, "Too early"), 404);
        assert.match(await (await call(a, "/chats", { id, revision: 0, text: "hello" })).text(), /done/);
        assert.equal(await rename(a, " Trip budget "), 204);
        assert.equal(await rename(b, "Taken over"), 404);
        assert.deepEqual(await titles(), ["Trip budget"]);
        assert.deepEqual(await titles("BUDGET"), ["Trip budget"]);
        assert.deepEqual(await titles("hello"), ["Trip budget"]);
        for (const title of ["x".repeat(53), "line\nbreak"]) {
            assert.equal(await rename(a, title), 400);
        }
        assert.equal(await rename(a, ""), 204);
        assert.deepEqual(await titles(), ["hello"]);
        assert.equal(await rename(a, "Private"), 204);
        assert.equal((await call(a, "/chats/" + id + "?revision=1", undefined, {}, "DELETE")).status, 204);
        assert.match(await (await call(a, "/chats", { id, revision: 0, text: "again" })).text(), /done/);
        assert.deepEqual(await titles(), ["again"]);
    },
);
scenario(
    "Given repeated writing and summary shortcuts, When reopening history, Then titles identify the draft or file and preserve the original message",
    async (t) => {
        const { call, create, admin } = setup(t);
        const a = await create(await admin(), "alice", first);
        const id = crypto.randomUUID();
        const text = zh.writePrompt + "\n\nLibrary meetup";
        const r = await call(a, "/chats", { id, text, revision: 0 });
        assert.match(await r.text(), /done/);
        for (const name of ["schedule.txt", "itinerary.txt"]) {
            const sent = await call(a, "/chats", {
                id: crypto.randomUUID(),
                revision: 0,
                text: zh.sumPrompt,
                files: [{ name, kind: "document", text: "book", images: [] }],
            });
            assert.match(await sent.text(), /done/);
        }
        const list = threads.parse(await (await call(a, "/chats")).json());
        assert.deepEqual(list.map((item) => item.title).sort(), ["Library meetup", "itinerary.txt", "schedule.txt"]);
        const long = "Compare the running costs of three family cars over five years";
        const reply = await call(a, "/chats", { id: crypto.randomUUID(), text: long, revision: 0 });
        assert.match(await reply.text(), /done/);
        const titles = threads.parse(await (await call(a, "/chats")).json()).map((item) => item.title);
        assert.ok(titles.includes(long.slice(0, 51) + "…"));
        assert.equal(history.parse(await (await call(a, "/chats/" + id)).json())[0]?.question, text);
    },
);
scenario(
    "Given an answer with a comparison and CSV, When reopening it, Then the table has headers and the code block can be copied and scrolled from the keyboard",
    async (t) => {
        const { admin, create, call } = setup(t);
        const member = await create(await admin(), "alice", first);
        const id = crypto.randomUUID();
        const text =
            "Results\n\n| City | Seats |\n| --- | ---: |\n| Dublin | **900** |\n| York | 780 |\n\n```csv\nCity,Seats\nDublin,900\nYork,780\n```";
        assert.match(await (await call(member, "/chats", { id, revision: 0, text })).text(), /done/);
        const [turn] = history.parse(await (await call(member, "/chats/" + id)).json());
        assert.ok(turn);
        const html = renderToStaticMarkup(renderAnswer(turn.answer));
        assert.match(html, /<table[\s>]/);
        assert.match(html, /<th[^>]*>City<\/th>/);
        assert.match(html, /<td[^>]*><strong>900<\/strong><\/td>/);
        assert.ok(html.includes(`aria-label="${zh.copyCode}"`));
        assert.ok(html.includes(`aria-label="${zh.copyTable}"`));
        assert.equal(html.match(/<\/button><span class="spoken" role="status"><\/span>/g)?.length, 2);
        assert.match(html, /<pre tabindex="0"><code[^>]*>City,Seats\nDublin,900\nYork,780/);
    },
);
scenario(
    "Given a chat with a file and two turns, When copying the whole chat, Then the text names each speaker in order and keeps the original Markdown",
    async (t) => {
        const { admin, create, call } = setup(t);
        const member = await create(await admin(), "alice", first);
        const id = crypto.randomUUID();
        const files = [{ name: "plan.txt", kind: "document", text: "draft", images: [] }];
        const asked = ["**First** point", "> First point\n\nWhy?"];
        for (const [revision, text] of asked.entries()) {
            const sent = await call(member, "/chats", { id, revision, text, ...(revision ? {} : { files }) });
            assert.match(await sent.text(), /done/);
        }
        const turns = history.parse(await (await call(member, "/chats/" + id)).json());
        const copied = copyConversation("Plan", turns);
        const { question, answer } = zh.speakers;
        const order = ["# Plan", question, asked[0], "plan.txt", answer, turns[0]?.answer, question, asked[1], answer];
        let from = 0;
        for (const part of order) {
            const at = copied.indexOf(part ?? "missing", from);
            assert.ok(at >= from, part);
            from = at + 1;
        }
    },
);
scenario(
    "Given a Chinese reply with a checklist, code and untrusted markup, When reopening it, Then tasks have readable status and only safe formatting survives",
    async (t) => {
        const { admin, create, call } = setup(t);
        const member = await create(await admin(), "alice", first);
        const id = crypto.randomUUID();
        const example = `**${zh.transcript}：**${zh.fileKinds.image}`;
        const tasks = "- [x] Review\n- [ ] Publish";
        const text = `**${zh.doc}：**5\n\n${example} \`${example}\` <img src=x> ![photo](https://example.invalid/pixel)\n\n${tasks}`;
        assert.match(await (await call(member, "/chats", { id, revision: 0, text })).text(), /done/);
        const [turn] = history.parse(await (await call(member, "/chats/" + id)).json());
        assert.ok(turn);
        const html = renderToStaticMarkup(renderAnswer(turn.answer));
        assert.ok(html.includes(`<strong>${zh.doc}：</strong>5`));
        assert.ok(html.includes(`<strong>${zh.transcript}：</strong>${zh.fileKinds.image}`));
        assert.ok(html.includes(`<code>${example}</code>`));
        assert.ok(html.includes(`aria-label="${zh.taskDone}"`));
        assert.ok(html.includes(`aria-label="${zh.taskPending}"`));
        assert.ok(html.includes("photo"));
        assert.doesNotMatch(html, /<input|<img|(?:href|src)=/);
    },
);

scenario(
    "Given an invited member, When first signing in after a week, Then the issued password works directly and independently of API key rotation",
    async (t, clock) => {
        const { call, admin } = setup(t);
        const owner = await admin();
        const email = "Carol+home@EXAMPLE.org";
        const invite = await call(owner, "/members", { email, api: true, verified: true });
        assert.equal(invite.status, 201);
        const invitation = z.object({ key: z.string(), password: z.string() }).parse(await invite.json());
        assert.match(invitation.key, /^sk-month-/);
        clock.tick(7 * 86400000);
        const user = await signIn(call, email.toLowerCase(), invitation.password);
        const updated = await call(await admin(), "/members/" + user.name, { api: "rotate" });
        assert.equal(updated.status, 200);
        assert.equal((await call(user, "/usage")).status, 200);
        assert.equal((await call(user, "/members/" + user.name, { api: "rotate" })).status, 403);
        assert.equal((await call(user, "/logout", {})).status, 204);
        assert.equal((await signIn(call, email, invitation.password)).name, user.name);
    },
);

scenario(
    "Given a web-only member, When managing API access, Then only the administrator sees live key status and a stale issuance cannot replace a key",
    async (t) => {
        const { call, admin, peer } = setup(t);
        const owner = await admin();
        const email = "plain@example.test";
        const invite = await call(owner, "/members", { email, verified: true, api: false });
        const receipt = z.object({ password: z.string(), api: z.literal(false) }).parse(await invite.json());
        const member = await signIn(call, email, receipt.password);
        const path = "/members/" + member.name;
        const status = async () => (await call(owner, path + "/key?versioned=1")).json();
        assert.deepEqual(await (await call(owner, path + "/key")).json(), { api: false });
        peer.legacyKeyStatus = true;
        const incomplete = await call(owner, path + "/key?versioned=1");
        assert.equal(incomplete.status, 409);
        assert.deepEqual(await incomplete.json(), { error: "key_changed" });
        peer.legacyKeyStatus = false;
        assert.deepEqual(await status(), { api: false, keyVersion: 0 });
        assert.equal((await call(member, path + "/key")).status, 403);
        assert.equal((await call(owner, path, { api: "issue" })).status, 200);
        assert.deepEqual(await status(), { api: true, keyVersion: 1 });
        assert.equal((await call(owner, path, { api: "issue" })).status, 409);
        assert.equal((await call(owner, path, { api: "rotate", keyVersion: 1 })).status, 200);
        const stale = await call(owner, path, { api: "revoke", keyVersion: 1 });
        assert.equal(stale.status, 409);
        assert.deepEqual(await stale.json(), { error: "key_changed" });
        assert.deepEqual(await status(), { api: true, keyVersion: 2 });
        assert.equal((await call(owner, path, { api: "revoke", keyVersion: 2 })).status, 200);
        assert.deepEqual(await status(), { api: false, keyVersion: 3 });
        assert.equal((await call(member, "/usage")).status, 200);
    },
);

scenario(
    "Given a lost reply after key rotation, When the administrator checks the result, Then the change is unconfirmed and the key rotated only once",
    async (t) => {
        const { call, admin, peer, create } = setup(t);
        const owner = await admin();
        const user = await create(owner, "alice", first);
        const path = "/members/" + user.name;
        peer.loseKeyReply = true;
        const response = await call(owner, path, { api: "rotate" });
        assert.equal(response.status, 502);
        assert.deepEqual(await response.json(), { error: "management_unconfirmed" });
        assert.deepEqual(await (await call(owner, path + "/key?versioned=1")).json(), { api: true, keyVersion: 1 });
        assert.equal((await call(user, "/usage")).status, 200);
    },
);
scenario(
    "Given a single account across networks, When its sign-in window is full, Then only that account waits until the next window",
    async (t, clock) => {
        const { call, admin, create } = setup(t);
        const owner = await admin();
        const alice = await create(owner, "alice", first);
        const other = await create(owner, "bob", second);
        clock.tick(60000);
        const login = (name: string, network: number) =>
            call(
                null,
                "/login",
                { name, password: name === "bob@example.test" ? other.password : alice.password },
                { "CF-Connecting-IP": "192.0.2." + network },
            );
        for (let i = 1; i <= 20; i++) {
            assert.equal((await login(i % 2 ? "ALICE@EXAMPLE.TEST" : "alice@example.test", i)).status, 200);
        }
        assert.equal((await login("alice@example.test", 21)).status, 429);
        assert.equal((await login("bob@example.test", 21)).status, 200);
        assert.equal((await call(other, "/me")).status, 200);
        clock.tick(60000);
        assert.equal((await login("alice@example.test", 21)).status, 200);
    },
);

scenario(
    "Given an interrupted suspension, When the gateway reply is lost, Then web sessions stay revoked and the administrator can finish the pending change",
    async (t) => {
        const { admin, create, call, peer } = setup(t);
        const owner = await admin(),
            a = await create(owner, "alice", first),
            b = await create(owner, "bob", second);
        const path = "/members/" + a.name;
        const state = async () =>
            z
                .array(
                    z.object({
                        name: z.string(),
                        access: z.enum(["active", "disabled", "enabling", "disabling"]),
                        retries: z.number().optional(),
                    }),
                )
                .parse(await (await call(owner, "/members")).json())
                .find((m) => m.name === a.name);
        assert.deepEqual(await state(), { name: a.name, access: "active" });
        peer.lostDisableReplies = 2;
        const stop = await call(owner, path, { active: false });
        assert.equal(stop.status, 502);
        assert.equal((await call(a, "/chats")).status, 401);
        assert.equal((await call(null, "/login", { name: "alice@example.test", password: a.password })).status, 401);
        assert.equal((await call(b, "/usage")).status, 200);
        assert.deepEqual(await state(), { name: a.name, access: "disabling", retries: 0 });
        assert.equal((await call(owner, path + "/key")).status, 403);
        assert.equal((await call(owner, path, { api: "rotate" })).status, 403);
        assert.equal((await call(owner, path, { active: true })).status, 409);
        assert.deepEqual(await stop.json(), { error: "access_pending" });
        peer.unavailableOnce = true;
        assert.equal((await call(owner, path, { active: false })).status, 204);
        assert.deepEqual(await state(), { name: a.name, access: "disabled" });
        assert.equal((await call(owner, path, { active: true })).status, 204);
        assert.equal((await call(a, "/me")).status, 401);
        const fresh = await signIn(call, "alice", a.password);
        assert.equal((await call(fresh, "/usage")).status, 200);
        peer.lostDisableReplies = 1;
        assert.equal((await call(owner, path, { active: false })).status, 204);
        assert.equal((await call(fresh, "/me")).status, 401);
        assert.deepEqual(await state(), { name: a.name, access: "disabled" });
    },
);

scenario(
    "Given a linked API key, When a suspension misses the gateway, Then Web sessions end immediately and the key stops at gateway commit",
    async (t, clock) => {
        const { admin, create, call, direct, peer, scheduled } = setup(t);
        const owner = await admin();
        const a = await create(owner, "alice", first);
        const b = await create(owner, "bob", second);
        const path = "/members/" + a.name;
        assert.equal((await direct(first)).status, 200);
        peer.accessOffline = true;
        assert.equal((await call(owner, path, { active: false })).status, 502);
        assert.equal((await call(owner, "/logout", {})).status, 204);
        assert.equal((await call(a, "/me")).status, 401);
        assert.equal((await direct(first)).status, 200);
        assert.equal((await direct(second)).status, 200);
        clock.tick(60000);
        await scheduled(clock.now);
        peer.accessOffline = false;
        clock.tick(60000);
        await scheduled(clock.now);
        assert.equal((await direct(first)).status, 200);
        clock.tick(60000);
        await Promise.all([scheduled(clock.now), scheduled(clock.now)]);
        assert.equal((await direct(first)).status, 401);
        assert.equal((await direct(second)).status, 200);
        assert.equal((await call(b, "/usage")).status, 200);
        const next = await admin();
        const list = async () =>
            z
                .array(
                    z.object({
                        name: z.string(),
                        access: z.enum(["active", "disabled", "enabling", "disabling"]),
                        retries: z.number().optional(),
                    }),
                )
                .parse(await (await call(next, "/members")).json())
                .find((m) => m.name === a.name);
        assert.deepEqual(await list(), { name: a.name, access: "disabled" });
        peer.accessOffline = true;
        assert.equal((await call(next, path, { active: true })).status, 502);
        peer.accessOffline = false;
        clock.tick(900000);
        await scheduled(clock.now);
        assert.equal((await direct(first)).status, 401);
        assert.deepEqual(await list(), { name: a.name, access: "enabling" });
        assert.equal((await call(next, path, { active: false })).status, 204);
        assert.equal((await call(next, path, { active: true })).status, 204);
        clock.tick(900000);
        await scheduled(clock.now);
        assert.equal((await direct(first)).status, 200);
        assert.equal((await call(a, "/me")).status, 401);
    },
);

scenario(
    "Given an unconfigured gateway credential, When an administrator opens a membership, Then setup guidance is specific and no account is created",
    async (t) => {
        const { admin, call } = setup(t, "");
        const owner = await admin();
        const r = await call(owner, "/members", { email: "new@example.test", api: false, verified: true });
        assert.equal(r.status, 503);
        assert.deepEqual(await r.json(), { error: "management_setup" });
        assert.deepEqual(await (await call(owner, "/members")).json(), []);
        assert.equal((await call(null, "/members")).status, 401);
    },
);
scenario(
    "Given a restricted member, When saving an ungranted model or an invalid effort, Then the last permitted selection survives",
    async (t) => {
        const { admin, create, call } = setup(t);
        const a = await create(await admin(), "alice", first);
        assert.equal((await call(a, "/preferences", { model: "vision", reasoning_effort: "high" })).status, 204);
        const before = await (await call(a, "/models?details=1")).json();
        const denied = await call(a, "/preferences", { model: "unlisted" });
        assert.equal(denied.status, 403);
        assert.deepEqual(await denied.json(), { error: "model" });
        const invalid = await call(a, "/preferences", { model: "vision", reasoning_effort: "medium" });
        assert.equal(invalid.status, 400);
        assert.deepEqual(await invalid.json(), { error: "effort" });
        assert.deepEqual(await (await call(a, "/models?details=1")).json(), before);
    },
);
scenario(
    "Given a slow balance lookup, When its deadline passes, Then late success cannot mask a timeout",
    async (t, clock) => {
        const { admin, create, call, peer } = setup(t);
        const a = await create(await admin(), "alice", first);
        const hit = Promise.withResolvers<void>(),
            resume = Promise.withResolvers<void>();
        peer.pause = { hit: hit.resolve, resume: resume.promise };
        const pending = call(a, "/usage");
        await hit.promise;
        clock.tick(15001);
        resume.resolve();
        const r = await pending;
        assert.equal(r.status, 504);
        assert.deepEqual(await r.json(), { error: "timeout" });
    },
);
scenario(
    "Given an unfinished lookup, When the browser cancels, Then cancellation stays distinct from timeout and service failure",
    async (t) => {
        const { admin, create, call, peer } = setup(t);
        const a = await create(await admin(), "alice", first);
        const hit = Promise.withResolvers<void>(),
            resume = Promise.withResolvers<void>();
        peer.pause = { hit: hit.resolve, resume: resume.promise };
        const stop = new AbortController();
        const pending = call(a, "/usage", undefined, {}, "GET", stop.signal);
        await hit.promise;
        stop.abort();
        resume.resolve();
        const r = await pending;
        assert.equal(r.status, 499);
        assert.deepEqual(await r.json(), { error: "cancelled" });
    },
);
scenario(
    "Given a completed answer, When a delayed cancellation arrives, Then the member is directed to reconcile history",
    async (t) => {
        const { admin, create, call } = setup(t);
        const a = await create(await admin(), "alice", first);
        const id = crypto.randomUUID(),
            request_id = crypto.randomUUID();
        const sent = await call(a, "/chats", { id, revision: 0, text: "published" }, { "X-Request-ID": request_id });
        assert.match(await sent.text(), /done/);
        const r = await call(a, "/chats/cancel", { id, revision: 0, request_id });
        assert.equal(r.status, 409);
        assert.deepEqual(await r.json(), { error: "changed" });
        assert.match(await (await call(a, "/chats/" + id)).text(), /published/);
    },
);
scenario(
    "Given a frozen upstream after the first token, When the generation deadline expires, Then the browser gets a timeout without waiting for another token",
    async (t, clock) => {
        const { admin, create, call, peer } = setup(t);
        const a = await create(await admin(), "alice", first);
        const hit = Promise.withResolvers<void>(),
            resume = Promise.withResolvers<void>();
        peer.streamPause = { hit: hit.resolve, resume: resume.promise };
        const data = { id: crypto.randomUUID(), revision: 0, text: "late" };
        const r = await call(a, "/chats", data);
        await hit.promise;
        const reader = r.body?.getReader();
        assert.ok(reader);
        assert.match(new TextDecoder().decode((await reader.read()).value), /intro/);
        const next = reader.read();
        clock.tick(600001);
        try {
            assert.match(new TextDecoder().decode((await next).value), /timeout/);
            assert.equal((await reader.read()).done, true);
            assert.equal((await call(a, "/chats/" + data.id)).status, 404);
        } finally {
            resume.resolve();
        }
    },
);

scenario(
    "Given a page reload during rapid effort changes, When the previous save arrives late, Then the newest reasoning choice survives",
    async (t) => {
        const { admin, call, create } = setup(t);
        const a = await create(await admin(), "alice", first);
        const writer = crypto.randomUUID();
        const save = (sequence: number, reasoning_effort: string) =>
            call(a, "/preferences", { model: "test-model", reasoning_effort, order: { writer, sequence } });
        assert.equal((await save(2, "high")).status, 204);
        assert.equal((await save(1, "medium")).status, 204);
        assert.match(await (await call(a, "/models?details=1")).text(), /"preferred_effort":"high"/);
    },
);
