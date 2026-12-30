"""Reconcile three real clients against usage, ledgers, fault and concurrency data."""

import json
import os
import subprocess
import sys
from collections import Counter
from pathlib import Path

retest = "--baseline" not in sys.argv
root = Path(".local/phase2" if retest else ".local/four")
dest = Path("audit-results") / ("agent-retest" if retest else "agent-baseline")
status_quota = "402" if retest else "429"
dest.mkdir(parents=True, exist_ok=True)
clients = ["opencode", "vscode", "openclaw"]


def folder(c, run):
    return Path((root / f"{c}.{run}").read_text().splitlines()[0])


def read(p):
    return [json.loads(line) for line in p.read_text().splitlines() if line.strip()]


def ledger(rows):
    total = 0
    for row in rows:
        u = row.get("usage")
        if u:
            total += (
                (u["input"] - u["cached"]) * 800 + u["cached"] * 40 + u["output"] * 4000
            )
    return total / 1e6


evidence = {}
for c in clients:
    p = folder(c, "full")
    turns = read(p / "turns.jsonl")
    rows = read(p / "requests.jsonl")
    inbound = read(p / "inbound.jsonl")
    charges = json.loads((p / "ledger.json").read_text())
    assert len(turns) == 50 and len(inbound) == len(rows) == sum(
        t["requests"] for t in turns
    )
    assert all(
        x["model"] == x["returned"] == "gpt-6.3-astra"
        and x["effort"] == "low"
        and x["outcome"] == "completed"
        for x in rows
    )
    assert charges["used_points"] == ledger(rows) and not charges["pending"]
    assert len([t for t in turns if t["kind"] == "read"]) == 10
    for t in turns:
        if t["kind"] in ("write", "exec", "read"):
            batch = [x for x in rows if x["turn"] == t["turn"]]
            assert any(x["calls"] for x in batch) and any(
                x["toolResults"] for x in batch
            )
    assert turns[11]["verified"] and turns[15]["exact"]
    assert (
        turns[45]["numbers"] == 2800
        and turns[45]["largest"] > 120000
        and turns[45]["exact"]
    )
    assert (
        read(p / "compact.jsonl")[0]["ok"] and turns[25]["exact"] and turns[49]["exact"]
    )
    assert all(t["ok"] and t["exact"] for t in turns)
    extra = {}
    if c == "vscode":
        files = list(p.glob("home/.copilot/session-state/*/events.jsonl"))
        receipt = p / "session-verification.json"
        if retest and not files:
            extra = json.loads(receipt.read_text())
            assert extra["session_answers"] == len(turns)
        if files:
            assert len(files) == 1
            events = read(files[0])
            answers = []
            for e in events:
                if e["type"] == "user.message":
                    answers.append("")
                if e["type"] == "assistant.message":
                    answers[-1] = e["data"]["content"]
            assert len(answers) == 50 and len(read(p / "home/result.jsonl")) == 51
            assert all(len(a) == t["chars"] for a, t in zip(answers, turns))
            assert answers[45].split() == list(map(str, range(46001, 48801)))
            assert answers[0] == answers[25] == answers[49]
            assert any(
                e["type"] == "session.compaction_complete" and e["data"]["success"]
                for e in events
            )
            extra = {
                "session_answers": len(answers),
                "native_tools": dict(
                    Counter(
                        e["data"]["toolName"]
                        for e in events
                        if e["type"] == "tool.execution_start"
                    )
                ),
            }
            if retest:
                receipt.write_text(json.dumps(extra) + "\n")
    f = folder(c, "fault")
    faults = read(f / "faults.jsonl")
    assert faults[0]["ok"] and faults[1]["cut"] and faults[2]["ok"]
    assert all(
        status == [status_quota, "insufficient_quota"]
        for status in faults[3]["outcomes"]
    )
    assert not any(
        x.get("points") for x in read(f / "requests.jsonl") if x["kind"] == "quota"
    )
    if retest:
        assert faults[3]["outcomes"]
        refused = [x for x in read(f / "requests.jsonl") if x["kind"] == "quota"]
        assert len(refused) == len(faults[3]["outcomes"])
        assert all(not x["events"] and x["usageState"] == "not_sent" for x in refused)
        assert all(x.get("quotaBlocked") for x in refused[1:])
        q = folder(c, "link")
        results = read(q / "faults.jsonl")
        link = read(q / "link.jsonl")
        stream = read(q / "requests.jsonl")
        drop = [x for x in stream if x["kind"] == "drop"]
        assert (
            len(drop) == 1
            and drop[0]["points"] == ledger(drop) > 0
            and drop[0]["outcome"] == "completed"
        )
        assert (
            all(x["ok"] for x in results[:3])
            and results[1]["cut"]
            and results[1]["chars"] == 599
        )
        assert results[3]["outcomes"] == [["402", "insufficient_quota"]]
        assert all(
            x["usageState"] == "not_sent" and not x.get("points")
            for x in stream
            if x["kind"] == "quota"
        )
        assert json.loads((q / "ledger.json").read_text())["pending"] == 0
        resumed = [x for x in link if x["type"] == "resumed"]
        assert (
            len(resumed) == 1
            and resumed[0]["attempts"] == 1
            and resumed[0]["offset"] > 0
        )
        extra["link"] = {
            "ms": results[1]["ms"],
            "chars": results[1]["chars"],
            "resume_offset": resumed[0]["offset"],
            "drop_posts": len(drop),
            "points": drop[0]["points"],
            "quota_requests": 1,
            "local_rejects": sum(x["type"] == "quota_blocked" for x in link),
            "quota_ms": results[3]["ms"],
        }
        extra["omissions"] = dict(
            Counter(k for x in rows for k in x.get("omitted", []))
        )
        extra["direct_pending"] = json.loads((f / "ledger.json").read_text())["pending"]
    conc = json.loads((root / f"{c}.concurrent.json").read_text())
    assert (
        conc["overlap"]
        and conc["distinct"]
        and conc["valid"]
        and all(a["saved"] and a["recall"] and a["verified"] for a in conc["accounts"])
    )
    evidence[c] = dict(
        points=charges["used_points"],
        pending=charges["pending"],
        requests=len(rows),
        paths=dict(Counter(x["path"] for x in inbound)),
        affinity=dict(Counter(x["affinity"] for x in rows)),
        effort_specified=sum(x.get("effort") == "low" for x in inbound),
        faults=[{k: v for k, v in x.items() if k != "error"} for x in faults],
        concurrency=conc,
        **extra,
    )
    print(c, len(rows), charges["used_points"], extra)
