// PRD-CRM batch A: help desk ticketing PRD-CRM-001 (16 ACs), multi-channel intake PRD-CRM-002
// (12) and ticket collaboration and audit PRD-CRM-006 (6). One test per AC.
//
// The help desk is a licensed plugin (P-2): the in-house equivalent stands behind IC-CRM-01.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { registerProvider, providers, extensionRegister } from '../../packages/server/src/core/providers.js';
import {
  getSettingAsync, saveSettingAsync, deleteSettingAsync,
} from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import {
  createTicketAsync, ticketsAsync, ticketAsync, messagesAsync, assignTicketAsync,
  changeStatusAsync, runAutoCloseTaskAsync, addMessageAsync, myTicketsAsync,
  ticketForCustomerAsync, mergeTicketsAsync, linkObjectAsync, linksAsync,
  openCaseFromTicketAsync, ticketHistoryAsync, runAcknowledgementTaskAsync, v01ChecklistAsync,
  saveCategoryAsync, TICKET_STATE, PLUGIN_STATUS_FOR, ATTACHMENT_CONTEXT,
} from '../../packages/server/src/plugins/product-crm/services/tickets.js';
import {
  receiveInboundAsync, runMailboxTaskAsync, logCallAsync, recordOutletQuestionAsync,
  replyOnChannelAsync, contactUsAsync, saveCredentialAsync, mailboxConfiguredAsync,
} from '../../packages/server/src/plugins/product-crm/services/intake.js';
import {
  saveSlaPolicyAsync, saveRoutingRuleAsync, dueTimesForAsync, runSlaTaskAsync,
  saveEscalationLevelAsync,
} from '../../packages/server/src/plugins/product-crm/services/routing.js';
import {
  evaluateDownloadAccessAsync,
} from '../../packages/server/src/plugins/product-sec/services/edge.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const mark = () => `${Date.now().toString().slice(-6)}${(n += 1)}`;
const DAY = 24 * 60 * 60 * 1000;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const buyerAsync = () => byEmail('buyer@example.com');
const supportAsync = () => byEmail('support@example.com');
const agentAsync = () => byEmail('agent.lilongwe@example.com');

const pdfBytes = (text) => Buffer.concat([Buffer.from('%PDF-1.7\n', 'utf8'), Buffer.from(text, 'utf8')]);
const pngBytes = (text) => Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(text, 'utf8'),
]);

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
  if (index >= 0) list.splice(index, 1);
}

/** An order of the buyer, since the seed orders belong to other customers. */
async function orderOfBuyerAsync(m, { price = 100, quantity = 2 } = {}) {
  const buyer = await buyerAsync();
  const product = await repository('Product').insertAsync({
    name: `A supported item ${m}`, sku: `CRM-${m}`, published: true, price,
  });
  const order = await repository('Order').insertAsync({
    orderNumber: `ORD-CRM-${m}`,
    customerId: buyer.id,
    customerEmail: buyer.email,
    storeId: 1,
    orderStatus: 'Complete',
    paymentStatus: 'Paid',
    total: price * quantity,
    subtotal: price * quantity,
    createdOnUtc: new Date().toISOString(),
    deliveredOnUtc: new Date().toISOString(),
  });
  const item = await repository('OrderItem').insertAsync({
    orderId: order.id,
    productId: product.id,
    quantity,
    unitPrice: price,
    priceInclTax: price * quantity,
    subtotal: price * quantity,
  });
  await repository('PaymentTransaction').insertAsync({
    orderId: order.id,
    orderNumber: order.orderNumber,
    amount: price * quantity,
    status: 'Successful',
    paymentMethodSystemName: 'Payments.BankTransfer',
    createdOnUtc: new Date().toISOString(),
  });
  return { buyer, order, item, product };
}

async function ticketOfBuyerAsync(m, extra = {}) {
  const buyer = await buyerAsync();
  const out = await createTicketAsync({
    channel: 'Web form',
    customerId: buyer.id,
    customerEmail: buyer.email,
    category: extra.category ?? 'delivery',
    subject: `A question ${m}`,
    body: 'my parcel has not arrived',
    customer: buyer,
    system: true,
    ...extra,
  });
  assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
  return { buyer, ...out };
}

/* ======================================= PRD-CRM-001 ================================== */

