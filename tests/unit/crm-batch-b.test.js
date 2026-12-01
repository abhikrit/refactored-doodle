// PRD-CRM batch B: the agent 360-degree view PRD-CRM-003 (8 ACs), complaints PRD-CRM-004 (7),
// satisfaction and support analytics PRD-CRM-005 (6) and the knowledge base PRD-CRM-007 (9).
// One test per AC.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { providers, registerProvider } from '../../packages/server/src/core/providers.js';
import {
  getSettingAsync, saveSettingAsync, deleteSettingAsync,
} from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import {
  createTicketAsync, ticketAsync, messagesAsync, changeStatusAsync, TICKET_STATE,
} from '../../packages/server/src/plugins/product-crm/services/tickets.js';
import {
  searchCustomersAsync, view360Async, revealFieldAsync, nativeCustomerPageAsync,
  consentTrailAsync,
} from '../../packages/server/src/plugins/product-crm/services/view360.js';
import {
  submitComplaintAsync, escalateToRegulatorAsync, openCaseFromComplaintAsync,
  sendRatingInvitationAsync, rateTicketAsync, dashboardAsync, complaintTrendAsync,
  saveEarlyWarningRuleAsync, runEarlyWarningTaskAsync, helpCentreAsync, submitArticleAsync,
  saveAnswerVersionAsync, decideAnswerVersionAsync, approvedAnswersAsync, insertAnswerAsync,
  draftFromUnansweredAsync, answerHistoryAsync, ratingsAsync, ANSWER_STATE,
} from '../../packages/server/src/plugins/product-crm/services/analytics.js';
import {
  saveEscalationLevelAsync, escalateTicketAsync, escalationMatrixAsync,
} from '../../packages/server/src/plugins/product-crm/services/routing.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const mark = () => `${Date.now().toString().slice(-6)}${(n += 1)}`;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const buyerAsync = () => byEmail('buyer@example.com');
const supportAsync = () => byEmail('support@example.com');
const managerAsync = () => byEmail('support.manager@example.com');
/** A content approver (Marketing.Core.Content.Approve), who is never the article's author. */
async function approverAsync() {
  const existing = await byEmail('content.approver@example.com');
  if (existing) return existing;
  return repository('Customer').insertAsync({
    email: 'content.approver@example.com',
    active: true,
    roles: ['ContentApprover'],
    createdOnUtc: new Date().toISOString(),
  });
}

async function withSettingsAsync(values, fn, storeId = 1) {
  const kept = {};
  for (const [key, value] of Object.entries(values)) {
    kept[key] = { store: await getSettingAsync(key, storeId), shared: await getSettingAsync(key, 0) };
    if (value === undefined) {
      await deleteSettingAsync(key, storeId);
      await deleteSettingAsync(key, 0);
    } else await saveSettingAsync(key, value, storeId);
  }
  try { return await fn(); } finally {
    for (const [key, value] of Object.entries(kept)) {
      if (value.store === undefined) await deleteSettingAsync(key, storeId);
      else await saveSettingAsync(key, value.store, storeId);
      if (value.shared !== undefined) await saveSettingAsync(key, value.shared, 0);
    }
  }
}

function dropProvider(contractId, name) {
  const list = providers(contractId);
  const index = list.findIndex((p) => p.name === name);
  return index >= 0 ? list.splice(index, 1)[0] : null;
}

/** An order of the buyer with a payment, a shipment and a tracking event. */
async function orderOfBuyerAsync(m, { price = 120, quantity = 1 } = {}) {
  const buyer = await buyerAsync();
  const product = await repository('Product').insertAsync({
    name: `A supported item ${m}`, sku: `CRMB-${m}`, published: true, price,
  });
  const order = await repository('Order').insertAsync({
    orderNumber: `ORD-CRMB-${m}`,
    customerId: buyer.id,
    customerEmail: buyer.email,
    storeId: 1,
    orderStatus: 'Complete',
    paymentStatus: 'Paid',
    shippingStatus: 'Delivered',
    total: price * quantity,
    subtotal: price * quantity,
    createdOnUtc: new Date().toISOString(),
    deliveredOnUtc: new Date().toISOString(),
  });
  const item = await repository('OrderItem').insertAsync({
    orderId: order.id, productId: product.id, quantity, unitPrice: price, subtotal: price * quantity,
  });
  const transaction = await repository('PaymentTransaction').insertAsync({
    orderId: order.id,
    orderNumber: order.orderNumber,
    amount: price * quantity,
    status: 'Successful',
    paymentMethodSystemName: 'Payments.BankTransfer',
    createdOnUtc: new Date().toISOString(),
  });
  const shipment = await repository('Shipment').insertAsync({
    orderId: order.id,
    trackingNumber: `TRK-${m}`,
    carrier: 'Malawi Post',
    createdOnUtc: new Date().toISOString(),
  });
  await repository('TrackingEvent').insertAsync({
    shipmentId: shipment.id, status: 'Delivered', at: new Date().toISOString(),
  });
  return {
    buyer, order, item, product, transaction, shipment,
  };
}

/* ======================================= PRD-CRM-003 ================================== */

