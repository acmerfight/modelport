"""Reconcile the local multimodal acceptance run without retaining any credentials."""

import json
import sys
from pathlib import Path

from PIL import Image

out = Path("audit-results/multimodal")
results = {}


def load(p):
    return json.loads(p.read_text())


def lines(p):
    return [json.loads(x) for x in p.read_text().splitlines() if x]


rows = load(out / "api.json")
assert len(rows) == 15 and all(x["passed"] for x in rows)
assert [x["status"] for x in rows].count(200) == 8
results["api"] = {"completed": 8, "rejected_content": 5, "absent_endpoints": 2}
results["generation"] = []
for suffix in ("-native", "", "-stream"):
    meta = load(out / f"generation{suffix}.json")
    path = out / meta["file"]
    assert path.stat().st_size == meta["bytes"] and meta["returned"] == "gpt-6.3-astra"
    assert meta["status"] == "completed" and "image_generation_call" in meta["items"]
    if suffix == "-stream":
        assert (
            meta["done"]
            and "response.image_generation_call.completed" in meta["events"]
        )
    with Image.open(path) as image:
        image.load()
        assert image.format == "PNG" and image.width == image.height
        results["generation"].append(
            {
                "file": path.name,
                "dimensions": image.size,
                "ms": meta["ms"],
                "bytes": path.stat().st_size,
            }
        )
results["agents"] = {}
for name, src in zip(
    ("OpenCode", "VS Code Copilot", "OpenClaw"), sys.argv[1:], strict=True
):
    p = Path(src)
    batch = lines(p / "media.jsonl")
    calls = lines(p / "requests.jsonl")
    ledger = load(p / "ledger.json")
    assert not ledger["pending"] and all(
        x["outcome"] == "completed"
        and x["model"] == x["returned"] == "gpt-6.3-astra"
        and x["effort"] == "low"
        for x in calls
    )
    assert [x["kind"] for x in batch] == ["picture", "video", "audio", "frames"]
    assert all(x["calls"] for x in batch)
    assert batch[0]["exact"] and batch[0]["images"] == 1
    assert batch[-1]["exact"] and batch[-1]["images"] >= 4
    assert all(x["unsupported"] for x in batch[1:3])
    results["agents"][name] = {
        "requests": len(calls),
        "pending": ledger["pending"],
        "turns": batch,
    }
print(results["generation"])
print({name: v["requests"] for name, v in results["agents"].items()})
(out / "verification.json").write_text(json.dumps(results, indent=2) + "\n")
