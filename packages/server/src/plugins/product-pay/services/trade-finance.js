// PAY-006 letters of credit and PAY-007 escrow with staged release: the two instruments a
// business buyer uses when neither side will simply trust the other.
//
// PAY-006 (SM-PAY-03): the buyer pays against a letter of credit from their bank. The order is
// placed Pending, an LC record is opened, and nothing ships until finance has seen the
// instrument. The shipment block is NOT a PAY override: BR-PAY-030 is explicit that ORD-010 owns
// the only IShipmentService.InsertShipmentAsync override and PAY-006 is one guard provider
// (IC-ORD-11) called by that host - so a withdrawn instrument stops the goods wherever the
// shipment is created from, and PAY registers no filter of its own.
//
// PAY-007 (SM-PAY-04) is held by PAY-DIRECT / LIC-01: the money sits with a bank or PSP escrow
// account, the order is Authorized, and each stage is released when the goods move. Event
// consumers only enqueue; the release itself runs in the scheduled task or through IC-PAY-06, and
// both take 'pay-order-{OrderId}' and ask RET whether a dispute is open before any money moves
// (BR-PAY-031).

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { withLockAsync } from '../../../core/locker.js';
import { providers } from '../../../core/providers.js';
import { payOrderLockKey, markOrderAsPaidAsync, markAsAuthorizedAsync } from '../../product-chk/services/order-processing.js';
import { registerShipmentGuard } from '../../product-ord/services/shipment-guard.js';
import { sendPayEventAsync } from './receipts.js';
import { TX, transitionAsync, attemptsForOrderAsync } from './transactions.js';

const lcRepo = () => repository('LetterOfCredit');
const agreementRepo = () => repository('EscrowAgreement');
const stageRepo = () => repository('EscrowStage');

const money = (value) => Number(Number(value ?? 0).toFixed(2));

/** The two instruments are offered only to a bulk buyer; the decision carries the hold. */
export const LC_SYSTEM_NAME = 'Payments.LetterOfCredit';
export const ESCROW_SYSTEM_NAME = 'Payments.Escrow';

export const ESCROW_HOLD = {
  decision: 'PAY-DIRECT / LIC-01',
  label: 'Prototype default - decision PAY-DIRECT / LIC-01 pending',
  note: 'the escrow account is a mock bank account; the release instruction is recorded, no money moves',
};

/** SM-PAY-03. */
export const LC_STATE = {
  Received: 'Received', Verified: 'Verified', Rejected: 'Rejected', Expired: 'Expired',
};

export const SM_PAY_03 = [
  { from: null, trigger: 'order placed against a letter of credit', to: LC_STATE.Received, action: 'LC record opened with the instrument fields' },
  { from: LC_STATE.Received, trigger: 'verification recorded', guard: 'Payments.Core.TradeFinance.CreateEditDelete', to: LC_STATE.Verified, action: 'shipment allowed' },
  { from: LC_STATE.Received, trigger: 'rejected', to: LC_STATE.Rejected, action: 'buyer and export staff notified' },
  { from: LC_STATE.Received, trigger: 'expiry date passed', to: LC_STATE.Expired, action: 'buyer and export staff notified' },
];

/** SM-PAY-04. */
export const STAGE_STATE = {
  Pending: 'Pending', Releasing: 'Releasing', Released: 'Released',
};

export const SM_PAY_04 = [
  { from: STAGE_STATE.Pending, trigger: 'trigger event (sent / delivered / accepted)', guard: 'no open dispute', to: STAGE_STATE.Releasing, action: 'release job enqueued' },
  { from: STAGE_STATE.Releasing, trigger: 'provider confirms', to: STAGE_STATE.Released, action: 'after the final stage: MarkOrderAsPaidAsync' },
  { from: STAGE_STATE.Releasing, trigger: 'provider error', to: STAGE_STATE.Pending, action: 'finance alerted; retry' },
];

/** The release triggers of SM-PAY-04, in the order the goods move. */
export const STAGE_TRIGGER = { Sent: 'Sent', Delivered: 'Delivered', Accepted: 'Accepted' };

/* ============================== who may be offered the instruments ==================== */

