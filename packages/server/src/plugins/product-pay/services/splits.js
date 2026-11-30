// PAY-010 split payments: one customer payment divided into the seller's share, the delivery fee
// and the client's commission, per order line.
//
// The amounts are not PAY's to invent: the commission and fee rules live in SEL-016 and PAY asks
// for the versions in force when the order was placed (IC-SEL-02 GetRulesInForce, BR-PAY-050,
// BR-PAY-070). Where SEL answers with no rule for a line, PAY writes no split for it and raises a
// reconciliation exception for finance instead of guessing (AC-PAY-010-01-06) - the payment
// itself is never affected.
//
// SEL-017 settles the splits: it reads them through GetEligibleSplits and stamps SettlementBatchId
// inside its own lock, so each split belongs to one batch only (BR-PAY-053).

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { providers } from '../../../core/providers.js';
import { publishAsync } from '../../../core/events.js';
import { connectorFor } from './connector.js';
import { attemptsForOrderAsync } from './transactions.js';
import { DIRECT_SYSTEM_NAME, directPaymentOrderAsync } from './direct-payment.js';

const splitRepo = () => repository('PaymentSplit');

const money = (value) => Number(Number(value ?? 0).toFixed(2));

/** The parts of a split, in the order BR-PAY-050 names them. */
export const SPLIT_PARTS = ['sellerShare', 'logisticsFee', 'platformCommission', 'commissionTax'];

/**
 * IC-SEL-02 GetRulesInForce: the commission and fee rule versions that applied when the order was
 * placed. SEL-016 owns them; PAY only asks, and takes no decision of its own when nobody answers.
 */
export async function rulesInForceAsync({
  orderItem, order, placedOnUtc = null, storeId = 1,
}) {
  const asked = providers('IC-SEL-02');
  for (const provider of asked) {
    if (typeof provider.fn !== 'function') continue;
    const answer = await provider.fn({
      operation: 'GetRulesInForce',
      orderId: order?.id ?? null,
      orderItemId: orderItem?.id ?? null,
      productId: orderItem?.productId ?? null,
      vendorId: orderItem?.vendorId ?? order?.vendorId ?? null,
      amount: money(orderItem?.subtotal ?? 0),
      at: placedOnUtc ?? order?.placedOnUtc ?? null,
      storeId,
    });
    if (answer && (answer.rule || answer.rules)) {
      return {
        ok: true,
        rule: answer.rule ?? answer.rules,
        ruleVersionIds: answer.ruleVersionIds ?? answer.rule?.versionIds ?? [],
        answeredBy: provider.feature,
      };
    }
  }
  return {
    ok: false,
    asked: asked.length,
    reason: asked.length
      ? 'SEL-016 returned no commission or fee rule for this line'
      : 'no module answers IC-SEL-02 GetRulesInForce (SEL-016 is not installed in this wave)',
  };
}

/**
 * AC-PAY-010-01-01: split records per line, each with the rule version applied.
 * AC-PAY-010-01-02: the split goes to the provider where the rail offers a split API, otherwise it
 * is recorded for SEL-017 to pay out.
 * AC-PAY-010-01-04: an order paid directly to the seller gets no split at all (BR-PAY-150).
 */
