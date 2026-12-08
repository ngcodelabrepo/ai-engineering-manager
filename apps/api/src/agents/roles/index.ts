import {
  backendArchitect,
  databaseArchitect,
  solutionArchitect,
  technicalLeadConsolidation,
  technicalLeadReview,
} from "./architecture.js";
import { IMPLEMENTERS, implementerRole } from "../../execution/implementers.js";
import { codeReviewer } from "./code-reviewer.js";
import { projectPlanner } from "./planner.js";
import { productManager } from "./product-manager.js";
import type { RoleDefinition } from "./types.js";

/** Every role the platform knows; implementers (MC-5) by language. */
export const ROLE_DEFINITIONS: RoleDefinition[] = [
  productManager,
  solutionArchitect,
  backendArchitect,
  databaseArchitect,
  technicalLeadReview,
  technicalLeadConsolidation,
  projectPlanner,
  codeReviewer,
  ...IMPLEMENTERS.map(implementerRole),
];

export type { RoleDefinition } from "./types.js";
