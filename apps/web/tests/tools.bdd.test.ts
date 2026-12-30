import assert from "node:assert/strict";
import { scenario } from "@modelport/testing";
import { renderToStaticMarkup } from "react-dom/server";
import { renderAnswer } from "../src/client/components/answer.ts";
import { history } from "../src/shared/contracts/api.ts";
import { first, second, setup } from "./support/chat.ts";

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
        const markup = renderToStaticMarkup(renderAnswer(search.answer, search.sources));
        assert.match(markup, /href="https:\/\/example.org\/beijing"[^>]*>Beijing<\/a>/);
        assert.match(markup, /href="https:\/\/example.org\/shanghai"[^>]*>Shanghai<\/a>/);
        assert.match(markup, /\(<a [^>]*>2<\/a>\)/);
        assert.match(markup, />\[1\]<\/a>/);
        assert.doesNotMatch(markup, /javascript:|<img|evil.invalid/);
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
        assert.equal(
            (await call(user, "/chats", { id, revision: 0, model: "vision", text: "draw", mode: "image" })).status,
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
