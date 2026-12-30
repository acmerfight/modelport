export const managementPath = "/v1/management/members";
export const memberAccessPath = "/api/internal/member-access";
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
    | { readonly action: "issue" | "rotate" | "revoke" | "status"; readonly id: number }
);
export type MemberGrant = { readonly id: number; readonly api: boolean; readonly key?: string | undefined };
