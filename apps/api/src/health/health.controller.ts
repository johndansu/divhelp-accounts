import { Controller, Get } from '@nestjs/common';
import { Public } from '../auth/actor.js';

// Used by Docker and Nginx to see that the API is up. It reveals nothing else.
@Controller('health')
export class HealthController {
  @Get()
  @Public()
  check(): { status: 'ok' } {
    return { status: 'ok' };
  }
}
