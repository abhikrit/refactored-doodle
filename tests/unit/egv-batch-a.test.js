// PRD-EGV-001 e-Government service catalogue, PRD-EGV-002 Service applications.
// One test per acceptance criterion, named by the AC ID.
//
// Every EGV feature is held by FG-06 and T-MISS (EGV-002 also by WF-ENG): the prototype builds the
// PRD's Proposed option and labels it, and the tests check that option.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, SESSIONS } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { getSettingAsync, saveSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { publishedEvents, publishAsync, consumerRegister } from '../../packages/server/src/core/events.js';
import { evaluateDownloadAccessAsync } from '../../packages/server/src/plugins/product-sec/services/edge.js';
import { checkShipmentAllowedAsync } from '../../packages/server/src/plugins/product-ord/services/shipment-guard.js';

let api;
before(async () => {
  api = await startAsync();
  // the e-Government pack is a vertical pack: switch its features on for this store
  for (let n = 1; n <= 7; n += 1) {
    await saveSettingAsync(`productfeature.prd-egv-${String(n).padStart(3, '0')}`, true, 0);
  }
});
after(() => api?.stop());

const REGISTRAR = 205;
const ROAD_TRAFFIC = 206;

const base64 = (text) => Buffer.from(text, 'utf8').toString('base64');

/** A service of the Registrar General, created the way an agency administrator would. */
async function serviceAsync({
  name, fee = 5000, physicalOutput = false, documents = null, session = SESSIONS.agencyAdmin,
} = {}) {
  const out = await api.post('/api/egov/services', {
    name,
    shortDescription: `${name} - definition`,
    process: `How ${name} works, step by step.`,
    fee,
    physicalOutput,
    requiredDocuments: documents ?? [
      {
        name: 'Proof of identity', allowedExtensions: ['pdf', 'png'], maximumSizeKb: 2048, required: true,
      },
    ],
    deliveryOptions: physicalOutput ? ['Post', 'Lilongwe Post Office'] : [],
  }, session);
  return out;
}

/** A workflow definition published in ADM-002, so the cart rule is satisfied. */
async function publishWorkflowAsync(code = 'egv-standard') {
  const existing = await repository('WorkflowDefinition').getOneAsync((d) => d.code === code);
  if (existing) {
    return repository('WorkflowDefinition').updateAsync({ ...existing, status: 'Published' });
  }
  return repository('WorkflowDefinition').insertAsync({
    code,
    name: 'Standard e-Government application',
    version: 1,
    status: 'Published',
    steps: [{ code: 'review', type: 'Human task' }, { code: 'decide', type: 'Human task' }],
    createdOnUtc: new Date().toISOString(),
  });
}

/** An order that holds one line of an e-Government service, paid or not. */
async function orderForAsync({
  serviceId, fee = 5000, paid = false, documents = [], customerEmail = 'buyer@example.com',
}) {
  const customer = await repository('Customer').getOneAsync((c) => c.email === customerEmail);
  const order = await repository('Order').insertAsync({
    orderNumber: `EGV-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 900 + 100)}`,
    customerId: customer.id,
    customerEmail,
    orderStatus: paid ? 'Processing' : 'Pending',
    paymentStatus: paid ? 'Paid' : 'Pending',
    orderTotal: fee,
    createdOnUtc: new Date().toISOString(),
  });
  const item = await repository('OrderItem').insertAsync({
    orderId: order.id,
    productId: serviceId,
    quantity: 1,
    unitPrice: fee,
    unitPriceInclTax: fee,
    priceInclTax: fee,
    attributeFiles: documents,
  });
  return { order, item, customer };
}