/**
 * AC-PAY-006-03-01: letter of credit and escrow are offered only to a bulk buyer. What makes a
 * buyer a bulk buyer is Not stated in source (KG-08), so the role is a client value with no
 * default: with no role configured the instruments are offered to nobody.
 */
export async function bulkBuyerRoleAsync(storeId = 1) {
  const role = await getSettingAsync('pay.bulkbuyer.role', storeId, null);
  return {
    role: role ?? null,
    key: 'pay.bulkbuyer.role',
    notStatedInSource: role === null,
    gap: 'KG-08',
  };
}

export async function isBulkBuyerAsync({ customer = null, storeId = 1 }) {
  const { role, notStatedInSource } = await bulkBuyerRoleAsync(storeId);
  if (role === null) return { ok: false, reason: 'no bulk-buyer role is configured for this client', notStatedInSource };
  const roles = customer?.roles ?? [];
  return {
    ok: roles.includes(role),
    role,
    customerRoles: roles,
    notStatedInSource,
  };
}

/**
 * The PAY-001 availability hook for both instruments (AC-PAY-006-03-01): a method the buyer's
 * role may not use is not listed at all. It is registered for the two trade-finance rails only.
 */
export async function tradeFinanceAvailabilityAsync({ systemName, customer = null, storeId = 1 }) {
  if (systemName !== LC_SYSTEM_NAME && systemName !== ESCROW_SYSTEM_NAME) {
    return { available: true };
  }
  const bulk = await isBulkBuyerAsync({ customer, storeId });
  if (bulk.ok) return { available: true };
  return {
    available: false,
    reason: 'not-a-bulk-buyer',
    explanation: bulk.role
      ? `This way of paying is offered only to buyers in the ${bulk.role} role.`
      : 'No bulk-buyer role is configured for this client, so trade-finance instruments are offered to nobody.',
    citation: bulk.role
      ? `AC-PAY-006-03-01 (role ${bulk.role}; the definition of a bulk buyer is Not stated in source, KG-08)`
      : 'AC-PAY-006-03-01 (pay.bulkbuyer.role is not set; KG-08)',
    role: bulk.role ?? null,
  };
}

/* ============================== PAY-006: the letter of credit ========================= */

/**
 * AC-PAY-006-01-01: the order is created Pending and an LC record is opened with the instrument
 * fields of the data model. The fields themselves are Proposed in the PRD (KTDA to confirm), so
 * what the buyer does not give is stored as null rather than guessed.
 */
export async function openLetterOfCreditAsync({
  orderId, orderNumber = null, issuingBank = null, lcNumber = null, amount = null,
  currencyCode = null, expiryDate = null, documents = [], actor = 'system', storeId = 1,
}) {
  const order = orderId
    ? await repository('Order').getByIdAsync(Number(orderId))
    : await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  const existing = await lcRepo().getOneAsync((l) => Number(l.orderId) === Number(order.id));
  if (existing) return { ok: true, letterOfCredit: existing, alreadyOpen: true };
  const row = await lcRepo().insertAsync({
    orderId: order.id,
    orderNumber: order.orderNumber,
    issuingBank,
    lcNumber,
    amount: amount === null ? money(order.total) : money(amount),
    currencyCode: currencyCode ?? order.currency ?? null,
    expiryDate,
    documents,
    status: LC_STATE.Received,
    verifiedBy: null,
    verifiedOnUtc: null,
    storeId: Number(storeId),
    fieldsProposed: 'the LC fields are Proposed in the PRD data model; KTDA to confirm',
    createdOnUtc: new Date().toISOString(),
  });
  await auditAsync({
    event: 'AUD-PAY-006',
    area: 'PAY',
    feature: 'PRD-PAY-006',
    entity: 'LetterOfCredit',
    entityId: row.id,
    actor,
    actorRole: 'Finance',
    after: { status: row.status, lcNumber, issuingBank },
  });
  return {
    ok: true,
    letterOfCredit: row,
    orderPaymentStatus: order.paymentStatus,
    shipmentBlocked: true,
    rule: 'BR-PAY-030',
  };
}

