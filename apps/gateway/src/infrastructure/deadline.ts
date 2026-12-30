export function deadline(ms: number, parent?: AbortSignal) {
    const timeout = AbortSignal.timeout(ms);
    return parent ? AbortSignal.any([parent, timeout]) : timeout;
}
