// PRD-MKT-001 discounts and coupons, PRD-MKT-002 advanced promotions and PRD-MKT-014
// seller-managed pricing and promotions.
//
// BR-MKT-001: the native discount evaluation is used unchanged - active flag, dates, coupon,
// limitation, requirement groups, maximum amount and quantity, and the native preferred-discount
// choice when discounts are not cumulative. MKT registers no price or order-total override: the
// one IPriceCalculationService owner is CAT-042 and native discounts come last in BR-CAT-020.
// BR-MKT-003: buy-X-get-Y is a provider the single IShoppingCartService override (CHK-003) calls
// inside GetSubTotalAsync (IC-MKT-01 as IC-CHK-05); free units = floor(qty / (X + Y)) x Y.
// BR-MKT-014 and SM-MKT-08: an "N times only" limit is also guarded at placement by the MKT-001
// participant (IC-MKT-04 as IC-CHK-06) under ILocker key 'mkt-discount-{DiscountId}'.
// BR-MKT-011: a vendor discount always carries that vendor and the type "Assigned to SKUs"; in
// 5.00.1 the native admin actions enforce it, so MKT builds no action filter (VER-500).

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { registerProvider } from '../../../core/providers.js';
import { resource } from '../../../core/messages.js';

const now = () => new Date().toISOString();
const round = (n) => Number(Number(n ?? 0).toFixed(2));
const discountRepo = () => repository('Discount');
const requirementRepo = () => repository('DiscountRequirement');
const usageRepo = () => repository('DiscountUsageHistory');
const reservationRepo = () => repository('DiscountReservation');
const buyXGetYRepo = () => repository('BuyXGetYRule');
const productRepo = () => repository('Product');

export const DISCOUNTS_VIEW = 'Promotions.DiscountsView';
export const DISCOUNTS_EDIT = 'Promotions.DiscountsCreateEditDelete';

/** The native DiscountType values 5.00.1 carries. */
export const DISCOUNT_TYPE = {
  AssignedToOrderTotal: 'Assigned to order total',
  AssignedToSkus: 'Assigned to SKUs',
  AssignedToCategories: 'Assigned to categories',
  AssignedToManufacturers: 'Assigned to manufacturers',
  AssignedToShipping: 'Assigned to shipping',
  AssignedToOrderSubTotal: 'Assigned to order subtotal',
};

/** The native DiscountLimitationType values. */
export const LIMITATION = {
  Unlimited: 'Unlimited',
  NTimesOnly: 'N times only',
  NTimesPerCustomer: 'N times per customer',
};

/** The requirement rules this module adds beside the bundled customer-role rule (IC-MKT-01). */
export const REQUIREMENT_RULES = {
  customerRole: 'DiscountRules.CustomerRoles',
  spendBand: 'DiscountRules.SpendBand',
  bundleSet: 'DiscountRules.BundleSet',
};

/** SM-MKT-08. */
export const RESERVATION_STATE = {
  reserved: 'Reserved', confirmed: 'Confirmed', released: 'Released', expired: 'Expired',
};

export const discountLockKey = (discountId) => `mkt-discount-${discountId}`;

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/* ------------------------------------------------------------------- the discounts -------- */

/**
 * AC-MKT-001-01-01 to 01-05 and AC-MKT-014-02-01: one discount. A vendor user always gets its own
 * vendor and the type "Assigned to SKUs" (BR-MKT-011, native in 5.00.1), and the change is
 * audited (AUD-MKT-001).
 */
