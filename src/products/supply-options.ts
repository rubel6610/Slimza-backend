/**
 * Supply options (Dashboard → Products → Purchase options), e.g.
 *   "60 – 2 Month Supply" · £16.99 · 2 months
 *   "120 – 4 Month Supply" · £24.99 (was £29.99) · 4 months · "Most popular"
 *
 * One-time purchase: pay the option price once, the whole supply is delivered once.
 * Subscribe & Save: the same supply is delivered and charged again every `intervalCount` × `interval`
 * (supply length = renewal frequency: a 2-month supply renews every 2 months). Renewals take the
 * store-wide Subscribe & Save %, or `subscribeDiscountOverride` when the package has its own.
 */
import { z } from 'zod';

const round2 = (n: number) => Math.round(n * 100) / 100;

export const supplyOptionSchema = z.object({
  id: z.string().trim().min(1).max(40),
  /** "120 – 4 Month Supply" */
  label: z.string().trim().min(1, 'Every supply option needs a name').max(80),
  /** Length of the supply = how often a subscription renews */
  interval: z.enum(['week', 'month']),
  intervalCount: z.coerce.number().int().min(1).max(52),
  price: z.coerce.number().positive('Price must be above 0').max(100_000),
  /** Shown struck through (optional) */
  compareAtPrice: z.coerce.number().min(0).max(100_000).nullable().optional(),
  /** Servings in this option (optional) → "£0.16 / serving" */
  servings: z.coerce.number().int().min(0).max(100_000).nullable().optional(),
  badge: z.string().trim().max(30).optional().default(''),
  /** What one of these contains, shown to the customer: 2 + "packets", 5 + "g", 60 + "capsules". Empty = not shown. */
  includedQty: z.coerce.number().positive().max(100_000).nullable().optional().default(null),
  includedUnit: z.string().trim().max(30).optional().default(''),
  /** This package's own Subscribe & Save %. Empty (null) = the store-wide % from Dashboard → Subscriptions → Settings. */
  subscribeDiscountOverride: z.coerce.number().min(0).max(90).nullable().optional().default(null),
  /** Packed weight of one of these, in grams (international shipping is priced by weight). Empty = the default from Dashboard → Shipping. */
  weightGrams: z.coerce.number().int().min(0).max(50_000).nullable().optional(),
});
export type SupplyOption = z.infer<typeof supplyOptionSchema>;

export const supplyOptionsSchema = z
  .array(supplyOptionSchema)
  .max(12)
  .superRefine((options, ctx) => {
    const ids = new Set<string>();
    options.forEach((o, i) => {
      if (ids.has(o.id)) ctx.addIssue({ code: 'custom', path: [i, 'id'], message: 'Duplicate supply option' });
      ids.add(o.id);
    });
  });

/** Tolerant reader for what is stored on a product (bad entries are skipped). */
export function readSupplyOptions(raw: unknown): SupplyOption[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((o) => {
    const parsed = supplyOptionSchema.safeParse(o);
    return parsed.success ? [parsed.data] : [];
  });
}

export type PurchaseType = 'once' | 'subscription';

/**
 * Price of one pack. Subscribe & Save takes `subscribePercent` off (the package's own % or the
 * store-wide one — see subscribePercentFor); one-time purchases pay the option price.
 */
export function optionUnitPrice(option: SupplyOption, purchase: PurchaseType, subscribePercent = 0): number {
  if (purchase !== 'subscription' || !subscribePercent) return round2(option.price);
  return round2(option.price * (1 - subscribePercent / 100));
}

/** "2 packets" / "5 g" — what one of this option contains ('' when the admin left it empty). */
export function includedText(option: Pick<SupplyOption, 'includedQty' | 'includedUnit'>): string {
  const qty = option.includedQty;
  const unit = (option.includedUnit ?? '').trim();
  if (!qty || !unit) return '';
  return `${Number.isInteger(qty) ? qty : qty.toFixed(2).replace(/0+$/, '')} ${unit}`;
}

/** "1 Month Supply · 2 packets" — the option name saved on orders, subscriptions and emails. */
export function optionDisplayLabel(option: Pick<SupplyOption, 'label' | 'includedQty' | 'includedUnit'>): string {
  const inc = includedText(option);
  return inc ? `${option.label} · ${inc}` : option.label;
}

/** "Every 4 months" — shown on orders and emails. */
export function intervalLabel(option: Pick<SupplyOption, 'interval' | 'intervalCount'>): string {
  const t = intervalText(option);
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** "every 4 months" / "every 2 weeks" / "every month" */
export function intervalText(option: Pick<SupplyOption, 'interval' | 'intervalCount'>): string {
  const unit = option.interval === 'week' ? 'week' : 'month';
  return option.intervalCount === 1 ? `every ${unit}` : `every ${option.intervalCount} ${unit}s`;
}

/** The date one supply length after `from` (when the next subscription delivery is due). */
export function addInterval(from: Date, option: Pick<SupplyOption, 'interval' | 'intervalCount'>): Date {
  const d = new Date(from);
  if (option.interval === 'week') d.setDate(d.getDate() + 7 * option.intervalCount);
  else d.setMonth(d.getMonth() + option.intervalCount);
  return d;
}

/**
 * The product's shop price ("From £12.74"): the cheapest option, with its "was" price. Products have no
 * price of their own any more — Product.price / originalPrice / discountPercent are kept in step with the
 * options so cards, sorting, the price filter, search and bundles keep working.
 */
export function priceFromOptions(options: SupplyOption[]): { price: number; originalPrice: number | null; discountPercent: number } | null {
  if (!options.length) return null;
  const cheapest = options.reduce((min, o) => (o.price < min.price ? o : min), options[0]);
  const was = cheapest.compareAtPrice && cheapest.compareAtPrice > cheapest.price ? cheapest.compareAtPrice : null;
  return {
    price: round2(cheapest.price),
    originalPrice: was,
    discountPercent: was ? Math.round((1 - cheapest.price / was) * 100) : 0,
  };
}

/** Option used when a basket line doesn't name one (quick add, "Buy again"…): the first option. */
export const fallbackOption = (options: SupplyOption[]): SupplyOption | null => options[0] ?? null;
