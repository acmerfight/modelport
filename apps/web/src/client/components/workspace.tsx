import { type ReactNode, useEffect, useRef } from "react";
import { zh } from "../../shared/locale/zh.ts";
import { Warning } from "./common.tsx";
export function Workspace({
    error,
    retry,
    children,
}: {
    readonly error: string;
    readonly retry: () => void;
    readonly children: ReactNode;
}) {
    const workspace = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (error) {
            // 隐藏工作区不会解除模态锁。取消当前对话框，避免挡住重新连接按钮。
            for (const dialog of workspace.current?.querySelectorAll<HTMLDialogElement>("dialog[open]") ?? []) {
                dialog.close("cancel");
            }
        }
    }, [error]);
    // 复核暂时失败时只隐藏工作区。会话失效时仍卸载并丢弃私有内容。
    return (
        <>
            {error && (
                <main className="center">
                    <Warning message={error} />
                    <button className="solid" type="button" onClick={retry}>
                        {zh.reconnect}
                    </button>
                </main>
            )}
            <div ref={workspace} hidden={Boolean(error)} inert={Boolean(error)}>
                {children}
            </div>
        </>
    );
}