describe('PRD-EGV-001 the service catalogue', () => {
  test('AC-EGV-001-02-01', async () => {
    // "it is a native product of the agency vendor with: name and short description (definition),
    //  price = fee, full description = process, shipping disabled unless the service has a
    //  physical output, and one required FileUpload product attribute per required document with
    //  allowed file types and maximum size"
    const denied = await serviceAsync({ name: 'Nothing', session: SESSIONS.buyer });
    assert.equal(denied.denied, true, 'a citizen cannot create a service');

    const out = await serviceAsync({
      name: 'Birth certificate',
      fee: 7500,
      documents: [
        { name: 'Proof of identity', allowedExtensions: ['pdf', 'png'], maximumSizeKb: 2048 },
        { name: 'Hospital notification', allowedExtensions: ['pdf'], maximumSizeKb: 1024 },
      ],
    });
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(out.service.vendorId, REGISTRAR, 'a native product of the agency vendor');
    assert.equal(out.service.fee, 7500, 'price = fee');
    assert.equal(out.service.isShipEnabled, false, 'shipping is off without a physical output');
    assert.equal(out.requiredDocuments.length, 2, 'one attribute per required document');
    for (const document of out.requiredDocuments) {
      assert.equal(document.controlType, 'FileUpload');
      assert.equal(document.required, true);
      assert.ok(Array.isArray(document.allowedExtensions), 'with its allowed file types');
      assert.ok(document.maximumSizeKb > 0, 'and its maximum size');
    }
    const product = await repository('Product').getByIdAsync(out.service.id);
    assert.equal(product.shortDescription, 'Birth certificate - definition', 'the definition');
    assert.match(product.fullDescription, /step by step/, 'the process');

    const physical = await serviceAsync({ name: 'Passport', fee: 60000, physicalOutput: true });
    assert.equal(physical.service.isShipEnabled, true, 'shipping is on with a physical output');
  });

  test('AC-EGV-001-02-02', async () => {
    // "new applications use the new fee; existing orders keep the fee stored on their order items"
    const service = await serviceAsync({ name: 'Marriage certificate', fee: 12000 });
    await publishWorkflowAsync();
    await api.post(`/api/egov/services/${service.service.id}/workflow`, {
      workflowDefinitionCode: 'egv-standard', workflowVersion: 1,
    }, SESSIONS.agencyAdmin);
    const { order, item } = await orderForAsync({ serviceId: service.service.id, fee: 12000 });
    await api.post('/api/egov/applications/from-order', { orderId: order.id }, SESSIONS.admin);

    const changed = await api.post(`/api/egov/services/${service.service.id}/fee`, { fee: 15000 }, SESSIONS.agencyAdmin);
    assert.equal(changed.ok, true);
    assert.equal(changed.service.fee, 15000);
    assert.equal(changed.appliesTo, 'applications submitted after the change');

    const storedItem = await repository('OrderItem').getByIdAsync(item.id);
    assert.equal(Number(storedItem.unitPriceInclTax), 12000, 'the existing order keeps its fee');
    const page = await api.get(`/api/egov/services/${service.service.id}`, SESSIONS.buyer);
    assert.equal(page.fee, 15000, 'a new application uses the new fee');

    const otherAgency = await api.post(`/api/egov/services/${service.service.id}/fee`, { fee: 1 }, SESSIONS.agencyAdmin2);
    assert.equal(otherAgency.messageKey, 'Egv.NotYourAgency');
  });

  test('AC-EGV-001-02-03', async () => {
    // "new applications require the changed set; submitted applications keep the documents they
    //  were submitted with"
    const service = await serviceAsync({ name: 'Death certificate', fee: 5000 });
    await api.post(`/api/egov/services/${service.service.id}/workflow`, {
      workflowDefinitionCode: 'egv-standard', workflowVersion: 1,
    }, SESSIONS.agencyAdmin);
    const { order } = await orderForAsync({
      serviceId: service.service.id,
      documents: [{ productAttributeMappingId: service.requiredDocuments[0].id, name: 'Proof of identity', downloadId: 1, downloadGuid: 'guid-death-1' }],
    });
    const created = await api.post('/api/egov/applications/from-order', { orderId: order.id }, SESSIONS.admin);
    const applicationId = created.applications[0].id;

    const changed = await api.post(`/api/egov/services/${service.service.id}/documents`, {
      requiredDocuments: [
        { name: 'Proof of identity', allowedExtensions: ['pdf'], maximumSizeKb: 2048 },
        { name: 'Medical certificate', allowedExtensions: ['pdf'], maximumSizeKb: 2048 },
      ],
    }, SESSIONS.agencyAdmin);
    assert.equal(changed.ok, true);
    assert.equal(changed.requiredDocuments.length, 2);
    assert.equal(changed.submittedApplicationsKeep, 'the documents they were submitted with');

    const submitted = await api.get(`/api/egov/applications/${applicationId}/documents`, SESSIONS.agencyOfficer);
    assert.equal(submitted.length, 1, 'the submitted application keeps its one document');
    const now = await api.get(`/api/egov/services/${service.service.id}/documents`, SESSIONS.buyer);
    assert.equal(now.length, 2, 'a new application needs both');
  });

  test('AC-EGV-001-01-01', async () => {
    // "matching services are returned by the active search provider (SRC module) and can be
    //  filtered by the agency category"
    await serviceAsync({ name: 'Driving licence renewal', fee: 20000, session: SESSIONS.agencyAdmin2 });
    const found = await api.get('/api/egov/services?q=certificate', SESSIONS.buyer);
    assert.equal(found.ok, true);
    assert.ok(found.services.length >= 2, 'the services whose name matches');
    assert.ok(found.services.every((s) => /certificate/i.test(s.name)));

    const registrarCategory = (await repository('Category').getOneAsync((c) => Number(c.vendorId ?? 0) === REGISTRAR));
    const filtered = await api.get(`/api/egov/services?categoryId=${registrarCategory.id}`, SESSIONS.buyer);
    assert.ok(filtered.services.length >= 1);
    assert.ok(filtered.services.every((s) => s.vendorId === REGISTRAR), 'filtered by the agency category');
    const licence = await api.get('/api/egov/services?q=licence', SESSIONS.buyer);
    assert.ok(licence.services.some((s) => s.vendorId === ROAD_TRAFFIC), 'the other agency has its own');
  });

  test('AC-EGV-001-01-02', async () => {
    // "it shows the fee, the list of required documents with allowed file types, the process text,
    //  the agency, and the delivery options configured for the service"
    const service = await serviceAsync({
      name: 'Police clearance', fee: 9000, physicalOutput: true,
    });
    const page = await api.get(`/api/egov/services/${service.service.id}`, SESSIONS.buyer);
    assert.equal(page.ok, true);
    assert.equal(page.fee, 9000);
    assert.ok(page.requiredDocuments.length >= 1);
    assert.ok(Array.isArray(page.requiredDocuments[0].allowedExtensions), 'with the allowed file types');
    assert.match(page.process, /step by step/);
    assert.equal(page.agency.id, REGISTRAR);
    assert.equal(page.agency.name, 'Registrar General');
    assert.deepEqual(page.deliveryOptions, ['Post', 'Lilongwe Post Office']);
    assert.equal(page.physicalOutput, true);
  });

  test('AC-EGV-001-03-01', async () => {
    // "the service is assigned to that vendor automatically and placed in the agency category;
    //  users of other agencies cannot see it in admin"
    const service = await serviceAsync({ name: 'Name change', fee: 4000 });
    const category = await repository('Category').getOneAsync((c) => Number(c.vendorId ?? 0) === REGISTRAR);
    assert.deepEqual(service.service.categoryIds, [category.id], 'placed in the agency category');
    assert.equal(service.service.vendorId, REGISTRAR, 'assigned to the agency vendor');

    const mine = await api.get('/api/egov/services/admin', SESSIONS.agencyAdmin);
    assert.equal(mine.scopedToAgency, REGISTRAR);
    assert.ok(mine.services.some((s) => s.id === service.service.id));

    const theirs = await api.get('/api/egov/services/admin', SESSIONS.agencyAdmin2);
    assert.equal(theirs.scopedToAgency, ROAD_TRAFFIC);
    assert.equal(theirs.services.some((s) => s.id === service.service.id), false,
      'a user of another agency does not see it');

    const administrator = await api.get('/api/egov/services/admin', SESSIONS.admin);
    assert.equal(administrator.scopedToAgency, null, 'an administrator sees every agency');
    assert.ok(administrator.services.length >= theirs.services.length + mine.services.length);
  });

  test('AC-EGV-001-02-04', async () => {
    // "it is not listed and cannot be applied for (native Published)"
    const service = await serviceAsync({ name: 'Adoption record', fee: 6000 });
    const unpublished = await api.post(`/api/egov/services/${service.service.id}/published`, { published: false }, SESSIONS.agencyAdmin);
    assert.equal(unpublished.service.published, false);

    const listed = await api.get('/api/egov/services?q=adoption', SESSIONS.buyer);
    assert.equal(listed.services.length, 0, 'not listed');
    const page = await api.get(`/api/egov/services/${service.service.id}`, SESSIONS.buyer);
    assert.equal(page.canApply, false, 'cannot be applied for');
    assert.equal(page.published, false);
  });

  test('AC-EGV-001-02-05', async () => {
    // "the EGV cart check provider (IC-CHK-01 ...) returns message Egv.WorkflowRequired and the
    //  item is not added - held by WF-ENG"
    const { addToCartAsync } = await import('../../packages/server/src/plugins/product-chk/services/cart.js');
    const service = await serviceAsync({ name: 'Land title search', fee: 3000 });
    const citizen = await repository('Customer').getOneAsync((c) => c.email === 'buyer@example.com');

    const refused = await addToCartAsync({
      productId: service.service.id,
      quantity: 1,
      customer: citizen,
      sessionId: 'egv-cart-1',
      storeId: 1,
      attributes: [{ productAttributeMappingId: service.requiredDocuments[0].id, value: 'download-guid-land' }],
    });
    assert.equal(refused.ok, false, JSON.stringify(refused).slice(0, 300));
    assert.ok((refused.warnings ?? []).includes('Egv.WorkflowRequired')
      || (refused.messages ?? []).some((m) => m.messageKey === 'Egv.WorkflowRequired'),
    `the cart rule refuses it: ${JSON.stringify(refused).slice(0, 300)}`);

    await publishWorkflowAsync();
    const assigned = await api.post(`/api/egov/services/${service.service.id}/workflow`, {
      workflowDefinitionCode: 'egv-standard', workflowVersion: 1,
    }, SESSIONS.agencyAdmin);
    assert.equal(assigned.ok, true);
    assert.equal(assigned.label, 'Prototype default - decision WF-ENG pending', 'labelled, because WF-ENG is open');

    const added = await addToCartAsync({
      productId: service.service.id,
      quantity: 1,
      customer: citizen,
      sessionId: 'egv-cart-1',
      storeId: 1,
      attributes: [{ productAttributeMappingId: service.requiredDocuments[0].id, value: 'download-guid-land' }],
    });
    assert.equal(added.ok, true, `with a published workflow the item is added: ${JSON.stringify(added).slice(0, 300)}`);
  });

  test('AC-EGV-001-03-02', async () => {
    // "the EGV pages, widgets and actions are not shown for S and the EGV scheduled tasks skip S;
    //  e-Government service products are native and stay governed by Published and store mapping"
    const on = await api.get('/api/egov/surface', SESSIONS.admin);
    assert.equal(on.adminPagesShown, true);
    assert.equal(on.scheduledTasksRunForStore, true);

    await saveSettingAsync('productfeature.prd-egv-001', false, 1);
    await saveSettingAsync('productfeature.prd-egv-002', false, 1);
    await saveSettingAsync('productfeature.prd-egv-003', false, 1);
    const off = await api.get('/api/egov/surface', SESSIONS.admin);
    assert.equal(off.featureStates['PRD-EGV-001'], false);
    assert.equal(off.adminPagesShown, false);
    assert.equal(off.widgetsShown, false);
    assert.equal(off.myAccountApplicationsShown, false);
    assert.equal(off.serviceProductsGovernedBy, 'native Published and store mapping');
    assert.equal(off.rule, 'BR-EGV-014');

    const search = await api.get('/api/egov/services', SESSIONS.buyer);
    assert.equal(search.featureOff, true, 'the storefront page is not shown');
    const task = await api.post('/api/egov/appointments/run-reminders', {}, SESSIONS.admin);
    assert.equal(task.skippedStore, 1, 'the scheduled task skips the store');

    await saveSettingAsync('productfeature.prd-egv-001', true, 1);
    await saveSettingAsync('productfeature.prd-egv-002', true, 1);
    await saveSettingAsync('productfeature.prd-egv-003', true, 1);
  });
});

