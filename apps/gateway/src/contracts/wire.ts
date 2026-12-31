export function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

export type RawUsage = {
    readonly input_tokens?: number;
    readonly output_tokens?: number;
    readonly total_tokens?: number;
    readonly input_tokens_details?: {
        readonly cached_tokens?: number;
        readonly cache_write_tokens?: number;
        readonly cache_write_tokens_details?: { readonly ttl_30m_tokens?: number; readonly ttl_12h_tokens?: number };
    };
    readonly output_tokens_details?: { readonly image_tokens?: number; readonly reasoning_tokens?: number };
};

// Only request construction and response normalization can modify wire fields.
export type Draft<T> = T extends readonly unknown[]
    ? T
    : T extends object
      ? { -readonly [K in keyof T]: Draft<T[K]> }
      : T;
export type Model = {
    readonly id: string;
    readonly created?: number;
    readonly name?: string;
    readonly sampling?: Readonly<Record<string, boolean>>;
    readonly levels?: readonly string[];
    readonly input?: readonly string[];
    readonly effort?: string | undefined;
    readonly contextWindow?: number | undefined;
    readonly lite?: boolean;
    readonly verbosity?: boolean;
    readonly oauth?: boolean;
    readonly reasoningEfforts?: Readonly<Record<string, string>> | false;
};
export type CatalogEntry = {
    readonly slug: string;
    readonly visibility: string;
    readonly display_name?: string;
    readonly default_reasoning_level?: string;
    readonly input_modalities?: readonly string[];
    readonly supported_reasoning_levels?: readonly { readonly effort: string }[];
    readonly context_window?: number;
    readonly use_responses_lite?: boolean;
    readonly support_verbosity?: boolean;
};
export type Models = readonly Model[] & { readonly catalog?: readonly CatalogEntry[] };
export type Tool = {
    readonly type: string;
    readonly name?: string;
    readonly description?: string | undefined;
    readonly parameters?: unknown;
    readonly strict?: boolean;
    readonly tools?: readonly Tool[];
    readonly function?: {
        readonly name: string;
        readonly strict?: boolean;
        readonly arguments?: string;
        readonly parameters?: unknown;
        readonly description?: string;
    };
    readonly input_schema?: unknown;
    readonly [key: string]: unknown;
};
export type Part = {
    readonly type: string;
    readonly text?: string;
    readonly refusal?: string;
    readonly image_url?: string | { readonly url: string; readonly detail?: string };
    readonly detail?: string;
    readonly file_id?: string;
    readonly [key: string]: unknown;
};
export type Item = {
    readonly type: string;
    readonly encrypted_content?: string;
    readonly id?: string;
    readonly role?: string | undefined;
    readonly call_id?: string;
    readonly name?: string;
    readonly arguments?: string;
    readonly input?: unknown;
    readonly content?: readonly Part[];
    readonly tools?: readonly Tool[];
    readonly output?: unknown;
    readonly usage?: ImageUsage;
    readonly result?: string;
    readonly status?: string;
    readonly [key: string]: unknown;
};
type Choice =
    | string
    | {
          readonly type: string;
          readonly name?: string | undefined;
          readonly function?: { readonly name: string };
          readonly disable_parallel_tool_use?: boolean;
      };
