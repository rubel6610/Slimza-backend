/**
 * Homepage "What Our Customers Say" — CMS section `testimonials`
 * (GET /cms, PUT /cms/testimonials; title + on/off in Dashboard → Product Reviews).
 * The section only shows product reviews the admin featured (src/reviews). There are no
 * hand-written quotes any more: anything else sent here (e.g. old `items`) is dropped.
 */
import { z } from 'zod';

export const TESTIMONIALS_CMS_KEY = 'testimonials';

export const testimonialsConfigSchema = z.object({
  enabled: z.boolean(),
  title: z.string().trim().max(80).min(1, 'Give the section a title'),
});

export type TestimonialsConfig = z.infer<typeof testimonialsConfigSchema>;

export function parseTestimonialsForSave(
  raw: unknown,
): { ok: true; data: TestimonialsConfig } | { ok: false; message: string } {
  const parsed = testimonialsConfigSchema.safeParse(raw);
  if (parsed.success) return { ok: true, data: parsed.data };
  const issue = parsed.error.issues[0];
  return { ok: false, message: `${issue.message}${issue.path.length ? ` (${issue.path.join('.')})` : ''}` };
}