/**
 * AC-PAY-006-02-01 and AC-PAY-006-02-03: finance records what the bank said. Verified releases
 * the shipment block; Rejected or Expired tells the buyer and export staff and leaves the order
 * unpaid.
 */
export async function recordLcDecisionAsync({
  letterOfCreditId = null, orderNumber = null, decision, note = null, documents = null,
  actor = 'finance', storeId = 1, gateways = null,
}) {
  const row = letterOfCreditId
    ? await lcRepo().getByIdAsync(Number(letterOfCreditId))
    : await lcRepo().getOneAsync((l) => l.orderNumber === orderNumber);
  if (!row) return { ok: false, message: 'no letter of credit for that order' };
  const allowed = SM_PAY_03.filter((t) => t.from === row.status).map((t) => t.to);
  const to = { verify: LC_STATE.Verified, reject: LC_STATE.Rejected, expire: LC_STATE.Expired }[decision]
    ?? decision;
  if (!allowed.includes(to)) {
    return {
      ok: false,
      message: `SM-PAY-03 does not allow ${row.status} -> ${to}`,
      allowed,
    };
  }
  const saved = await lcRepo().updateAsync({
    ...row,
    status: to,
    documents: documents ?? row.documents,
    verifiedBy: to === LC_STATE.Verified ? actor : row.verifiedBy,
    verifiedOnUtc: to === LC_STATE.Verified ? new Date().toISOString() : row.verifiedOnUtc,
    decisionNote: note,
  });
  await auditAsync({
    event: 'AUD-PAY-006',
    area: 'PAY',
    feature: 'PRD-PAY-006',
    entity: 'LetterOfCredit',
    entityId: saved.id,
    actor,
    actorRole: 'Finance',
    reason: note,
    before: { status: row.status },
    after: { status: saved.status, verifier: saved.verifiedBy, documents: saved.documents },
  });

  const order = await repository('Order').getByIdAsync(Number(saved.orderId));
  const notified = [];
  if (to === LC_STATE.Rejected || to === LC_STATE.Expired) {
    // the buyer and export staff hear it through TRK-005; PAY sends nothing itself (BR-PAY-160)
    const sent = await sendPayEventAsync({
      code: 'Pay.LcRejected',
      to: order?.customerEmail ?? null,
      tokens: { order: saved.orderNumber },
      storeId,
      gateways,
    });
    notified.push({ recipient: 'buyer', code: 'Pay.LcRejected', sent: sent?.ok !== false });
    const exportStaff = await sendPayEventAsync({
      code: 'Pay.LcRejected',
      tokens: { order: saved.orderNumber },
      storeId,
      gateways,
      onlyChannels: ['email'],
    });
    notified.push({ recipient: 'export staff', code: 'Pay.LcRejected', sent: exportStaff?.ok !== false });
  }
  return {
    ok: true,
    letterOfCredit: saved,
    shipmentAllowed: to === LC_STATE.Verified,
    orderPaymentStatus: order?.paymentStatus ?? null,
    orderStaysUnpaid: order?.paymentStatus !== 'Paid',
    notified,
    messageKey: to === LC_STATE.Verified ? null : 'Pay.LcRejected',
  };
}

/** The scheduled pass that moves an instrument past its expiry date (SM-PAY-03). */
export async function expireLettersOfCreditAsync({ onDate = null, actor = 'system', storeId = 1, gateways = null } = {}) {
  const today = onDate ?? new Date().toISOString().slice(0, 10);
  const open = await lcRepo().getAllAsync((l) => l.status === LC_STATE.Received && l.expiryDate);
  const expired = [];
  for (const row of open) {
    if (String(row.expiryDate) >= today) continue;
    const result = await recordLcDecisionAsync({
      letterOfCreditId: row.id,
      decision: 'expire',
      note: `the expiry date ${row.expiryDate} has passed`,
      actor,
      storeId,
      gateways,
    });
    if (result.ok) expired.push(result.letterOfCredit);
  }
  return { ok: true, expired: expired.length, letters: expired };
}

/**
 * AC-PAY-006-02-02 / BR-PAY-030: the LC guard. PAY registers this with the ORD-010 host
 * (IC-ORD-11) and nothing else: no shipment override, no AddShipment filter of its own.
 */
