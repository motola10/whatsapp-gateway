import { Module } from '@nestjs/common';

import { AuthorizationService } from './authorization.service';
import { RecipientResolverService } from './recipient-resolver.service';

@Module({
  providers: [AuthorizationService, RecipientResolverService],
  exports: [AuthorizationService, RecipientResolverService],
})
export class AuthorizationModule {}
