import { z } from "zod";
import { type Citation, citation, citationLimit, type Source, sourceGroupLimit } from "../../shared/contracts/api.ts";
import { sourceIdentity } from "../../shared/source.ts";
import { citationText } from "./citation-text.ts";
import { Fault } from "./error.ts";

const annotation = citation.extend({
    type: z.literal("url_citation"),
    title: z
        .string()
        .catch("")
        .transform((t) => t.slice(0, 240)),
});
const interval = z.object({ start_index: z.int().nonnegative(), end_index: z.int().nonnegative() });
const action = z.object({ url: z.unknown().optional(), sources: z.array(z.unknown()).catch([]) });
const address = citation.pick({ url: true });
type Candidate = { readonly source: Source; readonly start: number; readonly end: number };

export function answerBuilder() {
    let raw = "";
    let invalid = 0;
    const located: Candidate[] = [];
    const unplaced: Source[] = [];
    const visited: Source[] = [];
    function append(text: string, annotations: readonly unknown[]) {
        const base = raw.length;
        raw += text;
        if (raw.length > 200000) {
            throw new Fault(502, "incomplete");
        }
        if (!annotations.length) {
            return;
        }
        // 上游索引相对于各自的原始内容块，按 Unicode 码点计数。内部统一用 UTF-16 半开区间。
        const offsets = [base];
        let pos = base;
        for (const char of text) {
            pos += char.length;
            offsets.push(pos);
        }
        for (const row of annotations) {
            const parsed = annotation.safeParse(row);
            if (!parsed.success) {
                invalid++;
                continue;
            }
            const { url, title } = parsed.data;
            const source = { url, title };
            const range = interval.safeParse(row).data;
            const start = range && offsets[range.start_index];
            const end = range && offsets[range.end_index];
            if (start === undefined || end === undefined || start >= end) {
                invalid++;
                unplaced.push(source);
                continue;
            }
            located.push({ source, start, end });
        }
    }
    function visit(rawAction: unknown) {
        const parsed = action.safeParse(rawAction).data;
        if (!parsed) {
            return;
        }
        for (const entry of [{ url: parsed.url }, ...parsed.sources]) {
            const link = address.safeParse(entry).data;
            if (link) {
                visited.push({ url: link.url, title: new URL(link.url).hostname });
            }
        }
    }
    function finish() {
        // 只把有依据的位置映射到清理后的正文，不用搜索结果顺序猜测引用编号。
        const map = new Uint32Array(raw.length + 1);
        let cursor = 0,
            discarded = 0;
        const markers = new Set<number>();
        function advance(until: number) {
            while (cursor <= until) {
                map[cursor] = cursor - discarded;
                cursor++;
            }
        }
        const scanner = citationText((start, end) => {
            advance(start);
            markers.add(start);
            while (cursor <= end) {
                map[cursor] = start - discarded;
                cursor++;
            }
            discarded += end - start;
        });
        const answer = scanner.write(raw) + scanner.finish();
        advance(raw.length);
        const sources: Source[] = [];
        const references: Source[] = [];
        const citations: Citation[] = [];
        const identities = new Map<string, number>();
        const seen = new Set<string>();
        for (const row of located.sort((a, b) => a.start - b.start || a.end - b.end)) {
            const start = map[row.start],
                end = map[row.end];
            if (start === undefined || end === undefined || citations.length >= citationLimit) {
                invalid++;
                continue;
            }
            const id = sourceIdentity(row.source.url);
            let source = identities.get(id);
            if (source === undefined) {
                if (sources.length >= sourceGroupLimit) {
                    invalid++;
                    continue;
                }
                source = sources.length;
                identities.set(id, source);
                sources.push(row.source);
            }
            markers.delete(row.start);
            const key = start + "/" + end + "/" + source;
            if (!seen.has(key)) {
                seen.add(key);
                citations.push({ start, end, source });
            }
        }
        for (const row of [...unplaced, ...visited]) {
            const id = sourceIdentity(row.url);
            if (!identities.has(id)) {
                identities.set(id, -1);
                references.push(row);
                if (references.length === sourceGroupLimit) {
                    break;
                }
            }
        }
        citations.sort((a, b) => a.start - b.start || a.end - b.end || a.source - b.source);
        return { answer, sources, references, citations, invalid, unresolved: markers.size };
    }
    return { append, visit, finish };
}
