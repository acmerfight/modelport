import { type Attachment, type Mode, type ModelDetails, messageLimit, type Turn } from "../../shared/contracts/api.ts";
import { zh } from "../../shared/locale/zh.ts";
export const suggestions = [
    { kind: "write", title: zh.compose, prompt: zh.writePrompt, hint: zh.pasteDraft },
    { kind: "summary", title: zh.summarize, prompt: zh.sumPrompt, hint: zh.pasteSource },
    { kind: "photo", title: zh.readPhoto, prompt: zh.imagePrompt, hint: zh.addPhoto },
    { kind: "inspire", title: zh.inspire, prompt: zh.ideaPrompt, hint: zh.topic },
] as const;

export type ImageChoice = { readonly id: string; readonly mode: "chat" | "image" };
export type Draft = {
    readonly text: string;
    readonly draft: readonly { readonly file: Attachment; readonly imageId?: string | undefined }[];
    readonly selection: Mode | ImageChoice;
    readonly intent: (typeof suggestions)[number] | undefined;
};
export function emptyDraft(): Draft {
    return { text: "", draft: [], intent: undefined, selection: "auto" };
}
export function describeDraft(
    { text, draft, selection, intent }: Draft,
    rows: readonly Turn[],
    model: ModelDetails | undefined,
    empty: boolean,
) {
    const files = draft.map((item) => item.file);
    // 从图片进入的工具只在原图仍被选中时生效。用户手动选择的工具独立于附件。
    const tool =
        typeof selection === "string"
            ? selection
            : draft.some((item) => item.imageId === selection.id)
              ? selection.mode
              : "auto";
    const tools = model?.hosted_tools;
    const search = Boolean(tools?.includes("web_search"));
    const image = Boolean(tools?.includes("image_generation"));
    const unavailable = (tool === "search" && !search) || (tool === "image" && !image);
    const hasFiles = files.length > 0 || rows.some((t) => t.files?.length);
    const autoTools = tool === "auto" && Boolean(tools?.length);
    const opening = autoTools && search && image ? zh.prompt : zh.chatHint;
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

    return {
        text,
        intent,
        files,
        tool,
        tools: { search, image, visible: Boolean(tools?.length || unavailable) },
        unavailable,
        hasFiles,
        autoTools,
        question,
        hasImage,
        needsPhoto,
        hint,
        tooLong,
        sendable: Boolean(
            !unavailable && !tooLong && !needsPhoto && (text.trim() || fileOnly || intent?.kind === "inspire"),
        ),
    };
}
