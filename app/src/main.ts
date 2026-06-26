import helmet from '@fastify/helmet';
import { ValidationPipe, VersioningType } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Logger } from 'nestjs-pino';

import { AppModule } from './app.module';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({ bodyLimit: 1_048_576 }),
    { bufferLogs: true },
  );

  // Route Nest's own framework/bootstrap logs through nestjs-pino (NODE-NEST-9).
  app.useLogger(app.get(Logger));

  // URI versioning -> routes are served under /v1 (architecture: /v1 hygiene prefix).
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });

  // Global validation baseline for every future DTO (NODE-NEST-4).
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  // Security headers on every response (NODE-NEST-6, NODE-SEC-5).
  await app.register(helmet);

  // Graceful shutdown — drain in-flight work before SIGTERM kills the process (NODE-NEST-11).
  app.enableShutdownHooks();

  // Config is validated at startup (config/env.validation.ts); read the port
  // via ConfigService rather than process.env directly (NODE-NEST-8).
  const configService = app.get(ConfigService);
  const port = configService.getOrThrow<number>('port');

  // 0.0.0.0 is REQUIRED inside containers so Caddy/WhatsApp provider can reach the webhook.
  await app.listen(port, '0.0.0.0');
}

bootstrap().catch((err: unknown) => {
  console.error('Fatal bootstrap error', err);
  process.exit(1);
});