export async function createSplitsForOrderAsync({
  orderId = null, orderNumber = null, actor = 'system', storeId = 1,
}) {
  const order = orderId
    ? await repository('Order').getByIdAsync(Number(orderId))
    : await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };

  const direct = await directPaymentOrderAsync(order);
  if (direct.direct) {
    return {
      ok: true,
      splits: [],
      directPayment: true,
      commissionThrough: 'PRD-SEL-025 commission invoicing to sellers',
      rule: 'BR-PAY-150',
      note: 'the buyer paid the seller directly, so there is no money of the client to split',
    };
  }

  const items = await repository('OrderItem').getAllAsync((i) => Number(i.orderId) === Number(order.id));
  const lineTotal = items.reduce((sum, i) => sum + Number(i.subtotal ?? 0), 0);
  const written = [];
  const exceptions = [];

  for (const item of items) {
    const existing = await splitRepo().getOneAsync((s) => Number(s.orderItemId) === Number(item.id));
    if (existing) { written.push(existing); continue; }

    const rules = await rulesInForceAsync({
      orderItem: item, order, placedOnUtc: order.placedOnUtc, storeId,
    });
    if (!rules.ok) {
      // AC-PAY-010-01-06: no rule, no split, an exception for finance - and the payment stands
      const line = await repository('ReconciliationLine').insertAsync({
        runId: null,
        providerRef: null,
        orderId: order.id,
        orderNumber: order.orderNumber,
        orderItemId: item.id,
        amount: money(item.subtotal),
        class: 'Unmatched - platform only',
        kind: 'split-without-rule',
        resolutionNote: null,
        feature: 'PRD-PAY-010',
        note: rules.reason,
        createdOnUtc: new Date().toISOString(),
      });
      exceptions.push({ orderItemId: item.id, reconciliationLineId: line.id, reason: rules.reason });
      await publishAsync('Reconciliation.ExceptionRaised', {
        orderId: order.id, orderItemId: item.id, kind: 'split-without-rule', feature: 'PRD-PAY-010',
      });
      continue;
    }

    const paid = money(item.subtotal);
    const rule = rules.rule ?? {};
    const commissionRate = Number(rule.commissionRate ?? 0);
    // the delivery fee of the order, shared between the lines by what each line was worth, unless
    // the rule states the logistics fee for the line itself
    const logisticsFee = rule.logisticsFee !== undefined && rule.logisticsFee !== null
      ? money(rule.logisticsFee)
      : money(lineTotal > 0 ? Number(order.deliveryFee ?? 0) * (paid / lineTotal) : 0);
    const commissionBeforeTax = money(paid * commissionRate);
    const commissionTax = money(commissionBeforeTax * Number(rule.commissionTaxRate ?? 0));
    // BR-PAY-050 and BR-PAY-052: the parts sum to the line amount, and the rounding remainder
    // goes to the platform commission line
    const sellerShare = money(paid - logisticsFee - commissionBeforeTax - commissionTax);
    const platformCommission = money(paid - sellerShare - logisticsFee - commissionTax);

    const row = await splitRepo().insertAsync({
      orderId: order.id,
      orderNumber: order.orderNumber,
      orderItemId: item.id,
      vendorId: item.vendorId ?? order.vendorId ?? null,
      currencyCode: order.currency ?? null,
      lineAmount: paid,
      sellerShare,
      logisticsFee,
      platformCommission,
      commissionTax,
      ruleVersionIds: rules.ruleVersionIds,
      ruleSource: rules.answeredBy,
      settlementBatchId: null,
      reversedAmount: 0,
      storeId: Number(storeId),
      createdOnUtc: new Date().toISOString(),
    });
    written.push(row);
  }

  // AC-PAY-010-01-02: where the rail takes the split itself, it is passed to the provider
  const attempts = await attemptsForOrderAsync(order);
  const transaction = attempts[0] ?? null;
  const { mockRegistry } = await import('@product/mocks');
  const adapter = transaction ? mockRegistry[transaction.methodSystemName] ?? null : null;
  const connector = transaction ? connectorFor(transaction.methodSystemName) : null;
  let passedToProvider = false;
  let providerReference = null;
  if (written.length && adapter?.supportsSplit === true && typeof adapter.submitSplitAsync === 'function') {
    const answer = await adapter.submitSplitAsync({
      providerReference: transaction.providerRef,
      parts: written.map((s) => ({
        vendorId: s.vendorId,
        sellerShare: s.sellerShare,
        logisticsFee: s.logisticsFee,
        platformCommission: s.platformCommission,
        commissionTax: s.commissionTax,
      })),
    });
    passedToProvider = answer?.accepted !== false;
    providerReference = answer?.providerReference ?? null;
    for (const row of written) {
      await splitRepo().updateAsync({ ...row, providerSplitReference: providerReference });
    }
  }

  if (written.length) {
    await auditAsync({
      event: 'AUD-PAY-001',
      area: 'PAY',
      feature: 'PRD-PAY-010',
      entity: 'PaymentSplit',
      entityId: written[0].id,
      actor,
      storeId,
      after: {
        orderNumber: order.orderNumber,
        lines: written.length,
        passedToProvider,
        ruleVersionIds: written[0].ruleVersionIds,
      },
      note: passedToProvider
        ? 'the split was passed to the provider'
        : 'the split is recorded for payout by SEL-017',
    });
  }

  return {
    ok: true,
    splits: written,
    exceptions,
    passedToProvider,
    providerReference,
    settledBy: passedToProvider ? 'the payment provider' : 'PRD-SEL-017 seller settlements and payouts',
    providerSplitApi: adapter?.supportsSplit === true,
    connector: connector?.systemName ?? null,
    rule: 'BR-PAY-050',
  };
}