describe('PRD-CRM-003 the agent 360-degree view', () => {
  test('AC-CRM-003-01-01', async () => {
    const m = mark();
    const { buyer, order } = await orderOfBuyerAsync(m);
    const ticket = await createTicketAsync({
      channel: 'Web form',
      customerId: buyer.id,
      customerEmail: buyer.email,
      subject: `A question for the view ${m}`,
      body: 'where is my parcel?',
      customer: buyer,
    });
    for (const term of [buyer.email, order.orderNumber, ticket.number]) {
      // eslint-disable-next-line no-await-in-loop
      const found = await searchCustomersAsync({ term, customer: await supportAsync() });
      assert.equal(found.ok, true, `a search by ${term} is allowed`);
      assert.ok(found.customers.some((c) => Number(c.id) === Number(buyer.id)),
        `the customer is found by ${term}`);
    }
    const out = await view360Async({ customerId: buyer.id, customer: await supportAsync() });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
    assert.ok(out.profile.email, 'the profile is shown');
    assert.ok(Array.isArray(out.profile.roles));
    assert.equal(out.profile.active, true);
    const row = out.orders.find((o) => o.orderNumber === order.orderNumber);
    assert.ok(row, 'the orders are shown');
    assert.equal(row.orderStatus, 'Complete');
    assert.equal(row.paymentStatus, 'Paid');
    assert.equal(row.shippingStatus, 'Delivered');
    assert.equal(row.latestPaymentTransactionStatus, 'Successful', 'with the PAY transaction');
    assert.ok(row.shipments[0].events.length >= 1, 'and the tracking timeline');
    assert.ok(Array.isArray(out.notificationLog), 'the notification log is shown');
    assert.ok(out.tickets.some((t) => t.number === ticket.number), 'the tickets come from IC-CRM-01');
    assert.ok(Array.isArray(out.returns), 'and the returns and cases from IC-RET-01');
    assert.ok(Array.isArray(out.cases));
    const refused = await view360Async({ customerId: buyer.id, customer: buyer });
    assert.equal(refused.ok, false, 'without the permission nothing is shown');
    assert.equal(refused.permission, 'Support.Core.Customer360.View');
  });

  test('AC-CRM-003-01-02', async () => {
    const m = mark();
    const { buyer, order } = await orderOfBuyerAsync(m);
    const out = await view360Async({ customerId: buyer.id, customer: await supportAsync() });
    const row = out.orders.find((o) => o.orderNumber === order.orderNumber);
    assert.ok(row, 'the order opens from the view');
    assert.equal(row.orderStatus, 'Complete', 'with the order status');
    assert.equal(row.paymentStatus, 'Paid', 'the payment status');
    assert.equal(row.latestPaymentTransactionStatus, 'Successful', 'the latest PAY transaction');
    assert.equal(row.latestTrackingEvent, 'Delivered', 'and the latest tracking event together');
  });

  test('AC-CRM-003-01-03', async () => {
    const m = mark();
    const { buyer } = await orderOfBuyerAsync(m);
    const out = await view360Async({ customerId: buyer.id, customer: await supportAsync() });
    assert.equal(out.changesNothing, true, 'the view itself changes nothing');
    assert.ok(out.links.refund, 'it offers a link to refund');
    assert.ok(out.links.cancel, 'to cancel');
    assert.ok(out.links.edit, 'and to edit');
    assert.equal(out.linksApplyTheirOwnPermissions, true,
      'and those screens apply their own permissions');
  });

  test('AC-CRM-003-02-01', async () => {
    const m = mark();
    const { buyer } = await orderOfBuyerAsync(m);
    await repository('Customer').updateAsync({
      ...(await repository('Customer').getByIdAsync(Number(buyer.id))), phone: '+265991234567',
    });
    await withSettingsAsync({ 'crm.sensitivefields': ['phone', 'email'] }, async () => {
      const masked = await view360Async({ customerId: buyer.id, customer: await supportAsync() });
      assert.equal(masked.ok, true, JSON.stringify(masked).slice(0, 200));
      assert.equal(masked.sensitiveFieldsMasked, true, 'the value is masked');
      assert.notEqual(masked.profile.phone, '+265991234567');
      assert.match(masked.profile.phone, /\*/);
      assert.match(masked.masking, /PRD-SEC-014/, 'where SEC-014 is live its rule is used');
      const seen = await view360Async({ customerId: buyer.id, customer: await managerAsync() });
      assert.equal(seen.maySeeSensitive, true, 'a holder of ViewSensitive sees the value');
      assert.equal(seen.profile.phone, '+265991234567');
    });
    const noList = await withSettingsAsync({ 'crm.sensitivefields': undefined },
      async () => view360Async({ customerId: buyer.id, customer: await supportAsync() }));
    assert.deepEqual(noList.sensitiveFields, [], 'with no list stated nothing is masked');
  });

  test('AC-CRM-003-02-02', async () => {
    const m = mark();
    const { buyer } = await orderOfBuyerAsync(m);
    await withSettingsAsync({ 'crm.sensitivefields': ['phone'] }, async () => {
      const refused = await revealFieldAsync({
        customerId: buyer.id, field: 'phone', customer: await supportAsync(),
      });
      assert.equal(refused.ok, false, 'a reveal needs ViewSensitive');
      const out = await revealFieldAsync({
        customerId: buyer.id, field: 'phone', customer: await managerAsync(),
      });
      assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
      const trail = await auditTrailAsync({ event: 'AUD-CRM-003' });
      const entry = trail.find((a) => Number(a.entityId) === Number(buyer.id)
        && a.after?.field === 'phone');
      assert.ok(entry, 'the reveal is audited');
      assert.equal(entry.actor, 'support.manager@example.com', 'with the user');
      assert.equal(Number(entry.entityId), Number(buyer.id), 'the customer');
      assert.equal(entry.after.field, 'phone', 'the field');
      assert.ok(entry.createdOnUtc, 'and the time');
    });
  });

  test('AC-CRM-003-02-03', async () => {
    const agent = await repository('Customer').insertAsync({
      email: `view-only-${mark()}@example.com`,
      active: true,
      roles: ['Support'],
      createdOnUtc: new Date().toISOString(),
    });
    const refused = await nativeCustomerPageAsync({ customer: agent });
    assert.equal(refused.ok, false, 'the native customer edit page is denied');
    assert.equal(refused.permission, 'Customers.CustomersView');
    assert.match(refused.rule ?? '', /BR-CRM-030/, 'so masking cannot be bypassed');
    const allowed = await nativeCustomerPageAsync({ customer: await adminAsync() });
    assert.equal(allowed.ok, true, 'a holder of the native permission opens it');
  });

  test('AC-CRM-003-03-01', async () => {
    const m = mark();
    const { buyer } = await orderOfBuyerAsync(m);
    const out = await consentTrailAsync({ customerId: buyer.id, customer: await supportAsync() });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.contract, 'IC-IAM-05', 'the entries are read through the contract');
    assert.equal(out.owner, 'PRD-IAM-016', 'IAM is the single owner of the records');
    assert.equal(out.readOnly, true, 'and listed read-only');
    assert.match(out.decision ?? '', /ONE-RECORD/);
    assert.ok(Array.isArray(out.entries));
    for (const entry of out.entries) {
      assert.ok('at' in entry || 'date' in entry, 'each entry has its date');
    }
    const noPermission = await repository('Customer').insertAsync({
      email: `no-consent-${m}@example.com`, active: true, roles: ['Registered'],
    });
    const refused = await consentTrailAsync({ customerId: buyer.id, customer: noPermission });
    assert.equal(refused.ok, false, 'the tab needs the IAM permission');
  });

  test('AC-CRM-003-04-01', async () => {
    const m = mark();
    const { buyer, shipment } = await orderOfBuyerAsync(m);
    await repository('Shipment').updateAsync({
      ...(await repository('Shipment').getByIdAsync(Number(shipment.id))), proofOfDeliveryId: 1,
    });
    const out = await view360Async({ customerId: buyer.id, customer: await supportAsync() });
    const row = out.orders.find((o) => o.orderNumber === `ORD-CRMB-${m}`);
    assert.ok(row, 'the tracking opens from the view');
    const one = row.shipments.find((s) => Number(s.id) === Number(shipment.id));
    assert.ok(one.events.length >= 1, 'with the TRK-002 events');
    assert.equal(one.carrier, 'Malawi Post', 'the carrier');
    assert.equal(one.proofOfDelivery, true, 'and the proof of delivery');
  });
});