export async function saveDiscountAsync({
  id = null, name, discountType = DISCOUNT_TYPE.AssignedToOrderSubTotal, usePercentage = true,
  discountPercentage = null, discountAmount = null, maximumDiscountAmount = null,
  startDateUtc = null, endDateUtc = null, requiresCouponCode = false, couponCode = null,
  discountLimitation = LIMITATION.Unlimited, limitationTimes = null, isCumulative = false,
  maximumDiscountedQuantity = null, isActive = true, categoryIds = [], productIds = [],
  manufacturerIds = [], vendorId = null, customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(DISCOUNTS_EDIT, customer)) return denied(DISCOUNTS_EDIT);
  const seller = customer?.vendorId ?? vendorId ?? null;
  // BR-MKT-011: the native Create and Edit POST actions force this for a vendor user
  const forcedType = customer?.vendorId ? DISCOUNT_TYPE.AssignedToSkus : discountType;
  if (!Object.values(DISCOUNT_TYPE).includes(forcedType)) {
    return {
      ok: false, refused: true, message: `${discountType} is not a discount type`, types: Object.values(DISCOUNT_TYPE),
    };
  }
  let mappedProducts = productIds.map(Number);
  let skipped = [];
  if (customer?.vendorId) {
    // the native ProductAddPopup skips another vendor's products
    const mine = [];
    for (const productId of mappedProducts) {
      const product = await productRepo().getByIdAsync(productId);
      if (product && Number(product.vendorId) === Number(customer.vendorId)) mine.push(productId);
      else skipped.push(productId);
    }
    mappedProducts = mine;
  } else skipped = [];
  const existing = id === null ? null : await discountRepo().getByIdAsync(id);
  if (existing && customer?.vendorId && Number(existing.vendorId) !== Number(customer.vendorId)) {
    // AC-MKT-014-02-03 and 02-04: the native GetCurrentVendorAsync check
    return {
      ok: false,
      refused: true,
      message: 'This is not your discount',
      rule: 'BR-MKT-011',
      nothingChanged: true,
    };
  }
  const row = {
    name,
    discountType: forcedType,
    usePercentage: usePercentage === true,
    discountPercentage: discountPercentage === null ? null : Number(discountPercentage),
    discountAmount: discountAmount === null ? null : round(discountAmount),
    maximumDiscountAmount: maximumDiscountAmount === null ? null : round(maximumDiscountAmount),
    startDateUtc,
    endDateUtc,
    requiresCouponCode: requiresCouponCode === true,
    couponCode: requiresCouponCode ? couponCode : null,
    discountLimitation,
    limitationTimes: limitationTimes === null ? null : Number(limitationTimes),
    isCumulative: isCumulative === true,
    maximumDiscountedQuantity: maximumDiscountedQuantity === null ? null : Number(maximumDiscountedQuantity),
    isActive: isActive !== false,
    categoryIds: categoryIds.map(Number),
    productIds: mappedProducts,
    manufacturerIds: manufacturerIds.map(Number),
    vendorId: seller === null ? null : Number(seller),
    storeId: Number(storeId),
  };
  const saved = existing
    ? await discountRepo().updateAsync({ ...existing, ...row })
    : await discountRepo().insertAsync({ ...row, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-MKT-001',
    area: 'MKT',
    feature: customer?.vendorId ? 'PRD-MKT-014' : 'PRD-MKT-001',
    entity: 'Discount',
    entityId: saved.id,
    actor: customer?.email ?? (system ? 'system' : null),
    storeId,
    before: existing
      ? {
        name: existing.name,
        discountType: existing.discountType,
        discountPercentage: existing.discountPercentage,
        isActive: existing.isActive,
      }
      : null,
    after: {
      name: saved.name,
      discountType: saved.discountType,
      discountPercentage: saved.discountPercentage,
      isActive: saved.isActive,
    },
    note: existing ? 'discount changed' : 'discount created',
  });
  // the native activity log keeps its own entry beside the audit trail (BR-MKT-002)
  await repository('ActivityLog').insertAsync({
    systemKeyword: existing ? 'EditDiscount' : 'AddNewDiscount',
    comment: `${existing ? 'Edited' : 'Added'} a discount ('${name}')`,
    customerId: customer?.id ?? null,
    entityName: 'Discount',
    entityId: saved.id,
    createdOnUtc: now(),
  });
  return {
    ok: true,
    discount: saved,
    vendorId: saved.vendorId,
    discountType: saved.discountType,
    skippedProducts: skipped,
    audit: 'AUD-MKT-001',
    activityLog: existing ? 'EditDiscount' : 'AddNewDiscount',
  };
}

export async function deleteDiscountAsync({ id, customer = null, storeId = 1 }) {
  if (!await authorizeAsync(DISCOUNTS_EDIT, customer)) return denied(DISCOUNTS_EDIT);
  const discount = await discountRepo().getByIdAsync(id);
  if (!discount) return { ok: false, message: 'no such discount' };
  if (customer?.vendorId && Number(discount.vendorId) !== Number(customer.vendorId)) {
    return { ok: false, refused: true, message: 'This is not your discount', rule: 'BR-MKT-011' };
  }
  await discountRepo().deleteAsync(id);
  await auditAsync({
    event: 'AUD-MKT-001',
    area: 'MKT',
    feature: 'PRD-MKT-001',
    entity: 'Discount',
    entityId: id,
    actor: customer?.email ?? null,
    storeId,
    before: { name: discount.name, isActive: discount.isActive },
    after: null,
    note: 'discount deleted',
  });
  await repository('ActivityLog').insertAsync({
    systemKeyword: 'DeleteDiscount',
    comment: `Deleted a discount ('${discount.name}')`,
    customerId: customer?.id ?? null,
    entityName: 'Discount',
    entityId: id,
    createdOnUtc: now(),
  });
  return { ok: true, deleted: true, activityLog: 'DeleteDiscount' };
}

