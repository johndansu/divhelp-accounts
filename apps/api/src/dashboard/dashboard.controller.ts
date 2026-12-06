import {
  BadRequestException,
  Controller,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Query,
} from '@nestjs/common';
import type { BreakdownFigure } from '@divhelp/shared';
import { Can } from '../auth/actor.js';
import { DashboardService } from './dashboard.service.js';

const FIGURES: readonly BreakdownFigure[] = [
  'today',
  'week',
  'owed',
  'expenses',
  'money-in',
  'money-out',
  'salaries',
  'stock',
  'assets',
];

/**
 * The Proprietor's screens (docs/04 B1 to B4). He keeps no copy of the records on his phone,
 * so these read the server's. Read-only: every route here is a GET.
 */
@Controller('dashboard')
export class DashboardController {
  constructor(@Inject(DashboardService) private readonly dashboard: DashboardService) {}

  @Get('overview')
  @Can('dashboard.view')
  overview() {
    return this.dashboard.overview();
  }

  @Get('classes/:id')
  @Can('dashboard.view')
  classDetail(@Param('id', ParseUUIDPipe) id: string) {
    return this.dashboard.classDetail(id);
  }

  @Get('breakdown/:figure')
  @Can('dashboard.view')
  breakdown(@Param('figure') figure: string) {
    if (!FIGURES.includes(figure as BreakdownFigure)) {
      throw new BadRequestException('There is no such figure on the dashboard.');
    }
    return this.dashboard.breakdown(figure as BreakdownFigure);
  }

  @Get('students')
  @Can('student.view')
  search(@Query('q') query: unknown) {
    return this.dashboard.search(typeof query === 'string' ? query.slice(0, 100) : '');
  }

  @Get('students/:id')
  @Can('student.view')
  student(@Param('id', ParseUUIDPipe) id: string) {
    return this.dashboard.student(id);
  }
}
