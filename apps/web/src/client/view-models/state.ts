import type { StoreApi } from "zustand/vanilla";

export type Query<T> =
    | { readonly kind: "loading" }
    | { readonly kind: "ready"; readonly value: T }
    | { readonly kind: "failed"; readonly message: string };

export function snapshot<T>(store: StoreApi<T>): Pick<StoreApi<T>, "getState" | "getInitialState" | "subscribe"> {
    const { setState: _write, ...reader } = store;
    return reader;
}
