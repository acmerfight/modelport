import { z } from "zod";

// 对话编号只用于定位。读取时仍由服务端核对账号。
export function chatAt(path: string) {
    return z.uuid().safeParse(/^\/c\/([^/]+)\/?$/.exec(path)?.[1]).data;
}
export function chatAddress(id: string | undefined) {
    return id ? "/c/" + id : "/";
}
