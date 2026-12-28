export const labels = Object.freeze({
    unknown_member: "找不到有效的套餐用户",
    period_active: "当前周期尚未结束，不能重复开通",
    invalid_member_name: "请指定 1–64 位用户名，仅含文字、数字、点、下划线或连字符",
    member_exists: "用户名已存在",
    invalid_limits: "月度积分须为正整数，并发数须为 1 到 6 之间的整数，每项只能指定一次",
    allowance_in_use: "月度额度不能低于已用和预留积分之和",
    period_expired: "本期已结束，请在续期时设置额度和并发数",
    usage: "node monthly.mts plan | (issue|set|renew) 用户名 [--points 积分] [--concurrency 并发数] | (status|pending|revoke) 用户名",
    terminalOnly: "请从交互式终端开通，避免凭证写入日志",
    save: "请保存此一次性显示的套餐 Key。",
    revoked: "已撤销",
});
