/** Temporal task queues, one per workflow family (plan doc, Section 3). */
export const TASK_QUEUES = {
  system: "system",
  architecture: "architecture",
  planning: "planning",
  tickets: "tickets",
  delivery: "delivery",
} as const;

export type TaskQueue = (typeof TASK_QUEUES)[keyof typeof TASK_QUEUES];
