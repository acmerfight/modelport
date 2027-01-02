import { ChevronLeft, ChevronRight, FileText, Film, Music2, Image as Photo, Sheet, X } from "lucide-react";
import { useCallback, useId, useRef, useState } from "react";
import type { Attachment, Turn } from "../../shared/contracts/api.ts";
import { zh } from "../../shared/locale/zh.ts";
import type { Carried, Upload } from "../view-models/uploads.ts";
import { tableRows } from "./table-text.ts";
import { useViewer } from "./utils/use-viewer.ts";

type Label = Pick<Attachment, "name" | "kind">;
const extension = (name: string) => name.split(".").pop()?.toLowerCase() ?? "";
const tabular = (name: string) => ["csv", "tsv", "xlsx"].includes(extension(name));
// 中间省略，保留结尾和扩展名，同名的不同版本也能分清。
function FileName({ name }: { readonly name: string }) {
    const letters = Array.from(name);
    const tail = letters.length > 12 ? Math.min(12, extension(name).length + 5) : 0;
    return (
        <b className="fileName">
            {/* 拆开的两段只给眼睛看，读屏读完整文件名。 */}
            <span className="spoken">{name}</span>
            <span className="head" aria-hidden="true">
                {letters.slice(0, letters.length - tail).join("")}
            </span>
            {tail > 0 && <span aria-hidden="true">{letters.slice(-tail).join("")}</span>}
        </b>
    );
}
function clock(seconds: number) {
    const whole = Math.max(1, Math.round(seconds));
    return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}
