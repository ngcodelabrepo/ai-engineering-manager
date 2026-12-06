import { AUTONOMY_MODES, type AutonomyMode } from "@aiem/shared";
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { and, asc, desc, eq, lt, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { AuditService } from "../audit/audit.service.js";
import { DB, type Db } from "../db/client.js";
import { uuidv7 } from "../db/uuid.js";
import { STORAGE, type Storage } from "../storage/storage.js";
import {
  attachments,
  PROJECT_STATUSES,
  projects,
  REQUIREMENT_KINDS,
  requirements,
  TECH_LAYERS,
  techPreferences,
  type Attachment,
  type Project,
  type Requirement,
  type TechPreference,
} from "./projects.schema.js";

type ProjectStatus = (typeof PROJECT_STATUSES)[number];
type RequirementKind = (typeof REQUIREMENT_KINDS)[number];
type TechLayer = (typeof TECH_LAYERS)[number];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;

export const isAutonomyMode = (v: unknown): v is AutonomyMode =>
  (AUTONOMY_MODES as readonly unknown[]).includes(v);
export const isProjectStatus = (v: unknown): v is ProjectStatus =>
  (PROJECT_STATUSES as readonly unknown[]).includes(v);
export const isRequirementKind = (v: unknown): v is RequirementKind =>
  (REQUIREMENT_KINDS as readonly unknown[]).includes(v);
export const isTechLayer = (v: unknown): v is TechLayer =>
  (TECH_LAYERS as readonly unknown[]).includes(v);

/** Postgres unique-violation error code. */
function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === "23505" || e?.cause?.code === "23505";
}

