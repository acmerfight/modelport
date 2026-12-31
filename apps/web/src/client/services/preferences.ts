import { type Preference, preference } from "../../shared/contracts/api.ts";

export function preferenceDrafts(account: string) {
    const key = "modelport.preferences." + account;
    return {
        read() {
            try {
                return preference
                    .optional()
                    .catch(undefined)
                    .array()
                    .max(128)
                    .parse(JSON.parse(sessionStorage.getItem(key) ?? "[]"))
                    .filter((item) => item !== undefined);
            } catch {
                return [];
            }
        },
        write(changes: readonly Preference[]) {
            try {
                if (changes.length) {
                    sessionStorage.setItem(key, JSON.stringify(changes));
                } else {
                    sessionStorage.removeItem(key);
                }
            } catch {
                // 禁用本地存储时仍可在当前页面保存到服务端。
            }
        },
    };
}
