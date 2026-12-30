import { useStore } from "zustand";
import { Admin } from "../components/admin.tsx";
import { Balance } from "../components/common.tsx";
import { type Admin as AdminModel, adminView } from "../view-models/admin.ts";
import { balanceView, type createBalance } from "../view-models/balance.ts";
import type { Profile } from "../view-models/session.ts";

function MemberBalance({ model }: { readonly model: ReturnType<typeof createBalance> }) {
    return <Balance balance={balanceView(useStore(model.state), model.reload)} />;
}
type Props = {
    readonly name: string;
    readonly model: AdminModel;
    readonly suspended: boolean;
    readonly profile: Profile;
};
export function AdminView({ model, ...props }: Props) {
    const state = useStore(model.state);
    const data = adminView(state);
    const { load, update, create, toggleBalance, toggleKey, verify, link, close } = model;
    function balance(name: string) {
        const item = state.balances.get(name);
        return item ? <MemberBalance model={item} /> : null;
    }
    return (
        <Admin
            {...props}
            data={data}
            actions={{ load, update, create, toggleBalance, toggleKey, verify, link, close }}
            balance={balance}
        />
    );
}
