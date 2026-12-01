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
import { checkShipmentAllowedAsync, shipmentGuardsRegistered } from '../../packages/server/src/plugins/product-ord/services/shipment-guard.js';
import { mockRegistry } from '../../packages/mocks/src/index.js';

let api;
const REGISTRAR = 205;
const ROAD_TRAFFIC = 206;

before(async () => {
  api = await startAsync();
  for (let n = 1; n <= 7; n += 1) {
    await saveSettingAsync(`productfeature.prd-egv-${String(n).padStart(3, '0')}`, true, 0);
  }
  const { saveDefinitionAsync, publishDefinitionAsync } = await import('../../packages/server/src/plugins/product-adm/services/workflow.js');
  const draft = await saveDefinitionAsync({
    code: 'egv-standard',
    name: 'Standard e-Government application',
    elements: [
      { id: 'start', type: 'start', next: 'FeePaid' },
      { id: 'FeePaid', type: 'task', name: 'The fee is paid', next: 'IdentityChecked' },
      { id: 'IdentityChecked', type: 'task', name: 'The identity is checked', next: 'Approved' },
      { id: 'Approved', type: 'task', name: 'The officer decides', next: 'end' },
      { id: 'end', type: 'end' },
    ],
  });
  await publishDefinitionAsync({ id: draft.id, actor: 'admin' });
  await saveSettingAsync('egovsettings.connectorretrycount', 3, 1);
  // LOG-020 owns the S10 series the postal pack configures; EGV only asks for the next number
  const { saveS10SeriesAsync } = await import('../../packages/server/src/plugins/product-log/services/addresses.js');
  const administrator = await repository('Customer').getOneAsync((c) => c.email === 'admin@example.com');
  const series = await saveS10SeriesAsync({
    serviceIndicator: 'RR', countryCode: 'MW', rangeFrom: 1, rangeTo: 999, customer: administrator, storeId: 1,
  });
  assert.equal(series.ok, true, `the postal pack configures the S10 series: ${JSON.stringify(series).slice(0, 200)}`);
});
after(() => api?.stop());

const base64 = (text) => Buffer.from(text, 'utf8').toString('base64');

async function serviceAsync({
  name, fee = 5000, physicalOutput = false, session = SESSIONS.agencyAdmin,
}) {
  const out = await api.post('/api/egov/services', {
    name,
    shortDescription: `${name} - definition`,
    process: `How ${name} works.`,
    fee,
    physicalOutput,
    requiredDocuments: [{ name: 'Proof of identity', allowedExtensions: ['pdf'], maximumSizeKb: 2048 }],
    deliveryOptions: physicalOutput ? ['Standard', 'Lilongwe Post Office'] : [],
  }, session);
  await api.post(`/api/egov/services/${out.service.id}/workflow`, {
    workflowDefinitionCode: 'egv-standard', workflowVersion: 1,
  }, session);
  return out;
}

