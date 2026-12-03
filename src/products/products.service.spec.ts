import { describe, expect, it, vi } from 'vitest';
import {
  COMING_SOON_WHERE,
  IN_STOCK_WHERE,
  OUT_OF_STOCK_WHERE,
} from './product-availability.js';
import { ProductsService } from './products.service.js';

interface MockProduct {
  id: string;
  slug: string;
  name: string;
  price: number;
  stockStatus: string;
  unlimitedStock: boolean;
  stockQuantity: number;
  featuredRank: number;
  archivedAt: Date | null;
  publishStatus: string;
  isSachet: boolean;
  tags: string[];
  supplyOptions: Array<{ label: string; months: number; price: number }>;
}

function matchesAvailability(product: MockProduct, clause: unknown): boolean {
  if (clause === IN_STOCK_WHERE) {
    return (
      product.stockStatus !== 'Coming Soon' &&
      product.stockStatus !== 'Out of Stock' &&
      (product.unlimitedStock || product.stockQuantity > 0)
    );
  }
  if (clause === COMING_SOON_WHERE) {
    return product.stockStatus === 'Coming Soon';
  }
  if (clause === OUT_OF_STOCK_WHERE) {
    return (
      product.stockStatus === 'Out of Stock' ||
      (!product.unlimitedStock && product.stockQuantity <= 0 && product.stockStatus !== 'Coming Soon')
    );
  }
  return false;
}

function makeCatalogueService(catalogue: MockProduct[]) {
  const filterByBucket = (where: { AND?: unknown[] }) => {
    const bucketClause = where.AND?.at(-1);
    return catalogue
      .filter((p) => matchesAvailability(p, bucketClause))
      .sort((a, b) => a.featuredRank - b.featuredRank);
  };

  const prisma = {
    product: {
      count: vi.fn(async ({ where }: { where: { AND?: unknown[] } }) => filterByBucket(where).length),
      findMany: vi.fn(
        async ({ where, skip = 0, take = 50, select }: { where?: { AND?: unknown[] }; skip?: number; take?: number; select?: unknown }) => {
          if (select) return catalogue;
          return filterByBucket(where ?? {}).slice(skip, skip + take);
        },
      ),
      groupBy: vi.fn().mockResolvedValue([]),
    },
    cmsSection: {
      findUnique: vi.fn().mockResolvedValue({ data: [] }),
    },
  };

  const service = new ProductsService(
    prisma as never,
    { saveAsset: vi.fn() } as never,
  );

  return { service, prisma };
}

