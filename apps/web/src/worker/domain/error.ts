export class Fault extends Error {
    readonly status: number;
    readonly code: string;
    constructor(status: number, code: string, cause?: unknown) {
        super(code, { cause });
        this.status = status;
        this.code = code;
    }
}
export function fault(error: unknown) {
    return error instanceof Fault ? error : new Fault(500, "unavailable", error);
}
