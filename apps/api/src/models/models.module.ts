import { Module } from "@nestjs/common";
import { AllocationController } from "../allocation/allocation.controller.js";
import { AllocationService } from "../allocation/allocation.service.js";
import { ModelsController } from "./models.controller.js";
import { ModelsService } from "./models.service.js";

/** Model registry, tier policies and the allocation service. Seeds itself on start-up. */
@Module({
  controllers: [ModelsController, AllocationController],
  providers: [ModelsService, AllocationService],
  exports: [ModelsService, AllocationService],
})
export class ModelsModule {}
