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

  it('rejects an unknown position and empty points', () => {
    expect(parseDiscoveryPackForSave({ ...base, position: 'top' }).ok).toBe(false);
    expect(parseDiscoveryPackForSave({ ...base, points: [' '] }).ok).toBe(false);
  });
});
