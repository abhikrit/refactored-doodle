// Trade finance: PRD-PAY-006 letters of credit (5 ACs) and PRD-PAY-007 escrow with staged
// release (7 ACs). One test per AC, named by AC ID.
//
// Both instruments are KTDA rails, so this file applies the KTDA pack: the letter of credit and
// escrow methods are active there, and the pack names the bulk-buyer role the instruments are
// offered to (KG-08).

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, SESSIONS, createCustomerAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { getSettingAsync, saveSettingAsync, deleteSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { deliveriesAsync } from '../../packages/server/src/core/messages.js';
import { registerProvider, extensionRegister } from '../../packages/server/src/core/providers.js';
import { publishAsync } from '../../packages/server/src/core/events.js';
import { createShipmentAsync } from '../../packages/server/src/plugins/product-log/services/logistics.js';
import {
  checkShipmentAllowedAsync, shipmentGuardsRegistered,
} from '../../packages/server/src/plugins/product-ord/services/shipment-guard.js';
import {
  openLetterOfCreditAsync, recordLcDecisionAsync, expireLettersOfCreditAsync,
  lettersOfCreditAsync, tradeFinanceViewAsync, tradeFinanceAvailabilityAsync, bulkBuyerRoleAsync,
  openEscrowAsync, escrowStateAsync, releaseStageAsync, releaseEscrowStageAsync,
  runReleaseTaskAsync, releaseQueueState, runWithdrawnListingTaskAsync, openEscrowDisputeAsync,
  escrowStagesSettingAsync, LC_STATE, STAGE_STATE, STAGE_TRIGGER, SM_PAY_03, SM_PAY_04,
  LC_SYSTEM_NAME, ESCROW_SYSTEM_NAME,
} from '../../packages/server/src/plugins/product-pay/services/trade-finance.js';
import { attemptsForOrderAsync, TX } from '../../packages/server/src/plugins/product-pay/services/transactions.js';
import { clearPlacementInterval } from '../../packages/server/src/plugins/product-chk/services/resilience.js';
import { mockRegistry, setMockHealth } from '@product/mocks';

let api;
before(async () => {
  api = await startAsync();
  await api.post('/api/platform/packs/apply', { clientId: 'KTDA', storeId: 1 }, SESSIONS.admin);
});
after(() => api?.stop());

let n = 0;
async function bulkBuyerAsync(label, roles = ['Registered', 'BulkBuyer']) {
  n += 1;
  const customer = await createCustomerAsync({
    email: `trade-${n}@example.com`, firstName: 'Trade', lastName: 'Buyer', roles, phone: `+2547000${3000 + n}`,
  });
  const sessionId = `${label}-${customer.id}`;
  await api.post('/api/identity/sign-in', { email: customer.email, password: 'demo' }, sessionId);
  clearPlacementInterval(customer.id);
  return { customer, sessionId };
}

async function productAsync() {
  const quotas = await repository('Quota').getAllAsync((q) => q.scope === 'product');
  const reserved = new Set(quotas.map((q) => String(q.refId)));
  const rows = await repository('Product').getAllAsync((p) => p.published === true && !p.deleted
    && p.isShipEnabled !== false && p.vendorId && !reserved.has(String(p.id))
    && !(p.limitedToCustomerRoles?.length > 0));
  return rows[0];
}

async function placedAsync(label, systemName, paymentData = {}) {
  const product = await productAsync();
  const { sessionId, customer } = await bulkBuyerAsync(label);
  await api.post('/api/checkout-area/cart/items', { productId: product.id, quantity: 1 }, sessionId);
  const placed = await api.post('/api/checkout-area/checkout/confirm', {
    paymentMethodSystemName: systemName,
    termsAccepted: true,
    paymentData,
  }, sessionId);
  assert.equal(placed.ok, true, placed.failures?.[0]?.message ?? placed.message ?? 'the order was placed');
  const order = await repository('Order').getOneAsync((o) => o.orderNumber === placed.orders[0].orderNumber);
  return {
    order, customer, sessionId, product, placed,
  };
}

async function withSettingAsync(key, value, fn, storeId = 1) {
  const before = await getSettingAsync(key, storeId);
  await saveSettingAsync(key, value, storeId);
  try { return await fn(); } finally {
    if (before === undefined) await deleteSettingAsync(key, storeId);
    else await saveSettingAsync(key, before, storeId);
  }
}

/* ========================================== PRD-PAY-006 letters of credit ============== */

describe('PRD-PAY-006 paying against a letter of credit', () => {
  test('AC-PAY-006-01-01', async () => {
    // "the order is created with PaymentStatus Pending and an LC record is opened with the LC
    //  fields (data model)"
    const { order } = await placedAsync('lc-place', LC_SYSTEM_NAME, {
      instrument: {
        issuingBank: 'Emirates NBD',
        lcNumber: 'LC-2026-55120',
        expiryDate: '2027-03-31',
      },
    });
    assert.equal(order.paymentStatus, 'Pending', 'an LC order is not paid when it is placed');

    const letters = await lettersOfCreditAsync({});
    const lc = letters.find((l) => Number(l.orderId) === Number(order.id));
    assert.ok(lc, 'the LC record was opened as the order was saved');
    assert.equal(lc.status, LC_STATE.Received);
    // the data-model fields, with what the buyer quoted at checkout
    assert.equal(lc.issuingBank, 'Emirates NBD');
    assert.equal(lc.lcNumber, 'LC-2026-55120');
    assert.equal(lc.expiryDate, '2027-03-31');
    assert.equal(lc.amount, order.total);
    assert.equal(lc.currencyCode, order.currency);
    assert.equal(lc.verifiedBy, null);
  });

  test('AC-PAY-006-02-01', async () => {
    // "when finance staff record verification as Verified, then the shipment hold is released and
    //  the event audited (AUD-PAY-006)"
    const { order } = await placedAsync('lc-verify', LC_SYSTEM_NAME, {
      instrument: { issuingBank: 'Standard Chartered', lcNumber: 'LC-2026-55121' },
    });
    const before = await checkShipmentAllowedAsync({ order });
    assert.equal(before.ok, false, 'nothing ships while the instrument is unverified');

    const lc = (await lettersOfCreditAsync({})).find((l) => Number(l.orderId) === Number(order.id));
    const verified = await recordLcDecisionAsync({
      letterOfCreditId: lc.id,
      decision: 'verify',
      note: 'documents checked against the contract',
      actor: 'finance@example.com',
    });
    assert.equal(verified.ok, true);
    assert.equal(verified.letterOfCredit.status, LC_STATE.Verified);
    assert.equal(verified.letterOfCredit.verifiedBy, 'finance@example.com');
    assert.equal(verified.shipmentAllowed, true);

    const after = await checkShipmentAllowedAsync({ order });
    assert.equal(after.ok, true, 'the shipment hold is released');

    const trail = await auditTrailAsync({ entity: 'LetterOfCredit', entityId: lc.id });
    const entry = trail.find((e) => e.event === 'AUD-PAY-006' && e.after?.status === LC_STATE.Verified);
    assert.ok(entry, 'AUD-PAY-006 records the verification');
    assert.equal(entry.after.verifier, 'finance@example.com');
  });

  test('AC-PAY-006-02-02', async () => {
    // "the shipment is refused before it is saved by the PAY LC guard provider (IC-ORD-11) called
    //  from the single IShipmentService.InsertShipmentAsync override hosted by ORD-010 ... shows
    //  message Pay.LcNotVerified (BR-PAY-030, BR-ORD-055)"
    const { order } = await placedAsync('lc-guard', LC_SYSTEM_NAME, {
      instrument: { lcNumber: 'LC-2026-55122' },
    });
    const shipmentsBefore = await repository('Shipment').getAllAsync((s) => Number(s.orderId) === Number(order.id));

    const refused = await createShipmentAsync({ orderNumber: order.orderNumber, actor: 'logistics@example.com' });
    assert.equal(refused.ok, false, 'the shipment is refused');
    assert.equal(refused.messageKey, 'Pay.LcNotVerified');
    assert.match(refused.message, /letter of credit/i);
    assert.equal(refused.refusedBy, 'PRD-PAY-006');
    assert.equal(refused.nothingSaved, true);
    const shipmentsAfter = await repository('Shipment').getAllAsync((s) => Number(s.orderId) === Number(order.id));
    assert.equal(shipmentsAfter.length, shipmentsBefore.length, 'nothing was saved');

    // the guard is a provider of the ORD-010 host, and PAY owns no shipment override of its own
    const guards = shipmentGuardsRegistered();
    const mine = guards.find((g) => g.feature === 'PRD-PAY-006');
    assert.ok(mine, 'PAY-006 is registered as an IC-ORD-11 guard');
    const register = extensionRegister();
    const shipmentOverrides = register.filter((e) => e.target === 'IShipmentService' && e.mechanism === 'DI override');
    assert.deepEqual([...new Set(shipmentOverrides.map((e) => e.owner))], ['Product.ORD'],
      'only ORD-010 overrides IShipmentService');
    // BR-PAY-030: PAY-006 enforces this only as a guard provider. (ADM-001's register does carry
    // three independent AddShipment filters, BR-ADM-005, but none of them is the LC check.)
    const payOwn = register.filter((e) => e.feature === 'PRD-PAY-006');
    assert.ok(payOwn.every((e) => e.target === 'IShipmentService.InsertShipmentAsync' && e.owner === 'Product.ORD'),
      'PAY-006 appears in the register only as a provider of the ORD-010 host');

    // and the refusal is audited by the host as AUD-ORD-008
    const trail = await auditTrailAsync({ entity: 'Order', entityId: order.id });
    assert.ok(trail.some((e) => e.event === 'AUD-ORD-008' && e.after?.messageKey === 'Pay.LcNotVerified'));
  });

  test('AC-PAY-006-02-03', async () => {
    // "the LC is rejected or expires ... the buyer and export staff are notified; the order stays
    //  unpaid"
    const { order, customer } = await placedAsync('lc-reject', LC_SYSTEM_NAME, {
      instrument: { lcNumber: 'LC-2026-55123', expiryDate: '2026-01-31' },
    });
    const lc = (await lettersOfCreditAsync({})).find((l) => Number(l.orderId) === Number(order.id));
    const rejected = await recordLcDecisionAsync({
      letterOfCreditId: lc.id,
      decision: 'reject',
      note: 'the documents do not match the contract',
      actor: 'finance@example.com',
      gateways: mockRegistry ? (await import('@product/mocks')).messageGateways : null,
    });
    assert.equal(rejected.ok, true);
    assert.equal(rejected.letterOfCredit.status, LC_STATE.Rejected);
    assert.equal(rejected.messageKey, 'Pay.LcRejected');
    assert.equal(rejected.notified.length, 2, 'the buyer and export staff are both told');
    assert.deepEqual(rejected.notified.map((x) => x.recipient), ['buyer', 'export staff']);

    const fresh = await repository('Order').getByIdAsync(Number(order.id));
    assert.equal(fresh.paymentStatus, 'Pending', 'the order stays unpaid');
    const sent = await deliveriesAsync();
    const notice = sent.filter((d) => d.event === 'Pay.LcRejected');
    assert.ok(notice.length >= 1, 'the notice went out through TRK-005');
    assert.ok(notice.some((d) => d.to === fresh.customerEmail), 'the buyer was written to');

    // the same happens when the instrument simply runs out of time
    const other = await placedAsync('lc-expire', LC_SYSTEM_NAME, {
      instrument: { lcNumber: 'LC-2026-55124', expiryDate: '2026-02-28' },
    });
    const pass = await expireLettersOfCreditAsync({ onDate: '2026-11-30' });
    assert.ok(pass.expired >= 1);
    const expired = (await lettersOfCreditAsync({})).find((l) => Number(l.orderId) === Number(other.order.id));
    assert.equal(expired.status, LC_STATE.Expired);
    assert.ok(SM_PAY_03.some((t) => t.to === LC_STATE.Expired));
    assert.equal(customer.email.includes('@'), true);
  });

  test('AC-PAY-006-03-01', async () => {
    // "a buyer not in a bulk-buyer customer role ... letter of credit and escrow are not offered;
    //  the definition of a bulk buyer is Not stated in source (KG-08), so the role is configured
    //  per client"
    const role = await bulkBuyerRoleAsync(1);
    assert.equal(role.key, 'pay.bulkbuyer.role');
    assert.equal(role.gap, 'KG-08');
    assert.equal(role.role, 'BulkBuyer', 'the KTDA pack names the role');

    const retail = await bulkBuyerAsync('lc-retail', ['Registered']);
    const offered = await api.get('/api/payments/methods?storeId=1', retail.sessionId);
    const names = (offered.available ?? []).map((m) => m.systemName);
    assert.ok(!names.includes(LC_SYSTEM_NAME), 'no letter of credit for a retail buyer');
    assert.ok(!names.includes(ESCROW_SYSTEM_NAME), 'and no escrow');
    const why = (offered.excluded ?? []).find((m) => m.systemName === LC_SYSTEM_NAME);
    assert.equal(why?.reason, 'not-a-bulk-buyer');
    assert.match(why.citation, /BulkBuyer/, 'and the citation names the role and the gap');
    assert.match(why.citation, /KG-08/);

    const bulk = await bulkBuyerAsync('lc-bulk');
    const forBulk = (await api.get('/api/payments/methods?storeId=1', bulk.sessionId)).available
      .map((m) => m.systemName);
    assert.ok(forBulk.includes(LC_SYSTEM_NAME), 'a bulk buyer is offered the instrument');

    // with no role configured for the client, neither instrument is offered to anybody
    await withSettingAsync('pay.bulkbuyer.role', null, async () => {
      const none = await tradeFinanceAvailabilityAsync({
        systemName: LC_SYSTEM_NAME, customer: bulk.customer, storeId: 1,
      });
      assert.equal(none.available, false);
      assert.match(none.explanation, /No bulk-buyer role is configured/);
    });
  });
});

/* ========================================== PRD-PAY-007 escrow ========================= */

describe('PRD-PAY-007 money held and released in stages', () => {
  const STAGES = [
    { trigger: STAGE_TRIGGER.Sent, share: 0.4 },
    { trigger: STAGE_TRIGGER.Delivered, share: 0.4 },
    { trigger: STAGE_TRIGGER.Accepted, share: 0.2 },
  ];

  const stagesFor = (total) => STAGES.map((s) => ({ trigger: s.trigger, share: Number((total * s.share).toFixed(2)) }));

  test('AC-PAY-007-01-01', async () => {
    // "funds go into the escrow account (external); the order is marked Authorized
    //  (MarkAsAuthorizedAsync) and the escrow balance is recorded per order"
    const { order } = await placedAsync('escrow-open', ESCROW_SYSTEM_NAME);
    const opened = await openEscrowAsync({
      orderId: order.id, stages: stagesFor(order.total), actor: 'finance@example.com',
    });
    assert.equal(opened.ok, true, opened.message);
    assert.equal(opened.stages.length, 3);
    assert.equal(opened.agreement.balance, order.total, 'the balance is recorded per order');
    assert.ok(opened.agreement.providerReference, 'the escrow account answered with its reference');
    assert.equal(opened.orderPaymentStatus, 'Authorized', 'the order is Authorized, not Paid');
    assert.equal(opened.hold.decision, 'PAY-DIRECT / LIC-01');

    const attempts = await attemptsForOrderAsync(await repository('Order').getByIdAsync(Number(order.id)));
    assert.equal(attempts[0].status, TX.Authorized);
    const trail = await auditTrailAsync({ entity: 'EscrowAgreement', entityId: opened.agreement.id });
    assert.ok(trail.some((e) => e.event === 'AUD-PAY-007'));
  });

  test('AC-PAY-007-02-01', async () => {
    // "when ShipmentSentEvent, ShipmentDeliveredEvent or OrderAcceptedEvent occurs, then the event
    //  consumer only enqueues a release job; the scheduled release task sends the instruction for
    //  that stage and records the result; after the final stage the order is marked paid"
    const { order } = await placedAsync('escrow-release', ESCROW_SYSTEM_NAME);
    await openEscrowAsync({ orderId: order.id, stages: stagesFor(order.total), actor: 'finance@example.com' });

    await publishAsync('ShipmentSentEvent', { order: { id: order.id } });
    const queued = releaseQueueState();
    assert.ok(queued.some((j) => j.orderId === Number(order.id) && j.trigger === STAGE_TRIGGER.Sent),
      'the consumer only enqueued the job');
    let state = await escrowStateAsync({ orderNumber: order.orderNumber });
    assert.equal(state.stages[0].status, STAGE_STATE.Pending, 'nothing was released by the consumer itself');

    const first = await runReleaseTaskAsync({ actor: 'system' });
    assert.equal(first.handled[0].state, 'Released');
    state = await escrowStateAsync({ orderNumber: order.orderNumber });
    assert.equal(state.stages[0].status, STAGE_STATE.Released);
    assert.ok(state.stages[0].providerReference, 'the provider result is recorded');
    assert.equal(state.orderPaymentStatus, 'Authorized', 'still not paid: two stages are open');

    await publishAsync('ShipmentDeliveredEvent', { orderId: order.id });
    await runReleaseTaskAsync({});
    await publishAsync('OrderAcceptedEvent', {
      orderId: order.id, acceptedOnUtc: new Date().toISOString(), acceptedBy: 'buyer', deemed: false,
    });
    const last = await runReleaseTaskAsync({});
    assert.equal(last.handled[0].state, 'Released');
    const after = await escrowStateAsync({ orderNumber: order.orderNumber });
    assert.ok(after.stages.every((s) => s.status === STAGE_STATE.Released));
    assert.equal(after.orderPaymentStatus, 'Paid', 'after the final stage the order is paid');
    assert.equal(after.agreement.balance, 0);
  });

  test('AC-PAY-007-02-02', async () => {
    // "when the dispute case is open (RET-007), then no further release is sent until the case is
    //  resolved: the release task calls HasOpenCase(orderId) (IC-RET-01) synchronously inside the
    //  ILocker key 'pay-order-{OrderId}' before each release"
    const { order } = await placedAsync('escrow-dispute', ESCROW_SYSTEM_NAME);
    await openEscrowAsync({ orderId: order.id, stages: stagesFor(order.total), actor: 'finance@example.com' });

    let asked = 0;
    const disputed = new Set([Number(order.id)]);
    registerProvider('IC-RET-01', {
      area: 'RET',
      feature: 'PRD-RET-007 (stand-in: RET-007 is not built in this wave)',
      name: 'open case check',
      fn: async ({ operation, orderId }) => {
        if (operation !== 'HasOpenCase') return {};
        asked += 1;
        return { hasOpenCase: disputed.has(Number(orderId)) };
      },
    });

    const refused = await releaseStageAsync({ orderId: order.id, trigger: STAGE_TRIGGER.Sent });
    assert.equal(refused.ok, false);
    assert.equal(refused.state, 'Refused');
    assert.match(refused.reason, /dispute case is open/);
    assert.equal(refused.rule, 'BR-PAY-031');
    assert.ok(asked >= 1, 'RET was asked, synchronously, not told by an event');
    const held = await escrowStateAsync({ orderNumber: order.orderNumber });
    assert.equal(held.stages[0].status, STAGE_STATE.Pending, 'no money moved');

    disputed.delete(Number(order.id));
    const released = await releaseStageAsync({ orderId: order.id, trigger: STAGE_TRIGGER.Sent });
    assert.equal(released.ok, true, 'once the case is resolved the release goes ahead');
  });

  test('AC-PAY-007-02-03', async () => {
    // "a release instruction fails ... the stage stays unreleased, finance staff are alerted and
    //  can retry; every action is audited (AUD-PAY-007)"
    const { order } = await placedAsync('escrow-fail', ESCROW_SYSTEM_NAME);
    const opened = await openEscrowAsync({
      orderId: order.id, stages: stagesFor(order.total), actor: 'finance@example.com',
    });
    setMockHealth('Escrow.Provider', 'failing');
    let failed;
    try {
      failed = await releaseStageAsync({
        orderId: order.id, trigger: STAGE_TRIGGER.Sent, gateways: (await import('@product/mocks')).messageGateways,
      });
    } finally {
      setMockHealth('Escrow.Provider', 'healthy');
    }
    assert.equal(failed.ok, false);
    assert.equal(failed.state, 'Failed');
    assert.equal(failed.stage.status, STAGE_STATE.Pending, 'the stage stays unreleased');
    assert.equal(failed.stage.attempts, 1);
    assert.ok(failed.stage.lastError, 'the provider error is kept');
    assert.equal(failed.retryable, true);
    assert.equal(failed.alerted, 'Pay.EscrowReleaseFailed');

    const trail = await auditTrailAsync({ entity: 'EscrowStage', entityId: failed.stage.id });
    assert.ok(trail.some((e) => e.event === 'AUD-PAY-007' && e.after?.providerResult === 'Failed'));

    const retried = await releaseStageAsync({ orderId: order.id, trigger: STAGE_TRIGGER.Sent });
    assert.equal(retried.ok, true, 'and finance can retry it');
    assert.equal(retried.stage.sequence, 1);
    assert.equal(opened.agreement.orderId, order.id);
  });

  test('AC-PAY-007-02-04', async () => {
    // "the step calls the PAY escrow release operation (IC-PAY-06) with the order, stage and case
    //  reference, then PAY applies BR-PAY-031 ... and returns Released, Refused with reason, or
    //  Failed; the workflow changes no payment or order state itself"
    const { order } = await placedAsync('escrow-workflow', ESCROW_SYSTEM_NAME);
    await openEscrowAsync({ orderId: order.id, stages: stagesFor(order.total), actor: 'finance@example.com' });

    const outOfOrder = await releaseEscrowStageAsync({
      orderNumber: order.orderNumber, stage: 2, caseReference: 'WF-2026-9001', actor: 'workflow',
    });
    assert.equal(outOfOrder.ok, false);
    assert.equal(outOfOrder.state, 'Refused');
    assert.match(outOfOrder.reason, /has not been released yet/, 'the stages run in order');
    assert.equal(outOfOrder.contract, 'IC-PAY-06');
    assert.equal(outOfOrder.workflowChangedNothing, true);
    assert.equal(outOfOrder.paymentStateThrough, 'IOrderProcessingService only');

    const released = await releaseEscrowStageAsync({
      orderNumber: order.orderNumber, stage: 1, caseReference: 'WF-2026-9001', actor: 'workflow',
    });
    assert.equal(released.state, 'Released');
    const trail = await auditTrailAsync({ entity: 'EscrowStage', entityId: released.stage.id });
    assert.ok(trail.some((e) => /WF-2026-9001/.test(e.reason ?? '')), 'the workflow case is on the audit entry');
  });

  test('AC-PAY-007-02-05', async () => {
    // "the case is opened through RET OpenCase (IC-RET-01, type PaymentDispute, source module PAY
    //  and the escrow agreement reference); PAY keeps no case record of its own"
    const { order } = await placedAsync('escrow-case', ESCROW_SYSTEM_NAME);
    const opened = await openEscrowAsync({
      orderId: order.id, stages: stagesFor(order.total), actor: 'finance@example.com',
    });
    const seen = [];
    registerProvider('IC-RET-01', {
      area: 'RET',
      feature: 'PRD-RET-007 (stand-in for the case service)',
      name: 'open case',
      fn: async (request) => {
        if (request.operation !== 'OpenCase') return {};
        seen.push(request);
        return { case: { id: 7701, type: request.type, state: 'Open' } };
      },
    });
    const disputed = await openEscrowDisputeAsync({
      orderNumber: order.orderNumber, raisedBy: 'export.buyer@example.com', statement: 'the tea never arrived',
    });
    assert.equal(disputed.ok, true);
    assert.equal(disputed.caseOpened, true);
    assert.equal(disputed.caseType, 'PaymentDispute');
    assert.equal(disputed.sourceModule, 'PAY');
    assert.equal(disputed.agreementReference, `escrow agreement ${opened.agreement.id}`);
    assert.equal(disputed.payKeepsNoCaseRecord, true);
    const request = seen.find((x) => Number(x.orderId) === Number(order.id));
    assert.equal(request.type, 'PaymentDispute');
    assert.equal(request.sourceModule, 'PAY');
    assert.equal(request.sourceReference, `escrow agreement ${opened.agreement.id}`);
    const payCases = await repository('PaymentDisputeCase').getAllAsync(() => true).catch(() => []);
    assert.equal(payCases.length, 0, 'PAY stores no case of its own');
  });

  test('AC-PAY-007-02-06', async () => {
    // "the PAY consumer receives Listing.Withdrawn ... the consumer only enqueues a job; the PAY
    //  task lists for finance staff the orders with an unreleased escrow stage that contain the
    //  product; no release, refund or order change is made automatically"
    const { order, product } = await placedAsync('escrow-withdrawn', ESCROW_SYSTEM_NAME);
    await openEscrowAsync({ orderId: order.id, stages: stagesFor(order.total), actor: 'finance@example.com' });

    await publishAsync('Listing.Withdrawn', { productId: product.id, reason: 'the listing was withdrawn by the seller' });
    const stateBefore = await escrowStateAsync({ orderNumber: order.orderNumber });
    assert.ok(stateBefore.stages.every((s) => s.status === STAGE_STATE.Pending), 'the consumer released nothing');

    const task = await runWithdrawnListingTaskAsync();
    const listed = task.listed.find((row) => Number(row.orderId) === Number(order.id));
    assert.ok(listed, 'the order is listed for finance staff');
    assert.equal(listed.unreleasedStages.length, 3);
    assert.equal(task.forFinanceStaff, true);
    assert.match(task.automaticAction, /Not stated in source/);

    const after = await escrowStateAsync({ orderNumber: order.orderNumber });
    assert.ok(after.stages.every((s) => s.status === STAGE_STATE.Pending), 'and nothing was changed');
    assert.equal(after.orderPaymentStatus, 'Authorized');
    assert.ok(SM_PAY_04.length >= 3);
    const stagesSetting = await escrowStagesSettingAsync(1);
    assert.equal(stagesSetting.key, 'pay.escrow.stages');
    const view = await tradeFinanceViewAsync({ storeId: 1 });
    assert.ok(view.agreements.length >= 1);
  });
});
