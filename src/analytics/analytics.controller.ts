import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { Roles } from '../auth/decorators/roles.decorator.js';
import { pageParamsSchema, type PageParams } from '../common/pagination/pagination.js';
import { UserRole } from '../generated/prisma/enums.js';
import { AnalyticsService } from './analytics.service.js';

const dayParam = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
  .optional();

/** Dashboard statistics + Earnings. Admins only. */
@Controller('analytics')
export class AnalyticsController {
  constructor(private readonly analytics: AnalyticsService) {}

  /** GET /analytics/overview?from=YYYY-MM-DD|all&to=YYYY-MM-DD (default: last 30 days) */
  @Roles(UserRole.ADMIN)
  @Get('overview')
  overview(
    @Query('from', { schema: z.union([z.literal('all'), dayParam]) }) from?: string,
    @Query('to', { schema: dayParam }) to?: string,
  ) {
    return this.analytics.overview(from, to);
  }

  /** GET /analytics/recent-customers?page=1&limit=10&q= — newest customers with their purchases. */
  @Roles(UserRole.ADMIN)
  @Get('recent-customers')
  recentCustomers(@Query({ schema: pageParamsSchema }) query: PageParams) {
    return this.analytics.recentCustomers(query);
  }
}
