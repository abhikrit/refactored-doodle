// PRD-CAT-042 fixed prices per currency, and the two services CAT-042 owns under decision
// OVR-REG: IPriceCalculationService (the fixed-price provider of IC-CAT-05) and
// IOrderTotalCalculationService (the adjustment host of IC-CAT-06).
//
// BR-CAT-025: a fixed price in a currency is what the shopper sees and is charged in that
// currency; the order stores the amount in the primary store currency as F / Order.CurrencyRate,
// so the native conversion on display gives F back.
// BR-CAT-020: the fixed price is applied outside the native cached block, whose key does not hold
// the currency, and it never replaces a contract price from a price list (CAT-039, PRICE-500).
// BR-CAT-033: the order-total providers are asked in their declared order with the running total;
// a Deduction is subtracted and clamped, a Charge is added, the total never falls below zero, and
// what was used in the total is what is reserved at placement and confirmed against the order.

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { getSettingAsync } from '../../../core/settings.js';
import { providers, registerProvider } from '../../../core/providers.js';

const now = () => new Date().toISOString();
const fixedRepo = () => repository('ProductCurrencyPrice');
const adjustmentRepo = () => repository('OrderTotalAdjustment');
const productRepo = () => repository('Product');
const money = (value) => Number(Number(value ?? 0).toFixed(2));

/** The kinds of adjustment a provider may return (IC-CAT-06 Adjust). */
export const ADJUSTMENT_KIND = { Deduction: 'Deduction', Charge: 'Charge' };

/* ============================================== the fixed currency prices ========= */

/** AC-CAT-042-01-05: a fixed price is audited when it is saved (AUD-CAT-014). */
export async function saveFixedPriceAsync({
  productId, currencyCode, price, customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync('Misc.Catalogue.Pricing.CreateEditDelete', customer)
    && !await authorizeAsync('Catalog.ProductsCreateEditDelete', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Misc.Catalogue.Pricing.CreateEditDelete',
      message: 'Access denied: Misc.Catalogue.Pricing.CreateEditDelete is required.',
      nothingChanged: true,
    };
  }
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const currency = await repository('Currency').getOneAsync((c) => c.code === currencyCode);
  if (!currency) return { ok: false, message: `${currencyCode} is not a currency of this shop` };
  if (price === null || price === undefined || Number(price) < 0) {
    return { ok: false, message: 'a fixed price is zero or more' };
  }
  const by = actor ?? customer?.email ?? 'sales staff';
  const existing = await fixedRepo().getOneAsync((f) => Number(f.productId) === Number(productId)
    && f.currencyCode === currencyCode);
  const row = {
    productId: Number(productId),
    currencyCode,
    price: money(price),
    storeId: Number(storeId),
  };
  const saved = existing
    ? await fixedRepo().updateAsync({ ...existing, ...row, changedBy: by, changedOnUtc: now() })
    : await fixedRepo().insertAsync({ ...row, createdBy: by, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-CAT-014',
    area: 'CAT',
    feature: 'PRD-CAT-042',
    entity: 'ProductCurrencyPrice',
    entityId: saved.id,
    actor: by,
    storeId,
    before: existing ? { price: existing.price, currencyCode: existing.currencyCode } : null,
    after: { price: saved.price, currencyCode: saved.currencyCode },
  });
  return { ok: true, fixedPrice: saved, auditEvent: 'AUD-CAT-014' };
}

export const fixedPricesAsync = ({ productId }) => fixedRepo()
  .getAllAsync((f) => Number(f.productId) === Number(productId));

/**
 * AC-CAT-042-01-01, 01-03, 01-04 and 01-06: the fixed price of a product in the shopper's
 * currency, where there is one, no contract price applies and the currency is not the one the
 * price is already in. It is resolved per request, never from the native price cache.
 */
