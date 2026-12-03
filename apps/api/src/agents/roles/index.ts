import {
  backendArchitect,
  databaseArchitect,
  solutionArchitect,
  technicalLeadConsolidation,
  technicalLeadReview,
} from "./architecture.js";
import { codeReviewer } from "./code-reviewer.js";
import { projectPlanner } from "./planner.js";
import { productManager } from "./product-manager.js";
import type { RoleDefinition } from "./types.js";

/** Every role the platform knows. Developers and reviewers are added in later tickets. */
export const ROLE_DEFINITIONS: RoleDefinition[] = [
  productManager,
  solutionArchitect,
  backendArchitect,
  databaseArchitect,
  technicalLeadReview,
  technicalLeadConsolidation,
  projectPlanner,
  codeReviewer,
];

export type { RoleDefinition } from "./types.js";
