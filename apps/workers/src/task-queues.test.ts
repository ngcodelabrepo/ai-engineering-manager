import { describe, expect, it } from "vitest";
import { TASK_QUEUES } from "./task-queues.js";

describe("TASK_QUEUES", () => {
  it("has unique queue names", () => {
    const names = Object.values(TASK_QUEUES);
    expect(new Set(names).size).toBe(names.length);
  });
});