export async function fixedPriceForAsync({
  product, currencyCode, customer = null, storeId = 1,
}) {
  const rows = await fixedPricesAsync({ productId: product.id });
  const row = rows.find((f) => f.currencyCode === currencyCode) ?? null;
  const cacheOn = await getSettingAsync('catalogsettings.cacheproductprices', storeId);
  if (!row) {
    return {
      applies: false,
      price: null,
      currencyCode,
      fallback: 'the native converted price',
      cachedBlock: false,
    };
  }
  // BR-CAT-020 and PRICE-500: a contract price list wins; the fixed price does not replace it
  const { priceListPriceAsync } = await import('./pricing.js');
  const contract = await priceListPriceAsync({ product, customer, storeId });
  if (contract.applies) {
    return {
      applies: false,
      price: null,
      currencyCode,
      priceList: contract.chosen,
      reason: 'a price list of this buyer contains the product, and a contract price is not replaced by a fixed price',
      convertedAtRate: true,
      rule: 'BR-CAT-020',
      cachedBlock: false,
    };
  }
  return {
    applies: true,
    price: money(row.price),
    currencyCode,
    appliedOutsideCache: true,
    cacheSetting: cacheOn ?? null,
    note: 'the fixed price is applied outside the native cached block, whose key does not hold the currency',
    rule: 'BR-CAT-025',
    cachedBlock: false,
  };
}

/** IC-CAT-05: CAT-042 is the one price provider of the host it owns. */
export function registerFixedPriceProvider() {
  return registerProvider('IC-CAT-05', {
    area: 'CAT',
    feature: 'PRD-CAT-042',
    name: 'fixed price per currency',
    fn: async ({
      product, customer, currencyCode, storeId = 1,
    }) => {
      if (!currencyCode) return { price: null };
      const answer = await fixedPriceForAsync({
        product, currencyCode, customer, storeId,
      });
      return answer.applies ? { price: answer.price, feature: 'PRD-CAT-042' } : { price: null, ...answer };
    },
  });
}

/**
 * AC-CAT-042-01-02: what the order stores. The line amount is kept in the primary store currency
 * as the fixed price divided by the order's currency rate, so the native conversion on display
 * gives the fixed price back, and the order records that fixed prices were used.
 */
export async function orderLineAmountAsync({
  product, currencyCode, currencyRate, customer = null, storeId = 1,
}) {
  const fixed = await fixedPriceForAsync({
    product, currencyCode, customer, storeId,
  });
  if (!fixed.applies) {
    return {
      usedFixedPrice: false,
      storedAmount: money(product.price),
      shownAmount: money(Number(product.price) * Number(currencyRate ?? 1)),
      currencyCode,
      currencyRate: Number(currencyRate ?? 1),
    };
  }
  const stored = money(Number(fixed.price) / Number(currencyRate ?? 1));
  return {
    usedFixedPrice: true,
    storedAmount: stored,
    shownAmount: money(stored * Number(currencyRate ?? 1)),
    fixedPrice: fixed.price,
    currencyCode,
    currencyRate: Number(currencyRate ?? 1),
    note: 'the line is stored in the primary store currency, so the native conversion gives the fixed price back',
    rule: 'BR-CAT-025',
  };
}

/* ============================================== the order-total host (IC-CAT-06) == */

/** IC-CAT-06: a module registers one provider with the host CAT-042 owns. */
export function registerOrderTotalProvider({
  area, feature, name, fn,
}) {
  return registerProvider('IC-CAT-06', {
    area, feature, name, fn,
  });
}

export const orderTotalProviders = () => providers('IC-CAT-06')
  .map(({ fn, ...rest }) => rest);

/** BR-CAT-027: a provider whose feature the pack switched off for this store is not asked. */
async function providerEnabledAsync(feature, storeId) {
  const value = await getSettingAsync(`productfeature.${String(feature).toLowerCase()}`, storeId);
  return value === undefined || value === null ? true : Boolean(value);
}

/**
 * AC-CAT-042-02-01, 02-02 and 02-03: the adjustments, in the providers' declared order, applied to
 * the running total after the native discounts, gift cards and reward points. A Deduction is
 * clamped to the running total, a negative amount is ignored and the case is logged; with no
 * provider the native total is returned unchanged.
 */
