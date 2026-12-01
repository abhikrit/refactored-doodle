// PRD-INT batch B: the ERP and finance connector framework PRD-INT-005 (12 ACs), the SAGE 200
// adapter PRD-INT-006 (4), the PostGlobal adapter PRD-INT-007 (6) and banking PRD-INT-008 (4).
// One test per AC, named by AC ID.
//
// BR-INT-020 one master of record per entity type; BR-INT-021 a posting is idempotent per
// external key; BR-INT-022 a batch is final only when the external system acknowledges it.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import {
  getSettingAsync, saveSettingAsync, deleteSettingAsync,
} from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { deliveriesAsync } from '../../packages/server/src/core/messages.js';
import { providers } from '../../packages/server/src/core/providers.js';
import { consumerRegister, publishAsync } from '../../packages/server/src/core/events.js';
import {
  saveConnectorAsync, connectorAsync, connectorsAsync, masterOfRecordAsync, adapterRegister,
  runOperationAsync, registerStepOperationsAsync, linksAsync, checkCredentialsAsync,
} from '../../packages/server/src/plugins/product-int/services/connectors.js';
import {
  enqueuePostingAsync, closePeriodAsync, runPostingTaskAsync, rePostAsync, reconcileAsync,
  resolveExceptionAsync, postingBatchesAsync, postingExceptionsAsync, postingReportAsync,
  POSTING_STATE,
} from '../../packages/server/src/plugins/product-int/services/posting.js';
import {
  applyInboundRecordAsync, enqueueOutboundRecordAsync, managedFieldsAsync, connectorKitAsync,
  runContractTestsAsync,
} from '../../packages/server/src/plugins/product-int/services/erp.js';
import {
  sagePostingSpecificationAsync, handOffToPostGlobalAsync, setTrackingNumberAsync,
  submitPostGlobalEventsAsync, subscribePostGlobalAsync, runStatementTaskAsync,
  verifyAccountAsync, ktdaBankAsync,
} from '../../packages/server/src/plugins/product-int/services/adapters.js';
import { messagesAsync, MESSAGE_STATE } from '../../packages/server/src/plugins/product-int/services/outbox.js';
import { mockRegistry } from '../../packages/mocks/src/index.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const mark = () => `${Date.now().toString().slice(-6)}${(n += 1)}`;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const financeAsync = () => byEmail('finance@example.com');
const catalogueAsync = () => byEmail('catalogue@example.com');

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

async function erpAsync({
  systemName = 'Erp.Generic', masterOfRecord = {}, postingMode = 'per order', postingPeriod = 'month',
  isActive = true, environment = 'Test',
} = {}) {
  const saved = await saveConnectorAsync({
    systemName,
    adapterType: systemName === 'SAGE200' ? 'SAGE200' : 'ERP',
    environment,
    endpointUrl: `https://${systemName.toLowerCase()}.example/api`,
    credentials: `secret-for-${systemName}`,
    interfaceVersion: '1.0',
    masterOfRecord,
    postingMode,
    postingPeriod,
    isActive,
    system: true,
    storeId: 1,
  });
  assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 300));
  return saved.connector;
}

async function paidOrderAsync(m, extra = {}) {
  return repository('Order').insertAsync({
    orderNumber: `ERP-${m}`,
    orderStatus: 'Processing',
    paymentStatus: 'Paid',
    total: 500,
    taxTotal: 50,
    storeId: 1,
    createdOnUtc: new Date().toISOString(),
    updatedOnUtc: new Date().toISOString(),
    ...extra,
  });
}

/* ================================ PRD-INT-005 the ERP framework ======================= */