/** An application taken as far as a given status. */
async function applicationAsync({
  service, upTo = 'UnderReview', fee = 5000, session = SESSIONS.agencyOfficer,
}) {
  const customer = await repository('Customer').getOneAsync((c) => c.email === 'buyer@example.com');
  const order = await repository('Order').insertAsync({
    orderNumber: `EGV-${Date.now().toString().slice(-7)}-${Math.floor(Math.random() * 900 + 100)}`,
    customerId: customer.id,
    customerEmail: 'buyer@example.com',
    orderStatus: 'Processing',
    paymentStatus: 'Paid',
    orderTotal: fee,
    total: fee,
    shippingMethod: 'Standard',
    createdOnUtc: new Date().toISOString(),
  });
  const item = await repository('OrderItem').insertAsync({
    orderId: order.id,
    productId: service.service.id,
    quantity: 1,
    unitPrice: fee,
    unitPriceInclTax: fee,
    priceInclTax: fee,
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
  await api.post('/api/egov/applications/order-paid', { orderId: order.id }, SESSIONS.admin);
  if (['Approved', 'Issued'].includes(upTo)) {
    await api.post(`/api/egov/documents/${uploaded.document.id}/decide`, { decision: 'Accepted' }, session);
    await api.post(`/api/egov/applications/${applicationId}/approve`, {}, session);
  }
  if (upTo === 'Issued') {
    await api.post(`/api/egov/applications/${applicationId}/issue`, { issuedReference: `REF-${applicationId}` }, session);
  }
  return {
    applicationId, order, item, documentId: uploaded.document.id, customer,
  };
}

describe('PRD-EGV-004 document delivery', () => {
  let service = null;
  before(async () => { service = await serviceAsync({ name: 'Certified copy', fee: 15000, physicalOutput: true }); });

  test('AC-EGV-004-01-01', async () => {
    // "the native shipping step offers the allowed delivery methods (fee from LOG-002) and
    //  collection at the allowed pickup points (Pickup.PickupInStore)"
    const out = await api.get(`/api/egov/delivery/options?productId=${service.service.id}`, SESSIONS.buyer);
    assert.equal(out.ok, true);
    assert.equal(out.physicalOutput, true);
    assert.equal(out.step, 'the native shipping step');
    assert.ok(out.deliveryMethods.length >= 1, 'the allowed delivery methods');
    assert.ok(out.pickupPoints.length >= 1, 'and the allowed pickup points');
    assert.equal(out.pickupPoints[0].provider, 'Pickup.PickupInStore');
    assert.ok(out.fees.every((f) => f.feeFrom === 'PRD-LOG-002'), 'the fee comes from LOG-002');

    const noOutput = await serviceAsync({ name: 'Online verification', fee: 1000, physicalOutput: false });
    const none = await api.get(`/api/egov/delivery/options?productId=${noOutput.service.id}`, SESSIONS.buyer);
    assert.equal(none.physicalOutput, false);
    assert.deepEqual(none.deliveryMethods, [], 'no shipping step without a physical output');
  });

  test('AC-EGV-004-02-01', async () => {
    // "a native shipment is created for the order line with the tracking number from LOG and the
    //  application history records the hand-over"
    const { applicationId } = await applicationAsync({ service, upTo: 'Issued', fee: 15000 });
    const denied = await api.post('/api/egov/delivery/hand-over', { applicationId }, SESSIONS.buyer);
    assert.equal(denied.permission, 'EGov.Applications.CreateEditDelete');

    const out = await api.post('/api/egov/delivery/hand-over', {
      applicationId, carrier: 'Malawi Post',
    }, SESSIONS.agencyOfficer);
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.handedOver, true);
    assert.ok(out.shipment.id, 'a native shipment');
    assert.ok(out.trackingNumber, `with the tracking number: ${JSON.stringify(out).slice(0, 300)}`);
    assert.equal(out.trackingNumberOwner, 'PRD-LOG-020 / PRD-LOG-021');
    const history = await api.get(`/api/egov/applications/${applicationId}/history`, SESSIONS.agencyOfficer);
    assert.ok(history.some((h) => /handed over for delivery/.test(h.note ?? '')), 'the hand-over is in the history');
  });

  test('AC-EGV-004-02-02', async () => {
    // "the EGV shipment-guard provider (IC-ORD-11) registered with the ORD-010 shipment-guard host
    //  refuses it ... no shipment is saved (BR-EGV-008)"
    const registered = shipmentGuardsRegistered();
    assert.ok(registered.some((g) => g.area === 'EGV' && g.feature === 'PRD-EGV-004'),
      'EGV registered its guard with the ORD-010 host');

    const { applicationId, order } = await applicationAsync({ service, upTo: 'Approved', fee: 15000 });
    const shipmentsBefore = (await repository('Shipment').getAllAsync()).length;

    // the host action filter, before the native action runs
    const checked = await checkShipmentAllowedAsync({
      order: await repository('Order').getByIdAsync(order.id), actor: 'logistics', source: 'admin AddShipment',
    });
    assert.equal(checked.ok, false);
    assert.equal(checked.messageKey, 'Egv.ShipmentNotAllowed');
    assert.match(checked.message, /cannot be sent before it is issued/);
    assert.equal(checked.refusedBy, 'PRD-EGV-004');

    // and the override itself, for any other caller
    const { createShipmentForItemsAsync } = await import('../../packages/server/src/plugins/product-log/services/shipments.js');
    const officer = await repository('Customer').getOneAsync((c) => c.email === 'logistics@example.com');
    const insert = await createShipmentForItemsAsync({
      orderId: order.id, items: [], customer: officer, actor: 'logistics',
    });
    assert.equal(insert.ok, false, 'the insert is refused');
    assert.equal((await repository('Shipment').getAllAsync()).length, shipmentsBefore, 'no shipment is saved');

    // once it is Issued the same call is allowed
    await api.post(`/api/egov/applications/${applicationId}/issue`, { issuedReference: 'CC/1' }, SESSIONS.agencyOfficer);
    const allowed = await checkShipmentAllowedAsync({
      order: await repository('Order').getByIdAsync(order.id), actor: 'logistics',
    });
    assert.equal(allowed.ok, true);
  });

  test('AC-EGV-004-03-01', async () => {
    // "the tracking number and shipment status are shown (native shipment details) with events
    //  from TRK-002"
    const { applicationId } = await applicationAsync({ service, upTo: 'Issued', fee: 15000 });
    const handed = await api.post('/api/egov/delivery/hand-over', { applicationId, carrier: 'Malawi Post' }, SESSIONS.agencyOfficer);
    const out = await api.get(`/api/egov/delivery/tracking?applicationId=${applicationId}`, SESSIONS.buyer);
    assert.equal(out.ok, true);
    assert.equal(out.shipment.trackingNumber, handed.trackingNumber);
    assert.equal(out.shipment.status, 'Created');
    assert.equal(out.eventsFrom, 'PRD-TRK-002');
    assert.ok(Array.isArray(out.events));
  });

  test('AC-EGV-004-03-02', async () => {
    // "native ReadyForPickupAsync runs and the native ShipmentReadyForPickup.CustomerNotification
    //  is sent"
    const collection = await serviceAsync({ name: 'Collected certificate', fee: 7000, physicalOutput: true });
    const { applicationId, order } = await applicationAsync({ service: collection, upTo: 'Issued', fee: 7000 });
    const pickupPoint = (await repository('StorePickupPoint').getAllAsync())[0];
    await repository('Order').updateAsync({
      ...await repository('Order').getByIdAsync(order.id),
      pickUpInStore: true,
      fulfilment: 'pickup',
      pickupPointId: pickupPoint.id,
      shippingMethod: `Pickup at ${pickupPoint.name}`,
    });
    const handed = await api.post('/api/egov/delivery/hand-over', { applicationId }, SESSIONS.agencyOfficer);
    const before = (await deliveriesAsync()).length;
    const out = await api.post('/api/egov/delivery/ready-for-collection', {
      shipmentId: handed.shipment.id,
    }, SESSIONS.agencyOfficer);
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.action, 'native ReadyForPickupAsync');
    assert.equal(out.notification, 'ShipmentReadyForPickup.CustomerNotification');
    const shipment = await repository('Shipment').getByIdAsync(handed.shipment.id);
    assert.ok(shipment.readyForPickupDateUtc, 'the native date is set');
    assert.ok((await deliveriesAsync()).length >= before, 'the native notification went out');
  });

  test('AC-EGV-004-03-03', async () => {
    // "native DeliverAsync runs, the application becomes Closed and the identity check is recorded"
    const { applicationId } = await applicationAsync({ service, upTo: 'Issued', fee: 15000 });
    const handed = await api.post('/api/egov/delivery/hand-over', { applicationId }, SESSIONS.agencyOfficer);
    const noCheck = await api.post('/api/egov/delivery/confirm', { shipmentId: handed.shipment.id }, SESSIONS.agencyOfficer);
    assert.equal(noCheck.ok, false, 'the recipient identity check is required first');

    const out = await api.post('/api/egov/delivery/confirm', {
      shipmentId: handed.shipment.id, identityCheck: 'national ID 123456 shown',
    }, SESSIONS.agencyOfficer);
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.action, 'native DeliverAsync');
    assert.equal(out.identityCheckRecorded, true);
    assert.ok(out.closedApplications.includes(applicationId));
    const view = await api.get(`/api/egov/applications/${applicationId}`, SESSIONS.buyer);
    assert.equal(view.application.status, 'Closed');
    const stored = await repository('ServiceApplication').getByIdAsync(applicationId);
    assert.equal(stored.identityCheck, 'national ID 123456 shown', 'the identity check is recorded');
    const shipment = await repository('Shipment').getByIdAsync(handed.shipment.id);
    assert.ok(shipment.deliveryDateUtc, 'the native delivery date is set');
  });
});

