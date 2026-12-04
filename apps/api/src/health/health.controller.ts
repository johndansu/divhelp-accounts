import { Controller, Get } from '@nestjs/common';

// Used by Docker and Nginx to see that the API is up. It reveals nothing else.
@Controller('health')
export class HealthController {
  @Get()
  check(): { status: 'ok' } {
    return { status: 'ok' };
  }
}
