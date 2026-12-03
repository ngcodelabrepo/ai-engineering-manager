/** Input of a ticket run workflow (kept apart so the workflow bundle imports no Nest code). */
export interface TicketRunInput {
  orgId: string;
  runId: string;
}
