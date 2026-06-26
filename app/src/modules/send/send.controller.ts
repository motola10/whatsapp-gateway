import {
  Body,
  Controller,
  HttpCode,
  Post,
  UnprocessableEntityException,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';

import { WebhookSecretGuard } from '../../common/guards/webhook-secret.guard';
import { CommandedSendDto } from './dto/commanded-send.dto';
import { SendService } from './send.service';

@Controller('send')
@UseGuards(WebhookSecretGuard)
export class SendController {
  constructor(private readonly sendService: SendService) {}

  @Post()
  @HttpCode(202)
  @UsePipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  )
  async send(@Body() dto: CommandedSendDto): Promise<{ status: string }> {
    const jid = await this.sendService.execute(dto.recipient, dto.text);
    if (jid === null) {
      throw new UnprocessableEntityException(
        'recipient not resolved or not allowlisted',
      );
    }
    return { status: 'enqueued' };
  }
}
