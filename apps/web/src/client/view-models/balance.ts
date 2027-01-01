import { createStore } from "zustand/vanilla";
import { type Usage, usage } from "../../shared/contracts/api.ts";
import { zh } from "../../shared/locale/zh.ts";
import { notice, read } from "../services/api.ts";

import { type Query, snapshot } from "./state.ts";

type Balance =
    | Query<Usage>
    | { readonly kind: "refreshing"; readonly value: Usage }
    | { readonly kind: "stale"; readonly value: Usage; readonly message: string };

function failed(state: Balance, message: string): Balance {
    // 刷新失败不能让已知用尽或过期的套餐恢复发送。
    return "value" in state && state.value.status !== "active"
        ? { kind: "stale", message, value: state.value }
        : { kind: "failed", message };
}
export function balanceView(state: Balance, reload: () => void) {
    const info = "value" in state ? state.value : undefined;
    const error = "message" in state ? state.message : "";
    const busy = state.kind === "loading" || state.kind === "refreshing";
    const available = info?.status === "active" && info.reserved_points > 0 ? info.available_points : undefined;
    const label = available === undefined ? zh.balance : zh.available;
    return {
        info,
        busy,
        error,
        available,
        label,
        inactive: info && info.status !== "active" ? zh[info.status] : "",
        reload,
    };
}
const points = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 6 });
// 套餐只能由管理员更新。给出可以直接转发的说明，省去来回询问。
export function planRequest(account: string, { info, inactive }: BalanceView) {
    return info
        ? zh.planRequest(
              account,
              inactive,
              points.format(info.used_points) + " / " + points.format(info.included_points),
              new Date(info.expires_at).toLocaleDateString("zh-CN"),
          )
        : "";
}
export type BalanceView = ReturnType<typeof balanceView>;
export function createBalance(name: string, path: string) {
    const state = createStore<Balance>(() => ({ kind: "loading" }));
    let current: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function stop() {
        clearTimeout(timer);
        current?.abort();
    }
    async function load() {
        stop();
        const c = new AbortController();
        current = c;
        state.setState(
            (old) => ("value" in old ? { kind: "refreshing", value: old.value } : { kind: "loading" }),
            true,
        );
        try {
            const info = await read(name, path, usage, c.signal);
            if (!c.signal.aborted) {
                // 重连时网关可能仍在结算，只有尚在预留的额度需要继续核对。
                if (info.status === "active" && info.reserved_points > 0) {
                    timer = setTimeout(() => void load(), 3500);
                }
                state.setState({ kind: "ready", value: info }, true);
            }
        } catch (error) {
            if (!c.signal.aborted) {
                state.setState((old) => failed(old, notice(error)), true);
            }
        }
    }
    return { state: snapshot(state), reload: () => void load(), stop };
}