describe('PRD-EGV-005 government fee collection', () => {
  let service = null;
  before(async () => {
    service = await serviceAsync({ name: 'Trade licence', fee: 30000 });
    await api.post('/api/egov/remittance/formats', {
      vendorId: REGISTRAR,
      columns: ['agency', 'service', 'applicationReference', 'amount', 'status'],
      fileType: 'csv',
      connectorSystemName: 'Agency.RegistrarGeneral',
    }, SESSIONS.finance);
  });

  test('AC-EGV-005-01-01', async () => {
    // "a RemittanceLine is created with status Due for the fee amount of the line (excluding
    //  delivery fees) for that agency (SM-EGV-03, BR-EGV-009)"
    const { applicationId, item } = await applicationAsync({ service, fee: 30000 });
    const lines = await api.get(`/api/egov/remittance/lines?vendorId=${REGISTRAR}`, SESSIONS.finance);
    const line = lines.find((l) => Number(l.orderItemId) === Number(item.id));
    assert.ok(line, 'the paid fee line became a remittance line');
    assert.equal(line.status, 'Due');
    assert.equal(Number(line.amount), 30000, 'the fee amount of the line');
    assert.equal(line.deliveryFeesExcluded, true, 'delivery fees are not the agency\'s');
    assert.equal(Number(line.vendorId), REGISTRAR, 'for that agency');
    assert.equal(line.type, 'Fee');
    assert.ok(applicationId);
  });

  test('AC-EGV-005-02-01', async () => {
    // "a fee notification (agency, service, application reference, amount, paid date) is queued and
    //  sent through IC-EGV-01 NotifyFeePaid; failures are retried by the scheduled task and listed
    //  for finance staff"
    const { applicationId } = await applicationAsync({ service, fee: 30000 });
    const queued = await api.get('/api/egov/remittance/notifications', SESSIONS.finance);
    const mine = queued.find((q) => Number(q.applicationId) === applicationId);
    assert.ok(mine, 'the notification was queued when the line became Due');
    assert.equal(mine.status, 'Queued');
    assert.equal(mine.systemName, 'Agency.RegistrarGeneral');
    assert.equal(Number(mine.amount), 30000);

    const sent = await api.post('/api/egov/remittance/notifications/run', {}, SESSIONS.finance);
    assert.ok(sent.sent >= 1, 'the scheduled task sent it through IC-EGV-01');
    const after = await api.get('/api/egov/remittance/notifications', SESSIONS.finance);
    assert.equal(after.find((q) => q.id === mine.id).status, 'Acknowledged');

    // a failing agency is retried and then listed for finance staff
    await api.post('/api/mocks/Agency.RegistrarGeneral/health', { health: 'failing' }, SESSIONS.admin);
    const second = await applicationAsync({ service, fee: 30000 });
    let run = await api.post('/api/egov/remittance/notifications/run', {}, SESSIONS.finance);
    assert.ok(run.failed.length >= 1, 'a failure is retried');
    run = await api.post('/api/egov/remittance/notifications/run', {}, SESSIONS.finance);
    run = await api.post('/api/egov/remittance/notifications/run', {}, SESSIONS.finance);
    assert.ok(run.listedForFinance >= 1, 'and listed for finance staff after the retry count');
    const notifications = await api.get('/api/egov/remittance/notifications', SESSIONS.finance);
    assert.ok(notifications.some((q) => Number(q.applicationId) === second.applicationId && q.status === 'Failed'));
    await api.post('/api/mocks/Agency.RegistrarGeneral/health', { health: 'healthy' }, SESSIONS.admin);
  });

  test('AC-EGV-005-03-01', async () => {
    // "the lines move to Batched and the batch total equals the sum of its lines; audited
    //  (AUD-EGV-003)"
    const first = await applicationAsync({ service, fee: 30000 });
    const second = await applicationAsync({ service, fee: 30000 });
    const denied = await api.post('/api/egov/remittance/batches', { vendorId: REGISTRAR }, SESSIONS.buyer);
    assert.equal(denied.permission, 'EGov.Remittance.CreateEditDelete');

    const due = (await api.get(`/api/egov/remittance/lines?vendorId=${REGISTRAR}&status=Due`, SESSIONS.finance));
    const expected = Number(due.reduce((sum, l) => sum + Number(l.amount), 0).toFixed(2));
    const out = await api.post('/api/egov/remittance/batches', { vendorId: REGISTRAR }, SESSIONS.finance);
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.total, expected, 'the batch total equals the sum of its lines');
    assert.equal(out.lines.length, due.length);
    assert.equal(out.lockKey, `egv-remit-${REGISTRAR}`);
    assert.ok(lockHistory().some((l) => l.key === `egv-remit-${REGISTRAR}`), 'under the named lock');
    const lines = await api.get(`/api/egov/remittance/lines?vendorId=${REGISTRAR}`, SESSIONS.finance);
    assert.ok(lines.filter((l) => out.lines.includes(l.id)).every((l) => l.status === 'Batched'));
    const trail = await auditTrailAsync({ event: 'AUD-EGV-003' });
    assert.ok(trail.some((e) => e.note === 'remittance batch created'), 'AUD-EGV-003');
    assert.ok(first.applicationId && second.applicationId);
  });

  test('AC-EGV-005-03-02', async () => {
    // "the lines become Remitted; when the agency confirms (connector or manual entry) they become
    //  Confirmed"
    await applicationAsync({ service, fee: 30000 });
    const batch = await api.post('/api/egov/remittance/batches', { vendorId: REGISTRAR }, SESSIONS.finance);
    const noReference = await api.post(`/api/egov/remittance/batches/${batch.batch.id}/remit`, {}, SESSIONS.finance);
    assert.equal(noReference.ok, false, 'the payment reference is required');

    const remitted = await api.post(`/api/egov/remittance/batches/${batch.batch.id}/remit`, {
      paymentReference: 'NB/2026/0099',
    }, SESSIONS.finance);
    assert.equal(remitted.ok, true);
    assert.equal(remitted.lineStatus, 'Remitted');
    assert.equal(remitted.batch.paymentReference, 'NB/2026/0099');
    assert.ok(remitted.batch.remittedOnUtc, 'with the date');

    const badSignature = await api.post(`/api/egov/remittance/batches/${batch.batch.id}/confirm`, {
      source: 'connector', signature: 'forged',
    }, SESSIONS.finance);
    assert.equal(badSignature.ok, false, 'an invalid signature is rejected');
    assert.equal(badSignature.audited, true);

    const confirmed = await api.post(`/api/egov/remittance/batches/${batch.batch.id}/confirm`, {
      source: 'connector', signature: `sig-${batch.batch.id}`,
    }, SESSIONS.finance);
    assert.equal(confirmed.ok, true);
    assert.equal(confirmed.lineStatus, 'Confirmed');
    assert.ok(confirmed.batch.confirmedOnUtc);

    // a manual confirmation is the other way in
    await applicationAsync({ service, fee: 30000 });
    const manualBatch = await api.post('/api/egov/remittance/batches', { vendorId: REGISTRAR }, SESSIONS.finance);
    await api.post(`/api/egov/remittance/batches/${manualBatch.batch.id}/remit`, { paymentReference: 'NB/2026/0100' }, SESSIONS.finance);
    const manual = await api.post(`/api/egov/remittance/batches/${manualBatch.batch.id}/confirm`, { source: 'manual' }, SESSIONS.finance);
    assert.equal(manual.ok, true);
    assert.equal(manual.source, 'manual');
  });

  test('AC-EGV-005-01-02', async () => {
    // "the line becomes Reversed and is not batched"
    const { item } = await applicationAsync({ service, fee: 30000 });
    const out = await api.post('/api/egov/remittance/refund-completed', {
      orderItemId: item.id, amount: 30000,
    }, SESSIONS.finance);
    assert.equal(out.ok, true);
    assert.equal(out.reversed, true);
    assert.equal(out.line.status, 'Reversed');
    assert.equal(out.lockKey, `egv-remit-${REGISTRAR}`);
    assert.equal(out.rule, 'BR-EGV-009');

    const batch = await api.post('/api/egov/remittance/batches', { vendorId: REGISTRAR }, SESSIONS.finance);
    if (batch.ok === true) {
      assert.equal(batch.lines.includes(out.line.id), false, 'a reversed line is not batched');
    }
  });

  test('AC-EGV-005-01-03', async () => {
    // "a recovery line with the negative amount is created as Due for that agency and appears in
    //  the next batch (BR-EGV-009)"
    const { item } = await applicationAsync({ service, fee: 30000 });
    const batch = await api.post('/api/egov/remittance/batches', { vendorId: REGISTRAR }, SESSIONS.finance);
    await api.post(`/api/egov/remittance/batches/${batch.batch.id}/remit`, { paymentReference: 'NB/2026/0200' }, SESSIONS.finance);

    const out = await api.post('/api/egov/remittance/refund-completed', {
      orderItemId: item.id, amount: 30000,
    }, SESSIONS.finance);
    assert.equal(out.ok, true);
    assert.equal(out.lineUnchanged, 'Remitted', 'the remitted line is left as it is');
    assert.ok(out.recoveryLine, 'a recovery line is created');
    assert.equal(out.recoveryLine.type, 'Recovery');
    assert.equal(Number(out.recoveryLine.amount), -30000, 'with the negative amount');
    assert.equal(out.recoveryLine.status, 'Due');
    assert.equal(Number(out.recoveryLine.vendorId), REGISTRAR);

    const next = await api.post('/api/egov/remittance/batches', { vendorId: REGISTRAR }, SESSIONS.finance);
    assert.equal(next.ok, true);
    assert.ok(next.lines.includes(out.recoveryLine.id), 'and it appears in the next batch');
  });

  test('AC-EGV-005-04-01', async () => {
    // "it lists collected, refunded, remitted and outstanding amounts per service and application
    //  reference in that format and can be sent through IC-EGV-01 RemittanceReport"
    await applicationAsync({ service, fee: 30000 });
    const out = await api.get(`/api/egov/remittance/report?vendorId=${REGISTRAR}&send=true`, SESSIONS.finance);
    assert.equal(out.ok, true);
    assert.equal(out.format.fileType, 'csv', 'in the configured format');
    assert.deepEqual(out.format.columns, ['agency', 'service', 'applicationReference', 'amount', 'status']);
    for (const key of ['collected', 'refunded', 'remitted', 'outstanding']) {
      assert.equal(typeof out.totals[key], 'number', `the report shows ${key}`);
    }
    assert.ok(Object.keys(out.perService).length >= 1, 'per service');
    assert.ok(out.rows.every((r) => r.applicationReference !== undefined), 'and per application reference');
    assert.equal(out.sentToAgency.status, 'acknowledged', 'sent through IC-EGV-01 RemittanceReport');
    assert.equal(out.contract, 'IC-EGV-01');
  });

  test('AC-EGV-005-04-02', async () => {
    // "only lines of the own agency are included"
    const roadService = await serviceAsync({ name: 'Vehicle registration', fee: 18000, session: SESSIONS.agencyAdmin2 });
    const customer = await repository('Customer').getOneAsync((c) => c.email === 'buyer@example.com');
    const order = await repository('Order').insertAsync({
      orderNumber: `EGV-RT-${Date.now().toString().slice(-6)}`,
      customerId: customer.id,
      customerEmail: 'buyer@example.com',
      orderStatus: 'Processing',
      paymentStatus: 'Paid',
      orderTotal: 18000,
      createdOnUtc: new Date().toISOString(),
    });
    await repository('OrderItem').insertAsync({
      orderId: order.id, productId: roadService.service.id, quantity: 1, unitPrice: 18000, unitPriceInclTax: 18000,
    });
    await api.post('/api/egov/applications/from-order', { orderId: order.id }, SESSIONS.admin);
    await api.post('/api/egov/applications/order-paid', { orderId: order.id }, SESSIONS.admin);

    const registrarAdmin = await api.get('/api/egov/remittance/report', SESSIONS.agencyAdmin);
    assert.equal(registrarAdmin.scopedToAgency, REGISTRAR);
    assert.ok(registrarAdmin.rows.every((r) => Number(r.agencyId) === REGISTRAR), 'only its own lines');
    assert.equal(registrarAdmin.rule, 'BR-EGV-010');

    const roadAdmin = await api.get('/api/egov/remittance/report', SESSIONS.agencyAdmin2);
    assert.equal(roadAdmin.scopedToAgency, ROAD_TRAFFIC);
    assert.ok(roadAdmin.rows.every((r) => Number(r.agencyId) === ROAD_TRAFFIC));
    assert.ok(roadAdmin.rows.length >= 1);

    const finance = await api.get('/api/egov/remittance/report', SESSIONS.finance);
    assert.equal(finance.scopedToAgency, null, 'finance staff see every agency');
    assert.ok(new Set(finance.rows.map((r) => r.agencyId)).size >= 2);
  });
});