/**
 * AC-PAY-010-01-03: when a refund completes, the split amounts are reversed in proportion to the
 * refunded share of the line, with the rounding remainder on the commission (BR-PAY-051,
 * BR-PAY-052). PAY-016 calculates the proportions; this applies them to the split rows.
 */
export async function reverseSplitsAsync({
  orderId, adjustments = [], actor = 'system', storeId = 1,
}) {
  const applied = [];
  for (const adjustment of adjustments) {
    const split = adjustment.splitId
      ? await splitRepo().getByIdAsync(Number(adjustment.splitId))
      : await splitRepo().getOneAsync((s) => Number(s.orderItemId) === Number(adjustment.orderItemId));
    if (!split) continue;
    const sellerShare = money(Number(split.sellerShare ?? 0) - Number(adjustment.sellerShare ?? 0));
    const logisticsFee = money(Number(split.logisticsFee ?? 0) - Number(adjustment.logisticsFee ?? 0));
    const commissionTax = money(Number(split.commissionTax ?? 0) - Number(adjustment.commissionTax ?? 0));
    const reversedAmount = money(Number(split.reversedAmount ?? 0) + Number(adjustment.refunded ?? adjustment.amount ?? 0));
    const lineAfter = money(Number(split.lineAmount ?? 0) - reversedAmount);
    // the remainder stays on the commission line, so the parts still sum to what is left
    const platformCommission = money(lineAfter - sellerShare - logisticsFee - commissionTax);
    const saved = await splitRepo().updateAsync({
      ...split,
      sellerShare,
      logisticsFee,
      commissionTax,
      platformCommission,
      reversedAmount,
      lineAmountAfterRefunds: lineAfter,
    });
    applied.push(saved);
    await auditAsync({
      event: 'AUD-PAY-001',
      area: 'PAY',
      feature: 'PRD-PAY-010',
      entity: 'PaymentSplit',
      entityId: saved.id,
      actor,
      storeId,
      before: {
        sellerShare: split.sellerShare,
        logisticsFee: split.logisticsFee,
        platformCommission: split.platformCommission,
        commissionTax: split.commissionTax,
      },
      after: {
        sellerShare, logisticsFee, platformCommission, commissionTax, reversedAmount,
      },
      note: 'the split was adjusted for a refund in proportion to the refunded share (BR-PAY-051)',
    });
  }
  return { ok: true, splits: applied, rule: 'BR-PAY-051 / BR-PAY-052' };
}

/**
 * IC-SEL-02 GetEligibleSplits (PAY side): the splits SEL-017 may settle. A split already in a
 * batch is never returned again (BR-PAY-053), and a split whose invoice was assigned to a lender
 * is never returned at all (BR-PAY-131, PAY-033).
 */
export async function eligibleSplitsAsync({ vendorId = null, storeId = null } = {}) {
  const rows = await splitRepo().getAllAsync((s) => (s.settlementBatchId === null || s.settlementBatchId === undefined));
  const eligible = [];
  const withheld = [];
  for (const split of rows) {
    if (vendorId !== null && Number(split.vendorId) !== Number(vendorId)) continue;
    if (storeId !== null && Number(split.storeId) !== Number(storeId)) continue;
    const assigned = await assignedToLenderAsync(split);
    if (assigned.assigned) {
      withheld.push({ splitId: split.id, reason: assigned.reason, rule: 'BR-PAY-131' });
      continue;
    }
    eligible.push(split);
  }
  return {
    ok: true,
    splits: eligible,
    withheld,
    contract: 'IC-SEL-02 GetEligibleSplits',
    rule: 'BR-PAY-053',
  };
}

/**
 * BR-PAY-131: the splits of an invoice whose receivable was assigned to a lender are not SEL's to
 * settle. The receivable is PAY-033's record, so this is a read of it.
 */
async function assignedToLenderAsync(split) {
  const receivables = await repository('Receivable')
    .getAllAsync((r) => r.status === 'Assigned' && Number(r.orderId) === Number(split.orderId))
    .catch(() => []);
  if (!receivables.length) return { assigned: false };
  return {
    assigned: true,
    reason: `receivable ${receivables[0].id} of this invoice is assigned to ${receivables[0].payeeName ?? 'a lender'}`,
  };
}

