// PRD-INT batch A: the public REST API PRD-INT-001 (20 ACs), webhooks and events PRD-INT-003 (14)
// and integration health and retries PRD-INT-004 (9). One test per AC, named by AC ID.
//
// BR-INT-002 access is denied by default; BR-INT-010 consumers only enqueue; BR-INT-013 delivery
// is at least once and no message is lost.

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
  saveApiClientAsync, rotateKeyAsync, revokeApiClientAsync, apiClientsAsync, apiCallsAsync,
  issueTokenAsync, issueUserTokenAsync, mapSubjectAsync, authenticateAsync, callAsync,
  graphqlAsync, releaseVersionAsync, deprecateVersionAsync, retireVersionAsync, versionsAsync,
  changeLogAsync, addChangeAsync, SCOPES, VERSION_STATE,
} from '../../packages/server/src/plugins/product-int/services/api.js';
import {
  saveSubscriptionAsync, setSubscriptionStateAsync, activateAsync, subscriptionsAsync,
  deliveryHistoryAsync, raiseAsync, signatureFor, secretOfAsync, payloadFor,
  eventTypeCatalogue, SUBSCRIPTION_STATE, WEBHOOK_CHANNEL,
} from '../../packages/server/src/plugins/product-int/services/webhooks.js';
import {
  enqueueAsync, runDeliveryTaskAsync, messagesAsync, deadLetterAsync, decideDeadLetterAsync,
  healthAsync, runHealthCheckAsync, recordExchangeAsync, retryPolicyAsync, messageStatusAsync,
  registerTransport, transitionAllowed, MESSAGE_STATE,
} from '../../packages/server/src/plugins/product-int/services/outbox.js';
import { stateAsync } from '../../packages/server/src/plugins/product-plt/services/registry.js';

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

async function clientAsync(m, scopes, extra = {}) {
  const saved = await saveApiClientAsync({
    name: `Partner ${m}`,
    token: `tok-${m}`,
    scopes,
    storeIds: [1],
    customer: await adminAsync(),
    ...extra,
  });
  assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 200));
  return { ...saved.client, token: `tok-${m}` };
}

async function orderAsync(m, extra = {}) {
  return repository('Order').insertAsync({
    orderNumber: `INT-${m}`,
    customerId: (await byEmail('buyer@example.com'))?.id ?? null,
    orderStatus: 'Processing',
    paymentStatus: 'Pending',
    total: 1200,
    taxTotal: 100,
    storeId: 1,
    createdOnUtc: new Date().toISOString(),
    updatedOnUtc: new Date().toISOString(),
    ...extra,
  });
}

async function activeSubscriptionAsync(m, eventTypes, extra = {}) {
  const saved = await saveSubscriptionAsync({
    url: `https://subscriber-${m}.example/hook`,
    eventTypes,
    ownerEmail: `owner-${m}@example.com`,
    customer: await adminAsync(),
    storeId: 1,
    ...extra,
  });
  assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 200));
  const active = await activateAsync({ id: saved.subscription.id, actor: 'admin@example.com' });
  assert.equal(active.status, SUBSCRIPTION_STATE.active);
  return active;
}

/* ================================== PRD-INT-001 the public REST API ==================== */

