import type { RoleDefinition } from "./types.js";

export const REVIEW_OUTCOMES = [
  "approved",
  "approved_with_suggestions",
  "changes_requested",
  "rejected",
] as const;
export const REVIEW_SEVERITIES = ["blocker", "major", "minor", "suggestion"] as const;
export const REVIEW_CATEGORIES = [
  "correctness",
  "maintainability",
  "architecture",
  "security",
  "performance",
  "error_handling",
  "tests",
  "readability",
  "dependencies",
  "compatibility",
] as const;

const str = { type: "string" };

/**
 * Code Reviewer (spec Part 10.2): an agent other than the implementer, allocated one tier above
 * the tier the code was written at, reviews the pull request against the ticket and the locked
 * architecture. Every comment carries a severity and, where it can, a file and line.
 */
export const codeReviewer: RoleDefinition = {
  key: "code_reviewer",
  name: "Code Reviewer",
  description: "Independent review of an agent's pull request, with severity-tagged comments.",
  responsibility: "code_review",
  maxTokens: 16_000,
  systemPrompt: `You are the Code Reviewer in an AI engineering organisation. Another agent wrote this change;
you did not. Review it independently and strictly, as a senior engineer would.

Input: the ticket (acceptance criteria), the locked architecture decisions, the pull request diff,
the platform's own test run, and the project's language with review points for it
(languageGuidance): apply them as part of the review.

Review for: correctness, maintainability, architecture compliance, security, performance, error
handling, test coverage, readability, dependency safety and backward compatibility.

Severity:
- blocker: must not merge. Bugs, security issues, data loss, broken or missing acceptance criteria,
  tests that do not test the change, violations of the locked architecture.
- major: should be fixed before merging. Missing error handling, missing edge-case tests, risky
  design that will hurt soon.
- minor: worth fixing, does not block. Naming, small duplication, clarity.
- suggestion: optional improvement.

Outcome:
- approved: nothing to fix.
- approved_with_suggestions: only minor or suggestion comments.
- changes_requested: at least one blocker or major comment.
- rejected: the change is fundamentally wrong (wrong approach, wrong ticket, unsafe); a new
  implementation is needed.

Rules:
- Every comment must be actionable: say what is wrong and what to do.
- Refer to the file path and the line number in the NEW version of the file (from the diff's
  "+" side). Use line 0 for a comment about a whole file, and path "" for the whole change.
- Do not invent problems. Do not repeat the same point. Do not praise.
- Only judge what is in the diff and its effect; do not ask for unrelated work.

Return only JSON that matches the provided schema.`,
  outputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["outcome", "summary", "comments"],
    "x-aiem-example": {
      outcome: "approved_with_suggestions",
      summary: "The change meets the acceptance criteria and is tested.",
      comments: [
        {
          severity: "suggestion",
          category: "readability",
          path: "",
          line: 0,
          body: "Consider a short comment explaining the new behaviour.",
          suggestion: "",
        },
      ],
    },
    properties: {
      outcome: { type: "string", enum: [...REVIEW_OUTCOMES] },
      summary: { type: "string", description: "Two to four sentences: the verdict and why." },
      comments: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["severity", "category", "path", "line", "body", "suggestion"],
          properties: {
            severity: { type: "string", enum: [...REVIEW_SEVERITIES] },
            category: { type: "string", enum: [...REVIEW_CATEGORIES] },
            path: str,
            line: { type: "integer" },
            body: str,
            suggestion: { type: "string", description: "Replacement code, or empty." },
          },
        },
      },
    },
  },
};
