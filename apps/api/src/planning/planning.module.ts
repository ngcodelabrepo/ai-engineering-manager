import { Module } from "@nestjs/common";
import { ArchitectureModule } from "../architecture/architecture.module.js";
import { PlanningController } from "./planning.controller.js";

/** Planning: milestones, epics and tickets from a locked architecture (MA-7). */
@Module({
  imports: [ArchitectureModule],
  controllers: [PlanningController],
})
export class PlanningModule {}
