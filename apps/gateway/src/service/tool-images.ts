import { createHmac, randomBytes } from "node:crypto";
import type { InputItem, Part } from "../contracts/wire.ts";

const maxBytes = 5 * 1024 * 1024;
const lifetime = 15 * 60_000;
const jpeg = "data:image/jpeg;base64,";
const png = "data:image/png;base64,";
type Entry = {
    readonly owner: string;
    readonly source: string;
    readonly expires: number;
    readonly timer: NodeJS.Timeout;
    readonly download?: { readonly ticket: string; readonly active: (signal: AbortSignal) => Promise<boolean> };
};

function valid(source: string) {
    const prefix = source.startsWith(jpeg) ? jpeg : source.startsWith(png) ? png : null;
    if (!prefix || source.length > 7_000_000) {
        return false;
    }
    const data = source.slice(prefix.length);
    const bytes = Buffer.from(data, "base64");
    if (bytes.length > maxBytes || bytes.toString("base64") !== data) {
        return false;
    }
    return prefix === jpeg
        ? bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])) &&
              bytes.subarray(-2).equals(Buffer.from([255, 217]))
        : bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
              bytes.subarray(-8).equals(Buffer.from("49454e44ae426082", "hex"));
}

export function toolImages() {
    const entries = new Map<string, Entry>();
    function drop(id: string) {
        clearTimeout(entries.get(id)?.timer);
        entries.delete(id);
    }
    function remember(
        id: string,
        owner: string,
        source: string,
        now: number,
        download?: NonNullable<Entry["download"]>,
    ) {
        drop(id);
        const mine = [...entries].filter(([, e]) => e.owner === owner && !!e.download === !!download);
        if (mine.length >= 2 && mine[0]) {
            drop(mine[0][0]);
        }
        let size = source.length;
        for (const entry of entries.values()) {
            size += entry.source.length;
        }
        for (const [old, entry] of entries) {
            if (size <= 32 * 1024 * 1024 && entries.size < 64) {
                break;
            }
            drop(old);
            size -= entry.source.length;
        }
        const timer = setTimeout(() => drop(id), lifetime);
        timer.unref();
        entries.set(id, { owner, source, expires: now + lifetime, timer, ...(download && { download }) });
    }
    return {
        save(owner: string, data: string, now: number, active: (signal: AbortSignal) => Promise<boolean>) {
            const source = jpeg + data;
            if (!valid(source)) {
                return;
            }
            const id = "img_" + randomBytes(20).toString("hex");
            const ticket = randomBytes(24).toString("hex");
            remember(id, owner, source, now, { ticket, active });
            return { id, ticket };
        },
        // Only user attachments receive edit handles. Neither a model nor an
        // agent can request a local file by path or select another turn's latest image.
        attach(owner: string, input: readonly InputItem[], now: number) {
            const last = input.findLastIndex((item) => item.role === "user");
            return input.map((item, index) => {
                const parts = item.content;
                if (index !== last || !parts || typeof parts === "string") {
                    return item;
                }
                const content: Part[] = [];
                let count = 0;
                for (const part of parts) {
                    content.push(part);
                    const source = part.image_url;
                    if (count < 2 && part.type === "input_image" && typeof source === "string" && valid(source)) {
                        const id = "img_" + createHmac("sha256", owner).update(source).digest("hex").slice(0, 40);
                        remember(id, owner, source, now);
                        content.push({ type: "input_text", text: "[ModelPort edit_image: " + id + "]" });
                        count++;
                    }
                }
                return count ? { ...item, content } : item;
            });
        },
        source(owner: string, image: string, now: number) {
            if (image.startsWith("img_")) {
                const entry = entries.get(image);
                return entry?.owner === owner && entry.expires > now ? entry.source : undefined;
            }
            return valid(image) ? image : undefined;
        },
        async download(ticket: string, signal: AbortSignal) {
            for (const entry of entries.values()) {
                if (
                    entry.download?.ticket === ticket &&
                    (await entry.download.active(signal)) &&
                    entry.expires > Date.now()
                ) {
                    return Buffer.from(entry.source.slice(jpeg.length), "base64");
                }
            }
            return;
        },
        close() {
            for (const id of entries.keys()) {
                drop(id);
            }
        },
    };
}
