import { AUTONOMY_MODES, type AutonomyMode } from "@aiem/shared";
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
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
  ) {}

  // ---- projects -------------------------------------------------------------------------

  async create(
    orgId: string,
    userId: string,
    input: { name: string; description?: string; autonomyMode?: AutonomyMode },
  ): Promise<Project> {
    const [project] = await this.db
      .insert(projects)
      .values({
        orgId,
        name: input.name,
        description: input.description ?? "",
        autonomyMode: input.autonomyMode ?? "supervised",
        createdBy: userId,
      })
      .returning();
    return project!;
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
    patch: {
      name?: string;
      description?: string;
      autonomyMode?: AutonomyMode;
      status?: ProjectStatus;
    },
  ): Promise<Project> {
    await this.get(orgId, projectId);
    const [project] = await this.db
      .update(projects)
      .set({ ...patch, updatedAt: sql`now()` })
      .where(and(eq(projects.orgId, orgId), eq(projects.id, projectId)))
      .returning();
    return project!;
  }

  // ---- requirements (versioned, append-only) --------------------------------------------

  async addRequirement(
    orgId: string,
    projectId: string,
    userId: string,
    input: { kind: RequirementKind; body: string },
  ): Promise<Requirement> {
    await this.get(orgId, projectId);
    const [row] = await this.db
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
    return row!;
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
      const [row] = await this.db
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
      return row!;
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
    input: { layer: TechLayer; preference: string; isHardConstraint: boolean },
  ): Promise<TechPreference> {
    await this.get(orgId, projectId);
    const [row] = await this.db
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
    return row!;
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
    const [attachment] = await this.db
      .insert(attachments)
      .values({ projectId, ...input, storageKey, uploadedBy: userId })
      .returning();
    return { attachment: attachment!, uploadUrl };
  }

  async listAttachments(orgId: string, projectId: string): Promise<Attachment[]> {
    await this.get(orgId, projectId);
    return this.db
      .select()
      .from(attachments)
      .where(eq(attachments.projectId, projectId))
      .orderBy(desc(attachments.createdAt));
  }
}