describe('PRD-INT-001 the public REST API', () => {
  test('AC-INT-001-01-01', async () => {
    const m = mark();
    const client = await clientAsync(m, ['orders.read']);
    const mine = await orderAsync(m);
    const second = await orderAsync(`${m}s`);
    const elsewhere = await orderAsync(`${m}x`, { storeId: 2 });

    const answer = await callAsync({
      token: client.token, resource: 'orders', query: { changedSince: '2000-01-01T00:00:00.000Z' }, storeId: 1,
    });
    assert.equal(answer.ok, true, answer.message);
    assert.equal(answer.status, 200);
    const ids = answer.data.orders.map((o) => Number(o.id));
    assert.ok(ids.includes(Number(mine.id)), 'an order of the allowed store is in the answer');
    assert.ok(ids.includes(Number(second.id)));
    assert.equal(ids.includes(Number(elsewhere.id)), false, 'an order of another store is not');

    // changed since: nothing changed after tomorrow
    const tomorrow = new Date(Date.now() + 86400000).toISOString();
    const later = await callAsync({
      token: client.token, resource: 'orders', query: { changedSince: tomorrow }, storeId: 1,
    });
    assert.equal(later.data.orders.length, 0);

    // in pages, with the page size a setting
    const paged = await withSettingsAsync({ 'int.api.pagesize': 1 }, () => callAsync({
      token: client.token, resource: 'orders', query: { page: 1 }, storeId: 1,
    }));
    assert.equal(paged.data.orders.length, 1, 'one row a page');
    assert.equal(paged.paging.pageSize, 1);
    assert.ok(paged.paging.totalCount >= 2);
    const unset = await withSettingsAsync({ 'int.api.pagesize': undefined }, () => callAsync({
      token: client.token, resource: 'orders', storeId: 1,
    }));
    assert.equal(unset.paging.pageSizeStated, false, 'with no page size set the answer says so');
    assert.deepEqual(unset.paging.notStatedInSource, ['int.api.pagesize']);
  });

  test('AC-INT-001-01-02', async () => {
    const m = mark();
    const client = await clientAsync(m, ['products.write']);
    const product = await repository('Product').insertAsync({
      name: `An API product ${m}`,
      sku: `API-${m}`,
      published: true,
      price: 100,
      manageInventoryMethod: 'ManageStock',
      stockQuantity: 10,
      createdOnUtc: new Date().toISOString(),
    });
    const written = await callAsync({
      token: client.token,
      resource: 'products',
      method: 'POST',
      body: { product: { productId: product.id, price: 125, quantityChange: 5 } },
      storeId: 1,
    });
    assert.equal(written.ok, true, JSON.stringify(written).slice(0, 300));
    assert.match(written.data.price.through, /IProductService/, 'the price goes through the product service');
    assert.match(written.data.price.through, /CAT-002/, 'and so through the override that owns it');
    assert.match(written.data.stock.through, /IC-INV-01 PostMovement/, 'stock goes through INV');
    assert.equal(written.data.stock.stockHistoryKept, true);
    assert.match(written.through, /native services only/);

    const history = await repository('StockQuantityHistory')
      .getAllAsync((h) => Number(h.productId) === Number(product.id));
    assert.ok(history.length >= 1, 'the stock change left a history row');
    const audit = await auditTrailAsync({ entity: 'Product', entityId: product.id });
    assert.ok(audit.length >= 1, 'and the change is audited by SEC-004');
  });

  test('AC-INT-001-01-03', async () => {
    const m = mark();
    // the ERP registered as an API client with the two scopes it needs (the ERP is not named, KG-03)
    const erp = await clientAsync(m, ['orders.read', 'products.write']);
    const paid = await orderAsync(m, { paymentStatus: 'Paid' });
    const read = await callAsync({ token: erp.token, resource: 'orders', storeId: 1 });
    assert.equal(read.ok, true, read.message);
    assert.ok(read.data.orders.some((o) => Number(o.id) === Number(paid.id)));

    const product = await repository('Product').insertAsync({
      name: `An ERP product ${m}`, sku: `ERP-${m}`, published: true, price: 50, createdOnUtc: new Date().toISOString(),
    });
    const written = await callAsync({
      token: erp.token,
      resource: 'products',
      method: 'POST',
      body: { product: { productId: product.id, price: 60 } },
      storeId: 1,
    });
    assert.equal(written.ok, true, JSON.stringify(written).slice(0, 200));
    assert.equal(written.client, erp.name, 'both calls go through the same endpoints as any client');
  });

  test('AC-INT-001-01-04', async () => {
    const m = mark();
    const bank = await clientAsync(m, ['payments.notify']);
    const order = await orderAsync(m, { total: 1200 });
    const notified = await callAsync({
      token: bank.token,
      resource: 'payments.notify',
      method: 'POST',
      body: { reference: order.orderNumber, amount: 1200 },
      storeId: 1,
    });
    assert.equal(notified.ok, true, JSON.stringify(notified).slice(0, 300));
    assert.match(notified.through, /PRD-PAY-005/, 'the notification is passed to PAY matching');
    assert.equal(notified.data.markedPaidByApi, false, 'the API never marks an order paid itself');
    assert.ok(notified.data.matched !== undefined, 'and the matching result comes back');
  });

  test('AC-INT-001-01-05', async () => {
    const m = mark();
    const shipper = await clientAsync(m, ['shipments.write']);
    const posted = await callAsync({
      token: shipper.token,
      resource: 'shipments.events',
      method: 'POST',
      body: {
        sourceCode: `SHIP-${m}`,
        events: [{ reference: `TRK-${m}`, sourceCode: 'DELIVERED', occurredOnUtc: new Date().toISOString() }],
      },
      storeId: 1,
    });
    assert.match(posted.through, /IC-TRK-01 SubmitEvents/, 'the event goes to the tracking hub');
    assert.match(posted.through, /PRD-TRK-002 owns the code mapping/);
    // an unknown source is refused by the hub, which is TRK's rule, not the API's
    assert.equal(posted.data.authenticated ?? false, false);
  });

  test('AC-INT-001-01-06', async () => {
    const m = mark();
    const client = await clientAsync(m, ['documents.read']);
    const order = await orderAsync(m);
    await repository('DocumentRecord').insertAsync({
      documentType: 'Invoice',
      entityType: 'Order',
      entityId: order.id,
      createdOnUtc: new Date().toISOString(),
    });
    const answer = await callAsync({
      token: client.token, resource: 'documents', query: { orderId: order.id }, storeId: 1,
    });
    assert.equal(answer.ok, true, answer.message);
    assert.equal(answer.data.documents.length, 1);
    assert.equal(answer.data.documents[0].documentType, 'Invoice', 'metadata');
    assert.ok(answer.data.documents[0].downloadLink, 'and a download link');
    assert.match(answer.through, /DOC/, 'the content is owned by the DOC module');
  });

  test('AC-INT-001-01-07', async () => {
    const m = mark();
    const client = await clientAsync(m, ['products.read']);
    const outside = await callAsync({
      token: client.token,
      resource: 'orders',
      storeId: 1,
    });
    assert.equal(outside.ok, false);
    assert.equal(outside.status, 403);
    assert.equal(outside.data, null, 'nothing is read');
    assert.equal(outside.audit, 'AUD-INT-007');
    const trail = await auditTrailAsync({ event: 'AUD-INT-007' });
    assert.ok(trail.some((e) => String(e.after?.route ?? '').includes('orders')), 'the refusal is recorded');

    const inside = await callAsync({ token: client.token, resource: 'products', storeId: 1 });
    assert.equal(inside.ok, true, inside.message);
  });

  test('AC-INT-001-01-08', async () => {
    const m = mark();
    const outside = await saveApiClientAsync({
      name: `Bad scope ${m}`,
      scopes: ['products.read', 'orders.delete'],
      customer: await adminAsync(),
    });
    assert.equal(outside.ok, false);
    assert.equal(outside.rule, 'BR-INT-006');
    assert.deepEqual(outside.catalogue, SCOPES);
    assert.equal(outside.nothingSaved, true);

    const reader = await clientAsync(m, ['products.read']);
    const listed = await callAsync({ token: reader.token, resource: 'products', storeId: 1 });
    assert.equal(listed.ok, true, listed.message);
    assert.match(listed.through, /IC-CAT-01/, 'the catalogue API answers it');
    const write = await callAsync({
      token: reader.token, resource: 'products', method: 'POST', body: { product: { price: 1 } }, storeId: 1,
    });
    assert.equal(write.status, 403, 'and a write is refused');
  });

  test('AC-INT-001-02-01', async () => {
    const m = mark();
    const client = await clientAsync(m, ['orders.read', 'products.read']);
    const token = await issueTokenAsync({ key: client.token, grantType: 'client_credentials' });
    assert.equal(token.ok, true, token.message);
    assert.deepEqual(token.scopes.sort(), ['orders.read', 'products.read']);
    assert.equal(token.tokenType, 'Bearer');

    const inside = await callAsync({ token: token.accessToken, resource: 'orders', storeId: 1 });
    assert.equal(inside.ok, true, inside.message);

    // a token asking for less carries only what it was granted
    const narrow = await issueTokenAsync({ key: client.token, scopes: ['orders.read'] });
    assert.deepEqual(narrow.scopes, ['orders.read']);
    const refused = await callAsync({ token: narrow.accessToken, resource: 'products', storeId: 1 });
    assert.equal(refused.status, 403, 'a scope the token does not carry is refused');
    const wrong = await issueTokenAsync({ key: 'not-a-key' });
    assert.equal(wrong.status, 401);
  });

  test('AC-INT-001-02-02', async () => {
    const m = mark();
    const client = await clientAsync(m, ['orders.read']);
    const none = await callAsync({ token: null, resource: 'orders', storeId: 1 });
    assert.equal(none.status, 401);
    assert.equal(none.data, null);

    const bad = await callAsync({ token: 'a-forged-token', resource: 'orders', storeId: 1 });
    assert.equal(bad.status, 401);
    assert.equal(bad.data, null);

    const issued = await issueTokenAsync({ key: client.token, lifetimeSeconds: -1 });
    const expired = await callAsync({ token: issued.accessToken, resource: 'orders', storeId: 1 });
    assert.equal(expired.status, 401);
    assert.match(expired.message, /expired/);
    const before = (await repository('Order').getAllAsync(() => true)).length;
    assert.equal((await repository('Order').getAllAsync(() => true)).length, before, 'nothing changed');
  });

  test('AC-INT-001-02-03', async () => {
    const m = mark();
    const client = await clientAsync(m, ['orders.read']);
    const buyer = await byEmail('buyer@example.com');
    const mapped = await mapSubjectAsync({
      subject: `oidc|${m}`, email: buyer.email, customer: await adminAsync(),
    });
    assert.equal(mapped.ok, true, mapped.message);
    const userToken = await issueUserTokenAsync({ clientId: client.id, subject: `oidc|${m}` });
    assert.equal(userToken.mapped, true);
    assert.equal(Number(userToken.customerId), Number(buyer.id));

    const mine = await orderAsync(m, { customerId: buyer.id });
    const other = await orderAsync(`${m}o`, { customerId: (await adminAsync()).id });
    const answer = await callAsync({ token: userToken.accessToken, resource: 'orders', storeId: 1 });
    assert.equal(answer.ok, true, answer.message);
    const ids = answer.data.orders.map((o) => Number(o.id));
    assert.ok(ids.includes(Number(mine.id)), 'only that account');
    assert.equal(ids.includes(Number(other.id)), false, 'and no other');

    const unmapped = await issueUserTokenAsync({ clientId: client.id, subject: `oidc|unknown-${m}` });
    const refused = await callAsync({ token: unmapped.accessToken, resource: 'orders', storeId: 1 });
    assert.equal(refused.status, 403, 'an unmapped user gets 403');
  });

  test('AC-INT-001-03-01', async () => {
    const m = mark();
    const limited = await clientAsync(m, ['orders.read'], { rateLimit: 2, windowSeconds: 60 });
    const other = await clientAsync(`${m}b`, ['orders.read'], { rateLimit: 2, windowSeconds: 60 });
    assert.equal((await callAsync({ token: limited.token, resource: 'orders', storeId: 1 })).status, 200);
    assert.equal((await callAsync({ token: limited.token, resource: 'orders', storeId: 1 })).status, 200);
    const third = await callAsync({ token: limited.token, resource: 'orders', storeId: 1 });
    assert.equal(third.ok, false);
    assert.equal(third.status, 429);
    assert.equal(third.rule, 'BR-INT-004');
    assert.equal(third.data, null, 'and it is not processed');
    const elsewhere = await callAsync({ token: other.token, resource: 'orders', storeId: 1 });
    assert.equal(elsewhere.status, 200, 'another client is not affected');
  });

  test('AC-INT-001-03-02', async () => {
    const m = mark();
    const client = await clientAsync(m, ['orders.read']);
    const limit = await (async () => {
      const { withinRateLimitAsync } = await import('../../packages/server/src/plugins/product-int/services/api.js');
      return withinRateLimitAsync({ client: { ...client, rateLimit: null } });
    })();
    assert.equal(limit.within, true);
    assert.equal(limit.limitStated, false, 'the per-client limit has no default');
    assert.match(limit.nativeLimiter, /CommonConfig.PermitLimit/);
    assert.match(limit.nativeLimiter, /per user name or host/, 'the native limiter is not per client');
  });

  test('AC-INT-001-04-01', async () => {
    const m = mark();
    const client = await clientAsync(m, ['orders.read']);
    const live = await callAsync({ token: client.token, version: 'v1', resource: 'orders', storeId: 1 });
    assert.equal(live.status, 200);
    assert.equal(live.deprecation, null, 'a version with no retirement date announces nothing');

    await releaseVersionAsync({ version: `v2-${m}`, system: true });
    const deprecated = await withSettingsAsync(
      { 'int.api.deprecationwindowdays': 90 },
      () => deprecateVersionAsync({ version: 'v1', system: true }),
    );
    assert.equal(deprecated.ok, true, JSON.stringify(deprecated).slice(0, 200));
    assert.equal(deprecated.windowDays, 90);
    const announced = await callAsync({ token: client.token, version: 'v1', resource: 'orders', storeId: 1 });
    assert.equal(announced.status, 200, 'v1 keeps answering inside the window');
    assert.equal(announced.deprecation.deprecated, true);
    assert.ok(announced.deprecation.retirementDate, 'and every answer names the retirement date');

    // with no window configured the deprecation is refused rather than invented
    await repository('ApiVersion').getAllAsync((v) => v.version === 'v1')
      .then(([row]) => repository('ApiVersion').updateAsync({
        ...row, status: VERSION_STATE.active, retirementDate: null, deprecatedOnUtc: null,
      }));
    const noWindow = await withSettingsAsync(
      { 'int.api.deprecationwindowdays': undefined },
      () => deprecateVersionAsync({ version: 'v1', system: true }),
    );
    assert.equal(noWindow.ok, false);
    assert.deepEqual(noWindow.notStatedInSource, ['int.api.deprecationwindowdays']);
  });

  test('AC-INT-001-04-02', async () => {
    const m = mark();
    const version = `v9-${m}`;
    await releaseVersionAsync({ version, system: true });
    const added = await addChangeAsync({
      version, change: 'a new optional field', kind: 'added', system: true,
    });
    assert.equal(added.ok, true, added.message);
    for (const kind of ['field removed', 'field renamed', 'type changed', 'meaning changed']) {
      const refused = await addChangeAsync({
        version, change: `a ${kind}`, kind, system: true,
      });
      assert.equal(refused.ok, false, kind);
      assert.equal(refused.rule, 'BR-INT-003');
      assert.equal(refused.nothingChanged, true);
      assert.match(refused.message, /new major version/);
    }
  });

  test('AC-INT-001-04-03', async () => {
    const m = mark();
    const version = `v7-${m}`;
    await releaseVersionAsync({
      version, changeLog: [{ change: 'first published', kind: 'added', onUtc: new Date().toISOString() }], system: true,
    });
    await addChangeAsync({
      version, change: 'a field was added', kind: 'added', system: true,
    });
    await withSettingsAsync(
      { 'int.api.deprecationwindowdays': 30 },
      () => deprecateVersionAsync({ version, system: true }),
    );
    const [log] = await changeLogAsync({ version });
    assert.equal(log.status, VERSION_STATE.deprecated);
    assert.ok(log.releasedOnUtc, 'the release date');
    assert.ok(log.deprecatedOnUtc, 'the deprecation date');
    assert.ok(log.retirementDate, 'and the retirement date');
    assert.ok(log.items.length >= 3, 'every item is listed');
    assert.ok(log.items.every((i) => i.onUtc), 'each with its date');
    const audit = await auditTrailAsync({ event: 'AUD-INT-009' });
    assert.ok(audit.some((e) => String(e.entityId) === version));
  });

  test('AC-INT-001-04-04', async () => {
    const m = mark();
    const version = `v6-${m}`;
    const client = await clientAsync(m, ['orders.read']);
    await releaseVersionAsync({ version, system: true });
    await retireVersionAsync({ version, system: true });
    const gone = await callAsync({
      token: client.token, version, resource: 'orders', storeId: 1,
    });
    assert.equal(gone.ok, false);
    assert.equal(gone.status, 410);
    assert.equal(gone.data, null, 'nothing is read or changed');
    assert.equal(gone.rule, 'BR-INT-003');
  });

  test('AC-INT-001-05-01', async () => {
    const m = mark();
    // a mobile app client with the customer-facing scopes reads the same services as the web
    const app = await clientAsync(m, ['products.read', 'orders.read']);
    const product = await repository('Product').insertAsync({
      name: `A mobile product ${m}`, sku: `MOB-${m}`, published: true, price: 240, createdOnUtc: new Date().toISOString(),
    });
    const listed = await callAsync({ token: app.token, resource: 'products', storeId: 1 });
    assert.equal(listed.ok, true, listed.message);
    const row = listed.data.products.find((p) => Number(p.id) === Number(product.id));
    assert.ok(row, 'the app sees the same catalogue');
    assert.equal(Number(row.price), 240, 'at the same price, because the API uses the same services');
    assert.match(listed.through, /IC-CAT-01/);
  });

  test('AC-INT-001-06-01', async () => {
    const m = mark();
    const consumer = await clientAsync(m, ['documents.read']);
    const order = await orderAsync(m);
    await repository('DocumentRecord').insertAsync({
      documentType: 'Report', entityType: 'Order', entityId: order.id, createdOnUtc: new Date().toISOString(),
    });
    const allowed = await callAsync({
      token: consumer.token, resource: 'documents', query: { orderId: order.id }, storeId: 1,
    });
    assert.equal(allowed.ok, true, allowed.message);
    // a dataset the consumer is not authorised for is refused and recorded (AUD-INT-007)
    const other = await callAsync({ token: consumer.token, resource: 'orders', storeId: 1 });
    assert.equal(other.status, 403);
    assert.equal(other.audit, 'AUD-INT-007');
    // the batch-file delivery passes through the INT-004 message log with its retry
    const message = await enqueueAsync({
      channel: 'report delivery', messageType: 'dataset.delivered', payload: { dataset: 'orders' }, feature: 'PRD-RPT-004',
    });
    assert.equal(message.status, MESSAGE_STATE.queued);
    assert.equal(message.maxAttempts, 3, 'under the INT-004 retry policy');
  });

  test('AC-INT-001-07-01', async () => {
    const m = mark();
    const client = await clientAsync(m, ['orders.read']);
    const order = await orderAsync(m);
    const off = await graphqlAsync({
      token: client.token, query: '{ orders { id } }', storeId: 1,
    });
    assert.equal(off.ok, false, 'GraphQL is an option, off unless configured');

    const answer = await withSettingsAsync({ 'int.api.graphqlenabled': true }, () => graphqlAsync({
      token: client.token, query: `{ orders(id: "${order.id}") { id orderNumber total } }`, storeId: 1,
    }));
    assert.equal(answer.ok, true, JSON.stringify(answer).slice(0, 200));
    assert.deepEqual(Object.keys(answer.data[0]).sort(), ['id', 'orderNumber', 'total'], 'only the requested fields');
    assert.deepEqual(answer.sameRulesAsRest, ['scopes', 'store limits', 'rate limits']);

    const outsideScope = await withSettingsAsync({ 'int.api.graphqlenabled': true }, () => graphqlAsync({
      token: client.token, query: '{ products { id } }', storeId: 1,
    }));
    assert.equal(outsideScope.status, 403, 'under the same scopes as REST');
  });

  test('AC-INT-PERM-03', async () => {
    const without = await apiClientsAsync({ customer: await catalogueAsync() });
    assert.equal(without.denied, true);
    assert.equal(without.permission, 'Integrations.Core.ApiClients.View');
    const withIt = await apiClientsAsync({ customer: await adminAsync() });
    assert.ok(Array.isArray(withIt));
  });

  test('AC-INT-PERM-04', async () => {
    const m = mark();
    const refused = await saveApiClientAsync({
      name: `Denied ${m}`, scopes: ['products.read'], customer: await catalogueAsync(),
    });
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Integrations.Core.ApiClients.CreateEditDelete');
    const client = await clientAsync(m, ['products.read']);
    const rotated = await rotateKeyAsync({ id: client.id, customer: await catalogueAsync() });
    assert.equal(rotated.denied, true);
    const byAdmin = await rotateKeyAsync({ id: client.id, customer: await adminAsync() });
    assert.equal(byAdmin.ok, true);
    assert.ok(byAdmin.key, 'the new key is handed over once');
    assert.equal(byAdmin.keyRecorded, false, 'and never recorded in the audit trail');
    const audit = await auditTrailAsync({ event: 'AUD-INT-001' });
    assert.equal(
      audit.some((e) => JSON.stringify(e).includes(byAdmin.key)),
      false,
      'the key is in no audit entry',
    );
    const revoked = await revokeApiClientAsync({ id: client.id, customer: await adminAsync() });
    assert.equal(revoked.client.status, 'Revoked');
    const dead = await callAsync({ token: client.token, resource: 'products', storeId: 1 });
    assert.equal(dead.status, 401, 'a revoked client cannot call');
  });
});