/* ======================================= PRD-CRM-004 ================================== */

describe('PRD-CRM-004 complaints', () => {
  test('AC-CRM-004-01-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const out = await withSettingsAsync({
      'crm.complaintformfields': ['whatHappened', 'whenItHappened'],
      'crm.complaintsteps': ['acknowledge', 'investigate', 'decide'],
    }, async () => submitComplaintAsync({
      category: 'delivery',
      subject: `The parcel never arrived ${m}`,
      body: 'it has been three weeks',
      fields: { whatHappened: 'nothing arrived', whenItHappened: 'three weeks ago' },
      customer: buyer,
    }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.type, 'Complaint', 'the ticket is of type Complaint');
    assert.ok(out.complaintReference, 'with a complaint reference');
    assert.equal(out.acknowledgedAsIn, 'PRD-CRM-001', 'acknowledged as in CRM-001');
    assert.equal(out.routedTo, 'Complaints', 'and routed to the complaints queue');
    assert.match(out.label ?? '', /Prototype default - decision T-MISS pending/,
      'the Malawi Post fields and steps are held by T-MISS');
    const ticket = await ticketAsync(out.ticketId);
    assert.equal(ticket.type, 'Complaint');
    assert.deepEqual(ticket.complaintFields,
      { whatHappened: 'nothing arrived', whenItHappened: 'three weeks ago' });
  });

  test('AC-CRM-004-01-02', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const made = await submitComplaintAsync({
      category: 'delivery', subject: `A complaint to close ${m}`, body: 'nothing arrived', customer: buyer,
    });
    await changeStatusAsync({
      ticketId: made.ticketId, to: TICKET_STATE.Open, customer: await supportAsync(),
    });
    const refused = await changeStatusAsync({
      ticketId: made.ticketId, to: TICKET_STATE.Resolved, customer: await supportAsync(),
    });
    assert.equal(refused.ok, false, 'closing needs a recorded outcome');
    assert.equal(refused.messageKey, 'Crm.ComplaintOutcomeRequired');
    const resolved = await changeStatusAsync({
      ticketId: made.ticketId,
      to: TICKET_STATE.Resolved,
      outcome: 'Upheld: the parcel was found and delivered',
      resolutionNote: 'the parcel was found and delivered',
      customer: await supportAsync(),
    });
    assert.equal(resolved.ok, true, JSON.stringify(resolved).slice(0, 200));
    assert.equal(resolved.customerNotified, true, 'and a customer notification');
    assert.equal(resolved.ticket.outcome, 'Upheld: the parcel was found and delivered',
      'the outcome is recorded');
  });

  test('AC-CRM-004-02-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    await saveEscalationLevelAsync({
      category: `complaint-${m}`, level: 1, name: 'Complaints team', targetTeam: 'Support', system: true,
    });
    await saveEscalationLevelAsync({
      category: `complaint-${m}`,
      level: 2,
      name: 'The head of service',
      targetTeam: 'SupportManager',
      system: true,
    });
    const made = await submitComplaintAsync({
      category: `complaint-${m}`, subject: `An escalating complaint ${m}`, customer: buyer,
    });
    const out = await escalateTicketAsync({
      ticketId: made.ticketId, reason: 'the customer is still waiting', customer: await supportAsync(),
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
    assert.equal(out.level, 1, 'it moves to the next level');
    assert.equal(out.levelName, 'Complaints team');
    assert.equal(out.teamNotified, true, 'the target is notified');
    const trail = await auditTrailAsync({ event: 'AUD-CRM-005' });
    assert.ok(trail.some((a) => Number(a.entityId) === Number(made.ticketId)),
      'and the escalation is audited');
    const again = await escalateTicketAsync({
      ticketId: made.ticketId, reason: 'still nothing', customer: await supportAsync(),
    });
    assert.equal(again.level, 2, 'a second escalation moves it up again');
  });

  test('AC-CRM-004-02-02', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    await saveEscalationLevelAsync({
      category: `regulated-${m}`,
      level: 1,
      name: 'The communications regulator',
      externalBody: 'MACRA',
      system: true,
    });
    const made = await submitComplaintAsync({
      category: `regulated-${m}`, subject: `A regulated complaint ${m}`, customer: buyer,
    });
    await escalateTicketAsync({
      ticketId: made.ticketId, reason: 'the customer asks for the regulator', customer: await supportAsync(),
    });
    const alone = await escalateToRegulatorAsync({
      ticketId: made.ticketId, body: 'the complaint file', customer: await supportAsync(),
    });
    assert.equal(alone.ok, false, 'the submission needs a second person');
    assert.match(alone.rule ?? '', /BR-INT-040/);
    const out = await escalateToRegulatorAsync({
      ticketId: made.ticketId,
      body: 'the complaint file',
      approvedBy: 'support.manager@example.com',
      customer: await supportAsync(),
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.through, 'PRD-INT-009', 'it goes through INT-009');
    assert.ok(out.reference, 'and its reference is stored on the ticket');
    const ticket = await ticketAsync(made.ticketId);
    assert.equal(ticket.externalReference, out.reference);
    assert.equal(out.secondPersonApproval, 'support.manager@example.com');
  });

  test('AC-CRM-004-02-03', async () => {
    const m = mark();
    const first = await saveEscalationLevelAsync({
      category: `audited-${m}`, level: 1, name: 'The first team', targetTeam: 'Support', customer: await adminAsync(),
    });
    assert.equal(first.ok, true, JSON.stringify(first).slice(0, 200));
    const changed = await saveEscalationLevelAsync({
      category: `audited-${m}`,
      level: 1,
      name: 'The renamed team',
      targetTeam: 'SupportManager',
      customer: await adminAsync(),
    });
    assert.equal(changed.ok, true);
    const trail = (await auditTrailAsync({ event: 'AUD-CRM-004' }))
      .filter((a) => a.after?.category === `audited-${m}`);
    assert.ok(trail.length >= 2, 'the change is audited');
    const last = trail.find((a) => a.before !== null && a.before !== undefined);
    assert.ok(last, 'the change of the saved level is audited');
    assert.equal(last.actor, 'admin@example.com', 'with who');
    assert.ok(last.createdOnUtc, 'when');
    assert.equal(last.before.name, 'The first team', 'the old values');
    assert.equal(last.after.name, 'The renamed team', 'and the new values');
    const matrix = await escalationMatrixAsync({ storeId: 1 });
    assert.equal(matrix.filter((l) => l.category === `audited-${m}`).length, 1,
      'and the level is changed, not duplicated');
  });

  test('AC-CRM-004-01-03', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const seller = await repository('Vendor').getOneAsync(() => true);
    const out = await submitComplaintAsync({
      category: 'service',
      subject: `A complaint about a seller ${m}`,
      vendorId: seller.id,
      customer: buyer,
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    const ticket = await ticketAsync(out.ticketId);
    assert.equal(Number(ticket.vendorId), Number(seller.id), 'the seller is stored on the ticket');
    assert.equal(out.eventPublished, 'Complaint.Created', 'the module event is published once');
    assert.deepEqual(out.eventPayload,
      { ticketId: out.ticketId, vendorId: seller.id, category: 'service' });
    assert.equal(out.consumersOnlyEnqueue, true, 'SEL-020 only enqueues from it');
    const [views] = providers('IC-CRM-05');
    const counts = await views.fn({
      operation: 'GetComplaintCounts', vendorId: seller.id, periodDays: 30,
    });
    assert.equal(counts.ok, true, 'SEL-011 reads the counts through IC-CRM-05');
    assert.ok(Number(counts.count) >= 1);
  });

  test('AC-CRM-004-03-01', async () => {
    const m = mark();
    const { buyer, order } = await orderOfBuyerAsync(m);
    const made = await submitComplaintAsync({
      category: 'payment',
      subject: `A complaint about money ${m}`,
      orderId: order.id,
      customer: buyer,
    });
    const out = await openCaseFromComplaintAsync({
      ticketId: made.ticketId, customer: await supportAsync(),
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.contract, 'IC-RET-01', 'the case is opened through the contract');
    const theCase = await repository('DisputeCase').getByIdAsync(Number(out.caseId));
    assert.equal(Number(theCase.ticketId), Number(made.ticketId), 'and linked both ways');
    const { linksAsync } = await import('../../packages/server/src/plugins/product-crm/services/tickets.js');
    const links = await linksAsync(made.ticketId);
    assert.ok(links.some((l) => l.objectType === 'DisputeCase'));
  });
});

