import {
  ConflictException,
  Controller,
  HttpCode,
  HttpException,
  Inject,
  Param,
  Post,
} from "@nestjs/common";
import { DecisionBoardService } from "../architecture/decision-board.service.js";
import { RequirePermission } from "../identity/decorators.js";

/**
 * Ticket generation (spec Part 6.9): only from an approved, locked architecture.
 * MA-6 adds the guard; MA-7 adds the planning workflow behind it.
 */
@Controller("orgs/:orgId/projects/:projectId")
export class PlanningController {
  constructor(@Inject(DecisionBoardService) private readonly board: DecisionBoardService) {}

  @Post("plan")
  @RequirePermission("project:write")
  @HttpCode(202)
  async plan(@Param("orgId") orgId: string, @Param("projectId") projectId: string) {
    const locked = await this.board.lockedVersion(orgId, projectId);
    if (!locked) {
      throw new ConflictException({
        code: "architecture_not_locked",
        message: "Approve the architecture before generating tickets.",
      });
    }
    throw new HttpException(
      {
        code: "not_implemented",
        message: "Ticket generation arrives with MA-7.",
        architectureVersionId: locked.id,
      },
      501,
    );
  }
}
