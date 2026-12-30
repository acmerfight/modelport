import type { Edit, KeyStatus, Member } from "../../shared/contracts/api.ts";
import { zh } from "../../shared/locale/zh.ts";

export type MemberAction = "toggleAccess" | "resetPassword" | "issueKey" | "revokeKey";

export function accessView(user: Member) {
    const { access } = user;
    const active = access === "active";
    const pending = access === "enabling" || access === "disabling";
    return {
        active,
        pending,
        status: pending ? zh.pendingAccess : active ? zh.enabled : zh.disabled,
        accessLabel: pending ? zh.retryDisable : active ? zh.disable : zh.enable,
        disabling: access !== "disabled",
        delayed: access === "disabling" && user.retries >= 3,
        progress: access === "enabling" ? zh.manualDisable : access === "disabling" ? zh.autoDisable : "",
    };
}
export function memberChange(user: Member, operation: MemberAction, status: KeyStatus | undefined): Edit | undefined {
    if (operation === "toggleAccess") {
        return { active: user.access === "disabled" };
    }
    if (user.access !== "active") {
        return undefined;
    }
    if (operation === "resetPassword") {
        return { reset: true };
    }
    if (!status) {
        return undefined;
    }
    const { api: issued, keyVersion } = status;
    if (operation === "revokeKey") {
        return issued ? { api: "revoke", keyVersion } : undefined;
    }
    return { api: issued ? "rotate" : "issue", keyVersion };
}
export function confirmation(email: string, patch: Edit) {
    const [action, description, result] =
        "active" in patch
            ? patch.active
                ? [zh.enable, zh.confirmEnable, zh.accountEnabled]
                : [zh.disable, zh.confirmDisable, zh.accountDisabled]
            : "reset" in patch
              ? [zh.reset, zh.confirmChange, zh.passwordUpdated]
              : patch.api === "issue"
                ? [zh.apiIssue, zh.apiIssueHint, zh.keyIssued]
                : patch.api === "rotate"
                  ? [zh.apiNew, zh.apiNewHint, zh.keyUpdated]
                  : [zh.apiOff, zh.apiRevokeHint, zh.revoked];
    return {
        result,
        title: action + " · " + email,
        detail: description,
        action,
        destructive: !("active" in patch && patch.active) && !("api" in patch && patch.api === "issue"),
    };
}
