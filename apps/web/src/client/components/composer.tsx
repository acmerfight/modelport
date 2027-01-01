import { ArrowUp, LoaderCircle, Paperclip, Pencil, Square, X } from "lucide-react";

import { type RefObject, useRef, useState } from "react";
import { accepted } from "../../shared/contracts/accepted.ts";
import { zh } from "../../shared/locale/zh.ts";
import type { ChatActions, ChatView } from "../view-models/chat.ts";
import { FileChip } from "./messages.tsx";
import { ModelPicker } from "./model-picker.tsx";
import { ToolPicker } from "./tool-picker.tsx";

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
};
export function Composer({ state, actions, add, field, ask, pending, empty, busy, locked, ready }: Props) {
    const {
        text,
        intent,
        processing,
        files,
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
    } = state;
    const { write, chooseIntent, chooseTool } = actions;
    const intentHint = needsPhoto && text.trim() ? zh.addPhoto : (intent?.prompt ?? "");
    const [drag, over] = useState(false);
    const input = useRef<HTMLInputElement>(null);
    return (
        <>
            <form
                className={drag ? "draft drag" : "draft"}
                onDragOver={(e) => {
                    e.preventDefault();
                    over(true);
                }}
                onDragLeave={() => over(false)}
                onDrop={(e) => {
                    e.preventDefault();
                    over(false);
                    void add(Array.from(e.dataTransfer.files));
                }}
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
                {files.length > 0 && (
                    <div className="uploads">
                        {files.map((f) => (
                            <FileChip
                                key={f.name}
                                file={f}
                                remove={() => {
                                    actions.removeFile(f);
                                }}
                            />
                        ))}
                    </div>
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
                    aria-invalid={tooLong}
                    onChange={(e) => write(e.target.value)}
                    onPaste={(e) => {
                        if (e.clipboardData.files.length) {
                            e.preventDefault();
                            void add(Array.from(e.clipboardData.files));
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
                        if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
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
                    {pending ? (
                        <button
                            type="button"
                            className="send"
                            aria-label={zh.stop}
                            title={zh.stop}
                            onClick={() => actions.cancel()}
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
                    {files.length ? `${files.length} ${zh.draftFiles} · ${zh.fileHint}` : zh.fileFollowUp}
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