export function registerLcShipmentGuard() {
  return registerShipmentGuard({
    area: 'PAY',
    feature: 'PRD-PAY-006',
    name: 'letter of credit verified',
    order: 200,
    fn: async ({ order }) => {
      const row = await lcRepo().getOneAsync((l) => Number(l.orderId) === Number(order?.id));
      if (!row) return { ok: true };
      if (row.status === LC_STATE.Verified) return { ok: true };
      return {
        ok: false,
        messageKey: 'Pay.LcNotVerified',
        message: resource('Pay.LcNotVerified'),
        rule: 'BR-PAY-030',
        lcStatus: row.status,
      };
    },
  });
}

export async function lettersOfCreditAsync({ storeId = null, status = null } = {}) {
  const rows = await lcRepo().getAllAsync(() => true);
  return rows
    .filter((r) => (storeId === null || Number(r.storeId) === Number(storeId)))
    .filter((r) => (status === null || r.status === status))
    .sort((a, b) => String(b.createdOnUtc).localeCompare(String(a.createdOnUtc)));
}

export async function tradeFinanceViewAsync({ storeId = 1 } = {}) {
  const letters = await lettersOfCreditAsync({});
  const bulk = await bulkBuyerRoleAsync(storeId);
  const agreements = await agreementRepo().getAllAsync(() => true);
  const stages = await stageRepo().getAllAsync(() => true);
  return {
    ok: true,
    letters,
    states: SM_PAY_03,
    stageStates: SM_PAY_04,
    bulkBuyer: bulk,
    agreements: await Promise.all(agreements.map(async (a) => ({
      ...a,
      stages: stages
        .filter((s) => Number(s.agreementId) === Number(a.id))
        .sort((x, y) => x.sequence - y.sequence),
    }))),
    hold: ESCROW_HOLD,
    guard: {
      contract: 'IC-ORD-11',
      host: 'PRD-ORD-010 (the only IShipmentService.InsertShipmentAsync override)',
      messageKey: 'Pay.LcNotVerified',
      rule: 'BR-PAY-030',
    },
  };
}

/* ============================== PAY-007: escrow and staged release ==================== */

/**
 * The release stages for an order (AC-PAY-007-02-01 "release stages are defined for the order").
 * Neither client source states the stages or the share each one carries, so the key has no
 * default: with nothing configured, no agreement is opened at placement and finance states the
 * stages per order on the trade-finance screen.
 */
export async function escrowStagesSettingAsync(storeId = 1) {
  const stages = await getSettingAsync('pay.escrow.stages', storeId, null);
  return {
    stages: Array.isArray(stages) ? stages : null,
    key: 'pay.escrow.stages',
    notStatedInSource: !Array.isArray(stages),
    sharePerStageStated: Array.isArray(stages) && stages.every((x) => x?.share !== undefined && x?.share !== null),
  };
}

/**
 * AC-PAY-007-01-01: the money goes to the escrow account (external), the order is marked
 * Authorized and the escrow balance is recorded per order. The stages are the ones the client
 * defined for the order; what share each stage carries is not stated in source, so a stage list
 * without shares splits nothing by itself and the caller states the shares.
 */
