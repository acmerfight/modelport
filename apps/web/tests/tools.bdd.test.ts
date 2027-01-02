import assert from "node:assert/strict";
import { scenario } from "@modelport/testing";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { copyAnswer, renderAnswer, StreamingAnswer } from "../src/client/components/answer.ts";
import { event, history } from "../src/shared/contracts/api.ts";
import { zh } from "../src/shared/locale/zh.ts";
import { first, second, setup, signIn } from "./support/chat.ts";

scenario(
    "Given two members, When searching two cities on one site and drawing, Then only the owner can revisit distinct city links and the private image until deletion",
    async (t) => {
        const { call, admin, create, peer } = setup(t);
        const owner = await admin();
        const a = await create(owner, "alice", first);
        const b = await create(owner, "bob", second);
        const id = crypto.randomUUID();
        const res = await call(a, "/chats", { id, revision: 0, text: "lookup", mode: "search" });
        assert.equal(res.status, 200);
        const stream = await res.text();
        assert.match(stream, /searching/);
        assert.doesNotMatch(stream, /javascript:|private-upstream/);
        const draw = await call(a, "/chats", { id, revision: 1, text: "draw", mode: "image" });
        const result = await draw.text();
        assert.match(result, /drawing/);
        assert.doesNotMatch(result, /base64|\/9j\//);
        const [search, picture] = history.parse(await (await call(a, "/chats/" + id)).json());
        assert.ok(search && picture?.image);
        assert.equal(search.sources?.length, 2);
        const markup = renderToStaticMarkup(renderAnswer(search.answer, search.sources, search.citations));
        assert.match(markup, /href="https:\/\/example.org\/beijing"[^>]*>Beijing<\/a>/);
        assert.match(markup, /href="https:\/\/example.org\/shanghai"[^>]*>Shanghai<\/a>/);
        assert.match(markup, /\(<a [^>]*>2<\/a>\)/);
        assert.match(markup, />\[1\]<\/a>/);
        assert.match(markup, /href="https:\/\/example.org\/beijing"[^>]*>weather<\/a>/);
        assert.doesNotMatch(markup, /javascript:|<img|href="https:\/\/evil.invalid/);
        const path = "/images/" + picture.image;
        const image = await call(a, path);
        assert.equal(image.headers.get("content-type"), "image/jpeg");
        assert.match(image.headers.get("cache-control") ?? "", /no-store/);
        assert.ok((await image.arrayBuffer()).byteLength > 0);
        assert.equal((await call(b, path)).status, 404);
        assert.equal((await call(owner, path)).status, 403);
        assert.equal(peer.used(first), 2);
        assert.equal(peer.used(second), 0);
        assert.equal((await call(a, "/chats/" + id, undefined, {}, "DELETE")).status, 204);
        assert.equal((await call(a, path)).status, 404);
    },
);
scenario(
    "Given a reply with addresses outside its sources, When reopening it, Then every address is readable as text and only verified sources can be opened",
    async (t) => {
        const { call, admin, create, peer } = setup(t);
        const member = await create(await admin(), "alice", first);
        const id = crypto.randomUUID();
        const verified = "https://example.org/verified";
        const text = [
            "www.auto.example.org, [Tutorial](https://docs.example.org/zh/3/?page=2#start), **[Bold](http://plain.example.org/a)**, [Team](mailto:team@example.org)",
            `[Verified](${verified}), <https://auto.example.org/x>, [same.example.org/](https://same.example.org)`,
            "![Harbor](https://images.example.org/a.png), [Script](javascript:alert(1)), [Section](#notes)",
        ].join("\n\n");
        const citation = { type: "url_citation", url: verified, title: "Verified", start_index: 0, end_index: 1 };
        peer.replyBody = { chunks: [text], output: [action, responseMessage(text, [citation])] };
        assert.match(
            await (await call(member, "/chats", { id, revision: 0, text: "links", mode: "search" })).text(),
            /"done"/,
        );
        const [turn] = history.parse(await (await call(member, "/chats/" + id)).json());
        assert.ok(turn);
        const html = renderToStaticMarkup(renderAnswer(turn.answer, turn.sources, [], turn.references));
        const visible = html.replace(/<[^>]*>/g, "");
        for (const words of [
            "www.auto.example.org, Tutorial" + zh.linkAddress("docs.example.org/zh/3/?page=2#start"),
            "Bold" + zh.linkAddress("http://plain.example.org/a"),
            "Team" + zh.linkAddress("team@example.org"),
            "Harbor" + zh.linkAddress("images.example.org/a.png"),
            "Verified, https://auto.example.org/x, same.example.org/\n",
            "Script, Section",
        ]) {
            assert.ok(visible.includes(words), words);
        }
        assert.deepEqual(
            [...html.matchAll(/(?:href|src)="([^"]*)"/g)].map((match) => match[1]),
            [verified],
        );
        assert.doesNotMatch(html, /javascript:|<img/);
    },
);
scenario(
    "Given a private drawing, When its owner asks about it and requests an edit, Then the model gets the selected image and only the owner can open the new version",
    async (t) => {
        const { call, admin, create, peer } = setup(t);
        const owner = await admin();
        const a = await create(owner, "alice", first);
        const b = await create(owner, "bob", second);
        const id = crypto.randomUUID();
        const draw = await call(a, "/chats", { id, revision: 0, text: "draw", mode: "image" });
        assert.match(await draw.text(), /"done"/);
        const [original] = history.parse(await (await call(a, "/chats/" + id)).json());
        assert.ok(original?.image);
        const bytes = await (await call(a, "/images/" + original.image)).arrayBuffer();
        const images = ["data:image/jpeg;base64," + Buffer.from(bytes).toString("base64")];
        const files = [{ name: "drawing.jpg", kind: "image", text: "", images }];
        const ask = await call(a, "/chats", { id, revision: 1, text: "describe drawing", files, mode: "chat" });
        assert.match(await ask.text(), /red crane/);
        const edit = await call(a, "/chats", { id, revision: 2, text: "recolor", files, mode: "image" });
        assert.match(await edit.text(), /"drawing"/);
        const saved = await (await call(a, "/chats/" + id)).text();
        assert.doesNotMatch(saved, /base64|image_url/);
        const [old, reply, updated] = history.parse(JSON.parse(saved));
        assert.equal(old?.image, original.image);
        assert.equal(reply?.image, undefined);
        assert.ok(updated?.image && updated.image !== original.image);
        assert.equal((await call(a, "/images/" + updated.image)).status, 200);
        assert.equal((await call(b, "/images/" + updated.image)).status, 404);
        assert.equal(peer.used(first), 3);
        assert.equal(peer.used(second), 0);
    },
);
scenario(
    "Given automatic tools, When the provider sends an unsafe image or a partial result, Then nothing unverified enters history and no request is replayed",
    async (t) => {
        const { call, admin, create, peer } = setup(t);
        const user = await create(await admin(), "alice", first);
        const id = crypto.randomUUID();
        assert.equal(
            (await call(user, "/chats", { id, revision: 0, text: "draw", tools: [{ type: "local_shell" }] })).status,
            400,
        );
        const res = await call(user, "/chats", { id, revision: 0, text: "unsafe", mode: "auto" });
        assert.match(await res.text(), /error/);
        assert.equal((await call(user, "/chats/" + id)).status, 404);
        assert.equal(peer.requests, 1);
        peer.interrupt = true;
        const cut = await call(user, "/chats", { id, revision: 0, text: "draw", mode: "image" });
        assert.match(await cut.text(), /interrupted/);
        assert.equal((await call(user, "/chats/" + id)).status, 404);
        assert.equal((await call(user, "/chats", { id, revision: 0, text: "draw", mode: "image" })).status, 409);
        assert.equal(
            (
                await call(user, "/chats", {
                    id: crypto.randomUUID(),
                    revision: 0,
                    model: "vision",
                    text: "draw",
                    mode: "image",
                })
            ).status,
            400,
        );
        assert.equal(peer.requests, 2);
    },
);
scenario(
    "Given insufficient balance for optional images, When auto receives a definitive admission denial, Then text is sent without drawing and the member pays only once",
    async (t) => {
        const { call, admin, create, peer } = setup(t);
        const member = await create(await admin(), "alice", first);
        peer.denyImages = true;
        const id = crypto.randomUUID();
        const result = await call(member, "/chats", { id, revision: 0, text: "hello", mode: "auto" });
        assert.match(await result.text(), /done/);
        assert.equal(peer.used(first), 1);
        const denied = await call(member, "/chats", { id, revision: 1, text: "draw", mode: "image" });
        assert.equal(denied.status, 402);
        assert.equal(peer.used(first), 1);
        assert.equal(peer.requests, 3);
    },
);

scenario(
    "Given a drawing in flight, When the browser disconnects and the Worker retrieves the result, Then only its owner can recover one saved image without resending",
    async (t) => {
        const { call, admin, create, peer } = setup(t);
        const root = await admin();
        const alice = await create(root, "alice", first);
        const bob = await create(root, "bob", second);
        const id = crypto.randomUUID();
        const data = { id, revision: 0, text: "draw", mode: "image" };
        const stream = await call(alice, "/chats", data);
        await stream.body?.cancel();
        assert.equal((await call(alice, "/chats")).status, 200);
        assert.match(await (await call(alice, "/chats")).text(), /"pending":true/);
        assert.deepEqual(await (await call(bob, "/chats")).json(), []);
        assert.equal((await call(alice, "/chats", data)).status, 409);
        peer.ready = true;
        await Promise.all([call(alice, "/chats"), call(alice, "/chats")]);
        assert.deepEqual(await (await call(bob, "/chats")).json(), []);
        const saved = history.parse(await (await call(alice, "/chats/" + id)).json());
        assert.equal(saved.length, 1);
        const image = saved[0]?.image;
        assert.ok(image);
        assert.equal((await call(alice, "/images/" + image)).status, 200);
        assert.equal((await call(bob, "/images/" + image)).status, 404);
        assert.equal((await call(alice, "/chats", data)).status, 409);
        assert.equal(peer.used(first), 1);
        assert.equal((await call(alice, "/chats/" + id, undefined, {}, "DELETE")).status, 204);
        assert.equal((await call(alice, "/chats")).status, 200);
        assert.equal((await call(alice, "/images/" + image)).status, 404);
    },
);
scenario(
    "Given an explicit stop, When the late drawing arrives, Then it cannot resurrect a cancelled turn",
    async (t) => {
        const { call, admin, create, peer } = setup(t);
        const a = await create(await admin(), "alice", first);
        const id = crypto.randomUUID(),
            request_id = crypto.randomUUID();
        const stream = await call(
            a,
            "/chats",
            { id, revision: 0, mode: "image", text: "draw" },
            { "X-Request-ID": request_id },
        );
        await stream.body?.cancel();
        assert.equal((await call(a, "/chats/cancel", { id, revision: 0, request_id })).status, 204);
        peer.ready = true;
        assert.equal((await call(a, "/chats")).status, 200);
        assert.deepEqual(await (await call(a, "/chats")).json(), []);
    },
);

scenario(
    "Given an interrupted drawing, When scheduled recovery runs without a browser, Then only a live session can commit the original image",
    async (t) => {
        const { call, admin, create, peer, recover } = setup(t);
        const owner = await admin();
        const alice = await create(owner, "alice", first);
        const bob = await create(owner, "bob", second);
        const id = crypto.randomUUID();
        for (const user of [alice, bob]) {
            const stream = await call(user, "/chats", { id, revision: 0, text: "draw", mode: "image" });
            await stream.body?.cancel();
        }
        assert.equal((await call(owner, "/members/" + bob.name, { active: false })).status, 204);
        peer.ready = true;
        await recover();
        await recover();
        const rows = history.parse(await (await call(alice, "/chats/" + id)).json());
        assert.equal(rows.length, 1);
        assert.ok(rows[0]?.image);
        assert.equal(peer.used(first), 1);
        assert.equal((await call(bob, "/chats/" + id)).status, 401);
        assert.equal((await call(owner, "/members/" + bob.name, { active: true })).status, 204);
        const fresh = await signIn(call, "bob", bob.password);
        assert.equal((await call(fresh, "/chats/" + id)).status, 404);
    },
);

scenario(
    "Given a finished image with truncated text, When settlement is offline, Then history is durable and recovery confirms one delivery",
    async (t) => {
        const { call, admin, create, peer, recover } = setup(t);
        const user = await create(await admin(), "alice", first);
        const id = crypto.randomUUID();
        peer.truncated = true;
        peer.receiptsOffline = true;
        const stream = await call(user, "/chats", { id, revision: 0, mode: "image", text: "draw" });
        assert.match(await stream.text(), /"done"/);
        const [turn] = history.parse(await (await call(user, "/chats/" + id)).json());
        assert.ok(turn?.image);
        assert.equal(peer.delivered.size, 0);
        peer.receiptsOffline = false;
        await recover();
        await recover();
        assert.equal(peer.delivered.size, 1);
        assert.equal((await call(user, "/chats", { id, revision: 0, mode: "image", text: "draw" })).status, 409);
        assert.equal(peer.used(first), 1);
    },
);

scenario(
    "Given a transient failure writing the receipt, When history recovers concurrently with a retry, Then exactly one original result is visible and confirmed",
    async (t) => {
        const { call, admin, create, peer, storage, recover } = setup(t);
        const user = await create(await admin(), "alice", first);
        const id = crypto.randomUUID();
        const data = { id, revision: 0, text: "draw", mode: "image" };
        storage.failReceipt();
        assert.match(await (await call(user, "/chats", data)).text(), /interrupted/);
        assert.equal((await call(user, "/chats/" + id)).status, 404);
        assert.equal(peer.delivered.size, 0);
        storage.restore();
        peer.ready = true;
        const [resubmit] = await Promise.all([call(user, "/chats", data), recover(), call(user, "/chats")]);
        assert.equal(resubmit.status, 409);
        const turns = history.parse(await (await call(user, "/chats/" + id)).json());
        assert.equal(turns.length, 1);
        assert.ok(turns[0]?.image);
        assert.equal(peer.delivered.size, 1);
        assert.equal(peer.used(first), 1);
    },
);

const marker = "\ue200cite\ue202turn123search4\ue202turn123view1\ue202turn456search0\ue201";
const action = {
    type: "web_search_call",
    status: "completed",
    action: { sources: [{ url: "https://example.org/research" }] },
};
const picture = { type: "image_generation_call", status: "completed", result: "/9j/4AAQSkZJRgABAQAAAQABAAD/2Q==" };
const responseMessage = (text: string, annotations: readonly unknown[] = []) => ({
    type: "message",
    content: [{ type: "output_text", text, annotations }],
});
scenario(
    "Given a streamed table, prices and an equation, When reading the preview and reopening the chat, Then partial math stays hidden and only the original answer is copied",
    async (t) => {
        const { call, admin, create, peer } = setup(t);
        const member = await create(await admin(), "alice", first);
        const id = crypto.randomUUID();
        const prices = zh.used + " $20，" + zh.balance + " $50。";
        const draft = "## Items\n\n| Price |\n| --- |\n| $20 |\n\n**Next**\n\n$$\nv=\\frac{2";
        const final = "## Items\n\n" + prices + zh.points + " \\(x^2\\) + $\\frac{a}{b}$";
        peer.replyBody = { chunks: [draft], output: [responseMessage(final)] };
        const response = await call(member, "/chats", { id, revision: 0, text: "estimate" });
        const frames = (await response.text())
            .trim()
            .split("\n\n")
            .map((frame) => event.parse(JSON.parse(frame.slice(6))));
        const text = frames
            .filter((frame) => frame.type === "text")
            .map((frame) => frame.value)
            .join("");
        const preview = renderToStaticMarkup(createElement(StreamingAnswer, { text }));
        assert.match(preview, /<h2>Items<\/h2>/);
        assert.match(preview, /<td>\$20<\/td>/);
        assert.match(preview, /<strong>Next<\/strong>/);
        assert.doesNotMatch(preview, /\\frac/);
        const [turn] = history.parse(await (await call(member, "/chats/" + id)).json());
        assert.ok(turn);
        assert.equal(copyAnswer(turn), final);
        assert.ok(renderToStaticMarkup(renderAnswer(turn.answer)).includes(prices));
    },
);

scenario(
    "Given an answer with a comparison table, When its heading row is still arriving, Then the preview waits for a row instead of showing table markup",
    async (t) => {
        const { call, admin, create, peer } = setup(t);
        const member = await create(await admin(), "alice", first);
        const text = "Compare the two.\n\n| City | Seats |\n| --- | --- |\n| Dublin | 900 |\n| York | 780 |";
        peer.replyBody = { chunks: [...text], output: [responseMessage(text)] };
        const response = await call(member, "/chats", { id: crypto.randomUUID(), revision: 0, text: "compare" });
        let received = "";
        for (const frame of (await response.text()).trim().split("\n\n")) {
            const data = event.parse(JSON.parse(frame.slice(6)));
            if (data.type === "text") {
                received += data.value;
                const preview = renderToStaticMarkup(createElement(StreamingAnswer, { text: received }));
                assert.ok(!preview.includes("|") && !preview.includes("---"), received);
            }
        }
        assert.match(
            renderToStaticMarkup(createElement(StreamingAnswer, { text: received })),
            /<td>York<\/td><td>780<\/td>/,
        );
    },
);

scenario(
    "Given a search and drawing with internal references, When markers stream one character at a time, Then only the final answer and verified references survive",
    async (t) => {
        const { call, admin, create, peer } = setup(t);
        const member = await create(await admin(), "alice", first);
        const id = crypto.randomUUID();
        peer.replyBody = {
            chunks: [...("Preview " + marker + "only")],
            output: [action, responseMessage("Details." + marker), picture, responseMessage("Image ready.")],
        };
        const stream = await (
            await call(member, "/chats", { id, revision: 0, text: "draw and search", mode: "auto" })
        ).text();
        assert.doesNotMatch(stream, /[\ue200-\ue202]|turn123|turn456/);
        assert.match(stream, /"answer":"Details.Image ready."/);
        const [turn] = history.parse(await (await call(member, "/chats/" + id)).json());
        assert.ok(turn?.image);
        assert.equal(turn.answer, "Details.Image ready.");
        assert.equal(turn.references?.[0]?.url, "https://example.org/research");
        assert.equal(turn.citations, undefined);
        assert.equal(turn.sources, undefined);
        assert.equal(peer.used(first), 1);
    },
);
scenario(
    "Given multi-part output with astral characters, When citations overlap or repeat, Then valid links use clean text offsets and unknown locations stay separate",
    async (t) => {
        const { call, admin, create, peer } = setup(t);
        const member = await create(await admin(), "alice", first);
        const id = crypto.randomUUID();
        const url = "https://example.org/source";
        const link = { type: "url_citation", url, title: "Link", start_index: 1, end_index: 3 };
        peer.replyBody = {
            chunks: [],
            output: [
                action,
                responseMessage("Intro" + marker),
                responseMessage("🌍" + zh.send + "。", [
                    { ...link, start_index: -1, url: "https://example.org/unknown" },
                    link,
                    { ...link, url: url + "?utm_source=x" },
                    { ...link, url: "https://example.org/second" },
                    { ...link, url: "javascript:alert(1)" },
                ]),
            ],
        };
        const result = await (await call(member, "/chats", { id, revision: 0, text: "lookup", mode: "search" })).text();
        assert.doesNotMatch(result, /javascript:|turn123/);
        const [turn] = history.parse(await (await call(member, "/chats/" + id)).json());
        assert.ok(turn);
        assert.equal(turn.answer, "Intro🌍" + zh.send + "。");
        assert.deepEqual(turn.citations, [
            { start: 7, end: 9, source: 0 },
            { start: 7, end: 9, source: 1 },
        ]);
        assert.deepEqual(
            turn.sources?.map((s) => s.url),
            [url, "https://example.org/second"],
        );
        assert.deepEqual(
            turn.references?.map((s) => s.url),
            ["https://example.org/unknown", "https://example.org/research"],
        );
        const html = renderToStaticMarkup(renderAnswer(turn.answer, turn.sources, turn.citations));
        assert.ok(html.includes(zh.send + "<a "));
        assert.match(html, /<a [^>]*>\[1\]<\/a><a [^>]*>\[2\]<\/a>。/);
        assert.doesNotMatch(html, /unknown|javascript:/);
    },
);

scenario(
    "Given adjacent and truncated references, When a reply spans a table and code, Then only protocol markers outside literal code disappear and copy keeps verified URLs",
    async (t) => {
        const { call, admin, create, peer } = setup(t);
        const member = await create(await admin(), "alice", first);
        const id = crypto.randomUUID();
        const code = "\n\n`" + marker + "`\n\n~~~txt\n" + marker + "\n~~~\n\n```txt\nx```" + marker + "\n```\n";
        const text =
            "A" +
            marker +
            marker +
            "B \ue124 \ue200icon\ue201" +
            code +
            "\nNext\ue200cite\ue202turn12view1Word\n\n| A | B |\n|---|---|\n| C" +
            marker +
            " | D |\n\nEnd.\ue200cite\ue202turn17view0";
        peer.replyBody = { chunks: [...text], output: [action, responseMessage(text)] };
        const res = await call(member, "/chats", { id, revision: 0, text: "show", mode: "auto" });
        assert.match(await res.text(), /"done"/);
        const [turn] = history.parse(await (await call(member, "/chats/" + id)).json());
        assert.ok(turn);
        assert.equal(
            turn.answer,
            "AB \ue124 \ue200icon\ue201" + code + "\nNextWord\n\n| A | B |\n|---|---|\n| C | D |\n\nEnd.",
        );
        const copy = copyAnswer(turn);
        assert.ok(copy.includes("- https://example.org/research"));
        assert.ok(copy.includes(code));
        assert.doesNotMatch(copy, /turn17view0/);
        assert.match(renderToStaticMarkup(renderAnswer(turn.answer)), /<td>C<\/td>/);
    },
);
scenario(
    "Given a citation write failure, When recovery races history reload, Then the original normalized result is saved and confirmed once",
    async (t) => {
        const { call, admin, create, peer, storage, recover } = setup(t);
        const user = await create(await admin(), "alice", first);
        const id = crypto.randomUUID();
        const data = { id, revision: 0, mode: "auto", text: "mixed" };
        const link = {
            type: "url_citation",
            url: "https://example.org/actual",
            title: "Source",
            start_index: 4,
            end_index: 4 + marker.length,
        };
        peer.replyBody = {
            chunks: ["Dra", "ft."],
            output: [action, picture, responseMessage("Done" + marker + ".", [link])],
        };
        storage.failCitations();
        assert.match(await (await call(user, "/chats", data)).text(), /interrupted/);
        assert.equal((await call(user, "/chats/" + id)).status, 404);
        assert.equal(peer.delivered.size, 0);
        storage.restore();
        peer.ready = true;
        await Promise.all([recover(), call(user, "/chats"), recover()]);
        const rows = history.parse(await (await call(user, "/chats/" + id)).json());
        assert.equal(rows.length, 1);
        const [turn] = rows;
        assert.ok(turn?.image);
        assert.equal(turn.answer, "Done.");
        assert.deepEqual(turn.citations, [{ source: 0, start: 4, end: 4 }]);
        assert.match(
            renderToStaticMarkup(renderAnswer(turn.answer, turn.sources, turn.citations)),
            /Done<a [^>]*>\[1\]<\/a>\./,
        );
        assert.equal(peer.delivered.size, 1);
        assert.equal(peer.used(first), 1);
    },
);
scenario(
    "Given only unsupported citation controls, When the model returns no usable content, Then the turn cannot be billed",
    async (t) => {
        const { call, admin, create, peer } = setup(t);
        const user = await create(await admin(), "alice", first);
        const id = crypto.randomUUID();
        peer.replyBody = { chunks: [marker], output: [responseMessage(marker)] };
        const stream = await (await call(user, "/chats", { id, revision: 0, mode: "chat", text: "check" })).text();
        assert.match(stream, /interrupted/);
        assert.doesNotMatch(stream, /cite|turn123/);
        assert.equal(peer.delivered.size, 0);
        assert.equal((await call(user, "/chats/" + id)).status, 404);
    },
);

scenario(
    "Given a search with two full link groups, When history is reopened and continued, Then all cited sources and references retain their own limits",
    async (t) => {
        const { call, admin, create, peer } = setup(t);
        const member = await create(await admin(), "alice", first);
        const id = crypto.randomUUID();
        for (const [revision, count] of [1, 16, 17].entries()) {
            const sources = Array.from({ length: 16 }, (_, i) => ({ url: "https://example.org/ref/" + i }));
            const annotations = Array.from({ length: count }, (_, i) => ({
                type: "url_citation",
                title: "Study",
                start_index: 0,
                end_index: 5,
                url: "https://example.org/cited/" + i,
            }));
            peer.replyBody = {
                chunks: ["Study"],
                output: [{ ...action, action: { sources } }, responseMessage("Study", annotations)],
            };
            const stream = await call(member, "/chats", { id, revision, text: "lookup", mode: "search" });
            assert.match(await stream.text(), /"type":"done"/);
            const result = await call(member, "/chats/" + id);
            assert.equal(result.status, 200);
            const rows = history.parse(await result.json());
            assert.equal(rows.length, revision + 1);
            const turn = rows.at(-1);
            assert.ok(turn);
            assert.deepEqual(
                turn.sources?.map((s) => s.url),
                annotations.slice(0, 16).map((s) => s.url),
            );
            assert.deepEqual(
                turn.references?.map((s) => s.url),
                sources.map((s) => s.url),
            );
            assert.deepEqual(
                turn.citations?.map((c) => c.source),
                annotations.slice(0, 16).map((_, i) => i),
            );
            assert.ok(copyAnswer(turn).includes("https://example.org/ref/15"));
        }
    },
);
