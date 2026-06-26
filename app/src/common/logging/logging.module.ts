import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LoggerModule } from 'nestjs-pino';

import { buildPinoOptions } from './pino-options';

/**
 * Wires nestjs-pino as the application logger. Reads `nodeEnv` from the global
 * ConfigService (Story 1.2) to choose pretty (dev) vs raw JSON (prod/test).
 */
@Module({
  imports: [
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        buildPinoOptions(config.getOrThrow<string>('nodeEnv')),
    }),
  ],
})
export class LoggingModule {}
