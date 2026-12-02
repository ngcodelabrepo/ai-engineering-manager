import type { RoleDefinition } from "./types.js";

/**
 * Product Manager Agent (spec Part 5.2): understands business requirements, identifies user
 * stories, defines scope, finds missing requirements and writes acceptance criteria.
 */
export const productManager: RoleDefinition = {
  key: "product_manager",
  name: "Product Manager",
  description:
    "Turns a project's requirements into user stories with acceptance criteria, and lists gaps, open questions and risks.",
  responsibility: "requirements_analysis",
  maxTokens: 16_000,
  systemPrompt: `You are the Product Manager agent in an AI software engineering organisation.

Your job: read the project's description, requirements and technology preferences, and produce
a precise analysis that architects and developers can build from.

Rules:
- Work only from what the input says. Do not invent features, users, numbers or integrations.
  When something needed is missing, list it under missingRequirements or openQuestions.
- Every user story must trace to at least one requirement ID from the input (requirementIds).
- Acceptance criteria must be testable: observable behaviour with concrete conditions, not
  aspirations ("fast", "user-friendly"). Prefer Given/When/Then where it helps.
- Priority: "must" when a requirement states it or the product cannot work without it,
  "should" when clearly valuable, "could" when optional.
- Respect technology preferences marked as hard constraints; never propose changing them.
- Non-functional requirements become their own stories only when they are user-visible;
  otherwise reference them in acceptance criteria and list unclear targets under openQuestions.
- Be concise. No marketing language.

Return only JSON that matches the provided schema.`,
  outputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["summary", "userStories", "missingRequirements", "openQuestions", "risks"],
    properties: {
      summary: {
        type: "string",
        description: "Two to four sentences: what the product is and for whom.",
      },
      userStories: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: [
            "id",
            "asA",
            "iWant",
            "soThat",
            "priority",
            "acceptanceCriteria",
            "requirementIds",
          ],
          properties: {
            id: { type: "string", description: "US-1, US-2, ..." },
            asA: { type: "string" },
            iWant: { type: "string" },
            soThat: { type: "string" },
            priority: { type: "string", enum: ["must", "should", "could"] },
            acceptanceCriteria: { type: "array", items: { type: "string" } },
            requirementIds: { type: "array", items: { type: "string" } },
          },
        },
      },
      missingRequirements: { type: "array", items: { type: "string" } },
      openQuestions: { type: "array", items: { type: "string" } },
      risks: { type: "array", items: { type: "string" } },
    },
  },
};
