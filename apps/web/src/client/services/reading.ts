import { z } from "zod";

// 读到第几轮，以及这一轮的开头已滚出屏幕多少。按轮次记录，窗口变宽或变窄后仍能对上。
const place = z.object({ seq: z.int().min(0), offset: z.number() });
const places = z.record(z.string(), place);
export type ReadingPlace = Readonly<z.infer<typeof place>>;

// 只在当前标签页保存位置，不含对话内容。
export function readingPlaces(account: string) {
    const key = "modelport.reading." + account;
    const kept = new Map<string, ReadingPlace>();
    try {
        for (const [id, value] of Object.entries(places.parse(JSON.parse(sessionStorage.getItem(key) ?? "{}")))) {
            kept.set(id, value);
        }
    } catch {
        // 内容损坏或禁用本地存储时，从最新一条开始读。
    }
    return {
        read: (id: string) => kept.get(id),
        // 停在末尾时不记录，下次直接看到最新内容。
        write(id: string, value: ReadingPlace | undefined) {
            if (value) {
                kept.set(id, value);
            } else {
                kept.delete(id);
            }
        },
        // 滚动时只改内存，离开页面才写入浏览器。
        save() {
            try {
                sessionStorage.setItem(key, JSON.stringify(Object.fromEntries(kept)));
            } catch {
                // 保存失败不影响离开页面。
            }
        },
        clear() {
            kept.clear();
            try {
                sessionStorage.removeItem(key);
            } catch {
                // 禁用本地存储时没有可清除的内容。
            }
        },
    };
}
