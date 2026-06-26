import { CanActivate } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';

import { WebhookSecretGuard } from '../../common/guards/webhook-secret.guard';
import { EvolutionEventDto } from './dto/evolution-event.dto';
import { WebhookController } from './webhook.controller';
import { WebhookService } from './webhook.service';

const UPSERT_DTO: EvolutionEventDto = {
  event: 'messages.upsert',
  instance: 'spike',
  data: {
    key: { remoteJid: '100000000000001@lid', fromMe: false, id: 'AAABBBCCC' },
    messageType: 'conversation',
    message: { conversation: 'test' },
    messageTimestamp: 1000000000,
  },
};

// Always-pass guard stub — guard behavior is tested in its own spec
const alwaysAllow: CanActivate = { canActivate: () => true };

describe('WebhookController', () => {
  let controller: WebhookController;
  let service: jest.Mocked<WebhookService>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [WebhookController],
      providers: [
        {
          provide: WebhookService,
          useValue: { handle: jest.fn().mockResolvedValue(null) },
        },
      ],
    })
      .overrideGuard(WebhookSecretGuard)
      .useValue(alwaysAllow)
      .compile();

    controller = module.get<WebhookController>(WebhookController);
    service = module.get(WebhookService);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('returns { status: "received" } immediately (NFR-2 fast ack)', async () => {
    const result = await controller.handleWebhook(UPSERT_DTO);
    expect(result).toEqual({ status: 'received' });
  });

  it('delegates to webhookService.handle', async () => {
    await controller.handleWebhook(UPSERT_DTO);
    expect(service.handle).toHaveBeenCalledWith(UPSERT_DTO);
  });

  it('returns fast ack even for connection.update (ignored events)', async () => {
    const dto: EvolutionEventDto = {
      event: 'connection.update',
      instance: 'spike',
      data: {},
    };
    const result = await controller.handleWebhook(dto);
    expect(result).toEqual({ status: 'received' });
  });
});
