// PRD-SEL-017 seller settlements and payouts.
//
// On hold: WF-ENG and PAY-DIRECT / LIC-01. This is the PRD's Proposed option, labelled
// "Prototype default - decision WF-ENG / PAY-DIRECT pending" wherever it shows.
//
// BR-SEL-012: settlement = the seller's shares of the eligible PAY-010 splits, minus refund
// reversals, minus the SEL-016 fee charges, minus the charges other modules supply through
// IC-SEL-05 (ORD-004 penalties, FIN-001 repayment deductions capped at the lowest of the
// instructed amount, the outstanding balance and the batch net, RET return charges), plus or minus
// adjustments. Service lines count only when Accepted (BR-SVC-041). Splits whose payment was
// assigned to a lender are excluded (BR-PAY-131). Each split and each charge is in exactly one
// batch, and a zero or negative net is carried forward.
// BR-SEL-013: a payout goes only for a released batch, to the Verified default account snapshot
// taken at release, through IC-PAY-01 Payout with idempotency key batch id + attempt.

import { repository } from '../../../core/repository.js';
import { withLockAsync } from '../../../core/locker.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { getSettingAsync } from '../../../core/settings.js';
import { providers } from '../../../core/providers.js';
import { publishAsync } from '../../../core/events.js';
import { eligibleSplitsAsync, setSettlementBatchAsync } from '../../product-pay/services/splits.js';
import { callAsync, payoutConnectors } from '../../product-pay/services/connector.js';
import { feeChargesAsync } from './commissions.js';
import { accountsAsync, ACCOUNT_STATE } from './payout-accounts.js';
import { applicationForVendorAsync } from './applications.js';
import { sendSelEventAsync } from './notifications.js';

const now = () => new Date().toISOString();
const money = (value) => Math.round(Number(value ?? 0) * 100) / 100;
const cycleRepo = () => repository('SettlementCycle');
const batchRepo = () => repository('SettlementBatch');
const lineRepo = () => repository('SettlementLine');
const payoutRepo = () => repository('SellerPayout');
const chargeRepo = () => repository('SellerCharge');
const statementRepo = () => repository('SellerStatement');

export const settlementLockKey = (vendorId) => `sel-settle-${vendorId}`;

/** The hold label every screen of this feature carries (P-1). */
export const SETTLEMENT_HOLD = {
  decision: 'WF-ENG / PAY-DIRECT',
  label: 'Prototype default - decisions WF-ENG and PAY-DIRECT pending',
  note: 'the release approval chain and the direct-payment model are not confirmed; this is the option the PRD proposes',
};

export const BATCH_STATE = {
  Open: 'Open',
  Calculated: 'Calculated',
  CarriedForward: 'CarriedForward',
  PayoutSent: 'PayoutSent',
  Paid: 'Paid',
  Failed: 'Failed',
};

/** SM-SEL-05, as the chapter states it. */
export const SM_SEL_05 = [
  { from: null, trigger: 'cycle opens', to: BATCH_STATE.Open, action: 'splits and charges accumulate' },
  {
    from: BATCH_STATE.Open,
    trigger: 'cycle closes (task)',
    to: `${BATCH_STATE.Calculated} / ${BATCH_STATE.CarriedForward}`,
    action: 'net computed (BR-SEL-012)',
  },
  {
    from: BATCH_STATE.Calculated,
    trigger: 'release',
    guard: 'Marketplace.Core.Settlements.Release; Verified default account',
    to: BATCH_STATE.PayoutSent,
    action: 'IC-PAY-01 Payout; account snapshot; AUD-SEL-008',
  },
  {
    from: BATCH_STATE.PayoutSent,
    trigger: 'provider result',
    to: `${BATCH_STATE.Paid} / ${BATCH_STATE.Failed}`,
    action: 'provider reference or reason stored; seller notified; on Paid: event Seller.SettlementPaid',
  },
  {
    from: BATCH_STATE.Failed, trigger: 'retry', to: BATCH_STATE.PayoutSent, action: 'new attempt number',
  },
];

/** The sources other modules charge a seller from (IC-SEL-05). */
export const CHARGE_SOURCE = {
  RepaymentDeduction: 'RepaymentDeduction',
  Penalty: 'Penalty',
  ReturnShipping: 'ReturnShipping',
  SellerFaultRemedy: 'SellerFaultRemedy',
};

export const FREQUENCY = { Daily: 'Daily', Weekly: 'Weekly' };

/* ============================================== the cycles ========================== */

export const cyclesAsync = ({ storeId = 1 } = {}) => cycleRepo()
  .getAllAsync((c) => Number(c.storeId) === Number(storeId));

