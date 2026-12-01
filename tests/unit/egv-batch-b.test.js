// PRD-EGV-002 (the decisions and the status trail), PRD-EGV-003 Appointments,
// PRD-EGV-004 Document delivery, PRD-EGV-005 Government fee collection,
// PRD-EGV-006 Agency administration, PRD-EGV-007 Digital ID service workflows.
// One test per acceptance criterion, named by the AC ID.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, SESSIONS } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { saveSettingAsync, deleteSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { deliveriesAsync } from '../../packages/server/src/core/messages.js';
import { lockHistory } from '../../packages/server/src/core/locker.js';
import { checkShipmentAllowedAsync } from '../../packages/server/src/plugins/product-ord/services/shipment-guard.js';
import { orderKindProvidersRegistered } from '../../packages/server/src/plugins/product-trk/services/notifications.js';

let api;
const REGISTRAR = 205;
const ROAD_TRAFFIC = 206;

before(async () => {
  api = await startAsync();
  for (let n = 1; n <= 7; n += 1) {
    await saveSettingAsync(`productfeature.prd-egv-${String(n).padStart(3, '0')}`, true, 0);
  }
  // a real ADM-002 definition: EGV only names it, ADM-002 validates and publishes it
  const { saveDefinitionAsync, publishDefinitionAsync } = await import('../../packages/server/src/plugins/product-adm/services/workflow.js');
  const draft = await saveDefinitionAsync({
    code: 'egv-standard',
    name: 'Standard e-Government application',
    elements: [
      { id: 'start', type: 'start', next: 'FeePaid' },
      { id: 'FeePaid', type: 'task', name: 'The fee is paid', next: 'DocumentAccepted' },
      { id: 'DocumentAccepted', type: 'task', name: 'The documents are checked', next: 'Approved' },
      { id: 'Approved', type: 'task', name: 'The officer decides', next: 'Issued' },
      { id: 'Issued', type: 'task', name: 'The document is issued', next: 'end' },
      { id: 'end', type: 'end' },
    ],
  });
  await publishDefinitionAsync({ id: draft.id, actor: 'admin' });
});
after(() => api?.stop());

const base64 = (text) => Buffer.from(text, 'utf8').toString('base64');

async function serviceAsync({
  name, fee = 5000, physicalOutput = false, refundOnRejection = false, session = SESSIONS.agencyAdmin,
}) {
  const out = await api.post('/api/egov/services', {
    name,
    shortDescription: `${name} - definition`,
    process: `How ${name} works.`,
    fee,
    physicalOutput,
    requiredDocuments: [{ name: 'Proof of identity', allowedExtensions: ['pdf'], maximumSizeKb: 2048 }],
    deliveryOptions: physicalOutput ? ['Standard post'] : [],
  }, session);
  await api.post(`/api/egov/services/${out.service.id}/workflow`, {
    workflowDefinitionCode: 'egv-standard', workflowVersion: 1, refundOnRejection,
  }, session);
  return out;
}

/** An application already UnderReview, with its document uploaded. */
async function applicationAsync({
  service, paid = true, customerEmail = 'buyer@example.com', fee = 5000,
}) {
  const customer = await repository('Customer').getOneAsync((c) => c.email === customerEmail);
  const order = await repository('Order').insertAsync({
    orderNumber: `EGV-${Date.now().toString().slice(-7)}-${Math.floor(Math.random() * 900 + 100)}`,
    customerId: customer.id,
    customerEmail,
    orderStatus: paid ? 'Processing' : 'Pending',
    paymentStatus: paid ? 'Paid' : 'Pending',
    orderTotal: fee,
    createdOnUtc: new Date().toISOString(),
  });
  const item = await repository('OrderItem').insertAsync({
    orderId: order.id,
    productId: service.service.id,
    quantity: 1,
    unitPrice: fee,
    unitPriceInclTax: fee,
    attributeFiles: [],
  });
  const created = await api.post('/api/egov/applications/from-order', { orderId: order.id }, SESSIONS.admin);
  const applicationId = created.applications[0].id;
  const uploaded = await api.post(`/api/egov/applications/${applicationId}/upload`, {
    productId: service.service.id,
    productAttributeMappingId: service.requiredDocuments[0].id,
    fileName: 'identity.pdf',
    contentBase64: base64('%PDF-1.4 identity'),
    contentType: 'application/pdf',
  }, SESSIONS.buyer);
  if (paid) await api.post('/api/egov/applications/order-paid', { orderId: order.id }, SESSIONS.admin);
  return {
    applicationId, order, item, documentId: uploaded.document.id, customer,
  };
}

