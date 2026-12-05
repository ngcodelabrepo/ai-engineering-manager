import { NotificationsModule } from "../notifications/notifications.module.js";
import { Module } from "@nestjs/common";
import { ModelsModule } from "../models/models.module.js";
import { AnthropicGatewayController } from "./anthropic.controller.js";
import { GatewayController } from "./gateway.controller.js";
import { GatewayService } from "./gateway.service.js";

/**
 * Model Gateway. The provider, budget limits, run-token signer and sleep function come from
 * CoreModule (built in main.ts, or by tests) so tests never reach a real provider.
 */
@Module({
  imports: [ModelsModule, NotificationsModule],
  controllers: [GatewayController, AnthropicGatewayController],
  providers: [GatewayService],
  exports: [GatewayService],
})
export class GatewayModule {}