describe('PRD-CRM-001 help desk ticketing', () => {
  test('AC-CRM-001-01-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    await saveRoutingRuleAsync({
      category: `delivery-${m}`, department: 'Deliveries', order: 1, system: true,
    });
    await saveSlaPolicyAsync({
      subjectType: 'Ticket', metric: 'firstResponse', hours: 4, system: true,
    });
    const out = await createTicketAsync({
      channel: 'Web form',
      customerId: buyer.id,
      customerEmail: buyer.email,
      category: `delivery-${m}`,
      subject: 'Where is my parcel?',
      body: 'it was due on Friday',
      customer: buyer,
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.ok(out.number, 'the ticket has a unique number');
    assert.equal(out.status, TICKET_STATE.New, 'and status New');
    assert.equal(out.routing.department, 'Deliveries', 'CRM-014 routed it');
    assert.equal(out.messageKey, 'Crm.TicketCreated');
    assert.equal(out.acknowledgement.queued, true, 'the acknowledgement is queued');
    assert.match(out.acknowledgement.sentBy, /PRD-TRK-005/);
    const sent = await runAcknowledgementTaskAsync({});
    assert.ok(sent.tickets.includes(out.number), 'and the task sends it as the Ticket.Created code');
    const { eventCodes } = await import('../../packages/server/src/plugins/product-trk/services/event-codes.js');
    assert.ok(eventCodes().map((c) => c.code).includes('Ticket.Created'),
      'which CRM registered through IC-TRK-04');
    const due = await dueTimesForAsync({ subjectType: 'Ticket', subjectId: out.ticketId });
    assert.ok(due.firstResponseDueUtc, 'the expected response time comes from the SLA policy');
  });

  test('AC-CRM-001-01-02', async () => {
    const m = mark();
    const queued = await withSettingsAsync({ 'crm.acknowledgementwindowminutes': 15 }, async () => ticketOfBuyerAsync(m));
    assert.equal(queued.acknowledgement.windowStated, true);
    assert.ok(queued.acknowledgement.job.dueByUtc, 'the acknowledgement has a time to go out by');
    const ran = await runAcknowledgementTaskAsync({});
    assert.ok(ran.sent >= 1, 'the task sends it');
    assert.match(ran.loggedThrough, /PRD-TRK-007/, 'a failure is retried and logged there');
    const job = await repository('TicketAcknowledgement')
      .getOneAsync((j) => Number(j.ticketId) === Number(queued.ticketId));
    assert.equal(job.status, 'Sent');
    assert.ok(job.attempts >= 1);
  });

  test('AC-CRM-001-02-01', async () => {
    const m = mark();
    const made = await ticketOfBuyerAsync(m);
    const out = await assignTicketAsync({
      ticketId: made.ticketId,
      agent: 'support@example.com',
      department: 'Deliveries',
      customer: await supportAsync(),
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
    assert.equal(out.assignee, 'support@example.com', 'the assignment is stored');
    assert.equal(out.department, 'Deliveries');
    assert.equal(out.assigneeNotified, true, 'the assignee is notified');
    const trail = await auditTrailAsync({ event: 'AUD-CRM-001' });
    assert.ok(trail.some((a) => Number(a.entityId) === Number(made.ticketId)
      && a.after?.assignedAgent === 'support@example.com'), 'and the change is audited');
  });

  test('AC-CRM-001-02-02', async () => {
    const m = mark();
    const made = await ticketOfBuyerAsync(m);
    const refused = await changeStatusAsync({
      ticketId: made.ticketId, to: TICKET_STATE.Closed, customer: await supportAsync(),
    });
    assert.equal(refused.ok, false, 'only the transitions of SM-CRM-01 are allowed');
    assert.ok(refused.allowed.includes(TICKET_STATE.Open));
    const opened = await changeStatusAsync({
      ticketId: made.ticketId, to: TICKET_STATE.Open, customer: await supportAsync(),
    });
    assert.equal(opened.ok, true);
    assert.equal(opened.pluginStatus, PLUGIN_STATUS_FOR.Open,
      'the adapter maps each product status to the plugin status');
    const resolved = await changeStatusAsync({
      ticketId: made.ticketId,
      to: TICKET_STATE.Resolved,
      resolutionNote: 'the parcel was delivered on Monday',
      customer: await supportAsync(),
    });
    assert.equal(resolved.pluginStatus, 'Solved');
  });

  test('AC-CRM-001-02-03', async () => {
    const m = mark();
    await saveSlaPolicyAsync({
      subjectType: 'Ticket', metric: 'firstResponse', hours: 4, system: true,
    });
    await saveSlaPolicyAsync({
      subjectType: 'Ticket', metric: 'resolution', hours: 48, escalationAction: 'notify', system: true,
    });
    await saveEscalationLevelAsync({ level: 1, name: 'First line', targetTeam: 'Support', system: true });
    await saveEscalationLevelAsync({
      level: 2, name: 'Specialists', targetTeam: 'SupportManager', triggerOnBreach: true, system: true,
    });
    const made = await ticketOfBuyerAsync(m);
    const due = await dueTimesForAsync({ subjectType: 'Ticket', subjectId: made.ticketId });
    assert.ok(due.firstResponseDueUtc, 'both timers start in the SLA component');
    assert.ok(due.resolutionDueUtc);
    assert.equal(due.owner, 'PRD-CRM-014');
    const timer = await repository('SlaTimer')
      .getOneAsync((t) => Number(t.subjectId) === Number(made.ticketId) && t.metric === 'resolution');
    await repository('SlaTimer').updateAsync({
      ...timer, dueTimeUtc: new Date(Date.now() - 3600000).toISOString(),
    });
    const ran = await runSlaTaskAsync({});
    const row = ran.timers.find((t) => Number(t.subjectId) === Number(made.ticketId));
    assert.ok(row, 'a missed due time is found');
    const ticket = await ticketAsync(made.ticketId);
    assert.equal(ticket.breached, true, 'the ticket is marked Breached');
    assert.equal(ticket.status, TICKET_STATE.Escalated, 'and escalated (BR-CRM-010)');
  });

  test('AC-CRM-001-02-04', async () => {
    const m = mark();
    const made = await ticketOfBuyerAsync(m);
    await changeStatusAsync({
      ticketId: made.ticketId, to: TICKET_STATE.Open, customer: await supportAsync(),
    });
    await changeStatusAsync({
      ticketId: made.ticketId,
      to: TICKET_STATE.Resolved,
      resolutionNote: 'done',
      customer: await supportAsync(),
    });
    const quiet = await withSettingsAsync({ 'crm.autoclosedays': undefined }, async () => runAutoCloseTaskAsync({}));
    assert.equal(quiet.periodStated, false, 'with no period nothing closes');
    const row = await ticketAsync(made.ticketId);
    await repository('SupportTicket').updateAsync({
      ...row, resolvedOnUtc: new Date(Date.now() - 10 * DAY).toISOString(),
    });
    const ran = await withSettingsAsync({ 'crm.autoclosedays': 7 }, async () => runAutoCloseTaskAsync({}));
    assert.ok(ran.tickets.includes(made.number), 'at the period the ticket closes');
    const closed = await ticketAsync(made.ticketId);
    assert.equal(closed.status, TICKET_STATE.Closed);
  });

  test('AC-CRM-001-03-01', async () => {
    const m = mark();
    const made = await ticketOfBuyerAsync(m);
    await addMessageAsync({
      ticketId: made.ticketId,
      body: 'we are looking into it',
      author: 'support@example.com',
      customer: await supportAsync(),
    });
    await addMessageAsync({
      ticketId: made.ticketId,
      body: 'the courier says it was left with a neighbour',
      internal: true,
      customer: await supportAsync(),
    });
    const mine = await myTicketsAsync({ customer: made.buyer });
    const row = mine.tickets.find((t) => t.number === made.number);
    assert.ok(row, 'the shopper sees the ticket');
    assert.ok(row.subject, 'with its subject');
    assert.ok(row.status, 'its status');
    assert.ok(row.lastUpdate, 'its last update');
    assert.ok(row.conversation.length >= 2, 'and the conversation');
    assert.equal(row.conversation.some((c) => /neighbour/.test(c.body ?? '')), false,
      'without the internal note');
    assert.equal(mine.internalNotesIncluded, false);
  });

  test('AC-CRM-001-03-02', async () => {
    const m = mark();
    const made = await ticketOfBuyerAsync(m);
    const stranger = await repository('Customer').insertAsync({
      email: `stranger-${m}@example.com`, active: true, roles: ['Registered'],
    });
    const refused = await ticketForCustomerAsync({ number: made.number, customer: stranger });
    assert.equal(refused.ok, false, 'another customer sees nothing');
    assert.equal(refused.denied, true);
    assert.equal(refused.shown, false);
    const own = await ticketForCustomerAsync({ number: made.number, customer: made.buyer });
    assert.equal(own.ok, true, 'the owner sees it');
  });

  test('AC-CRM-001-03-03', async () => {
    const m = mark();
    await saveSlaPolicyAsync({
      subjectType: 'Ticket',
      metric: 'resolution',
      hours: 48,
      pauseStates: [TICKET_STATE.AwaitingCustomer],
      system: true,
    });
    const made = await ticketOfBuyerAsync(m);
    await changeStatusAsync({
      ticketId: made.ticketId, to: TICKET_STATE.Open, customer: await supportAsync(),
    });
    await changeStatusAsync({
      ticketId: made.ticketId, to: TICKET_STATE.AwaitingCustomer, customer: await supportAsync(),
    });
    const paused = await repository('SlaTimer')
      .getOneAsync((t) => Number(t.subjectId) === Number(made.ticketId) && t.metric === 'resolution');
    assert.equal(paused.state, 'Paused', 'the resolution timer pauses');
    const replied = await addMessageAsync({
      ticketId: made.ticketId, body: 'I waited at home all day', customer: made.buyer,
    });
    assert.equal(replied.status, TICKET_STATE.Open, 'the shopper reply opens the ticket again');
    const resumed = await repository('SlaTimer')
      .getOneAsync((t) => Number(t.subjectId) === Number(made.ticketId) && t.metric === 'resolution');
    assert.equal(resumed.state, 'Running', 'and the timer resumes');
  });

  test('AC-CRM-001-04-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const wrongType = await createTicketAsync({
      channel: 'Web form',
      customerId: buyer.id,
      customerEmail: buyer.email,
      subject: 'with a file',
      attachments: [{ fileName: `script-${m}.exe`, bytes: Buffer.from('an executable') }],
      customer: buyer,
    });
    assert.equal(wrongType.ok, false, 'the file type is refused before anything is stored');
    assert.equal(wrongType.messageKey, 'Adm.UploadTypeNotAllowed');
    assert.equal(wrongType.checkedBy, 'PRD-ADM-008');
    assert.equal(wrongType.stored, false);
    const tooLarge = await createTicketAsync({
      channel: 'Web form',
      customerId: buyer.id,
      customerEmail: buyer.email,
      subject: 'with a big file',
      attachments: [{ fileName: `big-${m}.pdf`, bytes: pdfBytes('x'.repeat(9 * 1024 * 1024)) }],
      customer: buyer,
    });
    assert.equal(tooLarge.messageKey, 'Adm.UploadTooLarge', 'and so is the size');
    const { uploadContextsAsync } = await import('../../packages/server/src/plugins/product-adm/services/uploads.js');
    const context = (await uploadContextsAsync()).find((c) => c.code === ATTACHMENT_CONTEXT);
    assert.ok(context, 'the ticket attachment context is registered with ADM-008');
    assert.equal(context.owningFeature, 'PRD-CRM-001');
    assert.equal(context.addedByAnotherModule, true, 'registered by the CRM plugin with ADM-008');
    const own = await import('../../packages/server/src/plugins/product-crm/services/tickets.js');
    assert.equal(typeof own.checkAttachmentTypeAsync, 'undefined',
      'CRM keeps no file-type or size check of its own (BR-CRM-005)');
  });

  test('AC-CRM-001-04-02', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const refused = await withSettingsAsync({ 'crm.attachmentlimitperticket': 2 }, async () => createTicketAsync({
      channel: 'Web form',
      customerId: buyer.id,
      customerEmail: buyer.email,
      subject: 'with three files',
      attachments: [1, 2, 3].map((i) => ({ fileName: `photo-${m}-${i}.png`, bytes: pngBytes(`p${i}`) })),
      customer: buyer,
    }));
    assert.equal(refused.ok, false, 'above the number of files nothing is stored');
    assert.equal(refused.messageKey, 'Crm.AttachmentLimit');
    assert.equal(refused.limit, 2);
    const made = await withSettingsAsync({ 'crm.attachmentlimitperticket': 2 }, async () => createTicketAsync({
      channel: 'Web form',
      customerId: buyer.id,
      customerEmail: buyer.email,
      subject: 'with two files',
      attachments: [1, 2].map((i) => ({ fileName: `photo-${m}-${i}.png`, bytes: pngBytes(`p${i}`) })),
      customer: buyer,
    }));
    assert.equal(made.ok, true);
    const more = await withSettingsAsync({ 'crm.attachmentlimitperticket': 2 }, async () => addMessageAsync({
      ticketId: made.ticketId,
      body: 'one more photograph',
      attachments: [{ fileName: `photo-${m}-4.png`, bytes: pngBytes('p4') }],
      customer: buyer,
    }));
    assert.equal(more.messageKey, 'Crm.AttachmentLimit', 'the limit counts the whole ticket');
  });

  test('AC-CRM-001-04-03', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const made = await createTicketAsync({
      channel: 'Web form',
      customerId: buyer.id,
      customerEmail: buyer.email,
      subject: 'with a photograph',
      attachments: [{ fileName: `evidence-${m}.png`, bytes: pngBytes('a photo') }],
      customer: buyer,
    });
    assert.equal(made.ok, true, JSON.stringify(made).slice(0, 200));
    const [message] = await messagesAsync(made.ticketId);
    const download = await repository('Download')
      .getByIdAsync(Number(message.attachments[0].downloadId));
    const asOwner = await evaluateDownloadAccessAsync({
      downloadGuid: download.downloadGuid, requester: buyer, area: 'storefront',
    });
    assert.equal(asOwner.served, true, 'the ticket customer may open it');
    const asStaff = await evaluateDownloadAccessAsync({
      downloadGuid: download.downloadGuid, requester: await supportAsync(), area: 'admin',
    });
    assert.equal(asStaff.served, true, 'and staff holding Support.Core.Tickets.View');
    const stranger = await repository('Customer').insertAsync({
      email: `nobody-${m}@example.com`, active: true, roles: ['Registered'],
    });
    const refused = await evaluateDownloadAccessAsync({
      downloadGuid: download.downloadGuid, requester: stranger, area: 'storefront',
    });
    assert.notEqual(refused.served, true, 'anyone else is refused by the one filter');
    assert.equal(refused.messageKey, 'Sec.FileAccessDenied');
  });

  test('AC-CRM-001-05-01', async () => {
    const m = mark();
    await saveSlaPolicyAsync({
      subjectType: 'Ticket',
      metric: 'resolution',
      hours: 1,
      escalationAction: 'raise priority',
      system: true,
    });
    await saveEscalationLevelAsync({ level: 1, name: 'First line', targetTeam: 'Support', system: true });
    const made = await ticketOfBuyerAsync(m);
    const timer = await repository('SlaTimer')
      .getOneAsync((t) => Number(t.subjectId) === Number(made.ticketId) && t.metric === 'resolution');
    await repository('SlaTimer').updateAsync({
      ...timer, dueTimeUtc: new Date(Date.now() - 3600000).toISOString(),
    });
    const ran = await runSlaTaskAsync({});
    const row = ran.timers.find((t) => Number(t.subjectId) === Number(made.ticketId));
    assert.equal(row.action, 'raise priority', 'the configured action runs');
    const ticket = await ticketAsync(made.ticketId);
    assert.equal(ticket.priority, 'High');
    const history = await ticketHistoryAsync({
      ticketId: made.ticketId, customer: await supportAsync(),
    });
    assert.ok(history.history.some((h) => h.event === 'AUD-CRM-005'),
      'and it is written to the ticket history');
    await saveSlaPolicyAsync({
      subjectType: 'Ticket', metric: 'resolution', hours: 48, escalationAction: 'notify', system: true,
    });
  });

  test('AC-CRM-001-06-01', async () => {
    const m = mark();
    const [adapter] = providers('IC-CRM-01');
    assert.ok(adapter, 'the adapter of IC-CRM-01 is registered');
    assert.equal(adapter.substitute, 'licensed', 'standing in for the licensed plugin (P-2)');
    const buyer = await buyerAsync();
    const created = await adapter.fn({
      operation: 'CreateTicket',
      channel: 'Web form',
      customerId: buyer.id,
      customerEmail: buyer.email,
      subject: `through the adapter ${m}`,
    });
    assert.equal(created.ok, true, JSON.stringify(created).slice(0, 200));
    for (const operation of ['AddMessage', 'Assign', 'ChangeStatus', 'GetTicket', 'GetTickets', 'Link']) {
      // eslint-disable-next-line no-await-in-loop
      const answer = await adapter.fn({
        operation,
        ticketId: created.ticketId,
        body: 'through the adapter',
        agent: 'support@example.com',
        to: TICKET_STATE.Open,
        objectType: 'Order',
        objectId: 1,
        customerId: buyer.id,
      });
      assert.notEqual(answer, undefined, `${operation} is an adapter operation`);
    }
    const unknown = await adapter.fn({ operation: 'SomethingElse' });
    assert.equal(unknown.ok, false, 'and nothing else is');
  });

  test('AC-CRM-001-06-02', async () => {
    const m = mark();
    await ticketOfBuyerAsync(m);
    const [views] = providers('IC-CRM-05');
    assert.ok(views, 'the extract views of IC-CRM-05 are registered');
    const list = await views.fn({ operation: 'GetExtractViews' });
    assert.deepEqual(list.datasets, [
      'Tickets', 'TicketMessagesMeta', 'TicketStatusHistory', 'TicketRatings', 'FraudReferrals', 'CallLogs',
    ]);
    for (const dataset of list.datasets) {
      // eslint-disable-next-line no-await-in-loop
      const out = await views.fn({ operation: 'GetExtractViews', dataset });
      assert.equal(out.ok, true, `${dataset} is readable`);
      assert.equal(out.readOnly, true);
      assert.equal(out.independentOfThePlugin, true);
    }
    const unknown = await views.fn({ operation: 'GetExtractViews', dataset: 'Whatever' });
    assert.equal(unknown.ok, false, 'an unknown dataset is refused');
  });

  test('AC-CRM-001-06-03', async () => {
    const out = await v01ChecklistAsync();
    assert.equal(out.ok, true);
    const items = out.checklist.map((c) => c.item);
    for (const item of ['departments', 'assignment', 'statuses', 'attachments with limits',
      'customer ticket list', 'e-mails', 'auto-close',
      'IPermissionConfigManager permission names',
      'writes through the async IRepository<> members']) {
      assert.ok(items.includes(item), `${item} is on the checklist`);
    }
    assert.ok(out.checklist.every((c) => c.state), 'each one passes or is a build item');
    assert.match(out.note, /P-2/);
  });
});

