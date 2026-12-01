// PRD-RET-006 return fees: the restocking fee and the return-delivery fee, as versioned rules
// with an effective date (BR-RET-050). Fees never make a refund negative.

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { RULES_EDIT } from './eligibility.js';

const now = () => new Date().toISOString();
const feeRuleRepo = () => repository('ReturnFeeRule');
const feeRepo = () => repository('ReturnFee');

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

export const FEE_KINDS = ['Restocking', 'ReturnDelivery'];

/** AC-RET-006-01-01 and 01-04: a fee rule with its version date, and the audit of every change. */
export async function saveFeeRuleAsync({
  id = null, kind = 'Restocking', amount = null, percentage = null, categoryId = null,
  vendorId = null, reasonId = null, effectiveFromUtc = null, customer = null, storeId = 1,
  system = false,
}) {
  if (!system && !await authorizeAsync(RULES_EDIT, customer)) return denied(RULES_EDIT);
  if (!FEE_KINDS.includes(kind)) {
    return { ok: false, message: `a fee is one of ${FEE_KINDS.join(', ')}`, nothingChanged: true };
  }
  if ((amount === null || amount === undefined) && (percentage === null || percentage === undefined)) {
    return { ok: false, message: 'a fee rule carries a fixed amount or a percentage', nothingChanged: true };
  }
  const existing = id === null ? null : await feeRuleRepo().getByIdAsync(Number(id));
  const row = {
    kind,
    amount: amount === null ? null : Number(amount),
    percentage: percentage === null ? null : Number(percentage),
    categoryId: categoryId === null ? null : Number(categoryId),
    vendorId: vendorId === null ? null : Number(vendorId),
    reasonId: reasonId === null ? null : Number(reasonId),
    effectiveFromUtc: effectiveFromUtc ?? now(),
    storeId: Number(storeId),
  };
  const saved = existing
    ? await feeRuleRepo().updateAsync({ ...existing, ...row })
    : await feeRuleRepo().insertAsync(row);
  await auditAsync({
    event: 'AUD-RET-005',
    area: 'RET',
    feature: 'PRD-RET-006',
    entity: 'ReturnFeeRule',
    entityId: saved.id,
    actor: customer?.email ?? 'the system',
    storeId,
    before: existing ?? null,
    after: row,
  });
  return { ok: true, rule: saved, versioned: 'BR-RET-050' };
}

export const feeRulesAsync = ({ storeId = 1, kind = null } = {}) => feeRuleRepo()
  .getAllAsync((r) => Number(r.storeId ?? storeId) === Number(storeId)
    && (kind === null || r.kind === kind));

/** The rule version in force on a date, for a line (BR-RET-050). */
export async function ruleInForceAsync({
  kind, productId = null, vendorId = null, reasonId = null, onDate = null, storeId = 1,
}) {
  const at = new Date(onDate ?? now());
  const categories = productId === null
    ? []
    : await repository('ProductCategory')
      .getAllAsync((m) => Number(m.productId) === Number(productId));
  const rows = (await feeRulesAsync({ storeId, kind }))
    .filter((r) => new Date(r.effectiveFromUtc ?? 0) <= at)
    .filter((r) => (r.vendorId === null || r.vendorId === undefined
      || Number(r.vendorId) === Number(vendorId ?? -1))
      && (r.reasonId === null || r.reasonId === undefined
        || Number(r.reasonId) === Number(reasonId ?? -1))
      && (r.categoryId === null || r.categoryId === undefined
        || categories.some((m) => Number(m.categoryId) === Number(r.categoryId))))
    .map((r) => ({
      rule: r,
      specificity: (r.productId ? 8 : 0) + (r.vendorId ? 4 : 0) + (r.reasonId ? 2 : 0) + (r.categoryId ? 1 : 0),
    }))
    .sort((a, b) => b.specificity - a.specificity
      || new Date(b.rule.effectiveFromUtc ?? 0) - new Date(a.rule.effectiveFromUtc ?? 0));
  return rows[0]?.rule ?? null;
}

const feeOf = (rule, lineAmount) => {
  if (!rule) return 0;
  if (rule.amount !== null && rule.amount !== undefined) return Number(rule.amount);
  return Math.round((Number(lineAmount) * Number(rule.percentage ?? 0)) / 100 * 100) / 100;
};

