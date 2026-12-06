import { describe, expect, it } from "vitest";
import { PERMISSIONS, ROLES, requiresMfa, roleHas, type Permission, type Role } from "./roles.js";

// The full role × permission matrix. Changing access rules means changing this table on purpose.
const EXPECTED: Record<Permission, Role[]> = {
  "org:read": ["owner", "admin", "approver", "viewer"],
  "org:manage_members": ["owner", "admin"],
  "org:delete": ["owner"],
  "audit:read": ["owner", "admin"],
  "models:manage": ["owner"],
  "project:read": ["owner", "admin", "approver", "viewer"],
  "project:write": ["owner", "admin"],
  "integrations:manage": ["owner", "admin"],
  "decision:approve": ["owner", "approver"],
  "merge:approve": ["owner", "approver"],
  "deploy:production": ["owner", "approver"],
  "budget:change": ["owner"],
  "autonomy:manage": ["owner"],
  "autonomy:pause": ["owner", "admin", "approver"],
};

describe("role matrix", () => {
  const cases = (Object.keys(PERMISSIONS) as Permission[]).flatMap((permission) =>
    ROLES.map((role) => [role, permission, EXPECTED[permission].includes(role)] as const),
  );

  it.each(cases)("%s / %s -> %s", (role, permission, allowed) => {
    expect(roleHas(role, permission)).toBe(allowed);
  });

  it("covers every permission", () => {
    expect(Object.keys(EXPECTED).sort()).toEqual(Object.keys(PERMISSIONS).sort());
  });

  it("requires MFA for every approval-type permission", () => {
    for (const p of [
      "decision:approve",
      "merge:approve",
      "deploy:production",
      "budget:change",
      "org:delete",
      "integrations:manage",
      "autonomy:manage",
    ] as const) {
      expect(requiresMfa(p)).toBe(true);
    }
    expect(requiresMfa("org:read")).toBe(false);
    // The kill switch must work in a hurry: stopping automatic merges needs no second factor.
    expect(requiresMfa("autonomy:pause")).toBe(false);
  });
});
