type Budget = { readonly base: number; readonly perOutput: number; readonly requested?: number | undefined };
type Quote =
    | { readonly kind: "reserved"; readonly limit: number | undefined; readonly reserve: number }
    | { readonly kind: "denied"; readonly code: "request_exceeds_balance"; readonly status: 402 }
    | { readonly kind: "denied"; readonly code: "quota_reserved"; readonly status: 429 };
export function quote(balance: number, held: number, budget: Budget | undefined, initial: number): Quote {
    let reserve = initial;
    let limit: number | undefined;
    if (budget) {
        const { base, perOutput, requested } = budget;
        const fit = Math.floor((balance - base) / perOutput);
        limit = requested ?? Math.min(32768, Math.max(64, fit));
        reserve = base + limit * perOutput;
    }
    if (!Number.isSafeInteger(reserve) || reserve < 1 || reserve > balance) {
        return { kind: "denied", code: "request_exceeds_balance", status: 402 };
    }
    if (reserve > balance - held) {
        return { kind: "denied", code: "quota_reserved", status: 429 };
    }
    return { kind: "reserved", reserve, limit };
}
