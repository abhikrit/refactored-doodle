// PRD-RPT-002 KPI framework and executive dashboards; PRD-RPT-004 Report delivery and
// self-service; PRD-RPT-005 Report access control; PRD-RPT-008 External BI connectivity.
// One test per acceptance criterion, named by the AC ID.
//
// The BI platform is a licensed external system the source does not name (KG-17, PAID-STUB), so it
// is a mock behind IC-RPT-03 and these tests check the contract and what the platform is asked.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, SESSIONS } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { saveSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { mockRegistry } from '../../packages/mocks/src/index.js';

let api;

before(async () => {
  api = await startAsync();
  for (let n = 1; n <= 12; n += 1) {
    await saveSettingAsync(`productfeature.prd-rpt-${String(n).padStart(3, '0')}`, true, 0);
  }
  // one dataset, so the data dictionary a KPI formula is checked against is not empty
  await api.post('/api/analytics/datasets', {
    name: 'Orders for the KPI dictionary',
    sourceTable: 'Order',
    mode: 'ChangeFeed',
    fields: [
      { name: 'orderId', type: 'number', sourceColumn: 'id', description: 'the order id' },
      { name: 'orderTotal', type: 'number', sourceColumn: 'total', description: 'the order total' },
      { name: 'customerId', type: 'number', sourceColumn: 'customerId', description: 'the buyer' },
    ],
  });
});
after(() => api?.stop());

const bi = () => mockRegistry['Analytics.BiPlatform'];
const warehouse = () => mockRegistry['Analytics.DataWarehouse'];
const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

async function kpiAsync({
  code, name = null, formula = 'count(orderId)', unit = 'orders', owner = 'RPT-002',
  dimensions = [], activate = true, session = SESSIONS.admin,
}) {
  const saved = await api.post('/api/analytics/kpis', {
    code, name: name ?? code, formula, unit, owner, dimensions,
  }, session);
  assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 250));
  if (!activate) return saved;
  const active = await api.post('/api/analytics/kpis/activate', { kpiId: saved.kpi.id }, session);
  assert.equal(active.ok, true, JSON.stringify(active).slice(0, 250));
  return { ...saved, activation: active };
}

/* ====================================================== PRD-RPT-002 ==================== */

