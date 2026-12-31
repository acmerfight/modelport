// 私用字符只有在明确的引用协议内才有控制语义。预览与最终回答共用这个扫描器。
const open = "\ue200cite";
const separator = "\ue202";
const end = "\ue201";

export function citationText(removed?: (start: number, end: number) => void) {
    let offset = 0;
    let prefix = "";
    let token: string | undefined;
    let start = 0;
    let code = "";
    let block = false;
    let run = "";
    let lineStart = true;
    let runAtStart = false;

    function delimit() {
        if (!run) {
            return;
        }
        const fenced = runAtStart && run.length >= 3;
        if (!code && (fenced || run[0] === "`")) {
            code = run;
            block = fenced;
        } else if (block ? fenced && run.startsWith(code) : run === code) {
            block = false;
            code = "";
        }
        run = "";
    }

    function write(value: string) {
        let text = "";
        for (const char of value) {
            if (token !== undefined) {
                if (char === separator) {
                    token = "";
                    offset++;
                    continue;
                }
                // 缺失闭合符时保留紧随完整检索编号的英文正文。
                if (
                    /[a-zA-Z0-9_-]/.test(char) &&
                    !(/[a-zA-Z]/.test(char) && token.length <= 80 && /^turn\d+[a-z]+\d+$/i.test(token))
                ) {
                    if (token.length <= 80) {
                        token += char;
                    }
                    offset++;
                    continue;
                }
                token = undefined;
                removed?.(start, offset + Number(char === end));
                if (char === end) {
                    offset++;
                    continue;
                }
            }
            if (prefix) {
                if (prefix === open && (char === separator || char === end)) {
                    prefix = "";
                    if (char === end) {
                        removed?.(start, offset + 1);
                    } else {
                        token = "";
                    }
                    offset++;
                    continue;
                }
                if (open.startsWith(prefix + char)) {
                    prefix += char;
                    offset++;
                    continue;
                }
                text += prefix;
                prefix = "";
            }
            if (char === "`" || char === "~") {
                if (run && run[0] !== char) {
                    delimit();
                }
                if (!run) {
                    runAtStart = lineStart;
                }
                run += char;
            } else {
                delimit();
            }
            if (!code && char === open[0]) {
                prefix = char;
                start = offset;
            } else {
                text += char;
            }
            lineStart = char === "\n" || (lineStart && (char === " " || char === "\t"));
            offset += char.length;
        }
        return text;
    }
    function finish() {
        if (token !== undefined || prefix === open) {
            removed?.(start, offset);
            return "";
        }
        return prefix;
    }
    return { write, finish };
}

export function cleanAnswer(raw: string) {
    const scanner = citationText();
    return scanner.write(raw) + scanner.finish();
}
