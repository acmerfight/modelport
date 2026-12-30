import { ArrowUp, LoaderCircle, Paperclip, Square, X } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { type Attachment, attachments, type Mode, messageLimit, type Turn } from "../shared/contracts/api.ts";
import { zh } from "../shared/locale/zh.ts";
import { accepted, mediaMessage, prepare } from "./media.ts";
import { FileChip, type ImageChoice } from "./messages.tsx";
import { ModelPicker, type useModels } from "./model-picker.tsx";
import { ToolPicker } from "./tool-picker.tsx";

const suggestions = [
    { kind: "write", title: zh.compose, prompt: zh.writePrompt, hint: zh.pasteDraft },
    { kind: "summary", title: zh.summarize, prompt: zh.sumPrompt, hint: zh.pasteSource },
    { kind: "photo", title: zh.readPhoto, prompt: zh.imagePrompt, hint: zh.addPhoto },
    { kind: "inspire", title: zh.inspire, prompt: zh.ideaPrompt, hint: zh.topic },
] as const;

export function useComposer(
    models: ReturnType<typeof useModels>,
    rows: Turn[],
    empty: boolean,
    fail: (value: string) => void,
) {
    const { model } = models;
    const [text, write] = useState("");
    const [intent, chooseIntent] = useState<(typeof suggestions)[number]>();
    const [selection, chooseTool] = useState<Mode | ImageChoice>("auto");
    const [draft, attach] = useState<{ file: Attachment; imageId?: string | undefined }[]>([]),
        [processing, progress] = useState(""),
        [drag, over] = useState(false);
    const files = draft.map((item) => item.file);
    // 从图片进入的工具只在原图仍被选中时生效。用户手动选择的工具独立于附件。
    const tool =
        typeof selection === "string"
            ? selection
            : draft.some((item) => item.imageId === selection.id)
              ? selection.mode
              : "auto";
    const active = useRef<AbortController | null>(null);
    const field = useRef<HTMLTextAreaElement>(null),
        input = useRef<HTMLInputElement>(null);
    const tools = model?.hosted_tools;
    const unavailable =
        (tool === "search" && !tools?.includes("web_search")) ||
        (tool === "image" && !tools?.includes("image_generation"));
    const hasFiles = files.length > 0 || rows.some((t) => t.files?.length);
    const autoTools = tool === "auto" && Boolean(tools?.length);
    const opening =
        autoTools && tools?.includes("web_search") && tools.includes("image_generation") ? zh.prompt : zh.chatHint;
    const question = [intent?.prompt, text.trim()].filter(Boolean).join("\n\n") || (files.length ? zh.fileAsk : "");
    const hasImage = files.some((file) => file.images.length);
    const needsPhoto = intent?.kind === "photo" && !hasImage;
    const fileOnly = files.length > 0 && tool !== "image" && tool !== "search";
    const followUp = rows.at(-1)?.image ? zh.imageFollowUp : zh.followUp;
    const chatHint = files.length ? zh.extra : (intent?.hint ?? (empty ? opening : followUp));
    const hint = { auto: chatHint, chat: chatHint, search: zh.webHint, image: hasImage ? zh.editHint : zh.drawHint }[
        tool
    ];
    const tooLong = question.length > messageLimit;
    const add = useCallback(
        async (items: File[], reference?: ImageChoice) => {
            if (!items.length || active.current) {
                return;
            }
            if (reference && draft.some((item) => item.imageId === reference.id)) {
                chooseTool(reference);
                fail("");
                field.current?.focus();
                return;
            }
            const all = [...draft];
            if (items.length + all.length > 4) {
                fail(zh.fileTooMany);
                return;
            }
            const names = [...draft.map(({ file }) => file.name), ...items.map((file) => file.name)];
            if (new Set(names).size !== names.length) {
                fail(zh.duplicateFile);
                return;
            }
            const c = new AbortController();
            active.current = c;
            fail("");
            progress(zh.reading);
            try {
                for (const f of items) {
                    all.push({ file: await prepare(f, c.signal, progress), imageId: reference?.id });
                }
                c.signal.throwIfAborted();
                if (!attachments.safeParse(all.map((item) => item.file)).success) {
                    fail(zh.fileTooMany);
                    return;
                }
                attach(all);
                if (reference) {
                    chooseTool(reference);
                    chooseIntent(undefined);
                }
            } catch (e) {
                if (!c.signal.aborted) {
                    fail(mediaMessage(e));
                }
            } finally {
                progress("");
                active.current = null;
                field.current?.focus();
            }
        },
        [draft, fail],
    );

    return {
        text,
        write,
        intent,
        chooseIntent,
        chooseTool,
        draft,
        attach,
        processing,
        drag,
        over,
        files,
        tool,
        active,
        field,
        input,
        tools,
        unavailable,
        hasFiles,
        autoTools,
        question,
        hasImage,
        needsPhoto,
        fileOnly,
        hint,
        tooLong,
        add,
        models,
        fail,
    };
}
type Props = {
    state: ReturnType<typeof useComposer>;
    ask: () => Promise<void>;
    pending: boolean;
    empty: boolean;
    busy: boolean;
    locked: boolean;
    ready: boolean;
};
export function Composer({ state, ask, pending, empty, busy, locked, ready }: Props) {
    const {
        text,
        write,
        intent,
        chooseIntent,
        chooseTool,
        draft,
        attach,
        processing,
        drag,
        over,
        files,
        tool,
        active,
        field,
        input,
        tools,
        unavailable,
        hasFiles,
        autoTools,
        hasImage,
        needsPhoto,
        hint,
        tooLong,
        add,
        models,
        fail,
    } = state;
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
                {!pending && files.length > 0 && (
                    <div className="uploads">
                        {files.map((f) => (
                            <FileChip
                                key={f.name}
                                file={f}
                                remove={() => {
                                    if (!active.current) {
                                        attach(draft.filter((x) => x.file !== f));
                                        fail("");
                                    }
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
                            onClick={() => active.current?.abort()}
                        >
                            <X />
                        </button>
                    </div>
                )}
                {intent && !pending && (
                    <button
                        className="intent"
                        type="button"
                        disabled={locked}
                        aria-label={zh.clearAction + " · " + intent.title}
                        onClick={() => {
                            chooseIntent(undefined);
                            field.current?.focus();
                        }}
                    >
                        <img src={"/" + intent.kind + ".svg"} alt="" width="22" height="22" />
                        <span>{needsPhoto && text.trim() ? zh.addPhoto : intent.prompt}</span>
                        <X />
                    </button>
                )}
                <textarea
                    ref={field}
                    rows={2}
                    aria-label={zh.messageLabel}
                    placeholder={drag ? zh.drop : needsPhoto ? zh.addPhoto : hint}
                    value={text}
                    readOnly={busy || pending}
                    aria-invalid={tooLong}
                    onChange={(e) => write(e.target.value)}
                    onPaste={(e) => {
                        if (e.clipboardData.files.length) {
                            e.preventDefault();
                            void add(Array.from(e.clipboardData.files));
                        }
                    }}
                    onKeyDown={(e) => {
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
                        tool={tool}
                        tools={tools}
                        unavailable={unavailable}
                        locked={locked}
                        hasFiles={hasFiles}
                        onChange={(value) => {
                            chooseTool(value);
                            fail("");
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
                            onClick={() => active.current?.abort("stop")}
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
