import { useStore } from "zustand";
import { Chat } from "../components/chat.tsx";
import { balanceView } from "../view-models/balance.ts";
import { chatView, type Chat as Model } from "../view-models/chat.ts";
import type { Profile } from "../view-models/session.ts";
import { threadView } from "../view-models/threads.ts";

type Props = { readonly label: string; readonly model: Model; readonly profile: Profile };
export function ChatView({ model, profile, label }: Props) {
    const state = useStore(model.state);
    const models = useStore(model.models.state);
    const balance = useStore(model.balance.state);
    const threads = threadView(useStore(model.threads.state));
    const data = chatView(model, state, models, balanceView(balance, model.balance.reload));
    const { open, ask, add, cancel, write, chooseTool, chooseIntent, image, newChat, removeFile } = model;
    return (
        <Chat
            label={label}
            data={data}
            threads={threads}
            profile={profile}
            actions={{
                open,
                ask,
                add,
                cancel,
                write,
                chooseTool,
                chooseIntent,
                image,
                newChat,
                removeFile,
                find: model.threads.find,
                afterSave: model.models.afterSave,
            }}
        />
    );
}
