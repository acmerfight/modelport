export type Action =
    | { readonly type: "web_search"; readonly query: string }
    | { readonly type: "image_generation"; readonly prompt: string; readonly image?: string };

export type ToolClient = (
    base: string,
    key: string,
    model: string,
) => (action: Action, signal: AbortSignal, requestId?: string) => Promise<string>;
