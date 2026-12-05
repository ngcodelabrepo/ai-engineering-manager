import { Module, type DynamicModule } from "@nestjs/common";
import { AgentsModule } from "./agents/agents.module.js";
import { ArchitectureModule } from "./architecture/architecture.module.js";
import { AuditModule } from "./audit/audit.module.js";
import { CoreModule, type CoreDeps } from "./core.module.js";
import { HealthController } from "./health/health.controller.js";
import { IdentityModule } from "./identity/identity.module.js";
import { GatewayModule } from "./gateway/gateway.module.js";
import { ModelsModule } from "./models/models.module.js";
import { PlanningModule } from "./planning/planning.module.js";
import { GitHubModule } from "./github/github.module.js";
import { ExecutionModule } from "./execution/execution.module.js";
import { ReviewModule } from "./review/review.module.js";
import { MergeModule } from "./merge/merge.module.js";
import { EvalModule } from "./eval/eval.module.js";
import { TraceModule } from "./trace/trace.module.js";
import { NotificationsModule } from "./notifications/notifications.module.js";
import { ProjectsModule } from "./projects/projects.module.js";

/**
 * Root module. Feature modules (identity, projects, audit, ...) are added ticket by ticket,
 * each owning its own Postgres schema (plan doc, Section 2).
 */
@Module({})
export class AppModule {
  static forRoot(deps: CoreDeps): DynamicModule {
    return {
      module: AppModule,
      imports: [
        CoreModule.forRoot(deps),
        AuditModule,
        IdentityModule,
        ProjectsModule,
        ModelsModule,
        GatewayModule,
        AgentsModule,
        ArchitectureModule,
        PlanningModule,
        GitHubModule,
        ExecutionModule,
        ReviewModule,
        MergeModule,
        EvalModule,
        TraceModule,
        NotificationsModule,
      ],
      controllers: [HealthController],
    };
  }
}
