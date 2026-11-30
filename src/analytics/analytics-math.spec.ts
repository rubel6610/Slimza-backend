import { describe, expect, it } from 'vitest';
import { changePercent, granularityFor, incomeByCurrency, incomeSeries, summarize, type AnalyticsOrderRow } from './analytics-math.js';

const order = (o: Partial<AnalyticsOrderRow>): AnalyticsOrderRow => ({
  total: 10, displayCurrency: 'GBP', displayRate: 1, paymentStatus: 'PAID', status: 'PLACED',
  createdAt: new Date('2026-11-10T12:00:00Z'), customerEmail: 'a@x.com', refundRequest: null, ...o,
});

describe('earnings aggregation', () => {
  const rows = [
    order({ total: 100 }),
    order({ total: 50, displayCurrency: 'EUR', displayRate: 1.2, customerEmail: 'b@x.com' }),
    order({ total: 40, displayCurrency: 'EUR', displayRate: 1.1, refundRequest: { amount: 15, status: 'APPROVED' }, customerEmail: 'B@x.com' }),
    order({ total: 30, paymentStatus: 'REFUNDED', status: 'CANCELLED', displayCurrency: 'USD', displayRate: 1.3 }),
    order({ total: 999, paymentStatus: 'PENDING' }),
    order({ total: 999, paymentStatus: 'FAILED', status: 'CANCELLED' }),
  ];

  it('counts only paid orders as income and takes refunds off', () => {
    expect(summarize(rows)).toEqual({ income: 220, refunds: 45, net: 175, orders: 4, cancelled: 2, averageOrderValue: 55, payingCustomers: 2 });
  });

  it('splits income by the currency customers were viewing, in GBP and in that currency', () => {
    const [gbp, eur, usd] = incomeByCurrency(rows);
    expect(gbp).toMatchObject({ currency: 'GBP', orders: 1, income: 100, net: 100, incomeLocal: 100 });
    expect(eur).toMatchObject({ currency: 'EUR', orders: 2, income: 90, refunds: 15, net: 75, incomeLocal: 104, netLocal: 87.5 });
    expect(usd).toMatchObject({ currency: 'USD', income: 30, net: 0, incomeLocal: 39, netLocal: 0 });
    expect(gbp.share + eur.share + usd.share).toBeCloseTo(100, 0);
  });

  it('builds a daily series with empty days', () => {
    const from = new Date('2026-11-09T00:00:00Z');
    const to = new Date('2026-11-11T23:59:59Z');
    expect(granularityFor(from, to)).toBe('day');
    const series = incomeSeries(rows, from, to, 'day');
    expect(series.map((b) => b.key)).toEqual(['2026-11-09', '2026-11-10', '2026-11-11']);
    expect(series[1]).toMatchObject({ income: 220, net: 175, orders: 4 });
  });

  it('works out % change', () => {
    expect(changePercent(150, 100)).toBe(50);
    expect(changePercent(0, 0)).toBe(0);
    expect(changePercent(5, 0)).toBeNull();
  });
});
