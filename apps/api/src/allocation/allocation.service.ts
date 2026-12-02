import { Inject, Injectable, UnprocessableEntityException } from "@nestjs/common";
import { desc, eq } from "drizzle-orm";
import { DB, type Db } from "../db/client.js";
import { allocationDecisions } from "../models/models.schema.js";
import { ModelsService } from "../models/models.service.js";
import {
  AllocationError,
  boostEffort,
  decideTier,
  type AllocationInput,
  type Effort,
} from "./rules.js";

export interface Allocation {
  /** Set when the decision was stored; absent for previews. */
  id?: string;
  tier: 1 | 2 | 3 | 4;
  /** "provider/model_id" to call first. */
  model: string;
  /** Next models to try if the first is unavailable, in order. */
  fallbacks: string[];
  effort: Effort;
  humanApprovalRequired: boolean;
  reasons: string[];
}

/**
 * Model Allocation Service (plan doc, Section 4). Agents never name a model: workflows call
 * allocate() with the responsibility and risk, and get back a model, effort and the reasons.
 */
@Injectable()
export class AllocationService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ModelsService) private readonly models: ModelsService,
  ) {}

  /** Decides without storing anything (for the UI and dry runs). */
  async preview(orgId: string, input: AllocationInput): Promise<Allocation> {
    let decision;
    try {
      decision = decideTier(input);
    } catch (err) {
      if (err instanceof AllocationError) throw new UnprocessableEntityException(err.message);
      throw err;
    }
    const policy = await this.models.effectivePolicy(orgId, decision.tier);
    const [model, ...fallbacks] = policy.models;
    if (!model) {
      throw new UnprocessableEntityException(
        `no active model configured for tier ${decision.tier}; check the tier policy`,
      );
    }
    const effort = boostEffort(policy.effort, decision.effortBoost);
    return {
      tier: decision.tier,
      model,
      fallbacks,
      effort,
      humanApprovalRequired: decision.humanApprovalRequired,
      reasons: [
        ...decision.reasons,
        `tier ${decision.tier} policy (${policy.source}): ${policy.models.join(" -> ")} at ${policy.effort}` +
          (effort !== policy.effort ? `, raised to ${effort}` : ""),
      ],
    };
  }

  /** Decides and stores the decision with its reasons. */
  async allocate(
    orgId: string,
    input: AllocationInput,
    subject?: { type: string; id: string },
  ): Promise<Allocation> {
    const a = await this.preview(orgId, input);
    const [row] = await this.db
      .insert(allocationDecisions)
      .values({
        orgId,
        responsibility: input.responsibility,
        input: { ...input },
        tier: a.tier,
        model: a.model,
        fallbacks: a.fallbacks,
        effort: a.effort,
        humanApprovalRequired: a.humanApprovalRequired,
        reasons: a.reasons,
        subjectType: subject?.type,
        subjectId: subject?.id,
      })
      .returning({ id: allocationDecisions.id });
    return { ...a, id: row!.id };
  }

  recent(orgId: string, limit = 50) {
    return this.db
      .select()
      .from(allocationDecisions)
      .where(eq(allocationDecisions.orgId, orgId))
      .orderBy(desc(allocationDecisions.createdAt), desc(allocationDecisions.id))
      .limit(Math.min(Math.max(limit, 1), 200));
  }
}
