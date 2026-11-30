import { describe, expect, it } from 'vitest';
import { parseTestimonialsForSave } from './testimonials-config.js';

describe('testimonials (homepage "What Our Customers Say") settings', () => {
  it('keeps the title and on/off, and drops old hand-written quotes', () => {
    const parsed = parseTestimonialsForSave({ enabled: true, title: ' What Our Customers Say ', items: [{ id: 'a', name: 'X', quote: 'Y' }] });
    expect(parsed).toEqual({ ok: true, data: { enabled: true, title: 'What Our Customers Say' } });
  });

  it('needs a title', () => {
    expect(parseTestimonialsForSave({ enabled: true, title: ' ' }).ok).toBe(false);
  });
});
