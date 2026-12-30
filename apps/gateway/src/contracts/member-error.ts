import { labels } from "../locale/zh.ts";
import { GatewayError } from "./error.ts";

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
    return new GatewayError(code, labels[code]);
}
