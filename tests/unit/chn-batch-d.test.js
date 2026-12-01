// PRD-CHN-009 agent networks and commissions, PRD-CHN-010 the offline field app.
// One test per acceptance criterion, named by the AC ID.
//
// The agent's login, outlets and who they may serve stay with IAM-026 and IAM-008, and the
// order-to-agent link is written once by CHK-013: these tests prove CHN keeps no second copy.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, SESSIONS } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { saveSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { providers } from '../../packages/server/src/core/providers.js';
import {
  attributionAsync, enqueueAccrualAsync, runCommissionTaskAsync, reverseCommissionAsync,
  commissionsAsync, receiveAgentTransactionsAsync, transactionExceptionsAsync,
  syncFieldRecordsAsync, fieldRecordsAsync, setMemberStateAsync, MEMBER_STATE, COMMISSION_STATE,
} from '../../packages/server/src/plugins/product-chn/services/agents.js';
import { recordAssistedOrderAsync } from '../../packages/server/src/plugins/product-chk/services/assisted.js';

let api;
let agent;
let network;
let member;

const JPEG = Buffer.from('ffd8ffe000104a46494600', 'hex');
const EXE = Buffer.from('4d5a90000300000004', 'hex');
const now = () => new Date().toISOString();

before(async () => {
  api = await startAsync();
  for (let n = 1; n <= 13; n += 1) {
    await saveSettingAsync(`productfeature.prd-chn-${String(n).padStart(3, '0')}`, true, 0);
  }
  agent = await repository('Customer').getOneAsync((c) => c.email === 'agent.lilongwe@example.com');
  network = await api.post('/api/channels/agents/networks', {
    name: 'The Malawi Post agent network', externalReference: 'MPC-AGENTS',
  });
  member = await api.post('/api/channels/agents/members', {
    networkId: network.network.id, customerId: agent.id, externalCode: 'AG-001',
  });
});
after(() => api?.stop());

async function assistedOrderAsync({ orderNumber, total = 1000, agentCustomer = null }) {
  const buyer = await api.actorAsync(SESSIONS.buyer);
  const order = await repository('Order').insertAsync({
    customerId: buyer.id,
    orderNumber,
    orderStatus: 'Processing',
    paymentStatus: 'Paid',
    total,
    subtotal: total,
    createdOnUtc: now(),
    paidDateUtc: now(),
    storeId: 1,
  });
  const who = agentCustomer ?? agent;
  await recordAssistedOrderAsync({
    order,
    acting: { agentId: who.id, outlet: who.outlet ?? 'Lilongwe post office' },
    storeId: 1,
  });
  return order;
}

/* ====================================================== PRD-CHN-009 ==================== */