function typeOf({ name, kind }: Label) {
    return kind === "document" ? (zh.fileTypes.get(extension(name)) ?? zh.fileKinds.document) : zh.fileKinds[kind];
}
function describe({ file, detail }: Upload) {
    const size =
        detail.kind === "pages" ? zh.pages(detail.count) : detail.kind === "timed" ? clock(detail.seconds) : "";
    return [typeOf(file), size].filter(Boolean).join(" · ");
}
function Icon({ name, kind }: Label) {
    const Shape = { image: Photo, video: Film, audio: Music2, document: tabular(name) ? Sheet : FileText }[kind];
    return <Shape />;
}
function Face({ upload, label, note }: { readonly upload?: Upload; readonly label: Label; readonly note: string }) {
    const cover = upload?.file.images[0];
    return (
        <>
            <span className={cover ? "cover" : "cover plain"}>
                {cover ? <img alt="" src={cover} /> : <Icon {...label} />}
            </span>
            <span className="fileText">
                <FileName name={label.name} />
                <small>{note}</small>
            </span>
        </>
    );
}
function Table({ text, separator }: { readonly text: string; readonly separator: "," | "\t" }) {
    const rows = tableRows(text, separator);
    const shown = rows.slice(0, 500);
    const [head = [], ...body] = shown;
    const width = Math.max(...shown.map((row) => row.length));
    const columns = Array.from({ length: width }, (_, column) => column);
    return (
        <>
            {rows.length > shown.length && <p className="viewerNote">{zh.rowLimit(shown.length, rows.length)}</p>}
            <table>
                <thead>
                    <tr>
                        {columns.map((column) => (
                            <th key={column} scope="col">
                                {head[column]}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {body.map((row, index) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: 附件内容不会变化，表格行没有其他标识。
                        <tr key={index}>
                            {columns.map((column) => (
                                <td key={column}>{row[column]}</td>
                            ))}
                        </tr>
                    ))}
                </tbody>
            </table>
        </>
    );
}
function Picture({ file, detail }: Upload) {
    const [actual, zoom] = useState(false);
    const size = detail.kind === "image" ? { width: detail.width, height: detail.height } : {};
    return (
        <div className={actual ? "viewerBody picture actual" : "viewerBody picture"}>
            <button
                type="button"
                className="zoom"
                aria-pressed={actual}
                aria-label={zh.actualSize}
                title={actual ? zh.fitScreen : zh.actualSize}
                onClick={() => zoom((x) => !x)}
            >
                <img {...size} src={file.images[0]} alt={zh.uploaded(file.name)} />
            </button>
        </div>
    );
}
// 展示的就是 AI 收到的内容，读漏或转写有误时一眼能看出来。
function Reading({ file, detail }: Upload) {
    const { name, kind, text, images } = file;
    const caption = (index: number) =>
        kind === "video" && detail.kind === "timed"
            ? clock((detail.seconds * (index + 0.5)) / images.length)
            : zh.page(index + 1);
    return (
        // biome-ignore lint/a11y/noNoninteractiveTabindex: 长内容要能用键盘滚动。
        <section className="viewerBody" aria-label={name} tabIndex={0}>
            <div className="paper">
                <p className="viewerNote">{kind === "video" && !text ? zh.silentNote : zh.readingNote}</p>
                {images.length > 0 && (
                    <div className={kind === "video" ? "frames" : "pages"}>
                        {images.map((url, index) => (
                            <figure key={url}>
                                <img src={url} alt={caption(index)} />
                                <figcaption>{caption(index)}</figcaption>
                            </figure>
                        ))}
                    </div>
                )}
                {text &&
                    (tabular(name) ? (
                        <Table text={text} separator={extension(name) === "csv" ? "," : "\t"} />
                    ) : (
                        <>
                            {images.length > 0 && <h3>{kind === "video" ? zh.transcript : zh.pageText}</h3>}
                            <div className="sheetText">{text}</div>
                        </>
                    ))}
            </div>
        </section>
    );
}
function Viewer({
    items,
    start,
    close,
}: {
    readonly items: readonly Upload[];
    readonly start: number;
    readonly close: () => void;
}) {
    const dialog = useRef<HTMLDialogElement>(null);
    const [index, go] = useState(start);
    const last = items.length - 1;
    const step = useCallback((by: 1 | -1) => go((at) => Math.min(last, Math.max(0, at + by))), [last]);
    useViewer(dialog, step);
    const item = items[Math.min(index, last)];
    if (!item) {
        return null;
    }
    const { file } = item;
    return (
        <dialog ref={dialog} className="fileViewer" aria-label={zh.preview(file.name)} onClose={close}>
            <header>
                <div className="fileText">
                    <FileName name={file.name} />
                    <small>{describe(item)}</small>
                </div>
                {last > 0 && (
                    <div className="viewerSteps">
                        {/* 到头时保留按钮和焦点，只是不再响应。 */}
                        <button
                            type="button"
                            className="icon"
                            aria-label={zh.previousFile}
                            title={zh.previousFile}
                            aria-disabled={index === 0}
                            onClick={() => step(-1)}
                        >
                            <ChevronLeft />
                        </button>
                        <small role="status">{`${index + 1} / ${items.length}`}</small>
                        <button
                            type="button"
                            className="icon"
                            aria-label={zh.nextFile}
                            title={zh.nextFile}
                            aria-disabled={index === last}
                            onClick={() => step(1)}
                        >
                            <ChevronRight />
                        </button>
                    </div>
                )}
                <button
                    type="button"
                    className="icon closeViewer"
                    aria-label={zh.closePreview}
                    title={zh.closePreview}
                    onClick={() => dialog.current?.close()}
                >
                    <X />
                </button>
            </header>
            {file.kind === "image" ? <Picture key={file.name} {...item} /> : <Reading key={file.name} {...item} />}
        </dialog>
    );
}
// 已发送的附件。发出去是什么样，对话里就一直是什么样。
export function SentFiles({
    files,
    uploads,
}: {
    readonly files: NonNullable<Turn["files"]>;
    readonly uploads: readonly Upload[] | undefined;
}) {
    const [shown, show] = useState<number>();
    if (!files.length) {
        return null;
    }
    const entries = files.map((label, index) => ({ label, index, upload: uploads?.[index] }));
    const pictures = entries.filter(({ label, upload }) => label.kind === "image" && upload);
    const others = entries.filter((entry) => !pictures.includes(entry));
    return (
        <div className="sent">
            {pictures.length > 0 && (
                <ul className={pictures.length > 1 ? "pictures many" : "pictures"}>
                    {pictures.map(({ label, index, upload }, n) => (
                        <li key={label.name}>
                            <button
                                type="button"
                                className="tile"
                                data-file={label.name}
                                aria-haspopup="dialog"
                                aria-label={zh.viewPicture(n + 1, pictures.length, label.name)}
                                title={label.name}
                                onClick={() => show(index)}
                            >
                                <img
                                    alt=""
                                    src={upload?.file.images[0]}
                                    {...(upload?.detail.kind === "image"
                                        ? { width: upload.detail.width, height: upload.detail.height }
                                        : {})}
                                />
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            {others.length > 0 && (
                <ul className="cards">
                    {others.map(({ label, index, upload }) => (
                        <li key={label.name}>
                            {upload ? (
                                <button
                                    type="button"
                                    className="fileCard"
                                    data-file={label.name}
                                    aria-haspopup="dialog"
                                    title={label.name}
                                    onClick={() => show(index)}
                                >
                                    <Face upload={upload} label={label} note={describe(upload)} />
                                </button>
                            ) : (
                                <div
                                    className="fileCard gone"
                                    data-file={label.name}
                                    title={`${label.name}\n${zh.goneHint}`}
                                >
                                    <Face label={label} note={`${typeOf(label)} · ${zh.gone}`} />
                                </div>
                            )}
                        </li>
                    ))}
                </ul>
            )}
            {shown !== undefined && uploads && <Viewer items={uploads} start={shown} close={() => show(undefined)} />}
        </div>
    );
}
// 待发送的附件。图片只显示缩略图，随时能点开核对或移除。
export function DraftFiles({
    uploads,
    remove,
}: {
    readonly uploads: readonly Upload[];
    readonly remove: (upload: Upload) => void;
}) {
    const [shown, show] = useState<number>();
    return (
        <ul className="uploads">
            {uploads.map((upload, index) => {
                const { file } = upload;
                const picture = file.kind === "image";
                return (
                    <li key={file.name} className={picture ? "staged picture" : "staged"}>
                        <button
                            type="button"
                            className={picture ? "tile" : "fileCard"}
                            aria-haspopup="dialog"
                            aria-label={picture ? zh.viewPicture(1, 1, file.name) : undefined}
                            title={file.name}
                            onClick={() => show(index)}
                        >
                            {picture ? (
                                <img alt="" src={file.images[0]} />
                            ) : (
                                <Face upload={upload} label={file} note={describe(upload)} />
                            )}
                        </button>
                        <button
                            className="icon removeFile"
                            aria-label={`${zh.removeFile} ${file.name}`}
                            title={zh.removeFile}
                            onClick={() => remove(upload)}
                            type="button"
                        >
                            <X />
                        </button>
                    </li>
                );
            })}
            {shown !== undefined && <Viewer items={uploads} start={shown} close={() => show(undefined)} />}
        </ul>
    );
}
// 追问时 AI 还能看到的附件。默认都带上，不需要的可以取消。
export function CarriedFiles({
    carried,
    locked,
    change,
}: {
    readonly carried: readonly Carried[];
    readonly locked: boolean;
    readonly change: (seq: number, name: string, used: boolean) => void;
}) {
    const hint = useId();
    if (!carried.length) {
        return null;
    }
    const used = carried.filter(({ state }) => state === "used").length;
    return (
        <details className="carried">
            <summary>
                <span className="stack" aria-hidden="true">
                    {carried.slice(0, 3).map(({ seq, item }) => (
                        <span className="mini" key={`${seq}/${item.file.name}`}>
                            {item.file.images[0] ? <img alt="" src={item.file.images[0]} /> : <Icon {...item.file} />}
                        </span>
                    ))}
                </span>
                {zh.carried(used, carried.length)}
                <ChevronRight className="arrow" />
            </summary>
            <p id={hint}>{zh.carriedHint}</p>
            <ul>
                {carried.map(({ seq, item, state }) => (
                    <li key={`${seq}/${item.file.name}`}>
                        <label title={item.file.name}>
                            <input
                                type="checkbox"
                                aria-describedby={hint}
                                checked={state === "used"}
                                disabled={locked || state === "full" || state === "blind"}
                                onChange={(e) => change(seq, item.file.name, e.target.checked)}
                            />
                            <Face
                                upload={item}
                                label={item.file}
                                note={
                                    state === "full"
                                        ? zh.carriedFull
                                        : state === "blind"
                                          ? zh.carriedBlind
                                          : `${zh.turnOf(seq + 1)} · ${describe(item)}`
                                }
                            />
                        </label>
                    </li>
                ))}
            </ul>
        </details>
    );
}