/**
 * AC-SEL-017-02-01: a cycle belongs to a seller or to a tier; a change applies from the next
 * period and is audited. The hold period and the eligibility event are settings of the cycle, with
 * no value of their own unless the client sets one.
 */
export async function saveCycleAsync({
  id = null, vendorId = null, tierId = null, frequency = FREQUENCY.Weekly,
  eligibilityEvent = null, holdDays = null, actor = 'finance', storeId = 1,
}) {
  if (!Object.values(FREQUENCY).includes(frequency)) {
    return { ok: false, message: `${frequency} is not a settlement frequency`, frequencies: Object.values(FREQUENCY) };
  }
  if (vendorId === null && tierId === null) {
    return { ok: false, message: 'a cycle belongs to a seller or to a tier' };
  }
  const existing = id ? await cycleRepo().getByIdAsync(Number(id)) : null;
  const row = {
    vendorId: vendorId === null ? null : Number(vendorId),
    tierId: tierId === null ? null : Number(tierId),
    frequency,
    eligibilityEvent,
    holdDays: holdDays === null ? null : Number(holdDays),
    storeId: Number(storeId),
  };
  const saved = existing
    ? await cycleRepo().updateAsync({ ...existing, ...row, changedOnUtc: now() })
    : await cycleRepo().insertAsync({ ...row, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-SEL-005',
    area: 'SEL',
    feature: 'PRD-SEL-017',
    entity: 'SettlementCycle',
    entityId: saved.id,
    actor,
    storeId,
    before: existing
      ? { frequency: existing.frequency, holdDays: existing.holdDays, eligibilityEvent: existing.eligibilityEvent }
      : null,
    after: { frequency: saved.frequency, holdDays: saved.holdDays, eligibilityEvent: saved.eligibilityEvent },
  });
  return {
    ok: true,
    cycle: saved,
    appliesFrom: 'the next period',
    holdDaysStated: saved.holdDays !== null,
    note: saved.holdDays === null
      ? 'the hold period is not stated in source; with no value nothing is held back'
      : null,
  };
}

/** The cycle that governs a seller: its own, else the one of its tier. */
export async function cycleForAsync({ vendorId, storeId = 1 }) {
  const cycles = await cyclesAsync({ storeId });
  const own = cycles.find((c) => Number(c.vendorId) === Number(vendorId));
  if (own) return { ...own, matchedOn: 'the seller' };
  const application = await applicationForVendorAsync(vendorId);
  const byTier = application?.tierId
    ? cycles.find((c) => Number(c.tierId) === Number(application.tierId))
    : null;
  return byTier ? { ...byTier, matchedOn: 'the tier' } : null;
}

/* ============================================== IC-SEL-05 the charges =============== */

/**
 * IC-SEL-05 AddSellerCharge. Idempotent on the source reference: the same charge asked for twice
 * returns the first one, which is what the contract states.
 */
export async function addSellerChargeAsync({
  vendorId, sourceModule, sourceType, sourceReference, amount = null, basis = null,
  share = null, instructedAmount = null, outstandingBalance = null, lenderReference = null,
  orderReference = null, ruleReference = null, returnReference = null, storeId = 1,
}) {
  if (!Object.values(CHARGE_SOURCE).includes(sourceType)) {
    return {
      ok: false,
      message: `${sourceType} is not an IC-SEL-05 source type`,
      sourceTypes: Object.values(CHARGE_SOURCE),
    };
  }
  if (!vendorId) return { ok: false, message: 'a charge belongs to a seller' };
  if (!sourceReference) return { ok: false, message: 'a charge carries its source reference' };
  const existing = await chargeRepo().getOneAsync((c) => String(c.sourceReference) === String(sourceReference)
    && c.sourceType === sourceType);
  if (existing) {
    return {
      ok: true, charge: existing, idempotent: true, note: 'the same charge was already recorded',
    };
  }
  // a repayment deduction may come as an instructed amount rather than a fixed one, and the basis
  // Share comes with a share of the batch net instead; anything else carries its amount
  const instructed = instructedAmount !== null && instructedAmount !== undefined;
  if (amount === null && basis !== 'Share' && !instructed) {
    return {
      ok: false,
      message: 'a charge carries an amount, an instructed amount, or the basis Share with a share',
    };
  }
  const saved = await chargeRepo().insertAsync({
    vendorId: Number(vendorId),
    sourceModule,
    sourceType,
    sourceReference: String(sourceReference),
    amount: amount === null ? null : money(amount),
    basis,
    share: share === null ? null : Number(share),
    instructedAmount: instructedAmount === null ? null : money(instructedAmount),
    outstandingBalance: outstandingBalance === null ? null : money(outstandingBalance),
    lenderReference,
    orderReference,
    ruleReference,
    returnReference,
    settlementBatchId: null,
    deductedAmount: null,
    storeId: Number(storeId),
    createdOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-SEL-008',
    area: 'SEL',
    feature: 'PRD-SEL-017',
    entity: 'SellerCharge',
    entityId: saved.id,
    actor: sourceModule ?? 'system',
    storeId,
    after: {
      vendorId: Number(vendorId), sourceType, sourceReference, amount: saved.amount, basis,
    },
  });
  return { ok: true, charge: saved, contract: 'IC-SEL-05 AddSellerCharge' };
}