describe('PRD-RPT-002 the KPI framework and executive dashboards', () => {
  test('AC-RPT-002-02-02', async () => {
    // "a user with Analytics.Core.KpiCatalogue.CreateEditDelete creates a KPI with code, name,
    //  description, formula over data-dictionary fields, unit, owner and optional target, then the
    //  definition is stored as Draft, checked against the data dictionary (unknown fields refused
    //  with Rpt.KpiFormulaInvalid), and when activated it is exported to the BI platform through
    //  IC-RPT-03 without code change"
    const refused = await api.post('/api/analytics/kpis', {
      code: 'TEST.BADFORMULA',
      name: 'Bad formula',
      formula: 'sum(somethingNobodyDeclared)',
      unit: 'currency',
      owner: 'RPT-002',
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.refused, true);
    assert.equal(refused.messageKey, 'Rpt.KpiFormulaInvalid');
    assert.equal(refused.message, 'The formula uses a field that is not in the data dictionary.');
    assert.deepEqual(refused.unknownFields, ['somethingNobodyDeclared']);
    assert.equal(refused.checkedAgainst, 'the RPT-003 data dictionary');
    assert.equal(refused.nothingSaved, true);
    const saved = await api.post('/api/analytics/kpis', {
      code: 'TEST.GOODFORMULA',
      name: 'Good formula',
      description: 'orders in the period',
      formula: 'count(orderId)',
      unit: 'orders',
      owner: 'RPT-002',
      target: 100,
    });
    assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 200));
    assert.equal(saved.status, 'Draft', 'stored as Draft');
    assert.equal(saved.stateModel, 'SM-RPT-03');
    const activated = await api.post('/api/analytics/kpis/activate', { kpiId: saved.kpi.id });
    assert.equal(activated.ok, true, JSON.stringify(activated).slice(0, 200));
    assert.equal(activated.kpi.status, 'Active');
    assert.equal(activated.contract, 'IC-RPT-03');
    assert.equal(activated.noCodeChange, true);
    assert.ok(bi().catalogueImported().some((k) => k.code === 'TEST.GOODFORMULA'),
      'the definition reached the BI platform');
  });

  test('AC-RPT-002-02-03', async () => {
    // "an active KPI is changed, when the new version is saved with an effective date, then the
    //  old version stays for earlier periods and the change is audited (AUD-RPT-003)"
    const first = await kpiAsync({ code: 'TEST.VERSIONED', formula: 'count(orderId)', unit: 'orders' });
    const second = await api.post('/api/analytics/kpis', {
      code: 'TEST.VERSIONED',
      name: 'Versioned KPI',
      formula: 'sum(orderTotal)',
      unit: 'currency',
      owner: 'RPT-002',
      effectiveFromUtc: new Date(Date.now() + 1000).toISOString(),
    });
    assert.equal(second.version, 2);
    const activated = await api.post('/api/analytics/kpis/activate', { kpiId: second.kpi.id });
    assert.equal(activated.ok, true, JSON.stringify(activated).slice(0, 200));
    assert.equal(activated.supersededVersion, 1);
    assert.equal(activated.previousKeptForEarlierPeriods, true);
    const old = await repository('KpiDefinition').getByIdAsync(first.kpi.id);
    assert.equal(old.status, 'Superseded', 'the old version stays');
    assert.ok(old.formula, 'with its formula');
    const trail = await auditTrailAsync({ entity: 'KpiDefinition', entityId: second.kpi.id });
    assert.ok(trail.some((e) => e.event === 'AUD-RPT-003'), 'AUD-RPT-003 is written');
    const entry = trail.find((e) => e.event === 'AUD-RPT-003');
    assert.ok(entry.before, 'with the old values');
    assert.ok(entry.after.effectiveFromUtc, 'and the effective date');
  });

  test('AC-RPT-002-02-01', async () => {
    // "the logistics KPI definitions of BR-LOG-120 exist, when the Logistics and postal pack is
    //  applied, then they are loaded into the KPI catalogue as Draft entries with code, formula
    //  and owner LOG-018, and once activated they are the only definitions used by RPT-010 and the
    //  LOG-018 dashboard"
    const loaded = await api.post('/api/analytics/kpis/load-logistics', {});
    assert.equal(loaded.ok, true, JSON.stringify(loaded).slice(0, 250));
    assert.equal(loaded.owner, 'LOG-018');
    assert.equal(loaded.asDraft, true);
    assert.match(loaded.writtenBy, /BR-LOG-120/);
    const codes = loaded.loaded.map((l) => l.code);
    for (const code of ['LOG.OnTimeRate', 'LOG.DeliverySuccessRate', 'LOG.AverageTransitTime']) {
      assert.ok(codes.includes(code), `${code} is in the catalogue`);
    }
    const inCatalogue = await api.get('/api/analytics/kpis?owner=LOG-018');
    assert.ok(inCatalogue.length >= 3);
    assert.ok(inCatalogue.every((k) => k.formula), 'each states its formula');
    // once activated they are the only definitions RPT-010 uses
    const onTime = inCatalogue.find((k) => k.code === 'LOG.OnTimeRate');
    await api.post('/api/analytics/kpis/activate', { kpiId: onTime.id });
    const report = await api.get(`/api/analytics/dashboards/logistics?from=${day(7)}&to=${day(0)}`);
    const figure = report.figures.find((f) => f.code === 'LOG.OnTimeRate');
    assert.equal(figure.definition.status, 'Active');
    assert.equal(report.definitionsSharedWith, 'PRD-LOG-018');
    assert.equal(report.rule, 'BR-RPT-010');
    const notActivated = report.figures.find((f) => f.code === 'LOG.DeliverySuccessRate');
    assert.equal(notActivated.shown, false);
    assert.match(notActivated.why, /no active KPI catalogue definition/);
  });

  test('AC-RPT-002-01-01', async () => {
    // "the BI platform reads the data warehouse or the licensed Power BI plugin is installed, when
    //  a manager opens the executive dashboard for a period, then registrations, active buyers,
    //  active sellers, GMV, orders and conversion rate are shown, each computed by its KPI
    //  catalogue definition"
    for (const code of ['EXEC.REGISTRATIONS', 'EXEC.ACTIVEBUYERS', 'EXEC.ACTIVESELLERS',
      'EXEC.GMV', 'EXEC.ORDERS']) {
      // eslint-disable-next-line no-await-in-loop
      await kpiAsync({ code, formula: 'count(orderId)', unit: 'count' });
    }
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const product = await repository('Product').insertAsync({
      name: 'Executive product', sku: 'EXEC-1', price: 500, published: true, vendorId: 201, storeId: 1,
    });
    const order = await repository('Order').insertAsync({
      customerId: buyer.id, orderNumber: 'EXEC-1', orderStatus: 'Complete', paymentStatus: 'Paid', total: 500, subtotal: 500, createdOnUtc: new Date().toISOString(), storeId: 1,
    });
    await repository('OrderItem').insertAsync({
      orderId: order.id, productId: product.id, quantity: 1, unitPrice: 500, subtotal: 500, storeId: 1,
    });
    const board = await api.get(`/api/analytics/dashboards/executive?from=${day(7)}&to=${day(0)}`);
    assert.equal(board.ok, true, JSON.stringify(board).slice(0, 220));
    assert.equal(board.everyFigureFromACatalogueDefinition, true);
    assert.equal(board.rule, 'BR-RPT-010');
    const codes = board.cards.map((c) => c.code);
    for (const expected of ['EXEC.REGISTRATIONS', 'EXEC.ACTIVEBUYERS', 'EXEC.ACTIVESELLERS',
      'EXEC.GMV', 'EXEC.ORDERS', 'EXEC.CONVERSIONRATE']) {
      assert.ok(codes.includes(expected), `${expected} is on the dashboard`);
    }
    const gmv = board.cards.find((c) => c.code === 'EXEC.GMV');
    assert.equal(gmv.shown, true);
    assert.ok(gmv.value >= 500, 'the GMV of the period');
    assert.ok(gmv.definition.formula, 'computed by its catalogue definition');
    assert.equal(board.held.label, 'Prototype default - decision PAID-STUB pending');
  });

  test('AC-RPT-002-01-02', async () => {
    // "the conversion-rate KPI needs visit counts, when the dashboard is built, then visits come
    //  from Google Analytics 4 data loaded into the warehouse; nopCommerce stores no visit counts;
    //  if that source is not connected the KPI is shown as not available"
    await kpiAsync({ code: 'EXEC.CONVERSIONRATE', formula: 'count(orderId)', unit: 'percent' });
    await saveSettingAsync('googleanalyticssettings.googleid', null, 0);
    const without = await api.get(`/api/analytics/dashboards/executive?from=${day(7)}&to=${day(0)}`);
    const noGa = without.cards.find((c) => c.code === 'EXEC.CONVERSIONRATE');
    assert.equal(noGa.notAvailable, true, 'not available without the source');
    assert.equal(noGa.value, null, 'and never estimated');
    assert.match(noGa.why, /Google Analytics/);
    // with a Google id but no dataset in the warehouse it is still not available
    await saveSettingAsync('googleanalyticssettings.googleid', 'G-PROTOTYPE', 0);
    const noDataset = await api.get('/api/analytics/visits?from=2026-01-01&to=2026-12-31');
    assert.equal(noDataset.connected, false);
    assert.match(noDataset.why, /not loaded into the warehouse/);
    // once the GA4 dataset is loaded the rate is computed
    await warehouse().loadViewAsync({ view: 'GoogleAnalytics4Visits', rows: [{ visits: 400 }] });
    const connected = await api.get('/api/analytics/visits?from=2026-01-01&to=2026-12-31');
    assert.equal(connected.connected, true);
    assert.equal(connected.visits, 400);
    const board = await api.get(`/api/analytics/dashboards/executive?from=${day(7)}&to=${day(0)}`);
    const rate = board.cards.find((c) => c.code === 'EXEC.CONVERSIONRATE');
    assert.equal(rate.notAvailable, false);
    assert.ok(rate.value >= 0, 'the rate is orders over visits');
    assert.equal(rate.visits, 400);
    assert.match(rate.visitSource, /Google Analytics 4/);
  });

  test('AC-RPT-002-01-03', async () => {
    // "active KPI definitions exist, when a manager opens the executive dashboard for a period,
    //  then each KPI is shown both as text (value with its unit, period and code) and as a graphic
    //  (a chart of the KPI over the period); the same values can be exported as a table"
    const board = await api.get(`/api/analytics/dashboards/executive?from=${day(60)}&to=${day(0)}&groupBy=month`);
    const card = board.cards.find((c) => c.shown === true);
    assert.ok(card, JSON.stringify(board.cards.map((c) => ({ code: c.code, shown: c.shown }))));
    assert.match(card.text, new RegExp(card.code), 'the text names the code');
    assert.match(card.text, new RegExp(String(card.unit)), 'and the unit');
    assert.match(card.text, /\d{4}-\d{2}-\d{2}/, 'and the period');
    assert.equal(card.chart.kind, 'line');
    assert.ok(card.chart.points.length >= 1, 'a chart of the KPI over the period');
    assert.ok(card.chart.points.every((p) => p.label), 'each point labelled');
    assert.equal(card.exportableAsTable, true);
    assert.equal(card.exportOwner, 'PRD-RPT-004');
  });

  test('AC-RPT-002-01-04', async () => {
    // "a dashboard or report groups figures by financial year, quarter or month, when the periods
    //  are computed, then when PLT-012 is delivered they come from the PLT-012 fiscal-calendar
    //  service; until then the financial year is the calendar year and the report states that
    //  calendar periods are used"
    await saveSettingAsync('fiscalcalendarsettings.fiscalyearstartmonth', null, 0);
    await saveSettingAsync('fiscalcalendarsettings.fiscalyearstartday', null, 0);
    const calendar = await api.get(`/api/analytics/periods?from=${day(400)}&to=${day(0)}&groupBy=year`);
    assert.equal(calendar.ok, true, JSON.stringify(calendar).slice(0, 200));
    assert.equal(calendar.calendarPeriodsUsed, true);
    assert.equal(calendar.source, 'the calendar');
    assert.match(calendar.statedInReport, /calendar periods are used/);
    assert.equal(calendar.rule, 'BR-RPT-012');
    // with the PLT-012 fiscal calendar configured the periods come from that service
    await saveSettingAsync('fiscalcalendarsettings.fiscalyearstartmonth', 4, 0);
    await saveSettingAsync('fiscalcalendarsettings.fiscalyearstartday', 1, 0);
    await saveSettingAsync('datetimesettings.defaultstoretimezoneid', 'Africa/Blantyre', 0);
    const fiscal = await api.get(`/api/analytics/periods?from=${day(400)}&to=${day(0)}&groupBy=year`);
    assert.equal(fiscal.calendarPeriodsUsed, false);
    assert.equal(fiscal.source, 'the PRD-PLT-012 fiscal-calendar service');
    assert.ok(fiscal.periods.some((p) => /FY/.test(p.label)), JSON.stringify(fiscal.periods.slice(0, 3)));
  });

  test('AC-RPT-002-03-01', async () => {
    // "the monthly template is configured in the BI platform, when a month ends, then the report
    //  for that month is generated from the KPI values and delivered as configured"
    const month = new Date().toISOString().slice(0, 7);
    const report = await api.get(`/api/analytics/reports/monthly?month=${month}`);
    assert.equal(report.ok, true, JSON.stringify(report).slice(0, 200));
    assert.equal(report.month, month);
    assert.equal(report.templateConfiguredIn, 'the BI platform');
    assert.equal(report.templateContentNotStatedInSource, true, 'the source states no sections');
    assert.ok(report.values.length >= 6, 'generated from the KPI values');
    assert.equal(report.deliveredBy, 'PRD-RPT-004');
  });

  test('AC-RPT-002-04-01', async () => {
    // "a KPI is shown, when the user drills down, then the BI platform moves through the
    //  configured dimensions to the record list; each order record links to its nopCommerce admin
    //  order page by ID"
    await kpiAsync({
      code: 'TEST.DRILL', formula: 'sum(orderTotal)', unit: 'currency', dimensions: ['store', 'category', 'seller'],
    });
    const top = await api.get(`/api/analytics/dashboards/drill-down?code=TEST.DRILL&from=${day(7)}&to=${day(0)}`);
    assert.equal(top.ok, true, JSON.stringify(top).slice(0, 200));
    assert.equal(top.nextDimension, 'store', 'the first configured dimension');
    assert.equal(top.records, null, 'not the records yet');
    const deeper = await api.get(`/api/analytics/dashboards/drill-down?code=TEST.DRILL&path=store,category,seller&from=${day(7)}&to=${day(0)}`);
    assert.equal(deeper.nextDimension, null, 'the dimensions are exhausted');
    assert.ok(Array.isArray(deeper.records), 'so the record list is shown');
    if (deeper.records.length > 0) {
      assert.match(deeper.records[0].adminLink, /^\/admin\/sales\/orders\/\d+$/,
        'each order links to its admin page by id');
    }
  });

  test('AC-RPT-002-05-01', async () => {
    // "a user has author rights in the BI platform, when they compose a dashboard from catalogue
    //  KPIs and share it with a BI group, then members of that group see it; others do not"
    await api.post('/api/analytics/bi/groups', {
      name: 'Managers', roles: ['Administrators'], sensitiveData: false,
    });
    const composed = await api.post('/api/analytics/bi/dashboards', {
      name: 'Executive board', kpiCodes: ['EXEC.GMV'], sharedWithGroup: 'Managers',
    });
    assert.equal(composed.ok, true, JSON.stringify(composed).slice(0, 220));
    assert.equal(composed.composedFromCatalogueKpis, true);
    // a code that is not in the imported catalogue is refused
    const refused = await api.post('/api/analytics/bi/dashboards', {
      name: 'Made-up board', kpiCodes: ['NOT.A.CODE'], sharedWithGroup: 'Managers',
    });
    assert.equal(refused.refused, true);
    assert.deepEqual(refused.unknownKpiCodes, ['NOT.A.CODE']);
    const asMember = await api.post('/api/analytics/bi/dashboards/open', { dashboard: 'Executive board' });
    assert.equal(asMember.allowed, true, JSON.stringify(asMember).slice(0, 200));
    const asOutsider = await api.post('/api/analytics/bi/dashboards/open', { dashboard: 'Executive board' }, SESSIONS.buyer);
    assert.equal(asOutsider.allowed, false, 'others do not');
    assert.equal(asOutsider.noDataShown, true);
  });
});

