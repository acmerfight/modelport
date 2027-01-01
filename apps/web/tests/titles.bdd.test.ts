import assert from "node:assert/strict";
import { scenario } from "@modelport/testing";
import { suggestedTitle, threads } from "../src/shared/contracts/api.ts";
import { first, type Session, setup } from "./support/chat.ts";

const question = "Plan three days in Hangzhou for my parents";

function chatter(call: ReturnType<typeof setup>["call"], user: Session) {
    const id = crypto.randomUUID();
    return {
        id,
        async ask(text: string, revision = 0, replace = false) {
            assert.match(await (await call(user, "/chats", { id, revision, replace, text })).text(), /"done"/);
        },
        async entitle() {
            const reply = await call(user, `/chats/${id}/title`, {});
            assert.equal(reply.status, 200);
            return suggestedTitle.parse(await reply.json()).title;
        },
        async listed(term?: string) {
            const reply = await call(user, term ? "/chats/search" : "/chats", term ? { q: term } : undefined);
            return threads.parse(await reply.json()).map((item) => item.title);
        },
    };
}
scenario(
    "Given a long first question, When its answer is saved, Then one title is written, found by search and charged once however often it is requested",
    async (t) => {
        const { admin, create, call, peer } = setup(t);
        const user = await create(await admin(), "alice", first);
        const chat = chatter(call, user);
        assert.equal(await chat.entitle(), null);
        await chat.ask(question);
        assert.deepEqual(await chat.listed(), [question]);
        assert.deepEqual((await Promise.all([chat.entitle(), chat.entitle()])).filter(Boolean), [
            "Hangzhou trip budget",
        ]);
        assert.deepEqual(await chat.listed(), ["Hangzhou trip budget"]);
        assert.deepEqual(await chat.listed("BUDGET"), ["Hangzhou trip budget"]);
        assert.deepEqual([...peer.titles.charged.values()], [1]);
        assert.match(peer.titles.prompts[0] ?? "", /Hangzhou.*test-model/);

        await chat.ask(question, 0, true);
        assert.equal(await chat.entitle(), null);
        assert.deepEqual(await chat.listed(), ["Hangzhou trip budget"]);
        assert.equal(peer.titles.charged.size, 1);

        const revised = "Plan four days in Qingdao with two children";
        await chat.ask(revised, 0, true);
        assert.deepEqual(await chat.listed(), [revised]);
        peer.titles.reply = "## Title: Qingdao with children\nExtra words";
        assert.equal(await chat.entitle(), "Qingdao with children");
        assert.deepEqual([...peer.titles.charged.values()], [1, 1]);
    },
);
scenario(
    "Given a lost confirmation, When the scheduled recovery runs, Then a visible title is charged exactly once",
    async (t, clock) => {
        const { admin, create, call, peer, recover } = setup(t);
        const chat = chatter(call, await create(await admin(), "alice", first));
        await chat.ask(question);
        peer.receiptsOffline = true;
        assert.equal(await chat.entitle(), "Hangzhou trip budget");
        assert.equal(peer.titles.charged.size, 0);
        await recover();
        assert.equal(peer.titles.charged.size, 0);
        peer.receiptsOffline = false;
        clock.tick(30000);
        await recover();
        await recover();
        assert.deepEqual([...peer.titles.charged.values()], [1]);
    },
);
scenario(
    "Given a title and its charge are saved together, When either write fails, Then neither remains and the first question still names the chat",
    async (t) => {
        const { admin, create, call, peer, storage, recover } = setup(t);
        const chat = chatter(call, await create(await admin(), "alice", first));
        await chat.ask(question);
        storage.failReceipt();
        assert.equal(await chat.entitle(), null);
        storage.restore();
        assert.deepEqual(await chat.listed(), [question]);
        await recover();
        assert.equal(peer.titles.charged.size, 0);
    },
);
scenario(
    "Given a title is being written, When the member names, edits or deletes the chat first, Then the late title is dropped and released without a charge",
    async (t) => {
        const { admin, create, call, peer } = setup(t);
        const user = await create(await admin(), "alice", first);
        const changes = [
            async (chat: ReturnType<typeof chatter>) => {
                assert.equal((await call(user, "/chats/" + chat.id, { title: "My plans" })).status, 204);
                return ["My plans"];
            },
            async (chat: ReturnType<typeof chatter>) => {
                await chat.ask("walk", 0, true);
                return ["walk"];
            },
            async (chat: ReturnType<typeof chatter>) => {
                assert.equal((await call(user, `/chats/${chat.id}?revision=1`, undefined, {}, "DELETE")).status, 204);
                return [];
            },
        ];
        for (const change of changes) {
            const chat = chatter(call, user);
            await chat.ask(question);
            const started = Promise.withResolvers<void>();
            const resume = Promise.withResolvers<void>();
            peer.titles.pause = { hit: started.resolve, resume: resume.promise };
            const late = chat.entitle();
            await started.promise;
            const expected = await change(chat);
            resume.resolve();
            assert.equal(await late, null);
            assert.deepEqual(await chat.listed(), expected);
            assert.equal(peer.titles.running.size, 0);
            assert.equal(peer.titles.charged.size, 0);
            await call(user, "/chats/" + chat.id, undefined, {}, "DELETE");
        }
    },
);
scenario(
    "Given a member's own title, When it is cleared, Then the generated title returns without another charge",
    async (t) => {
        const { admin, create, call, peer } = setup(t);
        const user = await create(await admin(), "alice", first);
        const chat = chatter(call, user);
        await chat.ask(question);
        await chat.entitle();
        assert.equal((await call(user, "/chats/" + chat.id, { title: "My plans" })).status, 204);
        assert.deepEqual(await chat.listed(), ["My plans"]);
        assert.equal(await chat.entitle(), null);
        assert.equal((await call(user, "/chats/" + chat.id, { title: "" })).status, 204);
        assert.deepEqual(await chat.listed(), ["Hangzhou trip budget"]);
        assert.equal(peer.titles.charged.size, 1);
    },
);
scenario(
    "Given a short question, an unavailable title model or an empty reply, When a title is requested, Then the first question is kept and nothing is charged",
    async (t) => {
        const { admin, create, call, peer } = setup(t);
        const user = await create(await admin(), "alice", first);
        const short = chatter(call, user);
        await short.ask("Three days in Hangzhou");
        assert.equal(await short.entitle(), null);
        assert.equal(peer.titles.operations.size, 0);

        const chat = chatter(call, user);
        await chat.ask(question);
        peer.titles.unavailable = true;
        assert.equal(await chat.entitle(), null);
        peer.titles.unavailable = false;
        peer.titles.reply = "“”";
        assert.equal(await chat.entitle(), null);
        assert.deepEqual(new Set(await chat.listed()), new Set([question, "Three days in Hangzhou"]));
        assert.equal(peer.titles.running.size, 0);
        assert.equal(peer.titles.charged.size, 0);
        assert.equal((await call(null, `/chats/${chat.id}/title`, {})).status, 401);
    },
);