describe('PRD-INT-005 the ERP and finance connector framework', () => {
  test('AC-INT-005-01-01', async () => {
    const m = mark();
    await erpAsync({ postingMode: 'per order' });
    const order = await paidOrderAsync(m);
    // the consumer only enqueues
    await publishAsync('OrderPaidEvent', { order });
    const queued = await repository('PostingQueueItem')
      .getAllAsync((q) => Number(q.orderId) === Number(order.id));
    assert.equal(queued.length, 1, 'the consumer enqueued one posting');
    assert.equal(queued[0].status, 'Queued', 'and sent nothing itself');
    const register = consumerRegister().find((c) => c.eventName === 'OrderPaidEvent');
    assert.ok(register.consumers.some((c) => c.feature === 'PRD-INT-005'));

    const closed = await closePeriodAsync({ systemName: 'Erp.Generic', system: true, storeId: 1 });
    assert.equal(closed.ok, true, JSON.stringify(closed).slice(0, 200));
    const run = await runPostingTaskAsync({ systemName: 'Erp.Generic', storeId: 1 });
    assert.equal(run.ok, true, JSON.stringify(run).slice(0, 200));
    const batch = run.posted.find((b) => b.postingType === 'Sales');
    assert.ok(batch, 'the posting task sent the sales document');
    assert.equal(batch.status, POSTING_STATE.posted);
    assert.ok(batch.externalReference, 'and stored the ERP reference');
    const lines = await repository('PostingLine').getAllAsync((l) => Number(l.batchId) === Number(batch.id));
    assert.equal(lines[0].orderNumber, order.orderNumber, 'with the order number');
    assert.equal(Number(lines[0].amount), 500, 'the totals');
    assert.equal(Number(lines[0].tax), 50, 'and the tax');
  });

  test('AC-INT-005-01-02', async () => {
    const m = mark();
    await erpAsync({ postingMode: 'per order' });
    const order = await paidOrderAsync(m, { paymentStatus: 'Refunded' });
    await publishAsync('OrderRefundedEvent', { order });
    const queued = await repository('PostingQueueItem')
      .getAllAsync((q) => Number(q.orderId) === Number(order.id) && q.postingType === 'Refunds');
    assert.equal(queued.length, 1, 'a refund posting is enqueued');
    await closePeriodAsync({ systemName: 'Erp.Generic', system: true, storeId: 1 });
    const run = await runPostingTaskAsync({ systemName: 'Erp.Generic', storeId: 1 });
    const refund = run.posted.find((b) => b.postingType === 'Refunds');
    assert.ok(refund, 'and sent as a refund posting');
    assert.ok(refund.externalReference, 'referencing the original posting through the external reference');
  });

  test('AC-INT-005-01-03', async () => {
    const m = mark();
    await erpAsync({ postingMode: 'summarised', postingPeriod: 'month' });
    const first = await paidOrderAsync(m);
    const second = await paidOrderAsync(`${m}b`);
    await publishAsync('OrderPaidEvent', { order: first });
    await publishAsync('OrderPaidEvent', { order: second });
    const closed = await closePeriodAsync({ systemName: 'Erp.Generic', system: true, storeId: 1 });
    assert.equal(closed.mode, 'summarised');
    assert.equal(closed.onePerPeriodAndType, true);
    const sales = closed.batches.filter((b) => b.postingType === 'Sales');
    assert.equal(sales.length, 1, 'one batch per period and posting type, not one per order');
    assert.equal(Number(sales[0].lineCount), 2);
    assert.equal(Number(sales[0].amount), 1000);

    const noPeriod = await withSettingsAsync({ 'int.erp.postingperiod': undefined }, async () => {
      await saveConnectorAsync({
        systemName: 'Erp.Generic', adapterType: 'ERP', postingMode: 'summarised', postingPeriod: null, isActive: true, system: true, storeId: 1,
      });
      return closePeriodAsync({ systemName: 'Erp.Generic', system: true, storeId: 1 });
    });
    assert.equal(noPeriod.ok, false, 'the period is a setting with no default');
    assert.deepEqual(noPeriod.notStatedInSource, ['int.erp.postingperiod']);
  });

  test('AC-INT-005-01-04', async () => {
    const m = mark();
    await erpAsync({ systemName: 'SAGE200', postingMode: 'per order' });
    const order = await paidOrderAsync(m);
    await enqueuePostingAsync({ order, postingType: 'Sales', systemName: 'SAGE200', storeId: 1 });
    await closePeriodAsync({ systemName: 'SAGE200', system: true, storeId: 1 });
    mockRegistry.SAGE200.specificationReceived = false;
    const { setMockHealth, resetMocks } = await import('../../packages/mocks/src/index.js');
    setMockHealth('SAGE200', 'failing');
    const run = await runPostingTaskAsync({ systemName: 'SAGE200', storeId: 1 });
    resetMocks();
    const failed = run.failed[0];
    assert.ok(failed, JSON.stringify(run).slice(0, 300));
    assert.equal(failed.status, POSTING_STATE.failed);
    assert.ok(failed.lastError, 'with the reason the ERP gave');
    const exceptions = await postingExceptionsAsync({ systemName: 'SAGE200', customer: await adminAsync() });
    assert.ok(exceptions.some((e) => Number(e.batchId) === Number(failed.id)), 'it is in the posting exceptions');
    const after = await repository('Order').getByIdAsync(order.id);
    assert.equal(after.orderStatus, order.orderStatus, 'and the order is not changed');
    assert.equal(after.paymentStatus, order.paymentStatus);
  });

  test('AC-INT-005-02-01', async () => {
    const m = mark();
    await erpAsync({ masterOfRecord: { Product: 'Erp.Generic' } });
    const product = await repository('Product').insertAsync({
      name: `An ERP-mastered product ${m}`, sku: `MST-${m}`, published: true, price: 100, createdOnUtc: new Date().toISOString(),
    });
    const applied = await applyInboundRecordAsync({
      systemName: 'Erp.Generic',
      entityName: 'Product',
      externalKey: `MST-${m}`,
      values: { name: `Renamed by the ERP ${m}`, price: 150 },
      system: true,
      storeId: 1,
    });
    assert.equal(applied.ok, true, JSON.stringify(applied).slice(0, 300));
    assert.match(applied.through, /IProductService/);
    assert.match(applied.through, /CAT-002/, 'and so through the override that owns it');
    const after = await repository('Product').getByIdAsync(product.id);
    assert.equal(after.name, `Renamed by the ERP ${m}`);
    const trail = await auditTrailAsync({ entity: 'Product', entityId: product.id });
    const entry = trail.find((e) => e.event === 'AUD-INT-008');
    assert.ok(entry, 'the SEC-004 trail records it');
    assert.equal(entry.before.name, `An ERP-mastered product ${m}`, 'before');
    assert.equal(entry.after.name, `Renamed by the ERP ${m}`, 'and after');
    const links = await linksAsync({ entityName: 'Product', systemName: 'Erp.Generic' });
    assert.ok(links.some((l) => l.externalKey === `MST-${m}`), 'and the external key is linked');

    // BR-INT-020: a change from a system that is not the master is not applied
    await erpAsync({ masterOfRecord: { Product: 'platform' } });
    const refused = await applyInboundRecordAsync({
      systemName: 'Erp.Generic',
      entityName: 'Product',
      externalKey: `MST-${m}`,
      values: { name: 'Should not be applied' },
      system: true,
      storeId: 1,
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.rule, 'BR-INT-020');
    assert.equal(refused.nothingApplied, true);
    const unchanged = await repository('Product').getByIdAsync(product.id);
    assert.equal(unchanged.name, `Renamed by the ERP ${m}`);
  });

  test('AC-INT-005-02-02', async () => {
    const m = mark();
    await erpAsync({ masterOfRecord: { Product: 'Erp.Generic' } });
    const managed = await managedFieldsAsync({ entityName: 'Product', storeId: 1 });
    assert.equal(managed.master, 'Erp.Generic');
    assert.ok(managed.managed.includes('price'), 'the fields the ERP masters are marked');
    assert.equal(managed.messageKey, 'Int.ErpManagedField');
    assert.match(managed.message, /managed in the connected system/);
    assert.equal(managed.sentToExternal, false, 'a value changed here is not sent');
    assert.equal(managed.replacedAtNextSync, true, 'and is replaced at the next synchronisation');

    await erpAsync({ masterOfRecord: { Product: 'platform' } });
    const none = await managedFieldsAsync({ entityName: 'Product', storeId: 1 });
    assert.deepEqual(none.managed, [], 'with the platform as master nothing is marked');
    assert.equal(none.message, null);
  });

  test('AC-INT-005-02-03', async () => {
    const m = mark();
    await erpAsync({ masterOfRecord: { Customer: 'platform' } });
    const customer = await repository('Customer').insertAsync({
      email: `erp.sync.${m}@example.com`,
      firstName: 'Erp',
      lastName: 'Sync',
      roles: ['Registered'],
      active: true,
      deleted: false,
      createdOnUtc: new Date().toISOString(),
    });
    await publishAsync('EntityInsertedEvent<Customer>', { customerId: customer.id, storeId: 1 });
    const out = await messagesAsync({ channel: 'Erp.Generic' });
    const created = out.find((x) => x.messageType === 'customer.created'
      && Number(x.payload?.customerId) === Number(customer.id));
    assert.ok(created, 'the consumer enqueued the change');
    assert.equal(created.status, MESSAGE_STATE.queued, 'and the adapter sends it from the task');
    const register = consumerRegister().find((c) => c.eventName === 'EntityUpdatedEvent<Customer>');
    assert.ok(register.consumers.some((c) => c.feature === 'PRD-INT-005'));

    await publishAsync('EntityUpdatedEvent<Customer>', { customerId: customer.id, storeId: 1 });
    const updated = (await messagesAsync({ channel: 'Erp.Generic' }))
      .find((x) => x.messageType === 'customer.updated' && Number(x.payload?.customerId) === Number(customer.id));
    assert.ok(updated, 'and an update too');
  });

  test('AC-INT-005-02-04', async () => {
    const m = mark();
    await erpAsync({ masterOfRecord: { Product: 'Erp.Generic', StockLevel: 'Erp.Generic' } });
    const product = await repository('Product').insertAsync({
      name: `A stock-synced product ${m}`,
      sku: `STK-${m}`,
      published: true,
      price: 100,
      manageInventoryMethod: 'ManageStock',
      stockQuantity: 10,
      createdOnUtc: new Date().toISOString(),
    });
    const applied = await applyInboundRecordAsync({
      systemName: 'Erp.Generic',
      entityName: 'Product',
      externalKey: `STK-${m}`,
      values: { stockQuantity: 25 },
      system: true,
      storeId: 1,
    });
    assert.equal(applied.ok, true, JSON.stringify(applied).slice(0, 300));
    assert.match(applied.stock.through, /IC-INV-01 PostMovement/, 'stock synchronisation is INV-012 on this framework');
    assert.match(applied.stock.through, /INV-012 owns stock/);
    const history = await repository('StockQuantityHistory')
      .getAllAsync((h) => Number(h.productId) === Number(product.id));
    assert.ok(history.length >= 1, 'and the movement left INV stock history');
  });

  test('AC-INT-005-03-01', async () => {
    const kit = connectorKitAsync();
    assert.equal(kit.template.contract, 'IC-INT-03');
    assert.deepEqual(kit.template.operations, ['PostDocument', 'GetPostingStatus', 'PullChanges', 'PushChanges', 'GetTotals']);
    assert.equal(kit.contractTests.length, 5, 'the kit gives a contract test suite');
    assert.match(kit.acceptance, /only when every contract test passes/);

    await erpAsync({ systemName: 'Erp.Generic', environment: 'Test' });
    const run = await runContractTestsAsync({ systemName: 'Erp.Generic', environment: 'Test' });
    assert.equal(run.ok, true, JSON.stringify(run).slice(0, 300));
    assert.equal(run.accepted, true, 'the adapter is accepted when every test passes');
    assert.equal(run.results.length, 5);

    const { setMockHealth, resetMocks } = await import('../../packages/mocks/src/index.js');
    setMockHealth('Erp.Generic', 'failing');
    const failed = await runContractTestsAsync({ systemName: 'Erp.Generic', environment: 'Test' });
    resetMocks();
    assert.equal(failed.accepted, false, 'and not accepted when one fails');
    assert.match(failed.message, /not accepted until every contract test passes/);
  });

  test('AC-INT-005-04-01', async () => {
    // held by KG-03: KTDA has not named its ERP or its interface, so the adapter is the generic
    // framework one and the two criteria hold for it
    const m = mark();
    await erpAsync({ systemName: 'Erp.Generic', masterOfRecord: { Product: 'Erp.Generic' } });
    const connector = await connectorAsync('Erp.Generic');
    assert.match(connector.systemName, /Erp\.Generic/);
    assert.equal(mockRegistry['Erp.Generic'].name.includes('not named'), true, 'the ERP is not named (KG-03)');
    const order = await paidOrderAsync(m);
    await publishAsync('OrderPaidEvent', { order });
    await closePeriodAsync({ systemName: 'Erp.Generic', system: true, storeId: 1 });
    const run = await runPostingTaskAsync({ systemName: 'Erp.Generic', storeId: 1 });
    assert.ok(run.posted.length >= 1, 'AC-INT-005-01-01 holds for it');
    const product = await repository('Product').insertAsync({
      name: `A KTDA product ${m}`, sku: `KTDA-${m}`, published: true, price: 10, createdOnUtc: new Date().toISOString(),
    });
    const applied = await applyInboundRecordAsync({
      systemName: 'Erp.Generic', entityName: 'Product', externalKey: `KTDA-${m}`, values: { price: 12 }, system: true, storeId: 1,
    });
    assert.equal(applied.ok, true, 'and AC-INT-005-02-01 holds too');
    assert.ok(product.id);
  });

  test('AC-INT-005-05-01', async () => {
    const m = mark();
    await erpAsync({ systemName: 'Erp.Generic' });
    const registered = await registerStepOperationsAsync({ storeId: 1 });
    assert.equal(registered.ok, true);
    assert.match(registered.contract, /IC-ADM-01 RegisterStepOperation/);
    assert.ok(
      registered.registered.some((r) => r.systemName === 'Erp.Generic' && r.operation === 'PostDocument'),
      'the adapter operations are registered in the ADM-002 catalogue',
    );
    if (registered.hostInstalled === false) {
      assert.equal(registered.owner, 'PRD-ADM-002');
      assert.match(registered.label, /decision WF-ENG pending/);
    }

    const ran = await runOperationAsync({
      systemName: 'Erp.Generic',
      operation: 'PullChanges',
      payload: { records: [{ externalKey: `X-${m}` }] },
      correlationId: `step-${m}`,
      timeoutSeconds: 30,
      retryCount: 1,
      storeId: 1,
    });
    assert.equal(ran.ok, true, JSON.stringify(ran).slice(0, 300));
    assert.equal(ran.correlationId, `step-${m}`);
    const logged = (await messagesAsync({ channel: 'Erp.Generic' }))
      .find((x) => x.correlationId === `step-${m}`);
    assert.ok(logged, 'the call is logged in the IntegrationMessage log with the correlation id');
    assert.equal(logged.status, MESSAGE_STATE.delivered);
    assert.match(ran.timeoutOwner, /the calling ADM-002 step/, 'the timeout is the step, not INT-004');
  });

  test('AC-INT-005-05-02', async () => {
    const m = mark();
    await saveConnectorAsync({
      systemName: 'Erp.Generic', adapterType: 'ERP', isActive: false, system: true, storeId: 1,
    });
    const ran = await runOperationAsync({
      systemName: 'Erp.Generic', operation: 'PullChanges', payload: {}, correlationId: `inactive-${m}`, storeId: 1,
    });
    assert.equal(ran.ok, false);
    assert.equal(ran.error, 'AdapterInactive');
    assert.equal(ran.sent, false, 'and nothing is sent');
    assert.equal(ran.rule, 'BR-INT-023');
  });

  test('AC-INT-PERM-09', async () => {
    const m = mark();
    const refused = await saveConnectorAsync({
      systemName: `Denied.${m}`, adapterType: 'ERP', customer: await catalogueAsync(), storeId: 1,
    });
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Integrations.Core.Connectors.CreateEditDelete');
    const allowed = await saveConnectorAsync({
      systemName: `Allowed.${m}`,
      adapterType: 'ERP',
      endpointUrl: 'https://erp.example/api',
      credentials: 'a secret',
      customer: await adminAsync(),
      storeId: 1,
    });
    assert.equal(allowed.ok, true, JSON.stringify(allowed).slice(0, 200));
    assert.equal(allowed.credentialsMasked, true);
    assert.equal(allowed.connector.credentials, '[kept secret]', 'the credential is never read back');
    const audit = await auditTrailAsync({ event: 'AUD-INT-004' });
    const entry = audit.find((e) => String(e.after?.endpointUrl ?? '') === 'https://erp.example/api');
    assert.ok(entry, 'the change is audited');
    assert.equal(entry.after.credentials, '[kept secret]', 'with the credential masked');
    assert.equal(JSON.stringify(audit).includes('a secret'), false, 'and never in clear');
    const listRefused = await connectorsAsync({ customer: await catalogueAsync() });
    assert.equal(listRefused.denied, true);

    // NFR-INT-001: a plain http endpoint is refused
    const insecure = await saveConnectorAsync({
      systemName: `Insecure.${m}`,
      adapterType: 'ERP',
      endpointUrl: 'http://erp.example/api',
      customer: await adminAsync(),
      storeId: 1,
    });
    assert.equal(insecure.ok, false);
    assert.equal(insecure.rule, 'NFR-INT-001');
    assert.equal(insecure.nothingSaved, true);
  });
});

/* ===================================== PRD-INT-006 SAGE 200 =========================== */

describe('PRD-INT-006 the SAGE 200 adapter', () => {
  test('AC-INT-006-01-01', async () => {
    const m = mark();
    // held by MG-09: the posting specification has not been received, so the prototype posts the
    // generic summarised batch and says which specification it waits for
    const specification = await sagePostingSpecificationAsync();
    assert.equal(specification.specificationReceived, false);
    assert.equal(specification.heldBy, 'MG-09');
    assert.match(specification.label, /decision MG-09 pending/);

    await erpAsync({ systemName: 'SAGE200', postingMode: 'summarised', postingPeriod: 'month' });
    const first = await paidOrderAsync(m);
    const second = await paidOrderAsync(`${m}b`);
    await enqueuePostingAsync({ order: first, postingType: 'Sales', systemName: 'SAGE200', storeId: 1 });
    await enqueuePostingAsync({ order: second, postingType: 'Sales', systemName: 'SAGE200', storeId: 1 });
    const closed = await closePeriodAsync({ systemName: 'SAGE200', system: true, storeId: 1 });
    const sales = closed.batches.filter((b) => b.postingType === 'Sales');
    assert.equal(sales.length, 1, 'one summarised posting per period and posting type');
    const run = await runPostingTaskAsync({ systemName: 'SAGE200', storeId: 1 });
    const posted = run.posted.find((b) => Number(b.id) === Number(sales[0].id));
    assert.ok(posted, JSON.stringify(run).slice(0, 300));
    assert.equal(posted.status, POSTING_STATE.posted);
    assert.ok(posted.externalReference, 'and the SAGE reference is stored');
  });

  test('AC-INT-006-01-02', async () => {
    const m = mark();
    await erpAsync({ systemName: 'SAGE200', postingMode: 'per order' });
    const order = await paidOrderAsync(m);
    await enqueuePostingAsync({ order, postingType: 'Sales', systemName: 'SAGE200', storeId: 1 });
    await closePeriodAsync({ systemName: 'SAGE200', system: true, storeId: 1 });
    const { setMockHealth, resetMocks } = await import('../../packages/mocks/src/index.js');
    setMockHealth('SAGE200', 'failing');
    const run = await runPostingTaskAsync({ systemName: 'SAGE200', storeId: 1 });
    resetMocks();
    const failed = run.failed[0];
    assert.ok(failed, JSON.stringify(run).slice(0, 300));
    assert.equal(failed.status, POSTING_STATE.failed, 'SM-INT-03 Failed');
    const notices = await deliveriesAsync({ event: 'Int.Core.PostingFailed' });
    assert.ok(notices.length >= 1, 'finance staff are notified');
    assert.ok(
      notices.some((d) => (Array.isArray(d.to) ? d.to : [d.to]).includes('finance@example.com')),
    );
    const batches = await postingBatchesAsync({ systemName: 'SAGE200', customer: await financeAsync() });
    const row = batches.find((b) => Number(b.id) === Number(failed.id));
    assert.notEqual(row.status, POSTING_STATE.posted, 'the period is not shown as posted');

    const reposted = await rePostAsync({ batchId: failed.id, customer: await financeAsync(), storeId: 1 });
    assert.equal(reposted.ok, true, reposted.message);
    assert.equal(reposted.state, POSTING_STATE.ready, 'and it is retried');
    assert.equal(reposted.audit, 'AUD-INT-005');
  });

  test('AC-INT-006-02-01', async () => {
    const m = mark();
    await erpAsync({ systemName: 'SAGE200', postingMode: 'per order' });
    const order = await paidOrderAsync(m, { total: 400, taxTotal: 40 });
    await enqueuePostingAsync({ order, postingType: 'Sales', systemName: 'SAGE200', storeId: 1 });
    await closePeriodAsync({ systemName: 'SAGE200', system: true, storeId: 1 });
    const run = await runPostingTaskAsync({ systemName: 'SAGE200', storeId: 1 });
    const batch = run.posted.find((b) => Number(b.amount) === 400);
    assert.ok(batch, JSON.stringify(run).slice(0, 300));

    // a total that differs is listed as an exception
    const differing = await reconcileAsync({
      systemName: 'SAGE200',
      totalsFromExternal: [{
        postingType: batch.postingType, periodStart: batch.periodStart, amount: 390,
      }],
      system: true,
      storeId: 1,
    });
    const exception = differing.exceptions.find((e) => Number(e.batchId) === Number(batch.id));
    assert.ok(exception, JSON.stringify(differing.exceptions).slice(0, 300));
    assert.equal(Number(exception.difference), 10);
    assert.equal(Number(exception.platformAmount), 400);
    assert.equal(Number(exception.externalAmount), 390);
    const after = await repository('PostingBatch').getByIdAsync(batch.id);
    assert.equal(after.status, POSTING_STATE.exceptions, 'SM-INT-03 Exceptions');
    const notices = await deliveriesAsync({ event: 'Int.Core.ReconciliationExceptions' });
    assert.ok(notices.length >= 1);

    // and a batch whose total read back agrees carries no exception
    const second = await paidOrderAsync(`${m}b`, { total: 250, taxTotal: 25 });
    await enqueuePostingAsync({
      order: second, postingType: 'Sales', systemName: 'SAGE200', storeId: 1,
    });
    await closePeriodAsync({ systemName: 'SAGE200', system: true, storeId: 1 });
    const secondRun = await runPostingTaskAsync({ systemName: 'SAGE200', storeId: 1 });
    const agreeing = secondRun.posted.find((b) => Number(b.amount) === 250);
    assert.ok(agreeing, JSON.stringify(secondRun).slice(0, 300));
    const agreed = await reconcileAsync({
      systemName: 'SAGE200',
      totalsFromExternal: [{
        postingType: agreeing.postingType, periodStart: agreeing.periodStart, amount: 250,
      }],
      system: true,
      storeId: 1,
    });
    const noDifference = agreed.compared.find((c) => Number(c.batchId) === Number(agreeing.id));
    assert.equal(noDifference.difference, 0, 'the totals agree');
  });

  test('AC-INT-006-02-02', async () => {
    const m = mark();
    await erpAsync({ systemName: 'SAGE200', postingMode: 'per order' });
    const order = await paidOrderAsync(m, { total: 700, taxTotal: 70 });
    await enqueuePostingAsync({ order, postingType: 'Sales', systemName: 'SAGE200', storeId: 1 });
    await closePeriodAsync({ systemName: 'SAGE200', system: true, storeId: 1 });
    const run = await runPostingTaskAsync({ systemName: 'SAGE200', storeId: 1 });
    const batch = run.posted.find((b) => Number(b.amount) === 700);
    await reconcileAsync({
      systemName: 'SAGE200',
      totalsFromExternal: [{ postingType: batch.postingType, periodStart: batch.periodStart, amount: 690 }],
      system: true,
      storeId: 1,
    });
    const [exception] = await postingExceptionsAsync({ systemName: 'SAGE200', customer: await financeAsync() })
      .then((rows) => rows.filter((e) => Number(e.batchId) === Number(batch.id)));
    assert.ok(exception);

    const noNote = await resolveExceptionAsync({
      exceptionId: exception.id, note: '  ', customer: await financeAsync(), storeId: 1,
    });
    assert.equal(noNote.ok, false, 'a note is mandatory');
    assert.equal(noNote.messageKey, 'Int.ReasonRequired');

    const denied = await resolveExceptionAsync({
      exceptionId: exception.id, note: 'a note', customer: await catalogueAsync(), storeId: 1,
    });
    assert.equal(denied.denied, true);
    assert.equal(denied.permission, 'Integrations.Core.Posting.CreateEditDelete');

    const resolved = await resolveExceptionAsync({
      exceptionId: exception.id,
      note: 'a timing difference; the next period carries it',
      customer: await financeAsync(),
      storeId: 1,
    });
    assert.equal(resolved.ok, true, JSON.stringify(resolved).slice(0, 200));
    assert.equal(resolved.audit, 'AUD-INT-005');
    assert.equal(resolved.batchState, POSTING_STATE.reconciled, 'with no exception open the batch is Reconciled');
    const audit = await auditTrailAsync({ event: 'AUD-INT-005' });
    assert.ok(audit.some((e) => String(e.after?.note ?? '').includes('timing difference')));
    const report = await postingReportAsync({ systemName: 'SAGE200', customer: await financeAsync() });
    assert.ok(report.rows.some((r) => r.status === POSTING_STATE.reconciled));
  });

  test('AC-INT-PERM-10', async () => {
    const without = await postingBatchesAsync({ customer: await catalogueAsync() });
    assert.equal(without.denied, true);
    assert.equal(without.permission, 'Integrations.Core.Posting.View');
    const withIt = await postingBatchesAsync({ customer: await financeAsync() });
    assert.ok(Array.isArray(withIt), 'Finance holds Posting.View');
    const exceptions = await postingExceptionsAsync({ customer: await catalogueAsync() });
    assert.equal(exceptions.denied, true);
  });

  test('AC-INT-PERM-11', async () => {
    const m = mark();
    await erpAsync({ systemName: 'SAGE200', postingMode: 'per order' });
    const order = await paidOrderAsync(m);
    await enqueuePostingAsync({ order, postingType: 'Sales', systemName: 'SAGE200', storeId: 1 });
    await closePeriodAsync({ systemName: 'SAGE200', system: true, storeId: 1 });
    const { setMockHealth, resetMocks } = await import('../../packages/mocks/src/index.js');
    setMockHealth('SAGE200', 'failing');
    const run = await runPostingTaskAsync({ systemName: 'SAGE200', storeId: 1 });
    resetMocks();
    const failed = run.failed[0];
    const refused = await rePostAsync({ batchId: failed.id, customer: await adminAsync(), storeId: 1 });
    assert.equal(refused.denied, true, 'Posting.CreateEditDelete is a Finance permission');
    assert.equal(refused.permission, 'Integrations.Core.Posting.CreateEditDelete');
    const allowed = await rePostAsync({ batchId: failed.id, customer: await financeAsync(), storeId: 1 });
    assert.equal(allowed.ok, true, allowed.message);
  });
});

/* ==================================== PRD-INT-007 PostGlobal ========================== */

describe('PRD-INT-007 the PostGlobal adapter', () => {
  const postGlobalAsync = async (isActive = true) => saveConnectorAsync({
    systemName: 'PostGlobal.System',
    adapterType: 'PostGlobal',
    environment: 'Test',
    endpointUrl: 'https://postglobal.example/api',
    credentials: 'postglobal-secret',
    interfaceVersion: '1.0',
    isActive,
    system: true,
    storeId: 1,
  });

  test('AC-INT-007-01-01', async () => {
    const m = mark();
    await postGlobalAsync();
    const order = await paidOrderAsync(m);
    const shipment = await repository('Shipment').insertAsync({
      orderId: order.id, orderNumber: order.orderNumber, storeId: 1, items: [], createdOnUtc: new Date().toISOString(),
    });
    const handed = await handOffToPostGlobalAsync({
      orderId: order.id, shipmentId: shipment.id, system: true, storeId: 1,
    });
    assert.equal(handed.ok, true, JSON.stringify(handed).slice(0, 300));
    assert.ok(handed.reference, 'the PostGlobal reference comes back');
    assert.equal(handed.referenceStored, true, 'and is stored');
    const after = await repository('Order').getByIdAsync(order.id);
    assert.equal(after.postGlobalReference, handed.reference);
    assert.equal(handed.specificationReceived, false, 'the specification is not received');
    assert.match(handed.heldBy, /FG-06/);
    assert.match(handed.label, /decision FG-06 pending/);

    await postGlobalAsync(false);
    const inactive = await handOffToPostGlobalAsync({ orderId: order.id, system: true, storeId: 1 });
    assert.equal(inactive.ok, false);
    assert.equal(inactive.error, 'AdapterInactive');
    assert.equal(inactive.sent, false);
  });

  test('AC-INT-007-01-02', async () => {
    const m = mark();
    await postGlobalAsync();
    const order = await paidOrderAsync(m);
    const shipment = await repository('Shipment').insertAsync({
      orderId: order.id, orderNumber: order.orderNumber, storeId: 1, items: [], createdOnUtc: new Date().toISOString(),
    });
    const set = await setTrackingNumberAsync({ shipmentId: shipment.id, trackingNumber: `MW-${m}` });
    assert.equal(set.ok, true);
    assert.equal(set.trackingNumber, `MW-${m}`);
    assert.match(set.through, /IShipmentService.UpdateShipmentAsync/);
    assert.equal(set.trackingNumberSetEventRaised, false, 'the native event is not raised by this path');
    assert.equal(set.rule, 'BR-INT-031');
    const after = await repository('Shipment').getByIdAsync(shipment.id);
    assert.equal(after.trackingNumber, `MW-${m}`);
  });

  test('AC-INT-007-02-01', async () => {
    const m = mark();
    const subscribed = await subscribePostGlobalAsync({
      url: `https://postglobal-${m}.example/hook`, customer: await adminAsync(), storeId: 1,
    });
    assert.equal(subscribed.ok, true, JSON.stringify(subscribed).slice(0, 300));
    const types = subscribed.subscription.eventTypes;
    for (const type of ['order.placed', 'order.paid', 'shipment.created', 'shipment.dispatched', 'shipment.delivered']) {
      assert.ok(types.includes(type), `${type} is subscribed`);
    }
    const { activateAsync, raiseAsync } = await import('../../packages/server/src/plugins/product-int/services/webhooks.js');
    await activateAsync({ id: subscribed.subscription.id, actor: 'admin@example.com' });
    const order = await paidOrderAsync(m);
    await publishAsync('OrderPaidEvent', { order });
    const mine = (await messagesAsync({ channel: 'webhook' }))
      .filter((x) => Number(x.subscriptionId) === Number(subscribed.subscription.id));
    assert.equal(mine.length, 1, 'PostGlobal is notified once per event through the INT-003 delivery');
    assert.equal(mine[0].maxAttempts, 3, 'with the INT-004 retry policy');
    assert.ok(raiseAsync);
  });

  test('AC-INT-007-03-01', async () => {
    const m = mark();
    await postGlobalAsync();
    // PostGlobal is a TRK-002 tracking source with its codes mapped there
    const source = await repository('TrackingSource').insertAsync({
      code: `PostGlobal-${m}`, type: 'PostGlobal', active: true, credentialsRef: null, createdOnUtc: new Date().toISOString(),
    });
    await repository('SourceCodeMapping').insertAsync({
      sourceId: source.id, sourceCode: 'PG-DEL', eventCode: 'Delivered', createdOnUtc: new Date().toISOString(),
    });
    const order = await paidOrderAsync(m);
    const shipment = await repository('Shipment').insertAsync({
      orderId: order.id, orderNumber: order.orderNumber, trackingNumber: `PG-${m}`, storeId: 1, items: [], createdOnUtc: new Date().toISOString(),
    });
    const submitted = await submitPostGlobalEventsAsync({
      sourceCode: source.code,
      events: [{
        reference: shipment.trackingNumber, code: 'PG-DEL', location: 'Lilongwe', occurredOnUtc: new Date().toISOString(),
      }],
      storeId: 1,
    });
    assert.match(submitted.submittedThrough, /IC-TRK-01 SubmitEvents/);
    assert.match(submitted.mappingOwner, /PRD-TRK-002 SourceCodeMapping/);
    assert.equal(submitted.intKeepsNoStatusMap, true, 'INT keeps no status map of its own');
    assert.equal(submitted.rule, 'BR-INT-030');
    assert.equal(submitted.authenticated, true, JSON.stringify(submitted).slice(0, 300));
    assert.ok(submitted.accepted >= 1, 'the event is applied with the mapped common code');
  });

  test('AC-INT-007-03-02', async () => {
    const m = mark();
    await postGlobalAsync();
    const source = await repository('TrackingSource').insertAsync({
      code: `PostGlobal-unmapped-${m}`, type: 'PostGlobal', active: true, credentialsRef: null, createdOnUtc: new Date().toISOString(),
    });
    const order = await paidOrderAsync(m);
    const shipment = await repository('Shipment').insertAsync({
      orderId: order.id, orderNumber: order.orderNumber, trackingNumber: `PGU-${m}`, storeId: 1, items: [], createdOnUtc: new Date().toISOString(),
    });
    const submitted = await submitPostGlobalEventsAsync({
      sourceCode: source.code,
      events: [{ reference: shipment.trackingNumber, code: 'PG-UNKNOWN', occurredOnUtc: new Date().toISOString() }],
      storeId: 1,
    });
    assert.equal(submitted.authenticated, true, JSON.stringify(submitted).slice(0, 300));
    const rejected = (submitted.results ?? []).filter((r) => r.status === 'Rejected');
    assert.ok(rejected.length >= 1, `TRK-002 marks an unmapped code Rejected: ${JSON.stringify(submitted.results).slice(0, 300)}`);
    assert.equal(rejected[0].customerNotified, false, 'and no customer notification is sent for it');
    const notices = await deliveriesAsync({ event: 'Tracking.EventApplied' });
    assert.equal(
      notices.some((d) => JSON.stringify(d).includes('PG-UNKNOWN')),
      false,
      'and no customer notification is sent for it',
    );
  });

  test('AC-INT-007-04-01', async () => {
    const m = mark();
    await postGlobalAsync();
    const source = await repository('TrackingSource').insertAsync({
      code: `PostGlobal-timeline-${m}`, type: 'PostGlobal', active: true, credentialsRef: null, createdOnUtc: new Date().toISOString(),
    });
    await repository('SourceCodeMapping').insertAsync({
      sourceId: source.id, sourceCode: 'PG-OUT', eventCode: 'OutForDelivery', createdOnUtc: new Date().toISOString(),
    });
    const order = await paidOrderAsync(m);
    const shipment = await repository('Shipment').insertAsync({
      orderId: order.id, orderNumber: order.orderNumber, trackingNumber: `PGT-${m}`, storeId: 1, items: [], createdOnUtc: new Date().toISOString(),
    });
    await submitPostGlobalEventsAsync({
      sourceCode: source.code,
      events: [{
        reference: shipment.trackingNumber, code: 'PG-OUT', location: 'Blantyre', occurredOnUtc: new Date().toISOString(),
      }],
      storeId: 1,
    });
    const { trackAsync } = await import('../../packages/server/src/plugins/product-trk/services/tracking.js');
    const timeline = await trackAsync(shipment.trackingNumber);
    const events = timeline.events ?? timeline.timeline ?? [];
    const applied = events.find((e) => (e.eventCode ?? e.commonCode ?? e.code) === 'OutForDelivery');
    assert.ok(applied, JSON.stringify(timeline).slice(0, 400));
    assert.ok(applied.occurredOnUtc ?? applied.atUtc ?? applied.createdOnUtc, 'with its time');
    assert.equal(applied.location, 'Blantyre', 'and its location');
  });
});

/* ===================================== PRD-INT-008 banking ============================ */

describe('PRD-INT-008 banking integrations', () => {
  const bankAsync = async (systemName = 'Bank.Statements', isActive = true) => saveConnectorAsync({
    systemName,
    adapterType: 'Bank',
    environment: 'Test',
    endpointUrl: `https://${systemName.toLowerCase()}.example`,
    credentials: `${systemName}-secret`,
    isActive,
    system: true,
    storeId: 1,
  });

  test('AC-INT-008-01-01', async () => {
    const m = mark();
    await bankAsync();
    const order = await paidOrderAsync(m, { paymentStatus: 'Pending', total: 650 });
    const run = await runStatementTaskAsync({
      systemName: 'Bank.Statements',
      lines: [{ reference: order.orderNumber, amount: 650 }],
      system: true,
      storeId: 1,
    });
    assert.equal(run.ok, true, JSON.stringify(run).slice(0, 300));
    assert.equal(run.lines, 1, 'the statement lines are retrieved');
    assert.match(run.handedTo, /PRD-PAY-014 reconciliation/, 'and handed to PAY reconciliation');
    assert.ok(run.reconciliation, 'which answers');
  });

  test('AC-INT-008-01-02', async () => {
    const m = mark();
    await bankAsync('Bank.NoVerification', false);
    await bankAsync('Bank.Statements', true);
    mockRegistry['Bank.Statements'].registerAccount(`100200${m}`, 'A Seller');
    const match = await verifyAccountAsync({
      systemName: 'Bank.Statements',
      bank: 'National Bank of Malawi',
      accountNumber: `100200${m}`,
      holderName: 'A Seller',
      storeId: 1,
    });
    assert.equal(match.result, 'Match');
    assert.ok(match.bankReference, 'with the bank reference');
    assert.equal(match.accountStateChanged, false, 'INT-008 changes no account state itself');
    assert.match(match.stateSetBy, /PRD-SEL-005/);
    assert.match(match.payoutsOwner, /PRD-SEL-017/);

    const mismatch = await verifyAccountAsync({
      systemName: 'Bank.Statements',
      accountNumber: `100200${m}`,
      holderName: 'Someone Else',
      storeId: 1,
    });
    assert.equal(mismatch.result, 'Mismatch');
    assert.equal(mismatch.accountStateChanged, false);

    const [contract] = providers('IC-INT-04');
    assert.ok(contract, 'IC-INT-04 is registered');
    assert.equal(contract.feature, 'PRD-INT-008');
  });

  test('AC-INT-008-01-03', async () => {
    const m = mark();
    await bankAsync('Bank.Statements', false);
    await bankAsync('Bank.NoVerification', true);
    const answer = await verifyAccountAsync({
      systemName: 'Bank.NoVerification', accountNumber: `900900${m}`, holderName: 'A Seller', storeId: 1,
    });
    assert.equal(answer.result, 'NotSupported');
    assert.equal(answer.notSupported, true);
    assert.match(answer.fallbackTo, /the other SEL-005 verification methods/);
    await bankAsync('Bank.NoVerification', false);
  });

  test('AC-INT-008-01-04', async () => {
    const ktda = await ktdaBankAsync();
    assert.equal(ktda.systemName, null, 'the bank is not named');
    assert.equal(ktda.heldBy, 'KG-04');
    assert.match(ktda.label, /decision KG-04 pending/);
    assert.ok(ktda.notStatedInSource.length >= 1);
    assert.ok(ktda.reaches.some((r) => r.includes('PRD-PAY-005')));
    assert.ok(ktda.reaches.some((r) => r.includes('PRD-PAY-014')));
  });

  test('AC-INT-010-01-06', async () => {
    // the sync connection: the transfer uses TLS and the credentials stored encrypted for that
    // system, and a call with invalid credentials is rejected and logged (NFR-INT-002)
    const m = mark();
    await saveConnectorAsync({
      systemName: `Credentialled.${m}`,
      adapterType: 'Bank',
      endpointUrl: 'https://bank.example',
      credentials: `right-${m}`,
      isActive: true,
      system: true,
      storeId: 1,
    });
    const good = await checkCredentialsAsync({ systemName: `Credentialled.${m}`, credentials: `right-${m}`, storeId: 1 });
    assert.equal(good.ok, true);
    assert.equal(good.transport, 'TLS');
    assert.equal(good.credentialsEncrypted, true);
    const bad = await checkCredentialsAsync({ systemName: `Credentialled.${m}`, credentials: 'wrong', storeId: 1 });
    assert.equal(bad.ok, false);
    assert.equal(bad.rejected, true);
    assert.equal(bad.logged, true);
    const stored = await repository('ConnectorCredential').getOneAsync((c) => c.systemName === `Credentialled.${m}`);
    assert.equal(stored.encrypted, true);
    const listed = await connectorsAsync({});
    const row = listed.find((c) => c.systemName === `Credentialled.${m}`);
    assert.equal(row.credentials, '[kept secret]', 'and never read back in clear');
    assert.ok(adapterRegister().length >= 1);
    assert.ok((await masterOfRecordAsync({ entityName: 'Product', storeId: 1 })) !== null);
  });
});
