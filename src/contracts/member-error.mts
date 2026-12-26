import { labels } from "../locale/zh.mts";

type MemberError = "unknown_member" | "period_active" | "invalid_member_name" | "member_exists";
export function memberError(code: MemberError) {
    return Object.assign(new Error(labels[code]), { code });
}
