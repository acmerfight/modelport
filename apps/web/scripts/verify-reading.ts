/// <reference lib="dom" />
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page, webkit } from "playwright-core";
import { z } from "zod";
import { zh } from "../src/shared/locale/zh.ts";

const trial = z.object({
    origin: z.url(),
    email: z.string().regex(/^qa-delivery-[a-f0-9-]{36}@example\.test$/),
    password: z.string().min(12),
});
const output = z.string().min(1).parse(process.argv[2]);
const login = trial.parse(JSON.parse(readFileSync(0, "utf8")));
mkdirSync(output, { mode: 0o700 });

async function select(page: Page, kind: string, label: string) {
    const trigger = page.locator(`.choice[data-kind="${kind}"]`);
    await trigger.click();
    await page
        .locator(".choiceOption:visible")
        .filter({ has: page.getByText(label, { exact: true }) })
        .first()
        .click();
    await page.locator(".choiceOption:visible").first().waitFor({ state: "hidden" });
}

async function checkJump(page: Page, device: string) {
    const transcript = page.locator(".scroll");
    const height = await transcript.evaluate((el) => el.clientHeight);
    await page.locator(".question").first().scrollIntoViewIfNeeded();
    const jump = page.getByRole("button", { name: zh.latest, exact: true });
    await jump.waitFor();
    if (device === "phone") {
        const line = await page
            .locator(".prose")
            .first()
            .evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
        const size = await jump.boundingBox();
        assert.ok(size && size.width >= 44 && size.height >= 44);
        assert.ok(height - (await transcript.evaluate((el) => el.clientHeight)) <= line);
        await jump.tap();
    } else {
        await jump.press("Enter");
    }
    await jump.waitFor({ state: "hidden" });
    assert.ok(await transcript.evaluate((el) => Math.abs(el.scrollTop) <= 1));
}