export const chargesAsync = ({ vendorId = null, unsettledOnly = false } = {}) => chargeRepo()
  .getAllAsync((c) => (vendorId === null || Number(c.vendorId) === Number(vendorId))
    && (unsettledOnly !== true || c.settlementBatchId === null));

/* ============================================== the calculation ===================== */

/** BR-SVC-041: a service line counts only when its stage is Accepted. SVC owns the stage. */
async function serviceLineStateAsync(split) {
  const asked = providers('IC-SVC-01');
  if (asked.length === 0) {
    return { isServiceLine: false, hostInstalled: false, owner: 'PRD-SVC' };
  }
  for (const provider of asked) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const answer = await provider.fn({
        operation: 'GetServiceStage', orderItemId: split.orderItemId, orderId: split.orderId,
      });
      if (answer?.isServiceLine === true) {
        return {
          isServiceLine: true, stage: answer.stage ?? null, hostInstalled: true, owner: provider.feature,
        };
      }
    } catch { /* the owner answers or it does not */ }
  }
  return { isServiceLine: false, hostInstalled: true };
}

const periodOf = (frequency, at) => {
  const to = new Date(at);
  const from = new Date(to);
  from.setUTCDate(from.getUTCDate() - (frequency === FREQUENCY.Daily ? 1 : 7));
  return { periodFrom: from.toISOString(), periodTo: to.toISOString() };
};

/**
 * AC-SEL-017-01-01 to 01-08: the batch. Everything is read inside the seller's settlement lock,
 * so a split or a charge is in exactly one batch (BR-SEL-012).
 */