export async function discountsAsync({ customer = null, vendorId = null, storeId = null } = {}) {
  if (customer !== null && !await authorizeAsync(DISCOUNTS_VIEW, customer)) return denied(DISCOUNTS_VIEW);
  // native vendor scoping: a vendor sees only the own discounts
  const seller = vendorId ?? customer?.vendorId ?? null;
  return discountRepo().getAllAsync((d) => (seller ? Number(d.vendorId) === Number(seller) : true)
    && (storeId === null ? true : Number(d.storeId) === Number(storeId)));
}

/* ------------------------------------------------------------- the requirement rules ------ */

/** IC-MKT-01: a requirement rule of this module, or the bundled customer-role rule. */
export async function saveRequirementAsync({
  discountId, ruleSystemName, settings = {}, customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(DISCOUNTS_EDIT, customer)) return denied(DISCOUNTS_EDIT);
  if (!Object.values(REQUIREMENT_RULES).includes(ruleSystemName)) {
    return {
      ok: false,
      refused: true,
      message: `${ruleSystemName} is not a requirement rule of this product`,
      rules: Object.values(REQUIREMENT_RULES),
    };
  }
  if (ruleSystemName === REQUIREMENT_RULES.spendBand) {
    const lower = Number(settings.lowerBound);
    const upper = settings.upperBound === null || settings.upperBound === undefined
      ? null
      : Number(settings.upperBound);
    if (Number.isNaN(lower)) return { ok: false, refused: true, message: 'a spend band names its lower bound' };
    if (upper !== null && upper <= lower) {
      return { ok: false, refused: true, message: 'the upper bound of a band is above its lower bound' };
    }
  }
  if (ruleSystemName === REQUIREMENT_RULES.bundleSet && !(settings.productIds ?? []).length) {
    return { ok: false, refused: true, message: 'a bundle rule names the products of its set' };
  }
  const saved = await requirementRepo().insertAsync({
    discountId: Number(discountId),
    ruleSystemName,
    settings,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return { ok: true, requirement: saved, contract: 'IC-MKT-01' };
}

export const requirementsAsync = (discountId) => requirementRepo()
  .getAllAsync((r) => Number(r.discountId) === Number(discountId));

/**
 * The requirement check. Every rule of a discount must pass (native requirement groups with the
 * default "all" interaction).
 */
async function requirementsMetAsync({
  discount, customer, cart = [], subTotal = 0, storeId = 1,
}) {
  const rules = await requirementsAsync(discount.id);
  const failed = [];
  for (const rule of rules) {
    if (rule.ruleSystemName === REQUIREMENT_RULES.customerRole) {
      const roles = (customer?.roles ?? []).map(String);
      const wanted = String(rule.settings?.customerRole ?? '');
      if (!roles.includes(wanted)) failed.push({ rule: rule.ruleSystemName, reason: `the customer is not in ${wanted}` });
      continue;
    }
    if (rule.ruleSystemName === REQUIREMENT_RULES.spendBand) {
      const lower = Number(rule.settings?.lowerBound ?? 0);
      const upper = rule.settings?.upperBound === null || rule.settings?.upperBound === undefined
        ? null
        : Number(rule.settings.upperBound);
      // [lower, upper): the lower bound is inclusive and the upper bound exclusive
      const inside = Number(subTotal) >= lower && (upper === null || Number(subTotal) < upper);
      if (!inside) {
        failed.push({
          rule: rule.ruleSystemName,
          reason: `the subtotal ${subTotal} is outside [${lower}, ${upper ?? 'no upper bound'})`,
        });
      }
      continue;
    }
    if (rule.ruleSystemName === REQUIREMENT_RULES.bundleSet) {
      const wanted = (rule.settings?.productIds ?? []).map(Number);
      const inCart = new Set(cart.map((l) => Number(l.productId)));
      const missing = wanted.filter((p) => !inCart.has(p));
      if (missing.length) {
        failed.push({ rule: rule.ruleSystemName, reason: `the cart does not hold every product of the set (${missing.join(', ')})` });
      }
    }
  }
  return { met: failed.length === 0, failed, rules: rules.length };
}

/* --------------------------------------------------------------- the native evaluation ---- */

const withinDates = (discount, at) => {
  const from = discount.startDateUtc ? new Date(discount.startDateUtc) : null;
  const to = discount.endDateUtc ? new Date(discount.endDateUtc) : null;
  if (from && at < from) return false;
  if (to && at > to) return false;
  return true;
};

const amountOf = (discount, amount) => {
  const raw = discount.usePercentage
    ? Number(amount) * (Number(discount.discountPercentage ?? 0) / 100)
    : Number(discount.discountAmount ?? 0);
  const capped = discount.maximumDiscountAmount !== null && discount.maximumDiscountAmount !== undefined
    ? Math.min(raw, Number(discount.maximumDiscountAmount))
    : raw;
  return round(Math.min(capped, Number(amount)));
};

/**
 * AC-MKT-001-01-01 to 01-05: the discounts that apply, and the amount each takes off. The native
 * preferred-discount rule picks the largest of the non-cumulative ones; cumulative ones are added.
 */
export async function applicableDiscountsAsync({
  discountType,
  amount = 0,
  product = null,
  categoryIds = [],
  manufacturerIds = [],
  customer = null,
  cart = [],
  subTotal = 0,
  couponCodes = [],
  storeId = 1,
  at = new Date(),
}) {
  const all = await discountRepo().getAllAsync((d) => d.discountType === discountType
    && Number(d.storeId) === Number(storeId));
  const candidates = [];
  const refused = [];
  for (const discount of all) {
    if (discount.isActive === false) { refused.push({ id: discount.id, reason: 'not active' }); continue; }
    if (!withinDates(discount, at)) { refused.push({ id: discount.id, reason: 'outside its dates' }); continue; }
    if (discount.requiresCouponCode
      && !couponCodes.map((c) => String(c).toLowerCase()).includes(String(discount.couponCode).toLowerCase())) {
      refused.push({ id: discount.id, reason: 'its coupon code was not entered' });
      continue;
    }
    if (discountType === DISCOUNT_TYPE.AssignedToCategories
      && !(discount.categoryIds ?? []).some((c) => categoryIds.map(Number).includes(Number(c)))) {
      refused.push({ id: discount.id, reason: 'the item is not in one of its categories' });
      continue;
    }
    if (discountType === DISCOUNT_TYPE.AssignedToSkus
      && product && !(discount.productIds ?? []).map(Number).includes(Number(product.id))) {
      refused.push({ id: discount.id, reason: 'the item is not mapped to it' });
      continue;
    }
    if (discountType === DISCOUNT_TYPE.AssignedToManufacturers
      && !(discount.manufacturerIds ?? []).some((mfr) => manufacturerIds.map(Number).includes(Number(mfr)))) {
      refused.push({ id: discount.id, reason: 'the item is not of one of its manufacturers' });
      continue;
    }
    const met = await requirementsMetAsync({
      discount, customer, cart, subTotal, storeId,
    });
    if (!met.met) { refused.push({ id: discount.id, reason: met.failed[0]?.reason ?? 'a requirement is not met' }); continue; }
    const limitation = await limitationCheckAsync({ discount, customer });
    if (!limitation.allowed) { refused.push({ id: discount.id, reason: limitation.reason }); continue; }
    candidates.push({
      id: discount.id,
      name: discount.name,
      isCumulative: discount.isCumulative === true,
      amount: amountOf(discount, amount),
      maximumDiscountAmount: discount.maximumDiscountAmount ?? null,
      maximumDiscountedQuantity: discount.maximumDiscountedQuantity ?? null,
      requiresCouponCode: discount.requiresCouponCode === true,
    });
  }
  const cumulative = candidates.filter((c) => c.isCumulative);
  const exclusive = candidates.filter((c) => !c.isCumulative)
    .sort((a, b) => b.amount - a.amount);
  // the native rule: the preferred (largest) of the non-cumulative ones, plus every cumulative one
  const applied = exclusive.length ? [exclusive[0], ...cumulative] : cumulative;
  return {
    applied,
    discountAmount: round(applied.reduce((sum, d) => sum + d.amount, 0)),
    notApplied: [...refused, ...exclusive.slice(1).map((d) => ({ id: d.id, reason: 'another discount is preferred' }))],
    rule: 'BR-MKT-001',
  };
}

/**
 * AC-MKT-001-03-01 and 03-02: the native limitation check against DiscountUsageHistory.
 */
export async function limitationCheckAsync({ discount, customer = null }) {
  if (discount.discountLimitation === LIMITATION.Unlimited || !discount.limitationTimes) {
    return { allowed: true, limitation: discount.discountLimitation };
  }
  const uses = await usageRepo().getAllAsync((u) => Number(u.discountId) === Number(discount.id));
  if (discount.discountLimitation === LIMITATION.NTimesOnly) {
    const allowed = uses.length < Number(discount.limitationTimes);
    return {
      allowed,
      used: uses.length,
      limitationTimes: Number(discount.limitationTimes),
      limitation: discount.discountLimitation,
      reason: allowed ? null : 'its usage limit is reached',
    };
  }
  const mine = uses.filter((u) => Number(u.customerId) === Number(customer?.id ?? 0));
  const allowed = mine.length < Number(discount.limitationTimes);
  return {
    allowed,
    used: mine.length,
    limitationTimes: Number(discount.limitationTimes),
    limitation: discount.discountLimitation,
    reason: allowed ? null : 'you have used this code the maximum number of times',
  };
}

/* ------------------------------------------------------------------- the coupon box ------- */

/**
 * AC-MKT-001-02-01 and 02-02: the cart discount box. A code that is unknown, expired, inactive or
 * whose requirements are not met is not applied and the native message is shown.
 */
export async function applyCouponAsync({
  sessionId, code, customer = null, subTotal = 0, cart = [], storeId = 1, at = new Date(),
}) {
  const shown = await getSettingAsync('shoppingcartsettings.showdiscountbox', storeId);
  if (shown === false) {
    return { ok: false, refused: true, message: 'the discount box is not shown for this client', setting: 'shoppingcartsettings.showdiscountbox' };
  }
  const discount = await discountRepo().getOneAsync((d) => d.requiresCouponCode === true
    && String(d.couponCode ?? '').toLowerCase() === String(code ?? '').toLowerCase());
  const nativeMessage = 'ShoppingCart.DiscountCouponCode.WrongDiscount';
  if (!discount) {
    return {
      ok: false, applied: false, messageKey: nativeMessage, message: 'The entered coupon code is invalid', reason: 'unknown',
    };
  }
  if (discount.isActive === false || !withinDates(discount, at)) {
    return {
      ok: false,
      applied: false,
      messageKey: nativeMessage,
      message: 'The entered coupon code is invalid',
      reason: discount.isActive === false ? 'inactive' : 'outside its dates',
    };
  }
  const met = await requirementsMetAsync({
    discount, customer, cart, subTotal, storeId,
  });
  if (!met.met) {
    return {
      ok: false, applied: false, messageKey: nativeMessage, message: 'The entered coupon code is invalid', reason: met.failed[0]?.reason ?? 'a requirement is not met',
    };
  }
  const limitation = await limitationCheckAsync({ discount, customer });
  if (!limitation.allowed) {
    return {
      ok: false, applied: false, messageKey: nativeMessage, message: 'The entered coupon code is invalid', reason: limitation.reason,
    };
  }
  const held = await repository('CartCoupon').getOneAsync((c) => c.sessionId === sessionId
    && String(c.couponCode).toLowerCase() === String(code).toLowerCase());
  if (!held) {
    await repository('CartCoupon').insertAsync({
      sessionId, couponCode: discount.couponCode, discountId: discount.id, createdOnUtc: now(), storeId: Number(storeId),
    });
  }
  const amount = amountOf(discount, subTotal);
  return {
    ok: true,
    applied: true,
    discount: { id: discount.id, name: discount.name, couponCode: discount.couponCode },
    discountAmount: amount,
    shownInOrderTotals: true,
  };
}

export const cartCouponsAsync = (sessionId) => repository('CartCoupon')
  .getAllAsync((c) => c.sessionId === sessionId);

export async function removeCouponAsync({ sessionId, code }) {
  const held = await repository('CartCoupon').getOneAsync((c) => c.sessionId === sessionId
    && String(c.couponCode).toLowerCase() === String(code).toLowerCase());
  if (!held) return { ok: false, message: 'that code is not on this cart' };
  await repository('CartCoupon').deleteAsync(held.id);
  return { ok: true, removed: true };
}

/**
 * AC-MKT-001-03-03: the usage row the native placement writes, and the discount stored on the
 * order. MKT writes no second usage row (BR-MKT-014).
 */
export async function recordUsageAsync({
  discountId, orderId, customerId = null, amount = 0, storeId = 1,
}) {
  return usageRepo().insertAsync({
    discountId: Number(discountId),
    orderId: Number(orderId),
    customerId: customerId === null ? null : Number(customerId),
    amount: round(amount),
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
}

export const usageHistoryAsync = ({ discountId = null } = {}) => usageRepo()
  .getAllAsync((u) => (discountId === null ? true : Number(u.discountId) === Number(discountId)));

/** The discount usage report of section 14.1. */
export async function usageReportAsync({ customer = null } = {}) {
  if (customer !== null && !await authorizeAsync(DISCOUNTS_VIEW, customer)) return denied(DISCOUNTS_VIEW);
  const discounts = await discountRepo().getAllAsync(() => true);
  const uses = await usageRepo().getAllAsync(() => true);
  return {
    ok: true,
    report: 'Discount usage per discount and code',
    rows: discounts.map((d) => ({
      discountId: d.id,
      name: d.name,
      couponCode: d.couponCode ?? null,
      limitation: d.discountLimitation,
      limitationTimes: d.limitationTimes ?? null,
      used: uses.filter((u) => Number(u.discountId) === Number(d.id)).length,
      amount: round(uses.filter((u) => Number(u.discountId) === Number(d.id))
        .reduce((sum, u) => sum + Number(u.amount ?? 0), 0)),
    })),
  };
}

/* ------------------------------------------------------------ buy-X-get-Y (BR-MKT-003) ---- */

export async function saveBuyXGetYAsync({
  discountId, productIds = [], buyQuantity, getQuantity, customer = null, system = false, storeId = 1,
}) {
  if (!system && !await authorizeAsync(DISCOUNTS_EDIT, customer)) return denied(DISCOUNTS_EDIT);
  if (!(Number(buyQuantity) > 0) || !(Number(getQuantity) > 0)) {
    return { ok: false, refused: true, message: 'a buy-X-get-Y rule names how many to buy and how many are free' };
  }
  const saved = await buyXGetYRepo().insertAsync({
    discountId: Number(discountId),
    productIds: productIds.map(Number),
    buyQuantity: Number(buyQuantity),
    getQuantity: Number(getQuantity),
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return { ok: true, rule: saved, formula: 'free units = floor(quantity / (X + Y)) x Y' };
}

export const buyXGetYRulesAsync = () => buyXGetYRepo().getAllAsync(() => true);

/** The free units of a line under BR-MKT-003. */
export const freeUnits = (quantity, buyQuantity, getQuantity) => Math.floor(
  Number(quantity) / (Number(buyQuantity) + Number(getQuantity)),
) * Number(getQuantity);

/**
 * IC-MKT-01 as IC-CHK-05: the line subtotal adjuster the one IShoppingCartService override calls.
 * AC-MKT-002-01-01 to 01-04.
 */
export async function lineSubtotalAsync({
  item, native, customer = null, storeId = 1, at = new Date(),
}) {
  const product = item.productId ? await productRepo().getByIdAsync(item.productId) : null;
  if (!product) return native;
  const rules = await buyXGetYRepo().getAllAsync((r) => (r.productIds ?? []).map(Number)
    .includes(Number(product.id)));
  let best = null;
  for (const rule of rules) {
    const discount = await discountRepo().getByIdAsync(rule.discountId);
    if (!discount || discount.isActive === false || !withinDates(discount, at)) continue;
    const free = freeUnits(item.quantity ?? 1, rule.buyQuantity, rule.getQuantity);
    if (free <= 0) continue;
    const unit = Number(item.unitPrice ?? item.price ?? product.price ?? 0);
    const saving = round(free * unit);
    if (!best || saving > best.saving) {
      best = {
        saving,
        free,
        rule,
        discount,
      };
    }
  }
  if (!best) return native;
  // AC-MKT-002-01-04: only the larger saving applies when both are non-cumulative
  if (best.discount.isCumulative !== true && Number(native.discountAmount ?? 0) >= best.saving) {
    return { ...native, buyXGetY: { considered: true, applied: false, reason: 'the other saving is larger' } };
  }
  const unit = Number(item.unitPrice ?? item.price ?? product.price ?? 0);
  const subTotal = round(unit * Number(item.quantity ?? 1) - best.saving);
  return {
    subTotal,
    discountAmount: best.saving,
    appliedDiscounts: [
      ...(best.discount.isCumulative ? (native.appliedDiscounts ?? []) : []),
      { id: best.discount.id, name: best.discount.name, kind: 'buy-X-get-Y' },
    ],
    maximumDiscountQty: best.discount.maximumDiscountedQuantity ?? native.maximumDiscountQty ?? null,
    buyXGetY: {
      considered: true,
      applied: true,
      freeUnits: best.free,
      buyQuantity: best.rule.buyQuantity,
      getQuantity: best.rule.getQuantity,
      rule: 'BR-MKT-003',
    },
  };
}

/* ------------------------------------------------- the placement participant (IC-MKT-04) -- */

/**
 * AC-MKT-001-03-04 and SM-MKT-08: Reserve counts recorded uses plus open reservations under the
 * discount's lock key and refuses when the limit would be exceeded; Confirm ends the reservation
 * once the native placement has written the usage row; Release or expiry ends it without a use.
 */
export async function placementParticipantAsync({
  phase = 'Reserve', couponCodes = [], discountIds = [], customer = null, checkoutSessionId = null,
  reservation = null, order = null, reason = null, storeId = 1, at = new Date(),
}) {
  if (phase === 'Reserve') {
    const wanted = [];
    for (const id of discountIds) {
      const discount = await discountRepo().getByIdAsync(id);
      if (discount) wanted.push(discount);
    }
    for (const code of couponCodes) {
      const discount = await discountRepo().getOneAsync((d) => String(d.couponCode ?? '').toLowerCase()
        === String(code).toLowerCase());
      if (discount && !wanted.some((w) => Number(w.id) === Number(discount.id))) wanted.push(discount);
    }
    const limited = wanted.filter((d) => d.discountLimitation === LIMITATION.NTimesOnly && d.limitationTimes);
    const taken = [];
    for (const discount of limited) {
      const uses = await usageRepo().getAllAsync((u) => Number(u.discountId) === Number(discount.id));
      const open = await reservationRepo().getAllAsync((r) => Number(r.discountId) === Number(discount.id)
        && r.status === RESERVATION_STATE.reserved
        && (!r.expiresOnUtc || new Date(r.expiresOnUtc) > at));
      if (uses.length + open.length >= Number(discount.limitationTimes)) {
        for (const held of taken) {
          await reservationRepo().updateAsync({
            ...held, status: RESERVATION_STATE.released, releasedOnUtc: now(), releaseReason: 'another discount was refused',
          });
        }
        return {
          ok: false,
          messageKey: 'Mkt.DiscountLimitReached',
          message: resource('Mkt.DiscountLimitReached'),
          discountId: discount.id,
          rule: 'BR-MKT-014',
          lockKey: discountLockKey(discount.id),
        };
      }
      const minutes = await getSettingAsync('mkt.discountreservationminutes', storeId);
      taken.push(await reservationRepo().insertAsync({
        discountId: discount.id,
        customerId: customer?.id ?? null,
        checkoutSessionId,
        orderId: null,
        status: RESERVATION_STATE.reserved,
        createdOnUtc: now(),
        expiresOnUtc: minutes === undefined || minutes === null
          ? null
          : new Date(at.getTime() + Number(minutes) * 60000).toISOString(),
        storeId: Number(storeId),
      }));
    }
    return {
      ok: true,
      reservation: taken,
      reserved: taken.length,
      contract: 'IC-MKT-04 as IC-CHK-06',
      notStatedInSource: ['mkt.discountreservationminutes'],
    };
  }
  if (phase === 'Confirm') {
    const held = Array.isArray(reservation) ? reservation : [];
    const confirmed = [];
    for (const row of held) {
      const fresh = await reservationRepo().getByIdAsync(row.id);
      if (!fresh || fresh.status !== RESERVATION_STATE.reserved) continue;
      confirmed.push(await reservationRepo().updateAsync({
        ...fresh,
        status: RESERVATION_STATE.confirmed,
        orderId: order?.id ?? null,
        confirmedOnUtc: now(),
      }));
    }
    return {
      ok: true,
      confirmed: confirmed.length,
      usageRowWrittenBy: 'the native placement',
      mktWroteNoUsageRow: true,
    };
  }
  const held = Array.isArray(reservation) ? reservation : [];
  const released = [];
  for (const row of held) {
    const fresh = await reservationRepo().getByIdAsync(row.id);
    if (!fresh || fresh.status !== RESERVATION_STATE.reserved) continue;
    released.push(await reservationRepo().updateAsync({
      ...fresh, status: RESERVATION_STATE.released, releasedOnUtc: now(), releaseReason: reason,
    }));
  }
  return { ok: true, released: released.length, useCounted: false };
}

/** The expiry sweep of SM-MKT-08. */
export async function runReservationExpiryAsync({ at = new Date() } = {}) {
  const open = await reservationRepo().getAllAsync((r) => r.status === RESERVATION_STATE.reserved
    && r.expiresOnUtc
    && new Date(r.expiresOnUtc) <= at);
  const expired = [];
  for (const row of open) {
    expired.push(await reservationRepo().updateAsync({
      ...row, status: RESERVATION_STATE.expired, expiredOnUtc: now(),
    }));
  }
  return { ok: true, expired: expired.length, useCounted: false };
}

export const reservationsAsync = ({ discountId = null } = {}) => reservationRepo()
  .getAllAsync((r) => (discountId === null ? true : Number(r.discountId) === Number(discountId)));

/* ------------------------------------------------- PRD-MKT-014 seller prices -------------- */

/**
 * AC-MKT-014-01-01 and 01-03: a seller edits the price of an own product; another seller's
 * product is not visible or editable (native vendor scoping), and the change is audited
 * (AUD-MKT-004).
 */
export async function saveSellerPriceAsync({
  productId, price = null, tierPrice = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync('Catalog.ProductsCreateEditDelete', customer)) {
    return denied('Catalog.ProductsCreateEditDelete');
  }
  const product = await productRepo().getByIdAsync(productId);
  if (!product) return { ok: false, message: 'no such product' };
  if (customer?.vendorId && Number(product.vendorId) !== Number(customer.vendorId)) {
    return {
      ok: false,
      refused: true,
      message: 'a seller sees and edits only the own products',
      nativeScoping: true,
      nothingChanged: true,
    };
  }
  const before = { price: product.price, tierPrices: (product.tierPrices ?? []).length };
  const changes = {};
  if (price !== null) changes.price = round(price);
  if (tierPrice) {
    changes.tierPrices = [
      ...(product.tierPrices ?? []),
      {
        quantity: Number(tierPrice.quantity),
        price: round(tierPrice.price),
        startDateTimeUtc: tierPrice.startDateTimeUtc ?? null,
        endDateTimeUtc: tierPrice.endDateTimeUtc ?? null,
        customerRole: tierPrice.customerRole ?? null,
        storeId: tierPrice.storeId ?? null,
      },
    ];
  }
  const saved = await productRepo().updateAsync({ ...product, ...changes, updatedOnUtc: now() });
  await auditAsync({
    event: 'AUD-MKT-004',
    area: 'MKT',
    feature: 'PRD-MKT-014',
    entity: 'Product',
    entityId: product.id,
    actor: customer?.email ?? null,
    storeId,
    before,
    after: { price: saved.price, tierPrices: (saved.tierPrices ?? []).length },
    note: 'seller price or tier price changed',
  });
  return {
    ok: true,
    product: saved,
    audit: 'AUD-MKT-004',
    tierPrices: saved.tierPrices ?? [],
  };
}

/** AC-MKT-014-01-02: the tier price that applies inside its window, through the CAT owner. */
export async function sellerPriceForAsync({
  productId, customer = null, quantity = 1, storeId = 1, at = new Date(),
}) {
  const product = await productRepo().getByIdAsync(productId);
  if (!product) return { ok: false, message: 'no such product' };
  const { preferredTierPriceAsync, finalPriceAsync } = await import('../../product-cat/services/pricing.js');
  const tier = await preferredTierPriceAsync({
    product, customer, quantity, storeId, at,
  });
  const final = await finalPriceAsync({
    product, customer, quantity, storeId, at,
  });
  return {
    ok: true,
    price: final.price,
    tierPrice: tier ? { quantity: tier.quantity, price: tier.price } : null,
    appliedPart: final.parts?.applied ?? null,
    priceOwner: 'PRD-CAT-042 (OVR-REG)',
  };
}

/* ------------------------------------------------------------------- registration --------- */

/** IC-MKT-01 for the requirement rules, so the ADM extension register can list them. */
export function registerRequirementRules() {
  return registerProvider('IC-MKT-01', {
    area: 'MKT',
    feature: 'PRD-MKT-002',
    name: 'the spend-band and bundle requirement rules',
    operations: Object.values(REQUIREMENT_RULES),
    fn: async ({ discount, customer, cart = [], subTotal = 0, storeId = 1 }) => requirementsMetAsync({
      discount, customer, cart, subTotal, storeId,
    }),
  });
}

export { requirementsMetAsync };
