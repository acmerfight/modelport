import { execFileSync } from "node:child_process";

function git(...args: string[]) {
    return execFileSync("git", args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
}
const staged = process.argv[2] === "--staged";
const base = process.env["BASE"] ?? "";
if (!staged && !/^[0-9a-f]{40}$/.test(base)) {
    throw Error("Missing PR base revision");
}
const revisions = staged ? ["--cached"] : [base, "HEAD"];
function paths(filter: string) {
    return git("diff", "--no-renames", "--name-only", "-z", "--diff-filter=" + filter, ...revisions, "--")
        .split("\0")
        .filter(Boolean);
}
const changed = paths("ADMTUXB");
const markdown = /\.(?:mdx?|markdown)$/i;
const docs = changed.some((path) => markdown.test(path));
if (docs && !changed.every((path) => markdown.test(path))) {
    throw Error("Keep Markdown changes in a separate documentation-only pull request");
}
if (!staged) {
    const title = process.env["PR_TITLE"] ?? "";
    if (
        !/^(?:build|chore|ci|docs|feat|fix|perf|refactor|revert|style|test)(?:\([a-z0-9_./*-]+\))?!?: [A-Za-z][ -~]*$/.test(
            title,
        )
    ) {
        throw Error("Use an English Conventional Commits pull request title");
    }
}
const policy = "Keep Markdown changes in a separate documentation-only pull request for review and approval.";
if (docs) {
    for (const path of paths("AMT")) {
        if (/(^|\/)SKILL\.md$/.test(path)) {
            continue;
        }
        const file = git("show", (staged ? ":" : "HEAD:") + path).replaceAll("\r\n", "\n");
        const header = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(file)?.[1];
        const value = header && /^metadata:\n {2}change-policy: >-\n((?: {4}[^\n]+(?:\n|$))+)/m.exec(header)?.[1];
        if (value?.trim().replace(/\s+/g, " ") !== policy) {
            throw Error(path + " needs metadata.change-policy frontmatter");
        }
    }
} else if (paths("DMT").some((path) => path.startsWith("apps/web/migrations/") && path.endsWith(".sql"))) {
    throw Error("Existing D1 migrations are immutable. Append a new migration.");
}
console.log(docs ? "docs" : "code");