function makeService() {
  const sampleProduct = {
    id: 'prod-1',
    slug: 'slimza-detox-elixir',
    name: 'Slimza Detox Elixir',
    price: 27.99,
    archivedAt: null,
    supplyOptions: [{ label: '1 Month Supply', months: 1, price: 27.99 }],
  };

  const prisma = {
    product: {
      findMany: vi.fn().mockResolvedValue([sampleProduct]),
      count: vi.fn().mockResolvedValue(1),
      findUnique: vi.fn().mockResolvedValue(sampleProduct),
      update: vi.fn().mockResolvedValue({ ...sampleProduct, name: 'Updated Tea' }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      groupBy: vi.fn().mockResolvedValue([]),
    },
    cmsSection: {
      findUnique: vi.fn().mockResolvedValue({ data: [] }),
    },
  };

  const mediaService = { saveAsset: vi.fn() };
  const wellnessHub = {
    setProductGroups: vi.fn().mockResolvedValue(undefined),
    removeProducts: vi.fn().mockResolvedValue(undefined),
  };
  const redis = {
    wrap: vi.fn((_key: string, _ttl: number, fn: () => Promise<unknown>) => fn()),
    delByPrefix: vi.fn().mockResolvedValue(undefined),
  };

  const service = new ProductsService(
    prisma as never,
    mediaService as never,
    wellnessHub as never,
    redis as never,
  );

  return { service, prisma, redis, sampleProduct };
}

describe('ProductsService Redis caching', () => {
  it('caches public findAll, findOne, and search calls, and bypasses cache for admin', async () => {
    const { service, redis } = makeService();

    await service.findAll({ category: 'cleanse-reset' }, false);
    expect(redis.wrap).toHaveBeenCalledWith(
      expect.stringContaining('products:list:'),
      180,
      expect.any(Function),
    );

    await service.findOne('slimza-detox-elixir', false);
    expect(redis.wrap).toHaveBeenCalledWith(
      'products:one:slimza-detox-elixir',
      300,
      expect.any(Function),
    );

    await service.search({ q: '', category: [], brand: [], flag: [], status: [], page: 1, limit: 12 });
    expect(redis.wrap).toHaveBeenCalledWith(
      expect.stringContaining('products:search:'),
      120,
      expect.any(Function),
    );

    redis.wrap.mockClear();
    await service.findAll({}, true);
    await service.findOne('prod-1', true);
    expect(redis.wrap).not.toHaveBeenCalled();
  });

  it('search preview (navbar dropdown) selects only the shown fields and skips facet counts', async () => {
    const { service, prisma } = makeService();
    const res = await service.search({ q: 'tea', category: [], brand: [], flag: [], status: [], page: 1, limit: 6, preview: 'true' });
    expect(prisma.product.findMany).toHaveBeenCalledTimes(1); // no tag index scan
    expect(Object.keys(prisma.product.findMany.mock.calls[0][0].select)).toEqual(['id', 'slug', 'name', 'image', 'price', 'originalPrice', 'category']);
    expect(prisma.product.groupBy).not.toHaveBeenCalled();
    expect(res.facets).toEqual({ categories: {}, brands: {}, flags: {}, statuses: {} });
  });

  it('invalidates products and wellness-hub caches on update and archive', async () => {
    const { service, redis } = makeService();

    await service.update('prod-1', { name: 'Updated Tea' });
    expect(redis.delByPrefix).toHaveBeenCalledWith('products:');
    expect(redis.delByPrefix).toHaveBeenCalledWith('wellness-hub:');

    redis.delByPrefix.mockClear();
    await service.archive('prod-1');
    expect(redis.delByPrefix).toHaveBeenCalledWith('products:');
    expect(redis.delByPrefix).toHaveBeenCalledWith('wellness-hub:');
  });
});

describe('Shop availability ordering', () => {
  const product = (
    id: string,
    stockStatus: string,
    featuredRank: number,
    stockQuantity = 10,
    unlimitedStock = false,
  ): MockProduct => ({
    id,
    slug: id,
    name: id,
    price: 20,
    stockStatus,
    unlimitedStock,
    stockQuantity,
    featuredRank,
    archivedAt: null,
    publishStatus: 'published',
    isSachet: false,
    tags: [],
    supplyOptions: [{ label: '1 Month Supply', months: 1, price: 20 }],
  });

  const catalogue = [
    product('oos-top-rank', 'Out of Stock', 1, 10),
    product('soon-1', 'Coming Soon', 2, 0),
    product('zero-qty-oos', 'In Stock', 3, 0, false),
    product('in-stock-1', 'In Stock', 4, 5),
    product('low-stock-1', 'Low Stock', 5, 2),
    product('unlimited-zero-qty', 'In Stock', 6, 0, true),
    product('soon-2', 'Coming Soon', 7, 10),
  ];

  it('orders search results as In Stock -> Coming Soon -> Out of Stock across pages', async () => {
    const { service } = makeCatalogueService(catalogue);

    const page1 = await service.search({
      q: '',
      category: [],
      brand: [],
      flag: [],
      status: [],
      page: 1,
      limit: 4,
    });
    expect(page1.items.map((p) => p.id)).toEqual([
      'in-stock-1',
      'low-stock-1',
      'unlimited-zero-qty',
      'soon-1',
    ]);
    expect(page1.meta).toMatchObject({ total: 7, totalPages: 2, hasNextPage: true });

    const page2 = await service.search({
      q: '',
      category: [],
      brand: [],
      flag: [],
      status: [],
      page: 2,
      limit: 4,
    });
    expect(page2.items.map((p) => p.id)).toEqual([
      'soon-2',
      'oos-top-rank',
      'zero-qty-oos',
    ]);
    expect(page2.meta).toMatchObject({ total: 7, totalPages: 2, hasNextPage: false });
  });

  it('orders public findAll results by availability while keeping admin list direct', async () => {
    const { service, prisma } = makeCatalogueService(catalogue);

    const storefront = await service.findAll({ page: 1, limit: 10 }, false);
    expect(storefront.items.map((p) => p.id)).toEqual([
      'in-stock-1',
      'low-stock-1',
      'unlimited-zero-qty',
      'soon-1',
      'soon-2',
      'oos-top-rank',
      'zero-qty-oos',
    ]);
    expect(storefront.total).toBe(7);

    prisma.product.findMany.mockClear();
    prisma.product.count.mockClear();
    prisma.product.findMany.mockResolvedValueOnce(catalogue);
    prisma.product.count.mockResolvedValueOnce(catalogue.length);

    await service.findAll({ page: 1, limit: 10 }, true);
    expect(prisma.product.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.product.count).toHaveBeenCalledTimes(1);
  });
});
