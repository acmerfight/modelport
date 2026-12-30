import type { FailureCode } from "../../shared/contracts/errors.ts";
export class Fault extends Error {
    readonly status: number;
    readonly code: FailureCode;
    constructor(status: number, code: FailureCode, cause?: unknown) {
        super(code, { cause });
        this.status = status;
        this.code = code;
    }
}
export function fault(error: unknown) {
    if (error instanceof DOMException && error.name === "AbortError") {
        return new Fault(499, "cancelled", error);
    }
    if (error instanceof DOMException && error.name === "TimeoutError") {
        return new Fault(504, "timeout", error);
    }
    return error instanceof Fault ? error : new Fault(500, "unavailable", error);
}
