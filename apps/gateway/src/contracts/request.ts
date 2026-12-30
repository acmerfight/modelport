import { randomUUID } from "node:crypto";
import type { Draft, InputItem, Tool, Upstream } from "./wire.ts";

export type RequestOptions = {
    readonly id?: string | undefined;
    readonly tools?: readonly Tool[];
    readonly instructions?: string | undefined;
    readonly input?: readonly InputItem[];
    readonly effort?: string | undefined;
};

export const client = "modelport";
const installation = randomUUID();
export function requestFor(
    prompt: string,
    model = "gpt-6-astra",
    { id = randomUUID(), tools = [], instructions, input, effort = "low" }: RequestOptions = {},
): Draft<Upstream> {
    const session = id,
        thread = session,
        turn = randomUUID(),
        win = thread + ":0";
    const metadata = JSON.stringify({
        installation_id: installation,
        session_id: session,
        thread_id: thread,
        agent_name: client,
        turn_id: turn,
        window_id: win,
        window_number: 0,
        context_window_id: randomUUID(),
        request_kind: "responses",
        root_turn_id: turn,
        // Tool permissions are enforced by the caller. Do not invent sandbox or approval settings.
        turn_started_at_unix_ms: Date.now(),
    });
    const headers = {
        "user-agent": client + "/1.0",
        originator: client,
        accept: "text/event-stream",
        "content-type": "application/json",
        "content-encoding": "zstd",
        "session-id": session,
        "thread-id": thread,
        "x-client-request-id": randomUUID(),
        "x-codex-turn-metadata": metadata,
        "x-codex-window-id": win,
        "x-openai-internal-codex-responses-lite": "true",
    };
    const message = (role: string, text: string) => ({
        type: "message",
        id: randomUUID(),
        role,
        content: [{ type: "input_text", text }],
    });
    const body: Upstream["body"] = {
        model,
        input: input ?? [
            { type: "additional_tools", id: randomUUID(), role: "developer", tools },
            message(
                "developer",
                instructions ??
                    (tools.length
                        ? "Use the available functions as needed."
                        : "You are a helpful assistant. This standalone client supports text only, with no tools."),
            ),
            message(
                "user",
                "<environment_context>\n  <cwd>" +
                    process.cwd() +
                    "</cwd>\n  <shell>" +
                    (process.env["SHELL"] || "unknown").split("/").pop() +
                    "</shell>\n</environment_context>",
            ),
            message("user", prompt),
        ],
        tool_choice: "auto",
        parallel_tool_calls: false,
        reasoning: { effort, context: "all_turns" },
        store: false,
        stream: true,
        include: ["reasoning.encrypted_content"],
        prompt_cache_key: thread,
        text: { verbosity: "low" },
        client_metadata: {
            "x-codex-window-id": win,
            thread_id: thread,
            turn_id: turn,
            root_turn_id: turn,
            "x-codex-turn-metadata": metadata,
            session_id: session,
            "x-codex-installation-id": installation,
        },
    };
    return { headers, body };
}
