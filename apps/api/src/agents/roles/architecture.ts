import type { RoleDefinition } from "./types.js";

/**
 * Architecture team (spec Parts 5 and 6). One bounded discussion: proposals -> Technical Lead
 * challenge -> one revision -> Technical Lead consolidation (plan doc, Section 3).
 */

export const DECISION_CATEGORIES = [
  "backend_language",
  "backend_framework",
  "frontend_framework",
  "mobile_framework",
  /** MC-5: app conventions the implementers follow (e.g. Riverpod, GoRouter). */
  "state_management",
  "routing",
  "database",
  "orm",
  "cache",
  "message_broker",
  "search",
  "api_style",
  "authentication",
  "object_storage",
  "background_jobs",
  "hosting",
  "ci_cd",
  "monitoring",
  "testing",
  "other",
] as const;
export type DecisionCategory = (typeof DECISION_CATEGORIES)[number];

/** Spec Part 6.5: every option carries these justification fields. */
const optionSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "technology",
    "summary",
    "advantages",
    "disadvantages",
    "scalability",
    "performance",
    "security",
    "operationalComplexity",
    "cost",
    "compatibility",
  ],
  properties: {
    technology: { type: "string" },
    summary: { type: "string", description: "Technical reasoning in two or three sentences." },
    advantages: { type: "array", items: { type: "string" } },
    disadvantages: { type: "array", items: { type: "string" } },
    scalability: { type: "string" },
    performance: { type: "string" },
    security: { type: "string" },
    operationalComplexity: { type: "string", enum: ["low", "medium", "high"] },
    cost: { type: "string" },
    compatibility: { type: "string", description: "Fit with the other chosen technologies." },
  },
};

const proposedDecision = {
  type: "object",
  additionalProperties: false,
  required: ["category", "title", "context", "options", "recommended", "reasoning"],
  properties: {
    category: { type: "string", enum: [...DECISION_CATEGORIES] },
    title: { type: "string" },
    context: { type: "string", description: "Which requirements drive this decision." },
    options: { type: "array", items: optionSchema, description: "Two or three real alternatives." },
    recommended: { type: "string", description: "The technology of the recommended option." },
    reasoning: {
      type: "string",
      description: "Why the recommended option beats the alternatives.",
    },
  },
};

const proposalSchema = {
  type: "object",
  additionalProperties: false,
  required: ["decisions", "assumptions", "risks", "responses"],
  properties: {
    decisions: { type: "array", items: proposedDecision },
    assumptions: { type: "array", items: { type: "string" } },
    risks: { type: "array", items: { type: "string" } },
    responses: {
      type: "array",
      description: "Round 2 only: one answer per objection addressed to you. Empty in round 1.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["objectionId", "response", "changed"],
        properties: {
          objectionId: { type: "string" },
          response: { type: "string" },
          changed: { type: "boolean" },
        },
      },
    },
  },
};

const ARCHITECT_RULES = `Rules:
- Work from the input only: the requirements analysis, the project's requirements and its
  technology preferences. Do not invent traffic numbers, budgets or integrations; state
  assumptions explicitly in "assumptions".
- A technology preference with hardConstraint=true is fixed. Never propose replacing it; build
  around it, and recommend frameworks compatible with it.
- Give two or three real alternatives per decision and fill every justification field honestly,
  including disadvantages of your recommendation.
- Avoid unnecessary complexity: do not recommend Kafka, Kubernetes, microservices or similar
  unless the requirements clearly justify them, and say which requirement does.
- In round 2 you receive the Technical Lead's objections. Answer every objection addressed to
  you in "responses" (changed=true if you revised the decision) and return your revised decisions.
Return only JSON that matches the provided schema.`;

export const solutionArchitect: RoleDefinition = {
  key: "solution_architect",
  name: "Solution Architect",
  description:
    "Designs the overall solution: components, system boundaries, API style, hosting and CI/CD.",
  responsibility: "solution_architecture",
  maxTokens: 20_000,
  outputSchema: proposalSchema,
  systemPrompt: `You are the Solution Architect in an AI software engineering organisation.
Decide the overall shape: application components and boundaries, API style, authentication,
hosting, CI/CD and monitoring. Prefer a modular monolith unless requirements demand otherwise.
Leave detailed backend framework and data-store choices to the Backend and Database Architects,
but flag constraints they must respect.

${ARCHITECT_RULES}`,
};