evidence["idle"] = read(root / "idle.log")
if retest:
    idle = {x["input"]: x for x in evidence["idle"]}
    assert (
        idle["silent"]["error"] == "upstream_idle_timeout"
        and idle["silent"]["status"] == 504
        and idle["silent"]["ms"] >= 120000
    )
    assert idle["heartbeat"]["status"] == 200 and idle["heartbeat"]["ms"] >= 125000
    if (root / "vscode.late").exists():
        late = folder("vscode", "late")
        (cut,) = read(late / "disconnect.jsonl")
        first, drop, recover = read(late / "faults.jsonl")
        assert (
            first["ok"]
            and recover["ok"]
            and drop["ok"]
            and drop["cut"]
            and drop["chars"] == 16799
            and cut["elapsed"] > 120000
        )
        (replay,) = [x for x in read(late / "link.jsonl") if x["type"] == "resumed"]
        records = read(late / "requests.jsonl")
        assert len(records) == 3 and all(
            x["model"] == x["returned"] == "gpt-6.3-astra"
            and x["effort"] == "low"
            and x["outcome"] == "completed"
            for x in records
        )
        assert records[1]["resumes"] == 1 and records[1]["textMs"] > 120000
        bill = json.loads((late / "ledger.json").read_text())
        assert bill["pending"] == 0 and bill["used_points"] == ledger(records)
        evidence["vscode"]["long_interruption"] = {
            "elapsed_ms": cut["elapsed"],
            "offset": replay["offset"],
            "duration_ms": records[1]["textMs"],
            "exact": True,
            "count": 2800,
            "posts": 1,
            "resumptions": 1,
            "recall": True,
            "pending": 0,
        }

(dest / "verification.json").write_text(json.dumps(evidence, indent=2) + "\n")
subprocess.run(
    [sys.executable, "tools/benchmarks/report-clients.py", *[str(folder(c, "full")) for c in clients]],
    check=True,
    timeout=120,
    env={**os.environ, "ACCEPTANCE_DEST": dest.name},
)

if retest:
    # Keep the prior acceptance run immutable and compare raw token totals.
    base = dest.parent / "agent-acceptance"
    old, new = [
        json.loads((folder_path / "clients-50-summary.json").read_text())
        for folder_path in (base, dest)
    ]
    old = {key: old[key] for key in new}
    old_checks = json.loads((base / "verification.json").read_text())

    def rate(dataset, field, client):
        batch = [dataset[client]] if client else list(dataset.values())
        return sum(x[field][0] for x in batch) / sum(x[field][1] for x in batch)

    def metric(field, client):
        before, after = [rate(dataset, field, client) for dataset in (old, new)]
        return f'{before:.2%} → <strong class="{"loss" if after < before else "gain"}">{after:.2%}</strong>'

    comparison = []
    for label, slug in zip([*old, None], [*clients, None], strict=True):
        keys = [slug] if slug else clients
        counts = [
            sum(len(record[k]["faults"][3]["outcomes"]) for k in keys)
            for record in (old_checks, evidence)
        ]
        via_link = sum(evidence[k]["link"]["quota_requests"] for k in keys)
        values = [
            label or "合并",
            metric("cache", label),
            metric("post_compaction_first", label),
            metric("after", label),
            f"{counts[0]} → {counts[1]} → {via_link}",
        ]
        comparison.append("<tr>" + "".join(f"<td>{v}</td>" for v in values) + "</tr>")
    content = (
        """<section><h2>优化前后对照</h2>
    <table><thead><tr><th>客户端</th><th>全程缓存</th><th>压缩后首条</th><th>第 27–50 轮</th><th>额度耗尽请求数</th></tr></thead><tbody>"""
        + "".join(comparison)
        + """</tbody></table>
    <p>命中率按输入 Token 加权。每款仅有一次正式压缩，单次变化不能作为长期预期。额度列按旧版直连、新版直连、启用续传服务排列，统计到达主代理的次数，含首次拒绝。</p>
    <small>Copilot 仍然在本地重试五次。续传服务只恢复它和主代理之间的中断。直接切断客户端连接时，Copilot 仍未补全当次输出。</small></section>
    <h2>本次 150 轮明细</h2>"""
    )
    html_path = dest / "clients-50.html"
    page = html_path.read_text().replace(
        "</style>",
        ".loss{color:#a3440b}section h2{margin:0 0 14px}tbody tr:last-child td{border:0}</style>",
        1,
    )
    html_path.write_text(page.replace("<section>", content + "<section>", 1))
