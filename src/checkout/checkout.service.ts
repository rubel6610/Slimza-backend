import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import type { AuthUserPayload } from '../auth/decorators/current-user.decorator.js';
import {
  archiveWhere,
  assertAllArchivedBeforeDelete,
  assertArchivedBeforeDelete,
  type ArchiveFilter,
} from '../common/archive/archive.js';
import {
  OrderStatus,
  PaymentStatus,
  RefundStatus,
  UserRole,
} from '../generated/prisma/enums.js';
import { evaluateCouponStatus } from '../coupons/coupons.service.js';
import { DISCOVERY_PACK_CMS_KEY, packLabel, readSachetPacks } from '../discovery-pack/discovery-pack-config.js';
import { COUPON_SCOPE_LABEL, couponBase as couponBaseFor, readCouponScope, type CouponScope } from '../coupons/coupon-scope.js';
import { CURRENCY_CMS_KEY, displayCurrencyFor } from '../currency/currency-config.js';
import { ACCOUNT_ACCESS_SELECT, assertAccountUsable } from '../users/account-access.js';
import { LoyaltyService } from '../loyalty/loyalty.service.js';
import { MailService } from '../mail/mail.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { cardBrandName } from '../wallet/wallet-rules.js';
import { unavailableReason } from '../products/product-availability.js';
import { taxFor } from '../products/product-tax.js';
import { pickMethod, quoteShipping, readShippingConfig, SHIPPING_CMS_KEY, type ShippingAddressLike } from '../shipping/shipping-config.js';
import {
  readSubscriptionSettings,
  subscribePercentFor,
  SUBSCRIPTION_SETTINGS_KEY,
  type SubscriptionSettings,
} from '../subscriptions/subscription-settings.js';
import { fallbackOption, intervalLabel, optionDisplayLabel, intervalText, optionUnitPrice, readSupplyOptions, type SupplyOption } from '../products/supply-options.js';
import { WalletService } from '../wallet/wallet.service.js';
import { SubscriptionsService } from '../subscriptions/subscriptions.service.js';
import type {
  CartBundleInput,
  CartLineInput,
  ConfirmOrderInput,
  CreatePaymentIntentInput,
  ProcessRefundInput,
} from './checkout.schemas.js';
import {
  BUNDLE_CMS_KEY,
  DEFAULT_BUNDLE_CONFIG,
  readBundleConfig,
  type BundleConfig,
} from '../bundle/bundle-config.js';
import { bundleRuleError, priceBundle, type BundleLine } from '../bundle/bundle-pricing.js';
import {
  SIZE_TABLES,
  SUPPLY_PLAN_DISCOUNTS,
  round2,
} from './pricing.constants.js';

export interface CalculatedPricing {
  subtotal: number;
  discount: number;
  bundleSavings: number;
  bundleSpend: number;
  bundleReward: number;
  /** Loyalty points spent on this order and the £ they took off. */
  pointsRedeemed: number;
  pointsDiscount: number;
  /** Product spend that earns points (after every discount, excluding delivery). */
  pointsEligibleSpend: number;
  shipping: number;
  shippingMethod: { id: string; name: string; fee: number; eta: string; carrier: string; international: boolean };
  /** Packed weight of everything in the order (grams) — international shipping is priced by it */
  weightGrams: number;
  /** Tax on products whose price doesn't include it — on the full price, never discounted. */
  tax: number;
  /**
   * Subscribe & Save lines. Their first delivery is part of this order; each becomes a subscription
   * that renews every supply length at `unitPrice × quantity` + delivery + `tax` (never discounted).
   */
  subscriptionLines: Array<{
    productId: string;
    productName: string;
    productImage: string;
    option: SupplyOption;
    /** How often it renews — the supply length of the chosen package */
    frequency: { id: string; label: string; interval: 'week' | 'month'; intervalCount: number };
    quantity: number;
    /** Price of one pack on this order, before the coupon (normal price unless "discount on the first order" is on) */
    unitPrice: number;
    /** What each renewal charges per pack: the same as this order (coupon included), so the price never jumps */
    renewalUnitPrice: number;
    /** Tax on one delivery of this line */
    tax: number;
  }>;
  /** What the customer pays: products after every discount, plus the full delivery fee and tax. */
  total: number;
  /** total in pence (Stripe). */
  totalInPence: number;
  promoCode: string | null;
  lineItems: Array<{
    productId: string;
    productName: string;
    productImage: string;
    sizeLabel: string;
    planLabel: string;
    quantity: number;
    unitPrice: number;
    totalPrice: number;
    isBundle: boolean;
    bundleData?: Record<string, unknown>;
  }>;
}