export async function openEscrowAsync({
  orderId = null, orderNumber = null, providerReference = null, stages = [], actor = 'system',
  storeId = 1,
}) {
  const order = orderId
    ? await repository('Order').getByIdAsync(Number(orderId))
    : await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  if (!stages.length) return { ok: false, message: 'an escrow agreement needs its release stages' };
  const existing = await agreementRepo().getOneAsync((a) => Number(a.orderId) === Number(order.id));
  if (existing) return { ok: true, agreement: existing, alreadyOpen: true };

  const total = money(order.total);
  const shares = stages.map((s) => (s.share === undefined || s.share === null ? null : money(s.share)));
  const stated = shares.every((s) => s !== null);
  let reference = providerReference;
  if (reference === null) {
    const { mockRegistry } = await import('@product/mocks');
    const provider = mockRegistry['Escrow.Provider'] ?? null;
    const opened = provider
      ? await provider.openEscrowAsync({
        orderReference: order.orderNumber, amount: money(order.total), currency: order.currency ?? null,
      })
      : null;
    reference = opened?.providerReference ?? null;
  }
  const agreement = await agreementRepo().insertAsync({
    orderId: order.id,
    orderNumber: order.orderNumber,
    providerReference: reference,
    balance: total,
    currencyCode: order.currency ?? null,
    storeId: Number(storeId),
    sharesStated: stated,
    createdOnUtc: new Date().toISOString(),
  });
  const saved = [];
  let sequence = 0;
  for (const stage of stages) {
    sequence += 1;
    saved.push(await stageRepo().insertAsync({
      agreementId: agreement.id,
      orderId: order.id,
      sequence,
      trigger: stage.trigger,
      share: stage.share === undefined || stage.share === null ? null : money(stage.share),
      status: STAGE_STATE.Pending,
      releasedOnUtc: null,
      attempts: 0,
      lastError: null,
    }));
  }
  // the money is with the escrow holder, not the client: the order is Authorized, not Paid. The
  // transaction transition applies the native status through the order-processing host itself
  // (BR-PAY-010), so there is one path to MarkAsAuthorizedAsync, not two.
  const attempts = await attemptsForOrderAsync(order);
  const transaction = attempts[0] ?? null;
  if (transaction && transaction.status !== TX.Authorized) {
    await transitionAsync({
      transactionId: transaction.id,
      to: TX.Authorized,
      reason: 'the funds are in the escrow account',
      actor,
      storeId,
    });
  } else if (!transaction) {
    // an agreement finance opened for an order with no payment attempt of its own
    await markAsAuthorizedAsync({
      orderId: order.id,
      note: 'the escrow account holds the funds (PAY-007)',
      actor,
      feature: 'PRD-PAY-007',
      storeId,
    });
  }
  await auditAsync({
    event: 'AUD-PAY-007',
    area: 'PAY',
    feature: 'PRD-PAY-007',
    entity: 'EscrowAgreement',
    entityId: agreement.id,
    actor,
    actorRole: 'Finance',
    after: { balance: agreement.balance, stages: saved.length, providerReference: reference },
  });
  return {
    ok: true,
    agreement,
    stages: saved,
    orderPaymentStatus: (await repository('Order').getByIdAsync(Number(order.id))).paymentStatus,
    hold: ESCROW_HOLD,
  };
}

/* the release jobs an event consumer enqueued; the scheduled task drains them */
const releaseQueue = [];

/**
 * AC-PAY-007-02-01: the consumer only enqueues. It is called from the event consumers for
 * ShipmentSentEvent, ShipmentDeliveredEvent and the ORD OrderAcceptedEvent (IC-ORD-01).
 */
export async function enqueueReleaseAsync({ orderId, trigger, source = 'event consumer' }) {
  releaseQueue.push({
    orderId: Number(orderId),
    trigger,
    source,
    enqueuedOnUtc: new Date().toISOString(),
  });
  return { ok: true, queued: releaseQueue.length, trigger };
}

export const releaseQueueState = () => releaseQueue.map((job) => ({ ...job }));

/** IC-RET-01 HasOpenCase: RET-007 owns dispute cases; PAY only asks (BR-PAY-031). */
async function hasOpenCaseAsync(orderId) {
  const asked = providers('IC-RET-01');
  for (const provider of asked) {
    if (typeof provider.fn !== 'function') continue;
    const answer = await provider.fn({ operation: 'HasOpenCase', orderId });
    if (answer?.hasOpenCase === true) {
      return { open: true, answeredBy: provider.feature };
    }
  }
  return { open: false, asked: asked.length, answeredBy: asked.length ? asked[0].feature : null };
}

/**
 * The one place a stage is released, used by the scheduled task and by IC-PAY-06. BR-PAY-031: the
 * stages run in order, the dispute check happens inside 'pay-order-{OrderId}', and after the
 * final stage the order is marked paid through the order-processing host.
 */