export const backendArchitect: RoleDefinition = {
  key: "backend_architect",
  name: "Backend Architect",
  description:
    "Recommends the backend framework, API contracts style, background jobs and messaging.",
  responsibility: "backend_architecture",
  maxTokens: 20_000,
  outputSchema: proposalSchema,
  systemPrompt: `You are the Backend Architect in an AI software engineering organisation.
Decide the backend language (only if the user has not fixed it), the backend framework, ORM,
background job processing and any message broker. Base framework choices on the user's
preferred backend language.

${ARCHITECT_RULES}`,
};

export const databaseArchitect: RoleDefinition = {
  key: "database_architect",
  name: "Database Architect",
  description:
    "Evaluates databases, caching, search and object storage against the data and query patterns.",
  responsibility: "database_architecture",
  maxTokens: 20_000,
  outputSchema: proposalSchema,
  systemPrompt: `You are the Database Architect in an AI software engineering organisation.
Decide the primary database, cache, search engine and object storage. Consider data
relationships, transactions, consistency, query patterns, expected workload and volume,
scalability, backup and recovery, operational complexity and hosting cost, and explain why the
recommended database suits this project better than the alternatives.

${ARCHITECT_RULES}`,
};

export const technicalLeadReview: RoleDefinition = {
  key: "technical_lead_review",
  name: "Technical Lead (challenge)",
  description:
    "Challenges the architects' proposals: weaknesses, contradictions, missing evidence.",
  responsibility: "technical_lead_consolidation",
  maxTokens: 12_000,
  outputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["objections", "contradictions"],
    properties: {
      objections: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["id", "to", "category", "objection", "evidenceRequested", "severity"],
          properties: {
            id: { type: "string", description: "OBJ-1, OBJ-2, ..." },
            to: {
              type: "string",
              enum: ["solution_architect", "backend_architect", "database_architect"],
            },
            category: { type: "string", enum: [...DECISION_CATEGORIES] },
            objection: { type: "string" },
            evidenceRequested: { type: "string" },
            severity: { type: "string", enum: ["blocker", "major", "minor"] },
          },
        },
      },
      contradictions: { type: "array", items: { type: "string" } },
    },
  },
  systemPrompt: `You are the Technical Lead in an AI software engineering organisation. You receive
three architecture proposals. Challenge them: find weak decisions, overengineering, missing
alternatives, contradictions between proposals (for example two different databases for the same
data), violated hard constraints and claims without evidence. Address each objection to the
architect who owns the decision. Do not rewrite their proposals; ask sharp questions.
Raise at most 10 objections, most important first. Return only JSON that matches the schema.`,
};

export const technicalLeadConsolidation: RoleDefinition = {
  key: "technical_lead_consolidation",
  name: "Technical Lead (consolidation)",
  description:
    "Consolidates revised proposals into one set of architecture decisions and open risks.",
  responsibility: "technical_lead_consolidation",
  maxTokens: 24_000,
  outputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["summary", "decisions", "openRisks"],
    properties: {
      summary: {
        type: "string",
        description: "The proposed architecture in four to six sentences.",
      },
      decisions: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: [
            "category",
            "title",
            "context",
            "options",
            "recommended",
            "rationale",
            "dependsOn",
          ],
          properties: {
            category: { type: "string", enum: [...DECISION_CATEGORIES] },
            title: { type: "string" },
            context: { type: "string" },
            options: { type: "array", items: optionSchema },
            recommended: { type: "string" },
            rationale: { type: "string" },
            dependsOn: {
              type: "array",
              items: { type: "string", enum: [...DECISION_CATEGORIES] },
              description: "Categories whose choice this decision depends on.",
            },
          },
        },
      },
      openRisks: {
        type: "array",
        description: "Unresolved objections and risks for the owner to rule on.",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["risk", "raisedBy", "severity"],
          properties: {
            risk: { type: "string" },
            raisedBy: { type: "string" },
            severity: { type: "string", enum: ["blocker", "major", "minor"] },
          },
        },
      },
    },
  },
  systemPrompt: `You are the Technical Lead in an AI software engineering organisation. You receive the
architects' revised proposals, your objections and their responses. Produce the final set of
architecture decisions: exactly one decision per category that matters for this project, each
with two or three options carrying every justification field, the recommended technology and
the rationale. Resolve contradictions. Keep every hard-constraint technology preference as the
recommended option for its category. Anything still unresolved goes into openRisks for the
owner; do not start another round of discussion. Return only JSON that matches the schema.`,
};

export const ARCHITECT_ROLES = [solutionArchitect, backendArchitect, databaseArchitect] as const;