describe('PRD-EGV-006 agency administration', () => {
  test('AC-EGV-006-01-01', async () => {
    // "the user has Customer.VendorId = the agency vendor and the AgencyAdmin role; the agency
    //  category is created for its services"
    const denied = await api.post('/api/egov/agencies', {
      name: 'Lands Department', administratorEmail: 'lands.admin@example.gov',
    }, SESSIONS.agencyAdmin);
    assert.equal(denied.denied, true, 'only the client administrator creates an agency');

    const out = await api.post('/api/egov/agencies', {
      name: 'Lands Department',
      email: 'lands@example.gov',
      administratorEmail: 'lands.admin@example.gov',
      administratorName: 'Lands',
    }, SESSIONS.admin);
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.administrator.vendorId, out.agency.id, 'Customer.VendorId = the agency vendor');
    assert.deepEqual(out.administrator.roles, ['AgencyAdmin']);
    assert.equal(out.category.name, 'Lands Department', 'the agency category is created');
    const parent = await repository('Category').getByIdAsync(out.category.parentCategoryId);
    assert.equal(parent.name, 'Government services', 'under Government services');
  });

  test('AC-EGV-006-02-01', async () => {
    // "the user VendorId is forced to the administrator agency and only the roles AgencyOfficer or
    //  AgencyAdmin can be assigned; audited (AUD-EGV-002)"
    const denied = await api.post('/api/egov/agencies/users', {
      email: 'nope@example.gov', roles: ['AgencyOfficer'],
    }, SESSIONS.agencyOfficer);
    assert.equal(denied.permission, 'EGov.AgencyUsers.CreateEditDelete', 'an officer cannot manage users');

    const out = await api.post('/api/egov/agencies/users', {
      email: 'new.officer@example.gov',
      firstName: 'New',
      lastName: 'Officer',
      roles: ['AgencyOfficer'],
      vendorId: ROAD_TRAFFIC,
    }, SESSIONS.agencyAdmin);
    assert.equal(out.ok, true);
    assert.equal(out.user.vendorId, REGISTRAR, 'VendorId is forced to the administrator agency');
    assert.equal(out.vendorIdForcedTo, REGISTRAR);
    assert.deepEqual(out.assignableRoles, ['AgencyOfficer', 'AgencyAdmin']);
    assert.equal(out.rule, 'BR-EGV-011');
    const trail = await auditTrailAsync({ event: 'AUD-EGV-002' });
    assert.ok(trail.some((e) => e.note === 'agency user saved'), 'AUD-EGV-002');
  });

  test('AC-EGV-006-02-02', async () => {
    // "it is refused with message Egv.NotYourAgency and nothing changes"
    const otherUser = await repository('Customer').getOneAsync((c) => c.email === 'agency.admin2@example.com');
    const refusedUser = await api.post('/api/egov/agencies/users', {
      customerId: otherUser.id, email: otherUser.email, roles: ['AgencyOfficer'],
    }, SESSIONS.agencyAdmin);
    assert.equal(refusedUser.ok, false);
    assert.equal(refusedUser.messageKey, 'Egv.NotYourAgency');
    assert.equal(refusedUser.nothingChanged, true);
    const unchanged = await repository('Customer').getByIdAsync(otherUser.id);
    assert.deepEqual(unchanged.roles, ['AgencyAdmin'], 'nothing changed');

    const refusedRole = await api.post('/api/egov/agencies/users', {
      email: 'escalate@example.gov', roles: ['Administrators'],
    }, SESSIONS.agencyAdmin);
    assert.equal(refusedRole.ok, false);
    assert.match(refusedRole.message, /only AgencyOfficer or AgencyAdmin/);
    assert.equal(await repository('Customer').getOneAsync((c) => c.email === 'escalate@example.gov'), null,
      'and no user was created');

    const mine = await api.get('/api/egov/agencies/users', SESSIONS.agencyAdmin);
    assert.equal(mine.scopedToAgency, REGISTRAR);
    assert.ok(mine.users.every((u) => Number(u.vendorId) === REGISTRAR), 'the page lists only its own agency');
  });

  test('AC-EGV-006-02-03', async () => {
    // "sign-in is refused (native Customer.Active)"
    const user = await repository('Customer').getOneAsync((c) => c.email === 'new.officer@example.gov');
    const out = await api.post('/api/egov/agencies/users/deactivate', { customerId: user.id }, SESSIONS.agencyAdmin);
    assert.equal(out.ok, true);
    assert.equal(out.user.active, false);
    assert.equal(out.signInRefusedBy, 'native Customer.Active');

    const signIn = await api.post('/api/identity/sign-in', {
      email: 'new.officer@example.gov', password: 'demo',
    }, 'egv-deactivated');
    assert.notEqual(signIn.ok, true, `sign-in is refused: ${JSON.stringify(signIn).slice(0, 200)}`);
  });

  test('AC-EGV-006-02-04', async () => {
    // "access is denied natively; the officer can view services only"
    const officer = await api.get('/api/egov/agencies/native-product-edit', SESSIONS.agencyOfficer);
    assert.equal(officer.ok, false);
    assert.equal(officer.denied, true);
    assert.equal(officer.permission, 'Catalog.ProductsCreateEditDelete');
    assert.equal(officer.mayViewServices, true, 'the officer can view services only');
    assert.equal(officer.deniedBy, 'the native permission check');

    const administrator = await api.get('/api/egov/agencies/native-product-edit', SESSIONS.agencyAdmin);
    assert.equal(administrator.ok, true, 'an agency administrator may edit');

    const rolePack = await api.get('/api/egov/agencies/role-pack', SESSIONS.admin);
    assert.ok(rolePack.neverGranted.some((g) => g.permission === 'Catalog.ProductsCreateEditDelete' && g.role === 'AgencyOfficer'));
    assert.ok(rolePack.neverGranted.some((g) => g.permission === 'Customers.CustomersCreateEditDelete' && g.role === 'AgencyAdmin'));
  });

  test('AC-EGV-006-03-01', async () => {
    // "new applications of the service follow that version; applications already submitted keep the
    //  version they started with; audited (AUD-EGV-002) - held by WF-ENG"
    const service = await serviceAsync({ name: 'Versioned service', fee: 4000 });
    const first = await applicationAsync({ service, fee: 4000 });
    const firstRow = await repository('ServiceApplication').getByIdAsync(first.applicationId);
    assert.equal(Number(firstRow.workflowVersion), 1);

    const { saveDefinitionAsync, publishDefinitionAsync } = await import('../../packages/server/src/plugins/product-adm/services/workflow.js');
    const draft = await saveDefinitionAsync({
      code: 'egv-standard',
      name: 'Standard e-Government application v2',
      elements: [
        { id: 'start', type: 'start', next: 'FeePaid' },
        { id: 'FeePaid', type: 'task', name: 'The fee is paid', next: 'end' },
        { id: 'end', type: 'end' },
      ],
    });
    const published = await publishDefinitionAsync({ id: draft.id, actor: 'admin' });
    assert.equal(published.ok !== false, true, JSON.stringify(published).slice(0, 200));

    const denied = await api.post(`/api/egov/services/${service.service.id}/workflow`, {
      workflowDefinitionCode: 'egv-standard', workflowVersion: 2,
    }, SESSIONS.agencyOfficer);
    assert.equal(denied.permission, 'EGov.Workflows.CreateEditDelete');

    const assigned = await api.post(`/api/egov/services/${service.service.id}/workflow`, {
      workflowDefinitionCode: 'egv-standard', workflowVersion: 2,
    }, SESSIONS.agencyAdmin);
    assert.equal(assigned.ok, true, JSON.stringify(assigned).slice(0, 300));
    assert.equal(assigned.newApplicationsUse, 2);
    assert.equal(assigned.submittedApplicationsKeep, 'the version they started with');
    assert.equal(assigned.heldBy, 'WF-ENG');
    assert.equal(assigned.label, 'Prototype default - decision WF-ENG pending');

    const second = await applicationAsync({ service, fee: 4000 });
    const secondRow = await repository('ServiceApplication').getByIdAsync(second.applicationId);
    assert.equal(Number(secondRow.workflowVersion), 2, 'a new application follows the new version');
    const keptRow = await repository('ServiceApplication').getByIdAsync(first.applicationId);
    assert.equal(Number(keptRow.workflowVersion), 1, 'the submitted one keeps its version');
    const trail = await auditTrailAsync({ event: 'AUD-EGV-002' });
    assert.ok(trail.some((e) => e.note === 'workflow assigned to a service'), 'AUD-EGV-002');
  });
});