export async function calculateBatchAsync({
  vendorId, at = null, actor = 'system', storeId = 1,
}) {
  const when = at ?? now();
  return withLockAsync(settlementLockKey(vendorId), async () => {
    const cycle = await cycleForAsync({ vendorId, storeId });
    const { periodFrom, periodTo } = periodOf(cycle?.frequency ?? FREQUENCY.Weekly, when);
    const eligible = await eligibleSplitsAsync({ vendorId, storeId });
    const lines = [];
    const excluded = [...eligible.withheld.map((w) => ({
      ...w, kind: 'assigned to a lender', rule: 'BR-PAY-131',
    }))];
    const holdDays = cycle?.holdDays ?? null;
    const includedSplitIds = [];
    let net = 0;

    for (const split of eligible.splits) {
      if (holdDays !== null) {
        const releaseAt = Date.parse(split.createdOnUtc) + Number(holdDays) * 86400000;
        if (releaseAt > Date.parse(when)) {
          excluded.push({ splitId: split.id, kind: 'still inside the hold period', holdDays });
          continue;
        }
      }
      // eslint-disable-next-line no-await-in-loop
      const service = await serviceLineStateAsync(split);
      if (service.isServiceLine === true && service.stage !== 'Accepted') {
        excluded.push({
          splitId: split.id, kind: `a service line at stage ${service.stage ?? 'unknown'}`, rule: 'BR-SVC-041',
        });
        continue;
      }
      const share = money(split.sellerShare);
      lines.push({
        kind: 'SellerShare',
        splitId: split.id,
        orderId: split.orderId,
        orderNumber: split.orderNumber,
        orderItemId: split.orderItemId,
        amount: share,
        reversed: money(split.reversedAmount ?? 0),
      });
      net += share;
      includedSplitIds.push(split.id);
    }

    // AC-SEL-017-01-03: a reversal recorded after a split was paid out is an adjustment here
    const paidReversals = await repository('PaymentSplit').getAllAsync(
      (s) => Number(s.vendorId) === Number(vendorId)
        && Number(s.reversedAmount ?? 0) > 0
        && s.settlementBatchId !== null
        && s.reversalSettledInBatchId === undefined,
    );
    for (const split of paidReversals) {
      const amount = -money(split.reversalSellerShare ?? split.reversedAmount);
      lines.push({
        kind: 'RefundReversal',
        splitId: split.id,
        orderId: split.orderId,
        orderNumber: split.orderNumber,
        amount,
        note: `a refund on order ${split.orderNumber} after its settlement`,
      });
      net += amount;
      // eslint-disable-next-line no-await-in-loop
      await repository('PaymentSplit').updateAsync({ ...split, reversalSettledInBatchId: 'pending' });
    }

    // the SEL-016 fee charges
    const fees = await feeChargesAsync({ vendorId, unsettledOnly: true });
    for (const fee of fees) {
      lines.push({
        kind: 'FeeCharge',
        feeChargeId: fee.id,
        amount: -money(fee.amount),
        name: fee.name,
        reference: fee.reference,
      });
      net -= money(fee.amount);
    }

    // the IC-SEL-05 charges of the other modules
    const charges = await chargesAsync({ vendorId, unsettledOnly: true });
    const chargeDeductions = [];
    for (const charge of charges) {
      let deduct;
      if (charge.sourceType === CHARGE_SOURCE.RepaymentDeduction) {
        // BR-FIN-003: the lowest of the instructed amount (or the instructed share of the net),
        // the outstanding balance and what is left of the batch net
        const instructed = charge.basis === 'Share'
          ? money(Math.max(net, 0) * Number(charge.share ?? 0))
          : money(charge.instructedAmount ?? charge.amount ?? 0);
        const caps = [instructed, money(charge.outstandingBalance ?? Infinity), money(Math.max(net, 0))];
        deduct = money(Math.min(...caps.filter((c) => Number.isFinite(c))));
      } else {
        deduct = money(charge.amount ?? 0);
      }
      lines.push({
        kind: charge.sourceType,
        chargeId: charge.id,
        amount: -deduct,
        sourceModule: charge.sourceModule,
        reference: charge.sourceReference,
        orderReference: charge.orderReference ?? null,
        ruleReference: charge.ruleReference ?? null,
        returnReference: charge.returnReference ?? null,
        lenderReference: charge.lenderReference ?? null,
        cappedFrom: charge.sourceType === CHARGE_SOURCE.RepaymentDeduction
          ? {
            instructedAmount: charge.instructedAmount ?? charge.amount ?? null,
            outstandingBalance: charge.outstandingBalance ?? null,
            basis: charge.basis ?? null,
          }
          : null,
      });
      net -= deduct;
      chargeDeductions.push({ chargeId: charge.id, deducted: deduct });
    }

    // the balance carried from the batch before, if any
    const carried = (await batchRepo().getAllAsync((b) => Number(b.vendorId) === Number(vendorId)
      && b.status === BATCH_STATE.CarriedForward
      && b.carriedIntoBatchId === null));
    for (const previous of carried) {
      lines.push({
        kind: 'CarriedForward',
        batchId: previous.id,
        amount: money(previous.net),
        note: `carried from batch ${previous.id}`,
      });
      net += money(previous.net);
    }

    const status = net <= 0 ? BATCH_STATE.CarriedForward : BATCH_STATE.Calculated;
    const batch = await batchRepo().insertAsync({
      vendorId: Number(vendorId),
      periodFrom,
      periodTo,
      net: money(net),
      status,
      frequency: cycle?.frequency ?? FREQUENCY.Weekly,
      cycleMatchedOn: cycle?.matchedOn ?? 'no cycle is configured, so the default weekly period was used',
      releasedBy: null,
      carriedIntoBatchId: null,
      attempts: 0,
      storeId: Number(storeId),
      calculatedOnUtc: now(),
    });
    for (const line of lines) {
      // eslint-disable-next-line no-await-in-loop
      await lineRepo().insertAsync({ ...line, batchId: batch.id, storeId: Number(storeId) });
    }
    // each split and each charge is stamped with this batch, inside the lock
    const stamped = includedSplitIds.length
      ? await setSettlementBatchAsync({
        splitIds: includedSplitIds, batchId: batch.id, actor: 'PRD-SEL-017', storeId,
      })
      : { ok: true, stamped: [] };
    for (const fee of fees) {
      // eslint-disable-next-line no-await-in-loop
      await repository('SellerFeeCharge').updateAsync({ ...fee, settlementBatchId: batch.id });
    }
    for (const deduction of chargeDeductions) {
      // eslint-disable-next-line no-await-in-loop
      const row = await chargeRepo().getByIdAsync(Number(deduction.chargeId));
      // eslint-disable-next-line no-await-in-loop
      await chargeRepo().updateAsync({
        ...row, settlementBatchId: batch.id, deductedAmount: deduction.deducted,
      });
    }
    for (const previous of carried) {
      // eslint-disable-next-line no-await-in-loop
      await batchRepo().updateAsync({ ...previous, carriedIntoBatchId: batch.id });
    }
    for (const split of paidReversals) {
      // eslint-disable-next-line no-await-in-loop
      const row = await repository('PaymentSplit').getByIdAsync(Number(split.id));
      // eslint-disable-next-line no-await-in-loop
      await repository('PaymentSplit').updateAsync({ ...row, reversalSettledInBatchId: batch.id });
    }
    await auditAsync({
      event: 'AUD-SEL-008',
      area: 'SEL',
      feature: 'PRD-SEL-017',
      entity: 'SettlementBatch',
      entityId: batch.id,
      actor,
      storeId,
      after: {
        vendorId: Number(vendorId),
        net: batch.net,
        status: batch.status,
        splits: includedSplitIds.length,
        charges: chargeDeductions.length,
        fees: fees.length,
      },
    });
    return {
      ok: true,
      batch,
      lines,
      excluded,
      splitsIncluded: stamped.stamped.length,
      carriedForward: status === BATCH_STATE.CarriedForward,
      hold: SETTLEMENT_HOLD,
      rule: 'BR-SEL-012',
    };
  });
}

