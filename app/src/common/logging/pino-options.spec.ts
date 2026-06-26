import { Writable } from 'node:stream';

import pino from 'pino';
import type { LoggerOptions } from 'pino';

import { buildPinoOptions } from './pino-options';

type PinoHttpObj = LoggerOptions & {
  level?: string;
  transport?: { target?: string };
};

const pinoHttpOf = (nodeEnv: string): PinoHttpObj =>
  buildPinoOptions(nodeEnv).pinoHttp as unknown as PinoHttpObj;

describe('buildPinoOptions', () => {
  it('emits raw JSON (no pretty transport) in production', () => {
    const pinoHttp = pinoHttpOf('production');
    expect(pinoHttp.transport).toBeUndefined();
    expect(pinoHttp.level).toBe('info');
  });

  it('emits raw JSON (no pretty transport) in test', () => {
    const pinoHttp = pinoHttpOf('test');
    expect(pinoHttp.transport).toBeUndefined();
    expect(pinoHttp.level).toBe('silent');
  });

  it('uses the pino-pretty transport in development', () => {
    expect(pinoHttpOf('development').transport?.target).toBe('pino-pretty');
  });

  it('redacts secrets and message bodies from emitted logs', () => {
    let output = '';
    const stream = new Writable({
      write(chunk: Buffer, _enc, cb): void {
        output += chunk.toString();
        cb();
      },
    });

    // Use 'production' options: raw JSON + info level — non-silent so output
    // is written to the stream, and no pretty transport to keep it parseable.
    const logger = pino(pinoHttpOf('production'), stream);
    logger.info(
      {
        messageBody: 'TOP SECRET TEXT',
        text: 'more secret content',
        WEBHOOK_SECRET: 'shh',
        password: 'p',
      },
      'inbound message received',
    );

    expect(output).not.toContain('TOP SECRET TEXT');
    expect(output).not.toContain('more secret content');
    expect(output).not.toContain('shh');
    expect(output).not.toMatch(/"password"\s*:\s*"p"/);
    expect(output).toContain('[Redacted]');

    const firstLine = output.trim().split('\n')[0];
    expect(firstLine).toBeDefined();
    expect(() => {
      JSON.parse(firstLine as string);
    }).not.toThrow();
  });
});
