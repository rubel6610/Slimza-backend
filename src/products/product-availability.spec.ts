import { describe, expect, it } from 'vitest';
import {
  COMING_SOON_WHERE,
  IN_STOCK_WHERE,
  OUT_OF_STOCK_WHERE,
  SHOP_AVAILABILITY_ORDER,
  sliceAvailabilityBuckets,
} from './product-availability.js';

describe('sliceAvailabilityBuckets', () => {
  it('fills page 1 from the first bucket when enough items exist', () => {
    expect(sliceAvailabilityBuckets([15, 4, 6], 1, 12)).toEqual([
      { skip: 0, take: 12 },
      { skip: 0, take: 0 },
      { skip: 0, take: 0 },
    ]);
  });

  it('spills cleanly across In Stock -> Coming Soon -> Out of Stock on boundary pages', () => {
    expect(sliceAvailabilityBuckets([14, 3, 5], 2, 12)).toEqual([
      { skip: 12, take: 2 },
      { skip: 0, take: 3 },
      { skip: 0, take: 5 },
    ]);
  });

  it('skips earlier exhausted buckets on later pages', () => {
    expect(sliceAvailabilityBuckets([2, 5, 4], 2, 4)).toEqual([
      { skip: 0, take: 0 },
      { skip: 2, take: 3 },
      { skip: 0, take: 1 },
    ]);
  });

  it('returns zero takes when page exceeds total items or counts are empty', () => {
    expect(sliceAvailabilityBuckets([3, 2, 1], 4, 5)).toEqual([
      { skip: 0, take: 0 },
      { skip: 0, take: 0 },
      { skip: 0, take: 0 },
    ]);
    expect(sliceAvailabilityBuckets([0, 0, 0], 1, 12)).toEqual([
      { skip: 0, take: 0 },
      { skip: 0, take: 0 },
      { skip: 0, take: 0 },
    ]);
  });
});

describe('SHOP_AVAILABILITY_ORDER', () => {
  it('orders In Stock first, Coming Soon second, Out of Stock third', () => {
    expect(SHOP_AVAILABILITY_ORDER).toEqual([
      IN_STOCK_WHERE,
      COMING_SOON_WHERE,
      OUT_OF_STOCK_WHERE,
    ]);
  });
});