/** AC-SEL-017-02-01: the task closes each seller's batch on its own cycle. */
export async function runSettlementTaskAsync({ at = null, storeId = 1 } = {}) {
  const when = at ?? now();
  const cycles = await cyclesAsync({ storeId });
  const closed = [];
  const vendors = new Set();
  for (const cycle of cycles) {
    if (cycle.vendorId) { vendors.add(Number(cycle.vendorId)); continue; }
    // eslint-disable-next-line no-await-in-loop
    const applications = await repository('SellerApplication')
      .getAllAsync((a) => Number(a.tierId) === Number(cycle.tierId));
    for (const application of applications) vendors.add(Number(application.vendorId));
  }
  for (const vendorId of vendors) {
    // eslint-disable-next-line no-await-in-loop
    const cycle = await cycleForAsync({ vendorId, storeId });
    const due = cycle?.frequency === FREQUENCY.Daily || cycle?.frequency === FREQUENCY.Weekly;
    if (!due) continue;
    // eslint-disable-next-line no-await-in-loop
    const result = await calculateBatchAsync({ vendorId, at: when, storeId });
    if (result.ok === true) {
      closed.push({
        vendorId,
        batchId: result.batch.id,
        frequency: cycle.frequency,
        net: result.batch.net,
        status: result.batch.status,
      });
    }
  }
  return {
    ok: true, at: when, closed, states: SM_SEL_05, hold: SETTLEMENT_HOLD,
  };
}

/* ============================================== the release and the payout ========== */

/**
 * AC-SEL-017-02-02 and 02-03: the release. Without a Verified default account there is no payout
 * and the seller is told (Sel.NoVerifiedPayoutAccount).
 */
