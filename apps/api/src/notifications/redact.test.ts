import { describe, expect, it } from "vitest";
import { redact } from "./redact.js";

describe("notification text", () => {
  it("masks anything shaped like a credential", () => {
    const text = [
      "key sk-ant-api03-abcdefghijklmnop",
      "token ghs_abcdefghijklmnopqrstuvwxyz0123",
      "pat github_pat_11ABCDEFG0123456789_abcdefghij",
      "aws AKIAABCDEFGHIJKLMNOP",
      "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop",
      "password=hunter2",
      "-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY-----",
    ].join("\n");
    const out = redact(text, 2000);
    for (const leak of [
      "sk-ant-api03",
      "ghs_",
      "github_pat_",
      "AKIA",
      "eyJhbGci",
      "hunter2",
      "MIIE",
    ]) {
      expect(out).not.toContain(leak);
    }
    expect(out).toContain("[redacted]");
  });

  it("collapses whitespace and caps the length", () => {
    expect(redact("a\n\n  b")).toBe("a b");
    expect(redact("x".repeat(600))).toHaveLength(500);
  });
});
