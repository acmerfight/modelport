export const managementPath = "/v1/management/members";
export const drawingPath = "/v1/internal/drawing";
export const imageAttemptHeader = "x-modelport-image-attempt";
export const drawingLifetimeMs = 15 * 60_000;
export const drawingResponseLimit = 4_000_000;
// The owner's history has room for one JPEG of at most 1,200,000 base64 characters.
export function drawingJpeg(value: unknown): value is string {
    if (typeof value !== "string" || value.length > 1_200_000 || !value.startsWith("/9j/")) {
        return false;
    }
    try {
        const bytes = atob(value);
        return bytes.endsWith("\xff\xd9") && btoa(bytes) === value;
    } catch {
        return false;
    }
}
export type MemberCommand = { readonly web: string } & (
    | {
          readonly action: "link" | "open";
          readonly email: string;
          readonly api: boolean;
          readonly points?: number | undefined;
      }
    | { readonly action: "enable" | "disable"; readonly id: number; readonly version: number }
    | { readonly action: "status"; readonly id: number; readonly versioned?: boolean }
    | { readonly action: "issue" | "rotate" | "revoke"; readonly id: number; readonly keyVersion?: number | undefined }
);
export type MemberGrant = {
    readonly id: number;
    readonly api: boolean;
    readonly key?: string | undefined;
    readonly keyVersion?: number | undefined;
};