@Injectable()
export class CheckoutService {
  private readonly logger = new Logger(CheckoutService.name);
  private readonly stripe: Stripe | null = null;
  private readonly webhookSecret: string;
  private readonly publishableKey: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    @Optional() private readonly mailService?: MailService,
    @Optional() private readonly loyaltyService?: LoyaltyService,
    @Optional() private readonly walletService?: WalletService,
    @Optional() private readonly subscriptionsService?: SubscriptionsService,
  ) {
    const secretKey =
      this.configService.get<string>('STRIPE_SECRET_KEY') ??
      process.env.STRIPE_SECRET_KEY ??
      '';

    this.publishableKey =
      this.configService.get<string>('STRIPE_PUBLISHABLE_KEY') ??
      process.env.STRIPE_PUBLISHABLE_KEY ??
      '';

    this.webhookSecret =
      this.configService.get<string>('STRIPE_WEBHOOK_SECRET') ??
      process.env.STRIPE_WEBHOOK_SECRET ??
      '';

    if (secretKey) {
      this.stripe = new Stripe(secretKey);
      this.logger.log('Stripe client initialized successfully.');
    } else {
      this.logger.warn('STRIPE_SECRET_KEY not set. Stripe calls will operate in demo mode.');
    }
  }

  getPublishableKey(): string {
    return this.publishableKey;
  }

  async calculatePricing(
    input: {
      lines?: CartLineInput[];
      bundles?: CartBundleInput[];
      promoCode?: string | null;
      shippingMethodId?: string;
      /** Loyalty points the signed-in customer wants to use. */
      pointsToRedeem?: number;
      /** Delivery address: decides UK vs international shipping (and refuses excluded / BFPO / PO Box). */
      shippingAddress?: ShippingAddressLike;
      /** Required to use points. */
      userId?: string | null;
    },
    options?: {
      strictPromo?: boolean;
      strictPoints?: boolean;
      /**
       * Skip the Coming Soon / Out of Stock check. Only for confirming an order the card was
       * already charged for (the product may have changed status while the customer paid).
       */
      allowUnavailable?: boolean;
      /** Subscribe & Save switched on in the dashboard (callers read the settings). */
      subscriptionsEnabled?: boolean;
    },
  ): Promise<CalculatedPricing> {
    const lines = input.lines ?? [];
    const bundles = input.bundles ?? [];
    const lineItems: CalculatedPricing['lineItems'] = [];

    let rawLinesSubtotal = 0;
    // Tax is worked out on full prices (before coupons, bundle discounts or points) and never discounted.
    let tax = 0;
    // Packed weight (grams) of everything, for international shipping.
    const shippingConfig = await this.loadShippingConfig();
    let weightGrams = 0;
    const subscriptionLines: CalculatedPricing['subscriptionLines'] = [];
    let subscriptionSettings: SubscriptionSettings | null = null;

    for (const line of lines) {
      if (!line.qty || line.qty <= 0) continue;
      // Products come only from the database (Dashboard → Products) — no catalogue in code.
      let name = '';
      let basePrice = 0;
      let image = '';
      let lineTax: { taxIncluded?: boolean | null; taxType?: string | null; taxValue?: number | null } = { taxIncluded: true };
      // Supply option chosen on the product page (Dashboard → Products → Purchase options)
      let option: SupplyOption | null = null;
      let canSubscribe = false;
      const sizeType = 'powder' as const;

      {
        const dbProduct = await this.prisma.product.findFirst({
          where: { OR: [{ id: line.productId }, { slug: line.productId }] },
        });
        if (!dbProduct) {
          throw new BadRequestException('A product in your basket is no longer available. Please remove it and try again.');
        }
        // Sachets are only sold in Discovery Packs (a bundle line with a packId), never one by one.
        if (dbProduct.isSachet) {
          throw new BadRequestException(`"${dbProduct.name}" is sold in Discovery Packs only. Please remove it and build a pack instead.`);
        }
        // Archived products are hidden from the shop and cannot be bought,
        // even if a stale basket still references them.
        if (dbProduct?.archivedAt) {
          throw new BadRequestException(
            `"${dbProduct.name}" is no longer available. Please remove it from your basket.`,
          );
        }
        const notForSale = dbProduct && !options?.allowUnavailable ? unavailableReason(dbProduct) : null;
        if (notForSale) throw new BadRequestException(notForSale);
        if (dbProduct) {
          name = dbProduct.name;
          basePrice = dbProduct.price;
          image = dbProduct.image ?? '';
          lineTax = dbProduct;
          const productOptions = readSupplyOptions(dbProduct.supplyOptions);
          // No option named (quick add, "Buy again"…) → the product's first option.
          option = line.optionId ? (productOptions.find((o) => o.id === line.optionId) ?? null) : fallbackOption(productOptions);
          canSubscribe = dbProduct.subscriptionEnabled && !dbProduct.isSachet;
          if (line.optionId && !option) {
            throw new BadRequestException(`That supply option for "${dbProduct.name}" is no longer available. Please choose it again.`);
          }
        }
      }

      if (line.purchase === 'subscription') {
        subscriptionSettings ??= await this.loadSubscriptionSettings();
        if (!option || !canSubscribe) throw new BadRequestException(`"${name}" isn't available on Subscribe & Save.`);
        if (!options?.subscriptionsEnabled) throw new BadRequestException('Subscribe & Save is not available right now.');
      }

      if (option) {
        // Supply option: its own price (minus the Subscribe & Save discount for subscriptions).
        const purchase = line.purchase === 'subscription' ? 'subscription' : 'once';
        // Subscribe & Save renews as often as the supply lasts (2-month supply → every 2 months).
        const frequency =
          purchase === 'subscription' && subscriptionSettings
            ? { id: `${option.interval}-${option.intervalCount}`, label: intervalLabel(option), interval: option.interval, intervalCount: option.intervalCount }
            : null;
        // The recurring price takes the package's Subscribe & Save % (or the store-wide one); the first
        // order only does when "discount on the first order" is on (client brief: first order at normal price).
        const recurringPrice = optionUnitPrice(option, purchase, subscriptionSettings ? subscribePercentFor(option, subscriptionSettings) : 0);
        const unitPrice = frequency && !subscriptionSettings?.discountOnFirstOrder ? optionUnitPrice(option, 'once') : recurringPrice;
        const lineTotal = round2(unitPrice * line.qty);
        rawLinesSubtotal += lineTotal;
        // Tax on the full option price — Subscribe & Save never lowers the tax.
        const optionTax = taxFor(lineTax, option.price, line.qty);
        weightGrams += (option.weightGrams ?? shippingConfig.defaultItemWeightGrams) * line.qty;
        tax += optionTax;
        lineItems.push({
          productId: line.productId,
          productName: name,
          productImage: image,
          sizeLabel: optionDisplayLabel(option),
          planLabel: frequency ? `Subscribe & Save · ${frequency.label}` : 'One-time purchase',
          quantity: line.qty,
          unitPrice,
          totalPrice: lineTotal,
          isBundle: false,
        });
        if (frequency) {
          subscriptionLines.push({
            productId: line.productId,
            productName: name,
            productImage: image,
            option,
            frequency: { id: frequency.id, label: frequency.label, interval: frequency.interval, intervalCount: frequency.intervalCount },
            quantity: line.qty,
            unitPrice,
            renewalUnitPrice: recurringPrice, // the coupon is added below, once it's known
            tax: optionTax,
          });
        }
        continue;
      }

      const sizeTable = SIZE_TABLES[sizeType];
      const sizeIndex =
        line.sizeIndex !== undefined && sizeTable[line.sizeIndex]
          ? line.sizeIndex
          : 0;
      const sizeOption = sizeTable[sizeIndex] ?? sizeTable[0];
      const plan =
        line.months && SUPPLY_PLAN_DISCOUNTS[line.months]
          ? SUPPLY_PLAN_DISCOUNTS[line.months]
          : SUPPLY_PLAN_DISCOUNTS[1];

      const unitPrice = round2(basePrice * sizeOption.multiplier * (1 - plan.discount));
      const lineTotal = round2(unitPrice * line.qty);
      rawLinesSubtotal += lineTotal;
      tax += taxFor(lineTax, unitPrice, line.qty);
      weightGrams += shippingConfig.defaultItemWeightGrams * line.qty;

      lineItems.push({
        productId: line.productId,
        productName: name,
        productImage: image,
        sizeLabel: sizeOption.label,
        planLabel: plan.label,
        quantity: line.qty,
        unitPrice,
        totalPrice: lineTotal,
        isBundle: false,
      });
    }

    // ---- Bundles: rules + prices from the dashboard (CMS section "bundle") ----
    const bundlePricing = await this.priceBundles(bundles, Boolean(options?.allowUnavailable), shippingConfig.defaultItemWeightGrams);
    weightGrams += bundlePricing.weightGrams;
    lineItems.push(...bundlePricing.lineItems);
    tax += bundlePricing.tax;
    const { config: bundleConfig, bundleSpend, bundleSavings, packSpend } = bundlePricing;

    // Bundle totals are already after the tier discount; Discovery Packs are their fixed price.
    const subtotal = round2(rawLinesSubtotal + bundleSpend + packSpend);

    const normalizedPromo = input.promoCode
      ? input.promoCode.trim().toUpperCase()
      : null;

    let promoRate = 0;
    let appliedPromoCode: string | null = null;
    let couponScope: CouponScope = 'all';

    if (normalizedPromo) {
      const coupon = await this.prisma.coupon.findUnique({
        where: { code: normalizedPromo },
      });

      if (!coupon) {
        if (options?.strictPromo) {
          throw new BadRequestException('Invalid coupon code.');
        }
      } else {
        const evaluation = evaluateCouponStatus(coupon);
        if (!evaluation.isValid) {
          if (options?.strictPromo) {
            throw new BadRequestException(
              evaluation.reason ?? 'This coupon has expired or is no longer valid.',
            );
          }
        } else {
          promoRate = Math.min(1, Math.max(0, coupon.discountPercent / 100));
          appliedPromoCode = coupon.code;
          couponScope = readCouponScope(coupon.appliesTo);
        }
      }
    }

    // Each coupon says what it reduces (Dashboard → Coupon code → "Applies to"): everything, shop products,
    // bundles or Discovery Packs. Nothing of that kind in the basket → the code can't be used.
    const couponBase = couponBaseFor(couponScope, { products: rawLinesSubtotal, bundles: bundleSpend, sachets: packSpend });
    if (appliedPromoCode && couponBase <= 0) {
      if (options?.strictPromo) throw new BadRequestException(`This code only works on ${COUPON_SCOPE_LABEL[couponScope]}.`);
      promoRate = 0;
      appliedPromoCode = null;
    }
    const discount = round2(couponBase * promoRate);
    // Subscribe & Save renewals keep the price of this order: the coupon stays on every delivery
    // (e.g. £49.98 → 50% code = £24.99 first order → 15% Subscribe & Save = £21.24 every renewal).
    // (Only when the coupon covers shop products — subscriptions are always shop products.)
    const renewalRate = couponScope === 'all' || couponScope === 'products' ? promoRate : 0;
    for (const sub of subscriptionLines) sub.renewalUnitPrice = round2(sub.renewalUnitPrice * (1 - renewalRate));

    const { spendReward } = bundleConfig;
    const bundleReward =
      spendReward.enabled && bundleSpend > 0 && bundleSpend >= spendReward.threshold
        ? spendReward.amount
        : 0;

    // ---- Shipping (Dashboard → Shipping): UK methods, or international by zone + packed weight ----
    const quote = quoteShipping(shippingConfig, input.shippingAddress ?? {}, weightGrams, {
      ignoreRestrictions: options?.allowUnavailable,
    });
    if (!quote.ok && lineItems.length > 0) {
      // Already paid (recording the order): never fail; otherwise refuse with the reason.
      if (!options?.allowUnavailable) throw new BadRequestException(quote.message);
      this.logger.warn(`Shipping quote failed for a paid order (${quote.reason}); recording it with no delivery fee.`);
    }
    const chosen = quote.ok ? pickMethod(quote, input.shippingMethodId) : null;
    const selectedShipping = chosen
      ? { id: chosen.id, name: chosen.name, fee: chosen.fee, eta: chosen.eta, carrier: chosen.carrier, international: chosen.international }
      : { id: 'uk-standard', name: 'Delivery', fee: 0, eta: '', carrier: '', international: false };

    const shipping =
      lineItems.length > 0 ? selectedShipping.fee : 0;

    // ---- Loyalty points (Slimza Rewards): pay for products, never for delivery ----
    const productsAfterDiscounts = Math.max(0, round2(subtotal - discount - bundleReward));
    const points = await this.planPoints(input.pointsToRedeem ?? 0, input.userId ?? null, productsAfterDiscounts, options?.strictPoints);

    // Delivery is never discounted: coupons, bundle rewards and points only reduce the products,
    // and the full delivery fee is added on top.
    const productsToPay = Math.max(0, round2(productsAfterDiscounts - points.discount));
    tax = round2(tax);
    const total = round2(productsToPay + shipping + tax);
    const totalInPence = Math.round(total * 100);

    return {
      subtotal,
      discount,
      bundleSavings,
      bundleSpend,
      bundleReward,
      pointsRedeemed: points.points,
      pointsDiscount: points.discount,
      pointsEligibleSpend: Math.max(0, round2(productsAfterDiscounts - points.discount)),
      shipping,
      shippingMethod: selectedShipping,
      weightGrams,
      tax,
      subscriptionLines,
      total,
      totalInPence,
      promoCode: appliedPromoCode,
      lineItems,
    };
  }

  /**
   * How many loyalty points this order can use. Points need a signed-in customer.
   * strict (payment step): explain why the request can't be honoured (400).
   * lenient (order confirmation): use what is possible, never fail a paid order.
   */
  private async planPoints(requested: number, userId: string | null, eligibleAmount: number, strict = false) {
    const none = { points: 0, discount: 0 };
    if (!requested || requested <= 0) return none;
    if (!userId || !this.loyaltyService) {
      if (strict) throw new BadRequestException('Sign in to use your loyalty points.');
      return none;
    }
    const { config, balance } = await this.loyaltyService.getRedeemContext(userId);
    const plan = this.loyaltyService.planRedemption(config, requested, balance, eligibleAmount);
    if (strict && plan.points < requested) {
      const messages: Record<string, string> = {
        disabled: `${config.programName} is paused, so points can't be used right now.`,
        balance: `You have ${balance} points available.`,
        minimum: `You can use points from ${config.redeem.minPoints} points.`,
        order: 'That is more points than this order can use.',
      };
      throw new BadRequestException(messages[plan.limitedBy ?? 'order']);
    }
    return { points: plan.points, discount: plan.discount };
  }

  /** Reads the dashboard's bundle settings (CMS section "bundle"), falling back to the defaults. */
  private async loadBundleConfig(): Promise<BundleConfig> {
    if (!this.prisma.cmsSection?.findUnique) return DEFAULT_BUNDLE_CONFIG;
    const record = await this.prisma.cmsSection.findUnique({ where: { key: BUNDLE_CMS_KEY } });
    return readBundleConfig(record?.data);
  }

  /**
   * Prices "make your own bundle" entries against the database, never the
   * browser's numbers. Each bundle must satisfy the dashboard rules
   * (min/max items, per-category limit, allowed categories) or checkout fails
   * with 400 and a message the customer can act on.
   */
  private async priceBundles(allBundles: CartBundleInput[], allowUnavailable = false, defaultWeight = 0): Promise<{
    config: BundleConfig;
    bundleSpend: number;
    /** Discovery Packs (bundle lines with a packId), at their fixed price */
    packSpend: number;
    bundleSavings: number;
    lineItems: CalculatedPricing['lineItems'];
    /** Tax on the bundled products' full prices */
    tax: number;
    /** Packed weight of the bundles (each product's first purchase option, or the default) */
    weightGrams: number;
  }> {
    const config = await this.loadBundleConfig();
    const filled = allBundles.filter((b) => b.qty > 0 && Array.isArray(b.items) && b.items.length > 0);
    // Discovery Packs travel as bundle lines with a packId; they have their own rules and fixed price.
    const packs = await this.pricePacks(filled.filter((b) => b.packId), allowUnavailable, defaultWeight);
    const active = filled.filter((b) => !b.packId);
    if (active.length === 0) {
      return { config, bundleSpend: 0, packSpend: packs.spend, bundleSavings: 0, lineItems: packs.lineItems, tax: packs.tax, weightGrams: packs.weightGrams };
    }

    if (!config.enabled) {
      throw new BadRequestException(
        'Bundles are not available right now. Please remove the bundle from your basket.',
      );
    }

    const ids = [...new Set(active.flatMap((b) => b.items.map((i) => i.productId)))];
    const products = this.prisma.product?.findMany
      ? await this.prisma.product.findMany({ where: { id: { in: ids } } })
      : [];
    const byId = new Map(products.map((p) => [p.id, p]));
    const categoryName = await this.categoryNameResolver();

    let bundleSpend = 0;
    let bundleSavings = 0;
    let bundleTax = 0;
    let bundleWeight = 0;
    const lineItems: CalculatedPricing['lineItems'] = [];

    for (const b of active) {
      const lines: BundleLine[] = b.items.map((item) => {
        const p = byId.get(item.productId);
        if (!p || p.archivedAt || p.publishStatus !== 'published' || p.isSachet) {
          throw new BadRequestException(
            `${p ? `"${p.name}"` : 'A product in your bundle'} is no longer available. Please rebuild your bundle.`,
          );
        }
        const notForSale = allowUnavailable ? null : unavailableReason(p);
        if (notForSale) throw new BadRequestException(notForSale.replace('remove it from your basket', 'rebuild your bundle'));
        return {
          product: {
            id: p.id,
            name: p.name,
            image: p.image ?? '',
            price: p.price,
            originalPrice: p.originalPrice ?? null,
            category: p.category,
          },
          qty: item.qty ?? 1,
        };
      });

      const ruleError = bundleRuleError(config, lines, categoryName);
      if (ruleError) throw new BadRequestException(ruleError);

      const priced = priceBundle(config, lines);
      const bundleTotal = round2(priced.total * b.qty);
      // Tax on each product's full price (the bundle discount doesn't reduce tax).
      for (const item of b.items) {
        const p = byId.get(item.productId);
        if (p) bundleTax += taxFor(p, p.price, (item.qty ?? 1) * b.qty);
        const itemWeight = p ? (readSupplyOptions(p.supplyOptions)[0]?.weightGrams ?? defaultWeight) : defaultWeight;
        bundleWeight += itemWeight * (item.qty ?? 1) * b.qty;
      }
      bundleSpend += bundleTotal;
      bundleSavings += round2(priced.discount * b.qty);

      lineItems.push({
        productId: `bundle-${priced.items.map((i) => i.productId).join('+')}`,
        productName: `Custom Bundle (${priced.items.map((i) => i.name).join(', ')})`,
        productImage: priced.items[0]?.image ?? '',
        sizeLabel: 'Custom Bundle',
        planLabel: `${priced.units} items${priced.percent ? ` · ${priced.percent}% off` : ''}`,
        quantity: b.qty,
        unitPrice: priced.total,
        totalPrice: bundleTotal,
        isBundle: true,
        bundleData: {
          items: priced.items,
          subtotal: priced.subtotal,
          discountPercent: priced.percent,
          discount: priced.discount,
          total: priced.total,
        },
      });
    }

    return {
      config,
      bundleSpend: round2(bundleSpend),
      packSpend: packs.spend,
      bundleSavings: round2(bundleSavings),
      lineItems: [...lineItems, ...packs.lineItems],
      tax: round2(bundleTax + packs.tax),
      weightGrams: bundleWeight + packs.weightGrams,
    };
  }

  /**
   * Discovery Packs: a pack from Dashboard → Discovery Pack ("10 sachets – £9.99") filled with exactly
   * `size` sachets, any mix. Priced at the pack's price, never the browser's numbers.
   */
  private async pricePacks(packLines: CartBundleInput[], allowUnavailable: boolean, defaultWeight: number) {
    const empty = { spend: 0, lineItems: [] as CalculatedPricing['lineItems'], tax: 0, weightGrams: 0 };
    if (packLines.length === 0) return empty;
    const record = this.prisma.cmsSection?.findUnique ? await this.prisma.cmsSection.findUnique({ where: { key: DISCOVERY_PACK_CMS_KEY } }) : null;
    const config = readSachetPacks(record?.data);
    if (!config.enabled && !allowUnavailable) {
      throw new BadRequestException('Discovery Packs are not available right now. Please remove the pack from your basket.');
    }
    const ids = [...new Set(packLines.flatMap((b) => b.items.map((i) => i.productId)))];
    const products = this.prisma.product?.findMany ? await this.prisma.product.findMany({ where: { id: { in: ids } } }) : [];
    const byId = new Map(products.map((p) => [p.id, p]));

    let spend = 0;
    let tax = 0;
    let weightGrams = 0;
    const lineItems: CalculatedPricing['lineItems'] = [];
    for (const b of packLines) {
      const pack = config.packs.find((p) => p.id === b.packId);
      if (!pack) throw new BadRequestException('That Discovery Pack is no longer available. Please build your pack again.');
      const count = b.items.reduce((n, i) => n + (i.qty ?? 1), 0);
      if (count !== pack.size) {
        throw new BadRequestException(`A ${packLabel(pack)} pack needs exactly ${pack.size} sachets (it has ${count}).`);
      }
      // The same sachet may be split over several lines — count it once.
      const perSachet = new Map<string, number>();
      for (const item of b.items) perSachet.set(item.productId, (perSachet.get(item.productId) ?? 0) + (item.qty ?? 1));
      const items = b.items.map((item) => {
        const p = byId.get(item.productId);
        if (!p || !p.isSachet || p.archivedAt || p.publishStatus !== 'published') {
          throw new BadRequestException(`${p ? `"${p.name}"` : 'A sachet in your pack'} is no longer available. Please build your pack again.`);
        }
        // Dashboard → Discovery Pack → sachet → "How many in one pack".
        if (p.maxPerPack && (perSachet.get(p.id) ?? 0) > p.maxPerPack) {
          throw new BadRequestException(
            p.maxPerPack === 1 ? `"${p.name}" can only be in a pack once.` : `A pack can hold at most ${p.maxPerPack} × "${p.name}".`,
          );
        }
        const notForSale = allowUnavailable ? null : unavailableReason(p);
        if (notForSale) throw new BadRequestException(notForSale.replace('remove it from your basket', 'build your pack again'));
        return { p, qty: item.qty ?? 1 };
      });
      const total = round2(pack.price * b.qty);
      const sachetShare = pack.price / pack.size;
      for (const { p, qty } of items) {
        // Tax on each sachet's share of the pack price (never discounted).
        tax += taxFor(p, sachetShare, qty * b.qty);
        weightGrams += (readSupplyOptions(p.supplyOptions)[0]?.weightGrams ?? defaultWeight) * qty * b.qty;
      }
      spend += total;
      lineItems.push({
        productId: `pack-${pack.id}`,
        productName: `Discovery Pack · ${packLabel(pack)}`,
        productImage: items[0]?.p.image ?? '',
        sizeLabel: packLabel(pack),
        planLabel: items.map(({ p, qty }) => `${qty}× ${p.name}`).join(', ').slice(0, 190),
        quantity: b.qty,
        unitPrice: pack.price,
        totalPrice: total,
        isBundle: true,
        bundleData: {
          kind: 'sachet-pack',
          packId: pack.id,
          size: pack.size,
          // `price` = this sachet's share of the pack price (orders pages show it per item).
          items: items.map(({ p, qty }) => ({ productId: p.id, name: p.name, image: p.image ?? '', qty, price: round2(sachetShare) })),
          total: pack.price,
        },
      });
    }
    return { spend: round2(spend), lineItems, tax: round2(tax), weightGrams };
  }

  /** slug → category display name (from the CMS categories section), for error messages. */
  private async categoryNameResolver(): Promise<(slug: string) => string> {
    const record = this.prisma.cmsSection?.findUnique
      ? await this.prisma.cmsSection.findUnique({ where: { key: 'categories' } })
      : null;
    const list = Array.isArray(record?.data) ? (record.data as Array<{ slug?: unknown; name?: unknown }>) : [];
    const names = new Map(
      list
        .filter((c) => typeof c.slug === 'string' && typeof c.name === 'string')
        .map((c) => [c.slug as string, c.name as string]),
    );
    return (slug) => names.get(slug) ?? slug;
  }

  /**
   * Who may buy:
   *  - not an admin (by role or by the order email), and
   *  - not a suspended / archived account (src/users/account-access.ts),
   *    checked by the signed-in user AND by the order email, so a suspended
   *    customer can't sign out and buy "as a guest" with the same email.
   * Runs before the PaymentIntent is created and again before the order is saved.
   */
  private async assertPurchaserCanBuy(
    email?: string,
    userRole?: UserRole,
    userId?: string,
  ): Promise<void> {
    if (userRole === UserRole.ADMIN) {
      throw new ForbiddenException(
        'Admin accounts are not allowed to purchase products. Please sign in with a customer account.',
      );
    }

    if (!this.prisma.user?.findUnique) return;

    if (userId) {
      const buyer = await this.prisma.user.findUnique({
        where: { id: userId },
        select: ACCOUNT_ACCESS_SELECT,
      });
      if (buyer) assertAccountUsable(buyer);
    }

    const normalizedEmail = email?.trim().toLowerCase();
    if (normalizedEmail) {
      const existingUser = await this.prisma.user.findUnique({
        where: { email: normalizedEmail },
        select: { role: true, ...ACCOUNT_ACCESS_SELECT },
      });
      if (existingUser?.role === UserRole.ADMIN) {
        throw new ForbiddenException(
          'Admin accounts are not allowed to purchase products. Please use a customer account.',
        );
      }
      if (existingUser) assertAccountUsable(existingUser);
    }
  }

  async createPaymentIntent(
    input: CreatePaymentIntentInput,
    userId?: string,
    userRole?: UserRole,
  ): Promise<{
    mode: 'stripe' | 'demo';
    clientSecret: string | null;
    paymentIntentId: string | null;
    pricing: {
      total: number;
      shipping: number;
      discount: number;
      pointsRedeemed: number;
      pointsDiscount: number;
      shippingMethod: { id: string; name: string; fee: number; eta: string; carrier: string; international: boolean };
    };
  }> {
    await this.assertPurchaserCanBuy(input.shippingAddress?.email, userRole, userId);

    const pricing = await this.calculatePricing(
      {
        lines: input.lines,
        bundles: input.bundles,
        promoCode: input.promoCode,
        shippingMethodId: input.shippingMethodId,
        pointsToRedeem: input.pointsToRedeem,
        userId,
        shippingAddress: input.shippingAddress,
      },
      { strictPromo: true, strictPoints: true, subscriptionsEnabled: await this.subscriptionsOn() },
    );

    if (pricing.lineItems.length === 0 || pricing.total <= 0) {
      throw new BadRequestException('Shopping basket is empty or has a total of zero.');
    }
    const hasSubscriptions = pricing.subscriptionLines.length > 0;
    if (hasSubscriptions) this.assertCanSubscribe(userId, input.acceptSubscriptionTerms);

    const pricingOut = {
      total: pricing.total,
      shipping: pricing.shipping,
      discount: pricing.discount,
      pointsRedeemed: pricing.pointsRedeemed,
      pointsDiscount: pricing.pointsDiscount,
      shippingMethod: pricing.shippingMethod,
    };

    if (!this.stripe) {
      this.logger.warn('Stripe secret key is not set. Falling back to demo mode.');
      return { mode: 'demo', clientSecret: null, paymentIntentId: null, pricing: pricingOut };
    }

    // Saved cards (Account → Wallet): pay with one, or save the new card for next time.
    let customer: string | undefined;
    let paymentMethod: string | undefined;
    if (userId && this.walletService?.cardsEnabled) {
      if (input.savedCardId) {
        customer = await this.walletService.assertCardBelongs(userId, input.savedCardId);
        paymentMethod = input.savedCardId;
      } else if (input.saveCard || hasSubscriptions) {
        // Subscribe & Save renewals are charged to this card later, so it is always saved.
        customer = await this.walletService.ensureCustomer(userId);
      }
    }

    try {
      const intent = await this.stripe.paymentIntents.create({
        amount: pricing.totalInPence,
        currency: 'gbp',
        automatic_payment_methods: {
          enabled: true,
        },
        ...(customer && { customer }),
        ...(paymentMethod && { payment_method: paymentMethod }),
        ...(customer && (input.saveCard || hasSubscriptions) && { setup_future_usage: 'off_session' as const }),
        receipt_email: input.shippingAddress.email,
        metadata: {
          customerName: input.shippingAddress.name,
          customerEmail: input.shippingAddress.email,
          customerPhone: input.shippingAddress.phone,
          shippingMethod: pricing.shippingMethod.id,
          promoCode: pricing.promoCode ?? '',
          userId: userId ?? '',
          pointsRedeemed: String(pricing.pointsRedeemed),
        },
      });

      return {
        mode: 'stripe',
        clientSecret: intent.client_secret,
        paymentIntentId: intent.id,
        pricing: pricingOut,
      };
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Failed to create payment session';
      this.logger.error(`Stripe paymentIntent error: ${message}`, err);
      throw new InternalServerErrorException(
        'Payment setup failed. Please try again or choose another payment method.',
      );
    }
  }

  async confirmOrder(
    input: ConfirmOrderInput,
    userId?: string,
    userRole?: UserRole,
  ) {
    await this.assertPurchaserCanBuy(input.shippingAddress?.email, userRole, userId);

    const pricing = await this.calculatePricing(
      {
        lines: input.lines,
        bundles: input.bundles,
        promoCode: input.promoCode,
        shippingMethodId: input.shippingMethodId,
        pointsToRedeem: input.pointsToRedeem,
        userId,
        shippingAddress: input.shippingAddress,
      },
      {
        strictPromo: input.paymentMode === 'demo',
        strictPoints: input.paymentMode === 'demo',
        // The card was already charged: record the order even if a product changed status meanwhile.
        allowUnavailable: input.paymentMode === 'stripe' && Boolean(input.paymentIntentId),
        subscriptionsEnabled: input.paymentMode === 'stripe' ? true : await this.subscriptionsOn(),
      },
    );
    if (pricing.subscriptionLines.length > 0) {
      if (input.paymentMode !== 'stripe' || !input.paymentIntentId) {
        throw new BadRequestException('Subscribe & Save needs a card payment. Please pay by card.');
      }
      this.assertCanSubscribe(userId, input.acceptSubscriptionTerms);
    }

    // Check if an order already exists for this paymentIntentId
    if (input.paymentIntentId) {
      const existing = await this.prisma.order.findUnique({
        where: { paymentIntentId: input.paymentIntentId },
        include: { items: true },
      });
      if (existing) {
        return existing;
      }
    }

    let paymentStatus: PaymentStatus = PaymentStatus.PENDING;
    // Every new order starts as Placed; admins move it to Processing → Shipped → Delivered.
    const orderStatus: OrderStatus = OrderStatus.PLACED;
    let stripeChargeId: string | null = null;
    let cardLabel: string | null = null;
    // Card + Stripe customer of this payment: Subscribe & Save renewals are charged to them.
    let paidWithCard: string | null = null;
    let stripeCustomerId: string | null = null;

    if (input.paymentIntentId && this.stripe) {
      try {
        const intent = await this.stripe.paymentIntents.retrieve(input.paymentIntentId, {
          expand: ['payment_method'],
        });
        // "Visa •••• 4242" for the customer's wallet / receipts.
        const pm = intent.payment_method;
        if (pm && typeof pm !== 'string' && pm.card) {
          cardLabel = `${cardBrandName(pm.card.brand)} •••• ${pm.card.last4}`;
        }
        paidWithCard = typeof pm === 'string' ? pm : (pm?.id ?? null);
        stripeCustomerId = typeof intent.customer === 'string' ? intent.customer : (intent.customer?.id ?? null);
        if (intent.status === 'succeeded') {
          paymentStatus = PaymentStatus.PAID;
          if (typeof intent.latest_charge === 'string') {
            stripeChargeId = intent.latest_charge;
          }
        } else if (intent.status === 'processing') {
          paymentStatus = PaymentStatus.PENDING;
        } else {
          paymentStatus = PaymentStatus.PENDING;
        }
      } catch (err) {
        this.logger.warn(
          `Could not verify PaymentIntent ${input.paymentIntentId} with Stripe: ${err instanceof Error ? err.message : ''}`,
        );
        paymentStatus = PaymentStatus.PAID;
      }
    } else {
      paymentStatus = PaymentStatus.PAID;
    }

    // Generate unique order number (e.g. SLZ-54219)
    let orderNumber = `SLZ-${Math.floor(10000 + Math.random() * 89999)}`;
    for (let attempts = 0; attempts < 5; attempts++) {
      const conflict = await this.prisma.order.findUnique({
        where: { orderNumber },
        select: { id: true },
      });
      if (!conflict) break;
      orderNumber = `SLZ-${Math.floor(10000 + Math.random() * 89999)}`;
    }

    // Determine user ID: from argument or by looking up matching email
    let finalUserId: string | null = userId ?? null;
    if (!finalUserId && input.shippingAddress.email) {
      const matchingUser = await this.prisma.user.findUnique({
        where: { email: input.shippingAddress.email.toLowerCase().trim() },
        select: { id: true },
      });
      if (matchingUser) {
        finalUserId = matchingUser.id;
      }
    }

    const pointsEarned = this.loyaltyService
      ? await this.loyaltyService.pointsForOrder(finalUserId, pricing.pointsEligibleSpend)
      : 0;

    // Earnings by currency: what the customer was viewing in, at today's rate (from the server's config).
    const display = await this.resolveDisplayCurrency(input.displayCurrency);

    const order = await this.prisma.order.create({
      data: {
        orderNumber,
        userId: finalUserId,
        customerEmail: input.shippingAddress.email.toLowerCase().trim(),
        customerName: input.shippingAddress.name.trim(),
        customerPhone: input.shippingAddress.phone.trim(),
        shippingAddress: input.shippingAddress as any,
        shippingMethod: pricing.shippingMethod.id,
        shippingLabel: [pricing.shippingMethod.name, pricing.shippingMethod.carrier].filter(Boolean).join(' · ').slice(0, 190),
        shippingFee: pricing.shipping,
        tax: pricing.tax,
        subtotal: pricing.subtotal,
        discount: pricing.discount,
        bundleSavings: pricing.bundleSavings,
        bundleReward: pricing.bundleReward,
        pointsRedeemed: pricing.pointsRedeemed,
        pointsDiscount: pricing.pointsDiscount,
        pointsEarned,
        promoCode: pricing.promoCode,
        total: pricing.total,
        currency: 'gbp',
        displayCurrency: display.code,
        displayRate: display.rate,
        status: orderStatus,
        paymentStatus,
        paymentMode: input.paymentMode ?? 'stripe',
        paymentLabel: this.paymentLabelFor(input.paymentMode ?? 'stripe', cardLabel ?? input.paymentLabel),
        paymentIntentId: input.paymentIntentId ?? null,
        stripeChargeId,
        items: {
          create: pricing.lineItems.map((item) => ({
            productId: item.productId,
            productName: item.productName,
            productImage: item.productImage,
            sizeLabel: item.sizeLabel,
            planLabel: item.planLabel,
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            totalPrice: item.totalPrice,
            isBundle: item.isBundle,
            bundleData: (item.bundleData as any) ?? undefined,
          })),
        },
      },
      include: {
        items: true,
      },
    });

    // Subscribe & Save: the first delivery is in this order; start the renewals now it's paid.
    if (pricing.subscriptionLines.length > 0 && userId && paymentStatus === PaymentStatus.PAID && this.subscriptionsService) {
      await this.subscriptionsService.startFromOrder({
        userId,
        order,
        lines: pricing.subscriptionLines,
        shippingMethod: pricing.shippingMethod.id,
        shippingFee: pricing.shipping,
        shippingAddress: input.shippingAddress,
        paymentLabel: order.paymentLabel,
        stripeCustomerId,
        paymentMethodId: paidWithCard,
      });
    }

    if (pricing.promoCode) {
      await this.prisma.coupon.updateMany({
        where: { code: pricing.promoCode },
        data: { uses: { increment: 1 } },
      });
    }

    this.logger.log(`Order ${order.orderNumber} successfully recorded in database.`);

    // Loyalty: spend the redeemed points, book the points this order earns (pending until delivered).
    if (this.loyaltyService) {
      await this.loyaltyService
        .recordOrder({
          orderId: order.id,
          orderNumber: order.orderNumber,
          redeemUserId: userId ?? null,
          pointsRedeemed: pricing.pointsRedeemed,
          earnUserId: finalUserId,
          pointsEarned,
          paid: paymentStatus === PaymentStatus.PAID || paymentStatus === PaymentStatus.PENDING,
        })
        .catch((err) => this.logger.error(`Loyalty booking failed for #${order.orderNumber}: ${err instanceof Error ? err.message : err}`));
    }

    // Send order confirmation email to admin & customer without blocking checkout response
    if (this.mailService) {
      const shippingAddr =
        (order.shippingAddress as Record<string, string | undefined>) ?? {};
      void this.mailService
        .sendOrderConfirmationEmails({
          id: order.id,
          orderNumber: order.orderNumber,
          customerName: order.customerName,
          customerEmail: order.customerEmail,
          customerPhone: order.customerPhone,
          status: order.status,
          paymentStatus: order.paymentStatus,
          subtotal: order.subtotal,
          discount: order.discount,
          bundleReward: order.bundleReward,
          promoCode: order.promoCode,
          shippingFee: order.shippingFee,
          tax: order.tax,
          shippingMethod: order.shippingMethod,
          total: order.total,
          shippingAddress: shippingAddr,
          items: order.items.map((item) => ({
            productName: item.productName,
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            totalPrice: item.totalPrice,
            sizeLabel: item.sizeLabel,
            planLabel: item.planLabel,
          })),
        })
        .catch((err) => {
          this.logger.warn(
            `Order email dispatch failed for #${order.orderNumber}: ${err instanceof Error ? err.message : ''}`,
          );
        });
    }

    return order;
  }

  async getMyOrders(userId: string, email?: string) {
    const normalizedEmail = email?.trim().toLowerCase();
    return this.prisma.order.findMany({
      where: normalizedEmail
        ? {
            OR: [{ userId }, { customerEmail: normalizedEmail }],
          }
        : { userId },
      include: {
        items: true,
        refundRequest: true,
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async requestRefund(orderId: string, user: AuthUserPayload, reason: string) {
    const order = await this.prisma.order.findFirst({
      where: {
        OR: [{ id: orderId }, { orderNumber: orderId }],
      },
      include: {
        items: true,
        refundRequest: true,
      },
    });

    if (!order) {
      throw new NotFoundException('Order not found.');
    }

    const userEmail = user.email?.trim().toLowerCase();
    const isOwner =
      order.userId === user.sub ||
      (Boolean(userEmail) && order.customerEmail.toLowerCase() === userEmail);

    if (!isOwner) {
      throw new NotFoundException('Order not found.');
    }

    if (order.status === OrderStatus.DELIVERED) {
      throw new BadRequestException(
        'Delivered orders cannot be requested for non-delivered refund.',
      );
    }

    if (order.paymentStatus === PaymentStatus.REFUNDED) {
      throw new BadRequestException('This order has already been refunded.');
    }

    if (order.status === OrderStatus.CANCELLED) {
      throw new BadRequestException('Cancelled orders cannot be requested for refund.');
    }

    if (
      order.refundRequest &&
      (order.refundRequest.status === RefundStatus.REQUESTED ||
        order.refundRequest.status === RefundStatus.REFUNDED ||
        order.refundRequest.status === RefundStatus.APPROVED)
    ) {
      throw new ConflictException(
        'A refund request for this order is already in progress or completed.',
      );
    }

    const refundRequest = order.refundRequest
      ? await this.prisma.refundRequest.update({
          where: { id: order.refundRequest.id },
          data: {
            reason,
            status: RefundStatus.REQUESTED,
            adminNote: null,
            processedAt: null,
          },
          include: {
            order: { include: { items: true } },
          },
        })
      : await this.prisma.refundRequest.create({
          data: {
            orderId: order.id,
            userId: user.sub,
            customerEmail: order.customerEmail,
            customerName: order.customerName,
            amount: order.total,
            currency: order.currency,
            reason,
            status: RefundStatus.REQUESTED,
          },
          include: {
            order: { include: { items: true } },
          },
        });

    this.logger.log(
      `Refund request ${refundRequest.id} submitted for order #${order.orderNumber} by ${order.customerEmail}`,
    );

    return refundRequest;
  }

  async getAdminRefunds(params?: { status?: RefundStatus; search?: string }) {
    const where: any = {};
    if (
      params?.status &&
      Object.values(RefundStatus).includes(params.status)
    ) {
      where.status = params.status;
    }
    if (params?.search?.trim()) {
      const term = params.search.trim();
      where.OR = [
        { customerName: { contains: term } },
        { customerEmail: { contains: term } },
        { reason: { contains: term } },
        { order: { orderNumber: { contains: term } } },
      ];
    }

    const [refunds, allRefunds] = await Promise.all([
      this.prisma.refundRequest.findMany({
        where,
        include: {
          order: {
            include: {
              items: true,
              user: {
                select: {
                  id: true,
                  name: true,
                  email: true,
                  avatarUrl: true,
                },
              },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.refundRequest.findMany({
        select: { status: true, amount: true },
      }),
    ]);

    const summary = {
      total: allRefunds.length,
      requested: allRefunds.filter((r) => r.status === RefundStatus.REQUESTED)
        .length,
      refunded: allRefunds.filter((r) => r.status === RefundStatus.REFUNDED)
        .length,
      rejected: allRefunds.filter((r) => r.status === RefundStatus.REJECTED)
        .length,
      totalRefundedAmount: round2(
        allRefunds
          .filter((r) => r.status === RefundStatus.REFUNDED)
          .reduce((sum, r) => sum + r.amount, 0),
      ),
    };

    return { refunds, summary };
  }

  async processRefund(refundId: string, input: ProcessRefundInput) {
    const refund = await this.prisma.refundRequest.findUnique({
      where: { id: refundId },
      include: {
        order: { include: { items: true } },
      },
    });

    if (!refund) {
      throw new NotFoundException('Refund request not found.');
    }

    if (refund.status === RefundStatus.REFUNDED) {
      throw new BadRequestException('This refund request has already been refunded.');
    }

    const adminNote = input.adminNote?.trim() || null;

    if (input.action === 'REJECT') {
      const updated = await this.prisma.refundRequest.update({
        where: { id: refund.id },
        data: {
          status: RefundStatus.REJECTED,
          adminNote,
          processedAt: new Date(),
        },
        include: {
          order: { include: { items: true } },
        },
      });
      this.logger.log(
        `Refund request ${refund.id} for order #${refund.order.orderNumber} rejected by admin.`,
      );
      return updated;
    }

    // APPROVE_REFUND: execute real Stripe refund when paid via Stripe
    const order = refund.order;
    if (order.paymentStatus === PaymentStatus.REFUNDED) {
      throw new BadRequestException('This order has already been refunded.');
    }

    let stripeRefundId: string | null = null;

    // Refunds always go back to the card through Stripe (only the card part was charged there).
    if (order.paymentMode === 'stripe' && order.paymentIntentId) {
      if (!this.stripe) {
        throw new BadRequestException(
          'Stripe is not configured on the server. Cannot process Stripe refund.',
        );
      }

      try {
        const stripeRefund = await this.stripe.refunds.create({
          payment_intent: order.paymentIntentId,
          reason: 'requested_by_customer',
          metadata: {
            orderNumber: order.orderNumber,
            orderId: order.id,
            refundRequestId: refund.id,
          },
        });
        stripeRefundId = stripeRefund.id;
        this.logger.log(
          `Stripe refund ${stripeRefund.id} created for order #${order.orderNumber} (PI: ${order.paymentIntentId})`,
        );
      } catch (err: unknown) {
        const message =
          err instanceof Error ? err.message : 'Stripe refund failed.';
        this.logger.error(
          `Stripe refund error for order #${order.orderNumber}: ${message}`,
        );
        throw new BadRequestException(`Stripe refund failed: ${message}`);
      }
    }

    const [updatedRefund] = await this.prisma.$transaction([
      this.prisma.refundRequest.update({
        where: { id: refund.id },
        data: {
          status: RefundStatus.REFUNDED,
          stripeRefundId,
          adminNote,
          processedAt: new Date(),
        },
        include: {
          order: { include: { items: true } },
        },
      }),
      this.prisma.order.update({
        where: { id: order.id },
        data: {
          paymentStatus: PaymentStatus.REFUNDED,
          status: OrderStatus.CANCELLED,
        },
      }),
    ]);

    await this.syncLoyalty(order.id);

    // Tell the customer (always, for every refund).
    if (this.mailService) {
      void this.mailService
        .sendRefundEmail({
          to: order.customerEmail,
          name: order.customerName,
          orderNumber: order.orderNumber,
          amount: order.total,
          adminNote,
          stripeRefundId,
        })
        .catch((err) => this.logger.warn(`Refund email failed for #${order.orderNumber}: ${err instanceof Error ? err.message : err}`));
    }

    return {
      ...updatedRefund,
      order: {
        ...updatedRefund.order,
        paymentStatus: PaymentStatus.REFUNDED,
        status: OrderStatus.CANCELLED,
      },
    };
  }

  async getAllOrders(params?: {
    page?: number;
    limit?: number;
    status?: OrderStatus;
    search?: string;
    /** exclude (default) | only | include */
    archived?: ArchiveFilter;
  }) {
    const page = Math.max(1, params?.page ?? 1);
    const limit = Math.min(100, Math.max(1, params?.limit ?? 20));
    const skip = (page - 1) * limit;

    const where: any = { ...archiveWhere(params?.archived) };
    if (params?.status) {
      where.status = params.status;
    }
    if (params?.search) {
      const term = params.search.trim();
      where.OR = [
        { orderNumber: { contains: term } },
        { customerName: { contains: term } },
        { customerEmail: { contains: term } },
        { paymentIntentId: { contains: term } },
      ];
    }

    const [orders, total] = await Promise.all([
      this.prisma.order.findMany({
        where,
        include: {
          items: true,
          refundRequest: true,
          user: {
            select: {
              id: true,
              name: true,
              email: true,
              avatarUrl: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.order.count({ where }),
    ]);

    return {
      orders,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async getOrderById(orderId: string, userId?: string, isAdmin = false) {
    const order = await this.prisma.order.findFirst({
      where: {
        OR: [{ id: orderId }, { orderNumber: orderId }],
      },
      include: {
        items: true,
        refundRequest: true,
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            avatarUrl: true,
          },
        },
      },
    });

    if (!order) {
      throw new NotFoundException('Order not found.');
    }

    if (!isAdmin && order.userId && order.userId !== userId) {
      throw new NotFoundException('Order not found.');
    }

    return order;
  }

  async updateOrderStatus(orderId: string, status: OrderStatus) {
    const order = await this.prisma.order.findFirst({
      where: {
        OR: [{ id: orderId }, { orderNumber: orderId }],
      },
    });

    if (!order) {
      throw new NotFoundException('Order not found.');
    }

    const updated = await this.prisma.order.update({
      where: { id: order.id },
      data: {
        status,
      },
      include: {
        items: true,
        refundRequest: true,
      },
    });
    // Delivered → pending points become spendable; cancelled → points reversed / returned.
    await this.syncLoyalty(order.id);
    return updated;
  }

  /**
   * Dashboard → order → Tracking: saves the carrier + tracking number, marks the order Shipped
   * (if it wasn't further along) and emails the customer their tracking details.
   */
  async setTracking(orderId: string, input: { carrier: string; trackingNumber: string; trackingUrl?: string; notify?: boolean }) {
    const order = await this.prisma.order.findFirst({ where: { OR: [{ id: orderId }, { orderNumber: orderId }] } });
    if (!order) throw new NotFoundException('Order not found.');
    if (order.status === OrderStatus.CANCELLED) throw new BadRequestException('This order is cancelled.');
    const moveToShipped = order.status === OrderStatus.PLACED || order.status === OrderStatus.PROCESSING;
    const updated = await this.prisma.order.update({
      where: { id: order.id },
      data: {
        trackingCarrier: input.carrier.trim(),
        trackingNumber: input.trackingNumber.trim(),
        trackingUrl: input.trackingUrl?.trim() || null,
        shippedAt: order.shippedAt ?? new Date(),
        ...(moveToShipped && { status: OrderStatus.SHIPPED }),
      },
      include: { items: true, refundRequest: true },
    });
    if (input.notify !== false && this.mailService) {
      void this.mailService
        .sendShippedEmail({
          to: updated.customerEmail,
          name: updated.customerName,
          orderNumber: updated.orderNumber,
          carrier: updated.trackingCarrier ?? '',
          trackingNumber: updated.trackingNumber ?? '',
          trackingUrl: updated.trackingUrl,
        })
        .catch((err) => this.logger.warn(`Shipped email failed for #${updated.orderNumber}: ${err instanceof Error ? err.message : err}`));
    }
    return updated;
  }

  /** Dashboard → Shipping settings (CMS section "shipping"), or the defaults. */
  /** Dashboard → Subscriptions → Settings (store-wide discount, first-order discount), or the defaults. */
  private async resolveDisplayCurrency(code?: string | null): Promise<{ code: string; rate: number }> {
    if (!code || code.toUpperCase() === 'GBP') return { code: 'GBP', rate: 1 };
    const record = this.prisma.cmsSection?.findUnique ? await this.prisma.cmsSection.findUnique({ where: { key: CURRENCY_CMS_KEY } }) : null;
    return displayCurrencyFor(record?.data, code);
  }

  private async loadSubscriptionSettings(): Promise<SubscriptionSettings> {
    const record = this.prisma.cmsSection?.findUnique ? await this.prisma.cmsSection.findUnique({ where: { key: SUBSCRIPTION_SETTINGS_KEY } }) : null;
    return readSubscriptionSettings(record?.data);
  }

  private async loadShippingConfig() {
    const record = this.prisma.cmsSection?.findUnique ? await this.prisma.cmsSection.findUnique({ where: { key: SHIPPING_CMS_KEY } }) : null;
    return readShippingConfig(record?.data);
  }

  /** Subscribe & Save switched on in the dashboard, and Stripe set up (renewals need it). */
  private async subscriptionsOn() {
    if (!this.subscriptionsService || !this.stripe) return false;
    return (await this.subscriptionsService.publicSettings()).enabled;
  }

  /** Subscriptions need a signed-in customer who agreed to the terms (minimum deliveries). */
  private assertCanSubscribe(userId: string | undefined, accepted: boolean | undefined) {
    if (!userId) throw new BadRequestException('Please sign in to use Subscribe & Save.');
    if (!accepted) throw new BadRequestException('Please agree to the Subscribe & Save terms to continue.');
  }

  /** How an order was paid, in words: "Visa •••• 4242" (from Stripe), or the card label from the form. */
  private paymentLabelFor(mode: string, cardLabel?: string | null) {
    const card = (cardLabel ?? '').trim().slice(0, 80) || (mode === 'demo' ? 'Card (test payment)' : 'Card');
    return card === 'Paid securely' ? 'Card' : card;
  }

  /** Re-checks an order's loyalty points after a status change. Never breaks the caller. */
  private async syncLoyalty(orderId: string) {
    if (!this.loyaltyService) return;
    await this.loyaltyService
      .syncOrder(orderId)
      .catch((err) => this.logger.error(`Loyalty sync failed for order ${orderId}: ${err instanceof Error ? err.message : err}`));
  }

  private async syncLoyaltyForPaymentIntent(paymentIntentId: string) {
    const orders = await this.prisma.order.findMany({ where: { paymentIntentId }, select: { id: true } });
    for (const o of orders) await this.syncLoyalty(o.id);
  }

  // ---------------------------------------------------------------------------
  // Order archive lifecycle: live -> archived -> permanently deleted.
  // Orders are looked up by id OR order number, same as the other admin routes.
  // ---------------------------------------------------------------------------

  private async findOrderOrThrow(orderId: string) {
    const order = await this.prisma.order.findFirst({
      where: { OR: [{ id: orderId }, { orderNumber: orderId }] },
    });
    if (!order) {
      throw new NotFoundException('Order not found.');
    }
    return order;
  }

  async archiveOrder(orderId: string) {
    const order = await this.findOrderOrThrow(orderId);
    if (order.archivedAt) return order;
    const updated = await this.prisma.order.update({
      where: { id: order.id },
      data: { archivedAt: new Date() },
    });
    this.logger.log(`Archived order ${order.orderNumber}`);
    return updated;
  }

  async unarchiveOrder(orderId: string) {
    const order = await this.findOrderOrThrow(orderId);
    if (!order.archivedAt) return order;
    const updated = await this.prisma.order.update({
      where: { id: order.id },
      data: { archivedAt: null },
    });
    this.logger.log(`Restored order ${order.orderNumber}`);
    return updated;
  }

  async archiveOrders(ids: string[]) {
    const result = await this.prisma.order.updateMany({
      where: { id: { in: ids }, archivedAt: null },
      data: { archivedAt: new Date() },
    });
    return { ok: true as const, count: result.count };
  }

  async unarchiveOrders(ids: string[]) {
    const result = await this.prisma.order.updateMany({
      where: { id: { in: ids }, archivedAt: { not: null } },
      data: { archivedAt: null },
    });
    return { ok: true as const, count: result.count };
  }

  /**
   * Permanent delete. Order items and any refund request are removed with it
   * (onDelete: Cascade). Throws 409 if the order is not archived.
   */
  async deleteArchivedOrder(orderId: string) {
    const order = await this.findOrderOrThrow(orderId);
    assertArchivedBeforeDelete(order, `Order ${order.orderNumber}`);

    await this.prisma.order.delete({ where: { id: order.id } });
    this.logger.warn(`Permanently deleted order ${order.orderNumber}`);
    return { ok: true as const, id: order.id };
  }

  /** Permanent bulk delete. All-or-nothing: throws 409 if any order is still live. */
  async deleteArchivedOrders(ids: string[]) {
    const orders = await this.prisma.order.findMany({
      where: { id: { in: ids } },
      select: { id: true, orderNumber: true, archivedAt: true },
    });
    assertAllArchivedBeforeDelete(
      orders.map((o) => ({ archivedAt: o.archivedAt, label: o.orderNumber })),
    );

    const result = await this.prisma.order.deleteMany({
      where: { id: { in: orders.map((o) => o.id) }, archivedAt: { not: null } },
    });
    this.logger.warn(`Permanently deleted ${result.count} archived orders`);
    return { ok: true as const, count: result.count };
  }

  async handleWebhook(rawBody: string | Buffer, signature?: string) {
    if (!this.stripe || !this.webhookSecret || !signature) {
      this.logger.warn('Stripe webhook received but webhook secret / stripe is not configured.');
      return { received: true };
    }

    try {
      const event = this.stripe.webhooks.constructEvent(
        rawBody,
        signature,
        this.webhookSecret,
      );

      if (event.type === 'payment_intent.succeeded') {
        const intent = event.data.object as Stripe.PaymentIntent;
        this.logger.log(`PaymentIntent ${intent.id} succeeded via webhook.`);
        await this.prisma.order.updateMany({
          where: { paymentIntentId: intent.id },
          // Payment only — the order status stays where the admin put it (new orders are Placed).
          data: { paymentStatus: PaymentStatus.PAID },
        });
      } else if (event.type === 'payment_intent.payment_failed') {
        const intent = event.data.object as Stripe.PaymentIntent;
        this.logger.warn(`PaymentIntent ${intent.id} failed via webhook.`);
        await this.prisma.order.updateMany({
          where: { paymentIntentId: intent.id },
          data: {
            paymentStatus: PaymentStatus.FAILED,
          },
        });
        await this.syncLoyaltyForPaymentIntent(intent.id);
      } else if (event.type === 'invoice.paid') {
        // Subscribe & Save renewal → new order
        await this.subscriptionsService?.recordRenewal(event.data.object as Stripe.Invoice);
      } else if (event.type === 'invoice.payment_failed') {
        await this.subscriptionsService?.markPaymentFailed(event.data.object as Stripe.Invoice);
      } else if (event.type === 'customer.subscription.deleted') {
        await this.subscriptionsService?.markCancelled((event.data.object as Stripe.Subscription).id);
      } else if (event.type === 'charge.refunded') {
        const charge = event.data.object as Stripe.Charge;
        const paymentIntentId =
          typeof charge.payment_intent === 'string'
            ? charge.payment_intent
            : charge.payment_intent?.id;
        if (paymentIntentId) {
          this.logger.log(`Charge refunded via Stripe webhook for PI ${paymentIntentId}.`);
          await this.prisma.order.updateMany({
            where: { paymentIntentId },
            data: {
              paymentStatus: PaymentStatus.REFUNDED,
              status: OrderStatus.CANCELLED,
            },
          });
          await this.syncLoyaltyForPaymentIntent(paymentIntentId);
        }
      }

      return { received: true };
    } catch (err) {
      this.logger.error(`Webhook signature verification failed: ${err instanceof Error ? err.message : ''}`);
      throw new BadRequestException('Webhook signature verification failed.');
    }
  }
}
