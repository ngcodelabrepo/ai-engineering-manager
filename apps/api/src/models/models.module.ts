import { Module } from "@nestjs/common";
import { ModelsController } from "./models.controller.js";
import { ModelsService } from "./models.service.js";

/** Model registry and tier policies. Seeds itself on start-up. */
@Module({
  controllers: [ModelsController],
  providers: [ModelsService],
  exports: [ModelsService],
})
export class ModelsModule {}
