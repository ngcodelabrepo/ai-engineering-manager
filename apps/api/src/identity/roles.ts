/**
 * Role-based access control (plan doc, Sections 5 and 7).
 * Roles are per organisation. Permissions marked `mfa` additionally require the caller's
 * token to show multi-factor authentication (`amr` contains "mfa").
 */
export const ROLES = ["owner", "admin", "approver", "viewer"] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = {
  "org:read": { mfa: false },
  "org:manage_members": { mfa: false },
  "org:delete": { mfa: true },
  "audit:read": { mfa: false },
  "models:manage": { mfa: false },
  "project:read": { mfa: false },
  "project:write": { mfa: false },
  /** Install the GitHub App, link repositories, mint git credentials. */
  "integrations:manage": { mfa: true },
  "decision:approve": { mfa: true },
  "merge:approve": { mfa: true },
  "deploy:production": { mfa: true },
  "budget:change": { mfa: true },
} as const;
export type Permission = keyof typeof PERMISSIONS;

const ALL = Object.keys(PERMISSIONS) as Permission[];

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  owner: ALL,
  admin: [
    "org:read",
    "org:manage_members",
    "audit:read",
    "project:read",
    "project:write",
    "integrations:manage",
  ],
  approver: ["org:read", "project:read", "decision:approve", "merge:approve", "deploy:production"],
  viewer: ["org:read", "project:read"],
};

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

export function roleHas(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

export function requiresMfa(permission: Permission): boolean {
  return PERMISSIONS[permission].mfa;
}
