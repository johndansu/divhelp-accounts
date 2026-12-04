import { Body, Controller, HttpCode, Inject, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { reversalRequest } from '@divhelp/shared';
import { Can, CurrentActor, type Actor } from '../auth/actor.js';
import { validate } from '../http/validate.js';
import { LedgerReversals } from './ledger-reversals.js';

@Controller('ledger-entries')
export class LedgerController {
  constructor(@Inject(LedgerReversals) private readonly reversals: LedgerReversals) {}

  /** Asks for a reversal. Which docs/03 row applies depends on the entry, so both are allowed in. */
  @Post(':id/reversal')
  @Can('payment.reverse', 'entry.reverse_closed_term')
  @HttpCode(202)
  reverse(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentActor() actor: Actor,
  ) {
    return this.reversals.request(actor, id, validate(reversalRequest, body).reason);
  }
}
