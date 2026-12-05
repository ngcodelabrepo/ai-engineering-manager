import { describe, expect, it, vi } from "vitest";
import { LiveLog } from "./live-log.js";

describe("live run log", () => {
  it("writes the tail at most once per interval while the run works, and stops cleanly", async () => {
    vi.useFakeTimers();
    const writes: string[] = [];
    const log = new LiveLog("", 20, async (t) => {
      writes.push(t);
    });
    log.note("one");
    log.append("two ");
    log.append("three");
    expect(writes).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(writes).toEqual(["one\ntwo three"]);
    log.note(" and a much longer line");
    await vi.advanceTimersByTimeAsync(1000);
    expect(writes[1]).toHaveLength(20 + "[...]\n".length);
    log.note("late");
    const final = await log.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(writes).toHaveLength(2);
    expect(final.endsWith("late\n")).toBe(true);
    vi.useRealTimers();
  });
});
