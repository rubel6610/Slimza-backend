/**
 * What a coupon (including the header / site-wide one) reduces. Set per coupon in Dashboard → Coupon code.
 *  - all:      the whole basket
 *  - products: shop products only (not bundles, not Discovery Packs)
 *  - bundles:  "make your own" bundles only
 *  - sachets:  Discovery Packs (sachet packs) only
 * Delivery and tax are never discounted.
 */
import { z } from 'zod';

export const COUPON_SCOPES = ['all', 'products', 'bundles', 'sachets'] as const;
export type CouponScope = (typeof COUPON_SCOPES)[number];
export const couponScopeSchema = z.enum(COUPON_SCOPES);

export const COUPON_SCOPE_LABEL: Record<CouponScope, string> = {
  all: 'everything',
  products: 'shop products',
  bundles: 'bundles',
  sachets: 'Discovery Packs',
};

export const readCouponScope = (raw: unknown): CouponScope =>
  (COUPON_SCOPES as readonly string[]).includes(String(raw)) ? (raw as CouponScope) : 'all';

/** The part of the basket (GBP) a coupon with this scope reduces. */
export function couponBase(scope: CouponScope, spend: { products: number; bundles: number; sachets: number }): number {
  const total = spend.products + spend.bundles + spend.sachets;
  const base = scope === 'all' ? total : spend[scope];
  return Math.round((base + Number.EPSILON) * 100) / 100;
}
