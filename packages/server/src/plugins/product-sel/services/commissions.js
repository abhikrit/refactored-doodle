// PRD-SEL-016 commission and fee rules.
//
// BR-SEL-011: the most specific matching rule applies - seller, then seller type or tier, then
// listing or service type, then category, then the default. Rules are versioned with an effective
// date, and an order line keeps the versions in force when the order was placed (BR-PAY-070).
//
// PAY-010 owns the split and asks for the rules through IC-SEL-02 GetRulesInForce; this module
// answers and records nothing on the split itself. The tax on commission is PAY-021's rule, read
// here rather than kept twice.

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { registerProvider } from '../../../core/providers.js';
import { taxRuleInForceAsync } from '../../product-pay/services/tax.js';

const now = () => new Date().toISOString();
const ruleRepo = () => repository('CommissionRule');
const versionRepo = () => repository('CommissionRuleVersion');
const feeRuleRepo = () => repository('SellerFeeRule');
const feeChargeRepo = () => repository('SellerFeeCharge');

/** The scopes a rule may be written for, most specific first (BR-SEL-011). */
export const RULE_SCOPE = [
  'vendorId',
  'tierId',
  'sellerTypeId',
  'listingType',
  'serviceType',
  'categoryId',
  'logisticsServiceCode',
];

export const PRECEDENCE = [
  { key: 'vendorId', label: 'the seller' },
  { key: 'tierId', label: 'the tier' },
  { key: 'sellerTypeId', label: 'the seller type' },
  { key: 'listingType', label: 'the listing type' },
  { key: 'serviceType', label: 'the service type' },
  { key: 'categoryId', label: 'the category' },
  { key: 'logisticsServiceCode', label: 'the logistics service' },
];

/** The events that raise a fee of their own (AC-SEL-016-01-04). */
export const FEE_EVENT = {
  ListingPublished: 'ListingPublished',
  SellerApproved: 'SellerApproved',
};

export const commissionRulesAsync = ({ storeId = 1 } = {}) => ruleRepo()
  .getAllAsync((r) => Number(r.storeId) === Number(storeId));

export const ruleVersionsAsync = ({ ruleId = null } = {}) => versionRepo()
  .getAllAsync((v) => (ruleId === null || Number(v.ruleId) === Number(ruleId)));

/**
 * AC-SEL-016-02-02: a rule saved here takes effect without a release, and the change is audited
 * with the old and new values and the effective date. Each save is a version (BR-SEL-011).
 */