export async function applyAdjustmentsAsync({
  total, cart = null, customer = null, storeId = 1, reference = null,
}) {
  const applied = [];
  const ignored = [];
  let running = money(total);
  for (const provider of providers('IC-CAT-06')) {
    // eslint-disable-next-line no-await-in-loop
    if (!await providerEnabledAsync(provider.feature, storeId)) {
      ignored.push({ feature: provider.feature, reason: 'the feature is switched off for this store (IC-PLT-02)' });
      continue;
    }
    let answer;
    try {
      // eslint-disable-next-line no-await-in-loop
      answer = await provider.fn({
        operation: 'Adjust',
        cart,
        customer,
        storeId,
        runningTotal: running,
        reference,
      });
    } catch (err) {
      // BR-CAT-031: a provider error fails the total calculation rather than quietly dropping it
      throw new Error(`IC-CAT-06: ${provider.feature} could not adjust the total: ${err.message}`);
    }
    if (!answer || answer.amount === undefined || answer.amount === null) continue;
    const amount = Number(answer.amount);
    if (!Number.isFinite(amount) || amount < 0) {
      ignored.push({
        feature: provider.feature,
        amount,
        reason: 'a negative or unusable amount is ignored',
      });
      // eslint-disable-next-line no-await-in-loop
      await repository('Log').insertAsync({
        logLevel: 'Warning',
        shortMessage: `IC-CAT-06: ${provider.feature} returned ${amount}`,
        fullMessage: 'a negative or unusable order-total adjustment was ignored (AC-CAT-042-02-02)',
        createdOnUtc: now(),
      });
      continue;
    }
    const kind = answer.kind === ADJUSTMENT_KIND.Charge
      ? ADJUSTMENT_KIND.Charge
      : ADJUSTMENT_KIND.Deduction;
    let used = money(amount);
    let clamped = false;
    if (kind === ADJUSTMENT_KIND.Deduction && used > running) {
      used = running;
      clamped = true;
      // eslint-disable-next-line no-await-in-loop
      await repository('Log').insertAsync({
        logLevel: 'Warning',
        shortMessage: `IC-CAT-06: ${provider.feature} asked to deduct ${money(amount)} from ${running}`,
        fullMessage: 'the deduction was capped at the running total (AC-CAT-042-02-02)',
        createdOnUtc: now(),
      });
    }
    running = kind === ADJUSTMENT_KIND.Deduction
      ? money(Math.max(0, running - used))
      : money(running + used);
    applied.push({
      feature: provider.feature,
      provider: provider.name,
      kind,
      amount: used,
      requested: money(amount),
      clamped,
      label: answer.label ?? provider.name,
      providerReference: answer.providerReference ?? answer.reference ?? null,
    });
  }
  return {
    nativeTotal: money(total),
    total: running,
    adjustments: applied,
    ignored,
    unchanged: applied.length === 0,
    providersAsked: providers('IC-CAT-06').length,
    rule: 'BR-CAT-033',
  };
}

/* ============================================== the placement phases ============== */

const reservationsByReference = new Map();

/**
 * AC-CAT-042-02-05 to 02-07: the placement participant CAT-042 registers with the CHK-003 host.
 * Reserve asks each provider for exactly the amount used in the total; a refusal refuses the
 * placement and releases what was taken. Confirm writes one OrderTotalAdjustment row per
 * adjustment and tells the provider the order id, before the order-placed event. Release gives
 * back every reservation and writes no row.
 */