/* ====================================================== PRD-RPT-005 ==================== */

describe('PRD-RPT-005 report access control', () => {
  test('AC-RPT-005-01-01', async () => {
    // "native reports are in use, when a role is given or refused a Reports permission, then only
    //  roles holding it see and open that report"
    const { nativeReportAccessAsync } = await import('../../packages/server/src/plugins/product-rpt/services/reports.js');
    await repository('CustomerRole').insertAsync({
      name: 'Report reader', systemName: 'ReportReader', active: true, storeId: 1,
    });
    for (const systemName of ['Reports.SalesSummary', 'Orders.OrdersView']) {
      // eslint-disable-next-line no-await-in-loop
      await repository('PermissionRecordCustomerRoleMapping').insertAsync({
        systemName, roleSystemName: 'ReportReader',
      });
    }
    const reader = await repository('Customer').insertAsync({
      email: 'report.reader@example.com', roles: ['ReportReader'], storeId: 1,
    });
    const allowed = await nativeReportAccessAsync({ report: 'SalesSummary', customer: reader });
    assert.equal(allowed.allowed, true, 'a role holding it opens the report');
    const other = await nativeReportAccessAsync({ report: 'Bestsellers', customer: reader });
    assert.equal(other.allowed, false, 'and not one it does not hold');
    assert.equal(other.native, true);
  });

  test('AC-RPT-005-01-02', async () => {
    // "BI groups are mapped to client roles, when a user without a group membership for a
    //  dashboard opens it, then access is denied and no data is shown"
    await api.post('/api/analytics/bi/groups', { name: 'Finance group', roles: ['Finance'] });
    await api.post('/api/analytics/bi/dashboards', {
      name: 'Finance board', kpiCodes: [], sharedWithGroup: 'Finance group',
    });
    const outsider = await api.post('/api/analytics/bi/dashboards/open', {
      dashboard: 'Finance board', rows: [{ a: 1 }],
    }, SESSIONS.buyer);
    assert.equal(outsider.allowed, false);
    assert.equal(outsider.denied, true);
    assert.equal(outsider.rows, null, 'no data is shown');
    assert.equal(outsider.securedBy, 'the BI platform, not nopCommerce permissions');
    const member = await api.post('/api/analytics/bi/dashboards/open', {
      dashboard: 'Finance board', rows: [{ a: 1 }],
    }, SESSIONS.finance);
    assert.equal(member.allowed, true, JSON.stringify(member).slice(0, 200));
  });

  test('AC-RPT-005-01-03', async () => {
    // "fields have a personal-data or sensitive class in the data dictionary, when a user whose
    //  group lacks the sensitive-data right opens a report with such fields, then those fields are
    //  hidden or masked by the BI field-level security"
    await api.post('/api/analytics/datasets', {
      name: 'Customers for masking',
      sourceTable: 'Customer',
      mode: 'Full',
      fields: [
        { name: 'customerEmail', type: 'string', sourceColumn: 'email', dataClass: 'Personal' },
        { name: 'customerId', type: 'number', sourceColumn: 'id', dataClass: 'None' },
      ],
    });
    await api.post('/api/analytics/bi/groups', {
      name: 'Plain group', roles: ['Support'], sensitiveData: false,
    });
    await api.post('/api/analytics/bi/groups', {
      name: 'Privileged group', roles: ['Administrators'], sensitiveData: true,
    });
    await api.post('/api/analytics/bi/dashboards', { name: 'Masking board', kpiCodes: [] });
    const rows = [{ customerId: 1, customerEmail: 'someone@example.com' }];
    const plain = await api.post('/api/analytics/bi/dashboards/open', {
      dashboard: 'Masking board', rows,
    }, SESSIONS.support);
    assert.equal(plain.allowed, true, JSON.stringify(plain).slice(0, 200));
    assert.ok(plain.maskedFields.includes('customerEmail'), JSON.stringify(plain.maskedFields));
    assert.equal(plain.rows[0].customerEmail, '***', 'the field is masked');
    assert.equal(plain.rows[0].customerId, 1, 'and the rest is shown');
    const privileged = await api.post('/api/analytics/bi/dashboards/open', {
      dashboard: 'Masking board', rows,
    });
    assert.equal(privileged.sensitiveDataAllowed, true);
    assert.equal(privileged.rows[0].customerEmail, 'someone@example.com', 'a privileged group sees it');
  });

  test('AC-RPT-005-01-04', async () => {
    // "row-level rules limit groups to a store, seller or region, when a limited user opens a
    //  report, then only rows in their scope are shown"
    await api.post('/api/analytics/bi/groups', {
      name: 'Region group', roles: ['Operations'], sensitiveData: true, rowScope: { region: 'South' },
    });
    await api.post('/api/analytics/bi/dashboards', { name: 'Regional board', kpiCodes: [] });
    const rows = [
      { region: 'South', orders: 3 },
      { region: 'North', orders: 7 },
    ];
    const limited = await api.post('/api/analytics/bi/dashboards/open', {
      dashboard: 'Regional board', rows,
    }, SESSIONS.operations);
    assert.equal(limited.allowed, true, JSON.stringify(limited).slice(0, 200));
    assert.deepEqual(limited.rowScopes, [{ region: 'South' }]);
    assert.equal(limited.rows.length, 1, 'only rows in their scope');
    assert.equal(limited.rows[0].region, 'South');
  });

  test('AC-RPT-005-01-05', async () => {
    // "a role-to-group mapping changes, when it is saved, then the change is recorded in the BI
    //  platform log"
    await api.post('/api/analytics/bi/groups', { name: 'Audit group', roles: ['Auditor'] });
    const changed = await api.post('/api/analytics/bi/groups', {
      name: 'Audit group', roles: ['Auditor', 'Compliance'],
    });
    assert.equal(changed.ok, true, JSON.stringify(changed).slice(0, 200));
    assert.equal(changed.recordedInBiLog, true);
    assert.equal(changed.configuredIn, 'the BI platform');
    const log = await api.get('/api/analytics/bi/log');
    const entry = log.entries.filter((e) => e.event === 'role mapping changed' && e.group === 'Audit group').pop();
    assert.ok(entry, JSON.stringify(log.entries.slice(-3)));
    assert.deepEqual(entry.before, ['Auditor']);
    assert.deepEqual(entry.after, ['Auditor', 'Compliance']);
  });
});

