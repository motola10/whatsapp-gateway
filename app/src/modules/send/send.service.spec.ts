import { ConfigService } from '@nestjs/config';

import { AppConfig } from '../../config/configuration';
import { RecipientResolverService } from '../authorization/recipient-resolver.service';
import { OutboundService } from '../queue/outbound.service';
import { DEFAULT_PROJECT_ID } from '../queue/queue.constants';
import { SendService } from './send.service';

const INSTANCE = 'my-instance';
const JID = '15551234567@s.whatsapp.net';

function makeService(resolvedJid: string | null): {
  svc: SendService;
  mockResolver: { resolve: jest.Mock<string | null, [string]> };
  mockOutbound: {
    enqueueProactiveSend: jest.Mock<
      Promise<void>,
      [string, string, string, string]
    >;
  };
} {
  const mockResolver = {
    resolve: jest.fn<string | null, [string]>().mockReturnValue(resolvedJid),
  };
  const mockOutbound = {
    enqueueProactiveSend: jest
      .fn<Promise<void>, [string, string, string, string]>()
      .mockResolvedValue(undefined),
  };
  const mockConfig = {
    get: jest.fn<string, [string, object?]>().mockReturnValue(INSTANCE),
  };

  const svc = new SendService(
    mockResolver as unknown as RecipientResolverService,
    mockOutbound as unknown as OutboundService,
    mockConfig as unknown as ConfigService<AppConfig, true>,
  );

  return { svc, mockResolver, mockOutbound };
}

describe('SendService.execute', () => {
  it('resolved jid → enqueueProactiveSend called, returns jid', async () => {
    const { svc, mockOutbound } = makeService(JID);

    const result = await svc.execute('alice', 'hello');

    expect(result).toBe(JID);
    expect(mockOutbound.enqueueProactiveSend).toHaveBeenCalledWith(
      JID,
      'hello',
      INSTANCE,
      DEFAULT_PROJECT_ID,
    );
  });

  it('null recipient → enqueueProactiveSend NOT called, returns null', async () => {
    const { svc, mockOutbound } = makeService(null);

    const result = await svc.execute('unknown', 'hello');

    expect(result).toBeNull();
    expect(mockOutbound.enqueueProactiveSend).not.toHaveBeenCalled();
  });
});