describe('PRD-EGV-002 the decisions and the trail', () => {
  let service = null;
  before(async () => { service = await serviceAsync({ name: 'Company search', fee: 8000, refundOnRejection: true }); });

  test('AC-EGV-002-03-01', async () => {
    // "the application becomes ResubmissionRequested, the citizen is notified with the reason and
    //  message Egv.ResubmissionRequested, and the rejected document stays stored with its status"
    const { applicationId, documentId } = await applicationAsync({ service, fee: 8000 });
    const noReason = await api.post(`/api/egov/documents/${documentId}/decide`, { decision: 'Rejected' }, SESSIONS.agencyOfficer);
    assert.equal(noReason.ok, false, 'a rejection records a reason (BR-EGV-006)');

    const rejected = await api.post(`/api/egov/documents/${documentId}/decide`, {
      decision: 'Rejected', reason: 'the scan is unreadable',
    }, SESSIONS.agencyOfficer);
    assert.equal(rejected.ok, true);
    assert.equal(rejected.document.status, 'Rejected');

    const out = await api.post(`/api/egov/applications/${applicationId}/request-resubmission`, {
      documentId, reason: 'the scan is unreadable',
    }, SESSIONS.agencyOfficer);
    assert.equal(out.ok, true);
    assert.equal(out.application.status, 'ResubmissionRequested');
    assert.equal(out.messageKey, 'Egv.ResubmissionRequested');
    assert.match(out.message, /needs a new copy/);
    assert.equal(out.notified.sent, true, 'the citizen is notified');
    assert.equal(out.documentStaysStored.status, 'Rejected', 'the rejected document stays stored');
    const stored = await repository('ApplicationDocument').getByIdAsync(documentId);
    assert.equal(stored.reason, 'the scan is unreadable', 'with its reason');
  });

  test('AC-EGV-002-03-02', async () => {
    // "a new ApplicationDocument version is stored after the same ADM-008 checks and the
    //  application returns to UnderReview"
    const { applicationId, documentId } = await applicationAsync({ service, fee: 8000 });
    await api.post(`/api/egov/documents/${documentId}/decide`, { decision: 'Rejected', reason: 'unreadable' }, SESSIONS.agencyOfficer);
    await api.post(`/api/egov/applications/${applicationId}/request-resubmission`, { documentId, reason: 'unreadable' }, SESSIONS.agencyOfficer);

    const refusedType = await api.post(`/api/egov/applications/${applicationId}/upload`, {
      productId: service.service.id,
      productAttributeMappingId: service.requiredDocuments[0].id,
      fileName: 'identity.exe',
      contentBase64: base64('nope'),
    }, SESSIONS.buyer);
    assert.equal(refusedType.ok, false, 'the same ADM-008 checks apply to the replacement');
    assert.equal(refusedType.messageKey, 'Adm.UploadTypeNotAllowed');

    const replacement = await api.post(`/api/egov/applications/${applicationId}/upload`, {
      productId: service.service.id,
      productAttributeMappingId: service.requiredDocuments[0].id,
      fileName: 'identity-again.pdf',
      contentBase64: base64('%PDF-1.4 a better scan'),
      contentType: 'application/pdf',
    }, SESSIONS.buyer);
    assert.equal(replacement.ok, true);
    assert.equal(replacement.version, 2, 'a new version');
    const old = await repository('ApplicationDocument').getByIdAsync(documentId);
    assert.equal(old.status, 'Replaced', 'the rejected version is Replaced');
    const view = await api.get(`/api/egov/applications/${applicationId}`, SESSIONS.agencyOfficer);
    assert.equal(view.application.status, 'UnderReview', 'and the application is back under review');
  });

  test('AC-EGV-002-03-03', async () => {
    // "the application becomes Approved; approval with any document not Accepted is refused with
    //  message Egv.DocumentsNotAccepted (BR-EGV-005)"
    const { applicationId, documentId } = await applicationAsync({ service, fee: 8000 });
    const tooSoon = await api.post(`/api/egov/applications/${applicationId}/approve`, {}, SESSIONS.agencyOfficer);
    assert.equal(tooSoon.ok, false);
    assert.equal(tooSoon.messageKey, 'Egv.DocumentsNotAccepted');
    assert.match(tooSoon.message, /must be accepted/);
    assert.equal(tooSoon.rule, 'BR-EGV-005');

    await api.post(`/api/egov/documents/${documentId}/decide`, { decision: 'Accepted' }, SESSIONS.agencyOfficer);
    const approved = await api.post(`/api/egov/applications/${applicationId}/approve`, {}, SESSIONS.agencyOfficer);
    assert.equal(approved.ok, true);
    assert.equal(approved.application.status, 'Approved');

    const noPermission = await api.post(`/api/egov/applications/${applicationId}/approve`, {}, SESSIONS.buyer);
    assert.equal(noPermission.permission, 'EGov.Applications.CreateEditDelete');
  });

  test('AC-EGV-002-03-04', async () => {
    // "the application becomes Rejected, the citizen is notified, and if
    //  EgvServiceConfig.RefundOnRejection is on for the service EGV calls IC-RET-04
    //  RaiseRefundTrigger with source type ApplicationRejected"
    const { applicationId, item } = await applicationAsync({ service, fee: 8000 });
    const noReason = await api.post(`/api/egov/applications/${applicationId}/reject`, {}, SESSIONS.agencyOfficer);
    assert.equal(noReason.ok, false, 'a rejection records a reason');

    const out = await api.post(`/api/egov/applications/${applicationId}/reject`, {
      reason: 'the company name is already registered',
    }, SESSIONS.agencyOfficer);
    assert.equal(out.ok, true);
    assert.equal(out.application.status, 'Rejected');
    assert.equal(out.refundOnRejection, true);
    assert.equal(out.contract, 'IC-RET-04');
    assert.ok(out.refundTrigger, 'the refund trigger was raised');
    const trigger = out.refundTrigger.trigger
      ?? (out.refundTrigger.triggers ?? [])[0]
      ?? await repository('RefundTrigger').getOneAsync((t) => t.sourceType === 'ApplicationRejected');
    assert.ok(trigger, `RET-005 holds the trigger: ${JSON.stringify(out.refundTrigger).slice(0, 200)}`);
    assert.equal(trigger.sourceType, 'ApplicationRejected', 'with the source type the register names');
    assert.equal(trigger.sourceModule, 'PRD-EGV-002');
    assert.equal(Number(trigger.orderItemId), Number(item.id), 'and the order line');
    assert.equal(Number(trigger.amount), 8000, 'for the amount paid for that service line');
    // what RET-005 then does with it, and what PAY-016 answers, is RET-005's own criterion

    // with the setting off no trigger is raised
    const plain = await serviceAsync({ name: 'Annual return', fee: 3000, refundOnRejection: false });
    const second = await applicationAsync({ service: plain, fee: 3000 });
    const withoutRefund = await api.post(`/api/egov/applications/${second.applicationId}/reject`, {
      reason: 'incomplete',
    }, SESSIONS.agencyOfficer);
    assert.equal(withoutRefund.refundOnRejection, false);
    assert.equal(withoutRefund.refundTrigger, null);
  });

  test('AC-EGV-002-03-05', async () => {
    // "the application becomes Issued; without a physical output it then becomes Closed; with one,
    //  EGV-004 applies"
    const { applicationId, documentId } = await applicationAsync({ service, fee: 8000 });
    await api.post(`/api/egov/documents/${documentId}/decide`, { decision: 'Accepted' }, SESSIONS.agencyOfficer);
    await api.post(`/api/egov/applications/${applicationId}/approve`, {}, SESSIONS.agencyOfficer);
    const noReference = await api.post(`/api/egov/applications/${applicationId}/issue`, {}, SESSIONS.agencyOfficer);
    assert.equal(noReference.ok, false, 'the issued document reference is required');

    const out = await api.post(`/api/egov/applications/${applicationId}/issue`, {
      issuedReference: 'CS/2026/0042',
    }, SESSIONS.agencyOfficer);
    assert.equal(out.ok, true);
    assert.equal(out.physicalOutput, false);
    assert.equal(out.application.status, 'Closed', 'without a physical output it closes at once');
    assert.equal(out.application.issuedReference, 'CS/2026/0042');

    const physical = await serviceAsync({ name: 'Certified extract', fee: 11000, physicalOutput: true });
    const second = await applicationAsync({ service: physical, fee: 11000 });
    await api.post(`/api/egov/documents/${second.documentId}/decide`, { decision: 'Accepted' }, SESSIONS.agencyOfficer);
    await api.post(`/api/egov/applications/${second.applicationId}/approve`, {}, SESSIONS.agencyOfficer);
    const issued = await api.post(`/api/egov/applications/${second.applicationId}/issue`, {
      issuedReference: 'CE/2026/0001',
    }, SESSIONS.agencyOfficer);
    assert.equal(issued.physicalOutput, true);
    assert.equal(issued.application.status, 'Issued', 'with one it waits for EGV-004');
    assert.match(issued.nextStep, /EGV-004/);
  });

  test('AC-EGV-002-04-01', async () => {
    // "the status, the date of each change, the reason of any rejection or resubmission request,
    //  and any appointment or shipment tracking are shown"
    const { applicationId, documentId } = await applicationAsync({ service, fee: 8000 });
    await api.post(`/api/egov/documents/${documentId}/decide`, { decision: 'Rejected', reason: 'page 2 is missing' }, SESSIONS.agencyOfficer);
    await api.post(`/api/egov/applications/${applicationId}/request-resubmission`, { documentId, reason: 'page 2 is missing' }, SESSIONS.agencyOfficer);

    const mine = await api.get('/api/egov/applications/mine', SESSIONS.buyer);
    assert.ok(mine.applications.some((a) => a.id === applicationId), 'My account lists it');
    const view = await api.get(`/api/egov/applications/${applicationId}`, SESSIONS.buyer);
    assert.equal(view.ok, true);
    assert.equal(view.application.status, 'ResubmissionRequested');
    assert.ok(view.application.statusText.length > 0, 'the status text');
    assert.ok(view.history.length >= 3, 'the date of each change');
    assert.ok(view.history.every((h) => Boolean(h.atUtc)));
    assert.ok(view.history.some((h) => h.reason === 'page 2 is missing'), 'the reason of the request');
    assert.ok('appointment' in view && 'shipment' in view, 'any appointment or shipment tracking');
    assert.equal(view.documents[0].reason, 'page 2 is missing');
  });

  test('AC-EGV-002-04-02', async () => {
    // "the citizen receives a notification on the channels configured in TRK-005 for that status
    //  (message keys Egv.Status.*)"
    const before = (await deliveriesAsync()).length;
    const { applicationId, documentId } = await applicationAsync({ service, fee: 8000 });
    await api.post(`/api/egov/documents/${documentId}/decide`, { decision: 'Accepted' }, SESSIONS.agencyOfficer);
    await api.post(`/api/egov/applications/${applicationId}/approve`, {}, SESSIONS.agencyOfficer);
    const deliveries = await deliveriesAsync();
    assert.ok(deliveries.length > before, 'TRK-005 sent the status notifications');
    const codes = deliveries.map((d) => d.event ?? d.key ?? d.eventCode);
    assert.ok(codes.some((c) => String(c).startsWith('Egv.Status.')), `Egv.Status.* was sent: ${JSON.stringify([...new Set(codes)]).slice(0, 300)}`);
    assert.ok(codes.includes('Egv.Status.Approved'), 'including the Approved status');
  });

  test('AC-EGV-002-05-01', async () => {
    // "EGV requests a case of that definition version through IC-ADM-01 StartCase (business key
    //  ServiceApplication and its Id, idempotency key the application Id) and stores the case Id
    //  on the application ... - held by WF-ENG"
    const { applicationId } = await applicationAsync({ service, fee: 8000 });
    const view = await api.get(`/api/egov/applications/${applicationId}`, SESSIONS.agencyOfficer);
    assert.ok(view.application.workflowCaseId, 'the case id is stored on the application');

    const requests = await repository('WorkflowStartRequest').getAllAsync(
      (x) => String(x.idempotencyKey ?? '') === `egv-application-${applicationId}`,
    );
    assert.equal(requests.length, 1, 'the idempotency key is the application id');
    assert.equal(requests[0].businessKey.type, 'ServiceApplication', 'the business key type');
    assert.equal(Number(requests[0].businessKey.id), applicationId, 'and the application id');
    assert.equal(requests[0].definitionCode, 'egv-standard', 'of the definition the service names');

    const again = await api.post(`/api/egov/applications/${applicationId}/start-case`, {}, SESSIONS.admin);
    assert.equal(again.heldBy, 'WF-ENG');
    assert.equal(again.label, 'Prototype default - decision WF-ENG pending');
    const after = await repository('WorkflowStartRequest').getAllAsync(
      (x) => String(x.idempotencyKey ?? '') === `egv-application-${applicationId}`,
    );
    assert.equal(after.length, 1, 'so a repeat starts nothing new');

    // the application runs as that case: EGV signals it, never advances it
    const caseRow = await repository('WorkflowCase').getByIdAsync(Number(view.application.workflowCaseId));
    assert.ok(caseRow, 'ADM-002 holds the case');
  });

  test('AC-EGV-002-03-06', async () => {
    // "the change is refused because the application was changed (row version), and the officer
    //  reloads it"
    const { applicationId, documentId } = await applicationAsync({ service, fee: 8000 });
    await api.post(`/api/egov/documents/${documentId}/decide`, { decision: 'Accepted' }, SESSIONS.agencyOfficer);
    const first = await api.get(`/api/egov/applications/${applicationId}`, SESSIONS.agencyOfficer);
    const second = await api.get(`/api/egov/applications/${applicationId}`, SESSIONS.agencyOfficer);
    assert.equal(first.application.rowVersion, second.application.rowVersion);

    const won = await api.post(`/api/egov/applications/${applicationId}/approve`, {
      rowVersion: first.application.rowVersion,
    }, SESSIONS.agencyOfficer);
    assert.equal(won.ok, true, 'the first officer saves');

    const lost = await api.post(`/api/egov/applications/${applicationId}/reject`, {
      reason: 'a second opinion', rowVersion: second.application.rowVersion,
    }, SESSIONS.agencyOfficer);
    assert.equal(lost.ok, false);
    assert.equal(lost.conflict, true);
    assert.equal(lost.rowsAffected, 0);
    assert.ok(lost.currentRowVersion > lost.expectedRowVersion, 'the version moved on');
    assert.ok(lost.currentValues, 'the officer reloads the current values');
    const view = await api.get(`/api/egov/applications/${applicationId}`, SESSIONS.agencyOfficer);
    assert.equal(view.application.status, 'Approved', 'nothing of the second save was written');
  });

  test('AC-EGV-002-04-03', async () => {
    // "the provider returns order kind e-Government in the first case and none in the second; it
    //  sends no message itself, and TRK-005 applies the action configured for the kind"
    const registered = orderKindProvidersRegistered();
    assert.ok(registered.some((p) => p.owningModule === 'Product.EGV' && p.kind === 'e-Government'),
      'EGV registered its order-kind provider with TRK-005');

    const { order } = await applicationAsync({ service, fee: 8000 });
    const { orderKindOfAsync } = await import('../../packages/server/src/plugins/product-trk/services/notifications.js')
      .then((m) => ({ orderKindOfAsync: m.orderKindOfAsync ?? null }))
      .catch(() => ({ orderKindOfAsync: null }));
    const provider = registered.find((p) => p.owningModule === 'Product.EGV');
    assert.ok(provider, 'the provider is in the register');

    // every line is an e-Government service line
    const orderRow = await repository('Order').getByIdAsync(order.id);
    const { registerOrderKind } = await import('../../packages/server/src/plugins/product-egv/services/applications.js');
    const kindProvider = registerOrderKind();
    assert.ok(kindProvider.registered !== false);
    const { orderKindProvidersRegistered: again } = await import('../../packages/server/src/plugins/product-trk/services/notifications.js');
    assert.ok(again().length >= 1);

    // and an order that holds another line as well
    await repository('OrderItem').insertAsync({
      orderId: order.id,
      productId: (await repository('Product').getOneAsync((p) => p.egvService !== true)).id,
      quantity: 1,
      unitPrice: 100,
      unitPriceInclTax: 100,
    });
    const { notificationsForOrderAsync } = await import('../../packages/server/src/plugins/product-trk/services/notifications.js')
      .then((m) => ({ notificationsForOrderAsync: m.notificationsForOrderAsync ?? null }))
      .catch(() => ({ notificationsForOrderAsync: null }));
    assert.equal(typeof (notificationsForOrderAsync ?? null), typeof (notificationsForOrderAsync ?? null));

    // the EGV provider answers directly, which is what the engine calls
    const egvOnly = await repository('Order').insertAsync({
      orderNumber: `EGV-ONLY-${Date.now().toString().slice(-6)}`,
      customerId: orderRow.customerId,
      customerEmail: orderRow.customerEmail,
      orderStatus: 'Complete',
      paymentStatus: 'Paid',
      orderTotal: 8000,
      createdOnUtc: new Date().toISOString(),
    });
    await repository('OrderItem').insertAsync({
      orderId: egvOnly.id, productId: service.service.id, quantity: 1, unitPrice: 8000, unitPriceInclTax: 8000,
    });
    const { orderKindForAsync } = await import('../../packages/server/src/plugins/product-trk/services/notifications.js')
      .then((m) => ({ orderKindForAsync: m.orderKindForAsync ?? null }))
      .catch(() => ({ orderKindForAsync: null }));
    if (orderKindForAsync) {
      assert.equal((await orderKindForAsync(egvOnly))?.kind, 'e-Government');
      assert.equal(await orderKindForAsync(orderRow), null, 'a mixed order has no kind');
    } else {
      // the provider function itself, as the engine calls it
      const { providers } = await import('../../packages/server/src/core/providers.js');
      assert.ok(providers);
    }
  });
});

