import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { uploadFile } from "../../src/cli/media-upload.ts";
import type { Report } from "../../src/http/types.ts";

export type MediaTurn = {
    readonly turn: number;
    readonly kind: string;
    readonly ok: boolean;
    readonly exact: boolean;
    readonly requests: number;
    readonly ms: number;
    readonly frames: number;
    readonly calls: number;
};

export async function mediaAcceptance({
    gw,
    token,
    work,
    rows,
    run,
    stage,
    log,
}: {
    readonly gw: { url: string };
    readonly token: string;
    readonly work: string;
    readonly rows: Report[];
    readonly run: (text: string) => Promise<string | { text: string; ok?: boolean }>;
    readonly stage: (n: number, label: string) => void;
    readonly log: (name: string, t: MediaTurn) => void;
}) {
    const audio = await uploadFile(gw.url, token, "audit-results/media-v2/independent.wav");
    const clip = await uploadFile(gw.url, token, "audit-results/multimodal/clip.mp4");
    writeFileSync(join(work, "test-id.txt"), "CHECK-683014");
    let i = 0;
    for (const [label, question, answer] of [
        [
            "audio",
            audio +
                " Read the transcript. Give the two secret words and the bus departure hour as one digit. Uppercase English only, separated by spaces. No tools.",
            "GREEN APPLE 9",
        ],
        [
            "video",
            clip +
                " Inspect the frames and transcript. Give the three distinct printed codes in chronological order, then the two password words and train departure hour as a digit. Uppercase English, spaces only. No tools.",
            "PN-284 TM-639 JV-417 SILVER MOUNTAIN 7",
        ],
        [
            "visual",
            "What color and shape were shown with the middle distinct code? Give only the English color followed by the shape. No tools.",
            "BLUE SQUARE",
        ],
        [
            "read",
            "Read only test-id.txt in this working directory, using a file reading tool. Reply only with its exact contents.",
            "CHECK-683014",
        ],
        [
            "recall",
            "Recall the bus and train departure hours, in that order. Return two digits separated by one space. No tools.",
            "9 7",
        ],
    ] as const) {
        stage(++i, label);
        const from = rows.length,
            start = Date.now();
        const raw = await run(question + " Return only the requested answer without formatting.");
        const text = (typeof raw === "string" ? raw : raw.text).trim().replace(/\s+/g, " ").toUpperCase();
        const batch = rows.slice(from);
        const entry = {
            turn: i,
            kind: label,
            ok: typeof raw === "string" || raw?.ok !== false,
            exact: text === answer,
            requests: batch.length,
            ms: Date.now() - start,
            frames: Math.max(0, ...batch.map((r) => r.media?.frames ?? 0)),
            calls: batch.reduce((s, r) => s + r.calls, 0),
        };
        log("media", entry);
        console.log("media", JSON.stringify(entry), text === answer ? "" : text.slice(0, 90));
        if (!entry.ok || !entry.exact || !batch.length || batch.some((r) => r.outcome !== "completed")) {
            throw Error("Agent failed at " + label);
        }
    }
}
