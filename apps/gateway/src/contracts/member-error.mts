import { labels } from "../locale/zh.mts";

type MemberError =
    | "invalid_email"
    | "unknown_member"
    | "period_active"
    | "invalid_member_name"
    | "member_exists"
    | "key_expired"
    | "invalid_policy"
    | "invalid_limits"
    | "not_reviewable"
    | "invalid_usage"
    | "allowance_in_use"
    | "period_expired";
export function memberError(code: MemberError) {
    return Object.assign(new Error(labels[code]), { code });
}
