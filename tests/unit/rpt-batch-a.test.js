// PRD-RPT-001 Standard reports and dashboard; PRD-RPT-003 Data warehouse and ETL.
// One test per acceptance criterion, named by the AC ID.
//
// The warehouse is an external system the source does not name (MG-12), so it is a mock behind
// IC-RPT-01 (decision P-3) and the tests check the contract, not a product.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, SESSIONS } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { saveSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { providers } from '../../packages/server/src/core/providers.js';
import { mockRegistry } from '../../packages/mocks/src/index.js';

let api;

before(async () => {
  api = await startAsync();
  // the analytics pack is a core pack for RPT-001 and RPT-003; switch every feature on
  for (let n = 1; n <= 12; n += 1) {
    await saveSettingAsync(`productfeature.prd-rpt-${String(n).padStart(3, '0')}`, true, 0);
  }
});
after(() => api?.stop());

const now = () => new Date().toISOString();
const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();
const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

async function orderAsync({
  total = 1000, productId = null, quantity = 1, cost = 0, daysBack = 1,
  orderStatus = 'Complete', paymentStatus = 'Paid', customerId = null, country = null,
}) {
  const buyer = customerId === null ? await api.actorAsync(SESSIONS.buyer) : { id: customerId };
  let billingAddressId = null;
  if (country) {
    const address = await repository('Address').insertAsync({
      address1: 'A street', city: 'A city', country, storeId: 1,
    });
    billingAddressId = address.id;
  }
  const order = await repository('Order').insertAsync({
    customerId: buyer.id,
    orderNumber: `RPT-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
    orderStatus,
    paymentStatus,
    total,
    subtotal: total,
    orderTax: Number((total * 0.16).toFixed(2)),
    orderShippingInclTax: 50,
    orderDiscount: 0,
    billingAddressId,
    createdOnUtc: daysAgo(daysBack),
    paidDateUtc: daysAgo(daysBack),
    storeId: 1,
  });
  if (productId !== null) {
    await repository('OrderItem').insertAsync({
      orderId: order.id,
      productId: Number(productId),
      quantity,
      unitPrice: total / quantity,
      subtotal: total,
      originalProductCost: cost,
      storeId: 1,
    });
  }
  return order;
}

async function productAsync({
  name, price = 500, stock = null, minStock = 0, published = true,
}) {
  return repository('Product').insertAsync({
    name,
    sku: `RPT-${name.replace(/\W+/g, '-').toUpperCase()}`,
    price,
    published,
    isShipEnabled: true,
    manageInventoryMethod: stock === null ? 'DontManageStock' : 'ManageStock',
    stockQuantity: stock ?? 0,
    minStockQuantity: minStock,
    storeId: 1,
    createdOnUtc: now(),
  });
}

/* ====================================================== PRD-RPT-001 ==================== */

describe('PRD-RPT-001 standard reports and dashboard', () => {
  test('AC-RPT-001-01-01', async () => {
    // "a user may access the admin area, when they open the admin home page, then the native
    //  dashboard shows common statistics, order and customer statistics charts, latest orders,
    //  popular search terms, bestsellers by quantity and by amount, incomplete orders and order
    //  averages, each card only if the user holds its native permission"
    const asAdmin = await api.get('/api/analytics/dashboard');
    assert.equal(asAdmin.ok, true, JSON.stringify(asAdmin).slice(0, 200));
    assert.equal(asAdmin.native, 'Admin HomeController');
    const cards = asAdmin.cards.map((c) => c.card);
    for (const expected of [
      'common statistics', 'order statistics chart', 'customer statistics chart', 'latest orders',
      'popular search terms', 'bestsellers by quantity', 'bestsellers by amount',
      'incomplete orders', 'order averages',
    ]) {
      assert.ok(cards.includes(expected), `${expected} is a dashboard card`);
    }
    assert.ok(asAdmin.cards.every((c) => c.shown === true), 'an administrator sees them all');
    assert.equal(asAdmin.nativeViewsChanged, false);
    // a user who holds no report permission sees no card that needs one
    const asBuyer = await api.get('/api/analytics/dashboard', SESSIONS.buyer);
    assert.ok(asBuyer.hidden.length > 0, 'a card is hidden without its permission');
    assert.ok(asBuyer.hidden.includes('latest orders'));
  });

  test('AC-RPT-001-01-02', async () => {
    // "a product plugin needs a dashboard panel, when the plugin registers a widget for an admin
    //  dashboard widget zone, then the panel is shown on the dashboard without changing native
    //  views"
    const panels = await api.get('/api/analytics/panels');
    assert.ok(panels.zones.includes('admin_dashboard_top'), 'the native widget zones are named');
    const panel = panels.panels.find((p) => p.feature === 'PRD-RPT-001');
    assert.ok(panel, JSON.stringify(panels.panels));
    assert.equal(panel.zone, 'admin_dashboard_top');
    assert.equal(panel.nativeViewChanged, false);
    const dashboard = await api.get('/api/analytics/dashboard');
    assert.ok(dashboard.panels.some((p) => p.title === panel.title), 'it is shown on the dashboard');
    // a zone that is not an admin dashboard zone is refused
    const { registerDashboardPanel } = await import('../../packages/server/src/plugins/product-rpt/services/reports.js');
    assert.throws(() => registerDashboardPanel({
      feature: 'PRD-RPT-001', zone: 'public_zone', title: 'nope', widgetSystemName: 'x',
    }), /not an admin dashboard widget zone/);
  });

  test('AC-RPT-001-02-01', async () => {
    // "orders exist in the period, when the user runs Sales summary grouped by day, week or month
    //  with order and payment status filters, then sales totals per group are shown"
    await orderAsync({ total: 1000, daysBack: 1 });
    await orderAsync({ total: 500, daysBack: 1 });
    await orderAsync({ total: 250, daysBack: 40 });
    const byDay = await api.get(`/api/analytics/native/sales-summary?from=${day(7)}&to=${day(0)}&groupBy=Day`);
    assert.equal(byDay.ok, true, JSON.stringify(byDay).slice(0, 200));
    assert.equal(byDay.groupBy, 'Day');
    assert.equal(byDay.actualSales, true);
    const yesterday = byDay.rows.find((r) => r.group === day(1));
    assert.ok(yesterday, JSON.stringify(byDay.rows));
    assert.ok(yesterday.total >= 1500, 'the totals of that day');
    const byMonth = await api.get(`/api/analytics/native/sales-summary?from=${day(60)}&to=${day(0)}&groupBy=Month`);
    assert.ok(byMonth.rows.length >= 1);
    const bad = await api.get(`/api/analytics/native/sales-summary?groupBy=Hour`);
    assert.equal(bad.ok, false, 'the native options are Day, Week and Month');
    // the status filters
    const filtered = await api.get(`/api/analytics/native/sales-summary?from=${day(7)}&to=${day(0)}&paymentStatus=Pending`);
    assert.equal(filtered.filters.paymentStatus, 'Pending');
  });

  test('AC-RPT-001-02-02', async () => {
    // "orders exist in the period, when the user runs Bestsellers sorted by quantity or amount,
    //  then products are ranked, giving the fast movers"
    const cheap = await productAsync({ name: 'Many cheap units', price: 10 });
    const dear = await productAsync({ name: 'Few dear units', price: 900 });
    await orderAsync({ total: 100, productId: cheap.id, quantity: 10, daysBack: 1 });
    await orderAsync({ total: 900, productId: dear.id, quantity: 1, daysBack: 1 });
    const byQuantity = await api.get(`/api/analytics/native/bestsellers?from=${day(7)}&to=${day(0)}&sortBy=Quantity`);
    assert.equal(byQuantity.ok, true, JSON.stringify(byQuantity).slice(0, 200));
    assert.equal(byQuantity.rows[0].product, 'Many cheap units', 'ranked by quantity');
    const byAmount = await api.get(`/api/analytics/native/bestsellers?from=${day(7)}&to=${day(0)}&sortBy=Amount`);
    assert.equal(byAmount.rows[0].product, 'Few dear units', 'ranked by amount');
    assert.ok(byQuantity.fastMovers.includes('Many cheap units'), 'which gives the fast movers');
  });

  test('AC-RPT-001-02-03', async () => {
    // "products exist, when the user runs Products never purchased for a period, then products
    //  with no sales in the period are listed"
    const sold = await productAsync({ name: 'Sold in the period' });
    const unsold = await productAsync({ name: 'Never sold at all' });
    await orderAsync({ total: 500, productId: sold.id, daysBack: 1 });
    const report = await api.get(`/api/analytics/native/never-purchased?from=${day(7)}&to=${day(0)}`);
    assert.equal(report.ok, true, JSON.stringify(report).slice(0, 200));
    const names = report.rows.map((r) => r.product);
    assert.ok(names.includes('Never sold at all'));
    assert.ok(!names.includes('Sold in the period'));
  });

  test('AC-RPT-001-02-04', async () => {
    // "products with managed stock exist, when the user runs Low stock, then products whose stock
    //  is at or below their minimum stock quantity are listed with their stock level"
    const low = await productAsync({ name: 'Low stock item', stock: 2, minStock: 5 });
    const atLimit = await productAsync({ name: 'At the limit item', stock: 5, minStock: 5 });
    const plenty = await productAsync({ name: 'Plenty in stock', stock: 50, minStock: 5 });
    const report = await api.get('/api/analytics/native/low-stock');
    assert.equal(report.ok, true, JSON.stringify(report).slice(0, 200));
    const names = report.rows.map((r) => r.product);
    assert.ok(names.includes('Low stock item'), 'below the minimum');
    assert.ok(names.includes('At the limit item'), 'and at it');
    assert.ok(!names.includes('Plenty in stock'));
    const row = report.rows.find((r) => r.product === 'Low stock item');
    assert.equal(row.stockQuantity, 2, 'with its stock level');
    assert.equal(row.minStockQuantity, 5);
    assert.match(report.native, /MinStockQuantity/);
  });

  test('AC-RPT-001-02-05', async () => {
    // "orders exist in the period and INV-013 exposes stock-movement data through IC-INV-06, when
    //  a user with Analytics.Core.StockReports.View runs the Fast and slow movers report, then
    //  products are listed with units sold, current sellable stock from IC-INV-06 and days of
    //  cover, sortable either way; products with no sales are included with zero; the report
    //  changes no stock"
    const fast = await productAsync({ name: 'Fast mover', stock: 100, minStock: 1 });
    const slow = await productAsync({ name: 'Slow mover', stock: 100, minStock: 1 });
    const nothing = await productAsync({ name: 'No sales mover', stock: 20, minStock: 1 });
    await orderAsync({ total: 1000, productId: fast.id, quantity: 20, daysBack: 2 });
    await orderAsync({ total: 100, productId: slow.id, quantity: 2, daysBack: 2 });
    // a cancelled order does not count (BR-INV-100)
    await orderAsync({
      total: 500, productId: slow.id, quantity: 10, daysBack: 2, orderStatus: 'Cancelled',
    });
    const before = (await repository('Product').getByIdAsync(fast.id)).stockQuantity;
    const desc = await api.get(`/api/analytics/movers?from=${day(5)}&to=${day(0)}&sort=desc`);
    assert.equal(desc.ok, true, JSON.stringify(desc).slice(0, 250));
    assert.equal(desc.report, 'Fast movers and stock level');
    assert.equal(desc.dataFrom, 'PRD-INV-013 through IC-INV-06');
    assert.equal(desc.changesStock, false);
    assert.equal(desc.decision, 'ANL-002-OWN');
    const fastRow = desc.rows.find((r) => r.product === 'Fast mover');
    const slowRow = desc.rows.find((r) => r.product === 'Slow mover');
    const noneRow = desc.rows.find((r) => r.product === 'No sales mover');
    assert.equal(fastRow.unitsSold, 20);
    assert.equal(slowRow.unitsSold, 2, 'the cancelled order is excluded');
    assert.equal(noneRow.unitsSold, 0, 'a product with no sales is included with zero');
    assert.equal(noneRow.daysOfCover, null, 'and its days of cover is blank');
    assert.ok(fastRow.daysOfCover > 0, 'days of cover is sellable stock over units sold per day');
    assert.ok(desc.rows.indexOf(fastRow) < desc.rows.indexOf(slowRow), 'sorted descending: fast movers first');
    const asc = await api.get(`/api/analytics/movers?from=${day(5)}&to=${day(0)}&sort=asc`);
    assert.equal(asc.report, 'Slow movers and stock level');
    assert.ok(asc.rows.findIndex((r) => r.product === 'Slow mover')
      < asc.rows.findIndex((r) => r.product === 'Fast mover'), 'and ascending: slow movers first');
    assert.equal((await repository('Product').getByIdAsync(fast.id)).stockQuantity, before,
      'the report changed no stock');
  });

  test('AC-RPT-001-02-06', async () => {
    // "a user lacks Analytics.Core.StockReports.View, when they call the Fast and slow movers
    //  report, then access is denied and no data is shown"
    const refused = await api.get(`/api/analytics/movers?from=${day(5)}&to=${day(0)}`, SESSIONS.buyer);
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Analytics.Core.StockReports.View');
    assert.deepEqual(refused.rows, [], 'no data is shown');
    assert.equal(refused.noDataShown, true);
  });

  test('AC-RPT-001-03-01', async () => {
    // "orders and customers exist, when the user runs Country sales, Registered customers, Best
    //  customers by order total or by number of orders, then the native report is shown for the
    //  period chosen"
    await orderAsync({ total: 700, daysBack: 1, country: 'Malawi' });
    const country = await api.get(`/api/analytics/native/report?report=CountrySales&from=${day(7)}&to=${day(0)}`);
    assert.equal(country.ok, true, JSON.stringify(country).slice(0, 200));
    assert.equal(country.report, 'Country sales');
    assert.ok(country.rows.some((r) => r.country === 'Malawi'), JSON.stringify(country.rows));
    const registered = await api.get(`/api/analytics/native/report?report=RegisteredCustomers&from=${day(3650)}&to=${day(0)}`);
    assert.equal(registered.report, 'Registered customers');
    assert.ok(registered.rows[0].registrations > 0);
    const byTotal = await api.get(`/api/analytics/native/report?report=CustomersByOrderTotal&from=${day(7)}&to=${day(0)}`);
    assert.equal(byTotal.report, 'Best customers by order total');
    assert.ok(byTotal.rows.length > 0);
    const byCount = await api.get(`/api/analytics/native/report?report=CustomersByNumberOfOrders&from=${day(7)}&to=${day(0)}`);
    assert.equal(byCount.report, 'Best customers by number of orders');
  });

  test('AC-RPT-001-04-01', async () => {
    // "a role holds Reports.Bestsellers but not Orders.OrdersView, when a user of that role opens
    //  Bestsellers, then access is denied, because the native action requires both permissions"
    await repository('CustomerRole').insertAsync({
      name: 'Bestsellers only', systemName: 'BestsellersOnly', active: true, storeId: 1,
    });
    // the one grant that role holds: the report permission and not the data permission
    await repository('PermissionRecordCustomerRoleMapping').insertAsync({
      systemName: 'Reports.Bestsellers', roleSystemName: 'BestsellersOnly',
    });
    const user = await repository('Customer').insertAsync({
      email: 'bestsellers.only@example.com', roles: ['BestsellersOnly'], storeId: 1,
    });
    const { nativeReportAccessAsync } = await import('../../packages/server/src/plugins/product-rpt/services/reports.js');
    const refused = await nativeReportAccessAsync({ report: 'Bestsellers', customer: user });
    assert.equal(refused.allowed, false);
    assert.equal(refused.denied, true);
    assert.ok(refused.held.includes('Reports.Bestsellers'), 'the report permission is held');
    assert.ok(refused.missing.includes('Orders.OrdersView'), 'but not the data permission');
    assert.match(refused.why, /a role needs both/);
    const admin = await api.actorAsync(SESSIONS.admin);
    const allowed = await nativeReportAccessAsync({ report: 'Bestsellers', customer: admin });
    assert.equal(allowed.allowed, true, 'an administrator holds both');
  });

  test('AC-RPT-001-03-02', async () => {
    // "a user holds the native permission of a report, when they choose export all to Excel or to
    //  XML, then the file holds every row of the report for the filters set, through the native
    //  IExportManager report exports, with the SEC-014 masking where SEC-014 is delivered; a user
    //  without the permission is refused"
    const product = await productAsync({ name: 'Exported product', price: 60 });
    await orderAsync({ total: 60, productId: product.id, daysBack: 1 });
    const report = await api.get(`/api/analytics/native/bestsellers?from=${day(7)}&to=${day(0)}`);
    const exported = await api.get(`/api/analytics/native/export?report=Bestsellers&format=xlsx&from=${day(7)}&to=${day(0)}`);
    assert.equal(exported.ok, true, JSON.stringify(exported).slice(0, 200));
    assert.equal(exported.rowCount, report.rows.length, 'every row of the report for those filters');
    assert.equal(exported.everyRowForTheFilters, true);
    assert.match(exported.through, /IExportManager/);
    assert.equal(exported.file.name, 'Bestsellers.xlsx');
    const asXml = await api.get(`/api/analytics/native/export?report=Bestsellers&format=xml&from=${day(7)}&to=${day(0)}`);
    assert.equal(asXml.format, 'xml');
    // PRD-SEC-014 owns the classification and the masking, and it is delivered, so the export
    // goes through that service and names the entity it masked against
    assert.equal(exported.masking.applied, true);
    assert.equal(exported.masking.by, 'PRD-SEC-014');
    assert.ok(Array.isArray(exported.masking.fields));
    const refused = await api.get(`/api/analytics/native/export?report=Bestsellers&format=xlsx`, SESSIONS.buyer);
    assert.equal(refused.ok, false);
    assert.equal(refused.denied, true);
  });
});

/* ====================================================== PRD-RPT-003 ==================== */

describe('PRD-RPT-003 data warehouse and ETL', () => {
  const warehouse = () => mockRegistry['Analytics.DataWarehouse'];

  async function datasetAsync({
    name, sourceTable = 'Order', mode = 'ChangeFeed', fields = null, insertOnly = false,
    blockingQualityRules = [],
  }) {
    const out = await api.post('/api/analytics/datasets', {
      name,
      sourceTable,
      mode,
      insertOnly,
      blockingQualityRules,
      fields: fields ?? [
        { name: 'id', type: 'number', description: 'the record id', sourceColumn: 'id', dataClass: 'None' },
        { name: 'total', type: 'number', description: 'the order total', sourceColumn: 'total', dataClass: 'None' },
      ],
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 250));
    return out.dataset;
  }

  test('AC-RPT-003-01-01', async () => {
    // "an extract dataset is configured, when its run starts, then the RPT export task reads the
    //  changes since the last successful watermark and writes files with a manifest (dataset, row
    //  count, checksum) to the warehouse staging area through IC-RPT-01; the run follows SM-RPT-01
    //  and is recorded"
    const product = await productAsync({ name: 'Extracted product' });
    await orderAsync({ total: 400, productId: product.id, daysBack: 1 });
    const dataset = await datasetAsync({ name: 'Orders change feed' });
    const run = await api.post('/api/analytics/extracts/run', { datasetId: dataset.id });
    assert.equal(run.ok, true, JSON.stringify(run).slice(0, 300));
    assert.equal(run.contract, 'IC-RPT-01');
    assert.equal(run.stateModel, 'SM-RPT-01');
    assert.equal(run.run.status, 'Succeeded');
    assert.ok(run.manifest, 'a manifest is written');
    assert.equal(run.manifest.dataset, 'Orders change feed');
    assert.equal(run.manifest.runId, run.run.id);
    assert.equal(run.manifest.rowCount, run.rowCount);
    assert.ok(run.manifest.checksum, 'with a checksum');
    assert.equal(run.watermarkAdvanced, true);
    assert.match(run.readFrom, /SEC-004 change records/);
    const runs = await api.get(`/api/analytics/extracts/runs?datasetId=${dataset.id}`);
    assert.equal(runs.length, 1, 'the run is recorded');
    const trail = await auditTrailAsync({ entity: 'ExtractRun', entityId: run.run.id });
    assert.ok(trail.some((e) => e.event === 'AUD-RPT-002'), 'AUD-RPT-002 is written');
    // a second run reads only what changed since the watermark
    const second = await api.post('/api/analytics/extracts/run', { datasetId: dataset.id });
    assert.equal(second.ok, true, JSON.stringify(second).slice(0, 200));
    assert.ok(second.run.fromWatermark >= run.run.toWatermark,
      'the next run starts from the watermark the last one left');
  });

  test('AC-RPT-003-01-02', async () => {
    // "a dataset is based on a native table without an update timestamp, when the dataset is
    //  configured, then its mode is ChangeFeed (the SEC-004 change records read through IC-SEC-01
    //  QueryAsync by sequence) or Full; an insert-only table may use the Id range"
    const states = await api.get('/api/analytics/states');
    assert.deepEqual(states.tablesWithoutUpdateTimestamp, ['Order', 'OrderItem', 'Customer', 'Shipment']);
    const refused = await api.post('/api/analytics/datasets', {
      name: 'Orders by timestamp', sourceTable: 'Order', mode: 'Timestamp', fields: [{ name: 'id' }],
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.refused, true);
    assert.equal(refused.rule, 'BR-RPT-020');
    assert.match(refused.message, /has no UpdatedOnUtc/);
    assert.deepEqual(refused.allowedModes, ['ChangeFeed', 'Full']);
    const changeFeed = await datasetAsync({ name: 'Customers change feed', sourceTable: 'Customer' });
    assert.equal(changeFeed.mode, 'ChangeFeed');
    // the id range only applies to an insert-only table
    const notInsertOnly = await api.post('/api/analytics/datasets', {
      name: 'Orders by id', sourceTable: 'Order', mode: 'IdRange', insertOnly: false, fields: [{ name: 'id' }],
    });
    assert.equal(notInsertOnly.refused, true);
    const insertOnly = await datasetAsync({
      name: 'Audit by id', sourceTable: 'AuditEvent', mode: 'IdRange', insertOnly: true,
    });
    assert.equal(insertOnly.mode, 'IdRange');
    // and the change feed is read by sequence from the SEC-004 records
    const run = await api.post('/api/analytics/extracts/run', { datasetId: changeFeed.id });
    assert.match(run.readFrom, /IC-SEC-01 QueryAsync/);
    assert.ok(run.run.toWatermark >= 0, 'the last sequence of the run becomes the new watermark');
  });

  test('AC-RPT-003-01-03', async () => {
    // "a run fails, when the error is recorded, then the run becomes Failed, is retried per the
    //  retry setting, administrators are notified, and the next run restarts from the last
    //  successful watermark"
    const dataset = await datasetAsync({ name: 'Failing dataset' });
    // the test establishes the unset state itself rather than relying on what the pack carries
    await saveSettingAsync('analyticssettings.extractretrycount', null, 0);
    const good = await api.post('/api/analytics/extracts/run', { datasetId: dataset.id });
    const watermark = good.run.toWatermark;
    // the staging area refuses the files
    const { setMockHealth } = await import('../../packages/mocks/src/index.js');
    setMockHealth('Analytics.DataWarehouse', 'failing');
    const failed = await api.post('/api/analytics/extracts/run', { datasetId: dataset.id });
    // whatever this test finds, the warehouse goes back to healthy for the tests after it
    setMockHealth('Analytics.DataWarehouse', 'healthy');
    assert.equal(failed.ok, false);
    assert.equal(failed.status, 'Failed');
    assert.ok(failed.error, 'the error is recorded');
    assert.equal(failed.watermarkUnchanged, true);
    assert.equal(failed.watermark, watermark, 'the watermark is unchanged');
    assert.equal(failed.administratorsNotified.code, 'Analytics.Core.ExtractFailed');
    assert.equal(failed.administratorsNotified.sent, true, 'administrators are notified');
    assert.equal(failed.administratorsNotified.sentBy, 'PRD-TRK-005');
    // the retry count has no default in the source
    const noRetrySetting = await api.post('/api/analytics/extracts/retry', { runId: failed.run.id });
    assert.equal(noRetrySetting.notConfigured, true);
    assert.equal(noRetrySetting.setting, 'analyticssettings.extractretrycount');
    await saveSettingAsync('analyticssettings.extractretrycount', 3, 0);
    const retried = await api.post('/api/analytics/extracts/retry', { runId: failed.run.id });
    assert.equal(retried.ok, true, JSON.stringify(retried).slice(0, 220));
    assert.equal(retried.attempt, 2);
    assert.ok(retried.run.fromWatermark === watermark,
      'and the next run restarts from the last successful watermark');
  });

  test('AC-RPT-003-01-04', async () => {
    // "the shop database has a read replica, when extracts run, then they read from the replica,
    //  not the primary database; without a replica they run in the configured off-peak window"
    const dataset = await datasetAsync({ name: 'Replica dataset' });
    await saveSettingAsync('analyticssettings.readreplicaconfigured', null, 0);
    await saveSettingAsync('analyticssettings.offpeakwindow', null, 0);
    const noReplica = await api.post('/api/analytics/extracts/run', { datasetId: dataset.id });
    assert.equal(noReplica.source.readsFrom, 'the primary database');
    assert.equal(noReplica.source.offPeakOnly, true);
    assert.equal(noReplica.source.notConfigured, true, 'and the window has no default in the source');
    await saveSettingAsync('analyticssettings.offpeakwindow', '01:00-04:00', 0);
    const withWindow = await api.post('/api/analytics/extracts/run', { datasetId: dataset.id });
    assert.equal(withWindow.source.offPeakWindow, '01:00-04:00');
    assert.equal(withWindow.source.notConfigured, false);
    await saveSettingAsync('analyticssettings.readreplicaconfigured', true, 0);
    const withReplica = await api.post('/api/analytics/extracts/run', { datasetId: dataset.id });
    assert.equal(withReplica.source.readsFrom, 'the read replica');
    assert.equal(withReplica.source.offPeakOnly, false, 'so no window is needed');
  });

  test('AC-RPT-003-02-01', async () => {
    // "the help desk is active, when the CRM datasets are configured, then they are extracted like
    //  other datasets; data held in the licensed help-desk plugin is read only through the CRM
    //  read-only extract views (IC-CRM-05 GetExtractViews), never from the plugin tables directly"
    const views = await api.get('/api/analytics/datasets/crm');
    assert.equal(views.ok, true, JSON.stringify(views).slice(0, 200));
    assert.equal(views.readThrough, 'IC-CRM-05 GetExtractViews');
    assert.equal(views.neverFromPluginTables, true);
    assert.ok(views.views, 'the views the help desk exposes');
  });

  test('AC-RPT-003-03-01', async () => {
    // "datasets are configured, when the data dictionary is generated, then every extracted field
    //  is listed with name, type, description, source table and column, and personal-data class,
    //  and is published with each manifest"
    const dataset = await datasetAsync({
      name: 'Dictionary dataset',
      sourceTable: 'Customer',
      fields: [
        { name: 'id', type: 'number', description: 'the customer id', sourceColumn: 'id', dataClass: 'None' },
        { name: 'email', type: 'string', description: 'the e-mail address', sourceColumn: 'email', dataClass: 'Personal' },
      ],
    });
    const dictionary = await api.get(`/api/analytics/data-dictionary?datasetId=${dataset.id}`);
    assert.equal(dictionary.ok, true, JSON.stringify(dictionary).slice(0, 200));
    assert.equal(dictionary.fields.length, 2);
    const email = dictionary.fields.find((f) => f.name === 'email');
    assert.equal(email.type, 'string');
    assert.equal(email.description, 'the e-mail address');
    assert.equal(email.sourceTable, 'Customer');
    assert.equal(email.sourceColumn, 'email');
    assert.equal(email.dataClass, 'Personal');
    assert.ok(dictionary.personalFields.includes('email'));
    assert.equal(dictionary.publishedWithEachManifest, true);
    const run = await api.post('/api/analytics/extracts/run', { datasetId: dataset.id });
    assert.ok(run.manifest.dataDictionaryFields >= 2, 'and it goes with the manifest');
  });

  test('AC-RPT-003-04-01', async () => {
    // "quality rules for missing values, duplicates and invalid statuses are defined per dataset,
    //  when a load runs, then violations are written to a data-quality report with counts and
    //  sample keys; a dataset whose blocking rule fails is not loaded and the data owner is
    //  notified"
    await repository('Customer').insertAsync({ email: '', roles: ['Registered'], storeId: 1 });
    const dataset = await datasetAsync({
      name: 'Quality dataset',
      sourceTable: 'Customer',
      mode: 'Full',
      fields: [
        { name: 'id', type: 'number', sourceColumn: 'id' },
        { name: 'email', type: 'string', sourceColumn: 'email' },
      ],
      blockingQualityRules: [{ kind: 'missing', field: 'email', blocking: true }],
    });
    const run = await api.post('/api/analytics/extracts/run', { datasetId: dataset.id });
    assert.equal(run.ok, false, 'a blocking rule stops the load');
    assert.equal(run.notLoaded, true);
    assert.equal(run.dataOwnerNotified, true);
    const finding = run.findings.find((f) => f.kind === 'missing');
    assert.ok(finding, JSON.stringify(run.findings));
    assert.ok(finding.count >= 1, 'with a count');
    assert.ok(finding.sampleKeys.length > 0, 'and sample keys');
    assert.equal(finding.blocking, true);
    const report = await api.get(`/api/analytics/data-quality?runId=${run.run.id}`);
    assert.ok(report.findings.length >= 1, 'the findings are in the data-quality report');
    assert.ok(report.blocked.length >= 1);
  });

  test('AC-RPT-003-05-01', async () => {
    // "a dataset field is marked for pseudonymisation or removal, when the extract runs, then the
    //  field is replaced by a keyed hash (key held only in the client instance, never exported) or
    //  removed before the file leaves nopCommerce; the manifest lists the fields treated"
    const dataset = await datasetAsync({
      name: 'Pseudonymised dataset',
      sourceTable: 'Customer',
      mode: 'Full',
      fields: [
        { name: 'id', type: 'number', sourceColumn: 'id' },
        { name: 'email', type: 'string', sourceColumn: 'email', dataClass: 'Personal', treatment: 'Pseudonymise' },
        { name: 'phone', type: 'string', sourceColumn: 'phone', dataClass: 'Personal', treatment: 'Remove' },
      ],
    });
    // without a key the pseudonymised field is removed rather than exported in clear
    await saveSettingAsync('analyticssettings.pseudonymisationkey', null, 0);
    const withoutKey = await api.post('/api/analytics/extracts/run', { datasetId: dataset.id });
    const noKeyRows = warehouse().stagingWritten().slice(-1)[0].rows;
    assert.ok(noKeyRows.every((r) => r.email === undefined), 'no key, so the field is not exported at all');
    await saveSettingAsync('analyticssettings.pseudonymisationkey', 'the-instance-key', 0);
    const run = await api.post('/api/analytics/extracts/run', { datasetId: dataset.id });
    assert.equal(run.ok, true, JSON.stringify(run).slice(0, 200));
    assert.ok(run.treatedFields.includes('email'), 'the manifest lists the treated fields');
    assert.ok(run.treatedFields.includes('phone'));
    assert.ok(run.manifest.treatedFields.includes('email'));
    const rows = warehouse().stagingWritten().slice(-1)[0].rows;
    const withEmail = rows.find((r) => r.email);
    assert.ok(withEmail, 'the hash is there');
    assert.ok(!String(withEmail.email).includes('@'), 'and it is not the address');
    assert.equal(withEmail.email.length, 32, 'it is a keyed hash');
    assert.ok(rows.every((r) => r.phone === undefined), 'a removed field never leaves');
    // the key itself is a secret setting, so a pack that states it is refused
    const keys = await api.get('/api/analytics/keys');
    assert.ok(keys.secretKeys.includes('analyticssettings.pseudonymisationkey'));
  });

  test('AC-RPT-003-06-01', async () => {
    // "KTDA names its AI or analytics platform, when that platform is given a read-only warehouse
    //  account, then it reads the warehouse data views with the same pseudonymisation as other
    //  consumers"
    const granted = await api.post('/api/analytics/warehouse/account', { platformName: 'The KTDA analytics platform' });
    assert.equal(granted.ok, true, JSON.stringify(granted).slice(0, 220));
    assert.equal(granted.readOnly, true);
    assert.equal(granted.writeAccess, false);
    assert.equal(granted.account.viewsOnly, true);
    assert.equal(granted.account.writeAccessToShopDatabase, false);
    assert.equal(granted.samePseudonymisationAsOtherConsumers, true);
    assert.ok(granted.pseudonymisedFields.includes('email'), 'and the same treated fields');
    assert.equal(granted.platformNotNamedInSource, true);
    assert.equal(granted.rule, 'BR-RPT-030');
  });
});

/* ====================================================== section 4.1 permissions ======== */

describe('PRD-RPT permissions', () => {
  test('AC-RPT-PERM-01', async () => {
    const { nativeReportAccessAsync } = await import('../../packages/server/src/plugins/product-rpt/services/reports.js');
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const admin = await api.actorAsync(SESSIONS.admin);
    for (const report of ['SalesSummary', 'CountrySales', 'LowStock', 'Bestsellers', 'NeverSold',
      'RegisteredCustomers', 'CustomersByOrderTotal', 'CustomersByNumberOfOrders']) {
      // eslint-disable-next-line no-await-in-loop
      const refused = await nativeReportAccessAsync({ report, customer: buyer });
      assert.equal(refused.allowed, false, `${report} is denied without its permission`);
      // eslint-disable-next-line no-await-in-loop
      const allowed = await nativeReportAccessAsync({ report, customer: admin });
      assert.equal(allowed.allowed, true, `${report} is available with it`);
    }
  });

  test('AC-RPT-PERM-02', async () => {
    const { authorizeAsync } = await import('../../packages/server/src/core/permissions.js');
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const admin = await api.actorAsync(SESSIONS.admin);
    assert.equal(await authorizeAsync('Analytics.Core.StockReports.View', buyer), false);
    assert.equal(await authorizeAsync('Analytics.Core.StockReports.View', admin), true);
  });

  test('AC-RPT-PERM-03', async () => {
    const refused = await api.post('/api/analytics/datasets', {
      name: 'Not allowed', sourceTable: 'Order', mode: 'Full', fields: [],
    }, SESSIONS.buyer);
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Analytics.Core.Extract.CreateEditDelete');
    assert.equal(refused.nothingSaved, true);
  });

  test('AC-RPT-PERM-04', async () => {
    const { dataDictionaryAsync } = await import('../../packages/server/src/plugins/product-rpt/services/extracts.js');
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const refused = await dataDictionaryAsync({ customer: buyer });
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Analytics.Core.Extract.View');
    const admin = await api.actorAsync(SESSIONS.admin);
    const allowed = await dataDictionaryAsync({ customer: admin });
    assert.equal(allowed.ok, true);
  });
});
