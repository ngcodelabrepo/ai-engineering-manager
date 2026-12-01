import { Module, type DynamicModule } from "@nestjs/common";
import { CoreModule, type CoreDeps } from "./core.module.js";
import { HealthController } from "./health/health.controller.js";
import { IdentityModule } from "./identity/identity.module.js";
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
      imports: [CoreModule.forRoot(deps), IdentityModule, ProjectsModule],
      controllers: [HealthController],
    };
  }
}