export async function releaseBatchAsync({
  batchId, actor = 'finance', storeId = 1, systemName = null, gateways = null, failure = null,
}) {
  const batch = await batchRepo().getByIdAsync(Number(batchId));
  if (!batch) return { ok: false, message: 'no such batch' };
  if (![BATCH_STATE.Calculated, BATCH_STATE.Failed].includes(batch.status)) {
    return {
      ok: false,
      refused: true,
      message: `SM-SEL-05 releases a Calculated batch; this one is ${batch.status}`,
    };
  }
  const accounts = await accountsAsync({ vendorId: batch.vendorId, storeId });
  const account = accounts.find((a) => a.isDefault === true && a.status === ACCOUNT_STATE.Verified) ?? null;
  if (!account) {
    const told = await sendSelEventAsync({
      code: 'Sel.Core.SettlementFailed',
      to: { vendorId: batch.vendorId },
      tokens: { reason: 'no verified payout account' },
      storeId,
      gateways,
    });
    return {
      ok: false,
      refused: true,
      messageKey: 'Sel.NoVerifiedPayoutAccount',
      message: resource('Sel.NoVerifiedPayoutAccount'),
      sellerTold: told?.ok !== false,
      rule: 'BR-SEL-013',
    };
  }
  return withLockAsync(settlementLockKey(batch.vendorId), async () => {
    const attempt = Number(batch.attempts ?? 0) + 1;
    // the snapshot is taken here, under the lock: a change approved later applies to the next one
    const stored = await repository('SellerPayoutAccount').getByIdAsync(Number(account.id));
    const snapshot = {
      accountId: account.id,
      type: account.type,
      provider: account.provider ?? account.bank ?? null,
      accountName: account.accountName,
      accountIdentifier: account.accountIdentifier,
      takenOnUtc: now(),
    };
    const adapter = systemName ?? payoutConnectors()[0]?.systemName ?? null;
    const payout = await payoutRepo().insertAsync({
      batchId: batch.id,
      attempt,
      accountSnapshot: snapshot,
      amount: money(batch.net),
      providerReference: null,
      status: 'Sent',
      systemName: adapter,
      idempotencyKey: `${batch.id}:${attempt}`,
      storeId: Number(storeId),
      sentOnUtc: now(),
    });
    let answer = { ok: false, notSupported: true, message: 'no adapter in the payout registry can pay out' };
    if (adapter) {
      answer = failure
        ? { ok: false, status: 'Failed', reason: failure }
        : await callAsync(adapter, 'Payout', {
          recipient: snapshot.accountName,
          account: { ...snapshot, accountIdentifier: stored?.accountIdentifier ?? snapshot.accountIdentifier },
          amount: money(batch.net),
          idempotencyKey: payout.idempotencyKey,
        });
    }
    const saved = await batchRepo().updateAsync({
      ...batch,
      status: BATCH_STATE.PayoutSent,
      releasedBy: actor,
      releasedOnUtc: now(),
      attempts: attempt,
    });
    await auditAsync({
      event: 'AUD-SEL-008',
      area: 'SEL',
      feature: 'PRD-SEL-017',
      entity: 'SettlementBatch',
      entityId: saved.id,
      actor,
      storeId,
      before: { status: batch.status },
      after: {
        status: saved.status,
        amount: saved.net,
        attempt,
        idempotencyKey: payout.idempotencyKey,
        accountSnapshot: { ...snapshot, accountIdentifier: snapshot.accountIdentifier },
      },
    });
    const result = await recordPayoutResultAsync({
      payoutId: payout.id,
      ok: answer.ok === true && answer.status !== 'Failed',
      providerReference: answer.providerRef ?? answer.providerReference ?? null,
      reason: answer.reason ?? answer.message ?? null,
      notSupported: answer.notSupported === true,
      storeId,
      gateways,
    });
    return {
      ok: true,
      batch: result.batch ?? saved,
      payout: result.payout ?? payout,
      accountSnapshot: snapshot,
      idempotencyKey: payout.idempotencyKey,
      attempt,
      contract: 'IC-PAY-01 Payout',
      providerAnswer: answer.ok === true ? 'accepted' : (answer.reason ?? answer.message ?? null),
      rule: 'BR-SEL-013',
      hold: SETTLEMENT_HOLD,
    };
  });
}

/**
 * AC-SEL-017-02-04 and 02-05: the result. On Paid, and where the batch holds FIN repayment
 * deduction lines, SEL publishes Seller.SettlementPaid (IC-SEL-07); the FIN consumer only
 * enqueues its own report.
 */
export async function recordPayoutResultAsync({
  payoutId, ok, providerReference = null, reason = null, notSupported = false,
  storeId = 1, gateways = null,
}) {
  const payout = await payoutRepo().getByIdAsync(Number(payoutId));
  if (!payout) return { ok: false, message: 'no such payout' };
  const batch = await batchRepo().getByIdAsync(Number(payout.batchId));
  const savedPayout = await payoutRepo().updateAsync({
    ...payout,
    status: ok === true ? 'Succeeded' : 'Failed',
    providerReference,
    reason,
    notSupported,
    settledOnUtc: now(),
  });
  const savedBatch = await batchRepo().updateAsync({
    ...batch,
    status: ok === true ? BATCH_STATE.Paid : BATCH_STATE.Failed,
    paidOnUtc: ok === true ? now() : null,
    failureReason: ok === true ? null : reason,
    providerReference,
  });
  await auditAsync({
    event: 'AUD-SEL-008',
    area: 'SEL',
    feature: 'PRD-SEL-017',
    entity: 'SellerPayout',
    entityId: savedPayout.id,
    actor: 'system',
    storeId,
    before: { status: payout.status },
    after: {
      status: savedPayout.status,
      providerReference,
      reason,
      batchStatus: savedBatch.status,
      accountSnapshot: {
        ...payout.accountSnapshot,
        accountIdentifier: payout.accountSnapshot?.accountIdentifier ?? null,
      },
    },
  });
  const told = await sendSelEventAsync({
    code: ok === true ? 'Sel.Core.SettlementPaid' : 'Sel.Core.SettlementFailed',
    to: { vendorId: batch.vendorId },
    tokens: { amount: String(batch.net), reference: providerReference ?? reason ?? '' },
    storeId,
    gateways,
  });
  let published = null;
  if (ok === true) {
    const lines = await lineRepo().getAllAsync((l) => Number(l.batchId) === Number(batch.id));
    const deductions = lines.filter((l) => l.kind === CHARGE_SOURCE.RepaymentDeduction);
    if (deductions.length > 0) {
      published = await publishAsync('Seller.SettlementPaid', {
        vendorId: batch.vendorId,
        settlementBatchId: batch.id,
        paidOnUtc: savedBatch.paidOnUtc,
        net: savedBatch.net,
        deductionLines: deductions.map((l) => ({
          source: l.sourceModule ?? 'FIN-001',
          reference: l.lenderReference ?? l.reference ?? null,
          amount: Math.abs(Number(l.amount)),
        })),
      });
    }
  }
  return {
    ok: true,
    payout: savedPayout,
    batch: savedBatch,
    sellerTold: told?.ok !== false,
    eventPublished: published !== null,
    contract: published !== null ? 'IC-SEL-07 Seller.SettlementPaid' : null,
    canRetry: savedBatch.status === BATCH_STATE.Failed,
    nextAttempt: savedBatch.status === BATCH_STATE.Failed ? Number(batch.attempts ?? 0) + 1 : null,
  };
}

