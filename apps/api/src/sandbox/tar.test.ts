import { describe, expect, it } from "vitest";
import { readTar, safeRelative, writeTar } from "./tar.js";

describe("tar", () => {
  it("round-trips files, including nested and long paths", () => {
    const long = `${"d".repeat(90)}/${"e".repeat(60)}/file.txt`;
    const tar = writeTar({ "a.txt": "hello", "src/b.ts": Buffer.from([1, 2, 3]), [long]: "deep" });
    const files = readTar(tar);
    expect(files.get("a.txt")?.toString()).toBe("hello");
    expect([...(files.get("src/b.ts") ?? [])]).toEqual([1, 2, 3]);
    expect(files.get(long)?.toString()).toBe("deep");
    expect(tar.length % 512).toBe(0);
  });

  it("refuses paths that escape the workspace", () => {
    expect(() => safeRelative("../etc/passwd")).toThrow();
    expect(() => safeRelative("a/../../b")).toThrow();
    expect(() => writeTar({ "/../x": "y" })).toThrow();
    expect(safeRelative("/a//./b")).toBe("a/b");
  });
});