async function read(page: Page, device: string) {
    let errors = 0;
    page.on("pageerror", () => errors++);
    page.setDefaultTimeout(15000);
    await page.goto(login.origin);
    assert.equal(new URL(page.url()).origin, login.origin);
    await page.fill("#account", login.email);
    await page.fill("#password", login.password);
    await page.click(".login .solid");
    await page.waitForSelector('.choice[data-kind="model"]:enabled');
    const model = "GPT-6.3 Astra";
    console.log(device, "signed in");
    await select(page, "model", model);
    await select(page, "effort", zh.effortLabels.low);
    await page.locator('.choice[data-kind="effort"]').getByText(zh.effortLabels.low, { exact: true }).waitFor();
    await select(page, "tool", zh.modes.search);
    console.log(device, "selected Astra low with web search");
    const prompt = [
        "Search NASA for facts about Mars and Earth. Write a practical 900-character guide for a science club in Simplified Chinese with inline citations.",
        "Start with an overview and use ## headings. In order include a Markdown comparison table with 5 rows, an inline $v$ and a $$ display equation on separate lines for orbital speed, a fenced Python example, then a fenced mermaid flowchart TD with Chinese labels.",
        "Finish with a Markdown task list using - [ ] and two paragraphs explaining the limitations.",
    ].join(" ");
    await page.fill("textarea", prompt);
    const start = performance.now();
    const request = page.waitForRequest((r) => r.method() === "POST" && r.url() === `${login.origin}/api/chats`);
    await page.getByRole("button", { name: zh.send, exact: true }).click();
    const sent = z
        .object({
            model: z.literal("gpt-6.3-astra"),
            reasoning_effort: z.literal("low").optional(),
            mode: z.literal("search"),
        })
        .parse((await request).postDataJSON());
    const main = page.locator("main");
    const snap = async (name: string) => {
        await main.screenshot({ path: join(output, `${device}-${name}.png`) });
    };
    const live = page.locator(".live");
    const done = page.locator(".answerActions");
    await live.or(done).first().waitFor({ timeout: 120000 });
    const firstMs = Math.round(performance.now() - start);
    let previews = 0;
    let detached = 0;
    for (const [name, selector] of Object.entries({
        intro: "p",
        table: "tbody tr",
        math: ".formula",
        code: ".codeBlock",
        chart: ".diagram",
        tasks: ".task-list-item",
    })) {
        await live.locator(selector).or(done).first().waitFor({ timeout: 120000 });
        if (await done.isVisible()) {
            break;
        }
        await snap(`live-${name}`);
        if (await page.locator(".latest").isVisible()) {
            detached++;
        }
        if (await live.isVisible()) {
            previews++;
        }
    }
    await done.waitFor({ timeout: 120000 });
    console.log(device, sent.model, { firstMs, totalMs: Math.round(performance.now() - start), previews, detached });
    const picker = page.locator('.choice[data-kind="model"]');
    const replyModel = done.locator(":scope > small");
    assert.equal(await picker.locator(".fullLabel").textContent(), model);
    assert.equal(await replyModel.count(), 0);
    await snap("done");
    const placement = await page.waitForFunction(() => {
        if (document.querySelector(".latest")) {
            return "detached";
        }
        const box = document.querySelector(".scroll");
        const content = document.querySelector(".scroll > .content");
        return box && content && content.getBoundingClientRect().bottom <= box.getBoundingClientRect().bottom + 1
            ? "visible"
            : null;
    });
    const atEnd = (await placement.jsonValue()) === "visible";
    await placement.dispose();
    console.log(device, { atEnd });
    await checkJump(page, device);
    const body = page.locator(".prose");
    const blocks = {
        intro: ".prose p",
        table: "table",
        math: ".equation .katex",
        code: ".codeBlock",
        chart: ".diagram",
        links: ".sources summary",
    };
    for (const [name, selector] of Object.entries(blocks)) {
        console.log(device, "inspecting", name);
        const block = page.locator(selector).first();
        if (name === "links") {
            await block.click();
        }
        await block.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
        if (name === "chart") {
            await page.waitForSelector(".diagramCanvas img");
            await block.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
        }
        await snap(name);
    }
    const text = await body.textContent();
    assert.ok(text);
    const links = await page.locator(".citations a").count();
    const anchors = await body.locator("a").count();
    const overflow = await page
        .locator(".scroll, .content, .prose, .toolbar")
        .evaluateAll((elements) => elements.filter((el) => el.scrollWidth > el.clientWidth + 1).length);
    console.log(device, { length: text.length, links, anchors, errors, overflow });
    console.log(device, "reopening saved conversation");
    await page.reload();
    await page.waitForSelector('.choice[data-kind="model"]:enabled');
    if (!(await body.isVisible())) {
        if (device === "phone") {
            await page.getByRole("button", { name: zh.menu, exact: true }).click();
        }
        await page.locator("aside nav button").first().click();
    }
    await page.locator(".diagram").first().scrollIntoViewIfNeeded();
    await page.waitForSelector(".diagramCanvas img");
    await page.waitForSelector(".equation .katex");
    await snap("restored");
    assert.ok(
        previews > 0 &&
            detached === 0 &&
            atEnd &&
            links > 0 &&
            anchors > 0 &&
            text.length > 500 &&
            errors === 0 &&
            overflow === 0,
    );
    assert.equal((await body.textContent()) === text, true);
    assert.equal(await replyModel.count(), 0);
    await picker.click();
    const other = page.locator(".choiceOption:visible").filter({ hasNot: page.getByText(model, { exact: true }) });
    if (await other.count()) {
        await other.first().click();
        await replyModel.waitFor();
        assert.equal(await replyModel.textContent(), model);
        await select(page, "model", model);
        assert.equal(await replyModel.count(), 0);
    }
}

for (const device of ["desktop", "phone"]) {
    const phone = device === "phone";
    const browser = phone ? await webkit.launch() : await chromium.launch({ channel: "chrome" });
    try {
        const page = await browser.newPage({
            locale: "zh-CN",
            isMobile: phone,
            hasTouch: phone,
            viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 940 },
        });
        await read(page, device);
    } catch (error) {
        console.log(device, error instanceof Error ? error.name : "verification_failed");
        process.exitCode = 1;
    } finally {
        await browser.close();
    }
}