describe('PRD-CHN-009 agent networks and commissions', () => {
  test('AC-CHN-009-01-01', async () => {
    // "an agent of outlet O places an order for a customer in an IAM-026 acting session, when the
    //  order is placed, then CHK-013 records order, agent and outlet once in its AssistedOrder
    //  record; CHN-009 reads it through the CHK read contract IC-CHK-10 (GetAssistedOrder,
    //  ListAssistedOrders) to attribute the order to the agent's network and keeps no order link
    //  of its own"
    const order = await assistedOrderAsync({ orderNumber: 'AG-ORD-1' });
    const [chk] = providers('IC-CHK-10');
    assert.ok(chk, 'IC-CHK-10 is registered by its owner');
    assert.equal(chk.feature, 'PRD-CHK-013');
    assert.deepEqual(chk.operations, ['GetAssistedOrder', 'ListAssistedOrders']);
    const attribution = await attributionAsync({ orderId: order.id });
    assert.equal(attribution.attributed, true, JSON.stringify(attribution).slice(0, 250));
    assert.equal(attribution.agentCustomerId, agent.id);
    assert.equal(attribution.readThrough, 'IC-CHK-10');
    assert.equal(attribution.recordedOnceBy, 'PRD-CHK-013');
    assert.equal(attribution.chnKeepsNoSecondCopy, true);
    assert.equal(attribution.rule, 'BR-IAM-130');
    assert.equal(attribution.member.id, member.member.id, 'attributed to the agent network member');
    // CHN stores no order link of its own
    const records = await repository('AgentOrderLink').getAllAsync(() => true).catch(() => []);
    assert.deepEqual(records, [], 'CHN keeps no order link table');
    // and an order placed outside an assisted session is not attributed
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const own = await repository('Order').insertAsync({
      customerId: buyer.id, orderNumber: 'AG-ORD-SELF', orderStatus: 'Processing', paymentStatus: 'Paid', total: 10, subtotal: 10, createdOnUtc: now(), storeId: 1,
    });
    const none = await attributionAsync({ orderId: own.id });
    assert.equal(none.attributed, false);
    assert.equal(none.contract, 'IC-CHK-10');
  });

  test('AC-CHN-009-02-01', async () => {
    // "an administrator holding Channels.Core.Agents.CreateEditDelete selects a customer account
    //  that holds the Agent role and has outlets assigned in IAM-026, when they add it to a
    //  network, then an Active network membership (SM-CHN-03) is saved; outlet assignment and the
    //  customers the agent may serve stay with IAM-026 and IAM-008"
    assert.equal(member.ok, true, JSON.stringify(member).slice(0, 250));
    assert.equal(member.status, MEMBER_STATE.Active);
    assert.equal(member.stateModel, 'SM-CHN-03');
    assert.equal(member.outletsFrom, 'PRD-IAM-026');
    assert.ok((member.outlets ?? []).length > 0, 'the outlets come from IAM-026');
    assert.equal(member.whoTheAgentMayServeStaysWith, 'PRD-IAM-026');
    const trail = await auditTrailAsync({ entity: 'AgentNetworkMember', entityId: member.member.id });
    assert.ok(trail.some((e) => e.event === 'AUD-CHN-003'));
    // an account without the Agent role cannot be a member
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const refused = await api.post('/api/channels/agents/members', {
      networkId: network.network.id, customerId: buyer.id,
    });
    assert.equal(refused.refused, true, JSON.stringify(refused).slice(0, 220));
    assert.equal(refused.nothingSaved, true);
    assert.match(refused.roleOwner, /PRD-IAM-026/);
    // nor one with the role but no outlet in IAM-026
    const roleOnly = await repository('Customer').insertAsync({
      email: 'agent.nooutlet@example.com', roles: ['Agent', 'Registered'], active: true,
    });
    const noOutlet = await api.post('/api/channels/agents/members', {
      networkId: network.network.id, customerId: roleOnly.id,
    });
    assert.equal(noOutlet.refused, true, JSON.stringify(noOutlet).slice(0, 220));
    assert.equal(noOutlet.outletOwner, 'PRD-IAM-026');
  });

  test('AC-CHN-009-02-02', async () => {
    // "an agent's network membership is Deactivated (SM-CHN-03), when an order is later placed in
    //  that agent's acting session, then no commission accrues for it; past commissions and
    //  attributions are kept; the agent's login and assisted access are controlled by IAM-026, not
    //  by CHN"
    // SM-CHN-03 has no way back from Deactivated, so this runs on a second agent of its own
    const second = await repository('Customer').insertAsync({
      email: 'agent.mzuzu@example.com',
      roles: ['Agent', 'Registered'],
      active: true,
      outlet: 'Mzuzu post office',
      outletId: 2,
      password: 'demo',
    });
    const secondMember = await api.post('/api/channels/agents/members', {
      networkId: network.network.id, customerId: second.id, externalCode: 'AG-002',
    });
    assert.equal(secondMember.status, MEMBER_STATE.Active, JSON.stringify(secondMember).slice(0, 250));
    await api.post('/api/channels/agents/rules', {
      networkId: network.network.id, basis: 'orderTotal', value: 5,
    });
    const paid = await assistedOrderAsync({ orderNumber: 'AG-ORD-ACTIVE', total: 2000, agentCustomer: second });
    await enqueueAccrualAsync({ orderId: paid.id });
    const firstRun = await runCommissionTaskAsync({});
    const earlier = firstRun.accrued.find((c) => Number(c.orderId) === Number(paid.id));
    assert.ok(earlier, JSON.stringify(firstRun).slice(0, 300));
    const deactivated = await setMemberStateAsync({
      memberId: secondMember.member.id,
      status: MEMBER_STATE.Deactivated,
      customer: await api.actorAsync(SESSIONS.admin),
    });
    assert.equal(deactivated.status, MEMBER_STATE.Deactivated, JSON.stringify(deactivated).slice(0, 250));
    assert.equal(deactivated.stateModel, 'SM-CHN-03');
    const after = await assistedOrderAsync({ orderNumber: 'AG-ORD-DEACTIVATED', total: 3000, agentCustomer: second });
    await enqueueAccrualAsync({ orderId: after.id });
    const secondRun = await runCommissionTaskAsync({});
    assert.equal(secondRun.accrued.some((c) => Number(c.orderId) === Number(after.id)), false,
      'no commission accrues for the later order');
    assert.ok(secondRun.skipped.some((skip) => Number(skip.orderId) === Number(after.id)
      && skip.memberStatus === MEMBER_STATE.Deactivated), JSON.stringify(secondRun.skipped).slice(0, 250));
    // past commissions and the attribution are kept
    const kept = await commissionsAsync({ memberId: secondMember.member.id });
    assert.ok(kept.some((c) => c.id === earlier.id), 'past commissions are kept');
    const stillAttributed = await attributionAsync({ orderId: after.id });
    assert.equal(stillAttributed.attributed, true, 'and the attribution is kept');
    assert.equal(stillAttributed.memberStatus, MEMBER_STATE.Deactivated);
    // and SM-CHN-03 has no transition out of Deactivated
    const back = await setMemberStateAsync({
      memberId: secondMember.member.id,
      status: MEMBER_STATE.Active,
      customer: await api.actorAsync(SESSIONS.admin),
    });
    assert.equal(back.refused, true, JSON.stringify(back).slice(0, 220));
    assert.equal(back.nothingChanged, true);
    // the agent's own login and assisted access stay with IAM-026: CHN changed neither
    const account = await repository('Customer').getByIdAsync(second.id);
    assert.equal(account.active, true, 'the account is untouched');
    assert.ok((account.roles ?? []).includes('Agent'), 'the Agent role is untouched');
    assert.equal(account.outlet, 'Mzuzu post office', 'and so is the outlet');
    const { agentProfileAsync } = await import('../../packages/server/src/plugins/product-iam/services/agents.js');
    const profile = await agentProfileAsync({ customer: account });
    assert.equal(profile.isAgent, true, 'IAM-026 still reports them as an agent');
    assert.equal(profile.outlet, 'Mzuzu post office');
    assert.equal(profile.rule, 'BR-IAM-130');
  });

  test('AC-CHN-009-03-01', async () => {
    // "a commission rule is set for the agent's network (basis and value not stated), when an
    //  agent-attributed order is paid (OrderPaidEvent), then the consumer only enqueues the
    //  accrual; the commission task records an Accrued commission with the rule version used"
    const rule = await api.post('/api/channels/agents/rules', {
      networkId: network.network.id, basis: 'orderTotal', value: 10,
    });
    assert.equal(rule.basisAndValueNotStatedInSource, true, 'the source states neither');
    assert.ok(rule.version >= 2, 'rules are versioned');
    const order = await assistedOrderAsync({ orderNumber: 'AG-ORD-PAID', total: 5000 });
    // the OrderPaidEvent consumer: it only enqueues
    const { publishAsync } = await import('../../packages/server/src/core/events.js');
    await publishAsync('OrderPaidEvent', { orderId: order.id, order });
    const queued = await repository('ChnJob')
      .getAllAsync((j) => j.kind === 'commission-accrual' && Number(j.orderId) === Number(order.id));
    assert.equal(queued.length, 1, 'the consumer enqueued the accrual and nothing else');
    const before = await commissionsAsync({ memberId: member.member.id });
    assert.equal(before.some((c) => Number(c.orderId) === Number(order.id)), false,
      'no commission was written by the consumer itself');
    const run = await runCommissionTaskAsync({});
    const accrued = run.accrued.find((c) => Number(c.orderId) === Number(order.id));
    assert.ok(accrued, JSON.stringify(run).slice(0, 300));
    assert.equal(accrued.status, COMMISSION_STATE.Accrued);
    assert.equal(accrued.amount, 500, '10 per cent of 5000');
    assert.equal(accrued.ruleVersion, rule.version, 'the rule version used is recorded');
    assert.equal(run.rule, 'BR-CHN-030');
  });

  test('AC-CHN-009-03-02', async () => {
    // "an agent-attributed order is refunded in full or in part (OrderRefundedEvent, after the
    //  RET-005 / PAY-016 refund completes), when the refund is recorded, then the commission is
    //  reversed in proportion to the refunded amount"
    const order = await assistedOrderAsync({ orderNumber: 'AG-ORD-REFUND', total: 4000 });
    await enqueueAccrualAsync({ orderId: order.id });
    const run = await runCommissionTaskAsync({});
    const accrued = run.accrued.find((c) => Number(c.orderId) === Number(order.id));
    assert.ok(accrued, JSON.stringify(run).slice(0, 250));
    assert.equal(accrued.amount, 400);
    // a quarter of the order is refunded, so a quarter of the commission goes back
    const part = await reverseCommissionAsync({ orderId: order.id, refundedAmount: 1000 });
    assert.equal(part.proportional, true, JSON.stringify(part).slice(0, 250));
    assert.equal(part.reversed[0].amount, 300);
    assert.equal(part.reversed[0].reversedAmount, 100);
    assert.equal(part.reversed[0].status, COMMISSION_STATE.Accrued, 'part of it still stands');
    assert.match(part.refundOwner, /PRD-RET-005/);
    assert.match(part.refundOwner, /PRD-PAY-016/);
    // and the rest of it on a full refund
    const full = await reverseCommissionAsync({ orderId: order.id, refundedAmount: 4000 });
    assert.equal(full.reversed[0].amount, 0);
    assert.equal(full.reversed[0].status, COMMISSION_STATE.Reversed);
    assert.equal(full.stateModel, 'SM-CHN-04');
  });

  test('AC-CHN-009-02-03', async () => {
    // "an external agent or correspondent network sends agent transactions through the API
    //  (INT-001), when they arrive, then each is matched to a network member by external code;
    //  unmatched records are listed as exceptions"
    const received = await receiveAgentTransactionsAsync({
      networkId: network.network.id,
      transactions: [
        { externalCode: 'AG-001', amount: 1200, reference: 'TX-1' },
        { externalCode: 'AG-999', amount: 800, reference: 'TX-2' },
      ],
    });
    assert.equal(received.ok, true, JSON.stringify(received).slice(0, 250));
    assert.equal(received.matched.length, 1);
    assert.equal(received.matched[0].externalCode, 'AG-001');
    assert.equal(received.matched[0].memberId, member.member.id);
    assert.equal(received.matchedBy, 'the external code');
    assert.equal(received.arrivedThrough, 'PRD-INT-001');
    assert.equal(received.exceptions.length, 1, 'the unmatched one is an exception');
    assert.equal(received.exceptions[0].externalCode, 'AG-999');
    const listed = await transactionExceptionsAsync();
    assert.ok(listed.some((e) => e.externalCode === 'AG-999'), 'and it is listed');
  });

  test('AC-CHN-PERM-08', async () => {
    const refused = await api.get('/api/channels/agents/members', SESSIONS.buyer);
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Channels.Core.Agents.View');
    const allowed = await api.get('/api/channels/agents/members');
    assert.ok(Array.isArray(allowed), JSON.stringify(allowed).slice(0, 160));
  });

  test('AC-CHN-PERM-09', async () => {
    const refused = await api.post('/api/channels/agents/networks', {
      name: 'A refused network',
    }, SESSIONS.buyer);
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Channels.Core.Agents.CreateEditDelete');
    assert.equal(refused.nothingSaved, true);
    const networks = await api.get('/api/channels/agents/networks');
    assert.equal(networks.some((n) => n.name === 'A refused network'), false, 'nothing was saved');
  });
});