/* ====================================================== PRD-RPT-004 ==================== */

describe('PRD-RPT-004 report delivery and self-service', () => {
  test('AC-RPT-004-01-01', async () => {
    // "a report schedule (frequency, recipients, format) is set in the BI platform, when the
    //  schedule time comes, then the report is e-mailed to each recipient as an attachment or
    //  link; a failed delivery is logged"
    await api.post('/api/analytics/bi/groups', { name: 'Scheduled group', roles: ['Administrators'] });
    await api.post('/api/analytics/bi/dashboards', {
      name: 'Scheduled board', kpiCodes: [], sharedWithGroup: 'Scheduled group',
    });
    const saved = await api.post('/api/analytics/schedules', {
      report: 'Scheduled board',
      frequency: 'monthly',
      recipients: ['admin@example.com', 'config.approver@example.com'],
      format: 'pdf',
    });
    assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 250));
    const ran = await api.post('/api/analytics/schedules/run', {
      scheduleId: saved.schedule.id, failRecipient: 'config.approver@example.com',
    });
    assert.equal(ran.ok, true, JSON.stringify(ran).slice(0, 220));
    assert.equal(ran.sent, 1, 'one recipient received it');
    assert.equal(ran.failed.length, 1, 'and one delivery failed');
    assert.equal(ran.failuresLogged, true, 'the failure is logged');
    assert.equal(ran.failed[0].status, 'Failed');
    assert.ok(ran.failed[0].reason, 'with its reason');
    assert.ok(ran.deliveries.every((d) => d.asAttachment === true), 'sent as an attachment');
  });

  test('AC-RPT-004-01-02', async () => {
    // "a recipient is not authorised for the report, when the schedule is saved, then the
    //  recipient is refused"
    await api.post('/api/analytics/bi/dashboards', {
      name: 'Private board', kpiCodes: [], sharedWithGroup: 'Scheduled group',
    });
    const refused = await api.post('/api/analytics/schedules', {
      report: 'Private board',
      frequency: 'weekly',
      recipients: ['buyer@example.com'],
      format: 'pdf',
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.refused, true);
    assert.equal(refused.nothingSaved, true);
    assert.equal(refused.unauthorised[0].recipient, 'buyer@example.com');
    assert.equal(refused.rule, 'AC-RPT-004-01-02');
  });

  test('AC-RPT-004-02-01', async () => {
    // "an analyst belongs to the analyst group of the BI platform, when they query the defined
    //  data views and export the result, then the query runs on the warehouse views only, never on
    //  the shop database tables, and the result exports to Excel or CSV"
    await api.post('/api/analytics/bi/groups', { name: 'Analyst group', roles: ['Administrators'] });
    const onView = await api.post('/api/analytics/self-service/query', {
      sql: 'select * from vw_Orders', rows: [{ orders: 3 }],
    });
    assert.equal(onView.ok, true, JSON.stringify(onView).slice(0, 220));
    assert.equal(onView.ranOnShopDatabase, false);
    assert.deepEqual(onView.exportFormats, ['xlsx', 'csv']);
    const onTable = await api.post('/api/analytics/self-service/query', {
      sql: 'select * from Order', rows: [{ orders: 3 }],
    });
    assert.equal(onTable.refused, true, 'the shop database tables are not open to a query');
    assert.match(onTable.reason, /warehouse views only/);
    const outsider = await api.post('/api/analytics/self-service/query', {
      sql: 'select * from vw_Orders',
    }, SESSIONS.buyer);
    assert.equal(outsider.denied, true, 'and a user in no BI group has no view at all');
  });

  test('AC-RPT-004-02-02', async () => {
    // "the client uses the NopStation SQL manager instead, when it is configured, then it connects
    //  with a read-only database user limited to the defined views"
    const before = await api.get('/api/analytics/self-service/sql-manager');
    assert.equal(before.configured, false, 'nothing is configured by default');
    await repository('BiConnection').insertAsync({
      kind: 'NopStationSqlManager', name: 'SQL manager', readOnly: true, storeId: 1,
    });
    const after = await api.get('/api/analytics/self-service/sql-manager');
    assert.equal(after.configured, true);
    assert.equal(after.readOnlyUser, true);
    assert.equal(after.limitedToViews, true);
    assert.equal(after.writeAccessToShopDatabase, false);
    assert.equal(after.rule, 'BR-RPT-030');
  });

  test('AC-RPT-004-03-01', async () => {
    // "a report is open in the BI platform, when the user exports it, then PDF, Excel and CSV are
    //  offered, and image export for charts; native admin lists and the native report pages keep
    //  their native Excel and XML export"
    const options = await api.get('/api/analytics/self-service/exports');
    assert.equal(options.ok, true, JSON.stringify(options).slice(0, 200));
    assert.deepEqual(options.biPlatform.formats, ['pdf', 'xlsx', 'csv']);
    assert.equal(options.biPlatform.imageExportForCharts, true);
    assert.deepEqual(options.nativeAdminLists.orders, ['xlsx', 'xml']);
    assert.deepEqual(options.nativeReportPages, ['xlsx', 'xml']);
    assert.equal(options.nativeKept, true);
  });

  test('AC-RPT-004-04-01', async () => {
    // "an external system is registered with credentials and the datasets it may receive, when a
    //  batch delivery is due, or the system calls the report API, then only the datasets
    //  authorised for that API client are delivered; batch files go through the INT-004 message
    //  log with its retry; each delivery is logged"
    const consumer = await api.post('/api/analytics/consumers', {
      name: 'A government system',
      systemName: 'Gov.ReportConsumer',
      datasets: ['Orders for the KPI dictionary'],
      credential: 'the-consumer-token',
    });
    assert.equal(consumer.ok, true, JSON.stringify(consumer).slice(0, 220));
    assert.equal(consumer.credentialStored, true);
    assert.equal(consumer.storedEncryptedInTheInstance, true);
    assert.equal(consumer.neverInAConfigurationPack, true);
    assert.equal(consumer.consumer.credentialEncrypted, undefined, 'the value is never returned');
    const delivered = await api.post('/api/analytics/consumers/deliver', {
      consumerId: consumer.consumer.id, mode: 'batch',
    });
    assert.equal(delivered.ok, true, JSON.stringify(delivered).slice(0, 250));
    assert.equal(delivered.authorisedDatasetsOnly, true);
    assert.equal(delivered.contract, 'IC-RPT-04');
    assert.match(delivered.throughIntegration, /PRD-INT-004/);
    assert.ok(delivered.delivered.every((f) => f.manifest), 'each file carries a manifest');
    const refused = await api.post('/api/analytics/consumers/deliver', {
      consumerId: consumer.consumer.id, datasets: ['Customers for masking'], mode: 'api',
    });
    assert.equal(refused.ok, false);
    assert.deepEqual(refused.notAuthorised, ['Customers for masking']);
    assert.deepEqual(refused.delivered, []);
    const trail = await auditTrailAsync({ entity: 'ReportConsumer', entityId: consumer.consumer.id });
    assert.ok(trail.some((e) => e.event === 'AUD-RPT-008'), 'each delivery is logged as AUD-RPT-008');
  });

  test('AC-RPT-004-05-01', async () => {
    // "an analyst saves a query in the BI platform, when they share it and others comment, then
    //  the query keeps a version history and the comments are stored with it"
    const first = await api.post('/api/analytics/self-service/saved-query', {
      name: 'Monthly orders', sql: 'select count(*) from vw_Orders', sharedWith: ['Analyst group'],
    });
    assert.equal(first.ok, true, JSON.stringify(first).slice(0, 200));
    assert.equal(first.versions, 1);
    const second = await api.post('/api/analytics/self-service/saved-query', {
      name: 'Monthly orders', sql: 'select count(*) from vw_Orders where total > 0',
    });
    assert.equal(second.versions, 2, 'a version history');
    const commented = await api.post('/api/analytics/self-service/saved-query/comment', {
      query: 'Monthly orders', text: 'should this exclude cancelled orders?',
    }, SESSIONS.finance);
    assert.equal(commented.ok, true, JSON.stringify(commented).slice(0, 200));
    assert.equal(commented.comments, 1, 'and the comments are stored with it');
    assert.equal(commented.versions, 2);
    assert.equal(commented.storedWithTheQuery, true);
  });
});

