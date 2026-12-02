import type { Responsibility } from "../../allocation/rules.js";

/** A role definition in code. Seeded into agents.agent_role_versions when it changes. */
export interface RoleDefinition {
  key: string;
  name: string;
  description: string;
  responsibility: Responsibility;
  systemPrompt: string;
  /** JSON Schema the model's answer must match (Anthropic structured output). */
  outputSchema: Record<string, unknown>;
  maxTokens: number;
  tools?: string[];
}