/** SEL-017 stamps the batch inside its own settlement lock; PAY only records what it was told. */
export async function setSettlementBatchAsync({
  splitIds = [], batchId, actor = 'PRD-SEL-017', storeId = 1,
}) {
  const stamped = [];
  const refused = [];
  for (const id of splitIds) {
    const split = await splitRepo().getByIdAsync(Number(id));
    if (!split) { refused.push({ splitId: id, reason: 'no such split' }); continue; }
    if (split.settlementBatchId !== null && split.settlementBatchId !== undefined) {
      refused.push({
        splitId: id,
        reason: `the split is already in batch ${split.settlementBatchId}`,
        rule: 'BR-PAY-053',
      });
      continue;
    }
    stamped.push(await splitRepo().updateAsync({ ...split, settlementBatchId: Number(batchId) }));
  }
  if (stamped.length) {
    await auditAsync({
      event: 'AUD-PAY-001',
      area: 'PAY',
      feature: 'PRD-PAY-010',
      entity: 'PaymentSplit',
      entityId: stamped[0].id,
      actor,
      storeId,
      after: { settlementBatchId: batchId, splits: stamped.length },
      note: 'SEL-017 included these splits in a settlement batch',
    });
  }
  return {
    ok: refused.length === 0, stamped, refused, rule: 'BR-PAY-053',
  };
}

/** What the seller portal and the admin order page show for one order (section 11.1). */
export async function splitsForOrderAsync({ orderNumber = null, orderId = null, vendorId = null }) {
  const order = orderId
    ? await repository('Order').getByIdAsync(Number(orderId))
    : await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  if (vendorId !== null && Number(order.vendorId) !== Number(vendorId)) {
    return { ok: false, message: 'this order belongs to another seller' };
  }
  const splits = await splitRepo().getAllAsync((s) => Number(s.orderId) === Number(order.id));
  const items = await repository('OrderItem').getAllAsync((i) => Number(i.orderId) === Number(order.id));
  const direct = await directPaymentOrderAsync(order);
  const exceptions = await repository('ReconciliationLine')
    .getAllAsync((l) => l.kind === 'split-without-rule' && Number(l.orderId) === Number(order.id));
  const total = (field) => money(splits.reduce((sum, s) => sum + Number(s[field] ?? 0), 0));
  return {
    ok: true,
    orderNumber: order.orderNumber,
    currency: order.currency ?? null,
    splits: splits.map((s) => ({
      ...s,
      product: items.find((i) => Number(i.id) === Number(s.orderItemId))?.productName ?? null,
    })),
    totals: {
      sellerShare: total('sellerShare'),
      logisticsFee: total('logisticsFee'),
      platformCommission: total('platformCommission'),
      commissionTax: total('commissionTax'),
    },
    directPayment: direct.direct,
    commissionThrough: direct.direct ? 'PRD-SEL-025 commission invoicing to sellers' : null,
    exceptions: exceptions.map((e) => ({ orderItemId: e.orderItemId, reason: e.note })),
    settlementOwner: 'PRD-SEL-017 (it sets SettlementBatchId inside its own lock)',
  };
}

/* the orders an OrderPaidEvent consumer enqueued; the task writes the splits (consumers only
   notify or enqueue - L1 section 6.2 principle 8) */
const splitQueue = [];

export async function enqueueSplitAsync({ orderId, orderNumber = null }) {
  splitQueue.push({ orderId: Number(orderId), orderNumber, enqueuedOnUtc: new Date().toISOString() });
  return { ok: true, queued: splitQueue.length };
}

export const splitQueueState = () => splitQueue.map((job) => ({ ...job }));

/** The scheduled pass that drains the queue (AC-PAY-010-01-01). */
export async function runSplitTaskAsync({ actor = 'system', storeId = 1 } = {}) {
  const handled = [];
  while (splitQueue.length) {
    const job = splitQueue.shift();
    const result = await createSplitsForOrderAsync({ orderId: job.orderId, actor, storeId });
    handled.push({
      ...job,
      splits: result.splits?.length ?? 0,
      exceptions: result.exceptions?.length ?? 0,
      directPayment: result.directPayment === true,
    });
  }
  return { ok: true, handled };
}

export const splitSystemNames = () => ({ directPayment: DIRECT_SYSTEM_NAME });
