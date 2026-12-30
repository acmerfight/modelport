"""Offline acceptance audit. Reads client ledgers and redacted request logs only."""

import json
import sys
from decimal import Decimal
from pathlib import Path

from PIL import Image

review = "--review" in sys.argv
out = Path("audit-results/full-review" if review else "audit-results/media-v2")
run = Path(".local/fullreview/agents" if review else ".local/mm2")
model = "gpt-6.3-astra"


def load(p):
    return json.loads(p.read_text())


def lines(p):
    return [json.loads(s) for s in p.read_text().splitlines()]


def micro(points):
    return Decimal(str(points)) * 1000000


def cost(u):
    assert 0 <= u["cached"] <= u["input"] <= 272000
    return 800 * (u["input"] - u["cached"]) + 40 * u["cached"] + 4000 * u["output"]


def audit(client):
    base = Path((run / (client + ".log")).read_text().splitlines()[0])
    rows = lines(base / "requests.jsonl")
    turns = lines(base / "media.jsonl")
    ledger = load(base / "ledger.json")
    assert [t["kind"] for t in turns] == ["audio", "video", "visual", "read", "recall"]
    assert all(t["ok"] and t["exact"] for t in turns)
    assert all(
        r["endpoint"] == "/v1/files" and r["outcome"] == "processed" for r in rows[:2]
    )
    calls = rows[2:]
    for i, t in enumerate(turns, 1):
        assert (
            t["turn"] == i and t["requests"] == sum(r["turn"] == i for r in calls) > 0
        )
    for r in calls:
        assert r["model"] == r["returned"] == model and r["effort"] == "low"
        assert r["outcome"] == "completed" and r["usageState"] == "reported"
        assert cost(r["usage"]) == micro(r["points"])
    assert calls[0]["media"] == {"files": 1, "frames": 0, "segments": 1}
    assert calls[1]["media"] == {"files": 2, "frames": 6, "segments": 3}
    tools = sum(r["calls"] for r in calls if r["turn"] == 4)
    assert tools and any(r["toolResults"] for r in calls if r["turn"] == 4)
    assert ledger["pending"] == 0 and len(calls) == ledger["tokens"]["requests"]
    assert sum(cost(r["usage"]) for r in calls) == micro(ledger["used_points"])
    tokens = {
        k: sum(r["usage"][k] for r in calls) for k in ["input", "cached", "output"]
    }
    assert all(ledger["tokens"][k] == v for k, v in tokens.items())
    return dict(
        client=client if client != "desktop" else "Codex desktop app-server (no GUI)",
        priority="P1" if client in ("opencode", "vscode", "openclaw") else "P0",
        endpoint=calls[0]["endpoint"],
        transport=calls[0]["transport"],
        turns=len(turns),
        calls=len(calls),
        tools=tools,
        **tokens,
        cache_pct=round(100 * tokens["cached"] / tokens["input"], 2),
        points=ledger["used_points"],
        max_ms=max(r["ms"] for r in calls),
        pending=0,
    )


if not __debug__:
    raise RuntimeError("Assertions required")
clients = [
    audit(c)
    for c in [
        "dsh",
        "pi",
        "claude",
        "cli",
        "desktop",
        "omp",
        "opencode",
        "vscode",
        "openclaw",
    ]
]
api = load(out / "api.json")
assert len(api) == 15 and all(x["passed"] for x in api)
edge = load(out / "edge.json")
assert [x["http"] for x in edge] == [200] * 5 + [404, 422, 422, 415]
assert [x["code"] for x in edge[-4:]] == [
    "file_not_found",
    "media_too_long",
    "invalid_media",
    "unsupported_media",
]
for row in edge[:2]:
    assert all(word in row["text"] for word in ["上海", "三点", "蓝色"])
assert edge[3]["frames"] == "6" and edge[3]["text"].strip() == "PN-284 TM-639 JV-417"
billing = load(out / "billing.json")
assert billing["model"] == model and billing["effort"] == "low"
assert (billing["status"], billing["retry"], billing["sends"], billing["pending"]) == (
    200,
    409,
    1,
    0,
)
u = billing["usage"]
im = billing["image"]
assert im["count"] == u["images"] == 1 and u["imageSource"] == "reported"
assert im["input_tokens"] == u["imageInput"] and im["tokens"] == u["imageTokens"] > 0
extra = u["imageInput"] * 800 + u["imageTokens"] * 4000
assert extra == micro(im["measured_points"]) and cost(u) + extra == micro(
    billing["price"]
)
sizes = {}
for name in ["billed.png", "pear.png"]:
    with Image.open(out / name) as image:
        image.load()
        assert image.format == "PNG" and min(image.size) > 0
        sizes[name] = image.size
totals = {
    k: sum(r[k] for r in clients)
    for k in ["turns", "calls", "tools", "input", "cached", "output", "pending"]
}
totals["cache_pct"] = round(100 * totals["cached"] / totals["input"], 2)
report = {
    "model": model,
    "effort": "low",
    "totals": totals,
    "clients": clients,
    "api_checks": len(api),
    "edge_checks": len(edge),
    "images": sizes,
}
(out / "agents.json").write_text(
    json.dumps(report, ensure_ascii=False, indent=2) + "\n"
)
print(totals, sizes)
for row in clients:
    print(
        *(row[k] for k in ["client", "calls", "tools", "cache_pct", "max_ms", "points"])
    )
