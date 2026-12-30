import { createStore } from "zustand/vanilla";
import { type Release, release, tag } from "../../shared/contracts/setup.ts";
import { setupText as text } from "../../shared/locale/zh.ts";
import { read } from "../services/api.ts";
import { type Query, snapshot } from "./state.ts";

const url = "https://github.com/acmerfight/modelport/releases/download/" + tag;
const unix = '"$HOME/.local/share/modelport-codex/modelport"';
const windows = '& "$env:LOCALAPPDATA\\ModelPort-Codex\\modelport.exe"';

function install({ hashes }: Release, powershell: boolean) {
    if (powershell) {
        return `& {
    $ErrorActionPreference = 'Stop'
    if ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64' -and $env:PROCESSOR_ARCHITEW6432 -ne 'AMD64') { throw '${text.arch}' }
    $dir = Join-Path $env:LOCALAPPDATA 'ModelPort-Codex'
    New-Item -Path $dir -ItemType Directory -Force | Out-Null
    $tmp = Join-Path $dir ([guid]::NewGuid().ToString())
    $exe = Join-Path $dir 'modelport.exe'
    try {
        Invoke-WebRequest -UseBasicParsing -TimeoutSec 180 -Uri '${url}/modelport-windows-x64.exe' -OutFile $tmp
        if ((Get-FileHash -LiteralPath $tmp -Algorithm SHA256).Hash -ne '${hashes["modelport-windows-x64.exe"]}') { throw '${text.mismatch}' }
        Move-Item -LiteralPath $tmp -Destination $exe -Force
        & $exe setup
    } finally {
        if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp }
    }
}`;
    }
    return `(
  set -eu
  umask 077
  case "$(uname -s)-$(uname -m)" in
    Darwin-arm64) asset=macos-arm64; sha=${hashes["modelport-macos-arm64"]} ;;
    Darwin-x86_64) asset=macos-x64; sha=${hashes["modelport-macos-x64"]} ;;
    Linux-x86_64) asset=linux-x64; sha=${hashes["modelport-linux-x64"]} ;;
    *) echo '${text.arch}'; exit 1 ;;
  esac
  dir="$HOME/.local/share/modelport-codex"
  mkdir -p "$dir"
  tmp=$(mktemp "$dir/download.XXXXXXXX")
  trap 'if [ -f "$tmp" ]; then unlink "$tmp"; fi' EXIT
  echo '${text.download}'
  curl -fSL --progress-bar --proto '=https' --max-time 180 "${url}/modelport-$asset" -o "$tmp"
  if [ "$(uname -s)" = Darwin ]; then
    actual=$(shasum -a 256 "$tmp")
  else
    actual=$(sha256sum "$tmp")
  fi
  [ "\${actual%% *}" = "$sha" ] || { echo '${text.mismatch}'; exit 1; }
  chmod 700 "$tmp"
  mv -f "$tmp" "$dir/modelport"
  "$dir/modelport" setup
)`;
}

export const platforms = ["macOS", "Windows", "Linux"] as const;
type Platform = (typeof platforms)[number];
type State = { readonly platform: Platform | undefined; readonly command: Query<Release> };

function detect(agent: string, touch: number) {
    if (/Android|iPhone|iPad|Mobile/i.test(agent) || (agent.includes("Macintosh") && touch > 1)) {
        return undefined;
    }
    if (agent.includes("Windows")) {
        return "Windows";
    }
    if (agent.includes("Macintosh")) {
        return "macOS";
    }
    return agent.includes("Linux") ? "Linux" : undefined;
}

export function setupView({ platform, command }: State) {
    const powershell = platform === "Windows";
    const exe = powershell ? windows : unix;
    return {
        platform,
        command:
            command.kind === "ready"
                ? ({ kind: "ready", value: install(command.value, powershell) } as const)
                : command,
        replace: exe + " setup",
        remove: exe + " uninstall",
    };
}

export function createSetup(agent: string, touch: number) {
    const state = createStore<State>(() => ({ platform: detect(agent, touch), command: { kind: "loading" } }));
    let pending: AbortController | undefined;
    async function load() {
        pending?.abort();
        pending = new AbortController();
        const { signal } = pending;
        state.setState({ command: { kind: "loading" } });
        try {
            const value = await read("", "/setup", release, signal);
            if (!signal.aborted) {
                state.setState({ command: { kind: "ready", value } });
            }
        } catch {
            if (!signal.aborted) {
                state.setState({ command: { kind: "failed", message: text.failed } });
            }
        }
    }
    return {
        state: snapshot(state),
        select: (platform: Platform) => state.setState({ platform }),
        load,
        stop: () => pending?.abort(),
    };
}
export type Setup = ReturnType<typeof createSetup>;
