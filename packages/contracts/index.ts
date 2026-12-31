export const managementPath = "/v1/management/members";
export const memberAccessPath = "/api/internal/member-access";
export const imageReceiptPath = "/api/internal/image";
export const cancelDrawingPath = "/v1/internal/drawing";
export const imageAttemptHeader = "x-modelport-image-attempt";
export function imageScope(body: string) {
    return "modelport:image:v1\n" + body;
}
export function accessScope(id: number, digest: string) {
    return "modelport:member-access:v1\n" + id + "\n" + digest;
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
