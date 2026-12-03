import { z } from 'zod';
import { archiveFilterSchema } from '../common/archive/archive.js';
import { STOCK_STATUSES } from './product-availability.js';
import { supplyOptionsSchema } from './supply-options.js';

/** One information tab on the product page. Body is Markdown (the dashboard's rich text editor). */
export const productInfoTabSchema = z.object({
  id: z.string().trim().min(1).max(60),
  title: z.string().trim().min(1, 'Every tab needs a title').max(60),
  body: z.string().max(20_000),
});
export const productInfoTabsSchema = z.array(productInfoTabSchema).max(12, 'A product can have at most 12 tabs');

export const createProductSchema = z.object({
  name: z.string().trim().min(1, 'Product name is required'),
  slug: z.string().trim().optional(),
  description: z.string().trim().optional().default(''),
  /** Not set by the dashboard any more: worked out from the purchase options (the cheapest one). */
  price: z.coerce.number().min(0, 'Price must be 0 or greater').optional().default(0),
  originalPrice: z.coerce.number().optional(),
  discountPercent: z.coerce.number().min(0).max(100).optional().default(0),
  taxIncluded: z.boolean().optional().default(true),
  /** Only used when taxIncluded is false: a percent of the price, or a fixed £ per item. */
  taxType: z.enum(['percent', 'fixed']).optional().default('percent'),
  taxValue: z.coerce.number().min(0).max(10_000).optional().default(0),
  unlimitedStock: z.boolean().optional().default(false),
  stockQuantity: z.coerce.number().int().min(0).optional().default(50),
  /** Coming Soon / Out of Stock: shown in the shop, but can't be bought (see product-availability.ts). */
  stockStatus: z.enum(STOCK_STATUSES).optional().default('In Stock'),
  category: z.string().trim().optional().default('cleanse-reset'),
  categories: z.array(z.string()).optional().default([]),
  brand: z.string().trim().optional().default('slimza-teas'),
  tags: z.array(z.string()).optional().default([]),
  publishStatus: z.enum(['published', 'draft']).optional().default('published'),
  featured: z.boolean().optional().default(false),
  featuredRank: z.coerce.number().int().optional().default(99),
  offered: z.boolean().optional().default(false),
  image: z.string().trim().optional().default(''),
  gallery: z.array(z.string()).optional().default([]),
  sizes: z.unknown().optional(),
  supplyDuration: z.string().trim().optional().default('1 Month'),
  packsPerMonth: z.coerce.number().int().min(1).optional().default(1),
  /** Purchase options on the product page (see supply-options.ts). */
  supplyOptions: supplyOptionsSchema.optional(),
  /** Subscribe & Save available (needs at least one supply option). */
  subscriptionEnabled: z.boolean().optional(),
  /** Wellness Product Hub groups this product belongs to (omit to leave them unchanged). */
  hubGroupIds: z.array(z.string().trim().min(1).max(60)).max(40).optional(),
  /** Product page information tabs (omit to leave them unchanged). */
  infoTabs: productInfoTabsSchema.optional(),
  /** Discovery Pack sachet (create only — ignored on update). */
  isSachet: z.boolean().optional(),
  /** Sachets: most of this sachet in one pack (1 = once). null = no limit. */
  maxPerPack: z.coerce.number().int().min(1).max(100).nullable().optional(),
});
export type CreateProductInput = z.infer<typeof createProductSchema>;

export const updateProductSchema = createProductSchema.partial();
export type UpdateProductInput = z.infer<typeof updateProductSchema>;

export const queryProductSchema = z.object({
  q: z.string().trim().optional(),
  category: z.string().trim().optional(),
  brand: z.string().trim().optional(),
  tag: z.string().trim().optional(),
  publishStatus: z.string().trim().optional(),
  featured: z.enum(['true', 'false']).optional(),
  /** Dashboard product tabs (admins): on-sale | offered | out-of-stock | coming-soon. */
  view: z.enum(['on-sale', 'offered', 'out-of-stock', 'coming-soon']).optional(),
  sort: z.string().trim().optional(),
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
  /** exclude (default) | only | include — honoured for admins only. */
  archived: archiveFilterSchema,
  /** Discovery Pack sachets: left out of every list (default), or the only thing listed ("only"). */
  sachets: z.enum(['exclude', 'only']).optional().default('exclude'),
});
export type QueryProductInput = z.infer<typeof queryProductSchema>;

/** Bulk archive / unarchive / permanent delete all share the same `{ ids }` body. */
export { bulkIdsSchema as bulkProductIdsSchema } from '../common/archive/archive.js';
export type { BulkIdsInput as BulkProductIdsInput } from '../common/archive/archive.js';
