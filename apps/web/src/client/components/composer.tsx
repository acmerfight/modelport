import { ArrowUp, Clock3, LoaderCircle, Paperclip, Pencil, Square, X } from "lucide-react";

import { type RefObject, useRef } from "react";
import { accepted } from "../../shared/contracts/accepted.ts";
import { zh } from "../../shared/locale/zh.ts";
import type { ChatActions, ChatView } from "../view-models/chat.ts";
import { CarriedFiles, DraftFiles } from "./attachments.tsx";
import { ModelPicker } from "./model-picker.tsx";
import { ToolPicker } from "./tool-picker.tsx";

// 触屏键盘没有 Shift，回车用来换行，发送交给按钮。
const touch = matchMedia("(pointer: coarse)");
type Props = {
    readonly state: ChatView;
    readonly actions: ChatActions;
    readonly add: ChatActions["add"];
    readonly field: RefObject<HTMLTextAreaElement | null>;
    readonly ask: () => Promise<void>;
    readonly pending: boolean;
    readonly empty: boolean;
    readonly busy: boolean;
    readonly locked: boolean;
    readonly ready: boolean;
    readonly drag: boolean;
};
export function Composer({ state, actions, add, field, ask, pending, empty, busy, locked, ready, drag }: Props) {
    const {
        text,
        intent,
        processing,
        staged,
        carried,
        faded,
        tool,
        tools,
        unavailable,
        hasFiles,
        autoTools,
        hasImage,
        needsPhoto,
        hint,
        tooLong,
        models,
        suggestions,
        editing,
        revisingHint,
        queued,
        queueable,
    } = state;
    const { write, chooseIntent, chooseTool } = actions;
    const intentHint = needsPhoto && text.trim() ? zh.addPhoto : (intent?.prompt ?? "");
    const input = useRef<HTMLInputElement>(null);
    return (
        <>
            <form
                className={drag ? "draft drag" : "draft"}
                onSubmit={(e) => {
                    e.preventDefault();
                    void ask();
                }}
            >
                {editing && (
                    <button
                        className="intent"
                        type="button"
                        disabled={locked}
                        aria-label={revisingHint + " · " + zh.keepOriginal}
                        title={zh.keepOriginal}
                        onClick={() => {
                            actions.keepOriginal();
                            field.current?.focus();
                        }}
                    >
                        <Pencil />
                        <span>{revisingHint}</span>
                        <X />
                    </button>
                )}
                {queued && (
                    <button
                        className="intent"
                        type="button"
                        aria-label={zh.queued + " · " + zh.unqueue}
                        title={zh.unqueue}
                        onClick={() => {
                            actions.unqueue();
                            field.current?.focus();
                        }}
                    >
                        <Clock3 />
                        <span>{zh.queued}</span>
                        <X />
                    </button>
                )}
                <CarriedFiles
                    key={`${state.id}/${state.rows.length}`}
                    carried={carried}
                    locked={locked}
                    change={actions.carry}
                />
                {staged.length > 0 && (
                    <DraftFiles
                        uploads={staged}
                        remove={({ file }) => {
                            actions.removeFile(file);
                            field.current?.focus();
                        }}
                    />
                )}
                {processing && (
                    <div role="status" className="working">
                        <LoaderCircle className="spin" />
                        {processing}
                        <button
                            type="button"
                            className="icon"
                            aria-label={zh.stopLoading}
                            onClick={() => actions.cancel()}
                        >
                            <X />
                        </button>
                    </div>
                )}
                {intent && (
                    <button
                        className="intent"
                        type="button"
                        disabled={locked}
                        aria-label={intentHint + " · " + zh.clearAction}
                        onClick={() => {
                            chooseIntent(undefined);
                            field.current?.focus();
                        }}
                    >
                        <img src={"/" + intent.kind + ".svg"} alt="" width="22" height="22" />
                        <span>{intentHint}</span>
                        <X />
                    </button>
                )}
                <textarea
                    ref={field}
                    rows={2}
                    aria-label={zh.messageLabel}
                    placeholder={drag ? zh.drop : needsPhoto ? zh.addPhoto : hint}
                    value={text}
                    readOnly={busy}
                    enterKeyHint={touch.matches ? "enter" : "send"}
                    aria-invalid={tooLong}
                    onChange={(e) => write(e.target.value)}
                    onPaste={(e) => {
                        if (e.clipboardData.files.length) {
                            e.preventDefault();
                            void add(Array.from(e.clipboardData.files));
                            return;
                        }
                        const { value, selectionStart, selectionEnd } = e.currentTarget;
                        const kept = value.length - (selectionEnd - selectionStart);
                        if (actions.paste(e.clipboardData.getData("text/plain"), kept)) {
                            e.preventDefault();
                        }
                    }}
                    onKeyDown={(e) => {
                        if (e.key === "Escape" && !e.nativeEvent.isComposing) {
                            if (pending) {
                                actions.cancel();
                            } else if (editing) {
                                actions.keepOriginal();
                            }
                            return;
                        }
                        const sends = e.ctrlKey || e.metaKey || !(e.shiftKey || touch.matches);
                        if (e.key === "Enter" && sends && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                            e.preventDefault();
                            void ask();
                        }
                    }}
                />
                <div className="toolbar">
                    <input
                        hidden
                        ref={input}
                        type="file"
                        accept={accepted}
                        multiple
                        onChange={(e) => {
                            const items = Array.from(e.currentTarget.files ?? []);
                            e.currentTarget.value = "";
                            void add(items);
                        }}
                    />
                    <button
                        className="attach"
                        type="button"
                        disabled={locked}
                        aria-label={zh.upload}
                        title={zh.formats}
                        onClick={() => input.current?.click()}
                    >
                        <Paperclip />
                        <span>{zh.upload}</span>
                    </button>
                    <ToolPicker
                        autoTools={autoTools}
                        tool={tool}
                        tools={tools}
                        unavailable={unavailable}
                        locked={locked}
                        hasFiles={hasFiles}
                        onChange={(value) => {
                            chooseTool(value);
                            field.current?.focus();
                        }}
                    />
                    <ModelPicker state={models} locked={locked} />
                    {queueable && (
                        <button type="submit" className="send" aria-label={zh.queue} title={zh.queue}>
                            <ArrowUp />
                        </button>
                    )}
                    {pending ? (
                        <button
                            type="button"
                            className={queueable ? "send halt" : "send"}
                            aria-label={zh.stop}
                            title={zh.stop}
                            onClick={() => {
                                actions.cancel();
                                // 按钮随后换成发送，键盘焦点要有去处。触屏不弹出键盘。
                                if (!touch.matches) {
                                    field.current?.focus();
                                }
                            }}
                        >
                            <Square fill="currentColor" />
                        </button>
                    ) : (
                        <button type="submit" className="send" aria-label={zh.send} title={zh.send} disabled={!ready}>
                            <ArrowUp />
                        </button>
                    )}
                </div>
            </form>
            {!pending && tool === "search" && <small className="fileHint">{zh.searchWarning}</small>}
            {hasFiles && !pending && (
                <small className="fileHint">
                    {faded ? zh.fileFollowUp : zh.fileHint}
                    {autoTools && zh.privateHint}
                </small>
            )}
            {empty && (
                <div className="ideas">
                    {suggestions.map((option) => (
                        <button
                            type="button"
                            disabled={locked}
                            key={option.kind}
                            title={option.prompt}
                            aria-pressed={intent === option}
                            onClick={() => {
                                const next = intent === option ? undefined : option;
                                chooseIntent(next);
                                if (next?.kind === "photo" && !hasImage) {
                                    input.current?.click();
                                } else {
                                    field.current?.focus();
                                }
                            }}
                        >
                            <img src={"/" + option.kind + ".svg"} alt="" width="28" height="28" />
                            {option.title}
                        </button>
                    ))}
                </div>
            )}
        </>
    );
}