export async function reserveAdjustmentsAsync({
  adjustments = [], customer = null, storeId = 1, reference = null,
}) {
  const taken = [];
  for (const adjustment of adjustments) {
    const provider = providers('IC-CAT-06').find((p) => p.feature === adjustment.feature);
    if (!provider) continue;
    let answer;
    try {
      // eslint-disable-next-line no-await-in-loop
      answer = await provider.fn({
        operation: 'Reserve',
        amount: adjustment.amount,
        kind: adjustment.kind,
        customer,
        storeId,
        reference,
      });
    } catch (err) {
      answer = { ok: false, message: err.message };
    }
    if (!answer || answer.ok === false) {
      await releaseAdjustmentsAsync({
        reservations: taken, reason: `the ${provider.feature} reservation was refused`,
      });
      return {
        ok: false,
        refusedBy: provider.feature,
        messageKey: answer?.messageKey ?? null,
        message: answer?.message ?? `${provider.feature} refused the reservation`,
        released: taken.length,
        rule: 'BR-CHK-020',
      };
    }
    taken.push({
      ...adjustment,
      reservationReference: answer.reservationReference ?? answer.reference ?? null,
    });
  }
  if (reference) reservationsByReference.set(reference, taken);
  return { ok: true, reservations: taken, rule: 'BR-CAT-033' };
}

export async function confirmAdjustmentsAsync({
  reservations = [], order, storeId = 1,
}) {
  const written = [];
  for (const held of reservations) {
    const provider = providers('IC-CAT-06').find((p) => p.feature === held.feature);
    const row = await adjustmentRepo().insertAsync({
      orderId: order?.id ?? null,
      orderNumber: order?.orderNumber ?? null,
      feature: held.feature,
      provider: held.provider ?? provider?.name ?? held.feature,
      kind: held.kind,
      amount: money(held.amount),
      label: held.label ?? null,
      providerReference: held.providerReference ?? held.reservationReference ?? null,
      storeId: Number(storeId),
      createdOnUtc: now(),
    });
    written.push(row);
    if (!provider) continue;
    try {
      // eslint-disable-next-line no-await-in-loop
      await provider.fn({
        operation: 'Confirm',
        reservationReference: held.reservationReference ?? null,
        amount: held.amount,
        kind: held.kind,
        orderId: order?.id ?? null,
        order,
        storeId,
      });
    } catch (err) {
      // the row stands; the exception is the placement host's to record (AUD-CHK-007)
      throw new Error(`IC-CAT-06: ${provider.feature} could not confirm its adjustment: ${err.message}`);
    }
  }
  return { ok: true, rows: written, beforeOrderPlacedEvent: true };
}

export async function releaseAdjustmentsAsync({ reservations = [], reason = null }) {
  const released = [];
  for (const held of reservations) {
    const provider = providers('IC-CAT-06').find((p) => p.feature === held.feature);
    if (!provider) continue;
    try {
      // eslint-disable-next-line no-await-in-loop
      await provider.fn({
        operation: 'Release',
        reservationReference: held.reservationReference ?? null,
        amount: held.amount,
        reason,
      });
      released.push(held.feature);
    } catch { /* a release that fails never masks the original failure */ }
  }
  return { released, reason, rowsWritten: 0 };
}

/** The participant registration itself, so placement runs the three phases in order. */
export async function registerAdjustmentParticipantAsync() {
  const { registerPlacementParticipant } = await import('../../product-chk/services/validation.js');
  return registerPlacementParticipant({
    area: 'CAT',
    feature: 'PRD-CAT-042',
    name: 'order-total adjustments',
    lockKey: 'cat-order-adjustments',
    fn: async ({
      phase, reservation, order, storeId = 1, adjustments = [], customer = null, reason = null,
      reference = null,
    }) => {
      if (phase === 'Reserve') {
        const held = adjustments.length > 0
          ? adjustments
          : (reservationsByReference.get(reference) ?? []);
        if (held.length === 0) return { ok: true, reservation: null };
        const reserved = await reserveAdjustmentsAsync({
          adjustments: held, customer, storeId, reference,
        });
        return reserved.ok === true
          ? { ok: true, reservation: reserved.reservations }
          : reserved;
      }
      if (phase === 'Confirm') {
        const held = reservation ?? [];
        if (held.length === 0) return { ok: true };
        return confirmAdjustmentsAsync({ reservations: held, order, storeId });
      }
      if (phase === 'Release') {
        return releaseAdjustmentsAsync({ reservations: reservation ?? [], reason });
      }
      return { ok: true };
    },
  });
}

