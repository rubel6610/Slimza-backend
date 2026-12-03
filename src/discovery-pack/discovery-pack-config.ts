/**
 * Homepage "Discovery Pack" (starter / taster pack) — CMS section `discovery_pack`
 * (GET /cms, PUT /cms/discovery_pack; managed in Dashboard → Discovery Pack).
 *
 * The sachets are products marked `isSachet` (created and edited on the same dashboard page, never listed
 * with the other products). They are sold only in PACKS: the admin sets the pack sizes and prices here
 * ("10 sachets – £9.99"); the customer picks a pack and fills it with any mix of sachets. A filled pack
 * goes through the basket / checkout as a bundle line with `packId` (checkout.service.ts pricePacks).
 * This section also holds the texts: heading, description, highlight, image, selling points, note, position.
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

/** "10 sachets – £9.99": the customer fills it with exactly `size` sachets, any mix. */
export const sachetPackSchema = z.object({
  id: z.string().trim().min(1).max(60),
  size: z.coerce.number().int().min(1, 'A pack needs at least 1 sachet').max(100),
  price: z.coerce.number().positive('Give the pack a price').max(10_000),
  /** Optional name, e.g. "Starter pack" (empty = "10 sachets") */
  label: text(60),
  active: z.boolean(),
});
export type SachetPack = z.infer<typeof sachetPackSchema>;

export const discoveryPackConfigSchema = z
  .object({
    enabled: z.boolean(),
    position: z.enum(DISCOVERY_PACK_POSITIONS).default('after-features'),
    /** Pack sizes + prices customers can buy (coupons: per coupon, Dashboard → Coupon code → "Applies to"). */
    packs: z.array(sachetPackSchema).max(10).default([]),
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
    const ids = new Set<string>();
    const sizes = new Set<number>();
    value.packs.forEach((pack, i) => {
      if (ids.has(pack.id)) ctx.addIssue({ code: 'custom', message: `Duplicate pack id "${pack.id}"`, path: ['packs', i, 'id'] });
      if (pack.active && sizes.has(pack.size)) ctx.addIssue({ code: 'custom', message: `Two packs of ${pack.size} sachets`, path: ['packs', i, 'size'] });
      ids.add(pack.id);
      if (pack.active) sizes.add(pack.size);
    });
    if (!value.enabled) return;
    if (!value.packs.some((p) => p.active)) ctx.addIssue({ code: 'custom', message: 'Add at least one pack customers can buy', path: ['packs'] });
    if (!value.title) ctx.addIssue({ code: 'custom', message: 'Give the section a title', path: ['title'] });
  });

export type DiscoveryPackConfig = z.infer<typeof discoveryPackConfigSchema>;

/** Saved section for checkout: on/off + live packs (unreadable → off, no packs). */
export function readSachetPacks(raw: unknown): { enabled: boolean; packs: SachetPack[] } {
  const parsed = discoveryPackConfigSchema.safeParse(raw);
  if (!parsed.success) return { enabled: false, packs: [] };
  return { enabled: parsed.data.enabled, packs: parsed.data.packs.filter((p) => p.active) };
}

/** "Starter pack · 10 sachets" / "10 sachets" */
export const packLabel = (pack: Pick<SachetPack, 'size' | 'label'>) =>
  `${pack.label ? `${pack.label} · ` : ''}${pack.size} sachet${pack.size === 1 ? '' : 's'}`;

export function parseDiscoveryPackForSave(
  raw: unknown,
): { ok: true; data: DiscoveryPackConfig } | { ok: false; message: string } {
  const parsed = discoveryPackConfigSchema.safeParse(raw);
  if (parsed.success) return { ok: true, data: parsed.data };
  const issue = parsed.error.issues[0];
  return { ok: false, message: `${issue.message}${issue.path.length ? ` (${issue.path.join('.')})` : ''}` };
}
