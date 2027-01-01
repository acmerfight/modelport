import { useStore } from "zustand";
import { Chat } from "../components/chat.tsx";
import { balanceView, planRequest } from "../view-models/balance.ts";
import { chatView, type Chat as Model } from "../view-models/chat.ts";
import type { Profile } from "../view-models/session.ts";
import { threadView } from "../view-models/threads.ts";

type Props = { readonly label: string; readonly model: Model; readonly profile: Profile };
export function ChatView({ model, profile, label }: Props) {
    const state = useStore(model.state);
    const models = useStore(model.models.state);
    const balance = useStore(model.balance.state);
    const list = useStore(model.threads.state);
    const usage = balanceView(balance, model.balance.reload);
    const data = chatView(model, state, models, usage, list.names);
    const threads = threadView(list, data.running, data.removed, data.unread);
    return (
        <Chat
            label={label}
            planRequest={planRequest(label, usage)}
            data={data}
            threads={threads}
            profile={profile}
            actions={{
                ...model,
                find: model.threads.find,
            }}
        />
    );
}