/**
 * AC-CAT-042-02-08: staff edit an order item and the native recalculation runs. The stored amounts
 * are re-applied after the native total is set - a Deduction capped at the new total - and no
 * provider is called again, so no wallet or premium amount changes.
 */
export async function updateOrderTotalAsync({ orderId, nativeTotal, storeId = 1 }) {
  const rows = await adjustmentRepo().getAllAsync((a) => Number(a.orderId) === Number(orderId));
  let running = money(nativeTotal);
  const applied = [];
  for (const row of rows) {
    const used = row.kind === ADJUSTMENT_KIND.Deduction
      ? Math.min(money(row.amount), running)
      : money(row.amount);
    running = row.kind === ADJUSTMENT_KIND.Deduction
      ? money(Math.max(0, running - used))
      : money(running + used);
    applied.push({
      feature: row.feature,
      kind: row.kind,
      stored: money(row.amount),
      applied: used,
      capped: used !== money(row.amount),
    });
  }
  return {
    ok: true,
    nativeTotal: money(nativeTotal),
    total: running,
    applied,
    providersCalled: 0,
    note: 'the stored amounts are re-applied; no provider is asked again, so nothing is debited twice',
    rule: 'BR-CAT-033',
    storeId: Number(storeId),
  };
}

/** AC-CAT-042-02-09: IC-CAT-06 GetOrderAdjustments, and the DOC token that renders them. */
export async function orderAdjustmentsAsync({ orderId }) {
  const rows = await adjustmentRepo().getAllAsync((a) => Number(a.orderId) === Number(orderId));
  if (rows.length === 0) {
    const order = await repository('Order').getByIdAsync(Number(orderId));
    if (!order) return { ok: false, message: 'unknown order' };
  }
  return {
    ok: true,
    orderId: Number(orderId),
    adjustments: rows.map((r) => ({
      provider: r.provider,
      feature: r.feature,
      kind: r.kind,
      amount: money(r.amount),
      label: r.label,
      reference: r.providerReference ?? null,
    })),
    contract: 'IC-CAT-06 GetOrderAdjustments',
  };
}

/** The %Order.TotalAdjustments% token CAT registers with DOC-001 (IC-DOC-02). */
export const ADJUSTMENT_TOKEN = '%Order.TotalAdjustments%';

export async function registerAdjustmentTokenAsync() {
  const token = {
    area: 'CAT',
    feature: 'PRD-CAT-042',
    token: ADJUSTMENT_TOKEN,
    name: 'order total adjustments',
    fn: async ({ orderId }) => {
      const read = await orderAdjustmentsAsync({ orderId });
      if (read.ok !== true) return '';
      return read.adjustments
        .map((a) => `${a.label}: ${a.kind === ADJUSTMENT_KIND.Deduction ? '-' : '+'}${a.amount.toFixed(2)}`)
        .join('\n');
    },
  };
  registerProvider('IC-DOC-02', token);
  const host = providers('IC-DOC-02').length > 0;
  return {
    registered: true,
    token: ADJUSTMENT_TOKEN,
    hostInstalled: host,
    note: 'PRD-DOC-001 renders the token; CAT only provides it',
  };
}

/** What the cart and the checkout show, one line per adjustment (AC-CAT-042-02-04). */
export async function totalsWithAdjustmentsAsync({
  total, cart = null, customer = null, storeId = 1, reference = null,
}) {
  const applied = await applyAdjustmentsAsync({
    total, cart, customer, storeId, reference,
  });
  return {
    ...applied,
    lines: applied.adjustments.map((a) => ({
      label: a.label,
      amount: a.kind === ADJUSTMENT_KIND.Deduction ? -a.amount : a.amount,
      kind: a.kind,
      provider: a.provider,
    })),
    shownAs: 'one line per adjustment, with the provider label and the amount',
  };
}