/* ============================================== the statement ======================= */

/**
 * AC-SEL-017-03-01 and 03-02: the seller's own statement for a calendar month, as a CSV this
 * module writes and a PDF the document module renders through IC-DOC-01. Another seller's
 * statement is refused.
 */
export async function statementAsync({
  vendorId, month, requestedBy = null, storeId = 1,
}) {
  if (requestedBy && requestedBy.vendorId !== undefined && requestedBy.vendorId !== null
    && Number(requestedBy.vendorId) !== Number(vendorId)) {
    return {
      ok: false, denied: true, message: 'a seller may see only its own statement', status: 403,
    };
  }
  const batches = (await batchRepo().getAllAsync((b) => Number(b.vendorId) === Number(vendorId)))
    .filter((b) => String(b.calculatedOnUtc ?? '').slice(0, 7) === String(month));
  const rows = [];
  let earned = 0;
  let commission = 0;
  let commissionTax = 0;
  let fees = 0;
  let refunds = 0;
  let penalties = 0;
  let repayments = 0;
  let otherCharges = 0;
  let adjustments = 0;
  let paidOut = 0;

  for (const batch of batches) {
    // eslint-disable-next-line no-await-in-loop
    const lines = await lineRepo().getAllAsync((l) => Number(l.batchId) === Number(batch.id));
    // eslint-disable-next-line no-await-in-loop
    const payouts = await payoutRepo().getAllAsync((p) => Number(p.batchId) === Number(batch.id));
    for (const line of lines) {
      let split = null;
      if (line.splitId) {
        // eslint-disable-next-line no-await-in-loop
        split = await repository('PaymentSplit').getByIdAsync(Number(line.splitId));
      }
      const row = {
        batchId: batch.id,
        batchStatus: batch.status,
        payoutReference: payouts.find((p) => p.status === 'Succeeded')?.providerReference ?? null,
        kind: line.kind,
        orderNumber: line.orderNumber ?? split?.orderNumber ?? null,
        orderItemId: line.orderItemId ?? null,
        earned: line.kind === 'SellerShare' ? money(line.amount) : 0,
        commission: split ? money(split.platformCommission) : 0,
        commissionTax: split ? money(split.commissionTax) : 0,
        fees: line.kind === 'FeeCharge' ? money(Math.abs(line.amount)) : (split ? money(split.logisticsFee) : 0),
        refunds: line.kind === 'RefundReversal' ? money(Math.abs(line.amount)) : money(line.reversed ?? 0),
        penalties: line.kind === CHARGE_SOURCE.Penalty ? money(Math.abs(line.amount)) : 0,
        repaymentDeduction: line.kind === CHARGE_SOURCE.RepaymentDeduction ? money(Math.abs(line.amount)) : 0,
        lenderReference: line.lenderReference ?? null,
        otherCharges: [CHARGE_SOURCE.ReturnShipping, CHARGE_SOURCE.SellerFaultRemedy].includes(line.kind)
          ? money(Math.abs(line.amount)) : 0,
        adjustments: line.kind === 'CarriedForward' ? money(line.amount) : 0,
        reference: line.reference ?? line.orderReference ?? line.returnReference ?? line.ruleReference ?? null,
      };
      earned += row.earned;
      commission += row.commission;
      commissionTax += row.commissionTax;
      fees += row.fees;
      refunds += row.refunds;
      penalties += row.penalties;
      repayments += row.repaymentDeduction;
      otherCharges += row.otherCharges;
      adjustments += row.adjustments;
      rows.push(row);
    }
    paidOut += batch.status === BATCH_STATE.Paid ? money(batch.net) : 0;
  }

  const header = [
    'batch', 'payout reference', 'kind', 'order', 'earned', 'commission', 'tax on commission',
    'fees', 'refunds', 'penalties', 'repayment deduction', 'lender reference', 'other charges',
    'adjustments',
  ];
  const csv = [header.join(',')].concat(rows.map((r) => [
    r.batchId, r.payoutReference ?? '', r.kind, r.orderNumber ?? '', r.earned, r.commission,
    r.commissionTax, r.fees, r.refunds, r.penalties, r.repaymentDeduction, r.lenderReference ?? '',
    r.otherCharges, r.adjustments,
  ].join(','))).join('\n');

  // the PDF belongs to DOC-001 (IC-DOC-01); where it is not installed the CSV stands alone
  const renderers = providers('IC-DOC-01');
  let pdf = {
    rendered: false,
    owner: 'PRD-DOC-001',
    note: renderers.length === 0
      ? 'PRD-DOC-001 renders the PDF through IC-DOC-01 and is not installed'
      : null,
  };
  for (const renderer of renderers) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const answer = await renderer.fn({
        documentType: 'SellerStatement',
        vendorId,
        month,
        lines: rows,
        tokens: { '%Statement.Month%': month },
        storeId,
      });
      if (answer?.ok !== false) {
        pdf = {
          rendered: true,
          owner: renderer.feature,
          documentRecordId: answer?.documentRecordId ?? null,
          downloadId: answer?.downloadId ?? null,
        };
        break;
      }
      pdf = { rendered: false, owner: renderer.feature, note: answer?.message ?? 'the renderer refused' };
    } catch { /* the renderer answers or it does not */ }
  }

  const download = await repository('Download').insertAsync({
    downloadGuid: `statement-${vendorId}-${month}`,
    contentType: 'text/csv',
    filename: `statement-${month}.csv`,
    extension: '.csv',
    bytes: Buffer.byteLength(csv, 'utf8'),
    isNew: false,
    createdOnUtc: now(),
  });
  const statement = await statementRepo().insertAsync({
    vendorId: Number(vendorId),
    month: String(month),
    downloadId: download.id,
    rows: rows.length,
    storeId: Number(storeId),
    createdOnUtc: now(),
  });

  const closingBalance = money(earned - fees - refunds - penalties - repayments - otherCharges
    + adjustments - paidOut);
  return {
    ok: true,
    month: String(month),
    vendorId: Number(vendorId),
    rows,
    totals: {
      earned: money(earned),
      commission: money(commission),
      commissionTax: money(commissionTax),
      fees: money(fees),
      refunds: money(refunds),
      penalties: money(penalties),
      repaymentDeductions: money(repayments),
      otherCharges: money(otherCharges),
      adjustments: money(adjustments),
      paidOut: money(paidOut),
      closingBalance,
    },
    csv,
    downloadId: download.id,
    statement,
    pdf,
    taxOwner: 'PRD-PAY-021',
    hold: SETTLEMENT_HOLD,
  };
}