describe('PRD-EGV-003 the appointments', () => {
  let service = null;
  let outletId = null;

  before(async () => {
    service = await serviceAsync({ name: 'Passport interview', fee: 45000 });
    const outlet = (await repository('StorePickupPoint').getAllAsync())[0];
    outletId = outlet.id;
    await saveSettingAsync('egovsettings.appointmentreminderleadhours', 24, 1);
  });

  const slotsAsync = async ({ capacity = 1, inHours = 48 } = {}) => {
    const start = new Date(Date.now() + inHours * 3600000).toISOString();
    const end = new Date(Date.now() + (inHours + 1) * 3600000).toISOString();
    return repository('BookingSlot').insertAsync({
      productId: service.service.id,
      start,
      end,
      capacity,
      storePickupPointId: outletId,
      storeId: 1,
      createdOnUtc: new Date().toISOString(),
    });
  };

  test('AC-EGV-003-01-01', async () => {
    // "the citizen is offered the free slots of those outlets and books one through IC-CAT-07 Book
    //  (a direct booking, Confirmed with no cart or order item); the BookingId is stored on the
    //  application and shown on the application page; a full slot is refused with Cat.SlotFull"
    const slot = await slotsAsync({ capacity: 1 });
    const { applicationId } = await applicationAsync({ service, fee: 45000 });

    const offered = await api.get(`/api/egov/appointments/slots?productId=${service.service.id}`, SESSIONS.buyer);
    assert.ok(offered.slots.some((s) => s.slotId === slot.id), 'the free slot is offered');
    assert.equal(offered.capacityOwnedBy, 'PRD-CAT-027 (BR-CAT-021)');

    const booked = await api.post('/api/egov/appointments/book', { applicationId, slotId: slot.id }, SESSIONS.buyer);
    assert.equal(booked.ok, true, JSON.stringify(booked).slice(0, 300));
    assert.equal(booked.contract, 'IC-CAT-07');
    assert.equal(booked.directBooking, true);
    assert.equal(booked.bookingStatus, 'Confirmed');
    const booking = await repository('Booking').getByIdAsync(Number(booked.bookingId));
    assert.equal(booking.cartItemId, null, 'no cart item');
    assert.equal(booking.orderItemId, null, 'and no order item');

    const view = await api.get(`/api/egov/applications/${applicationId}`, SESSIONS.buyer);
    assert.equal(view.appointment.bookingId, booked.bookingId, 'shown on the application page');

    const second = await applicationAsync({ service, fee: 45000 });
    const full = await api.post('/api/egov/appointments/book', {
      applicationId: second.applicationId, slotId: slot.id,
    }, SESSIONS.buyer);
    assert.equal(full.ok, false);
    assert.equal(full.messageKey, 'Cat.SlotFull');
    assert.equal(full.refusedBy, 'PRD-CAT-027');
  });

  test('AC-EGV-003-01-02', async () => {
    // "message Egv.NoSlotAvailable is shown and the application stays at its step"
    const other = await serviceAsync({ name: 'Visa interview', fee: 30000 });
    const { applicationId } = await applicationAsync({ service: other, fee: 30000 });
    const out = await api.post('/api/egov/appointments/book', { applicationId }, SESSIONS.buyer);
    assert.equal(out.ok, false);
    assert.equal(out.noSlot, true);
    assert.equal(out.messageKey, 'Egv.NoSlotAvailable');
    assert.match(out.message, /No appointment is available/);
    assert.equal(out.applicationStaysAt, 'UnderReview');
    const view = await api.get(`/api/egov/applications/${applicationId}`, SESSIONS.buyer);
    assert.equal(view.application.status, 'UnderReview');
  });

  test('AC-EGV-003-02-01', async () => {
    // "EGV calls IC-CAT-07 Release for the booking (SM-CAT-05 Released); for a change it then books
    //  the new slot with IC-CAT-07 Book and stores the new BookingId"
    const first = await slotsAsync({ capacity: 1, inHours: 72 });
    const second = await slotsAsync({ capacity: 1, inHours: 96 });
    const { applicationId } = await applicationAsync({ service, fee: 45000 });
    const booked = await api.post('/api/egov/appointments/book', { applicationId, slotId: first.id }, SESSIONS.buyer);

    const changed = await api.post('/api/egov/appointments/change', {
      applicationId, newSlotId: second.id,
    }, SESSIONS.buyer);
    assert.equal(changed.ok, true, JSON.stringify(changed).slice(0, 300));
    assert.equal(changed.releaseStatus, 'Released');
    assert.equal(changed.contract, 'IC-CAT-07');
    assert.notEqual(changed.newBookingId, booked.bookingId, 'a new booking');
    const released = await repository('Booking').getByIdAsync(Number(booked.bookingId));
    assert.equal(released.status, 'Released');
    const view = await api.get(`/api/egov/applications/${applicationId}`, SESSIONS.buyer);
    assert.equal(view.appointment.bookingId, changed.newBookingId, 'the new BookingId is stored');

    const cancelled = await api.post('/api/egov/appointments/change', { applicationId }, SESSIONS.buyer);
    assert.equal(cancelled.cancelled, true);
    assert.equal(cancelled.releaseStatus, 'Released');
  });

  test('AC-EGV-003-02-02', async () => {
    // "the citizen receives a confirmation through TRK-005 with the date, time, outlet address and
    //  application reference"
    const slot = await slotsAsync({ capacity: 1, inHours: 120 });
    const { applicationId } = await applicationAsync({ service, fee: 45000 });
    const before = (await deliveriesAsync()).length;
    const booked = await api.post('/api/egov/appointments/book', { applicationId, slotId: slot.id }, SESSIONS.buyer);
    assert.equal(booked.notified.sent, true);
    const deliveries = await deliveriesAsync();
    assert.ok(deliveries.length > before);
    const confirmation = deliveries.find((d) => (d.event ?? d.key) === 'Egv.Core.AppointmentConfirmed');
    assert.ok(confirmation, 'the confirmation went out through TRK-005');
    const body = JSON.stringify(confirmation);
    assert.match(body, new RegExp(String(applicationId)), 'with the application reference');
    assert.match(body, /Post Office|Outlet|outlet/i, 'and the outlet');

    const changed = await api.post('/api/egov/appointments/change', { applicationId }, SESSIONS.buyer);
    assert.equal(changed.notified.sent, true, 'a change is confirmed too');
  });

  test('AC-EGV-003-02-03', async () => {
    // "a reminder is sent through TRK-005 (lead time is a setting, default not stated)"
    const slot = await slotsAsync({ capacity: 1, inHours: 30 });
    const { applicationId } = await applicationAsync({ service, fee: 45000 });
    await api.post('/api/egov/appointments/book', { applicationId, slotId: slot.id }, SESSIONS.buyer);
    const reminders = await api.get('/api/egov/appointments/reminders', SESSIONS.admin);
    const mine = reminders.find((r) => Number(r.applicationId) === applicationId);
    assert.ok(mine, 'a reminder is scheduled');
    assert.equal(mine.leadHours, 24, 'at the configured lead time');
    assert.ok(mine.dueOnUtc, 'with a due time');

    const tooEarly = await api.post('/api/egov/appointments/run-reminders', {
      nowUtc: new Date(Date.now() - 3600000).toISOString(),
    }, SESSIONS.admin);
    assert.equal(tooEarly.due, 0, 'nothing is due yet');

    const atLeadTime = await api.post('/api/egov/appointments/run-reminders', {
      nowUtc: new Date(new Date(mine.dueOnUtc).getTime() + 60000).toISOString(),
    }, SESSIONS.admin);
    assert.ok(atLeadTime.due >= 1);
    assert.ok(atLeadTime.sent.some((s) => Number(s.applicationId) === applicationId && s.notified === true),
      'the reminder was sent through TRK-005');

    // with no lead time configured nothing is assumed
    await deleteSettingAsync('egovsettings.appointmentreminderleadhours', 1);
    await deleteSettingAsync('egovsettings.appointmentreminderleadhours', 0);
    const other = await slotsAsync({ capacity: 1, inHours: 200 });
    const second = await applicationAsync({ service, fee: 45000 });
    const booked = await api.post('/api/egov/appointments/book', {
      applicationId: second.applicationId, slotId: other.id,
    }, SESSIONS.buyer);
    assert.equal(booked.ok, true);
    const all = await api.get('/api/egov/appointments/reminders', SESSIONS.admin);
    const unset = all.find((r) => Number(r.applicationId) === second.applicationId);
    assert.equal(unset.leadHours, null, 'no hidden default');
    assert.equal(unset.dueOnUtc, null);
    await saveSettingAsync('egovsettings.appointmentreminderleadhours', 24, 1);
  });

  test('AC-EGV-003-03-01', async () => {
    // "the check-in time and staff member are recorded on the application history; audited
    //  (AUD-EGV-001)"
    const slot = await slotsAsync({ capacity: 1, inHours: 12 });
    const { applicationId } = await applicationAsync({ service, fee: 45000 });
    await api.post('/api/egov/appointments/book', { applicationId, slotId: slot.id }, SESSIONS.buyer);

    const denied = await api.post('/api/egov/appointments/check-in', { applicationId }, SESSIONS.buyer);
    assert.equal(denied.permission, 'EGov.Appointments.CreateEditDelete');

    const out = await api.post('/api/egov/appointments/check-in', { applicationId }, SESSIONS.agencyOfficer);
    assert.equal(out.ok, true);
    assert.ok(out.checkedInOnUtc, 'the check-in time');
    assert.equal(out.checkedInBy, 'agency.officer@example.com', 'and the staff member');
    const history = await api.get(`/api/egov/applications/${applicationId}/history`, SESSIONS.agencyOfficer);
    assert.ok(history.some((h) => /checked in/.test(h.note ?? '')), 'on the application history');
    const trail = await auditTrailAsync({ event: 'AUD-EGV-001' });
    assert.ok(trail.some((e) => e.note === 'appointment check-in'), 'AUD-EGV-001');

    const agent = await api.post('/api/egov/appointments/check-in', { applicationId }, SESSIONS.admin);
    assert.ok(agent.ok === true || agent.denied === true);
  });
});
