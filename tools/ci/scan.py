"""Build an offline Semgrep ruleset for ModelPort's source languages."""

import json
import subprocess
from pathlib import Path

from ruamel.yaml import YAML


def security_rules(language):
    parser = YAML(typ="safe")
    root = Path("/rules", language)
    for file in sorted(root.rglob("*.yaml")):
        config = parser.load(file.read_text(encoding="utf-8"))
        if not isinstance(config, dict):
            continue
        for rule in config.get("rules", []):
            labels = rule.get("metadata", {})
            if labels.get("category") != "security" or labels.get("confidence") not in {"HIGH", "MEDIUM"}:
                continue
            rule["id"] = ".".join((*file.relative_to("/rules").with_suffix("").parts, rule["id"]))
            yield rule


rules = []
for language in ("javascript", "typescript", "go", "python", "yaml/github-actions"):
    selected = list(security_rules(language))
    if not selected:
        raise SystemExit(f"No security rules found for {language}")
    print(f"{language} has {len(selected)} security rules", flush=True)
    rules.extend(selected)

config = Path("/tmp/selected.json")
config.write_text(json.dumps({"rules": rules}), encoding="utf-8")
subprocess.run(
    ["semgrep", "scan", "--config", str(config), "--error", "--metrics=off", "--disable-version-check",
     "apps", "packages", "tools", "deploy", ".github"],
    check=True,
    timeout=600,
)