export async function releaseStageAsync({
  orderId, trigger = null, stageId = null, caseReference = null, actor = 'system', storeId = 1,
  gateways = null,
}) {
  const order = await repository('Order').getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order', state: 'Refused' };
  const agreement = await agreementRepo().getOneAsync((a) => Number(a.orderId) === Number(order.id));
  if (!agreement) return { ok: false, message: 'this order has no escrow agreement', state: 'Refused' };

  return withLockAsync(payOrderLockKey(order.id), async () => {
    const stages = (await stageRepo().getAllAsync((s) => Number(s.agreementId) === Number(agreement.id)))
      .sort((a, b) => a.sequence - b.sequence);
    const stage = stageId
      ? stages.find((s) => Number(s.id) === Number(stageId))
      : stages.find((s) => s.trigger === trigger && s.status === STAGE_STATE.Pending);
    if (!stage) {
      return {
        ok: false,
        state: 'Refused',
        reason: trigger ? `no pending stage for trigger ${trigger}` : 'no such stage',
      };
    }
    if (stage.status !== STAGE_STATE.Pending) {
      return {
        ok: false, state: 'Refused', reason: `the stage is already ${stage.status}`, stage,
      };
    }
    // the stages run in order: an earlier stage still unreleased refuses this one
    const earlier = stages.find((s) => s.sequence < stage.sequence && s.status !== STAGE_STATE.Released);
    if (earlier) {
      return {
        ok: false,
        state: 'Refused',
        reason: `stage ${earlier.sequence} (${earlier.trigger}) has not been released yet`,
        rule: 'BR-PAY-031',
      };
    }
    const dispute = await hasOpenCaseAsync(order.id);
    if (dispute.open) {
      return {
        ok: false,
        state: 'Refused',
        reason: 'a dispute case is open on this order, so no money is released',
        rule: 'BR-PAY-031',
        askedRet: true,
      };
    }

    const releasing = await stageRepo().updateAsync({ ...stage, status: STAGE_STATE.Releasing });
    // the release instruction goes to the escrow provider (section 12.1; the bank or PSP is not
    // named, KG-07, so it is a mock behind that interface)
    const { mockRegistry } = await import('@product/mocks');
    const provider = mockRegistry['Escrow.Provider'] ?? null;
    let result = { status: 'Released', providerReference: `ESC-${agreement.id}-${stage.sequence}` };
    if (provider) {
      try {
        result = await provider.releaseStageAsync({
          providerReference: agreement.providerReference,
          amount: stage.share,
          reference: `escrow stage ${stage.sequence} of order ${order.orderNumber}`,
        });
      } catch (err) {
        // a provider that is down is an error like any other: the stage stays unreleased
        result = { ok: false, status: 'Failed', message: err.message };
      }
    }
    if (result.ok === false || result.status === 'Failed') {
      // AC-PAY-007-02-03: the stage stays unreleased, finance is alerted and can retry
      const back = await stageRepo().updateAsync({
        ...releasing,
        status: STAGE_STATE.Pending,
        attempts: Number(releasing.attempts ?? 0) + 1,
        lastError: result.message ?? 'the provider refused the release',
      });
      await auditAsync({
        event: 'AUD-PAY-007',
        area: 'PAY',
        feature: 'PRD-PAY-007',
        entity: 'EscrowStage',
        entityId: back.id,
        actor,
        actorRole: 'Finance',
        reason: back.lastError,
        after: { stage: back.sequence, amount: back.share, providerResult: 'Failed' },
      });
      await sendPayEventAsync({
        code: 'Pay.EscrowReleaseFailed',
        tokens: { order: order.orderNumber, stage: String(back.sequence) },
        storeId,
        gateways,
      });
      return {
        ok: false, state: 'Failed', stage: back, retryable: true, alerted: 'Pay.EscrowReleaseFailed',
      };
    }

    const released = await stageRepo().updateAsync({
      ...releasing,
      status: STAGE_STATE.Released,
      releasedOnUtc: new Date().toISOString(),
      providerReference: result.providerReference ?? null,
      lastError: null,
    });
    const after = (await stageRepo().getAllAsync((s) => Number(s.agreementId) === Number(agreement.id)))
      .sort((a, b) => a.sequence - b.sequence);
    const outstanding = after.filter((s) => s.status !== STAGE_STATE.Released);
    const remaining = after
      .filter((s) => s.status !== STAGE_STATE.Released)
      .reduce((sum, s) => sum + Number(s.share ?? 0), 0);
    await agreementRepo().updateAsync({ ...agreement, balance: money(remaining) });
    await auditAsync({
      event: 'AUD-PAY-007',
      area: 'PAY',
      feature: 'PRD-PAY-007',
      entity: 'EscrowStage',
      entityId: released.id,
      actor,
      actorRole: 'Finance',
      reason: caseReference ? `workflow case ${caseReference}` : null,
      after: { stage: released.sequence, amount: released.share, providerResult: 'Released' },
    });

    let finalStage = false;
    if (!outstanding.length) {
      finalStage = true;
      const attempts = await attemptsForOrderAsync(order);
      const transaction = attempts[0] ?? null;
      if (transaction && transaction.status === TX.Authorized) {
        // Authorized -> Successful applies MarkOrderAsPaidAsync through the host (SM-PAY-01)
        await transitionAsync({
          transactionId: transaction.id,
          to: TX.Successful,
          reason: 'the final escrow stage was released',
          actor,
          storeId,
        });
      } else {
        await markOrderAsPaidAsync({
          orderId: order.id,
          note: 'the final escrow stage was released (PAY-007)',
          actor,
          feature: 'PRD-PAY-007',
          storeId,
        });
      }
    }
    const orderAfter = await repository('Order').getByIdAsync(Number(order.id));
    return {
      ok: true,
      state: 'Released',
      stage: released,
      finalStage,
      orderPaymentStatus: orderAfter.paymentStatus,
      paidThrough: finalStage ? 'IOrderProcessingService.MarkOrderAsPaidAsync' : null,
      hold: ESCROW_HOLD,
    };
  });
}