export const batchesAsync = ({ vendorId = null, storeId = 1 } = {}) => batchRepo()
  .getAllAsync((b) => (vendorId === null || Number(b.vendorId) === Number(vendorId))
    && Number(b.storeId) === Number(storeId));

/** The admin and seller screens of this feature. */
export async function settlementViewAsync({ vendorId = null, storeId = 1 } = {}) {
  const batches = await batchesAsync({ vendorId, storeId });
  const withLines = [];
  for (const batch of batches.sort((a, b) => String(b.calculatedOnUtc).localeCompare(String(a.calculatedOnUtc)))) {
    // eslint-disable-next-line no-await-in-loop
    const lines = await lineRepo().getAllAsync((l) => Number(l.batchId) === Number(batch.id));
    // eslint-disable-next-line no-await-in-loop
    const payouts = await payoutRepo().getAllAsync((p) => Number(p.batchId) === Number(batch.id));
    const vendor = await repository('Vendor').getByIdAsync(Number(batch.vendorId));
    withLines.push({
      ...batch,
      vendorName: vendor?.name ?? null,
      lines,
      payouts: payouts.map((p) => ({
        ...p,
        accountSnapshot: p.accountSnapshot
          ? { ...p.accountSnapshot, accountIdentifier: p.accountSnapshot.accountIdentifier }
          : null,
      })),
    });
  }
  return {
    ok: true,
    batches: withLines,
    cycles: await cyclesAsync({ storeId }),
    charges: await chargesAsync({ vendorId }),
    frequencies: Object.values(FREQUENCY),
    chargeSources: Object.values(CHARGE_SOURCE),
    states: SM_SEL_05,
    payoutAdapters: payoutConnectors().map((c) => c.systemName),
    hold: SETTLEMENT_HOLD,
    rule: 'BR-SEL-012',
  };
}
