import { z } from "zod";

const drafts = z.record(z.string(), z.string());

// 只在当前标签页保存文字。附件可能含私人内容，不写入浏览器存储。
export function draftStorage(account: string) {
    const key = "modelport.drafts." + account;
    return {
        read(): ReadonlyMap<string, string> {
            try {
                return new Map(Object.entries(drafts.parse(JSON.parse(sessionStorage.getItem(key) ?? "{}"))));
            } catch {
                return new Map();
            }
        },
        write(texts: ReadonlyMap<string, string>) {
            try {
                if (texts.size) {
                    sessionStorage.setItem(key, JSON.stringify(Object.fromEntries(texts)));
                } else {
                    sessionStorage.removeItem(key);
                }
            } catch {
                // 禁用本地存储时，草稿仍保留在当前页面。
            }
        },
    };
}