@Injectable()
export class ProjectsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE) private readonly storage: Storage,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  private record(
    tx: Parameters<AuditService["append"]>[0],
    orgId: string,
    userId: string,
    action: string,
    subject: { type: string; id: string },
    payload: Record<string, unknown>,
  ) {
    return this.audit.append(tx, {
      orgId,
      actor: { type: "user", id: userId },
      action,
      subject,
      payload,
    });
  }

  // ---- projects -------------------------------------------------------------------------

  async create(
    orgId: string,
    userId: string,
    input: { name: string; description?: string; autonomyMode?: AutonomyMode },
  ): Promise<Project> {
    return this.db.transaction(async (tx) => {
      const [project] = await tx
        .insert(projects)
        .values({
          orgId,
          name: input.name,
          description: input.description ?? "",
          autonomyMode: input.autonomyMode ?? "supervised",
          createdBy: userId,
        })
        .returning();
      await this.record(
        tx,
        orgId,
        userId,
        "project.created",
        { type: "project", id: project!.id },
        {
          name: project!.name,
          autonomyMode: project!.autonomyMode,
        },
      );
      return project!;
    });
  }

  list(orgId: string): Promise<Project[]> {
    return this.db
      .select()
      .from(projects)
      .where(eq(projects.orgId, orgId))
      .orderBy(desc(projects.createdAt));
  }

  /** Every project lookup is scoped by organisation: another org's project is a 404. */
  async get(orgId: string, projectId: string): Promise<Project> {
    if (!UUID.test(projectId)) throw new NotFoundException("project not found");
    const [project] = await this.db
      .select()
      .from(projects)
      .where(and(eq(projects.orgId, orgId), eq(projects.id, projectId)));
    if (!project) throw new NotFoundException("project not found");
    return project;
  }

  async update(
    orgId: string,
    projectId: string,
    userId: string,
    patch: {
      name?: string;
      description?: string;
      autonomyMode?: AutonomyMode;
      status?: ProjectStatus;
    },
  ): Promise<Project> {
    const before = await this.get(orgId, projectId);
    // MB-8: leaving autonomous mode goes through its settings too, so the two never disagree.
    if (
      before.autonomyMode === "autonomous" &&
      patch.autonomyMode !== undefined &&
      patch.autonomyMode !== "autonomous"
    ) {
      throw new ConflictException({
        code: "use_autonomy_settings",
        message: "Turn autonomous mode off in the project's autonomy settings.",
      });
    }
    return this.db.transaction(async (tx) => {
      const [project] = await tx
        .update(projects)
        .set({ ...patch, updatedAt: sql`now()` })
        .where(and(eq(projects.orgId, orgId), eq(projects.id, projectId)))
        .returning();
      const changed = Object.fromEntries(
        Object.entries(patch)
          .filter(([k, v]) => v !== undefined && before[k as keyof Project] !== v)
          .map(([k, v]) => [k, { from: before[k as keyof Project], to: v }]),
      );
      await this.record(
        tx,
        orgId,
        userId,
        "project.updated",
        { type: "project", id: projectId },
        {
          changed,
        },
      );
      return project!;
    });
  }

  // ---- requirements (versioned, append-only) --------------------------------------------

  async addRequirement(
    orgId: string,
    projectId: string,
    userId: string,
    input: { kind: RequirementKind; body: string },
  ): Promise<Requirement> {
    await this.get(orgId, projectId);
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(requirements)
        .values({
          requirementId: uuidv7(),
          projectId,
          kind: input.kind,
          version: 1,
          body: input.body,
          createdBy: userId,
        })
        .returning();
      await this.record(
        tx,
        orgId,
        userId,
        "requirement.added",
        { type: "requirement", id: row!.requirementId },
        {
          projectId,
          kind: row!.kind,
          version: 1,
        },
      );
      return row!;
    });
  }

  /** An edit never changes an existing row: it inserts the next version. */
  async editRequirement(
    orgId: string,
    projectId: string,
    requirementId: string,
    userId: string,
    input: { body: string; kind?: RequirementKind },
  ): Promise<Requirement> {
    const latest = await this.latestVersion(orgId, projectId, requirementId);
    try {
      return await this.db.transaction(async (tx) => {
        const [row] = await tx
          .insert(requirements)
          .values({
            requirementId,
            projectId,
            kind: input.kind ?? latest.kind,
            version: latest.version + 1,
            body: input.body,
            createdBy: userId,
          })
          .returning();
        await this.record(
          tx,
          orgId,
          userId,
          "requirement.edited",
          { type: "requirement", id: requirementId },
          {
            projectId,
            kind: row!.kind,
            version: row!.version,
          },
        );
        return row!;
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException("requirement was edited concurrently; reload and retry");
      }
      throw err;
    }
  }

  /** Latest version of each requirement in the project. */
  async listRequirements(orgId: string, projectId: string): Promise<Requirement[]> {
    await this.get(orgId, projectId);
    const rows = await this.db
      .selectDistinctOn([requirements.requirementId])
      .from(requirements)
      .where(eq(requirements.projectId, projectId))
      .orderBy(requirements.requirementId, desc(requirements.version));
    return rows.sort((a, b) => a.requirementId.localeCompare(b.requirementId));
  }

  /** All versions of one requirement, oldest first. */
  async requirementHistory(
    orgId: string,
    projectId: string,
    requirementId: string,
  ): Promise<Requirement[]> {
    await this.get(orgId, projectId);
    if (!UUID.test(requirementId)) throw new NotFoundException("requirement not found");
    const rows = await this.db
      .select()
      .from(requirements)
      .where(
        and(eq(requirements.projectId, projectId), eq(requirements.requirementId, requirementId)),
      )
      .orderBy(asc(requirements.version));
    if (rows.length === 0) throw new NotFoundException("requirement not found");
    return rows;
  }

  private async latestVersion(
    orgId: string,
    projectId: string,
    requirementId: string,
  ): Promise<Requirement> {
    const history = await this.requirementHistory(orgId, projectId, requirementId);
    return history[history.length - 1]!;
  }

  // ---- technology preferences -----------------------------------------------------------

  async setTechPreference(
    orgId: string,
    projectId: string,
    userId: string,
    input: { layer: TechLayer; preference: string; isHardConstraint: boolean },
  ): Promise<TechPreference> {
    await this.get(orgId, projectId);
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(techPreferences)
        .values({ projectId, ...input })
        .onConflictDoUpdate({
          target: [techPreferences.projectId, techPreferences.layer],
          set: {
            preference: input.preference,
            isHardConstraint: input.isHardConstraint,
            updatedAt: sql`now()`,
          },
        })
        .returning();
      await this.record(
        tx,
        orgId,
        userId,
        "tech_preference.set",
        { type: "project", id: projectId },
        {
          layer: input.layer,
          preference: input.preference,
          isHardConstraint: input.isHardConstraint,
        },
      );
      return row!;
    });
  }

  async listTechPreferences(orgId: string, projectId: string): Promise<TechPreference[]> {
    await this.get(orgId, projectId);
    return this.db
      .select()
      .from(techPreferences)
      .where(eq(techPreferences.projectId, projectId))
      .orderBy(techPreferences.layer);
  }

  // ---- attachments ----------------------------------------------------------------------

  /**
   * Records an attachment and returns a presigned URL for the client to upload the file
   * directly to object storage; the API never streams file bodies.
   */
  async createAttachment(
    orgId: string,
    projectId: string,
    userId: string,
    input: { fileName: string; contentType: string; sizeBytes: number },
  ): Promise<{ attachment: Attachment; uploadUrl: string }> {
    await this.get(orgId, projectId);
    if (input.sizeBytes <= 0 || input.sizeBytes > MAX_ATTACHMENT_BYTES) {
      throw new UnprocessableEntityException(
        `sizeBytes must be between 1 and ${MAX_ATTACHMENT_BYTES}`,
      );
    }
    const safeName = input.fileName.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120);
    const storageKey = `orgs/${orgId}/projects/${projectId}/attachments/${randomUUID()}/${safeName}`;
    const uploadUrl = await this.storage.presignPut(storageKey, input.contentType, input.sizeBytes);
    const attachment = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(attachments)
        .values({ projectId, ...input, storageKey, uploadedBy: userId })
        .returning();
      await this.record(
        tx,
        orgId,
        userId,
        "attachment.requested",
        { type: "attachment", id: row!.id },
        {
          projectId,
          fileName: row!.fileName,
          sizeBytes: row!.sizeBytes,
        },
      );
      return row!;
    });
    return { attachment, uploadUrl };
  }

  async listAttachments(orgId: string, projectId: string): Promise<Attachment[]> {
    await this.get(orgId, projectId);
    return this.db
      .select()
      .from(attachments)
      .where(eq(attachments.projectId, projectId))
      .orderBy(desc(attachments.createdAt));
  }

  /**
   * Marks an attachment uploaded once the object exists in storage with the declared size.
   * Idempotent: confirming an already-uploaded attachment returns it unchanged.
   */
  async confirmAttachment(
    orgId: string,
    projectId: string,
    attachmentId: string,
    userId: string,
  ): Promise<Attachment> {
    await this.get(orgId, projectId);
    if (!UUID.test(attachmentId)) throw new NotFoundException("attachment not found");
    const [row] = await this.db
      .select()
      .from(attachments)
      .where(and(eq(attachments.projectId, projectId), eq(attachments.id, attachmentId)));
    if (!row) throw new NotFoundException("attachment not found");
    if (row.status === "uploaded") return row;

    const object = await this.storage.head(row.storageKey);
    if (!object)
      throw new ConflictException({ code: "not_uploaded", message: "file not uploaded yet" });
    if (object.sizeBytes !== row.sizeBytes) {
      await this.storage.delete(row.storageKey);
      throw new UnprocessableEntityException({
        code: "size_mismatch",
        message: `uploaded ${object.sizeBytes} bytes, declared ${row.sizeBytes}; upload again`,
      });
    }
    return this.db.transaction(async (tx) => {
      const [updated] = await tx
        .update(attachments)
        .set({ status: "uploaded", uploadedAt: sql`now()` })
        .where(eq(attachments.id, attachmentId))
        .returning();
      await this.record(
        tx,
        orgId,
        userId,
        "attachment.uploaded",
        { type: "attachment", id: attachmentId },
        {
          projectId,
          fileName: row.fileName,
          sizeBytes: row.sizeBytes,
        },
      );
      return updated!;
    });
  }

  /**
   * Removes attachment records still pending after `maxAgeMs` (default 1 hour) and any object
   * that was partially uploaded for them. Run by the cleanup job.
   */
  async expirePendingAttachments(maxAgeMs = 60 * 60 * 1000): Promise<number> {
    const cutoff = new Date(Date.now() - maxAgeMs);
    const stale = await this.db
      .select({ id: attachments.id, storageKey: attachments.storageKey })
      .from(attachments)
      .where(and(eq(attachments.status, "pending"), lt(attachments.createdAt, cutoff)));
    for (const a of stale) {
      await this.storage.delete(a.storageKey);
      await this.db
        .delete(attachments)
        .where(and(eq(attachments.id, a.id), eq(attachments.status, "pending")));
    }
    return stale.length;
  }
}
