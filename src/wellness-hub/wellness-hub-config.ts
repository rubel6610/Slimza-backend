/**
 * ============================================================================
 *  WELLNESS PRODUCT HUB — managed from Dashboard → Wellness Product Hub
 * ============================================================================
 *
 * Stored as the CMS section `wellness_hub` (GET /cms, PUT /cms/wellness_hub).
 *
 * The homepage "Wellness Product Hub" shows these GROUPS. A group is not a product category:
 * it is a hand-picked, ordered list of products (e.g. "Cleanse & Reset" can hold a tea, a matcha
 * and a shilajit). Shop categories (tea, matcha, shilajit…) are a separate thing (CMS `categories`).
 *
 * Each group has its own page: /wellness-hub/:slug (GET /wellness-hub/:slug).
 * Groups use the normal CMS archive lifecycle (path `groups`, see cms/cms-archive.ts).
 */
import { z } from 'zod';

export const WELLNESS_HUB_CMS_KEY = 'wellness_hub';
export const MAX_GROUP_PRODUCTS = 100;

const text = (max: number) => z.string().trim().max(max);

export const hubGroupSchema = z.object({
  id: z.string().trim().min(1).max(60),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .min(1, 'Every group needs a URL name')
    .max(80)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'URL name: lowercase letters, numbers and dashes only'),
  name: text(60).min(1, 'Every group needs a name'),
  description: text(400),
  /** Uploaded image URL ("" = name only) */
  image: text(1000),
  /** Products in the order they are shown. */
  productIds: z.array(z.string().trim().min(1).max(64)).max(MAX_GROUP_PRODUCTS, `A group can hold up to ${MAX_GROUP_PRODUCTS} products`),
  active: z.boolean(),
  archivedAt: z.string().nullable().optional(),
});

/** Homepage grid: cards per row on phones/tablets and on laptops/desktops (Dashboard → Wellness Product Hub → Layout). */
export const HUB_COLUMNS = {
  mobile: { min: 2, max: 4, default: 4 },
  desktop: { min: 3, max: 8, default: 7 },
} as const;

export const wellnessHubConfigSchema = z.object({
  enabled: z.boolean(),
  title: text(80).min(1, 'Give the section a title'),
  // Optional so sections saved before the setting existed still load and save.
  mobileColumns: z
    .number()
    .int()
    .min(HUB_COLUMNS.mobile.min, `Phones: ${HUB_COLUMNS.mobile.min} to ${HUB_COLUMNS.mobile.max} cards per row`)
    .max(HUB_COLUMNS.mobile.max, `Phones: ${HUB_COLUMNS.mobile.min} to ${HUB_COLUMNS.mobile.max} cards per row`)
    .default(HUB_COLUMNS.mobile.default),
  desktopColumns: z
    .number()
    .int()
    .min(HUB_COLUMNS.desktop.min, `Desktop: ${HUB_COLUMNS.desktop.min} to ${HUB_COLUMNS.desktop.max} cards per row`)
    .max(HUB_COLUMNS.desktop.max, `Desktop: ${HUB_COLUMNS.desktop.min} to ${HUB_COLUMNS.desktop.max} cards per row`)
    .default(HUB_COLUMNS.desktop.default),
  groups: z.array(hubGroupSchema).max(40),
});

export type HubGroup = z.infer<typeof hubGroupSchema>;
export type WellnessHubConfig = z.infer<typeof wellnessHubConfigSchema>;

export const EMPTY_WELLNESS_HUB: WellnessHubConfig = {
  enabled: true,
  title: 'Wellness Product Hub',
  mobileColumns: HUB_COLUMNS.mobile.default,
  desktopColumns: HUB_COLUMNS.desktop.default,
  groups: [],
};

export function parseWellnessHubForSave(raw: unknown): { ok: true; data: WellnessHubConfig } | { ok: false; message: string } {
  const parsed = wellnessHubConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, message: `${issue.message}${issue.path.length ? ` (${issue.path.join('.')})` : ''}` };
  }
  const ids = new Set<string>();
  const slugs = new Set<string>();
  for (const g of parsed.data.groups) {
    if (ids.has(g.id)) return { ok: false, message: `Duplicate group id "${g.id}"` };
    if (slugs.has(g.slug)) return { ok: false, message: `Two groups use the URL name "${g.slug}"` };
    ids.add(g.id);
    slugs.add(g.slug);
  }
  // The same product twice in one group is pointless: keep the first.
  const groups = parsed.data.groups.map((g) => ({ ...g, productIds: [...new Set(g.productIds)] }));
  return { ok: true, data: { ...parsed.data, groups } };
}

/**
 * Puts a product in exactly these groups (from the product form). Groups it is newly added to get it
 * at the end; groups it stays in keep its position; groups not listed lose it. Unknown ids are ignored.
 */
export function setProductGroups(config: WellnessHubConfig, productId: string, groupIds: string[]): WellnessHubConfig {
  const wanted = new Set(groupIds);
  return {
    ...config,
    groups: config.groups.map((g) => {
      const has = g.productIds.includes(productId);
      if (wanted.has(g.id) && !has && g.productIds.length < MAX_GROUP_PRODUCTS) return { ...g, productIds: [...g.productIds, productId] };
      if (!wanted.has(g.id) && has) return { ...g, productIds: g.productIds.filter((id) => id !== productId) };
      return g;
    }),
  };
}

/** Takes deleted products out of every group. */
export function removeProductsFromHub(config: WellnessHubConfig, productIds: string[]): WellnessHubConfig {
  const gone = new Set(productIds);
  return { ...config, groups: config.groups.map((g) => ({ ...g, productIds: g.productIds.filter((id) => !gone.has(id)) })) };
}
