/**
 * "Important Information & Product Disclaimer" — the same box under every product page.
 * CMS section `product_disclaimer` (GET /cms, PUT /cms/product_disclaimer; Dashboard → CMS → Product Disclaimer).
 * Column bodies are Markdown (the dashboard's rich text editor).
 */
import { z } from 'zod';

export const PRODUCT_DISCLAIMER_CMS_KEY = 'product_disclaimer';

export const productDisclaimerConfigSchema = z
  .object({
    enabled: z.boolean(),
    title: z.string().trim().max(120),
    columns: z
      .array(
        z.object({
          id: z.string().trim().min(1).max(60),
          title: z.string().trim().max(80),
          body: z.string().max(10_000),
        }),
      )
      .max(6, 'At most 6 columns'),
  })
  .superRefine((value, ctx) => {
    if (value.enabled && !value.title) ctx.addIssue({ code: 'custom', message: 'Give the box a title', path: ['title'] });
    const ids = new Set<string>();
    value.columns.forEach((c, i) => {
      if (ids.has(c.id)) ctx.addIssue({ code: 'custom', message: `Duplicate column id "${c.id}"`, path: ['columns', i, 'id'] });
      ids.add(c.id);
    });
  });

export type ProductDisclaimerConfig = z.infer<typeof productDisclaimerConfigSchema>;

export function parseProductDisclaimerForSave(
  raw: unknown,
): { ok: true; data: ProductDisclaimerConfig } | { ok: false; message: string } {
  const parsed = productDisclaimerConfigSchema.safeParse(raw);
  if (parsed.success) return { ok: true, data: parsed.data };
  const issue = parsed.error.issues[0];
  return { ok: false, message: `${issue.message}${issue.path.length ? ` (${issue.path.join('.')})` : ''}` };
}
