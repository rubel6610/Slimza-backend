import { describe, expect, it } from 'vitest';
import { parseProductDisclaimerForSave } from './product-disclaimer-config.js';
import { productInfoTabsSchema } from '../products/products.schemas.js';

describe('product disclaimer settings', () => {
  const base = { enabled: true, title: 'Important Information', columns: [{ id: 'a', title: 'Health', body: 'Use **with** care.' }] };
  it('accepts a valid box', () => expect(parseProductDisclaimerForSave(base).ok).toBe(true));
  it('needs a title while shown', () => {
    expect(parseProductDisclaimerForSave({ ...base, title: '' }).ok).toBe(false);
    expect(parseProductDisclaimerForSave({ ...base, enabled: false, title: '' }).ok).toBe(true);
  });
  it('rejects duplicate column ids', () => expect(parseProductDisclaimerForSave({ ...base, columns: [base.columns[0], base.columns[0]] }).ok).toBe(false));
});

describe('product information tabs', () => {
  it('needs a title on every tab and allows at most 12', () => {
    expect(productInfoTabsSchema.safeParse([{ id: 't', title: 'Shipping Info', body: '- Free UK delivery' }]).success).toBe(true);
    expect(productInfoTabsSchema.safeParse([{ id: 't', title: ' ', body: '' }]).success).toBe(false);
    expect(productInfoTabsSchema.safeParse(Array.from({ length: 13 }, (_, i) => ({ id: `t${i}`, title: 'T', body: '' }))).success).toBe(false);
  });
});
