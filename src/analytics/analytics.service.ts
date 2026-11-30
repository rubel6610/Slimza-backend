import { Injectable } from '@nestjs/common';
import { UserRole } from '../generated/prisma/enums.js';
import { CURRENCY_CMS_KEY, currencyConfigSchema } from '../currency/currency-config.js';
import { paginate, searchWhere, type PageParams } from '../common/pagination/pagination.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  changePercent,
  granularityFor,
  incomeByCurrency,
  incomeSeries,
  isPaid,
  summarize,
  type AnalyticsOrderRow,
} from './analytics-math.js';

const DAY = 86_400_000;
const ORDER_SELECT = {
  total: true,
  displayCurrency: true,
  displayRate: true,
  paymentStatus: true,
  status: true,
  createdAt: true,
  customerEmail: true,
  refundRequest: { select: { amount: true, status: true } },
} as const;

/** "2026-11-30" → that day's start (UTC). */
const dayStart = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const dayEnd = (iso: string) => new Date(`${iso}T23:59:59.999Z`);
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Dashboard statistics + Earnings (admin only). All money in GBP — see analytics-math.ts.
 * Archived orders still count (archiving only hides them from the order list).
 */
@Injectable()
export class AnalyticsService {
  constructor(private readonly prisma: PrismaService) {}

  private orders(from: Date, to: Date): Promise<AnalyticsOrderRow[]> {
    return this.prisma.order.findMany({ where: { createdAt: { gte: from, lte: to } }, select: ORDER_SELECT });
  }

  /**
   * Dashboard → "Most recent users": customers newest first, with what they have bought
   * (paid orders linked to their account; refunds taken off). Search: name, email, phone.
   */
  async recentCustomers(query: PageParams) {
    const where = { role: UserRole.CUSTOMER, archivedAt: null, ...searchWhere(query.q, ['name', 'email', 'phone'] as const) };
    const page = await paginate(query, {
      count: () => this.prisma.user.count({ where }),
      findMany: ({ skip, take }) =>
        this.prisma.user.findMany({
          where,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip,
          take,
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
            avatarUrl: true,
            status: true,
            createdAt: true,
            addresses: { orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }], take: 1, select: { city: true, postcode: true, country: true } },
          },
        }),
    });

    const ids = page.items.map((u) => u.id);
    const orders = ids.length
      ? await this.prisma.order.findMany({
          where: { userId: { in: ids }, paymentStatus: { in: ['PAID', 'REFUNDED'] } },
          select: { userId: true, ...ORDER_SELECT },
        })
      : [];
    const byUser = new Map<string, AnalyticsOrderRow[]>();
    for (const o of orders) if (o.userId) byUser.set(o.userId, [...(byUser.get(o.userId) ?? []), o]);

    return {
      ...page,
      items: page.items.map(({ addresses, ...u }) => {
        const mine = byUser.get(u.id) ?? [];
        const totals = summarize(mine);
        const address = addresses[0];
        return {
          ...u,
          address: address ? [address.city, address.postcode, address.country].filter(Boolean).join(', ') : '',
          orders: totals.orders,
          spent: totals.net,
          lastOrderAt: mine.reduce<Date | null>((m, o) => (!m || o.createdAt > m ? o.createdAt : m), null),
        };
      }),
    };
  }

  /**
   * @param fromIso "YYYY-MM-DD", or "all" for everything since the first order. Default: 30 days ago.
   * @param toIso   "YYYY-MM-DD". Default: today.
   */
  async overview(fromIso?: string, toIso?: string) {
    const to = dayEnd(toIso ?? isoDay(new Date()));
    let from: Date;
    if (fromIso === 'all') {
      const first = await this.prisma.order.findFirst({ orderBy: { createdAt: 'asc' }, select: { createdAt: true } });
      from = dayStart(isoDay(first?.createdAt ?? new Date()));
    } else {
      from = dayStart(fromIso ?? isoDay(new Date(to.getTime() - 29 * DAY)));
    }
    if (from > to) from = dayStart(isoDay(to));

    // The same length of time just before, for "% vs previous period".
    const length = to.getTime() - from.getTime();
    const prevTo = new Date(from.getTime() - 1);
    const prevFrom = new Date(prevTo.getTime() - length);

    const customerWhere = { role: UserRole.CUSTOMER };
    const [rows, prevRows, totalCustomers, newCustomers, prevNewCustomers, currencyRecord, top, allTimeRows] = await Promise.all([
      this.orders(from, to),
      this.orders(prevFrom, prevTo),
      this.prisma.user.count({ where: { ...customerWhere, createdAt: { lte: to } } }),
      this.prisma.user.count({ where: { ...customerWhere, createdAt: { gte: from, lte: to } } }),
      this.prisma.user.count({ where: { ...customerWhere, createdAt: { gte: prevFrom, lte: prevTo } } }),
      this.prisma.cmsSection.findUnique({ where: { key: CURRENCY_CMS_KEY } }),
      this.prisma.orderItem.groupBy({
        by: ['productId', 'productName'],
        where: { order: { createdAt: { gte: from, lte: to }, paymentStatus: { in: ['PAID', 'REFUNDED'] } } },
        _sum: { totalPrice: true, quantity: true },
        orderBy: { _sum: { totalPrice: 'desc' } },
        take: 5,
      }),
      // All-time totals (Earnings header), cheap: paid orders only.
      this.prisma.order.findMany({ where: { paymentStatus: { in: ['PAID', 'REFUNDED'] } }, select: ORDER_SELECT }),
    ]);

    const summary = summarize(rows);
    const prev = summarize(prevRows);
    const granularity = granularityFor(from, to);

    // Name / symbol / decimals for each currency (Dashboard → Currencies); unknown codes show as the code.
    const config = currencyConfigSchema.safeParse(currencyRecord?.data);
    const meta = new Map((config.success ? config.data.currencies : []).map((c) => [c.code, { name: c.name, symbol: c.symbol, decimals: c.decimals }]));
    const withMeta = <T extends { currency: string }>(list: T[]) =>
      list.map((c) => ({ ...c, ...(meta.get(c.currency) ?? { name: c.currency, symbol: c.currency === 'GBP' ? '£' : `${c.currency} `, decimals: 2 }) }));

    return {
      range: { from: isoDay(from), to: isoDay(to), granularity, previous: { from: isoDay(prevFrom), to: isoDay(prevTo) } },
      summary: {
        ...summary,
        totalCustomers,
        newCustomers,
      },
      change: {
        income: changePercent(summary.income, prev.income),
        net: changePercent(summary.net, prev.net),
        orders: changePercent(summary.orders, prev.orders),
        cancelled: changePercent(summary.cancelled, prev.cancelled),
        averageOrderValue: changePercent(summary.averageOrderValue, prev.averageOrderValue),
        newCustomers: changePercent(newCustomers, prevNewCustomers),
      },
      byCurrency: withMeta(incomeByCurrency(rows)),
      series: incomeSeries(rows, from, to, granularity),
      topProducts: top.map((t) => ({
        productId: t.productId,
        name: t.productName,
        quantity: t._sum.quantity ?? 0,
        income: Math.round((t._sum.totalPrice ?? 0) * 100) / 100,
      })),
      allTime: {
        ...summarize(allTimeRows),
        byCurrency: withMeta(incomeByCurrency(allTimeRows)),
        firstOrderAt: allTimeRows.filter(isPaid).reduce<Date | null>((m, o) => (!m || o.createdAt < m ? o.createdAt : m), null),
      },
    };
  }
}
