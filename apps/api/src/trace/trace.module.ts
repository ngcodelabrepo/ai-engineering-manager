import { Module } from "@nestjs/common";
import { GitHubModule } from "../github/github.module.js";
import { TraceController } from "./trace.controller.js";
import { TraceService } from "./trace.service.js";

/** Ticket trace view and live run log (MA-15). */
@Module({
  imports: [GitHubModule],
  controllers: [TraceController],
  providers: [TraceService],
})
export class TraceModule {}
