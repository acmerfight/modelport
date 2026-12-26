"""Offline analysis. Pass OMP and Claude folders, three acceptance folders, or the full GUI comparison."""

import csv
import json
import os
import pathlib
import sys
from collections import Counter

Path = pathlib.Path
model = "gpt-6.3-astra"
# With two more arguments reconcile a local GUI run and preserve baseline outputs.
routed = len(sys.argv) == 9
pair = len(sys.argv) == 3
group = len(sys.argv) == 4
acceptance = ["OpenCode", "Copilot", "OpenClaw"]


def lines(path):
    return [json.loads(s) for s in Path(path).read_text().splitlines() if s]


def gui_data(script, rollout):
    tasks = json.loads(Path(script).read_text())
    records = lines(rollout)
    current = None
    turns = []
    requests = []
    events = Counter()
    for x in records:
        p = x["payload"]
        t = p.get("type")
        if x["type"] == "session_meta":
            assert p["model_provider"] == ("local_responses" if routed else "openai")
        if t == "task_started":
            current = {
                "turn": len(turns) + 1,
                "ok": False,
                "requests": 0,
                "calls": 0,
                "errors": 0,
            }
        if x["type"] == "compacted" or t == "context_compacted":
            events["compaction"] += 1
            if current:
                current["compacted"] = True
                if current["requests"]:
                    requests[-1]["kind"] = "compact"
        if not current:
            continue
        if x["type"] == "turn_context":
            assert p["model"] == model and p["effort"] == "low"
            current["low"] = True
        if x["type"] == "response_item" and t in ["function_call", "custom_tool_call"]:
            current["calls"] += 1
        if t in ["error", "turn_aborted", "stream_error"]:
            current["errors"] += 1
        if x["type"] == "token_usage_record":
            assert p["model"] == model
            current["requests"] += 1
            u = p["usage"]
            requests.append(
                {
                    "turn": current["turn"],
                    "outcome": "completed",
                    "model": p["model"],
                    "effort": "low",
                    "usage": {
                        "input": u["input_tokens"],
                        "cached": u["cached_input_tokens"],
                        "output": u["output_tokens"],
                    },
                }
            )
        if t == "task_complete":
            assert current["low"] and current["requests"]
            # The desktop host delivered /compact as an extra user message.
            raw = current["turn"]
            n = raw if routed else raw - (raw > 26)
            task = tasks[n - 1]
            answer = " ".join((p.get("last_agent_message") or "").split())
            command = not routed and raw == 26
            current.update(
                kind="summary_command" if command else task["kind"],
                ok=True,
                exact=None if command else answer == task["expected"],
                ms=p["duration_ms"],
                chars=len(answer),
                largest=p["duration_ms"] - (p.get("time_to_first_token_ms") or 0)
                if p.get("time_to_first_token_ms") is not None
                else None,
            )
            turns.append(current)
            current = None
    for r in requests:
        raw = r["turn"]
        r["turn"] = raw if routed else (0 if raw == 26 else raw - (raw > 26))
        r.setdefault("kind", turns[raw - 1]["kind"])
    for r in turns:
        raw = r["turn"]
        r["turn"] = raw if routed else (0 if raw == 26 else raw - (raw > 26))
    if routed:
        matches = [r for r in lines(sys.argv[7]) if r.get("session") == sys.argv[8]]
        assert len(matches) == len(requests), (len(matches), len(requests))
        for r, actual in zip(requests, matches, strict=True):
            assert actual["client"] == "codex"
            for key in ("input", "cached", "output"):
                assert actual["usage"][key] == r["usage"][key], (r["turn"], key)
            r.update(actual)
        print("GUI matched requests", len(matches))
    print("GUI native compactions", events["compaction"])
    return turns, requests


def rate(rows):
    u = [r["usage"] for r in rows if (r.get("usage") or {}).get("cached") is not None]
    c = sum(x["cached"] for x in u)
    i = sum(x["input"] for x in u)
    return [c, i, round(100 * c / i, 3) if i else None]


