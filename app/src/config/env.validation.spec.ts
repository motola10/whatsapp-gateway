import { validate } from './env.validation';

const validEnv = (): Record<string, unknown> => ({
  NODE_ENV: 'test',
  PORT: '4000',
  WEBHOOK_SECRET: 'a-sufficiently-long-secret',
  REDIS_URL: 'redis://localhost:6379',
  EVOLUTION_API_URL: 'http://localhost:8080',
  EVOLUTION_API_KEY: 'evolution-key',
  EVOLUTION_INSTANCE_NAME: 'spike',
});

describe('validate (env schema)', () => {
  it('accepts a fully valid environment and coerces PORT to a number', () => {
    const env = validate(validEnv());
    expect(env.PORT).toBe(4000);
    expect(typeof env.PORT).toBe('number');
    expect(env.WEBHOOK_SECRET).toBe('a-sufficiently-long-secret');
    expect(env.REDIS_URL).toBe('redis://localhost:6379');
  });

  it('applies defaults for omitted optionals (NODE_ENV, PORT)', () => {
    const { NODE_ENV, PORT, ...rest } = validEnv();
    void NODE_ENV;
    void PORT;
    const env = validate(rest);
    expect(env.NODE_ENV).toBe('development');
    expect(env.PORT).toBe(3000);
  });

  it('strips unknown environment variables', () => {
    const env = validate({ ...validEnv(), PATH: '/usr/bin', HOME: '/root' });
    expect(env).not.toHaveProperty('PATH');
    expect(env).not.toHaveProperty('HOME');
  });

  it.each([
    'WEBHOOK_SECRET',
    'REDIS_URL',
    'EVOLUTION_API_URL',
    'EVOLUTION_API_KEY',
    'EVOLUTION_INSTANCE_NAME',
  ])('throws when required var %s is missing', (key) => {
    const env = validEnv();
    delete env[key];
    expect(() => validate(env)).toThrow(/Invalid environment configuration/);
    expect(() => validate(env)).toThrow(new RegExp(key));
  });

  it('throws when WEBHOOK_SECRET is too short', () => {
    expect(() => validate({ ...validEnv(), WEBHOOK_SECRET: 'short' })).toThrow(
      /WEBHOOK_SECRET/,
    );
  });

  it('throws when REDIS_URL has the wrong scheme', () => {
    expect(() =>
      validate({ ...validEnv(), REDIS_URL: 'http://localhost:6379' }),
    ).toThrow(/REDIS_URL/);
  });

  it('throws when EVOLUTION_API_URL is not a valid URL', () => {
    expect(() =>
      validate({ ...validEnv(), EVOLUTION_API_URL: 'not-a-url' }),
    ).toThrow(/EVOLUTION_API_URL/);
  });

  it('throws when PORT is not numeric', () => {
    expect(() => validate({ ...validEnv(), PORT: 'abc' })).toThrow(/PORT/);
  });

  it('aggregates multiple errors into one message', () => {
    const env = validEnv();
    delete env['WEBHOOK_SECRET'];
    delete env['EVOLUTION_API_KEY'];
    expect(() => validate(env)).toThrow(
      /WEBHOOK_SECRET[\s\S]*EVOLUTION_API_KEY/,
    );
  });
});