export async function saveCommissionRuleAsync({
  id = null, name, scope = {}, commissionRate = null, logisticsFee = null,
  effectiveFromUtc = null, isDefault = false, actor = 'finance', storeId = 1,
}) {
  if (commissionRate === null && logisticsFee === null) {
    return { ok: false, message: 'a rule sets a commission rate, a fee, or both' };
  }
  const unknown = Object.keys(scope).filter((k) => !RULE_SCOPE.includes(k));
  if (unknown.length > 0) {
    return { ok: false, message: `not a rule scope: ${unknown.join(', ')}`, scopes: RULE_SCOPE };
  }
  const existing = id ? await ruleRepo().getByIdAsync(Number(id)) : null;
  const row = {
    name: name ?? existing?.name ?? 'commission rule',
    scope: Object.fromEntries(Object.entries(scope)
      .filter(([, v]) => v !== null && v !== undefined && String(v) !== '')),
    isDefault: isDefault === true,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await ruleRepo().updateAsync({ ...existing, ...row })
    : await ruleRepo().insertAsync({ ...row, createdOnUtc: now() });
  const previous = (await ruleVersionsAsync({ ruleId: saved.id }))
    .sort((a, b) => Number(b.version) - Number(a.version))[0] ?? null;
  const version = await versionRepo().insertAsync({
    ruleId: saved.id,
    version: Number(previous?.version ?? 0) + 1,
    commissionRate: commissionRate === null ? null : Number(commissionRate),
    logisticsFee: logisticsFee === null ? null : Number(logisticsFee),
    effectiveFromUtc: effectiveFromUtc ?? now(),
    createdBy: actor,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  await auditAsync({
    event: 'AUD-SEL-005',
    area: 'SEL',
    feature: 'PRD-SEL-016',
    entity: 'CommissionRule',
    entityId: saved.id,
    actor,
    storeId,
    before: previous
      ? {
        version: previous.version,
        commissionRate: previous.commissionRate,
        logisticsFee: previous.logisticsFee,
        effectiveFromUtc: previous.effectiveFromUtc,
      }
      : null,
    after: {
      version: version.version,
      commissionRate: version.commissionRate,
      logisticsFee: version.logisticsFee,
      effectiveFromUtc: version.effectiveFromUtc,
      scope: saved.scope,
      isDefault: saved.isDefault,
    },
  });
  return {
    ok: true,
    rule: saved,
    version,
    releaseNeeded: false,
    note: 'the rule applies from its effective date; no release is needed',
  };
}

/** The version of a rule that was in force at a moment (BR-PAY-070). */
export async function versionInForceAsync({ ruleId, at = null }) {
  const when = at ? Date.parse(at) : Date.now();
  const versions = (await ruleVersionsAsync({ ruleId }))
    .filter((v) => Date.parse(v.effectiveFromUtc) <= when)
    .sort((a, b) => Date.parse(b.effectiveFromUtc) - Date.parse(a.effectiveFromUtc)
      || Number(b.version) - Number(a.version));
  return versions[0] ?? null;
}

const specificityOf = (rule) => {
  const scope = rule.scope ?? {};
  for (let i = 0; i < PRECEDENCE.length; i += 1) {
    if (scope[PRECEDENCE[i].key] !== undefined) return i;
  }
  return PRECEDENCE.length;
};

const matches = (rule, subject) => {
  const scope = rule.scope ?? {};
  for (const [key, value] of Object.entries(scope)) {
    const against = subject[key];
    if (key === 'categoryId') {
      const categories = (subject.categoryIds ?? []).map(Number);
      if (!categories.includes(Number(value))) return false;
      continue;
    }
    if (against === undefined || against === null) return false;
    if (String(against) !== String(value)) return false;
  }
  return true;
};

/**
 * AC-SEL-016-01-02 and 01-03: the most specific rule that matches, and the default where none
 * does. No rule and no default means no rule at all - nothing is assumed here, and PAY-010 raises
 * the exception for finance staff.
 */
export async function resolveRuleAsync({
  vendorId = null, sellerTypeId = null, tierId = null, categoryIds = [], listingType = null,
  serviceType = null, logisticsServiceCode = null, at = null, storeId = 1,
}) {
  const subject = {
    vendorId, sellerTypeId, tierId, categoryIds, listingType, serviceType, logisticsServiceCode,
  };
  const rules = await commissionRulesAsync({ storeId });
  const candidates = [];
  for (const rule of rules) {
    if (rule.isDefault === true) continue;
    if (!matches(rule, subject)) continue;
    // eslint-disable-next-line no-await-in-loop
    const version = await versionInForceAsync({ ruleId: rule.id, at });
    if (!version) continue;
    candidates.push({ rule, version, specificity: specificityOf(rule) });
  }
  candidates.sort((a, b) => a.specificity - b.specificity
    || Date.parse(b.version.effectiveFromUtc) - Date.parse(a.version.effectiveFromUtc));

  // a commission rate and a fee may come from two rules of different scopes; the most specific
  // rule that states each wins, which is what "the more specific rule applies" means per value
  const commissionFrom = candidates.find((c) => c.version.commissionRate !== null) ?? null;
  const feeFrom = candidates.find((c) => c.version.logisticsFee !== null) ?? null;

  if (!commissionFrom && !feeFrom) {
    const defaults = rules.filter((r) => r.isDefault === true);
    for (const rule of defaults) {
      // eslint-disable-next-line no-await-in-loop
      const version = await versionInForceAsync({ ruleId: rule.id, at });
      if (!version) continue;
      return {
        ok: true,
        matched: 'the default rule',
        commissionRate: version.commissionRate ?? 0,
        logisticsFee: version.logisticsFee ?? null,
        ruleVersionIds: [version.id],
        rules: [{ ruleId: rule.id, name: rule.name, version: version.version }],
        rule: 'BR-SEL-011',
      };
    }
    return {
      ok: false,
      matched: null,
      noRule: true,
      noDefault: true,
      message: 'no commission or fee rule matches this line and no default rule exists',
      rule: 'BR-SEL-011',
    };
  }
  const chosen = [commissionFrom, feeFrom].filter(Boolean);
  return {
    ok: true,
    matched: PRECEDENCE[(commissionFrom ?? feeFrom).specificity]?.label ?? 'the default rule',
    commissionRate: commissionFrom ? Number(commissionFrom.version.commissionRate) : 0,
    logisticsFee: feeFrom ? Number(feeFrom.version.logisticsFee) : null,
    ruleVersionIds: [...new Set(chosen.map((c) => c.version.id))],
    rules: chosen.map((c) => ({
      ruleId: c.rule.id,
      name: c.rule.name,
      version: c.version.version,
      scope: c.rule.scope,
      effectiveFromUtc: c.version.effectiveFromUtc,
    })),
    rule: 'BR-SEL-011',
  };
}

/**
 * IC-SEL-02 GetRulesInForce, as PAY-010 asks it: the rule for this line at the time the order was
 * placed, with the version ids PAY records on the split. The tax rate on commission is PAY-021's
 * rule in force, read here so that it is stated in one place only.
 */
export async function rulesForLineAsync({
  orderId = null, orderItemId = null, productId = null, vendorId = null, at = null, storeId = 1,
}) {
  const { applicationForVendorAsync } = await import('./applications.js');
  const application = vendorId ? await applicationForVendorAsync(vendorId) : null;
  const categoryIds = productId
    ? (await repository('ProductCategory')
      .getAllAsync((pc) => Number(pc.productId) === Number(productId))).map((pc) => Number(pc.categoryId))
    : [];
  const order = orderId ? await repository('Order').getByIdAsync(Number(orderId)) : null;
  const item = orderItemId ? await repository('OrderItem').getByIdAsync(Number(orderItemId)) : null;
  const resolved = await resolveRuleAsync({
    vendorId,
    sellerTypeId: application?.sellerTypeId ?? null,
    tierId: application?.tierId ?? null,
    categoryIds,
    listingType: item?.listingType ?? null,
    serviceType: item?.serviceType ?? null,
    logisticsServiceCode: order?.logisticsServiceCode ?? order?.shippingMethod ?? null,
    at: at ?? order?.placedOnUtc ?? null,
    storeId,
  });
  if (resolved.ok !== true) return { ok: false, reason: resolved.message };
  const commissionTax = await taxRuleInForceAsync({
    scope: 'commission', at: at ?? order?.placedOnUtc ?? null, storeId,
  });
  return {
    ok: true,
    rule: {
      commissionRate: resolved.commissionRate,
      logisticsFee: resolved.logisticsFee,
      commissionTaxRate: commissionTax ? Number(commissionTax.percentage) / 100 : 0,
      commissionTaxRuleVersion: commissionTax?.version ?? null,
      matched: resolved.matched,
    },
    ruleVersionIds: resolved.ruleVersionIds,
    rules: resolved.rules,
    taxOwner: 'PRD-PAY-021',
  };
}

/** SEL answers IC-SEL-02; PAY-010 keeps the split. */
export function registerCommissionRuleProvider() {
  return registerProvider('IC-SEL-02', {
    area: 'SEL',
    feature: 'PRD-SEL-016',
    name: 'commission and fee rules in force',
    fn: async (args) => {
      if (args?.operation && args.operation !== 'GetRulesInForce') return null;
      return rulesForLineAsync(args ?? {});
    },
  });
}

/* ============================================== the fee charges ====================== */

export const feeRulesAsync = ({ storeId = 1 } = {}) => feeRuleRepo()
  .getAllAsync((r) => Number(r.storeId) === Number(storeId));

/** A fee of its own, raised when its event happens (for example a listing fee at publish). */
export async function saveFeeRuleAsync({
  id = null, name, event = FEE_EVENT.ListingPublished, amount, scope = {},
  actor = 'finance', storeId = 1,
}) {
  if (!Object.values(FEE_EVENT).includes(event)) {
    return { ok: false, message: `${event} is not a fee event`, events: Object.values(FEE_EVENT) };
  }
  if (amount === null || amount === undefined) return { ok: false, message: 'a fee rule carries its amount' };
  const existing = id ? await feeRuleRepo().getByIdAsync(Number(id)) : null;
  const saved = existing
    ? await feeRuleRepo().updateAsync({
      ...existing, name, event, amount: Number(amount), scope, storeId: Number(storeId),
    })
    : await feeRuleRepo().insertAsync({
      name, event, amount: Number(amount), scope, storeId: Number(storeId), createdOnUtc: now(),
    });
  await auditAsync({
    event: 'AUD-SEL-005',
    area: 'SEL',
    feature: 'PRD-SEL-016',
    entity: 'SellerFeeRule',
    entityId: saved.id,
    actor,
    storeId,
    before: existing ? { event: existing.event, amount: existing.amount } : null,
    after: { event: saved.event, amount: saved.amount, scope: saved.scope },
  });
  return { ok: true, feeRule: saved };
}

// the queue a consumer puts work on: a nopCommerce consumer never moves money itself
const feeQueue = [];

export const enqueueFeeChargeAsync = async ({
  event, vendorId, reference = null, storeId = 1,
}) => {
  feeQueue.push({
    event, vendorId: Number(vendorId), reference, storeId: Number(storeId), queuedOnUtc: now(),
  });
  return { ok: true, queued: feeQueue.length };
};

export const feeQueueState = () => feeQueue.map((job) => ({ ...job }));

/**
 * AC-SEL-016-01-04: the fee charge itself, written by the task that drains the queue. It is
 * deducted in the next settlement (SEL-017), which is what "charged to the seller" means here.
 */
export async function runFeeChargeTaskAsync({ actor = 'system' } = {}) {
  const written = [];
  while (feeQueue.length > 0) {
    const job = feeQueue.shift();
    // eslint-disable-next-line no-await-in-loop
    const rules = (await feeRulesAsync({ storeId: job.storeId })).filter((r) => r.event === job.event);
    for (const rule of rules) {
      // eslint-disable-next-line no-await-in-loop
      const existing = await feeChargeRepo().getOneAsync((c) => Number(c.feeRuleId) === Number(rule.id)
        && String(c.reference) === String(job.reference)
        && Number(c.vendorId) === Number(job.vendorId));
      if (existing) continue;
      // eslint-disable-next-line no-await-in-loop
      const charge = await feeChargeRepo().insertAsync({
        vendorId: job.vendorId,
        feeRuleId: rule.id,
        name: rule.name,
        event: rule.event,
        amount: Number(rule.amount),
        reference: job.reference,
        settlementBatchId: null,
        storeId: job.storeId,
        createdOnUtc: now(),
      });
      written.push(charge);
      // eslint-disable-next-line no-await-in-loop
      await auditAsync({
        event: 'AUD-SEL-005',
        area: 'SEL',
        feature: 'PRD-SEL-016',
        entity: 'SellerFeeCharge',
        entityId: charge.id,
        actor,
        storeId: job.storeId,
        after: {
          vendorId: job.vendorId, event: rule.event, amount: charge.amount, reference: job.reference,
        },
        note: 'deducted in the next settlement (PRD-SEL-017)',
      });
    }
  }
  return { ok: true, charges: written, deductedIn: 'the next settlement batch (PRD-SEL-017)' };
}

export const feeChargesAsync = ({ vendorId = null, unsettledOnly = false } = {}) => feeChargeRepo()
  .getAllAsync((c) => (vendorId === null || Number(c.vendorId) === Number(vendorId))
    && (unsettledOnly !== true || c.settlementBatchId === null));

/** The admin screen: the rules, their versions and what each one would charge. */
export async function commissionViewAsync({ storeId = 1 } = {}) {
  const rules = await commissionRulesAsync({ storeId });
  const withVersions = [];
  for (const rule of rules) {
    // eslint-disable-next-line no-await-in-loop
    const versions = (await ruleVersionsAsync({ ruleId: rule.id }))
      .sort((a, b) => Number(b.version) - Number(a.version));
    // eslint-disable-next-line no-await-in-loop
    const inForce = await versionInForceAsync({ ruleId: rule.id });
    withVersions.push({ ...rule, versions, inForce });
  }
  return {
    ok: true,
    rules: withVersions,
    feeRules: await feeRulesAsync({ storeId }),
    charges: await feeChargesAsync({}),
    precedence: PRECEDENCE.map((p) => p.label),
    scopes: RULE_SCOPE,
    feeEvents: Object.values(FEE_EVENT),
    taxOnCommission: {
      owner: 'PRD-PAY-021',
      rule: await taxRuleInForceAsync({ scope: 'commission', storeId }),
    },
    rule: 'BR-SEL-011',
  };
}