dest = Path("audit-results/retest" if routed else "audit-results")
if pair:
    dest /= "omp-claude"
if group:
    dest /= os.getenv("ACCEPTANCE_DEST", "agent-baseline")
dest.mkdir(exist_ok=True, parents=True)
all_turns = []
all_requests = []
summary = {}
for name, folder in zip(
    acceptance
    if group
    else ["OMP", "Claude-Code"]
    if pair
    else ["DSH", "Pi", "CLI", "Desktop-WS", "GUI-proxy" if routed else "GUI-direct"],
    sys.argv[1:6],
):
    direct = name.startswith("GUI-")
    if direct:
        turns, requests = gui_data(folder, sys.argv[6])
    else:
        turns = lines(Path(folder) / "turns.jsonl")
        requests = lines(Path(folder) / "requests.jsonl")
    assert all(
        r["model"] == model
        and r["effort"] == "low"
        and (r.get("returned") or model) == model
        for r in requests
    )
    regular = [x for x in turns if x["turn"]]
    assert [x["turn"] for x in regular] == list(range(1, 1 + len(regular)))
    if len(regular) == 50:
        assert sum(t["requests"] for t in turns) == len(requests)
    good = [r for r in requests if r["outcome"] == "completed"]
    focus = [r for r in requests if r["turn"]]
    boundary = (
        next((t["turn"] for t in regular if t.get("compacted")), None) if direct else 26
    )
    at_boundary = [r for r in good if r["turn"] == boundary]
    if not direct:
        for r in at_boundary[:-1]:
            r["kind"] = "compact"
    info = {
        "turns": len(regular),
        "completed": sum(t["ok"] for t in regular),
        "exact": sum(t["exact"] for t in regular),
        "requests": len(requests),
        "outcomes": dict(Counter(r["outcome"] for r in requests)),
        "cache": rate(focus),
        "all_usage": rate(requests),
        "uncached_calls": sum(r["usage"]["cached"] == 0 for r in good),
        "output": sum(r["usage"]["output"] for r in good),
        "before": rate([r for r in focus if (not boundary or r["turn"] < boundary)]),
        "after": rate([r for r in focus if (boundary and r["turn"] > boundary)]),
        "compaction_round": boundary,
        "post_compaction_first": rate(at_boundary[1:2] if direct else at_boundary[-1:]),
        "tool_turns": sum(t["kind"] == "read" and t["exact"] for t in regular),
        "tool_calls": sum(r.get("calls", 0) for r in (turns if direct else requests)),
        "errors": sum(t.get("errors", 0) for t in turns),
        "long": [
            (t["turn"], t["largest"], t["ms"], t["exact"], t["chars"])
            for t in turns
            if t["kind"] == "long"
        ],
        "max_gap_ms": max((r.get("maxGap", 0) for r in requests), default=0)
        if not direct
        else None,
    }
    summary[name] = info
    print(name, json.dumps(info))
    for t in turns:
        rows = [r for r in requests if r["turn"] == t["turn"]]
        c, i, f = rate(rows)
        all_turns.append(
            [
                name,
                t["turn"] or "extra",
                t["kind"],
                t["ok"],
                t["exact"],
                len(rows),
                i,
                c,
                f,
                t["ms"],
                t["largest"] if not direct else None,
                t["largest"] if direct else None,
                t["chars"],
                t.get("calls", sum(r.get("calls", 0) for r in rows)),
            ]
        )
    for index, r in enumerate(requests, 1):
        u = r.get("usage") or {}
        all_requests.append(
            [
                name,
                index,
                r["turn"] or "extra",
                r["kind"],
                r["model"],
                r["effort"],
                r["outcome"],
                r.get("error"),
                r.get("transport"),
                r.get("affinity"),
                u.get("input"),
                u.get("cached"),
                u.get("output"),
                r.get("ms"),
                r.get("textMs"),
                r.get("maxGap"),
                r.get("deltas"),
                r.get("calls"),
            ]
        )