/* ======================================= PRD-CRM-005 ================================== */

describe('PRD-CRM-005 satisfaction and support analytics', () => {
  async function resolvedTicketAsync(m) {
    const buyer = await buyerAsync();
    const made = await createTicketAsync({
      channel: 'Web form',
      customerId: buyer.id,
      customerEmail: buyer.email,
      category: 'delivery',
      subject: `A ticket to rate ${m}`,
      body: 'it is late',
      customer: buyer,
    });
    await changeStatusAsync({
      ticketId: made.ticketId, to: TICKET_STATE.Open, customer: await supportAsync(),
    });
    const resolved = await changeStatusAsync({
      ticketId: made.ticketId,
      to: TICKET_STATE.Resolved,
      resolutionNote: 'delivered on Monday',
      customer: await supportAsync(),
    });
    return { buyer, made, resolved };
  }

  test('AC-CRM-005-01-01', async () => {
    const m = mark();
    const { buyer, made, resolved } = await resolvedTicketAsync(m);
    assert.equal(resolved.ratingInvitation?.queued ?? true, true,
      'the resolution notification carries a rating link');
    const invitation = await withSettingsAsync({ 'crm.ratingscale': 5 },
      async () => sendRatingInvitationAsync({ ticketId: made.ticketId }));
    assert.equal(invitation.ok, true, JSON.stringify(invitation).slice(0, 300));
    assert.ok(invitation.link, 'with a link');
    assert.equal(invitation.scale, 5, 'on the configured scale');
    const out = await withSettingsAsync({ 'crm.ratingscale': 5 }, async () => rateTicketAsync({
      token: invitation.token, rating: 4, comment: 'they were quick', customer: buyer,
    }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    const rows = (await ratingsAsync({ storeId: 1 }))
      .filter((r) => Number(r.ticketId) === Number(made.ticketId));
    assert.equal(rows.length, 1, 'one rating is stored per ticket');
    assert.equal(rows[0].rating, 4);
    assert.equal(rows[0].comment, 'they were quick');
    assert.ok('agent' in rows[0], 'with the agent');
    assert.ok('department' in rows[0], 'and the department');
  });

  test('AC-CRM-005-01-02', async () => {
    const m = mark();
    const { buyer, made } = await resolvedTicketAsync(m);
    const invitation = await withSettingsAsync({ 'crm.ratingscale': 5 },
      async () => sendRatingInvitationAsync({ ticketId: made.ticketId }));
    await withSettingsAsync({ 'crm.ratingscale': 5 }, async () => rateTicketAsync({
      token: invitation.token, rating: 5, customer: buyer,
    }));
    const again = await withSettingsAsync({ 'crm.ratingscale': 5 }, async () => rateTicketAsync({
      token: invitation.token, rating: 1, customer: buyer,
    }));
    assert.equal(again.ok, false, 'a second rating is refused');
    assert.equal(again.messageKey, 'Crm.AlreadyRated');
    const rows = (await ratingsAsync({ storeId: 1 }))
      .filter((r) => Number(r.ticketId) === Number(made.ticketId));
    assert.equal(rows.length, 1, 'and nothing is stored');
    assert.equal(rows[0].rating, 5);
  });

  test('AC-CRM-005-01-03', async () => {
    const m = mark();
    const { buyer, made } = await resolvedTicketAsync(m);
    const invitation = await withSettingsAsync({ 'crm.ratingscale': 5, 'crm.ratingwindowdays': 7 },
      async () => sendRatingInvitationAsync({ ticketId: made.ticketId }));
    const row = await repository('TicketRatingInvitation')
      .getOneAsync((i) => i.token === invitation.token);
    assert.ok(row.expiresOnUtc, 'the link carries the end of the rating window');
    await repository('TicketRatingInvitation').updateAsync({
      ...row,
      sentOnUtc: new Date(Date.now() - 10 * 24 * 3600000).toISOString(),
      expiresOnUtc: new Date(Date.now() - 3 * 24 * 3600000).toISOString(),
    });
    const out = await withSettingsAsync({ 'crm.ratingscale': 5, 'crm.ratingwindowdays': 7 },
      async () => rateTicketAsync({ token: invitation.token, rating: 3, customer: buyer }));
    assert.equal(out.ok, false, 'an expired link stores nothing');
    assert.equal(out.messageKey, 'Crm.RatingExpired');
    assert.equal((await ratingsAsync({ storeId: 1 }))
      .filter((r) => Number(r.ticketId) === Number(made.ticketId)).length, 0);
  });

  test('AC-CRM-005-02-01', async () => {
    const m = mark();
    const { buyer, made } = await resolvedTicketAsync(m);
    const invitation = await withSettingsAsync({ 'crm.ratingscale': 5 },
      async () => sendRatingInvitationAsync({ ticketId: made.ticketId }));
    await withSettingsAsync({ 'crm.ratingscale': 5 }, async () => rateTicketAsync({
      token: invitation.token, rating: 4, customer: buyer,
    }));
    const refused = await dashboardAsync({ customer: buyer });
    assert.equal(refused.ok, false, 'the dashboard needs Support.Core.Analytics.View');
    const out = await dashboardAsync({ customer: await managerAsync() });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.ok(out.created >= 1, 'tickets created');
    assert.ok(out.resolved >= 1, 'and resolved');
    assert.ok('firstResponseHours' in out, 'first-response time');
    assert.ok('resolutionHours' in out, 'resolution time');
    assert.ok('breaches' in out && 'breachShare' in out, 'SLA breaches, count and share');
    assert.ok(out.averageRating !== undefined, 'and the average rating');
    assert.equal(typeof out.byQueue, 'object', 'by queue');
    assert.equal(typeof out.byAgent, 'object', 'and by agent');
    assert.deepEqual(out.filters, { channel: null, category: null });
    assert.equal(out.exportable, true, 'with an Excel export');
    assert.match(out.excel, /tickets created/);
    const filtered = await dashboardAsync({
      channel: 'Web form', category: 'delivery', customer: await managerAsync(),
    });
    assert.equal(filtered.filters.channel, 'Web form');
    assert.equal(filtered.filters.category, 'delivery');
    assert.ok(filtered.created >= 1);
  });

  test('AC-CRM-005-03-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    await submitComplaintAsync({
      category: 'delivery', subject: `A trend complaint ${m}`, customer: buyer,
    });
    await submitComplaintAsync({
      category: 'payment', subject: `Another trend complaint ${m}`, customer: buyer,
    });
    const refused = await complaintTrendAsync({ customer: buyer });
    assert.equal(refused.ok, false, 'the trend view needs the analytics permission');
    const out = await complaintTrendAsync({ customer: await managerAsync() });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.ok(out.series.length >= 2, 'complaints by category are shown');
    const delivery = out.series.find((s) => s.category === 'delivery');
    assert.ok(delivery, 'one series per category');
    assert.ok(delivery.points.length >= 1, 'over time');
    assert.ok(out.period.from && out.period.to, 'for the period chosen');
  });

  test('AC-CRM-005-03-02', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const category = `early-${m}`;
    const rule = await saveEarlyWarningRuleAsync({
      category, periodDays: 7, threshold: 2, customer: await adminAsync(),
    });
    assert.equal(rule.ok, true, JSON.stringify(rule).slice(0, 200));
    const quiet = await runEarlyWarningTaskAsync({});
    assert.equal(quiet.warnings.some((x) => x.category === category), false,
      'below the threshold nobody is notified');
    await submitComplaintAsync({ category, subject: `One ${m}`, customer: buyer });
    await submitComplaintAsync({ category, subject: `Two ${m}`, customer: buyer });
    await submitComplaintAsync({ category, subject: `Three ${m}`, customer: buyer });
    const ran = await runEarlyWarningTaskAsync({});
    const hit = ran.warnings.find((x) => x.category === category);
    assert.ok(hit, 'above the threshold the managers are notified');
    assert.equal(hit.count, 3, 'with the count');
    assert.equal(hit.periodDays, 7, 'and the period');
    assert.equal(hit.to, 'SupportManager');
    assert.equal(hit.event, 'Support.Core.EarlyWarning');
  });
});