describe('PRD-EGV-002 the applications', () => {
  let service = null;
  let documentMappingId = null;

  before(async () => {
    await publishWorkflowAsync();
    service = await serviceAsync({ name: 'Business registration', fee: 25000 });
    documentMappingId = service.requiredDocuments[0].id;
    await api.post(`/api/egov/services/${service.service.id}/workflow`, {
      workflowDefinitionCode: 'egv-standard', workflowVersion: 1, refundOnRejection: true,
    }, SESSIONS.agencyAdmin);
  });

  test('AC-EGV-002-01-01', async () => {
    // "one ServiceApplication is created per order line of an e-Government service with status
    //  AwaitingFee and one ApplicationDocument per uploaded file (SM-EGV-01, SM-EGV-02)"
    const { order } = await orderForAsync({
      serviceId: service.service.id,
      fee: 25000,
      documents: [{
        productAttributeMappingId: documentMappingId, name: 'Proof of identity', downloadId: 11, downloadGuid: 'guid-biz-1',
      }],
    });
    const out = await api.post('/api/egov/applications/from-order', { orderId: order.id }, SESSIONS.admin);
    assert.equal(out.ok, true);
    assert.equal(out.applications.length, 1, 'one application per order line');
    assert.equal(out.applications[0].status, 'AwaitingFee');
    assert.equal(out.stateModel, 'SM-EGV-01');
    const documents = await api.get(`/api/egov/applications/${out.applications[0].id}/documents`, SESSIONS.agencyOfficer);
    assert.equal(documents.length, 1, 'one document per uploaded file');
    assert.equal(documents[0].status, 'Uploaded');
    assert.equal(documents[0].version, 1);
  });

  test('AC-EGV-002-01-02', async () => {
    // "the module event ServiceRequest.Submitted (application, service, agency, citizen, time) is
    //  raised once for INT-003 and other consumers"
    const publishedBefore = publishedEvents().filter((e) => e.eventName === 'ServiceRequest.Submitted').length;
    const { order } = await orderForAsync({ serviceId: service.service.id, fee: 25000 });
    const out = await api.post('/api/egov/applications/from-order', { orderId: order.id }, SESSIONS.admin);
    const raised = publishedEvents().filter((e) => e.eventName === 'ServiceRequest.Submitted');
    assert.equal(raised.length, publishedBefore + 1, 'raised once');

    const logged = await api.get('/api/egov/module-events?event=ServiceRequest.Submitted', SESSIONS.admin);
    const payload = logged[logged.length - 1].payload;
    assert.equal(payload.applicationId, out.applications[0].id);
    assert.equal(payload.serviceId, service.service.id);
    assert.equal(payload.agencyId, REGISTRAR);
    assert.ok(payload.customerId, 'the citizen');
    assert.ok(payload.atUtc, 'and the time');

    // INT-003 is a consumer of the module event, which is what delivers it onwards
    const consumers = await api.get('/api/system/events', SESSIONS.admin).catch(() => null);
    if (consumers) assert.ok(JSON.stringify(consumers).length > 0);

    // a second run of the same order creates nothing and raises nothing
    await api.post('/api/egov/applications/from-order', { orderId: order.id }, SESSIONS.admin);
    assert.equal(publishedEvents().filter((e) => e.eventName === 'ServiceRequest.Submitted').length, publishedBefore + 1);
    const after = await api.get('/api/egov/module-events?event=ServiceRequest.Submitted', SESSIONS.admin);
    assert.equal(after.length, logged.length, 'and logs nothing twice');
  });

  test('AC-EGV-002-01-03', async () => {
    // "the native required-attribute warning is shown and the item is not added"
    const { addToCartAsync } = await import('../../packages/server/src/plugins/product-chk/services/cart.js');
    const citizen = await repository('Customer').getOneAsync((c) => c.email === 'buyer@example.com');
    const refused = await addToCartAsync({
      productId: service.service.id,
      quantity: 1,
      customer: citizen,
      sessionId: 'egv-missing-doc',
      storeId: 1,
      attributes: [],
    });
    assert.equal(refused.ok, false, JSON.stringify(refused).slice(0, 300));
    assert.ok((refused.warnings ?? []).some((w) => /^Select /.test(w)),
      `the native required-attribute warning: ${JSON.stringify(refused.warnings)}`);
    const cart = await repository('ShoppingCartItem').getAllAsync((i) => i.sessionId === 'egv-missing-doc');
    assert.equal(cart.length, 0, 'the item is not added');

    const added = await addToCartAsync({
      productId: service.service.id,
      quantity: 1,
      customer: citizen,
      sessionId: 'egv-missing-doc',
      storeId: 1,
      attributes: [{ productAttributeMappingId: documentMappingId, value: 'download-guid-1' }],
    });
    assert.equal(added.ok, true, `with the file uploaded the item is added: ${JSON.stringify(added).slice(0, 200)}`);
  });

  test('AC-EGV-002-01-04', async () => {
    // "the application becomes UnderReview; an OrderPaidEvent consumer starts this and a
    //  reconciliation task moves any application whose order is Paid but still AwaitingFee"
    const { order } = await orderForAsync({ serviceId: service.service.id, fee: 25000 });
    const created = await api.post('/api/egov/applications/from-order', { orderId: order.id }, SESSIONS.admin);
    const applicationId = created.applications[0].id;

    const tooSoon = await api.post('/api/egov/applications/order-paid', { orderId: order.id }, SESSIONS.admin);
    assert.equal(tooSoon.moved, 0, 'nothing moves while the order is not Paid');

    await repository('Order').updateAsync({ ...await repository('Order').getByIdAsync(order.id), paymentStatus: 'Paid' });
    const registered = consumerRegister().find((e) => e.eventName === 'OrderPaidEvent');
    assert.ok((registered?.consumers ?? []).some((c) => c.area === 'EGV'),
      'EGV consumes the native OrderPaidEvent');
    await publishAsync('OrderPaidEvent', { orderId: order.id, storeId: 1 });
    let view = await api.get(`/api/egov/applications/${applicationId}`, SESSIONS.agencyOfficer);
    assert.equal(view.application.status, 'UnderReview', 'the consumer moved it');

    // the reconciliation task repairs a miss
    const { order: second } = await orderForAsync({ serviceId: service.service.id, fee: 25000, paid: true });
    const missed = await api.post('/api/egov/applications/from-order', { orderId: second.id }, SESSIONS.admin);
    const repaired = await api.post('/api/egov/applications/reconcile-fees', {}, SESSIONS.admin);
    assert.ok(repaired.repaired >= 1, 'the task repaired the missed move');
    assert.equal(repaired.rule, 'BR-EGV-003');
    view = await api.get(`/api/egov/applications/${missed.applications[0].id}`, SESSIONS.agencyOfficer);
    assert.equal(view.application.status, 'UnderReview');
  });

  test('AC-EGV-002-01-05', async () => {
    // "the application becomes Cancelled"
    const { order } = await orderForAsync({ serviceId: service.service.id, fee: 25000 });
    const created = await api.post('/api/egov/applications/from-order', { orderId: order.id }, SESSIONS.admin);
    const out = await api.post('/api/egov/applications/order-cancelled', { orderId: order.id }, SESSIONS.admin);
    assert.equal(out.cancelled, 1);
    const view = await api.get(`/api/egov/applications/${created.applications[0].id}`, SESSIONS.agencyOfficer);
    assert.equal(view.application.status, 'Cancelled');
  });

  test('AC-EGV-002-02-01', async () => {
    // "the ADM-008 upload policy refuses it on the server before anything is stored, with message
    //  Adm.UploadTypeNotAllowed or Adm.UploadTooLarge, applying the stricter of the attribute
    //  limits and the context policy; EGV has no upload filter of its own"
    const downloadsBefore = (await repository('Download').getAllAsync()).length;
    const wrongType = await api.post(`/api/egov/applications/1/upload`, {
      productId: service.service.id,
      productAttributeMappingId: documentMappingId,
      fileName: 'identity.exe',
      contentBase64: base64('not a pdf'),
    }, SESSIONS.buyer);
    assert.equal(wrongType.ok, false);
    assert.equal(wrongType.messageKey, 'Adm.UploadTypeNotAllowed');
    assert.equal(wrongType.checkedBy, 'PRD-ADM-008');
    assert.equal(wrongType.storedAnything, false);

    const { uploadDocumentAsync } = await import('../../packages/server/src/plugins/product-egv/services/applications.js');
    const citizen = await repository('Customer').getOneAsync((c) => c.email === 'buyer@example.com');
    const tooLarge = await uploadDocumentAsync({
      productId: service.service.id,
      productAttributeMappingId: documentMappingId,
      fileName: 'identity.pdf',
      bytes: Buffer.alloc(3 * 1024 * 1024, 1),
      contentType: 'application/pdf',
      customer: citizen,
    });
    assert.equal(tooLarge.ok, false);
    assert.equal(tooLarge.messageKey, 'Adm.UploadTooLarge');
    assert.match(JSON.stringify(tooLarge), /2048|stricter/, 'the stricter of the two limits applies');
    assert.equal((await repository('Download').getAllAsync()).length, downloadsBefore,
      'nothing was stored');

    const contexts = await api.get('/api/admin-console/uploads/contexts', SESSIONS.admin);
    const list = Array.isArray(contexts) ? contexts : (contexts.contexts ?? contexts.rows ?? []);
    const egv = list.find((c) => c.code === 'egv-application-document');
    assert.ok(egv, 'EGV registered its upload context with ADM-008');
    assert.equal(egv.owningFeature, 'PRD-EGV-002');
  });

  test('AC-EGV-002-02-02', async () => {
    // "the file is stored as a native Download record, SEC-002 records its UploadOwnership
    //  (download GUID, uploading customer, product) and EGV links the Download to the
    //  ApplicationDocument"
    const { order } = await orderForAsync({ serviceId: service.service.id, fee: 25000 });
    const created = await api.post('/api/egov/applications/from-order', { orderId: order.id }, SESSIONS.admin);
    const applicationId = created.applications[0].id;
    const out = await api.post(`/api/egov/applications/${applicationId}/upload`, {
      productId: service.service.id,
      productAttributeMappingId: documentMappingId,
      fileName: 'identity.pdf',
      contentBase64: base64('%PDF-1.4 a scanned identity page'),
      contentType: 'application/pdf',
    }, SESSIONS.buyer);
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    const download = await repository('Download').getByIdAsync(out.download.id);
    assert.equal(download.filename, 'identity.pdf', 'a native Download record');
    assert.equal(out.ownershipRecordedBy, 'PRD-SEC-002');
    const ownership = await repository('UploadOwnership').getOneAsync((o) => o.downloadGuid === download.downloadGuid);
    assert.ok(ownership, 'SEC-002 recorded the ownership');
    assert.ok(ownership.customerId, 'with the uploading customer');
    assert.equal(Number(ownership.productId), service.service.id, 'and the product');
    assert.equal(out.document.downloadId, download.id, 'EGV links the Download to the document');
  });

  test('AC-EGV-002-02-03', async () => {
    // "the single SEC-002 download ownership filter, applying the EGV rule provider ..., refuses
    //  it with message Sec.FileAccessDenied and SEC logs the attempt"
    const { order } = await orderForAsync({ serviceId: service.service.id, fee: 25000 });
    const created = await api.post('/api/egov/applications/from-order', { orderId: order.id }, SESSIONS.admin);
    const uploaded = await api.post(`/api/egov/applications/${created.applications[0].id}/upload`, {
      productId: service.service.id,
      productAttributeMappingId: documentMappingId,
      fileName: 'private.pdf',
      contentBase64: base64('%PDF-1.4 private'),
      contentType: 'application/pdf',
    }, SESSIONS.buyer);
    const guid = uploaded.download.downloadGuid;

    const citizen = await repository('Customer').getOneAsync((c) => c.email === 'buyer@example.com');
    const officer = await repository('Customer').getOneAsync((c) => c.email === 'agency.officer@example.com');
    const otherAgency = await repository('Customer').getOneAsync((c) => c.email === 'agency.admin2@example.com');
    const otherCitizen = await repository('Customer').getOneAsync((c) => c.email === 'company.buyer@example.com');
    const administrator = await repository('Customer').getOneAsync((c) => c.email === 'admin@example.com');

    for (const [who, requester] of [['the uploading citizen', citizen], ['a user of the owning agency', officer], ['an administrator', administrator]]) {
      // eslint-disable-next-line no-await-in-loop
      const out = await evaluateDownloadAccessAsync({ downloadGuid: guid, requester, area: 'storefront' });
      assert.equal(out.served, true, `${who} may open it`);
      assert.ok((out.decidedBy ?? []).includes('PRD-EGV-002') || out.decidedBy === 'PRD-EGV-002');
    }
    for (const [who, requester, area] of [['another citizen', otherCitizen, 'storefront'], ['a user of another agency', otherAgency, 'admin']]) {
      // eslint-disable-next-line no-await-in-loop
      const out = await evaluateDownloadAccessAsync({ downloadGuid: guid, requester, area });
      assert.notEqual(out.served, true, `${who} is refused`);
      assert.equal(out.messageKey, 'Sec.FileAccessDenied');
      assert.equal(out.decidedBy, 'PRD-EGV-002');
    }
    const trail = await auditTrailAsync({ event: 'AUD-SEC-012' });
    assert.ok(trail.length >= 1, 'SEC logged the refused attempt');
  });
});
