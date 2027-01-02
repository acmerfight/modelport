// 按 RFC 4180 读取引号、换行和转义，只用于预览。引号不成对时按原文显示，不丢内容。
export function tableRows(text: string, separator: "," | "\t") {
    const rows: string[][] = [[]];
    let cell = "";
    let quoted = false;
    const finish = () => {
        rows.at(-1)?.push(cell);
        cell = "";
    };
    for (let i = 0; i < text.length; i++) {
        const c = text.charAt(i);
        if (quoted) {
            if (c !== '"') {
                cell += c;
            } else if (text[i + 1] === '"') {
                cell += c;
                i++;
            } else {
                quoted = false;
            }
        } else if (c === '"' && !cell && separator === ",") {
            quoted = true;
        } else if (c === separator) {
            finish();
        } else if (c === "\n") {
            finish();
            rows.push([]);
        } else if (c !== "\r") {
            cell += c;
        }
    }
    finish();
    return quoted ? text.split("\n").map((line) => line.split(separator)) : rows;
}