if len(summary) == (3 if group else 2 if pair else 5) and all(
    v["turns"] == 50 for v in summary.values()
):
    for label, head, data in [
        (
            "turns",
            "client turn task completed exact requests input cached hit_pct turn_ms stream_text_ms gui_after_first_token_ms chars calls",
            all_turns,
        ),
        (
            "requests",
            "client index turn task model effort outcome error transport cache_source input cached output request_ms stream_text_ms max_gap_ms text_deltas calls",
            all_requests,
        ),
    ]:
        with (dest / ("clients-50-" + label + ".csv")).open(
            "w", encoding="utf-8-sig", newline=""
        ) as f:
            w = csv.writer(f)
            w.writerow(head.split())
            w.writerows(data)
    (dest / "clients-50-summary.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2) + "\n"
    )
    template = Path(__file__).with_name("clients-report.template.html").read_text()
    if group or pair:
        intro = (
            [
                "OpenCode、VS Code Copilot 和 OpenClaw 各运行 50 轮。缓存命中率按输入 Token 加权，包含压缩、工具调用和结果回传。",
                "第 12 轮改写文件，第 16 轮执行字节计数，第 26 轮回答前压缩。长输出按首末文本分片计时。独立并发、断流和额度测试另计。",
            ]
            if group
            else [
                "Oh My Pi 19.8.14 和 Claude Code 2.1.358（--bare）各 50 轮。命中率为缓存读取量除以总输入量，含工具和压缩请求。",
                "计时从首个文本分片到最后一个文本分片。每组读取 10 个随机文件，第 26 轮前触发客户端原生压缩。固定端口检查、普通模式和旧版测试另计。",
            ]
        )
        end = 0
        for paragraph in intro:
            start = template.index("<p>", end) + 3
            end = template.index("</p>", start)
            template = template[:start] + paragraph + template[end:]
            end = start + len(paragraph)
        template = (
            template.replace("let active='DSH'", "let active='OMP'")
            .replace(
                "const names={",
                "const names={'OMP':'Oh My Pi · Responses','Claude-Code':'Claude Code · Messages',",
            )
            .replace(
                "橙色为含原生压缩的轮次，代理组为第 26 轮，GUI 直连为第 47 轮。",
                "橙色为包含原生压缩的第 26 轮。",
            )
        )
    if group:
        template = (
            template.replace("let active='OMP'", "let active='OpenCode'")
            .replace(
                "const names={",
                "const names={'OpenCode':'OpenCode','Copilot':'VS Code Copilot','OpenClaw':'OpenClaw',",
            )
            .replace("const task={", "const task={write:'改写文件',exec:'执行命令',")
        )
    if routed:
        template = (
            template.replace(
                "四条本机代理路径，另附真实 GUI 直连对照。",
                "四条隔离代理路径和一组固定端口的真实 Codex GUI 复测。",
            )
            .replace("GUI-direct", "GUI-proxy")
            .replace("Codex GUI · 官方直连", "Codex GUI · 代理")
            .replace("GUI 直连", "GUI")
        )
        a = template.index("GUI 额外发送")
        b = template.index("</p>", a)
        template = (
            template[:a]
            + "GUI 已和代理逐请求核对。五组各 50 轮，独立诊断和后台请求未计入。"
            + template[b:]
        )
        template = template.replace(
            "橙色为含原生压缩的轮次，代理组为第 26 轮，GUI为第 47 轮。",
            "橙色为发生原生压缩的轮次。",
        )
    data = json.dumps(
        {"summary": summary, "turns": all_turns}, ensure_ascii=False
    ).replace("<", "\\u003c")
    (dest / "clients-50.html").write_text(template.replace("__RESULTS__", data))