/* ====================================================== PRD-RPT-008 ==================== */

describe('PRD-RPT-008 external BI connectivity', () => {
  test('AC-RPT-008-01-01', async () => {
    // "the official nopCommerce Power BI plugin is licensed and installed, when it is configured,
    //  then the reports delivered by the plugin are listed in the client's Power BI workspace and
    //  show data of the configured store; which reports the licensed plugin contains is confirmed
    //  under V-01"
    await saveSettingAsync('rpt.powerbilicensed', true, 0);
    await saveSettingAsync('rpt.powerbiworkspace', 'The client workspace', 0);
    const state = await api.get('/api/analytics/bi/power-bi');
    assert.equal(state.licensed, true);
    assert.equal(state.workspace, 'The client workspace');
    assert.equal(state.storeId, 1, 'the configured store');
    assert.equal(state.reportCountClaimedByStub, 13);
    assert.equal(state.reportsConfirmedUnder, 'V-01');
    assert.equal(state.reports, null);
    assert.equal(state.reportsNotStatedInSource, true, 'the source names none of them');
    assert.equal(state.held.label, 'Prototype default - decision PAID-STUB pending');
  });

  test('AC-RPT-008-01-02', async () => {
    // "the client uses its own BI tool on the warehouse instead, when the connection is
    //  configured, then the tool connects read-only to the warehouse views by the method the
    //  warehouse offers, per the security policy"
    const saved = await api.post('/api/analytics/bi/connections', {
      name: 'The client BI tool', kind: 'ownBiTool', method: 'odata', credential: 'a-token',
    });
    assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 220));
    assert.equal(saved.readOnly, true);
    assert.equal(saved.connection.method, 'odata');
    const jdbc = await api.post('/api/analytics/bi/connections', {
      name: 'A JDBC tool', method: 'jdbc',
    });
    assert.equal(jdbc.ok, true);
    const unsupported = await api.post('/api/analytics/bi/connections', {
      name: 'Something else', method: 'telepathy',
    });
    assert.equal(unsupported.ok, false, 'only the methods the warehouse offers');
  });

  test('AC-RPT-008-01-03', async () => {
    // "any BI connection is configured, when credentials are saved, then they are stored encrypted
    //  in the client instance, never in a configuration pack, and no connection has write rights
    //  to the shop database"
    const saved = await api.post('/api/analytics/bi/connections', {
      name: 'Credentialed tool', method: 'jdbc', credential: 'secret-value',
    });
    assert.equal(saved.credentialStoredEncrypted, true);
    assert.equal(saved.neverInAConfigurationPack, true);
    assert.equal(saved.writeAccessToShopDatabase, false);
    assert.equal(saved.connection.writeAccessToShopDatabase, false);
    // the key that holds such a credential is declared secret, so a pack is refused
    const keys = await api.get('/api/analytics/keys');
    assert.ok(keys.secretKeys.includes('analyticssettings.biconnectionsecret'));
    const { runPackValidatorsAsync } = await import('../../packages/server/src/core/pack-loader.js');
    const problems = await runPackValidatorsAsync({
      settings: { 'analyticssettings.biconnectionsecret': 'from-a-pack' },
    });
    assert.ok(problems.some((p) => p.key === 'analyticssettings.biconnectionsecret' && p.severity === 'refused'),
      JSON.stringify(problems));
  });

  test('AC-RPT-008-01-04', async () => {
    // "only the bundled Misc.PowerBI plugin is installed, when the administrator opens its
    //  configuration, then it shows a link to the paid plugin and no data connection exists"
    await saveSettingAsync('rpt.powerbilicensed', null, 0);
    const state = await api.get('/api/analytics/bi/power-bi');
    assert.equal(state.licensed, false);
    assert.equal(state.configurationPage.showsLinkToPaidPlugin, true);
    assert.equal(state.configurationPage.dataConnection, false, 'no data connection exists');
    assert.deepEqual(state.reports, []);
    assert.match(state.native, /Misc.PowerBI/);
  });

  test('AC-RPT-PERM-05', async () => {
    const refused = await api.post('/api/analytics/kpis', {
      code: 'TEST.DENIED', name: 'Denied', formula: 'count(orderId)', unit: 'orders', owner: 'RPT-002',
    }, SESSIONS.buyer);
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Analytics.Core.KpiCatalogue.CreateEditDelete');
    assert.equal(refused.nothingSaved, true);
  });

  test('AC-RPT-PERM-07', async () => {
    const refused = await api.post('/api/analytics/bi/connections', {
      name: 'Not allowed', method: 'odata',
    }, SESSIONS.buyer);
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Analytics.Core.BiConnection.CreateEditDelete');
  });
});