/** The scheduled task of AC-PAY-007-02-01: it drains what the consumers enqueued. */
export async function runReleaseTaskAsync({ actor = 'system', storeId = 1, gateways = null } = {}) {
  const handled = [];
  while (releaseQueue.length) {
    const job = releaseQueue.shift();
    const result = await releaseStageAsync({
      orderId: job.orderId, trigger: job.trigger, actor, storeId, gateways,
    });
    handled.push({ ...job, state: result.state ?? (result.ok ? 'Released' : 'Refused'), reason: result.reason ?? null });
  }
  return { ok: true, handled };
}

/**
 * AC-PAY-007-02-04 / IC-PAY-06: the ADM-002 workflow step asks PAY to release a stage. The
 * workflow changes no payment or order state itself; PAY applies the same rule under the same
 * lock and answers Released, Refused with a reason, or Failed.
 */
export async function releaseEscrowStageAsync({
  orderId = null, orderNumber = null, stage = null, caseReference = null, actor = 'workflow',
  storeId = 1, gateways = null,
}) {
  const order = orderId
    ? await repository('Order').getByIdAsync(Number(orderId))
    : await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, state: 'Refused', reason: 'no such order' };
  const agreement = await agreementRepo().getOneAsync((a) => Number(a.orderId) === Number(order.id));
  const stages = agreement
    ? (await stageRepo().getAllAsync((s) => Number(s.agreementId) === Number(agreement.id)))
      .sort((a, b) => a.sequence - b.sequence)
    : [];
  const wanted = stage === null
    ? stages.find((s) => s.status === STAGE_STATE.Pending) ?? null
    : stages.find((s) => Number(s.sequence) === Number(stage) || s.trigger === stage) ?? null;
  const result = await releaseStageAsync({
    orderId: order.id,
    stageId: wanted?.id ?? null,
    trigger: wanted ? null : stage,
    caseReference,
    actor,
    storeId,
    gateways,
  });
  return {
    ...result,
    contract: 'IC-PAY-06',
    calledBy: 'PRD-ADM-002 payment-release step',
    workflowChangedNothing: true,
    paymentStateThrough: 'IOrderProcessingService only',
  };
}

/**
 * AC-PAY-007-02-05: a payment dispute on an escrow order is a RET case (IC-RET-01 OpenCase, type
 * PaymentDispute, source module PAY with the escrow agreement reference). PAY keeps no case
 * record of its own.
 */