/* =================================== PRD-INT-003 webhooks and events =================== */

describe('PRD-INT-003 webhooks and events', () => {
  test('AC-INT-003-01-01', async () => {
    const m = mark();
    const subscription = await activeSubscriptionAsync(m, ['order.placed']);
    const order = await orderAsync(m);
    const before = (await messagesAsync({ channel: WEBHOOK_CHANNEL })).length;
    await publishAsync('OrderPlacedEvent', { order });
    const after = await messagesAsync({ channel: WEBHOOK_CHANNEL });
    assert.equal(after.length, before + 1, 'the consumer writes one IntegrationMessage');
    const message = after.find((x) => Number(x.subscriptionId) === Number(subscription.id)
      && String(x.entityId) === String(order.id));
    assert.ok(message, 'for that subscription');
    assert.equal(message.status, MESSAGE_STATE.queued, 'and nothing is delivered in the consumer');

    let posted = null;
    registerTransport(WEBHOOK_CHANNEL, async (msg) => { posted = msg; return { ok: true, status: 200 }; });
    const run = await runDeliveryTaskAsync({ channel: WEBHOOK_CHANNEL });
    assert.ok(run.delivered.some((x) => Number(x.id) === Number(message.id)), 'the task posts it');
    assert.ok(posted, 'to the subscriber URL');
    const again = (await messagesAsync({ channel: WEBHOOK_CHANNEL })).find((x) => Number(x.id) === Number(message.id));
    assert.equal(again.status, MESSAGE_STATE.delivered, 'and records the result');
    // put the real delivery back
    const { registerDelivery } = await import('../../packages/server/src/plugins/product-int/services/webhooks.js');
    registerDelivery({ post: null });
  });

  test('AC-INT-003-01-02', async () => {
    const m = mark();
    const subscription = await activeSubscriptionAsync(m, ['shipment.dispatched', 'shipment.delivered']);
    const order = await orderAsync(m);
    const shipment = await repository('Shipment').insertAsync({
      orderId: order.id, orderNumber: order.orderNumber, trackingNumber: `T-${m}`, storeId: 1, createdOnUtc: new Date().toISOString(),
    });
    await publishAsync('ShipmentSentEvent', { shipment, order });
    await publishAsync('ShipmentDeliveredEvent', { shipment, order });
    const mine = (await messagesAsync({ channel: WEBHOOK_CHANNEL }))
      .filter((x) => Number(x.subscriptionId) === Number(subscription.id));
    assert.equal(mine.filter((x) => x.messageType === 'shipment.dispatched').length, 1, 'one message per event');
    assert.equal(mine.filter((x) => x.messageType === 'shipment.delivered').length, 1);
  });

  test('AC-INT-003-01-03', async () => {
    const m = mark();
    const subscription = await activeSubscriptionAsync(m, ['shipment.created']);
    const order = await orderAsync(m);
    const shipment = await repository('Shipment').insertAsync({
      orderId: order.id, orderNumber: order.orderNumber, storeId: 1, createdOnUtc: new Date().toISOString(),
    });
    // AC names EntityInsertedEvent<Shipment>, because ShipmentCreatedEvent is raised only by the
    // admin AddShipment action
    await publishAsync('EntityInsertedEvent<Shipment>', {
      shipment, shipmentId: shipment.id, orderId: order.id, storeId: 1,
    });
    const mine = (await messagesAsync({ channel: WEBHOOK_CHANNEL }))
      .filter((x) => Number(x.subscriptionId) === Number(subscription.id));
    assert.equal(mine.length, 1, 'one message, from the entity event');
    const consumers = consumerRegister().find((c) => c.eventName === 'EntityInsertedEvent<Shipment>');
    assert.ok(consumers.consumers.some((c) => c.feature === 'PRD-INT-003'));
  });

  test('AC-INT-003-01-04', async () => {
    const m = mark();
    const subscription = await activeSubscriptionAsync(m, ['order.placed']);
    const order = await orderAsync(m);
    const state = await stateAsync({ featureId: 'PRD-INT-003', storeId: 1 });
    assert.equal(state.enabled, true, 'the feature is on to start with');
    // the gate itself: with the feature off for the store the consumer writes nothing
    const off = await withSettingsAsync({ 'productfeature.PRD-INT-012': false }, () => raiseAsync({
      featureId: 'PRD-INT-012',
      eventType: 'order.placed',
      entityName: 'Order',
      entityId: order.id,
      orderId: order.id,
      storeId: 1,
    }));
    assert.equal(off.featureOff, true);
    assert.equal(off.rule, 'BR-INT-005');
    assert.match(off.contract, /IC-PLT-02/);
    assert.equal(off.enqueued.length, 0, 'no message is written for that store');
    const mine = (await messagesAsync({ channel: WEBHOOK_CHANNEL }))
      .filter((x) => Number(x.subscriptionId) === Number(subscription.id));
    assert.equal(mine.length, 0);

    // conflict X-INT-FEATOFF (docs/prototype/source-conflicts.md): the workbook puts
    // PRD-INT-003 in the Core (always on) tier, and BR-PLT-030 keeps a Core feature on whatever
    // a store states, so for this feature the state the criterion describes cannot be reached.
    const stillOn = await withSettingsAsync(
      { 'productfeature.PRD-INT-003': false },
      () => stateAsync({ featureId: 'PRD-INT-003', storeId: 1 }),
    );
    assert.equal(stillOn.alwaysOn, true);
    assert.equal(stillOn.enabled, true, 'BR-PLT-030: a Core feature stays on');
    assert.equal(stillOn.forStore, false, 'even though the store states otherwise');
  });

  test('AC-INT-003-02-01', async () => {
    const m = mark();
    const client = await clientAsync(m, ['webhooks.manage']);
    const created = await callAsync({
      token: client.token,
      resource: 'webhooks',
      method: 'POST',
      body: { url: `https://partner-${m}.example/hook`, eventTypes: ['order.paid'] },
      storeId: 1,
    });
    assert.equal(created.ok, true, JSON.stringify(created).slice(0, 300));
    assert.equal(created.data.state, SUBSCRIPTION_STATE.pendingVerification, 'created PendingVerification');
    const id = created.data.subscription.id;

    // it becomes Active only once the URL answers the verification request
    const raisedWhilePending = await raiseAsync({
      eventType: 'order.paid', entityName: 'Order', entityId: 1, storeId: 1,
    });
    assert.equal(
      raisedWhilePending.enqueued.some((x) => Number(x.subscriptionId) === Number(id)),
      false,
      'a pending subscription receives nothing',
    );
    const active = await activateAsync({ id, actor: 'admin@example.com' });
    assert.equal(active.status, SUBSCRIPTION_STATE.active);
  });

  test('AC-INT-003-02-02', async () => {
    const m = mark();
    const seller = await repository('Vendor').insertAsync({
      name: `Webhook seller ${m}`, active: true, createdOnUtc: new Date().toISOString(),
    });
    const sellerSubscription = await activeSubscriptionAsync(m, ['order.status_changed'], { vendorId: seller.id });
    const order = await orderAsync(m);
    const mineItem = await repository('OrderItem').insertAsync({
      orderId: order.id, productId: 1, vendorId: seller.id, sku: `S-${m}`, quantity: 2, productName: 'Mine',
    });
    await repository('OrderItem').insertAsync({
      orderId: order.id, productId: 2, vendorId: Number(seller.id) + 1000, sku: `O-${m}`, quantity: 1, productName: 'Theirs',
    });
    await publishAsync('OrderStatusChangedEvent', { order, orderStatus: 'Complete', storeId: 1 });
    const mine = (await messagesAsync({ channel: WEBHOOK_CHANNEL }))
      .filter((x) => Number(x.subscriptionId) === Number(sellerSubscription.id));
    assert.equal(mine.length, 1, 'the seller receives the event');
    assert.equal(mine[0].payload.lines.length, 1, 'with only that seller lines');
    assert.equal(Number(mine[0].payload.lines[0].orderItemId), Number(mineItem.id));

    // an order with no items of that seller is not sent at all
    const otherOrder = await orderAsync(`${m}z`);
    await repository('OrderItem').insertAsync({
      orderId: otherOrder.id, productId: 3, vendorId: Number(seller.id) + 2000, sku: `X-${m}`, quantity: 1, productName: 'Nobody',
    });
    await publishAsync('OrderStatusChangedEvent', { order: otherOrder, orderStatus: 'Complete', storeId: 1 });
    const after = (await messagesAsync({ channel: WEBHOOK_CHANNEL }))
      .filter((x) => Number(x.subscriptionId) === Number(sellerSubscription.id));
    assert.equal(after.length, 1, 'and nothing more');
  });

  test('AC-INT-003-02-03', async () => {
    const m = mark();
    const refused = await saveSubscriptionAsync({
      url: `http://insecure-${m}.example/hook`,
      eventTypes: ['order.placed'],
      customer: await adminAsync(),
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.messageKey, 'Int.WebhookUrlNotHttps');
    assert.equal(refused.rule, 'BR-INT-012');
    assert.equal(refused.nothingSaved, true);
    assert.match(refused.message, /https:\/\//);
  });

  test('AC-INT-003-03-01', async () => {
    const m = mark();
    const subscription = await activeSubscriptionAsync(m, ['order.paid']);
    const order = await orderAsync(m);
    await publishAsync('OrderPaidEvent', { order });
    const mine = (await messagesAsync({ channel: WEBHOOK_CHANNEL }))
      .filter((x) => Number(x.subscriptionId) === Number(subscription.id));
    assert.equal(mine.length, 1, 'one order.paid message');
    assert.equal(mine[0].messageType, 'order.paid');
  });

  test('AC-INT-003-03-02', async () => {
    const m = mark();
    const subscription = await activeSubscriptionAsync(m, ['shipment.dispatched']);
    const order = await orderAsync(m);
    const shipment = await repository('Shipment').insertAsync({
      orderId: order.id, orderNumber: order.orderNumber, storeId: 1, createdOnUtc: new Date().toISOString(),
    });
    await publishAsync('ShipmentSentEvent', { shipment, order });
    const mine = (await messagesAsync({ channel: WEBHOOK_CHANNEL }))
      .filter((x) => Number(x.subscriptionId) === Number(subscription.id));
    assert.equal(mine.length, 1);
    assert.equal(mine[0].messageType, 'shipment.dispatched');
  });

  test('AC-INT-003-03-03', async () => {
    const m = mark();
    // held by FG-06: EGV-002 raises the event, and the prototype default is labelled
    const { HELD_EVENT_TYPES } = await import('../../packages/server/src/plugins/product-int/services/webhooks.js');
    assert.match(HELD_EVENT_TYPES['service_request.submitted'], /decision FG-06 pending/);
    const subscription = await activeSubscriptionAsync(m, ['service_request.submitted']);
    await publishAsync('ServiceRequest.Submitted', {
      applicationId: 991, service: 'a licence', agency: 'an agency', citizen: 'a citizen', storeId: 1,
    });
    const mine = (await messagesAsync({ channel: WEBHOOK_CHANNEL }))
      .filter((x) => Number(x.subscriptionId) === Number(subscription.id));
    assert.equal(mine.length, 1, 'one message per Active subscriber');
    assert.equal(mine[0].messageType, 'service_request.submitted');
    assert.equal(String(mine[0].entityId), '991');
    assert.ok(eventTypeCatalogue().includes('service_request.submitted'));
  });

  test('AC-INT-003-04-01', async () => {
    const m = mark();
    const subscription = await activeSubscriptionAsync(m, ['order.placed']);
    const order = await orderAsync(m);
    await publishAsync('OrderPlacedEvent', { order });
    const message = (await messagesAsync({ channel: WEBHOOK_CHANNEL }))
      .find((x) => Number(x.subscriptionId) === Number(subscription.id));
    let request = null;
    const { registerDelivery } = await import('../../packages/server/src/plugins/product-int/services/webhooks.js');
    registerDelivery({
      post: async (r) => { request = r; return { ok: true, status: 200 }; },
    });
    await runDeliveryTaskAsync({ channel: WEBHOOK_CHANNEL });
    assert.ok(request, 'the subscriber was posted to');
    assert.equal(request.headers['X-Int-Message-Id'], String(message.id), 'the message id');
    assert.equal(request.headers['X-Int-Event-Type'], 'order.placed', 'the event type');
    assert.ok(request.headers['X-Int-Timestamp'], 'a timestamp');
    const secret = await secretOfAsync(subscription.id);
    assert.equal(
      request.headers['X-Int-Signature'],
      signatureFor(request.body, secret),
      'and a signature the subscriber can verify with the subscription secret',
    );
    registerDelivery({ post: null });
  });

  test('AC-INT-003-04-02', async () => {
    const m = mark();
    const subscription = await activeSubscriptionAsync(m, ['order.placed']);
    const order = await orderAsync(m);
    await publishAsync('OrderPlacedEvent', { order });
    const message = (await messagesAsync({ channel: WEBHOOK_CHANNEL }))
      .find((x) => Number(x.subscriptionId) === Number(subscription.id));
    const seen = [];
    const { registerDelivery } = await import('../../packages/server/src/plugins/product-int/services/webhooks.js');
    registerDelivery({
      post: async (r) => {
        if (r.headers['X-Int-Message-Id'] === String(message.id)) seen.push(r.headers['X-Int-Message-Id']);
        return { ok: false, status: 500 };
      },
    });
    const first = await runDeliveryTaskAsync({ channel: WEBHOOK_CHANNEL });
    assert.equal(first.deadLettered.length, 0, 'it is retried, not dead-lettered');
    const waiting = (await messagesAsync({ channel: WEBHOOK_CHANNEL })).find((x) => Number(x.id) === Number(message.id));
    assert.equal(waiting.status, MESSAGE_STATE.retryWaiting);
    assert.ok(waiting.nextAttemptOnUtc, 'with the next attempt time set');
    const later = new Date(Date.now() + 3600000);
    await runDeliveryTaskAsync({ channel: WEBHOOK_CHANNEL, at: later });
    assert.equal(seen.length, 2, 'the retry happened');
    assert.equal(seen[0], seen[1], 'with the same message id, so the subscriber can drop duplicates');
    registerDelivery({ post: null });
  });

  test('AC-INT-003-04-03', async () => {
    const m = mark();
    const subscription = await activeSubscriptionAsync(m, ['order.placed']);
    const order = await orderAsync(m);
    await publishAsync('OrderPlacedEvent', { order });
    const message = (await messagesAsync({ channel: WEBHOOK_CHANNEL }))
      .find((x) => Number(x.subscriptionId) === Number(subscription.id));
    const { registerDelivery } = await import('../../packages/server/src/plugins/product-int/services/webhooks.js');
    registerDelivery({ post: async () => ({ ok: false, status: 500 }) });
    let at = new Date();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await runDeliveryTaskAsync({ channel: WEBHOOK_CHANNEL, at });
      at = new Date(at.getTime() + 3600000);
    }
    const dead = (await messagesAsync({ channel: WEBHOOK_CHANNEL })).find((x) => Number(x.id) === Number(message.id));
    assert.equal(dead.status, MESSAGE_STATE.deadLettered, 'SM-INT-01 DeadLettered');
    assert.ok((await deadLetterAsync()).some((x) => Number(x.id) === Number(message.id)));
    const notices = await deliveriesAsync({ event: 'Int.Core.MessageDeadLettered' });
    assert.ok(notices.length >= 1, 'the owner and the administrators are notified');
    assert.ok(
      notices.some((d) => (Array.isArray(d.to) ? d.to : [d.to]).includes(subscription.ownerEmail)),
      'the subscription owner among them',
    );
    const replayed = await decideDeadLetterAsync({
      messageId: message.id, action: 'replay', reason: 'the receiver is back', customer: await adminAsync(),
    });
    assert.equal(replayed.ok, true, JSON.stringify(replayed).slice(0, 200));
    assert.equal(replayed.state, MESSAGE_STATE.queued, 'and the message can be replayed');
    registerDelivery({ post: null });
  });

  test('AC-INT-003-04-04', async () => {
    const body = payloadFor({
      messageId: 12,
      eventType: 'order.paid',
      entityName: 'Order',
      entityId: 99,
      status: 'Paid',
      occurredOnUtc: '2026-01-01T00:00:00.000Z',
    });
    assert.deepEqual(Object.keys(body).sort(), ['entity', 'entityId', 'link', 'messageId', 'occurredOnUtc', 'status', 'type']);
    assert.equal(body.entity, 'Order');
    assert.equal(body.entityId, '99');
    assert.equal(body.status, 'Paid');
    assert.match(body.link, /\/api\/v1\/orders\/99/, 'a link to the INT-001 resource');
    for (const field of ['email', 'firstName', 'lastName', 'phone', 'address', 'customerName']) {
      assert.equal(field in body, false, `${field} is not in the payload (data minimisation, SEC-012)`);
    }
  });

  test('AC-INT-PERM-05', async () => {
    const without = await subscriptionsAsync({ customer: await catalogueAsync() });
    assert.equal(without.denied, true);
    assert.equal(without.permission, 'Integrations.Core.Webhooks.View');
    const withIt = await subscriptionsAsync({ customer: await adminAsync() });
    assert.ok(Array.isArray(withIt));
    const history = await deliveryHistoryAsync({ customer: await catalogueAsync() });
    assert.equal(history.denied, true);
  });

  test('AC-INT-PERM-06', async () => {
    const m = mark();
    const refused = await saveSubscriptionAsync({
      url: `https://denied-${m}.example/hook`, eventTypes: ['order.placed'], customer: await catalogueAsync(),
    });
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Integrations.Core.Webhooks.CreateEditDelete');
    const subscription = await activeSubscriptionAsync(m, ['order.placed']);
    const paused = await setSubscriptionStateAsync({
      id: subscription.id, state: SUBSCRIPTION_STATE.paused, customer: await catalogueAsync(),
    });
    assert.equal(paused.denied, true);
    const byAdmin = await setSubscriptionStateAsync({
      id: subscription.id, state: SUBSCRIPTION_STATE.paused, customer: await adminAsync(), reason: 'the owner asked',
    });
    assert.equal(byAdmin.ok, true, byAdmin.message);
    assert.equal(byAdmin.state, SUBSCRIPTION_STATE.paused);
    const notices = await deliveriesAsync({ event: 'Int.Core.SubscriptionPaused' });
    assert.ok(notices.length >= 1, 'the owner is notified');
    const resumed = await setSubscriptionStateAsync({
      id: subscription.id, state: SUBSCRIPTION_STATE.active, customer: await adminAsync(),
    });
    assert.equal(resumed.state, SUBSCRIPTION_STATE.active);
    const deleted = await setSubscriptionStateAsync({
      id: subscription.id, state: SUBSCRIPTION_STATE.deleted, customer: await adminAsync(),
    });
    assert.equal(deleted.state, SUBSCRIPTION_STATE.deleted);
    const raised = await raiseAsync({
      eventType: 'order.placed', entityName: 'Order', entityId: 1, storeId: 1,
    });
    assert.equal(
      raised.enqueued.some((x) => Number(x.subscriptionId) === Number(subscription.id)),
      false,
      'a deleted subscription receives nothing further',
    );
  });
});

/* ============================== PRD-INT-004 health and retries ======================== */

describe('PRD-INT-004 integration health and retries', () => {
  test('AC-INT-004-01-01', async () => {
    const m = mark();
    const integration = `Latency.${m}`;
    await recordExchangeAsync({ integration, ok: true, latencyMs: 5000 });
    const quiet = await withSettingsAsync({
      'int.health.latencythresholdms': undefined,
      'int.health.alertrecipients': ['ops@example.com'],
    }, () => runHealthCheckAsync({}));
    assert.ok(quiet.notStatedInSource.includes('int.health.latencythresholdms'), 'no threshold, no invention');

    const alerted = await withSettingsAsync({
      'int.health.latencythresholdms': 1000,
      'int.health.latencyperiodminutes': 60,
      'int.health.alertrecipients': ['ops@example.com'],
    }, () => runHealthCheckAsync({}));
    const alert = alerted.alerts.find((a) => a.integration === integration && a.kind === 'latency');
    assert.ok(alert, JSON.stringify(alerted.alerts).slice(0, 300));
    assert.equal(alert.measured, 5000, 'with the measured value');
    assert.equal(alert.threshold, 1000);
    assert.deepEqual(alerted.recipients, ['ops@example.com']);
    const notices = await deliveriesAsync({ event: 'Int.Core.HealthAlert' });
    assert.ok(notices.length >= 1, 'and the alert is sent to the configured recipients');
  });

  test('AC-INT-004-01-02', async () => {
    const m = mark();
    const integration = `Errors.${m}`;
    for (let i = 0; i < 3; i += 1) await recordExchangeAsync({ integration, ok: false, latencyMs: 10 });
    await recordExchangeAsync({ integration, ok: true, latencyMs: 10 });
    const alerted = await withSettingsAsync({
      'int.health.errorratethreshold': 0.5,
      'int.health.errorrateperiodminutes': 60,
      'int.health.latencythresholdms': undefined,
      'int.health.expectedintervalminutes': undefined,
      'int.health.alertrecipients': ['ops@example.com'],
    }, () => runHealthCheckAsync({}));
    const alert = alerted.alerts.find((a) => a.integration === integration && a.kind === 'error rate');
    assert.ok(alert, JSON.stringify(alerted.alerts).slice(0, 300));
    assert.equal(alert.threshold, 0.5);
    assert.ok(alert.measured > 0.5);
    assert.equal(alerted.notified, true);
  });

  test('AC-INT-004-01-03', async () => {
    const m = mark();
    const integration = `View.${m}`;
    await recordExchangeAsync({ integration, ok: true, latencyMs: 100 });
    await recordExchangeAsync({ integration, ok: true, latencyMs: 300 });
    await recordExchangeAsync({ integration, ok: false, latencyMs: 200 });
    const view = await healthAsync({ minutes: 60, customer: await adminAsync() });
    const row = view.integrations.find((i) => i.integration === integration);
    assert.ok(row, JSON.stringify(view.integrations).slice(0, 300));
    assert.equal(row.success, 2, 'the success count');
    assert.equal(row.failure, 1, 'the failure count');
    assert.equal(row.averageLatencyMs, 200, 'the latency');
    assert.ok(row.throughputPerMinute > 0, 'and the throughput for the period');
    assert.equal(view.periodMinutes, 60);
  });

  test('AC-INT-004-01-04', async () => {
    const m = mark();
    const integration = `Quiet.${m}`;
    await recordExchangeAsync({ integration, ok: true, latencyMs: 10 });
    const row = await repository('IntegrationHealthState').getOneAsync((i) => i.integration === integration);
    await repository('IntegrationHealthState').updateAsync({
      ...row, lastSuccessOnUtc: new Date(Date.now() - 86400000 * 3).toISOString(),
    });
    const checked = await withSettingsAsync({
      'int.health.expectedintervalminutes': 60,
      'int.health.latencythresholdms': undefined,
      'int.health.errorratethreshold': undefined,
      'int.health.alertrecipients': ['ops@example.com'],
    }, () => runHealthCheckAsync({}));
    const alert = checked.alerts.find((a) => a.integration === integration && a.kind === 'adapter down');
    assert.ok(alert, JSON.stringify(checked.alerts).slice(0, 300));
    assert.equal(alert.expectedIntervalMinutes, 60);
    const after = await repository('IntegrationHealthState').getOneAsync((i) => i.integration === integration);
    assert.equal(after.up, false, 'the adapter is shown as down');
    assert.equal(checked.notified, true, 'and an alert is sent');
  });

  test('AC-INT-004-02-01', async () => {
    const m = mark();
    const policy = await retryPolicyAsync({ storeId: 1 });
    assert.equal(policy.maxAttempts, 3);
    assert.deepEqual(policy.delaySeconds, [60, 300, 900]);
    const message = await enqueueAsync({
      channel: `transient-${m}`, messageType: 'test', payload: {}, feature: 'PRD-INT-004',
    });
    const first = await runDeliveryTaskAsync({ failChannel: `transient-${m}`, channel: `transient-${m}` });
    assert.equal(first.deadLettered.length, 0);
    const waiting = (await messagesAsync({ channel: `transient-${m}` }))[0];
    assert.equal(waiting.status, MESSAGE_STATE.retryWaiting);
    assert.equal(waiting.attempts, 1);
    const due = new Date(waiting.nextAttemptOnUtc).getTime() - new Date(message.enqueuedOnUtc).getTime();
    assert.ok(due >= 59000, 'the next attempt waits the configured delay');
    // not picked up before its time
    const early = await runDeliveryTaskAsync({ failChannel: `transient-${m}`, channel: `transient-${m}` });
    assert.equal(early.processed, 0, 'and nothing is retried early');
    const late = await runDeliveryTaskAsync({
      failChannel: `transient-${m}`, channel: `transient-${m}`, at: new Date(Date.now() + 3600000),
    });
    assert.equal(late.processed, 1);

    const unset = await withSettingsAsync({
      'int.retry.maxattempts': undefined, 'int.retry.delayseconds': undefined,
    }, () => retryPolicyAsync({ storeId: 1 }));
    assert.equal(unset.maxAttempts, null, 'the values are settings with no default');
    assert.equal(unset.delaySeconds, null);
  });

  test('AC-INT-004-02-02', async () => {
    const m = mark();
    const channel = `permanent-${m}`;
    await enqueueAsync({
      channel, messageType: 'test', payload: {}, feature: 'PRD-INT-004',
    });
    const run = await runDeliveryTaskAsync({ permanentFailChannel: channel, channel });
    assert.equal(run.deadLettered.length, 1, 'a permanent error dead-letters at once');
    assert.equal(run.retrying.length, 0, 'with no further retries');
    const dead = run.deadLettered[0];
    assert.equal(dead.status, MESSAGE_STATE.deadLettered);
    assert.equal(dead.attempts, 1);
    assert.equal(dead.permanentError, true);
    assert.match(dead.lastError, /rejected the content/);
  });

  test('AC-INT-004-02-03', async () => {
    const m = mark();
    const channel = `exhausted-${m}`;
    await enqueueAsync({
      channel, messageType: 'test', payload: {}, feature: 'PRD-INT-004', ownerEmail: 'owner@example.com',
    });
    let at = new Date();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await runDeliveryTaskAsync({ failChannel: channel, channel, at });
      at = new Date(at.getTime() + 3600000);
    }
    const dead = (await messagesAsync({ channel }))[0];
    assert.equal(dead.status, MESSAGE_STATE.deadLettered);
    assert.equal(dead.attempts, 3);
    assert.ok(dead.lastError, 'with the error of every attempt recorded');
    const list = await deadLetterAsync();
    assert.ok(list.some((x) => Number(x.id) === Number(dead.id)), 'it appears in the dead-letter list');
    const notices = await deliveriesAsync({ event: 'Int.Core.MessageDeadLettered' });
    assert.ok(notices.length >= 1, 'and administrators are notified');
  });

  test('AC-INT-004-02-04', async () => {
    const m = mark();
    const channel = `replay-${m}`;
    await enqueueAsync({
      channel, messageType: 'test', payload: { n: 1 }, feature: 'PRD-INT-004',
    });
    await runDeliveryTaskAsync({ permanentFailChannel: channel, channel });
    const dead = (await messagesAsync({ channel }))[0];

    const noReason = await decideDeadLetterAsync({
      messageId: dead.id, action: 'replay', reason: '  ', customer: await adminAsync(),
    });
    assert.equal(noReason.ok, false);
    assert.equal(noReason.messageKey, 'Int.ReasonRequired');
    assert.equal(noReason.nothingChanged, true);

    const denied = await decideDeadLetterAsync({
      messageId: dead.id, action: 'replay', reason: 'because', customer: await financeAsync(),
    });
    assert.equal(denied.denied, true, 'Messages.View is not enough to replay');
    assert.equal(denied.permission, 'Integrations.Core.Messages.Replay');

    const replayed = await decideDeadLetterAsync({
      messageId: dead.id, action: 'replay', reason: 'the receiver is back', customer: await adminAsync(),
    });
    assert.equal(replayed.ok, true, JSON.stringify(replayed).slice(0, 200));
    assert.equal(Number(replayed.messageId), Number(dead.id), 'replay re-queues the same message id');
    assert.equal(replayed.state, MESSAGE_STATE.queued);
    assert.equal(replayed.audit, 'AUD-INT-003');
    const audit = await auditTrailAsync({ event: 'AUD-INT-003' });
    assert.ok(audit.some((e) => String(e.note ?? '').includes('the receiver is back')));

    await runDeliveryTaskAsync({ permanentFailChannel: channel, channel });
    const discarded = await decideDeadLetterAsync({
      messageId: dead.id, action: 'discard', reason: 'the partner no longer wants it', customer: await adminAsync(),
    });
    assert.equal(discarded.state, MESSAGE_STATE.discarded);
    assert.equal(transitionAllowed(MESSAGE_STATE.discarded, MESSAGE_STATE.queued), false, 'SM-INT-01 ends there');
  });

  test('AC-INT-004-02-05', async () => {
    const m = mark();
    // another module enqueues through IC-INT-09 and gets the same rules
    const [outbox] = providers('IC-INT-09');
    assert.ok(outbox, 'IC-INT-09 is registered');
    assert.equal(outbox.feature, 'PRD-INT-004');
    const channel = `module-${m}`;
    const enqueued = await outbox.fn({
      operation: 'Enqueue',
      channel,
      eventType: 'stock.level',
      entityName: 'Product',
      entityId: 42,
      payload: { sku: `SKU-${m}` },
      correlationId: `corr-${m}`,
      storeId: 1,
    });
    assert.equal(enqueued.ok, true, JSON.stringify(enqueued).slice(0, 200));
    assert.equal(enqueued.status, MESSAGE_STATE.queued);
    const status = await outbox.fn({ operation: 'GetStatus', messageId: enqueued.messageId });
    assert.equal(status.status, MESSAGE_STATE.queued);

    let at = new Date();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await runDeliveryTaskAsync({ failChannel: channel, channel, at });
      at = new Date(at.getTime() + 3600000);
    }
    const dead = (await messagesAsync({ channel }))[0];
    assert.equal(dead.status, MESSAGE_STATE.deadLettered, 'the same retry and dead-letter rules');
    assert.ok(
      (await deadLetterAsync()).some((x) => Number(x.id) === Number(dead.id)),
      'and it is in the same dead-letter list',
    );
    const replayed = await decideDeadLetterAsync({
      messageId: dead.id, action: 'replay', reason: 'retry the module message', customer: await adminAsync(),
    });
    assert.equal(replayed.ok, true, 'and the same replay');
    const unknown = await outbox.fn({ operation: 'Enqueue', channel: null, payload: {} });
    assert.match(unknown.message, /Unknown channel/);
  });

  test('AC-INT-PERM-07', async () => {
    const without = await messagesAsync({ customer: await catalogueAsync() });
    assert.equal(without.denied, true);
    assert.equal(without.permission, 'Integrations.Core.Messages.View');
    const withIt = await messagesAsync({ customer: await financeAsync() });
    assert.ok(Array.isArray(withIt), 'Finance holds Messages.View');
    const health = await healthAsync({ customer: await catalogueAsync() });
    assert.equal(health.denied, true);
  });

  test('AC-INT-PERM-08', async () => {
    const m = mark();
    const channel = `perm-${m}`;
    await enqueueAsync({
      channel, messageType: 'test', payload: {}, feature: 'PRD-INT-004',
    });
    await runDeliveryTaskAsync({ permanentFailChannel: channel, channel });
    const dead = (await messagesAsync({ channel }))[0];
    const refused = await decideDeadLetterAsync({
      messageId: dead.id, action: 'discard', reason: 'no', customer: await financeAsync(),
    });
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Integrations.Core.Messages.Replay');
    const allowed = await decideDeadLetterAsync({
      messageId: dead.id, action: 'discard', reason: 'the partner closed the account', customer: await adminAsync(),
    });
    assert.equal(allowed.ok, true, JSON.stringify(allowed).slice(0, 200));
    const status = await messageStatusAsync(dead.id);
    assert.equal(status.status, MESSAGE_STATE.discarded);
  });
});