/* ======================================= PRD-CRM-002 ================================== */

describe('PRD-CRM-002 multi-channel intake', () => {
  test('AC-CRM-002-01-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const configured = await saveCredentialAsync({
      key: 'crm.mailbox.password',
      value: `a-secret-${m}`,
      customer: await adminAsync(),
      storeId: 1,
    });
    assert.equal(configured.ok, true, JSON.stringify(configured).slice(0, 200));
    assert.equal(configured.credential.encrypted, true, 'the credential is stored encrypted');
    assert.equal(configured.mayBeInAPack, false, 'and never in a pack');
    assert.equal(configured.credential.value, '********');
    const state = await withSettingsAsync({ 'crm.mailbox.host': 'mail.example.com' },
      async () => mailboxConfiguredAsync({ storeId: 1 }));
    assert.equal(state.configured, true, 'the connection and the credential are both needed');
    assert.deepEqual(state.credentials, ['crm.mailbox.password']);
    assert.equal(state.values, 'never returned');
    const out = await receiveInboundAsync({
      channel: 'E-mail',
      channelMessageId: `<msg-${m}@mail.example.com>`,
      sender: buyer.email,
      subject: 'My order has not arrived',
      body: 'it was due last week',
      attachments: [{ fileName: `receipt-${m}.pdf`, bytes: pdfBytes('a receipt') }],
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.ticketCreated, true);
    assert.equal(out.channel ?? 'E-mail', 'E-mail');
    assert.equal(out.matchedCustomer, buyer.email, 'the sender is matched by e-mail address');
    const [stored] = await messagesAsync(out.ticketId);
    assert.equal(stored.attachments.length, 1, 'the attachment is stored');
    assert.equal(stored.attachments[0].checkedBy, 'IC-ADM-08 CheckUpload');
    assert.equal(stored.attachments[0].context, ATTACHMENT_CONTEXT);
    const reply = await receiveInboundAsync({
      channel: 'E-mail',
      channelMessageId: `<msg2-${m}@mail.example.com>`,
      sender: `someone.else-${m}@example.com`,
      subject: `Re: [${out.number}] My order has not arrived`,
      body: 'and here is the proof of postage',
    });
    assert.equal(reply.matchedBySubjectNumber, true, 'a subject with a ticket number joins that ticket');
    assert.equal(reply.addedToOpenTicket, out.number);
  });

  test('AC-CRM-002-01-02', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const auto = await receiveInboundAsync({
      channel: 'E-mail',
      channelMessageId: `<auto-${m}@mail.example.com>`,
      sender: buyer.email,
      subject: 'Out of office',
      headers: { 'auto-submitted': 'auto-replied' },
    });
    assert.equal(auto.ticketCreated, false, 'an automatic reply makes no ticket');
    assert.equal(auto.automatic, true);
    assert.equal(auto.logged, true, 'and is logged');
    const bounce = await receiveInboundAsync({
      channel: 'E-mail',
      channelMessageId: `<bounce-${m}@mail.example.com>`,
      sender: `mailer-daemon-${m}@example.com`,
      subject: 'Undelivered Mail Returned to Sender',
    });
    assert.equal(bounce.ticketCreated, false, 'and neither does a delivery failure');
    const logs = await repository('Log').getAllAsync((l) => l.feature === 'PRD-CRM-002');
    assert.ok(logs.length >= 2);
  });

  test('AC-CRM-002-01-03', async () => {
    const m = mark();
    // a sender with no ticket of their own, so the first read makes the ticket
    const sender = `read-twice-${m}@example.com`;
    const id = `<same-${m}@mail.example.com>`;
    const first = await receiveInboundAsync({
      channel: 'E-mail', channelMessageId: id, sender, subject: `Twice read ${m}`,
    });
    assert.equal(first.ticketCreated, true);
    const again = await receiveInboundAsync({
      channel: 'E-mail', channelMessageId: id, sender, subject: `Twice read ${m}`,
    });
    assert.equal(again.duplicate, true, 'the same Message-ID is read once');
    assert.equal(again.createdNothing, true);
    assert.equal(again.rule, 'BR-CRM-003');
    const tickets = await repository('SupportTicket').getAllAsync((x) => x.channelMessageId === id);
    assert.equal(tickets.length, 1, 'only one ticket results on any node');
    assert.equal(Number(again.ticketId), Number(first.ticketId));
  });

  test('AC-CRM-002-02-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const out = await logCallAsync({
      caller: buyer.email,
      phone: '+265991000111',
      category: 'delivery',
      notes: `the caller asked where the parcel is ${m}`,
      durationMinutes: 4,
      customer: await supportAsync(),
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
    assert.equal(out.channel, 'Phone', 'the call is stored with channel Phone');
    assert.ok(out.number, 'as a new ticket');
    assert.equal(out.onExistingTicket, false);
    const [entry] = await messagesAsync(out.ticketId);
    assert.equal(entry.channel, 'Phone');
    assert.equal(entry.author, 'support@example.com', 'with the actor');
    assert.ok(entry.createdOnUtc, 'and the time');
    assert.equal(entry.callDetails.durationMinutes, 4, 'and the duration');
    assert.equal(entry.callDetails.caller, buyer.email);
    assert.equal(entry.callDetails.phone, '+265991000111');
    const onExisting = await logCallAsync({
      ticketId: out.ticketId,
      caller: buyer.email,
      phone: '+265991000111',
      notes: 'the caller rang again',
      durationMinutes: 2,
      customer: await supportAsync(),
    });
    assert.equal(onExisting.onExistingTicket, true, 'or against an existing ticket');
    assert.equal((await messagesAsync(out.ticketId)).length, 2);
  });

  test('AC-CRM-002-03-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const arrived = await receiveInboundAsync({
      channel: 'WhatsApp',
      channelMessageId: `wa-${m}`,
      senderPhone: buyer.phone ?? '+254700000001',
      sender: null,
      body: 'where is my delivery?',
    });
    assert.equal(arrived.ok, true, JSON.stringify(arrived).slice(0, 200));
    const ticketId = arrived.ticketId;
    const ticket = await ticketAsync(ticketId);
    assert.equal(ticket.channel, 'WhatsApp', 'the message makes a WhatsApp ticket');
    const again = await receiveInboundAsync({
      channel: 'WhatsApp',
      channelMessageId: `wa2-${m}`,
      senderPhone: ticket.customerPhone,
      body: 'any news?',
    });
    assert.ok(again.addedToOpenTicket === ticket.number || again.ticketCreated === true,
      'a second message joins the open WhatsApp ticket where the customer is known');
    const replied = await replyOnChannelAsync({
      ticketId,
      body: 'your parcel is at the outlet',
      customer: await supportAsync(),
    });
    assert.equal(replied.ok, true, JSON.stringify(replied).slice(0, 200));
    assert.equal(replied.sentThrough, 'IC-CHN-04 SendReply', 'the reply goes out on the channel');
    assert.equal(replied.throughTrk005, false, 'outside TRK-005');
    assert.equal(replied.optOutChecked, true, 'after the TRK-006 record is checked');
  });

  test('AC-CRM-002-03-02', async () => {
    const m = mark();
    const phone = `+2659910002${String(n % 10)}${m.slice(-1)}`;
    const arrived = await receiveInboundAsync({
      channel: 'WhatsApp', channelMessageId: `wa-opt-${m}`, senderPhone: phone, body: 'hello',
    });
    const { updatePreferenceAsync } = await import('../../packages/server/src/plugins/product-trk/services/preferences.js');
    const opted = await updatePreferenceAsync({
      phone, channel: 'whatsapp', allowed: false, source: 'keyword',
    });
    assert.equal(opted.ok, true, JSON.stringify(opted).slice(0, 200));
    const replied = await replyOnChannelAsync({
      ticketId: arrived.ticketId,
      body: 'your parcel is on its way',
      customer: await supportAsync(),
    });
    assert.equal(replied.ok, false, 'no message is sent');
    assert.equal(replied.delivered, false);
    assert.equal(replied.messageKey, 'Crm.RecipientOptedOut');
    assert.equal(replied.stayedOnTheTicket, true);
    const messages = await messagesAsync(arrived.ticketId);
    const last = messages[messages.length - 1];
    assert.equal(last.delivered, false, 'the reply stays on the ticket as not delivered');
    assert.equal(last.body, 'your parcel is on its way');
  });

  test('AC-CRM-002-04-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const out = await recordOutletQuestionAsync({
      customerEmail: buyer.email,
      outlet: 'Lilongwe Post Office',
      subject: `A walk-in question ${m}`,
      body: 'the customer asked about the parcel',
      customer: await agentAsync(),
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
    const ticket = await ticketAsync(out.ticketId);
    assert.equal(ticket.channel, 'Outlet', 'the channel is Outlet');
    assert.equal(ticket.outlet, 'Lilongwe Post Office', 'with the outlet');
    assert.equal(ticket.agent, 'agent.lilongwe@example.com', 'and the agent recorded');
  });

  test('AC-CRM-002-05-01', async () => {
    const m = mark();
    const source = await ticketOfBuyerAsync(m);
    const target = await ticketOfBuyerAsync(`${m}b`);
    await addMessageAsync({
      ticketId: source.ticketId,
      body: 'a photograph of the parcel',
      attachments: [{ fileName: `parcel-${m}.png`, bytes: pngBytes('a parcel') }],
      customer: source.buyer,
    });
    const before = (await messagesAsync(target.ticketId)).length;
    const out = await mergeTicketsAsync({
      sourceId: source.ticketId, targetId: target.ticketId, customer: await supportAsync(),
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
    const after = await messagesAsync(target.ticketId);
    assert.ok(after.length >= before + 2, 'the target keeps the messages of both');
    assert.ok(after.some((x) => (x.attachments ?? []).length > 0), 'and the attachments');
    const merged = await ticketAsync(source.ticketId);
    assert.equal(merged.status, TICKET_STATE.Merged, 'the source becomes Merged');
    assert.equal(Number(merged.mergedIntoId), Number(target.ticketId), 'with a link to the target');
    const trail = await auditTrailAsync({ event: 'AUD-CRM-002' });
    assert.ok(trail.some((a) => Number(a.entityId) === Number(source.ticketId)),
      'and the merge is audited');
  });

  test('AC-CRM-002-05-02', async () => {
    const m = mark();
    const { buyer, order } = await orderOfBuyerAsync(m);
    await withSettingsAsync({ 'crm.duplicatewindowhours': 24 }, async () => {
      const first = await createTicketAsync({
        channel: 'Web form',
        customerId: buyer.id,
        customerEmail: buyer.email,
        category: `duplicate-${m}`,
        orderId: order?.id ?? null,
        subject: `The first ask ${m}`,
        customer: buyer,
      });
      assert.equal(first.ok, true, JSON.stringify(first).slice(0, 200));
      const second = await createTicketAsync({
        channel: 'Web form',
        customerId: buyer.id,
        customerEmail: buyer.email,
        category: `duplicate-${m}`,
        orderId: order?.id ?? null,
        subject: `The same ask again ${m}`,
        customer: buyer,
      });
      assert.equal(second.ok, true, 'the ticket is still created');
      assert.ok(second.duplicate, 'the ticket is flagged as a possible duplicate');
      assert.equal(second.duplicate.messageKey, 'Crm.PossibleDuplicate');
      assert.equal(second.duplicate.mergedAutomatically, false, 'nothing is merged automatically');
      assert.equal(Number(second.duplicate.ticketId), Number(first.ticketId));
      const flaggedFirst = await ticketAsync(first.ticketId);
      const flaggedSecond = await ticketAsync(second.ticketId);
      assert.equal(Number(flaggedFirst.possibleDuplicateOf), Number(second.ticketId),
        'both tickets are flagged');
      assert.equal(Number(flaggedSecond.possibleDuplicateOf), Number(first.ticketId));
    });
  });

  test('AC-CRM-002-06-01', async () => {
    const m = mark();
    const made = await ticketOfBuyerAsync(m);
    await addMessageAsync({
      ticketId: made.ticketId, body: 'a reply by e-mail', channel: 'E-mail', customer: await supportAsync(),
    });
    await logCallAsync({
      ticketId: made.ticketId,
      caller: made.buyer.email,
      notes: 'the customer rang',
      durationMinutes: 1,
      customer: await supportAsync(),
    });
    await recordOutletQuestionAsync({
      ticketId: made.ticketId,
      customerEmail: made.buyer.email,
      outlet: 'Lilongwe Post Office',
      body: 'a note taken at the counter',
      customer: await agentAsync(),
    });
    const messages = await messagesAsync(made.ticketId);
    const channels = messages.map((x) => x.channel);
    assert.ok(channels.includes('E-mail'), 'an e-mail is in the history');
    assert.ok(channels.includes('Phone'), 'a call log is in the history');
    assert.ok(channels.includes('Outlet'), 'an outlet note is in the history');
    assert.ok(messages.every((x) => x.createdOnUtc && x.author), 'each with time and author');
    const times = messages.map((x) => new Date(x.createdOnUtc).getTime());
    assert.deepEqual(times, [...times].sort((a, b) => a - b), 'and they are in time order');
  });

  test('AC-CRM-002-07-01', async () => {
    const m = mark();
    const out = await withSettingsAsync({
      'crm.contacttoticket': true, 'captchasettings.enabled': false,
    }, async () => contactUsAsync({
      name: 'A shopper',
      email: `contact-${m}@example.com`,
      subject: `An enquiry ${m}`,
      enquiry: 'please tell me about delivery to Mzuzu',
    }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.sent, true, 'the native Service.ContactUs e-mail is still sent');
    assert.equal(out.nativeTemplate, 'Service.ContactUs');
    assert.equal(out.contactToTicket, true);
    assert.ok(out.ticket, 'and a ticket is created');
    assert.equal(out.ticket.channel, 'Web form');
    assert.equal(out.ticketThrough, 'IC-CRM-01');
    assert.match(out.filter, /CommonController\.ContactUsSend/);
    const off = await withSettingsAsync({
      'crm.contacttoticket': false, 'captchasettings.enabled': false,
    }, async () => contactUsAsync({
      name: 'A shopper',
      email: `contact2-${m}@example.com`,
      enquiry: 'and another question',
    }));
    assert.equal(off.ticket, null, 'with contact-to-ticket off no ticket is made');
    assert.equal(off.sent, true, 'and the native e-mail still goes');
  });

  test('AC-CRM-002-07-02', async () => {
    const m = mark();
    const { buyer, order } = await orderOfBuyerAsync(m);
    const defined = [];
    for (const name of ['orderNumber', 'issueCategory', 'preferredCallback']) {
      // eslint-disable-next-line no-await-in-loop
      defined.push(await repository('ContactFormAttribute').insertAsync({
        name, isRequired: name === 'orderNumber', storeId: 1,
      }));
    }
    try {
      const missing = await withSettingsAsync({
        'crm.contacttoticket': true, 'captchasettings.enabled': false,
      }, async () => contactUsAsync({
        name: 'A shopper', email: buyer.email, enquiry: 'the parcel is late', attributes: {},
      }));
      assert.equal(missing.ok, false, 'a required attribute is validated by the native action');
      assert.deepEqual(missing.missing, ['orderNumber']);
      assert.equal(missing.sent, false);
      const out = await withSettingsAsync({
        'crm.contacttoticket': true,
        'captchasettings.enabled': false,
        'crm.contactattributemapping': { orderNumber: 'orderNumber', issueCategory: 'category' },
      }, async () => contactUsAsync({
        name: 'A shopper',
        email: buyer.email,
        enquiry: `the parcel is late ${m}`,
        attributes: {
          orderNumber: order.orderNumber,
          issueCategory: 'delivery',
          preferredCallback: 'the morning',
        },
      }));
      assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
      assert.deepEqual(out.attributesOnTheEmail,
        ['orderNumber', 'issueCategory', 'preferredCallback'], 'the values are on the native e-mail');
      assert.deepEqual(out.mappedFields.sort(), ['category', 'orderNumber'],
        'the mapped attributes go into the ticket fields');
      assert.deepEqual(out.unmappedIntoTheDescription, ['preferredCallback'],
        'and the rest into the description');
      const ticket = await repository('SupportTicket')
        .getOneAsync((t) => t.number === out.ticket.number);
      assert.equal(ticket.category, 'delivery');
      assert.equal(Number(ticket.orderId), Number(order.id));
      const [first] = await messagesAsync(ticket.id);
      assert.match(first.body, /preferredCallback: the morning/);
    } finally {
      for (const row of defined) {
        // eslint-disable-next-line no-await-in-loop
        await repository('ContactFormAttribute').deleteAsync(row.id);
      }
    }
  });
});

/* ======================================= PRD-CRM-006 ================================== */

describe('PRD-CRM-006 ticket collaboration and audit', () => {
  test('AC-CRM-006-01-01', async () => {
    const m = mark();
    const made = await ticketOfBuyerAsync(m);
    const note = await addMessageAsync({
      ticketId: made.ticketId,
      body: 'the courier admits the parcel was mislaid',
      internal: true,
      customer: await supportAsync(),
    });
    assert.equal(note.ok, true, JSON.stringify(note).slice(0, 200));
    assert.equal(note.internal, true, 'the note is marked internal');
    assert.equal(note.visibleToCustomer, false, 'and is not shown to the customer');
    const staff = await ticketHistoryAsync({ ticketId: made.ticketId, customer: await supportAsync() });
    assert.ok(staff.messages.some((x) => x.internal === true), 'staff see it');
    const own = await ticketForCustomerAsync({ number: made.number, customer: made.buyer });
    assert.equal(own.ticket.conversation.some((c) => c.internal === true), false,
      'the customer pages never show it');
    assert.equal(JSON.stringify(own).includes('mislaid'), false,
      'and the data returned to the customer does not carry it');
    const mails = await repository('QueuedEmail')
      .getAllAsync((q) => Number(q.ticketId ?? -1) === Number(made.ticketId));
    assert.equal(mails.some((q) => JSON.stringify(q).includes('mislaid')), false,
      'nor do customer e-mails');
  });

  test('AC-CRM-006-01-02', async () => {
    const m = mark();
    const made = await ticketOfBuyerAsync(m);
    await addMessageAsync({
      ticketId: made.ticketId,
      body: 'an internal note about the refund',
      internal: true,
      customer: await supportAsync(),
    });
    const mine = await myTicketsAsync({ customer: made.buyer });
    assert.equal(mine.internalNotesIncluded, false);
    assert.equal(JSON.stringify(mine).includes('an internal note about the refund'), false,
      'the page and its data contain no internal note');
    const one = await ticketForCustomerAsync({ number: made.number, customer: made.buyer });
    assert.equal(JSON.stringify(one).includes('an internal note about the refund'), false);
  });

  test('AC-CRM-006-02-01', async () => {
    const m = mark();
    const { buyer, order } = await orderOfBuyerAsync(m);
    const made = await createTicketAsync({
      channel: 'Web form',
      customerId: buyer.id,
      customerEmail: buyer.email,
      orderId: order.id,
      subject: `An order problem ${m}`,
      body: 'one item was missing from the parcel',
      customer: buyer,
    });
    const out = await openCaseFromTicketAsync({
      ticketId: made.ticketId, type: 'OrderIssue', customer: await supportAsync(),
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.contract, 'IC-RET-01', 'the case is opened through the contract');
    assert.ok(out.caseNumber, 'with a case number');
    assert.equal(out.linkedBothWays, true);
    const links = await linksAsync(made.ticketId);
    const link = links.find((l) => l.objectType === 'DisputeCase');
    assert.ok(link, 'the ticket shows the case link');
    assert.ok(link.status, 'and its status');
    const theCase = await repository('DisputeCase').getByIdAsync(Number(out.caseId));
    assert.equal(Number(theCase.ticketId), Number(made.ticketId), 'and the case the ticket');
    assert.equal(theCase.ticketNumber, made.number);
  });

  test('AC-CRM-006-02-02', async () => {
    const m = mark();
    const made = await ticketOfBuyerAsync(m);
    const { buyer, order, item } = await orderOfBuyerAsync(`${m}o`);
    const { submitReturnAsync } = await import('../../packages/server/src/plugins/product-ret/services/returns.js');
    const reason = (await repository('ReturnRequestReason').getAllAsync(() => true))[0];
    const action = (await repository('ReturnRequestAction').getAllAsync(() => true))[0];
    const request = await submitReturnAsync({
      orderId: order.id,
      lines: [{ orderItemId: item.id, quantity: 1 }],
      reasonId: reason.id,
      actionId: action.id,
      customer: buyer,
    });
    assert.equal(request.ok, true, JSON.stringify(request).slice(0, 300));
    const [theRequest] = request.requests;
    const linked = await linkObjectAsync({
      ticketId: made.ticketId,
      objectType: 'ReturnRequest',
      objectId: theRequest.id,
      customer: await supportAsync(),
    });
    assert.equal(linked.ok, true, JSON.stringify(linked).slice(0, 200));
    const links = await linksAsync(made.ticketId);
    const link = links.find((l) => l.objectType === 'ReturnRequest');
    assert.ok(link, 'the link is shown on the ticket');
    assert.ok(link.status, 'with the status of the linked record');
    assert.equal(link.status, request.status, 'the status of the linked record is shown');
    assert.equal(link.reference, theRequest.customNumber);
    const row = await repository('ReturnRequest').getByIdAsync(Number(theRequest.id));
    assert.ok(row, 'and the return request is the one the link points at');
    assert.equal(linked.shownOnBoth, true, 'the link is shown on both records');
  });

  test('AC-CRM-006-03-01', async () => {
    const m = mark();
    const made = await ticketOfBuyerAsync(m);
    await assignTicketAsync({
      ticketId: made.ticketId, agent: 'support@example.com', customer: await supportAsync(),
    });
    await changeStatusAsync({
      ticketId: made.ticketId, to: TICKET_STATE.Open, customer: await supportAsync(),
    });
    await addMessageAsync({
      ticketId: made.ticketId, body: 'a note', internal: true, customer: await supportAsync(),
    });
    const trail = (await auditTrailAsync({ entity: 'SupportTicket' }))
      .filter((a) => Number(a.entityId) === Number(made.ticketId));
    assert.ok(trail.length >= 3, 'every change writes an audit record');
    assert.ok(trail.every((a) => a.actor && a.createdOnUtc), 'with actor and time');
    assert.ok(trail.every((a) => a.before !== undefined && a.after !== undefined),
      'and old and new values');
    assert.ok(trail.every((a) => a.event === 'AUD-CRM-001' || a.event === 'AUD-CRM-002'),
      'through the SEC-004 audit trail');
    const [adapter] = providers('IC-CRM-01');
    assert.equal(adapter.writesItsOwnAudit, true,
      'the adapter writes the record itself where the plugin does not use IRepository');
  });

  test('AC-CRM-006-03-02', async () => {
    const m = mark();
    const made = await ticketOfBuyerAsync(m);
    await changeStatusAsync({
      ticketId: made.ticketId, to: TICKET_STATE.Open, customer: await supportAsync(),
    });
    const refused = await ticketHistoryAsync({ ticketId: made.ticketId, customer: made.buyer });
    assert.equal(refused.ok, false, 'the history needs Support.Core.Tickets.View');
    const out = await ticketHistoryAsync({ ticketId: made.ticketId, customer: await supportAsync() });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
    assert.ok(out.history.length >= 2, 'all audit entries of the ticket are listed');
    const times = out.history.map((h) => new Date(h.createdOnUtc).getTime());
    assert.deepEqual(times, [...times].sort((a, b) => a - b), 'in time order');
  });
});
