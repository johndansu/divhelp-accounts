import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { decisionRequest } from '@divhelp/shared';
import { CurrentActor, SignedIn, type Actor } from '../auth/actor.js';
import { validate } from '../http/validate.js';
import { ApprovalsService } from './approvals.service.js';

/**
 * The Approvals list. Anyone signed in may call these; the service checks each request
 * against the permissions map, because who may decide depends on what is asked.
 */
@Controller('approvals')
export class ApprovalsController {
  constructor(@Inject(ApprovalsService) private readonly approvals: ApprovalsService) {}

  @Get()
  @SignedIn()
  waiting(@CurrentActor() actor: Actor) {
    return this.approvals.waitingFor(actor);
  }

  @Get('mine')
  @SignedIn()
  mine(@CurrentActor() actor: Actor) {
    return this.approvals.mine(actor);
  }

  @Post(':id/approve')
  @SignedIn()
  @HttpCode(200)
  approve(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentActor() actor: Actor,
  ) {
    return this.approvals.approve(actor, id, validate(decisionRequest, body ?? {}).note);
  }

  @Post(':id/reject')
  @SignedIn()
  @HttpCode(200)
  reject(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentActor() actor: Actor,
  ) {
    return this.approvals.reject(actor, id, validate(decisionRequest, body ?? {}).note);
  }
}
