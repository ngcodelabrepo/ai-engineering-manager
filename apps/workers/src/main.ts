/**
 * Temporal worker entry point. The Temporal SDK, task queues and the first
 * sample workflow arrive in ticket M0-7; this placeholder keeps the package
 * buildable and testable in the monorepo from M0-1.
 */
import { TASK_QUEUES } from "./task-queues.js";

console.log(`workers: task queues reserved -> ${Object.values(TASK_QUEUES).join(", ")}`);
