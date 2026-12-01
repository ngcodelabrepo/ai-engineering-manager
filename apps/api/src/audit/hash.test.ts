import { describe, expect, it } from "vitest";
import { canonicalJson, eventHash, GENESIS_HASH, type HashedFields } from "./hash.js";

const base: HashedFields = {
  occurredAt: "2026-12-01T10:00:00.000Z",
  orgId: null,
  actorType: "user",
  actorId: "u1",
  action: "org.created",
  subjectType: "organization",
  subjectId: "o1",
  payload: { b: 1, a: { d: [1, { z: 1, y: 2 }], c: null } },
};

describe("audit hashing", () => {
  it("canonical JSON ignores key order at every level", () => {
    expect(canonicalJson({ b: 1, a: { y: 2, x: 1 } })).toBe(
      canonicalJson({ a: { x: 1, y: 2 }, b: 1 }),
    );
    expect(canonicalJson({ a: undefined, b: 1 })).toBe('{"b":1}');
  });

  it("is deterministic", () => {
    expect(eventHash(GENESIS_HASH, base)).toBe(eventHash(GENESIS_HASH, { ...base }));
  });

  it.each<[string, Partial<HashedFields>]>([
    ["action", { action: "org.deleted" }],
    ["actor", { actorId: "u2" }],
    ["time", { occurredAt: "2026-12-01T10:00:00.001Z" }],
    ["payload", { payload: { b: 2 } }],
  ])("changes when the %s changes", (_label, change) => {
    expect(eventHash(GENESIS_HASH, { ...base, ...change })).not.toBe(eventHash(GENESIS_HASH, base));
  });

  it("changes when the previous hash changes (chaining)", () => {
    expect(eventHash("f".repeat(64), base)).not.toBe(eventHash(GENESIS_HASH, base));
  });
});
