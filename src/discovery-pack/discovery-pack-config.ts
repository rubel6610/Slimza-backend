/**
 * Homepage "Discovery Pack" (starter / taster pack) — CMS section `discovery_pack`
 * (GET /cms, PUT /cms/discovery_pack; managed in Dashboard → Discovery Pack).
 *
 * The sachets are products marked `isSachet` (created and edited on the same dashboard page, sold one by
 * one through the normal basket / checkout, never listed with the other products). This section holds the
 * texts around them: heading, description, highlight, image, selling points, note and where it sits.
 */
import { z } from 'zod';

export const DISCOVERY_PACK_CMS_KEY = 'discovery_pack';

const text = (max: number) => z.string().trim().max(max);

/** Where the section sits on the homepage (right after this section). */
export const DISCOVERY_PACK_POSITIONS = [
  'after-banner',
  'after-features',
  'after-wellness-hub',
  'after-featured-products',
  'after-categories',
  'after-bundle',
  'after-reviews',
] as const;

export const discoveryPackConfigSchema = z
  .object({
    enabled: z.boolean(),
    position: z.enum(DISCOVERY_PACK_POSITIONS).default('after-features'),
    /** Coupon codes (incl. the header coupon) also reduce sachets. Off → sachets always full price. */
    allowCoupons: z.boolean().default(true),
    /** Small line above the title, e.g. "DISCOVER SOMETHING NEW" */
    eyebrow: text(60),
    title: text(100),
    /** Tagline under the title */
    tagline: text(160),
    description: text(1000),
    /** Highlighted line, e.g. "Only £9.99 – Free UK Delivery Included" */
    highlight: text(120),
    /** Section image ("" = none) */
    imageUrl: text(1000),
    points: z.array(text(160).min(1, 'Remove empty selling points')).max(12),
    /** Small print, e.g. "Sachet contents and serving sizes may vary by product." */
    note: text(300),
  })
  .superRefine((value, ctx) => {
    if (!value.enabled) return;
    if (!value.title) ctx.addIssue({ code: 'custom', message: 'Give the section a title', path: ['title'] });
  });

export type DiscoveryPackConfig = z.infer<typeof discoveryPackConfigSchema>;

/** Coupons on sachets? Missing / unreadable section → yes (the shop's normal behaviour). */
export function sachetCouponsAllowed(raw: unknown): boolean {
  return !(raw && typeof raw === 'object' && (raw as { allowCoupons?: unknown }).allowCoupons === false);
}

export function parseDiscoveryPackForSave(
  raw: unknown,
): { ok: true; data: DiscoveryPackConfig } | { ok: false; message: string } {
  const parsed = discoveryPackConfigSchema.safeParse(raw);
  if (parsed.success) return { ok: true, data: parsed.data };
  const issue = parsed.error.issues[0];
  return { ok: false, message: `${issue.message}${issue.path.length ? ` (${issue.path.join('.')})` : ''}` };
}
