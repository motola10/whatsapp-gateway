import { Module } from '@nestjs/common';

import { AuthorizationModule } from '../authorization/authorization.module';
import { QueueModule } from '../queue/queue.module';
import { SendController } from './send.controller';
import { SendService } from './send.service';

@Module({
  imports: [AuthorizationModule, QueueModule],
  providers: [SendService],
  controllers: [SendController],
})
export class SendModule {}
