import {
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
  type OnApplicationBootstrap,
} from "@nestjs/common";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { AuditService } from "../audit/audit.service.js";
import { DB, type Db } from "../db/client.js";
import { models, tierPolicies, type ModelRow } from "./models.schema.js";
import { DEFAULT_TIER_POLICIES, SEED_MODELS, type SeedModel } from "./seed.js";

export type Tier = 1 | 2 | 3 | 4;
export type Effort = "low" | "medium" | "high" | "max";
export const EFFORTS: readonly Effort[] = ["low", "medium", "high", "max"];

export interface EffectivePolicy {
  tier: Tier;
  /** "provider/model_id", first choice first; only active registry models. */
  models: string[];
  effort: Effort;
  source: "default" | "organization";
}

export const modelRef = (m: Pick<ModelRow, "provider" | "modelId">) => `${m.provider}/${m.modelId}`;

@Injectable()
export class ModelsService implements OnApplicationBootstrap {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.seed();
  }

  /**
   * Idempotent: inserts missing seed models, refreshes seed-sourced rows (never admin-edited
   * ones) and creates the platform default tier policies if they don't exist yet.
   */
  async seed(seedModels: SeedModel[] = SEED_MODELS): Promise<void> {
    for (const m of seedModels) {
      await this.db
        .insert(models)
        .values({ ...m, source: "seed" })
        .onConflictDoUpdate({
          target: [models.provider, models.modelId],
          set: {
            displayName: m.displayName,
            contextWindow: m.contextWindow,
            maxOutputTokens: m.maxOutputTokens,
            pricing: m.pricing,
            capabilities: m.capabilities,
            updatedAt: sql`now()`,
          },
          setWhere: sql`${models.source} = 'seed'`,
        });
    }
    for (const p of DEFAULT_TIER_POLICIES) {
      await this.db
        .insert(tierPolicies)
        .values({ orgId: null, tier: p.tier, models: p.models, effort: p.effort })
        .onConflictDoNothing({
          target: tierPolicies.tier,
          where: sql`${tierPolicies.orgId} is null`,
        });
    }
  }

  listModels(): Promise<ModelRow[]> {
    return this.db.select().from(models).orderBy(asc(models.provider), asc(models.displayName));
  }

  async getModel(ref: string): Promise<ModelRow | undefined> {
    const [provider, modelId] = ref.split("/");
    if (!provider || !modelId) return undefined;
    const [row] = await this.db
      .select()
      .from(models)
      .where(and(eq(models.provider, provider), eq(models.modelId, modelId)));
    return row;
  }

  /** The policy that applies to an organisation for one tier (its override, else the default). */
  async effectivePolicy(orgId: string, tier: Tier): Promise<EffectivePolicy> {
    const rows = await this.db
      .select()
      .from(tierPolicies)
      .where(
        and(
          eq(tierPolicies.tier, tier),
          sql`(${tierPolicies.orgId} = ${orgId} or ${tierPolicies.orgId} is null)`,
        ),
      );
    const own = rows.find((r) => r.orgId === orgId);
    const chosen = own ?? rows.find((r) => r.orgId === null);
    if (!chosen) throw new Error(`no tier policy for tier ${tier}; registry not seeded`);
    const active = new Set(
      (await this.db.select().from(models).where(eq(models.status, "active"))).map(modelRef),
    );
    return {
      tier,
      models: chosen.models.filter((m) => active.has(m)),
      effort: chosen.effort,
      source: own ? "organization" : "default",
    };
  }

  async effectivePolicies(orgId: string): Promise<EffectivePolicy[]> {
    return Promise.all(([1, 2, 3, 4] as const).map((t) => this.effectivePolicy(orgId, t)));
  }

  /** Sets an organisation's override for one tier. Every model must exist and be active. */
  async setOrgPolicy(
    orgId: string,
    actorId: string,
    tier: Tier,
    input: { models: string[]; effort: Effort },
  ): Promise<EffectivePolicy> {
    if (input.models.length === 0 || input.models.length > 5) {
      throw new UnprocessableEntityException("models must list 1 to 5 models");
    }
    if (new Set(input.models).size !== input.models.length) {
      throw new UnprocessableEntityException("models must not repeat");
    }
    for (const ref of input.models) {
      const m = await this.getModel(ref);
      if (!m) throw new UnprocessableEntityException(`unknown model ${ref}`);
      if (m.status !== "active")
        throw new UnprocessableEntityException(`model ${ref} is ${m.status}`);
    }
    const before = await this.effectivePolicy(orgId, tier);
    await this.db.transaction(async (tx) => {
      await tx
        .insert(tierPolicies)
        .values({ orgId, tier, models: input.models, effort: input.effort })
        .onConflictDoUpdate({
          target: [tierPolicies.orgId, tierPolicies.tier],
          targetWhere: sql`${tierPolicies.orgId} is not null`,
          set: { models: input.models, effort: input.effort, updatedAt: sql`now()` },
        });
      await this.audit.append(tx, {
        orgId,
        actor: { type: "user", id: actorId },
        action: "tier_policy.set",
        subject: { type: "tier_policy", id: `${orgId}:${tier}` },
        payload: { tier, from: { models: before.models, effort: before.effort }, to: input },
      });
    });
    return this.effectivePolicy(orgId, tier);
  }

  /** Removes an organisation's override so the platform default applies again. */
  async resetOrgPolicy(orgId: string, actorId: string, tier: Tier): Promise<EffectivePolicy> {
    await this.db.transaction(async (tx) => {
      const deleted = await tx
        .delete(tierPolicies)
        .where(and(eq(tierPolicies.orgId, orgId), eq(tierPolicies.tier, tier)))
        .returning();
      if (deleted.length === 0) throw new NotFoundException("no override for this tier");
      await this.audit.append(tx, {
        orgId,
        actor: { type: "user", id: actorId },
        action: "tier_policy.reset",
        subject: { type: "tier_policy", id: `${orgId}:${tier}` },
        payload: { tier },
      });
    });
    return this.effectivePolicy(orgId, tier);
  }

  /** Platform-default policies (org_id NULL), for display. */
  defaultPolicies() {
    return this.db
      .select()
      .from(tierPolicies)
      .where(isNull(tierPolicies.orgId))
      .orderBy(asc(tierPolicies.tier));
  }
}