/* ====================================================== PRD-CHN-010 ==================== */

describe('PRD-CHN-010 the offline field app', () => {
  test('AC-CHN-010-01-01', async () => {
    // "the field app (external) holds records captured offline, each with a client-generated id,
    //  when connectivity returns and the app syncs through INT-001, then each record is applied
    //  once (PLT-027 idempotency key); a record changed on the server since the agent downloaded
    //  it is refused with 409 and shown to the agent as a conflict"
    const first = await syncFieldRecordsAsync({
      agentCustomerId: agent.id,
      records: [
        { clientId: 'fr-1', kind: 'farmer visit', payload: { farmer: 'A smallholder' }, latitude: -13.98, longitude: 33.78 },
        { clientId: 'fr-2', kind: 'farmer visit', payload: { farmer: 'Another' }, latitude: -13.97, longitude: 33.79 },
      ],
    });
    assert.equal(first.ok, true, JSON.stringify(first).slice(0, 250));
    assert.equal(first.applied.length, 2);
    assert.match(first.idempotencyKey, /PRD-PLT-027/);
    assert.equal(first.contract, 'IC-CHN-06');
    assert.equal(first.throughApi, 'PRD-INT-001');
    // a repeat of the same client id applies nothing twice
    const again = await syncFieldRecordsAsync({
      agentCustomerId: agent.id,
      records: [{ clientId: 'fr-1', kind: 'farmer visit', payload: { farmer: 'A smallholder' } }],
    });
    assert.equal(again.applied[0].alreadyApplied, true);
    const rows = await fieldRecordsAsync({ agentCustomerId: agent.id });
    assert.equal(rows.filter((r) => r.clientId === 'fr-1').length, 1, 'applied once');
    // a record the server changed since the download is refused with 409
    const stored = rows.find((r) => r.clientId === 'fr-2');
    await repository('FieldRecord').updateAsync({ ...stored, rowVersion: 3 });
    const conflict = await syncFieldRecordsAsync({
      agentCustomerId: agent.id,
      records: [{ clientId: 'fr-2', kind: 'farmer visit', rowVersion: 0, payload: { farmer: 'Edited offline' } }],
    });
    assert.equal(conflict.conflicts.length, 1, JSON.stringify(conflict).slice(0, 250));
    assert.equal(conflict.conflicts[0].status, 409);
    assert.equal(conflict.conflicts[0].shownToTheAgent, true);
    assert.equal(conflict.conflicts[0].neverOverwritten, true);
    const unchanged = await repository('FieldRecord').getOneAsync((r) => r.clientId === 'fr-2');
    assert.equal(unchanged.payload.farmer, 'Another', 'the server copy is untouched');
    // a record with no client id cannot be applied at all
    const noId = await syncFieldRecordsAsync({
      agentCustomerId: agent.id, records: [{ kind: 'farmer visit' }],
    });
    assert.equal(noId.conflicts[0].status, 400);
  });

  test('AC-CHN-010-02-01', async () => {
    // "the agent has allowed device location access, when a record is captured, then it carries
    //  latitude, longitude and capture time"
    const captured = '2026-11-30T08:15:00.000Z';
    const synced = await syncFieldRecordsAsync({
      agentCustomerId: agent.id,
      records: [{
        clientId: 'fr-loc-1', kind: 'outlet check', latitude: -15.79, longitude: 35.02, capturedOnUtc: captured,
      }],
    });
    const row = synced.applied[0];
    assert.deepEqual(row.coordinates, { latitude: -15.79, longitude: 35.02 });
    assert.equal(row.capturedOnUtc, captured, 'and the capture time');
    assert.equal(row.noLocation, false);
  });

  test('AC-CHN-010-02-02', async () => {
    // "the agent has refused location access, when a record is captured, then it is saved without
    //  coordinates and marked 'no location'"
    const synced = await syncFieldRecordsAsync({
      agentCustomerId: agent.id,
      records: [{ clientId: 'fr-loc-2', kind: 'outlet check' }],
    });
    const row = synced.applied[0];
    assert.equal(row.coordinates, null, 'saved without coordinates');
    assert.equal(row.noLocation, true, 'and marked no location');
    const stored = await repository('FieldRecord').getOneAsync((r) => r.clientId === 'fr-loc-2');
    assert.equal(stored.latitude, null);
    assert.equal(stored.longitude, null);
    assert.equal(stored.noLocation, true);
  });

  test('AC-CHN-010-03-01', async () => {
    // "a record has photos, when it is synced, then the photos are stored and linked to the
    //  record; the record shows which verification steps are complete"
    const synced = await syncFieldRecordsAsync({
      agentCustomerId: agent.id,
      records: [{
        clientId: 'fr-photo-1',
        kind: 'farmer verification',
        latitude: -13.9,
        longitude: 33.7,
        photos: [{ fileName: 'farm.jpg', contentType: 'image/jpeg', bytes: JPEG }],
        verificationSteps: { identity: true, landRecord: true, photo: false },
      }],
    });
    const row = synced.applied[0];
    assert.deepEqual(row.photos, ['farm.jpg'], 'the photo is stored and linked');
    assert.deepEqual(row.verificationStepsComplete.sort(), ['identity', 'landRecord']);
    const stored = await repository('FieldRecord').getOneAsync((r) => r.clientId === 'fr-photo-1');
    assert.deepEqual(stored.photos, ['farm.jpg']);
    assert.equal(stored.verificationSteps.photo, false, 'and the incomplete step shows as incomplete');
  });

  test('AC-CHN-010-03-02', async () => {
    // "CHN has registered the upload context 'field record photo' (own endpoint) with ADM-008
    //  through IC-ADM-08 RegisterUploadContext at installation, when a synced record carries a
    //  photo, then the sync endpoint calls IC-ADM-08 CheckUpload with that context before storing
    //  the photo through IPictureService; a refused photo is not stored, the record is applied
    //  without it and the ADM refusal reason is returned to the app for that photo; CHN keeps no
    //  file-type or size check of its own"
    const contexts = await api.get('/api/admin-console/uploads/contexts');
    const rows = Array.isArray(contexts) ? contexts : (contexts.contexts ?? []);
    const context = rows.find((c) => c.code === 'field-record-photo');
    assert.ok(context, JSON.stringify(rows.map((c) => c.code)).slice(0, 250));
    assert.equal(context.owningFeature, 'PRD-CHN-010');
    assert.equal(context.ownEndpoint, true);
    const synced = await syncFieldRecordsAsync({
      agentCustomerId: agent.id,
      records: [{
        clientId: 'fr-photo-2',
        kind: 'farmer verification',
        photos: [
          { fileName: 'good.jpg', contentType: 'image/jpeg', bytes: JPEG },
          { fileName: 'tool.exe', contentType: 'application/octet-stream', bytes: EXE },
        ],
      }],
    });
    assert.equal(synced.uploadCheckedBy, 'PRD-ADM-008', 'CHN keeps no check of its own');
    assert.equal(synced.uploadContext, 'field-record-photo');
    assert.deepEqual(synced.applied[0].photos, ['good.jpg'], 'the refused photo is not stored');
    assert.equal(synced.refusedPhotos.length, 1);
    assert.equal(synced.refusedPhotos[0].fileName, 'tool.exe');
    assert.ok(synced.refusedPhotos[0].messageKey, 'the ADM refusal reason goes back to the app');
    assert.ok(synced.applied[0].recordId, 'and the record is applied without it');
    assert.match(synced.oneApp, /FIELD-APP/);
  });
});
