import { UnprocessableEntityException } from '@nestjs/common';

import { SendController } from './send.controller';
import { SendService } from './send.service';

const JID = '15551234567@s.whatsapp.net';

function makeController(executeResult: string | null): {
  ctrl: SendController;
  mockService: { execute: jest.Mock<Promise<string | null>, [string, string]> };
} {
  const mockService = {
    execute: jest
      .fn<Promise<string | null>, [string, string]>()
      .mockResolvedValue(executeResult),
  };
  const ctrl = new SendController(mockService as unknown as SendService);
  return { ctrl, mockService };
}

describe('SendController.send', () => {
  it('resolved jid → returns { status: "enqueued" }', async () => {
    const { ctrl } = makeController(JID);

    const result = await ctrl.send({ recipient: 'alice', text: 'hello' });

    expect(result).toEqual({ status: 'enqueued' });
  });

  it('unresolved recipient (null) → throws UnprocessableEntityException', async () => {
    const { ctrl } = makeController(null);

    await expect(
      ctrl.send({ recipient: 'unknown', text: 'hello' }),
    ).rejects.toThrow(UnprocessableEntityException);
  });
});
