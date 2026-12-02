import { productManager } from "./product-manager.js";
import type { RoleDefinition } from "./types.js";

/** Every role the platform knows. Architects and developers are added in later tickets. */
export const ROLE_DEFINITIONS: RoleDefinition[] = [productManager];

export type { RoleDefinition } from "./types.js";
