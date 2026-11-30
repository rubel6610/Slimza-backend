/**
 * Earnings / dashboard aggregation — pure functions, no database (see analytics.service.ts).
 *
 * Money is always GBP: every order is charged in GBP (`Order.total`). `displayCurrency` / `displayRate`
 * record what the customer was viewing prices in, so income can be shown per currency
 * (in GBP received, and in that currency at the order's rate).
 *
 *  income  = orders that were paid (PAID, or REFUNDED later) — pending / failed payments never count
 *  refunds = approved refund amount (or the whole total if the order is marked REFUNDED without one)
 *  net     = income − refunds
 */

export interface AnalyticsOrderRow {
  total: number;
  displayCurrency: string;
  displayRate: number;
  paymentStatus: string;
  status: string;
  createdAt: Date;
  customerEmail: string;
  refundRequest: { amount: number; status: string } | null;
}

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const isPaid = (o: Pick<AnalyticsOrderRow, 'paymentStatus'>) => o.paymentStatus === 'PAID' || o.paymentStatus === 'REFUNDED';

/** GBP refunded on this order. */
export function refundedAmount(o: AnalyticsOrderRow): number {
  if (o.refundRequest?.status === 'APPROVED') return Math.min(o.total, Math.max(0, o.refundRequest.amount));
  return o.paymentStatus === 'REFUNDED' ? o.total : 0;
}

export interface IncomeSummary {
  income: number;
  refunds: number;
  net: number;
  orders: number;
  cancelled: number;
  averageOrderValue: number;
  payingCustomers: number;
}

export function summarize(rows: AnalyticsOrderRow[]): IncomeSummary {
  const paid = rows.filter(isPaid);
  const income = round2(paid.reduce((s, o) => s + o.total, 0));
  const refunds = round2(paid.reduce((s, o) => s + refundedAmount(o), 0));
  return {
    income,
    refunds,
    net: round2(income - refunds),
    orders: paid.length,
    cancelled: rows.filter((o) => o.status === 'CANCELLED').length,
    averageOrderValue: paid.length ? round2(income / paid.length) : 0,
    payingCustomers: new Set(paid.map((o) => o.customerEmail.toLowerCase())).size,
  };
}

export interface CurrencyIncome {
  currency: string;
  orders: number;
  /** GBP actually received */
  income: number;
  refunds: number;
  net: number;
  /** The same, in this currency at each order's rate */
  incomeLocal: number;
  netLocal: number;
  /** Share of net GBP income, 0–100 */
  share: number;
}

export function incomeByCurrency(rows: AnalyticsOrderRow[]): CurrencyIncome[] {
  const map = new Map<string, Omit<CurrencyIncome, 'share'>>();
  for (const o of rows.filter(isPaid)) {
    const code = (o.displayCurrency || 'GBP').toUpperCase();
    const rate = o.displayRate > 0 ? o.displayRate : 1;
    const refund = refundedAmount(o);
    const cur = map.get(code) ?? { currency: code, orders: 0, income: 0, refunds: 0, net: 0, incomeLocal: 0, netLocal: 0 };
    cur.orders += 1;
    cur.income += o.total;
    cur.refunds += refund;
    cur.net += o.total - refund;
    cur.incomeLocal += o.total * rate;
    cur.netLocal += (o.total - refund) * rate;
    map.set(code, cur);
  }
  const totalNet = [...map.values()].reduce((s, c) => s + c.net, 0);
  return [...map.values()]
    .map((c) => ({
      currency: c.currency,
      orders: c.orders,
      income: round2(c.income),
      refunds: round2(c.refunds),
      net: round2(c.net),
      incomeLocal: round2(c.incomeLocal),
      netLocal: round2(c.netLocal),
      share: totalNet > 0 ? Math.round((c.net / totalNet) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.net - a.net || b.orders - a.orders);
}

export type Granularity = 'day' | 'month';

/** Days for ranges up to ~2 months, months beyond. */
export const granularityFor = (from: Date, to: Date): Granularity => ((to.getTime() - from.getTime()) / 86_400_000 <= 62 ? 'day' : 'month');

const bucketKey = (d: Date, g: Granularity) => (g === 'day' ? d.toISOString().slice(0, 10) : d.toISOString().slice(0, 7));

/** Every bucket from `from` to `to` (empty ones too), with paid income / net / orders. */
export function incomeSeries(rows: AnalyticsOrderRow[], from: Date, to: Date, g: Granularity) {
  const buckets = new Map<string, { key: string; income: number; net: number; orders: number }>();
  const cursor = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), g === 'day' ? from.getUTCDate() : 1));
  while (cursor <= to) {
    const key = bucketKey(cursor, g);
    buckets.set(key, { key, income: 0, net: 0, orders: 0 });
    if (g === 'day') cursor.setUTCDate(cursor.getUTCDate() + 1);
    else cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  for (const o of rows.filter(isPaid)) {
    const b = buckets.get(bucketKey(o.createdAt, g));
    if (!b) continue;
    b.income += o.total;
    b.net += o.total - refundedAmount(o);
    b.orders += 1;
  }
  return [...buckets.values()].map((b) => ({ ...b, income: round2(b.income), net: round2(b.net) }));
}

/** % change from the previous period (null when there is nothing to compare with). */
export const changePercent = (now: number, before: number): number | null =>
  before === 0 ? (now === 0 ? 0 : null) : Math.round(((now - before) / Math.abs(before)) * 1000) / 10;
