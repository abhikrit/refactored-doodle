// PRD-FIN-004 Subsidies and incentives.
//
// Spec: docs/prd/modules/PRD-FIN.md section 7.4; BR-FIN-007; IC-FIN-04; AUD-FIN-006.
//
// A scheme is a native discount with the FIN subsidy requirement rule (an IDiscountRequirementRule
// plugin): the role, the dates and the remaining budget decide whether it applies. The budget is
// reserved at placement by the FIN placement participant (IC-CHK-06) under ILocker key
// 'fin-scheme-{SchemeId}', so two orders cannot spend the same money.

import { repository, plainRepository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { providers } from '../../../core/providers.js';
import { registerPlacementParticipant } from '../../product-chk/services/validation.js';
import { featureEnabledAsync, featureOff, adapterFor, SUBSIDIES_VIEW, SUBSIDIES_MANAGE } from './partners.js';

const now = () => new Date().toISOString();
const schemeRepo = () => repository('SubsidyScheme');
const discountRepo = () => repository('Discount');
const reservationRepo = () => plainRepository('SubsidyReservation');
const grantRepo = () => repository('SubsidyGrant');
const eligibilityRepo = () => repository('SchemeEligibility');

export const lockKeyFor = (schemeId) => `fin-scheme-${schemeId}`;
export const SUBSIDY_KINDS = ['fixed', 'percentage'];

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/**
 * AC-FIN-004-01-01: the scheme is saved as a native discount carrying the FIN subsidy requirement
 * rule, with the native dates and the scheme's budget.
 */
export async function saveSchemeAsync({
  id = null, name, eligibleRole, eligibleProductIds = [], eligibleCategoryIds = [],
  kind = 'fixed', value, startsOnUtc, endsOnUtc, budget, registrySystemName = null,
  eligibilityExpiryDays = null, customer = null, storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-FIN-004', storeId)) return featureOff('PRD-FIN-004');
  if (!await authorizeAsync(SUBSIDIES_MANAGE, customer)) return denied(SUBSIDIES_MANAGE);
  if (!name || !eligibleRole) return { ok: false, message: 'the scheme name and the eligible customer role are required' };
  if (!SUBSIDY_KINDS.includes(kind)) return { ok: false, message: `the subsidy is ${SUBSIDY_KINDS.join(' or ')}` };
  if (!(Number(value) > 0)) return { ok: false, message: 'the subsidy value is greater than zero' };
  if (!(Number(budget) > 0)) return { ok: false, message: 'the scheme carries a budget amount' };
  const existing = id ? await schemeRepo().getByIdAsync(Number(id)) : null;

  // the native discount the scheme runs as
  const discountRow = {
    name,
    discountType: eligibleCategoryIds.length > 0 ? 'AssignedToCategories' : 'AssignedToSkus',
    usePercentage: kind === 'percentage',
    discountPercentage: kind === 'percentage' ? Number(value) : 0,
    discountAmount: kind === 'fixed' ? Number(value) : 0,
    startDateUtc: startsOnUtc ?? null,
    endDateUtc: endsOnUtc ?? null,
    requirements: [{ systemName: 'FIN.SubsidyRequirement', ruleSystemName: 'FIN.SubsidyRequirement' }],
    appliedToProductIds: eligibleProductIds.map(Number),
    appliedToCategoryIds: eligibleCategoryIds.map(Number),
    storeId,
  };
  const discount = existing?.discountId
    ? await discountRepo().updateAsync({ ...await discountRepo().getByIdAsync(existing.discountId), ...discountRow })
    : await discountRepo().insertAsync({ ...discountRow, createdOnUtc: now() });

  const row = {
    name,
    discountId: discount.id,
    eligibleRole,
    eligibleProductIds: eligibleProductIds.map(Number),
    eligibleCategoryIds: eligibleCategoryIds.map(Number),
    kind,
    value: Number(value),
    startsOnUtc: startsOnUtc ?? null,
    endsOnUtc: endsOnUtc ?? null,
    budget: Number(budget),
    spent: existing?.spent ?? 0,
    reserved: existing?.reserved ?? 0,
    registrySystemName,
    eligibilityExpiryDays: eligibilityExpiryDays === null ? null : Number(eligibilityExpiryDays),
    storeId,
    updatedOnUtc: now(),
  };
  const saved = existing
    ? await schemeRepo().updateAsync({ ...existing, ...row })
    : await schemeRepo().insertAsync({ ...row, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-FIN-006',
    area: 'FIN',
    feature: 'PRD-FIN-004',
    entity: 'SubsidyScheme',
    entityId: saved.id,
    actor: customer?.email ?? null,
    before: existing ? { budget: existing.budget, value: existing.value } : null,
    after: { budget: saved.budget, value: saved.value, eligibleRole },
    storeId,
    note: 'subsidy scheme saved',
  });
  return {
    ok: true,
    scheme: saved,
    discount: {
      id: discount.id,
      name: discount.name,
      usePercentage: discount.usePercentage,
      startDateUtc: discount.startDateUtc,
      endDateUtc: discount.endDateUtc,
      requirements: discount.requirements,
    },
    requirementRule: 'FIN.SubsidyRequirement (an IDiscountRequirementRule plugin)',
    nativeDatesUsed: true,
  };
}

export const schemesAsync = async ({ customer = null } = {}) => {
  if (!await authorizeAsync(SUBSIDIES_VIEW, customer)) return denied(SUBSIDIES_VIEW);
  const rows = await schemeRepo().getAllAsync();
  return {
    ok: true,
    schemes: rows.map((s) => ({
      ...s, remainingBudget: Number((Number(s.budget) - Number(s.spent ?? 0) - Number(s.reserved ?? 0)).toFixed(2)),
    })),
  };
};
export const schemeAsync = (id) => schemeRepo().getByIdAsync(Number(id));

const remainingOf = (scheme) => Number(
  (Number(scheme.budget) - Number(scheme.spent ?? 0) - Number(scheme.reserved ?? 0)).toFixed(2),
);

const subsidyAmountOf = (scheme, price) => (scheme.kind === 'percentage'
  ? Number((Number(price) * Number(scheme.value) / 100).toFixed(2))
  : Number(Number(scheme.value).toFixed(2)));

/**
 * AC-FIN-004-02-01 and 02-02, BR-FIN-007: the FIN subsidy requirement rule. The subsidy applies
 * only while the customer is in the scheme role, the scheme is within its dates and the remaining
 * budget covers it; otherwise it does not apply and the message says so.
 */
export async function subsidyForAsync({
  customer, productId, price = null, storeId = 1, atUtc = null,
}) {
  if (!await featureEnabledAsync('PRD-FIN-004', storeId)) return featureOff('PRD-FIN-004');
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const at = atUtc ?? now();
  const schemes = await schemeRepo().getAllAsync();
  const roles = customer?.roles ?? [];
  const applicable = [];
  const refused = [];
  for (const scheme of schemes) {
    const why = [];
    if (!roles.includes(scheme.eligibleRole)) why.push(`the customer is not in the role ${scheme.eligibleRole}`);
    if (scheme.startsOnUtc && at < scheme.startsOnUtc) why.push('the scheme has not started');
    if (scheme.endsOnUtc && at > scheme.endsOnUtc) why.push('the scheme has ended');
    const matchesProduct = (scheme.eligibleProductIds ?? []).map(Number).includes(Number(productId));
    const matchesCategory = (scheme.eligibleCategoryIds ?? []).map(Number)
      .some((c) => (product.categoryIds ?? []).map(Number).includes(c));
    if (!matchesProduct && !matchesCategory) why.push('the product is not in the scheme');
    const amount = subsidyAmountOf(scheme, price ?? product.price ?? 0);
    if (why.length === 0 && remainingOf(scheme) < amount) {
      why.push('the remaining budget does not cover the subsidy');
    }
    if (why.length === 0) {
      applicable.push({
        schemeId: scheme.id, schemeName: scheme.name, amount, label: scheme.name, remainingBudget: remainingOf(scheme),
      });
    } else refused.push({ schemeId: scheme.id, schemeName: scheme.name, reasons: why, amount });
  }
  const budgetRefusal = refused.find((r) => r.reasons.includes('the remaining budget does not cover the subsidy'));
  if (applicable.length === 0 && budgetRefusal) {
    return {
      ok: true,
      applies: false,
      requirementRuleFailed: true,
      messageKey: 'Fin.SubsidyBudgetExhausted',
      message: resource('Fin.SubsidyBudgetExhausted'),
      refused,
      rule: 'BR-FIN-007',
    };
  }
  const best = applicable.sort((a, b) => b.amount - a.amount)[0] ?? null;
  return {
    ok: true,
    applies: Boolean(best),
    subsidy: best,
    applicable,
    shownAsSeparateLine: Boolean(best),
    labelledWith: best?.schemeName ?? null,
    refused,
    rule: 'BR-FIN-007',
  };
}

/**
 * AC-FIN-004-02-03, BR-FIN-007: the placement participant. The budget is reserved under
 * 'fin-scheme-{SchemeId}' at Reserve, consumed at Confirm and given back at Release.
 */
export function registerSubsidyParticipant() {
  return registerPlacementParticipant({
    area: 'FIN',
    feature: 'PRD-FIN-004',
    name: 'the subsidy budget',
    lockKey: (context) => lockKeyFor(
      context?.subsidy?.schemeId ?? context?.schemeId ?? context?.reservation?.schemeId ?? 'none',
    ),
    fn: async ({ phase, reservation = null, ...context }) => {
      // Reserve is given the checkout; Confirm and Release are given back what Reserve returned
      const schemeId = reservation?.schemeId
        ?? context?.subsidy?.schemeId ?? context?.schemeId ?? null;
      const amount = Number(reservation?.amount ?? context?.subsidy?.amount ?? context?.amount ?? 0);
      const reference = reservation?.reference
        ?? context?.checkoutSessionId ?? context?.order?.orderNumber ?? context?.reference ?? null;
      if (!schemeId || !(amount > 0)) return { ok: true, nothingToReserve: true };
      const scheme = await schemeRepo().getByIdAsync(Number(schemeId));
      if (!scheme) return { ok: true, nothingToReserve: true };

      if (phase === 'Reserve') {
        if (remainingOf(scheme) < amount) {
          return {
            ok: false,
            messageKey: 'Fin.SubsidyBudgetExhausted',
            message: resource('Fin.SubsidyBudgetExhausted'),
            remainingBudget: remainingOf(scheme),
            rule: 'BR-FIN-007',
          };
        }
        await schemeRepo().updateAsync({ ...scheme, reserved: Number(scheme.reserved ?? 0) + amount });
        const row = await reservationRepo().insertAsync({
          schemeId: scheme.id, reference, amount, status: 'Reserved', createdOnUtc: now(),
        });
        return {
          ok: true,
          reserved: amount,
          lockKey: lockKeyFor(scheme.id),
          remainingBudget: remainingOf(scheme) - amount,
          // what Confirm and Release are handed back
          reservation: {
            schemeId: scheme.id, amount, reference, reservationId: row.id,
          },
        };
      }

      const row = reservation?.reservationId
        ? await reservationRepo().getByIdAsync(Number(reservation.reservationId))
        : await reservationRepo().getOneAsync(
          (x) => Number(x.schemeId) === Number(scheme.id) && x.reference === reference && x.status === 'Reserved',
        );
      if (!row || row.status !== 'Reserved') return { ok: true, nothingToRelease: true };
      if (phase === 'Confirm') {
        await schemeRepo().updateAsync({
          ...scheme,
          reserved: Math.max(0, Number(scheme.reserved ?? 0) - amount),
          spent: Number(scheme.spent ?? 0) + amount,
        });
        await reservationRepo().updateAsync({ ...row, status: 'Confirmed', confirmedOnUtc: now() });
        return { ok: true, confirmed: amount, lockKey: lockKeyFor(scheme.id) };
      }
      await schemeRepo().updateAsync({
        ...scheme, reserved: Math.max(0, Number(scheme.reserved ?? 0) - amount),
      });
      await reservationRepo().updateAsync({ ...row, status: 'Released', releasedOnUtc: now() });
      return { ok: true, released: amount, lockKey: lockKeyFor(scheme.id) };
    },
  });
}

/** The order records the scheme and the subsidy amount (AC-FIN-004-02-01). */
export async function recordGrantAsync({
  orderId, orderItemId = null, schemeId, amount, customerId = null, productId = null, storeId = 1,
}) {
  const scheme = await schemeRepo().getByIdAsync(Number(schemeId));
  if (!scheme) return { ok: false, message: 'no such scheme' };
  const grant = await grantRepo().insertAsync({
    orderId: Number(orderId),
    orderItemId: orderItemId === null ? null : Number(orderItemId),
    schemeId: scheme.id,
    schemeName: scheme.name,
    amount: Number(amount),
    customerId,
    productId,
    status: 'Granted',
    storeId,
    createdOnUtc: now(),
  });
  return { ok: true, grant };
}

export const grantsAsync = (filter = {}) => grantRepo().getAllAsync(
  (g) => (filter.schemeId ? Number(g.schemeId) === Number(filter.schemeId) : true)
    && (filter.orderId ? Number(g.orderId) === Number(filter.orderId) : true),
);
export const reservationsAsync = () => reservationRepo().getAllAsync();

/**
 * AC-FIN-004-03-01, IC-FIN-04 CheckEligibility: the registry decides. Eligible adds the scheme
 * role with the expiry the registry returns, or the configured one; anything else leaves the roles
 * untouched and shows Fin.NotEligible.
 */
export async function checkEligibilityAsync({
  customer, schemeId, identifiers = {}, storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-FIN-004', storeId)) return featureOff('PRD-FIN-004');
  if (!customer?.id) return { ok: false, message: 'sign in to apply for a scheme' };
  const scheme = await schemeRepo().getByIdAsync(Number(schemeId));
  if (!scheme) return { ok: false, message: 'no such scheme' };
  const adapter = adapterFor('IC-FIN-04', scheme.registrySystemName);
  if (!adapter) {
    return {
      ok: false, result: 'Unavailable', message: 'the programme registry is not configured', contract: 'IC-FIN-04',
    };
  }
  let answer = null;
  try {
    answer = await adapter.checkEligibilityAsync({ scheme: scheme.name, identifiers });
  } catch (err) { answer = { result: 'Unavailable', error: err.message }; }
  const rolesBefore = [...(customer.roles ?? [])];
  if (answer?.result !== 'Eligible') {
    return {
      ok: false,
      result: answer?.result ?? 'Unavailable',
      messageKey: 'Fin.NotEligible',
      message: resource('Fin.NotEligible'),
      rolesUnchanged: true,
      roles: rolesBefore,
      contract: 'IC-FIN-04 CheckEligibility',
    };
  }
  const expiryDays = scheme.eligibilityExpiryDays;
  const expiresOnUtc = answer.expiresOnUtc
    ?? (expiryDays === null ? null : new Date(Date.now() + Number(expiryDays) * 86400000).toISOString());
  const record = await eligibilityRepo().insertAsync({
    schemeId: scheme.id,
    customerId: customer.id,
    role: scheme.eligibleRole,
    expiresOnUtc,
    status: 'Active',
    registryReference: answer.reference ?? null,
    createdOnUtc: now(),
  });
  const stored = await repository('Customer').getByIdAsync(Number(customer.id));
  if (!(stored.roles ?? []).includes(scheme.eligibleRole)) {
    await repository('Customer').updateAsync({
      ...stored, roles: [...(stored.roles ?? []), scheme.eligibleRole],
    });
  }
  return {
    ok: true,
    result: 'Eligible',
    eligibility: record,
    roleAdded: scheme.eligibleRole,
    expiresOnUtc,
    contract: 'IC-FIN-04 CheckEligibility',
    ...(expiresOnUtc === null
      ? { _notStatedInSource: 'the eligibility expiry is a scheme value; PRD-FIN section 10.2 states none for either client' }
      : {}),
  };
}

/** AC-FIN-004-03-02: the daily task takes the role away when the eligibility expires. */
export async function runEligibilityExpiryTaskAsync({ storeId = 1, nowUtc = null } = {}) {
  if (!await featureEnabledAsync('PRD-FIN-004', storeId)) {
    return { ok: true, skippedStore: storeId, rule: 'BR-FIN-011' };
  }
  const at = nowUtc ?? now();
  const active = await eligibilityRepo().getAllAsync((e) => e.status === 'Active');
  const expired = [];
  for (const row of active) {
    if (!row.expiresOnUtc || row.expiresOnUtc > at) continue;
    const customer = await repository('Customer').getByIdAsync(Number(row.customerId));
    if (customer) {
      await repository('Customer').updateAsync({
        ...customer, roles: (customer.roles ?? []).filter((r) => r !== row.role),
      });
    }
    await eligibilityRepo().updateAsync({ ...row, status: 'Expired', expiredOnUtc: at });
    expired.push({ customerId: row.customerId, role: row.role });
  }
  return {
    ok: true, expired, task: 'FinEligibilityExpiryTask', noSubsidyFromNowOn: expired.length > 0,
  };
}

export const eligibilitiesAsync = (filter = {}) => eligibilityRepo().getAllAsync(
  (e) => (filter.customerId ? Number(e.customerId) === Number(filter.customerId) : true),
);

/**
 * AC-FIN-004-04-01: the claim report, per subsidised order line, with refunds as reversals, and
 * it exports to file.
 */
export async function claimReportAsync({
  schemeId = null, fromUtc = null, toUtc = null, customer = null, storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-FIN-004', storeId)) return featureOff('PRD-FIN-004');
  if (!await authorizeAsync(SUBSIDIES_VIEW, customer)) return denied(SUBSIDIES_VIEW);
  const grants = (await grantRepo().getAllAsync(
    (g) => (schemeId === null ? true : Number(g.schemeId) === Number(schemeId)),
  )).filter((g) => (fromUtc ? g.createdOnUtc >= fromUtc : true) && (toUtc ? g.createdOnUtc <= toUtc : true));
  const rows = [];
  for (const grant of grants) {
    const order = await repository('Order').getByIdAsync(Number(grant.orderId));
    const buyer = grant.customerId ? await repository('Customer').getByIdAsync(Number(grant.customerId)) : null;
    const product = grant.productId ? await repository('Product').getByIdAsync(Number(grant.productId)) : null;
    rows.push({
      orderId: grant.orderId,
      orderNumber: order?.orderNumber ?? null,
      customer: buyer?.email ?? null,
      product: product?.name ?? null,
      schemeName: grant.schemeName,
      subsidyAmount: Number(grant.amount),
      orderStatus: order?.orderStatus ?? null,
      reversal: grant.status === 'Reversed',
    });
  }
  return {
    ok: true,
    rows,
    reversals: rows.filter((r) => r.reversal).length,
    total: Number(rows.filter((r) => !r.reversal).reduce((sum, r) => sum + r.subsidyAmount, 0).toFixed(2)),
    file: { name: `subsidy-claims-${(schemeId ?? 'all')}.csv`, contentType: 'text/csv' },
    exportsToFile: true,
  };
}

/** AC-FIN-004-04-02, BR-FIN-007: a refund returns the subsidy share to the budget. */
export async function onSubsidisedOrderRefundedAsync({
  orderId, share = 1, cancelled = false, storeId = 1,
}) {
  const grants = await grantRepo().getAllAsync(
    (g) => Number(g.orderId) === Number(orderId) && g.status === 'Granted',
  );
  if (grants.length === 0) return { ok: true, handled: false, reason: 'that order carries no subsidy' };
  const returned = [];
  for (const grant of grants) {
    const scheme = await schemeRepo().getByIdAsync(Number(grant.schemeId));
    if (!scheme) continue;
    const amount = cancelled === true
      ? Number(grant.amount)
      : Number((Number(grant.amount) * Number(share)).toFixed(2));
    await schemeRepo().updateAsync({
      ...scheme, spent: Math.max(0, Number(scheme.spent ?? 0) - amount),
    });
    await grantRepo().updateAsync({
      ...grant,
      status: cancelled === true || Number(share) >= 1 ? 'Reversed' : 'PartlyReversed',
      returnedAmount: amount,
      reversedOnUtc: now(),
    });
    returned.push({
      schemeId: scheme.id, amount, remainingBudget: remainingOf(await schemeRepo().getByIdAsync(scheme.id)),
    });
  }
  return {
    ok: true, handled: true, returned, wholeSubsidyReturned: cancelled === true, rule: 'BR-FIN-007',
  };
}
