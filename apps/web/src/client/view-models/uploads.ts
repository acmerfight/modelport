import { type Attachment, attachmentBudget, type EarlierFiles, type Turn } from "../../shared/contracts/api.ts";
import type { Prepared } from "../services/media.ts";

export type Upload = Prepared & { readonly imageId?: string | undefined };
// 一轮提问发出的附件。内容只在页面内存里，刷新或退出后只剩文件名。
type Sent = {
    readonly items: readonly Upload[];
    // 追问时不再带上的文件名。同一轮的文件名不会重复。
    readonly left: ReadonlySet<string>;
};
export type Uploads = ReadonlyMap<number, Sent>;
export type Shelf = ReadonlyMap<string, Uploads>;

// 内存里最多保留约 64 MB。超出时先放掉最久没用到的对话，避免长时间不刷新拖慢页面。
const shelfLimit = 64000000;
const none: Uploads = new Map();
const weigh = (uploads: Uploads) =>
    [...uploads.values()].flatMap((sent) => sent.items).reduce((sum, item) => sum + item.size, 0);

export const uploadsOf = (shelf: Shelf, chat: string) => shelf.get(chat) ?? none;
export const forgetChat = (shelf: Shelf, chat: string): Shelf => new Map([...shelf].filter(([id]) => id !== chat));
export function keep(shelf: Shelf, chat: string, seq: number, items: readonly Upload[]): Shelf {
    const turns = new Map([...uploadsOf(shelf, chat)].filter(([key]) => key !== seq));
    if (items.length) {
        turns.set(seq, { items, left: new Set() });
    }
    // 先放其他对话，再放本对话里较早的轮次。刚发出的附件始终保留。
    const others = [...forgetChat(shelf, chat)];
    let total = weigh(turns) + others.reduce((sum, [, uploads]) => sum + weigh(uploads), 0);
    while (total > shelfLimit && others.length) {
        total -= weigh(others.shift()?.[1] ?? none);
    }
    for (const [key, { items: old }] of [...turns].sort(([a], [b]) => a - b)) {
        if (total > shelfLimit && key !== seq) {
            total -= old.reduce((sum, item) => sum + item.size, 0);
            turns.delete(key);
        }
    }
    return new Map([...others, [chat, turns]]);
}
// 对话可能在别处改过。只保留仍与服务端记录一致的附件。
export function agree(shelf: Shelf, chat: string, rows: readonly Turn[]): Shelf {
    const uploads = uploadsOf(shelf, chat);
    const kept = [...uploads].filter(([seq, { items }]) => {
        const files = rows[seq]?.files ?? [];
        return files.length === items.length && items.every(({ file }, n) => files[n]?.name === file.name);
    });
    return kept.length === uploads.size ? shelf : new Map(shelf).set(chat, new Map(kept));
}
export function choose(shelf: Shelf, chat: string, seq: number, name: string, used: boolean): Shelf {
    const uploads = uploadsOf(shelf, chat);
    const sent = uploads.get(seq);
    if (!sent) {
        return shelf;
    }
    const left = new Set([...sent.left].filter((item) => item !== name));
    return new Map(shelf).set(chat, new Map(uploads).set(seq, { ...sent, left: used ? left : left.add(name) }));
}

// 正在回答的这一轮也会成为下一条的上文，排队时就要算进去。
export const joined = (uploads: Uploads, seq: number, items: readonly Upload[]): Uploads =>
    items.length ? new Map(uploads).set(seq, { items, left: new Set() }) : uploads;

export type Carried = {
    readonly seq: number;
    readonly item: Upload;
    // 依次为：带上、用户取消、超出上限、当前模型看不了图片。
    readonly state: "used" | "left" | "full" | "blind";
};
const same = (a: Attachment, b: Attachment) =>
    a.text === b.text && a.images.length === b.images.length && a.images.every((url, n) => url === b.images[n]);
// 追问时把前几轮的附件一起带上，AI 看到的和页面显示的一致。本轮新加的优先，其次是离得最近的。
export function carry(
    uploads: Uploads,
    context: readonly Turn[],
    fresh: readonly Upload[],
    sighted: boolean,
): readonly Carried[] {
    const seen = fresh.map((item) => item.file);
    const spent = { images: 0, text: 0, size: 2 };
    const fits = ({ file, size }: Upload) =>
        spent.images + file.images.length <= attachmentBudget.images &&
        spent.text + file.text.length <= attachmentBudget.text &&
        spent.size + size + 1 <= attachmentBudget.size;
    const spend = ({ file, size }: Upload) => {
        spent.images += file.images.length;
        spent.text += file.text.length;
        spent.size += size + 1;
    };
    fresh.forEach(spend);
    const carried: Carried[] = [];
    for (const { seq } of [...context].reverse()) {
        const sent = uploads.get(seq);
        for (const item of sent?.items ?? []) {
            // 同一份内容只带一次，也只列一次。
            if (seen.some((file) => same(file, item.file))) {
                continue;
            }
            seen.push(item.file);
            const blind = !sighted && item.file.images.length > 0;
            const state = blind ? "blind" : sent?.left.has(item.file.name) ? "left" : fits(item) ? "used" : "full";
            if (state === "used") {
                spend(item);
            }
            carried.push({ seq, item, state });
        }
    }
    return carried;
}
export function earlierFiles(carried: readonly Carried[]): EarlierFiles {
    const turns = new Map<number, readonly Attachment[]>();
    for (const { seq, item, state } of carried) {
        if (state === "used") {
            turns.set(seq, [...(turns.get(seq) ?? []), item.file]);
        }
    }
    return [...turns].map(([seq, files]) => ({ seq, files }));
}
