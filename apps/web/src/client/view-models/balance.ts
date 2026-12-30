import { createStore } from "zustand/vanilla";
import { type Usage, usage } from "../../shared/contracts/api.ts";
import { zh } from "../../shared/locale/zh.ts";
import { notice, read } from "../services/api.ts";

type Balance = {
    readonly info: Usage | undefined;
    readonly error: string;
    readonly busy: boolean;
};
export function balanceView(state: Balance, reload: () => void) {
    const { info } = state;
    const available = info?.status === "active" && info.reserved_points > 0 ? info.available_points : undefined;
    const label = available === undefined ? zh.balance : zh.available;
    return { ...state, available, label, inactive: info && info.status !== "active" ? zh[info.status] : "", reload };
}
export type BalanceView = ReturnType<typeof balanceView>;
export function createBalance(name: string, path: string) {
    const state = createStore<Balance>(() => ({ info: undefined, error: "", busy: true }));
    let current: AbortController | undefined;
    function stop() {
        current?.abort();
    }
    async function load() {
        stop();
        const c = new AbortController();
        current = c;
        state.setState({ error: "", busy: true });
        try {
            const info = await read(name, path, usage, c.signal);
            if (!c.signal.aborted) {
                state.setState({ busy: false, info });
            }
        } catch (error) {
            if (!c.signal.aborted) {
                // 刷新失败不能让已知用尽或过期的套餐恢复发送。
                state.setState(({ info }) => ({
                    info: info?.status === "active" ? undefined : info,
                    busy: false,
                    error: notice(error),
                }));
            }
        }
    }
    return { state, reload: () => void load(), stop };
}
