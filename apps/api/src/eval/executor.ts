/** Runs one evaluation case: implements the ticket and returns its ticket run id when done. */
export interface EvalCaseExecutor {
  run(args: { orgId: string; ticketId: string; userId: string }): Promise<string>;
}

/** Nest token: a replacement executor (tests); null means the real one (ticket runs). */
export const EVAL_EXECUTOR = Symbol("EVAL_EXECUTOR");