export type Body = RequestFields & { readonly input?: string | readonly InputItem[] };
export type InputItem = {
    readonly type?: string;
    readonly execution?: string;
    readonly namespace?: string;
    readonly role?: string | undefined;
    readonly content?: string | readonly Part[] | undefined;
    readonly tools?: readonly Tool[];
    readonly call_id?: string;
    readonly name?: string;
    readonly id?: string;
    readonly arguments?: string;
    readonly output?: unknown;
    readonly [key: string]: unknown;
};
type RequestFields = {
    readonly model: string;
    readonly tools?: readonly Tool[];
    readonly instructions?: string;
    readonly tool_choice?: Choice;
    readonly include?: readonly string[];
    readonly reasoning?: { readonly effort?: string | undefined; readonly context?: string; readonly summary?: string };
    readonly text?: {
        readonly verbosity?: string;
        readonly format?: {
            readonly type: string;
            readonly name?: string;
            readonly strict?: boolean;
            readonly schema?: unknown;
            readonly [k: string]: unknown;
        };
    };
    readonly prompt?: string;
    readonly max_output_tokens?: number | undefined;
    readonly messages?: readonly { readonly role: string; readonly content: unknown }[];
    readonly modalities?: readonly string[];
    readonly reasoning_effort?: string;
    readonly verbosity?: string;
    readonly max_completion_tokens?: number;
    readonly logprobs?: boolean;
    readonly n?: number;
    readonly stop?: unknown;
    readonly conversation?: unknown;
    readonly background?: boolean;
    readonly response_format?: {
        readonly type: string;
        readonly name?: string;
        readonly strict?: boolean;
        readonly schema?: unknown;
        readonly json_schema?: { readonly name: string };
    };
    readonly thinking?: { readonly type: string };
    readonly system?: unknown;
    readonly output_config?: { readonly effort?: string };
    readonly parallel_tool_calls?: boolean;
    readonly stream?: boolean;
    readonly store?: boolean;
    readonly prompt_cache_key?: string;
    readonly client_metadata?: Readonly<Record<string, string>>;
    readonly metadata?: { readonly user_id?: string };
    readonly safety_identifier?: string;
    readonly user?: string;
    readonly previous_response_id?: string;
    readonly temperature?: number;
    readonly top_p?: number;
    readonly truncation?: string;
    readonly stream_options?: { readonly include_usage?: boolean };
    readonly max_tokens?: number;
    readonly [k: string]: unknown;
};
export type Upstream = {
    readonly headers: Readonly<Record<string, string>> & { readonly "x-codex-turn-metadata": string };
    readonly body: RequestFields & {
        readonly service_tier?: never;
        readonly input: readonly InputItem[];
        readonly client_metadata: Readonly<Record<string, string>> & {
            readonly session_id: string;
            readonly thread_id: string;
            readonly turn_id: string;
        };
        readonly prompt_cache_key: string;
    };
    readonly syntheticPrefix?: boolean;
    readonly expectedAccount?: string | undefined;
};
type WireError = { readonly code?: string; readonly param?: string; readonly type?: string };
type ImageUsage = { readonly input_tokens?: number; readonly output_tokens?: number; readonly total_tokens?: number };
export type Base = { readonly id: string; readonly model: string; readonly created: number };
export type ResponseData = {
    readonly id?: string;
    readonly status?: string;
    readonly output: readonly Item[];
    readonly tool_usage?: {
        readonly web_search?: { readonly num_requests?: number };
        readonly image_generation?: ImageUsage;
        readonly image_gen?: ImageUsage;
    };
    readonly model?: string;
    readonly usage?: RawUsage | null | undefined;
    readonly error?: WireError | null;
    readonly store?: boolean;
    readonly previous_response_id?: string;
    readonly created_at?: number;
    readonly incomplete_details?: { readonly reason?: string };
    readonly [k: string]: unknown;
};
export type ProviderEvent = {
    readonly type: string;
    readonly partial_image_b64?: string;
    readonly choices?: readonly { readonly delta?: { readonly content?: string }; readonly finish_reason?: string }[];
    readonly item?: Item;
    readonly response?: ResponseData;
    readonly code?: string;
    readonly error?: WireError;
    readonly usage?: ResponseData["usage"];
    readonly arguments?: string;
    readonly content_index?: number;
    readonly output_index?: number;
    readonly item_id?: string;
    readonly delta?: string;
    readonly [k: string]: unknown;
};
export type Send = (
    request: Upstream,
    signal: AbortSignal,
    touch: () => void,
    onHeaders: (headers: Headers) => void,
) => Promise<AsyncIterable<ProviderEvent>> | AsyncIterable<ProviderEvent>;