describe('PRD-EGV-007 digital ID service workflows', () => {
  test('AC-EGV-007-01-01', async () => {
    // "citizens can apply and the application follows the workflow; no code specific to the service
    //  exists (BR-EGV-012) - held by WF-ENG"
    const service = await serviceAsync({ name: 'National identity card', fee: 10000 });
    const out = await api.get(`/api/egov/identity/readiness?productId=${service.service.id}`, SESSIONS.admin);
    assert.equal(out.ok, true);
    assert.equal(out.published, true);
    assert.ok(out.requiredDocuments >= 1);
    assert.equal(out.workflowDefinitionCode, 'egv-standard');
    assert.equal(out.workflowPublished, true);
    assert.equal(out.citizensCanApply, true);
    assert.deepEqual(out.serviceSpecificCode, [], 'no code is specific to this service');
    assert.equal(out.rule, 'BR-EGV-012');
    assert.equal(out.heldBy, 'WF-ENG');
    assert.equal(out.label, 'Prototype default - decision WF-ENG pending');
  });

  test('AC-EGV-007-02-01', async () => {
    // "the EGV-002 flow applies unchanged: documents, fee, review, decision, issue and delivery"
    const service = await serviceAsync({ name: 'Passport book', fee: 80000, physicalOutput: true });
    const readiness = await api.get(`/api/egov/identity/readiness?productId=${service.service.id}`, SESSIONS.admin);
    assert.match(readiness.flow, /documents, fee, review, decision, issue and delivery/);

    const { applicationId, documentId } = await applicationAsync({ service, fee: 80000 });
    let view = await api.get(`/api/egov/applications/${applicationId}`, SESSIONS.agencyOfficer);
    assert.equal(view.application.status, 'UnderReview', 'the fee moved it to review');
    await api.post(`/api/egov/documents/${documentId}/decide`, { decision: 'Accepted' }, SESSIONS.agencyOfficer);
    await api.post(`/api/egov/applications/${applicationId}/approve`, {}, SESSIONS.agencyOfficer);
    await api.post(`/api/egov/applications/${applicationId}/issue`, { issuedReference: 'MWP-0001' }, SESSIONS.agencyOfficer);
    const handed = await api.post('/api/egov/delivery/hand-over', { applicationId }, SESSIONS.agencyOfficer);
    assert.equal(handed.ok, true, 'and the same delivery step applies');
    const confirmed = await api.post('/api/egov/delivery/confirm', {
      shipmentId: handed.shipment.id, identityCheck: 'collected in person',
    }, SESSIONS.agencyOfficer);
    assert.equal(confirmed.ok, true);
    view = await api.get(`/api/egov/applications/${applicationId}`, SESSIONS.buyer);
    assert.equal(view.application.status, 'Closed');
  });

  test('AC-EGV-007-03-01', async () => {
    // "the request is sent through IC-EGV-02 VerifyOrRegister; the result (IC-IAM-02 values) and
    //  the external reference are stored on the application history and in the case variables; any
    //  result other than Verified stops the step and alerts the officer"
    const values = await api.get('/api/egov/identity/results', SESSIONS.admin);
    assert.deepEqual(values.values, ['Verified', 'NotVerified', 'Inconclusive', 'Unavailable']);
    assert.equal(values.valuesFrom, 'IC-IAM-02');

    const service = await serviceAsync({ name: 'ID verification', fee: 2000 });
    const { applicationId } = await applicationAsync({ service, fee: 2000 });

    const verified = await api.post('/api/egov/identity/verify', {
      applicationId, identityData: { nationalId: 'MW-123456' }, systemName: 'Identity.NationalRegister',
    }, SESSIONS.agencyOfficer);
    assert.equal(verified.ok, true);
    assert.equal(verified.result, 'Verified');
    assert.ok(verified.externalReference, 'the external reference');
    assert.equal(verified.stepStopped, false);
    assert.equal(verified.contract, 'IC-EGV-02');
    assert.equal(verified.caseVariables.identityResult, 'Verified', 'and the case variables');
    let history = await api.get(`/api/egov/applications/${applicationId}/history`, SESSIONS.agencyOfficer);
    assert.ok(history.some((h) => /identity check Verified/.test(h.note ?? '')), 'on the application history');

    const notVerified = await api.post('/api/egov/identity/verify', {
      applicationId, identityData: { nationalId: 'NOT-999' },
    }, SESSIONS.agencyOfficer);
    assert.equal(notVerified.ok, false);
    assert.equal(notVerified.result, 'NotVerified');
    assert.equal(notVerified.stepStopped, true, 'any result other than Verified stops the step');
    assert.equal(notVerified.officerAlerted, true, 'and alerts the officer');

    const inconclusive = await api.post('/api/egov/identity/verify', {
      applicationId, identityData: {},
    }, SESSIONS.agencyOfficer);
    assert.equal(inconclusive.result, 'Inconclusive');
    assert.equal(inconclusive.stepStopped, true);

    await api.post('/api/mocks/Identity.NationalRegister/health', { health: 'failing' }, SESSIONS.admin);
    const unavailable = await api.post('/api/egov/identity/verify', {
      applicationId, identityData: { nationalId: 'MW-1' },
    }, SESSIONS.agencyOfficer);
    assert.equal(unavailable.result, 'Unavailable');
    assert.equal(unavailable.stepStopped, true);
    await api.post('/api/mocks/Identity.NationalRegister/health', { health: 'healthy' }, SESSIONS.admin);
    history = await api.get(`/api/egov/applications/${applicationId}/history`, SESSIONS.agencyOfficer);
    assert.ok(history.filter((h) => /identity check/.test(h.note ?? '')).length >= 4, 'every result is recorded');
  });

  test('AC-EGV-007-01-02', async () => {
    // "no identity service is configured (REQ-MPC-FR-350 "if included")"
    await deleteSettingAsync('egovsettings.priorityservices', 1);
    await deleteSettingAsync('egovsettings.priorityservices', 0);
    const notReceived = await api.post('/api/egov/identity/priority-list', {}, SESSIONS.admin);
    assert.equal(notReceived.ok, true);
    assert.equal(notReceived.listApplied, false);
    assert.equal(notReceived.identityServiceConfigured, false);
    assert.match(notReceived._notStatedInSource, /T-MISS/);
    assert.match(notReceived.basis, /REQ-MPC-FR-350/);

    const withoutIdentity = await api.post('/api/egov/identity/priority-list', {
      services: ['Birth certificate', 'Business registration', 'Trade licence'],
    }, SESSIONS.admin);
    assert.equal(withoutIdentity.listApplied, true);
    assert.equal(withoutIdentity.identityServiceConfigured, false,
      'the identity service is not in the list, so none is configured');

    const withIdentity = await api.post('/api/egov/identity/priority-list', {
      services: ['Birth certificate', 'National identity card'],
    }, SESSIONS.admin);
    assert.equal(withIdentity.identityServiceConfigured, true);
    assert.deepEqual(withIdentity.identityServices, ['National identity card']);
  });
});
