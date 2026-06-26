import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';

import { WebhookSecretGuard } from '../../common/guards/webhook-secret.guard';
import { WhatsAppEventDto } from './dto/whatsapp-event.dto';
import { WebhookService } from './webhook.service';

/**
 * POST /v1/webhook — WhatsApp API provider webhook ingress point.
 *
 * Design notes:
 * - The guard runs FIRST, rejecting before any DTO/body parsing (AC1).
 * - A route-scoped ValidationPipe with forbidNonWhitelisted: false is applied
 *   as belt-and-suspenders for the external-payload route (AC2 / ValidationPipe
 *   tension noted in story dev notes). The extra WhatsApp API envelope fields we
 *   haven't modelled in WhatsAppEventDto are tolerated this way.
 * - Awaits the gate + idempotency + enqueue (a few fast Redis round-trips)
 *   before acking 200 — guarantees the ack only follows a durably-enqueued
 *   job. No agent/heavy work happens inline (NFR-2); the worker that drives
 *   an agent turn is Epic 2.
 */
@Controller('webhook')
export class WebhookController {
  constructor(private readonly webhookService: WebhookService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @UseGuards(WebhookSecretGuard)
  @UsePipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: false,
      transform: true,
    }),
  )
  async handleWebhook(
    @Body() dto: WhatsAppEventDto,
  ): Promise<{ status: string }> {
    await this.webhookService.handle(dto);
    return { status: 'received' };
  }
}
