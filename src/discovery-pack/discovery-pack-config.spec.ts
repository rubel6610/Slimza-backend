import { describe, expect, it } from 'vitest';
import { parseDiscoveryPackForSave } from './discovery-pack-config.js';

const base = {
  enabled: true,
  position: 'after-features',
  eyebrow: 'DISCOVER SOMETHING NEW',
  title: 'The Wellness Discovery Pack',
  tagline: '',
  description: '',
  highlight: 'Free UK Delivery Included',
  imageUrl: '',
  points: ['Try before buying full-size products'],
  packs: [{ id: 'p10', size: 10, price: 9.99, label: '', active: true }],
  note: 'Sachets only.',
};

describe('discovery pack config', () => {
  it('accepts a valid section and drops old fields', () => {
    const parsed = parseDiscoveryPackForSave({ ...base, productId: 'old', items: [] });
    expect(parsed).toMatchObject({ ok: true });
    if (parsed.ok) expect(parsed.data).not.toHaveProperty('items');
  });

  it('needs a title while switched on', () => {
    expect(parseDiscoveryPackForSave({ ...base, title: ' ' }).ok).toBe(false);
    expect(parseDiscoveryPackForSave({ ...base, enabled: false, title: '' }).ok).toBe(true);
  });

  it('needs a live pack while switched on, and no two live packs of the same size', () => {
    expect(parseDiscoveryPackForSave({ ...base, packs: [] }).ok).toBe(false);
    expect(parseDiscoveryPackForSave({ ...base, enabled: false, packs: [] }).ok).toBe(true);
    expect(parseDiscoveryPackForSave({ ...base, packs: [base.packs[0], { ...base.packs[0], id: 'p10b' }] }).ok).toBe(false);
    expect(parseDiscoveryPackForSave({ ...base, packs: [base.packs[0], { ...base.packs[0], id: 'old', active: false }] }).ok).toBe(true);
  });

  it('rejects an unknown position and empty points', () => {
    expect(parseDiscoveryPackForSave({ ...base, position: 'top' }).ok).toBe(false);
    expect(parseDiscoveryPackForSave({ ...base, points: [' '] }).ok).toBe(false);
  });
});