export async function openEscrowDisputeAsync({
  orderNumber, raisedBy = 'buyer', statement = null, storeId = 1,
}) {
  const order = await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  const agreement = await agreementRepo().getOneAsync((a) => Number(a.orderId) === Number(order.id));
  const openers = providers('IC-RET-01');
  let openedCase = null;
  for (const opener of openers) {
    if (typeof opener.fn !== 'function') continue;
    const answer = await opener.fn({
      operation: 'OpenCase',
      type: 'PaymentDispute',
      sourceModule: 'PAY',
      sourceReference: agreement ? `escrow agreement ${agreement.id}` : null,
      orderId: order.id,
      orderNumber: order.orderNumber,
      raisedBy,
      statement,
      storeId,
    });
    if (answer?.case) { openedCase = answer.case; break; }
  }
  if (!openedCase) {
    await repository('Log').insertAsync({
      level: 'Warning',
      shortMessage: 'No case service answered an escrow dispute',
      fullMessage: `a payment dispute was raised on ${order.orderNumber}; RET-007 owns dispute cases and is not installed`,
      feature: 'PRD-PAY-007',
      createdOnUtc: new Date().toISOString(),
    });
  }
  return {
    ok: true,
    caseOpened: openedCase !== null,
    case: openedCase,
    caseType: 'PaymentDispute',
    sourceModule: 'PAY',
    agreementReference: agreement ? `escrow agreement ${agreement.id}` : null,
    payKeepsNoCaseRecord: true,
    through: 'IC-RET-01 OpenCase (RET-007 owns the case)',
  };
}

/* the jobs the Listing.Withdrawn consumer enqueued (AC-PAY-007-02-06) */
const withdrawnQueue = [];

export async function enqueueWithdrawnListingAsync({ productId, reason = null }) {
  withdrawnQueue.push({ productId: Number(productId), reason, enqueuedOnUtc: new Date().toISOString() });
  return { ok: true, queued: withdrawnQueue.length };
}

/**
 * AC-PAY-007-02-06: the task lists, for finance staff, the orders with an unreleased escrow stage
 * that contain the withdrawn product. No release, refund or order change is made: what to do
 * about escrow when a listing is withdrawn is Not stated in source.
 */
export async function runWithdrawnListingTaskAsync() {
  const listed = [];
  while (withdrawnQueue.length) {
    const job = withdrawnQueue.shift();
    const items = await repository('OrderItem').getAllAsync((i) => Number(i.productId) === Number(job.productId));
    for (const item of items) {
      const agreement = await agreementRepo().getOneAsync((a) => Number(a.orderId) === Number(item.orderId));
      if (!agreement) continue;
      const stages = await stageRepo().getAllAsync(
        (s) => Number(s.agreementId) === Number(agreement.id) && s.status !== STAGE_STATE.Released,
      );
      if (!stages.length) continue;
      const order = await repository('Order').getByIdAsync(Number(item.orderId));
      listed.push({
        orderId: order?.id ?? item.orderId,
        orderNumber: order?.orderNumber ?? null,
        productId: job.productId,
        unreleasedStages: stages.map((s) => ({ sequence: s.sequence, trigger: s.trigger, share: s.share })),
        reason: job.reason,
      });
    }
  }
  return {
    ok: true,
    listed,
    forFinanceStaff: true,
    automaticAction: 'none - what to do about escrow on a withdrawn listing is Not stated in source',
  };
}

export async function escrowStateAsync({ orderNumber }) {
  const order = await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  const agreement = await agreementRepo().getOneAsync((a) => Number(a.orderId) === Number(order.id));
  if (!agreement) return { ok: false, message: 'this order has no escrow agreement' };
  const stages = (await stageRepo().getAllAsync((s) => Number(s.agreementId) === Number(agreement.id)))
    .sort((a, b) => a.sequence - b.sequence);
  return {
    ok: true,
    agreement,
    stages,
    states: SM_PAY_04,
    orderPaymentStatus: order.paymentStatus,
    hold: ESCROW_HOLD,
  };
}