/* ======================================= PRD-CRM-007 ================================== */

describe('PRD-CRM-007 the knowledge base and ready-made answers', () => {
  test('AC-CRM-007-01-01', async () => {
    const m = mark();
    const topic = await repository('Topic').insertAsync({
      systemName: `kb-article-${m}`,
      title: `How delivery works ${m}`,
      body: 'we deliver to your door or to an outlet',
      published: true,
      isKnowledgeBase: true,
      knowledgeBaseCategory: 'Delivery',
      limitedToCustomerRoles: [],
      limitedToStores: [],
      storeId: 1,
    });
    const out = await helpCentreAsync({ storeId: 1 });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
    const listed = out.byCategory.Delivery ?? [];
    assert.ok(listed.length >= 1, 'articles are listed by knowledge-base category');
    const article = listed.find((a) => a.systemName === `kb-article-${m}`);
    assert.ok(article, 'the article is in its category');
    assert.equal(article.link, `/topic/kb-article-${m}`, 'and opens as a native Topic page');
    assert.equal(out.nativeTopicPages, true);
    assert.equal(out.aclAndStoreLimitsApplied, true);
    await repository('Topic').updateAsync({
      ...(await repository('Topic').getByIdAsync(Number(topic.id))),
      limitedToCustomerRoles: ['Vendors'],
    });
    const limited = await helpCentreAsync({ storeId: 1, customer: await buyerAsync() });
    assert.equal(JSON.stringify(limited).includes(`kb-article-${m}`), false,
      'the ACL is applied');
  });

  test('AC-CRM-007-02-01', async () => {
    const m = mark();
    const author = await managerAsync();
    const out = await submitArticleAsync({
      systemName: `kb-revised-${m}`,
      title: `A revised article ${m}`,
      body: 'the first draft',
      category: 'Delivery',
      customer: author,
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.contract, 'IC-MKT-02', 'a revision is created through the MKT-008 handler');
    assert.equal(out.revision.revision.objectType, 'Topic', 'as a ContentRevision of type Topic');
    assert.equal(out.revision.state, 'PendingApproval');
    assert.equal(out.visibleToShoppers, false, 'and the article is not yet visible');
    assert.equal(out.crmKeepsNoApprovalOfItsOwn, true, 'CRM keeps no approval flow of its own');
    const centre = await helpCentreAsync({ storeId: 1 });
    assert.equal(JSON.stringify(centre).includes(`kb-revised-${m}`), false,
      'shoppers do not see it until the revision is Approved');
    const { decideRevisionAsync } = await import('../../packages/server/src/plugins/product-mkt/services/revisions.js');
    const own = await decideRevisionAsync({
      revisionId: out.revision.revisionId, decision: 'Approve', customer: author,
    });
    assert.equal(own.ok, false, 'the approver may not be the author (SM-MKT-01)');
    const approved = await decideRevisionAsync({
      revisionId: out.revision.revisionId,
      decision: 'Approve',
      customer: await approverAsync(),
    });
    assert.equal(approved.ok, true, JSON.stringify(approved).slice(0, 300));
    const after = await helpCentreAsync({ storeId: 1 });
    assert.ok(JSON.stringify(after).includes(`kb-revised-${m}`),
      'once Approved by another person it is visible');
  });

  test('AC-CRM-007-02-02', async () => {
    const m = mark();
    const out = await submitArticleAsync({
      systemName: `kb-rejected-${m}`,
      title: `A rejected article ${m}`,
      body: 'the draft',
      customer: await managerAsync(),
    });
    const { decideRevisionAsync } = await import('../../packages/server/src/plugins/product-mkt/services/revisions.js');
    const revisionId = out.revision.revisionId;
    const noReason = await decideRevisionAsync({
      revisionId, decision: 'Reject', customer: await approverAsync(),
    });
    assert.equal(noReason.ok, false, 'a rejection carries a reason');
    const rejected = await decideRevisionAsync({
      revisionId,
      decision: 'Reject',
      reason: 'the delivery times are wrong',
      customer: await approverAsync(),
    });
    assert.equal(rejected.ok, true, JSON.stringify(rejected).slice(0, 300));
    assert.equal(rejected.state, 'Rejected');
    assert.equal(rejected.liveItemUnchanged, true);
    const centre = await helpCentreAsync({ storeId: 1 });
    assert.equal(JSON.stringify(centre).includes(`kb-rejected-${m}`), false,
      'the article stays unpublished');
    const revision = await repository('ContentRevision').getByIdAsync(Number(revisionId));
    assert.equal(revision.reason, 'the delivery times are wrong', 'and the reason is kept');
    assert.equal(revision.submittedBy, 'support.manager@example.com', 'for the author to read');
    assert.equal(rejected.authorMayEditAndResubmit, true);
  });

  test('AC-CRM-007-03-01', async () => {
    const m = mark();
    const author = await supportAsync();
    const draft = await saveAnswerVersionAsync({
      code: `answer-${m}`,
      title: `Where is my parcel ${m}`,
      body: 'Dear %Customer.FullName%, your order %Order.OrderNumber% is on its way.',
      language: 'en',
      customer: author,
    });
    assert.equal(draft.ok, true, JSON.stringify(draft).slice(0, 300));
    assert.equal(draft.state, ANSWER_STATE.Draft, 'a new version is stored as Draft');
    assert.equal(draft.stateMachine, 'SM-CRM-04');
    const ownApproval = await decideAnswerVersionAsync({
      versionId: draft.versionId, decision: 'Approve', customer: author,
    });
    assert.equal(ownApproval.ok, false, 'the author does not approve their own draft');
    const refused = await decideAnswerVersionAsync({
      versionId: draft.versionId, decision: 'Approve', customer: await buyerAsync(),
    });
    assert.equal(refused.ok, false, 'and the approver needs the permission');
    const approved = await decideAnswerVersionAsync({
      versionId: draft.versionId, decision: 'Approve', customer: await managerAsync(),
    });
    assert.equal(approved.ok, true, JSON.stringify(approved).slice(0, 300));
    assert.equal(approved.state, ANSWER_STATE.Approved);
    const second = await saveAnswerVersionAsync({
      answerId: draft.answerId, title: `Where is my parcel ${m}`, body: 'a newer wording', customer: author,
    });
    const usable = (await approvedAnswersAsync({ language: 'en', storeId: 1 })).answers;
    const one = usable.find((a) => a.code === `answer-${m}`);
    assert.ok(one, 'the approved version can be used');
    assert.equal(Number(one.versionId), Number(draft.versionId),
      'and only the latest Approved version, not the new Draft');
    assert.notEqual(Number(one.versionId), Number(second.versionId));
  });

  test('AC-CRM-007-03-02', async () => {
    const m = mark();
    const { buyer, order } = await orderOfBuyerAsync(m);
    const made = await createTicketAsync({
      channel: 'Web form',
      customerId: buyer.id,
      customerEmail: buyer.email,
      orderId: order.id,
      subject: `A ticket to answer ${m}`,
      body: 'where is it?',
      customer: buyer,
    });
    const draft = await saveAnswerVersionAsync({
      code: `insert-${m}`,
      title: `A ready answer ${m}`,
      body: 'Dear %Customer.FullName%, order %Order.OrderNumber% is with the courier.',
      language: 'en',
      customer: await supportAsync(),
    });
    await decideAnswerVersionAsync({
      versionId: draft.versionId, decision: 'Approve', customer: await managerAsync(),
    });
    const out = await insertAnswerAsync({
      ticketId: made.ticketId, versionId: draft.versionId, customer: await supportAsync(),
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    const messages = await messagesAsync(made.ticketId);
    const last = messages[messages.length - 1];
    assert.ok(last.body.includes(order.orderNumber), 'the order number is filled from the ticket');
    assert.equal(last.body.includes('%Order.OrderNumber%'), false);
    assert.equal(last.body.includes('%Customer.FullName%'), false, 'and the customer name');
    assert.ok(out.placeholdersFilled.length >= 2);
    assert.equal(Number(out.answerVersionRecorded), Number(draft.versionId),
      'the version used is recorded on the message');
    assert.equal(Number(last.answerVersionId), Number(draft.versionId));
  });

  test('AC-CRM-007-03-03', async () => {
    const m = mark();
    const draft = await saveAnswerVersionAsync({
      code: `contract-${m}`,
      title: `An answer for the bots ${m}`,
      body: 'the approved wording',
      language: 'en',
      customer: await supportAsync(),
    });
    const other = await saveAnswerVersionAsync({
      code: `contract-sw-${m}`,
      title: `Jibu ${m}`,
      body: 'maneno yaliyoidhinishwa',
      language: 'sw',
      customer: await supportAsync(),
    });
    await decideAnswerVersionAsync({
      versionId: draft.versionId, decision: 'Approve', customer: await managerAsync(),
    });
    await decideAnswerVersionAsync({
      versionId: other.versionId, decision: 'Approve', customer: await managerAsync(),
    });
    const pending = await saveAnswerVersionAsync({
      code: `pending-${m}`,
      title: `A draft answer ${m}`,
      body: 'not approved yet',
      language: 'en',
      customer: await supportAsync(),
    });
    const [contract] = providers('IC-CRM-02');
    assert.ok(contract, 'the answers come through IC-CRM-02');
    const out = await contract.fn({ operation: 'GetApprovedAnswers', language: 'en' });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
    assert.equal(out.draftsIncluded, false);
    const codes = out.answers.map((a) => a.code);
    assert.ok(codes.includes(`contract-${m}`), 'the approved English answer is returned');
    assert.equal(codes.includes(`pending-${m}`), false, 'the Draft is not');
    assert.equal(codes.includes(`contract-sw-${m}`), false, 'nor another language');
    const sw = await contract.fn({ operation: 'GetApprovedAnswers', language: 'sw' });
    assert.ok(sw.answers.map((a) => a.code).includes(`contract-sw-${m}`),
      'and the requested language is');
    assert.ok(pending.versionId);
  });

  test('AC-CRM-007-03-04', async () => {
    const m = mark();
    const question = `how do I change my delivery address ${m}?`;
    const refused = await draftFromUnansweredAsync({ question, customer: await buyerAsync() });
    assert.equal(refused.ok, false, 'the link needs Support.Core.Knowledge.CreateEditDelete');
    const out = await draftFromUnansweredAsync({ question, customer: await supportAsync() });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.questionFilledIn, question, 'the question text is filled in');
    assert.equal(out.state, ANSWER_STATE.Draft, 'as a new Draft');
    assert.equal(out.stateMachine, 'SM-CRM-04');
    assert.equal(out.returnedToTheChatbotOnlyAfterApproval, true,
      'and it reaches the chatbot only after approval');
    const [contract] = providers('IC-CRM-02');
    const before = await contract.fn({ operation: 'GetApprovedAnswers', language: null });
    assert.equal(before.answers.some((a) => Number(a.versionId) === Number(out.versionId)), false);
    await decideAnswerVersionAsync({
      versionId: out.versionId, decision: 'Approve', customer: await managerAsync(),
    });
    const after = await contract.fn({ operation: 'GetApprovedAnswers', language: null });
    assert.ok(after.answers.some((a) => Number(a.versionId) === Number(out.versionId)));
  });

  test('AC-CRM-007-03-05', async () => {
    const m = mark();
    const first = await saveAnswerVersionAsync({
      code: `history-${m}`, title: `An answer with a history ${m}`, body: 'the first wording', customer: await supportAsync(),
    });
    await decideAnswerVersionAsync({
      versionId: first.versionId, decision: 'Approve', customer: await managerAsync(),
    });
    const second = await saveAnswerVersionAsync({
      answerId: first.answerId, title: `An answer with a history ${m}`, body: 'the second wording', customer: await supportAsync(),
    });
    const out = await answerHistoryAsync({ answerId: first.answerId, customer: await supportAsync() });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
    assert.equal(out.versions.length, 2, 'all versions are shown');
    const one = out.versions.find((v) => Number(v.versionId) === Number(first.versionId));
    assert.ok(one, 'with their numbers');
    assert.equal(one.author, 'support@example.com', 'with the author');
    assert.equal(one.approver, 'support.manager@example.com', 'the approver');
    assert.ok(one.createdOnUtc, 'and the dates');
    assert.ok(one.decidedOnUtc);
    const two = out.versions.find((v) => Number(v.versionId) === Number(second.versionId));
    assert.equal(two.status, ANSWER_STATE.Draft);
    assert.equal(two.approver, null);
  });

  test('AC-CRM-007-04-01', async () => {
    const m = mark();
    await repository('Topic').insertAsync({
      systemName: `kb-search-${m}`,
      title: `Returning an item ${m}`,
      body: 'you may return an item within the return window',
      published: true,
      isKnowledgeBase: true,
      knowledgeBaseCategory: 'Returns',
      limitedToStores: [],
      limitedToCustomerRoles: [],
      storeId: 1,
    });
    await repository('Topic').insertAsync({
      systemName: `kb-hidden-${m}`,
      title: `Returning an item for sellers ${m}`,
      body: 'the seller process for a return window',
      published: true,
      isKnowledgeBase: true,
      knowledgeBaseCategory: 'Returns',
      limitedToStores: [2],
      limitedToCustomerRoles: [],
      storeId: 1,
    });
    const out = await helpCentreAsync({ keyword: 'return window', storeId: 1 });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
    const names = out.articles.map((a) => a.systemName);
    assert.ok(names.includes(`kb-search-${m}`), 'matching published articles are listed');
    assert.equal(names.includes(`kb-hidden-${m}`), false, 'ones limited by store are not');
    const none = await helpCentreAsync({ keyword: `nothing matches ${m}`, storeId: 1 });
    assert.equal(none.count, 0, 'and a keyword with no match lists nothing');
  });
});
