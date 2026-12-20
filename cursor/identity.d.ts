export interface VerifiedIdentity {
  verified: true;
  sub: string;
  email: string;
  name: string;
  kind: "person" | "key";
  simulated: boolean;
}

export interface UnverifiedIdentity {
  verified: false;
  reason: string;
}

export type IdentityResult = VerifiedIdentity | UnverifiedIdentity;

export function getIdentity(request: Request): Promise<IdentityResult>;
export function requireIdentity(request: Request): Promise<VerifiedIdentity | Response>;
export function requireTeamRole(
  identity: VerifiedIdentity,
  roles: Array<"admin" | "member" | "service">,
): VerifiedIdentity | Response;