/** AC-RET-006-02-01: what the shopper is told before submitting. */
export async function estimatedFeesAsync({ lines = [], orderId = null, storeId = 1 }) {
  const perItem = [];
  for (const line of lines) {
    // eslint-disable-next-line no-await-in-loop
    const product = line.productId
      ? await repository('Product').getByIdAsync(Number(line.productId))
      : null;
    // eslint-disable-next-line no-await-in-loop
    const rule = await ruleInForceAsync({
      kind: 'Restocking',
      productId: line.productId ?? null,
      vendorId: product?.vendorId ?? null,
      storeId,
    });
    if (!rule) continue;
    perItem.push({
      orderItemId: line.orderItemId,
      kind: 'Restocking',
      estimate: feeOf(rule, Number(line.unitPrice ?? 0) * Number(line.quantityAvailable ?? 1)),
      ruleId: rule.id,
    });
  }
  return { perItem, orderId, messageKey: perItem.length > 0 ? 'Ret.FeesNotice' : null };
}

/** AC-RET-006-01-01: the fee recorded on a return at inspection time. */
export async function recordRestockingFeeAsync({
  returnRequestId, lineAmount, productId = null, vendorId = null, reasonId = null,
  requestedOnUtc = null, storeId = 1,
}) {
  const rule = await ruleInForceAsync({
    kind: 'Restocking', productId, vendorId, reasonId, onDate: requestedOnUtc, storeId,
  });
  if (!rule) return { ok: true, fee: 0, rule: null };
  const amount = feeOf(rule, lineAmount);
  const saved = await feeRepo().insertAsync({
    returnRequestId: Number(returnRequestId),
    kind: 'Restocking',
    amount,
    ruleId: rule.id,
    ruleVersionFrom: rule.effectiveFromUtc,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true, fee: amount, feeRow: saved, ruleVersionInForce: rule.effectiveFromUtc,
  };
}

/** AC-RET-006-01-02: the delivery fee of a customer-paid or shared shipping model. */
export async function recordDeliveryFeeAsync({
  returnRequestId, model, productId = null, vendorId = null, storeId = 1,
}) {
  if (!['customer-paid', 'shared'].includes(model)) {
    return { ok: true, fee: 0, charged: false, model };
  }
  const rule = await ruleInForceAsync({
    kind: 'ReturnDelivery', productId, vendorId, storeId,
  });
  if (!rule) {
    return {
      ok: true,
      fee: 0,
      charged: false,
      model,
      note: 'no return-delivery fee rule is configured for this store',
    };
  }
  const amount = model === 'shared'
    ? Math.round(feeOf(rule, 0) / 2 * 100) / 100
    : feeOf(rule, 0);
  const saved = await feeRepo().insertAsync({
    returnRequestId: Number(returnRequestId),
    kind: 'ReturnDelivery',
    amount,
    model,
    ruleId: rule.id,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true, fee: amount, feeRow: saved, charged: true, model,
  };
}

export const feesForAsync = (returnRequestId) => feeRepo()
  .getAllAsync((f) => Number(f.returnRequestId) === Number(returnRequestId));

/**
 * AC-RET-006-01-03 and 02-02: the breakdown of a refund - the item amount, each fee and the net,
 * never below zero, with staff alerted where the fees swallow the refund.
 */
export async function refundBreakdownAsync({ returnRequestId, itemAmount, storeId = 1 }) {
  const fees = await feesForAsync(returnRequestId);
  const total = fees.reduce((sum, f) => sum + Number(f.amount ?? 0), 0);
  const net = Math.round(Math.max(0, Number(itemAmount) - total) * 100) / 100;
  const swallowed = total >= Number(itemAmount);
  if (swallowed) {
    await repository('Log').insertAsync({
      level: 'Warning',
      shortMessage: 'The fees of a return are at least as much as the refund',
      fullMessage: `return ${returnRequestId}: item amount ${itemAmount}, fees ${total}; nothing is refunded`,
      feature: 'PRD-RET-006',
      createdOnUtc: now(),
    });
  }
  return {
    itemAmount: Math.round(Number(itemAmount) * 100) / 100,
    fees: fees.map((f) => ({ kind: f.kind, amount: Number(f.amount ?? 0), ruleId: f.ruleId ?? null })),
    feeTotal: Math.round(total * 100) / 100,
    net,
    negativeAmountSent: false,
    staffAlerted: swallowed,
    rule: 'BR-RET-040',
  };
}
