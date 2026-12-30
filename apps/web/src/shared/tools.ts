import type { Mode, ModelDetails } from "./contracts/api.ts";

export function toolPolicy(tools: ModelDetails["hosted_tools"], mode: Mode, hasFiles: boolean) {
    const search = Boolean(tools?.includes("web_search"));
    const image = Boolean(tools?.includes("image_generation"));
    const unavailable = (mode === "search" && !search) || (mode === "image" && !image);
    // Attachments in this conversation require explicit tool selection.
    const auto = mode === "auto" && !hasFiles;
    return {
        search,
        image,
        unavailable,
        autoTools: mode === "auto" && (search || image),
        useSearch: search && (auto || mode === "search"),
        useImage: image && (auto || mode === "image"),
    } as const;
}
