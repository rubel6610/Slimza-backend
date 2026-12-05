/**
 * Storefront FAQ page (`/faq`) managed from Dashboard → CMS → FAQ (`cmsSection` key `"faq"`).
 * Items follow the CMS archive lifecycle (src/cms/cms-archive.ts).
 */
import { z } from 'zod';

export const FAQ_CMS_KEY = 'faq';

export const faqItemSchema = z.object({
  id: z.string().trim().min(1, 'FAQ item id is required').max(80),
  question: z.string().trim().min(1, 'Question is required').max(300),
  answer: z.string().trim().min(1, 'Answer is required').max(5000),
  category: z.string().trim().max(80).optional().default(''),
  active: z.boolean().optional().default(true),
  archivedAt: z.string().nullable().optional(),
});

export const faqConfigSchema = z
  .object({
    heroTitle: z.string().trim().max(120).optional().default('FAQ.'),
    intro: z.string().trim().max(500).optional().default(''),
    eyebrow: z.string().trim().max(80).optional().default(''),
    heading: z.string().trim().max(160).optional().default(''),
    showContactBox: z.boolean().optional().default(true),
    contactTitle: z.string().trim().max(160).optional().default(''),
    contactText: z.string().trim().max(600).optional().default(''),
    contactButtonText: z.string().trim().max(60).optional().default(''),
    contactButtonHref: z.string().trim().max(200).optional().default(''),
    supportEmail: z.string().trim().max(160).optional().default(''),
    items: z.array(faqItemSchema).max(200, 'At most 200 FAQ items are supported'),
  })
  .superRefine((value, ctx) => {
    const ids = new Set<string>();
    value.items.forEach((item, index) => {
      if (ids.has(item.id)) {
        ctx.addIssue({
          code: 'custom',
          message: `Duplicate FAQ item id "${item.id}"`,
          path: ['items', index, 'id'],
        });
      }
      ids.add(item.id);
    });
  });

export type FaqItem = z.infer<typeof faqItemSchema>;
export type FaqConfig = z.infer<typeof faqConfigSchema>;

export function parseFaqForSave(
  raw: unknown,
): { ok: true; data: FaqConfig } | { ok: false; message: string } {
  const parsed = faqConfigSchema.safeParse(raw);
  if (parsed.success) return { ok: true, data: parsed.data };
  const issue = parsed.error.issues[0];
  return {
    ok: false,
    message: `${issue.message}${issue.path.length ? ` (${issue.path.join('.')})` : ''}`,
  };
}
