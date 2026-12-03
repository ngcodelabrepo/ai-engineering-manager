import { describe, expect, it } from "vitest";
import { AI_REF_PREFIX } from "./github-tokens.js";
import { FLUSH, parseReceivePackCommands, pkt, refusal, rejectionResponse } from "./pkt-line.js";

const A = "a".repeat(40);
const B = "b".repeat(40);
const Z = "0".repeat(40);

function request(...lines: string[]): Buffer {
  return Buffer.concat([...lines.map((l) => pkt(l)), FLUSH, Buffer.from("PACK....")]);
}

describe("receive-pack command parsing", () => {
  it("reads every ref update and the capabilities", () => {
    const cmds = parseReceivePackCommands(
      request(
        `${A} ${B} refs/heads/ai/t-1\0report-status side-band-64k agent=git/2\n`,
        `${Z} ${B} refs/heads/main\n`,
      ),
    );
    expect(cmds.updates).toEqual([
      { oldSha: A, newSha: B, ref: "refs/heads/ai/t-1" },
      { oldSha: Z, newSha: B, ref: "refs/heads/main" },
    ]);
    expect(cmds.capabilities).toEqual(["report-status", "side-band-64k", "agent=git/2"]);
    expect(cmds.pushCert).toBe(false);
  });

  it("rejects malformed input instead of guessing", () => {
    expect(() => parseReceivePackCommands(Buffer.from("zzzz"))).toThrow();
    expect(() => parseReceivePackCommands(pkt("hello\n"))).toThrow();
    expect(() => parseReceivePackCommands(request("not a command\n"))).toThrow(/bad ref-update/);
  });

  it("flags push certificates", () => {
    expect(parseReceivePackCommands(request("push-cert\0report-status\n")).pushCert).toBe(true);
  });
});

describe("ai/* rule", () => {
  const ok = (ref: string, newSha = B) => refusal({ oldSha: A, newSha, ref }, AI_REF_PREFIX);
  it("allows branches under ai/ only", () => {
    expect(ok("refs/heads/ai/t-1-login")).toBeNull();
    expect(ok("refs/heads/main")).toMatch(/only push branches under ai\//);
    expect(ok("refs/heads/aix/t-1")).not.toBeNull();
    expect(ok("refs/tags/ai/v1")).not.toBeNull();
    expect(ok("refs/heads/feature/ai/x")).not.toBeNull();
  });
  it("refuses deleting even ai/ branches, and odd ref names", () => {
    expect(ok("refs/heads/ai/t-1", Z)).toMatch(/deleting/);
    expect(ok("refs/heads/ai/../main")).toMatch(/invalid/);
  });
  it("honours a narrower per-ticket prefix", () => {
    const narrow = (ref: string) => refusal({ oldSha: A, newSha: B, ref }, "refs/heads/ai/t-7/");
    expect(narrow("refs/heads/ai/t-7/fix")).toBeNull();
    expect(narrow("refs/heads/ai/t-8/fix")).not.toBeNull();
  });
});

describe("rejection response", () => {
  it("reports every ref as rejected, inside side-band 1 when asked", () => {
    const cmds = parseReceivePackCommands(
      request(
        `${A} ${B} refs/heads/main\0report-status side-band-64k\n`,
        `${A} ${B} refs/heads/ai/x\n`,
      ),
    );
    const out = rejectionResponse(cmds, new Map([["refs/heads/main", "nope"]])).toString("latin1");
    expect(out).toContain("\u0001");
    expect(out).toContain("unpack ok\n");
    expect(out).toContain("ng refs/heads/main nope\n");
    expect(out).toContain(
      "ng refs/heads/ai/x rejected because another ref in this push was refused\n",
    );
    expect(out.endsWith("0000")).toBe(true);
  });
});
