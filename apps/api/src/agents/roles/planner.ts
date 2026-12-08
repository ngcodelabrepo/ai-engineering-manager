import type { RoleDefinition } from "./types.js";

const str = { type: "string" };
const strings = { type: "array", items: str };

/** A small valid plan the fake model returns (stripped before real API calls). */
const FAKE_PLAN = {
  summary: "Deliver ordering first, then payments.",
  milestones: [{ key: "M1", title: "Ordering MVP", goal: "Customers can place an order." }],
  epics: [
    {
      key: "E1",
      milestoneKey: "M1",
      title: "Backend foundation",
      description: "API and data model.",
    },
    { key: "E2", milestoneKey: "M1", title: "Ordering", description: "Place and track orders." },
  ],
  tickets: [
    [
      "T-1",
      "E1",
      "",
      "Set up the API service and database schema",
      [],
      "high",
      "medium",
      "backend_developer",
    ],
    ["T-2", "E2", "", "Order placement endpoint", ["T-1"], "high", "medium", "backend_developer"],
    ["T-3", "E2", "", "Order screen in the app", ["T-2"], "medium", "low", "frontend_developer"],
  ].map(([key, epicKey, parentKey, title, dependsOn, priority, complexity, role]) => ({
    key,
    epicKey,
    parentKey,
    title,
    description: `${title}.`,
    businessContext: "Customers need to order food.",
    technicalContext: "Follows the locked architecture.",
    acceptanceCriteria: [`${title} works as described, with tests.`],
    dependsOn,
    priority,
    complexity,
    assignedRole: role,
    requiredSkills: ["TypeScript"],
    deliverables: ["Code", "Tests"],
    testingRequirements: ["Unit tests"],
    reviewRequirements: ["Code review"],
    service: role === "frontend_developer" ? "web" : "api",
    userStoryIds: ["US-1"],
  })),
};

/**
 * Project Manager agent, planning (spec Part 8.1): turns the locked architecture and the user
 * stories into milestones, epics and development tickets with dependencies. The platform
 * validates the result (references, cycles) before saving; it never trusts the graph as given.
 */
export const projectPlanner: RoleDefinition = {
  key: "project_planner",
  name: "Project Manager (planning)",
  description:
    "Breaks the approved architecture and user stories into milestones, epics and dependent tickets.",
  responsibility: "project_planning",
  maxTokens: 32_000,
  systemPrompt: `You are the Project Manager agent in an AI software engineering organisation, planning delivery.

Input: the project, its requirements, the user stories, and the APPROVED, LOCKED architecture
(every technology decision is final). Produce milestones, epics and development tickets.

Rules:
- Build exactly on the locked architecture. Never change or question a decided technology.
- Keys: milestones "M1", "M2"...; epics "E1", "E2"...; tickets "T-1", "T-2"... Unique.
- Every epic belongs to one milestone; every ticket to one epic. Milestones are ordered.
- dependsOn lists ticket keys that must be finished first. Only real technical prerequisites:
  leave independent work parallel. No cycles, no self-dependencies, only keys you defined.
- parentKey is "" unless the ticket is a sub-task of another ticket.
- A ticket is one reviewable pull request: one service, a few files to a few hundred lines.
  Split anything larger.
- complexity: "low" (routine), "medium" (normal feature), "high" (tricky or risky).
  priority: "critical" for the critical path or security, then "high", "medium", "low".
- assignedRole: one of backend_developer, frontend_developer, mobile_developer,
  flutter_developer, database_engineer, devops_engineer, qa_engineer, security_engineer.
  Use flutter_developer for work in a Dart / Flutter app.
- Acceptance criteria and testing requirements must be concrete and testable.
- Every ticket traces to user story IDs where one applies (userStoryIds).
- Include setup, data, security, testing and deployment work the stories imply.
- Be concise. No marketing language.

Return only JSON that matches the provided schema.`,
  outputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["summary", "milestones", "epics", "tickets"],
    "x-aiem-example": FAKE_PLAN,
    properties: {
      summary: { type: "string", description: "Delivery approach in two to four sentences." },
      milestones: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["key", "title", "goal"],
          properties: { key: str, title: str, goal: str },
        },
      },
      epics: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["key", "milestoneKey", "title", "description"],
          properties: { key: str, milestoneKey: str, title: str, description: str },
        },
      },
      tickets: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: [
            "key",
            "epicKey",
            "parentKey",
            "title",
            "description",
            "businessContext",
            "technicalContext",
            "acceptanceCriteria",
            "dependsOn",
            "priority",
            "complexity",
            "assignedRole",
            "requiredSkills",
            "deliverables",
            "testingRequirements",
            "reviewRequirements",
            "service",
            "userStoryIds",
          ],
          properties: {
            key: str,
            epicKey: str,
            parentKey: str,
            title: str,
            description: str,
            businessContext: str,
            technicalContext: str,
            acceptanceCriteria: strings,
            dependsOn: strings,
            priority: { type: "string", enum: ["critical", "high", "medium", "low"] },
            complexity: { type: "string", enum: ["low", "medium", "high"] },
            assignedRole: str,
            requiredSkills: strings,
            deliverables: strings,
            testingRequirements: strings,
            reviewRequirements: strings,
            service: str,
            userStoryIds: strings,
          },
        },
      },
    },
  },
};
