import type { Prisma } from '../generated/prisma/client.js';

/**
 * Products that are shown in the shop but can't be bought:
 *  - "Coming Soon": announced, not on sale yet
 *  - "Out of Stock": sold out for now (an admin choice — it wins even over "unlimited stock")
 * Customers see them with a badge and disabled buy buttons; checkout refuses them.
 */
export const STOCK_STATUSES = ['In Stock', 'Low Stock', 'Out of Stock', 'Coming Soon'] as const;
export type StockStatus = (typeof STOCK_STATUSES)[number];

/** Buyable right now: neither Coming Soon nor Out of Stock (and has stock if counted). */
export const IN_STOCK_WHERE: Prisma.ProductWhereInput = {
  stockStatus: { notIn: ['Coming Soon', 'Out of Stock'] },
  OR: [{ unlimitedStock: true }, { stockQuantity: { gt: 0 } }],
};

/** Announced, not on sale yet. */
export const COMING_SOON_WHERE: Prisma.ProductWhereInput = {
  stockStatus: 'Coming Soon',
};

/** Marked out of stock, or counted stock ran out (and not "coming soon"). */
export const OUT_OF_STOCK_WHERE: Prisma.ProductWhereInput = {
  OR: [
    { stockStatus: 'Out of Stock' },
    { unlimitedStock: false, stockQuantity: { lte: 0 }, stockStatus: { not: 'Coming Soon' } },
  ],
};

/**
 * Shop display priority:
 *  1. In stock (including Low Stock)
 *  2. Coming Soon
 *  3. Out of Stock
 */
export const SHOP_AVAILABILITY_ORDER: readonly Prisma.ProductWhereInput[] = [
  IN_STOCK_WHERE,
  COMING_SOON_WHERE,
  OUT_OF_STOCK_WHERE,
];

export interface BucketSlice {
  skip: number;
  take: number;
}

/**
 * Maps a single `(page, limit)` request onto ordered availability buckets so
 * pagination stays seamless across In Stock -> Coming Soon -> Out of Stock.
 */
export function sliceAvailabilityBuckets(
  counts: readonly number[],
  page: number,
  limit: number,
): BucketSlice[] {
  let offset = Math.max(0, (page - 1) * limit);
  let remaining = Math.max(0, limit);

  return counts.map((count) => {
    if (remaining === 0) {
      return { skip: 0, take: 0 };
    }
    if (offset >= count) {
      offset -= count;
      return { skip: 0, take: 0 };
    }

    const slice = {
      skip: offset,
      take: Math.min(remaining, count - offset),
    };
    offset = 0;
    remaining -= slice.take;
    return slice;
  });
}

/** Why this product can't be bought right now (null = it can). */
export function unavailableReason(product: { name: string; stockStatus?: string | null }): string | null {
  if (product.stockStatus === 'Coming Soon') return `"${product.name}" is coming soon and can't be bought yet. Please remove it from your basket.`;
  if (product.stockStatus === 'Out of Stock') return `"${product.name}" is out of stock. Please remove it from your basket.`;
  return null;
}
