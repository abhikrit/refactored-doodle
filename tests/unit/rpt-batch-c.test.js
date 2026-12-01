// PRD-RPT-006 Compliance and audit reports; PRD-RPT-007 Public transparency dashboard;
// PRD-RPT-009 Operator performance metrics; PRD-RPT-010 Operational dashboards;
// PRD-RPT-011 Commerce and marketing analytics; PRD-RPT-012 e-Government and engagement reports.
// One test per acceptance criterion, named by the AC ID.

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
});
after(() => api?.stop());

const warehouse = () => mockRegistry['Analytics.DataWarehouse'];
const now = () => new Date().toISOString();
const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
const load = (view, rows) => warehouse().loadViewAsync({ view, rows });

/* ====================================================== PRD-RPT-006 ==================== */

describe('PRD-RPT-006 compliance and audit reports', () => {
  test('AC-RPT-006-01-01', async () => {
    // "an auditor holds the permission of the SEC-004 compliance report, when they open Reports,
    //  Compliance in the RPT report menu, then the menu entry opens the SEC-004 compliance report
    //  of logins, admin actions and configuration changes; RPT builds no second report of the same
    //  content"
    const entry = await api.get(`/api/analytics/compliance?from=${day(30)}&to=${day(0)}`, SESSIONS.auditor);
    assert.equal(entry.ok, true, JSON.stringify(entry).slice(0, 250));
    assert.equal(entry.opens, 'PRD-SEC-004');
    assert.equal(entry.criterion, 'AC-SEC-004-05-01');
    assert.equal(entry.menuEntry, 'Reports, Compliance');
    assert.equal(entry.rptBuildsItsOwnReport, false, 'RPT builds no second report');
    assert.equal(entry.oneOwner, 'PRD-SEC-004');
    assert.ok(entry.report, 'and the SEC-004 report itself is what opens');
    const refused = await api.get('/api/analytics/compliance', SESSIONS.buyer);
    assert.equal(refused.denied, true, 'without the SEC-004 permission there is nothing to see');
    assert.equal(refused.permission, 'Security.Core.AuditTrail.View');
  });

  test('AC-RPT-006-01-02', async () => {
    // "the SEC-004 audit store is read through IC-SEC-01 QueryAsync and loaded to the warehouse,
    //  when a BI analyst builds a dashboard on audit data, then the warehouse holds the audit
    //  events with user, entity, time and before and after values for BI use; the compliance
    //  report itself is SEC-004"
    const loaded = await api.post('/api/analytics/compliance/load-audit', { afterSequence: 0 });
    assert.equal(loaded.ok, true, JSON.stringify(loaded).slice(0, 250));
    assert.equal(loaded.readThrough, 'IC-SEC-01 QueryAsync');
    assert.equal(loaded.view, 'AuditEvents');
    assert.deepEqual(loaded.fields, ['user', 'entity', 'time', 'before', 'after']);
    assert.ok(loaded.rows > 0, 'the events reach the warehouse');
    assert.equal(loaded.complianceReportOwner, 'PRD-SEC-004');
    const view = await warehouse().readViewAsync({ view: 'AuditEvents' });
    assert.equal(view.found, true);
    const row = view.rows[0];
    for (const field of ['user', 'entity', 'at']) {
      assert.ok(Object.prototype.hasOwnProperty.call(row, field), `the view carries ${field}`);
    }
  });

  test('AC-RPT-006-02-01', async () => {
    // "complaint tickets, risk flags, fraud referrals and privacy requests are in the warehouse,
    //  when the compliance report runs for a period, then counts, statuses and handling times are
    //  shown per category"
    await load('Tickets', [
      { status: 'Closed', openedOnUtc: day(5), closedOnUtc: day(3), category: 'Complaint' },
      { status: 'Open', openedOnUtc: day(2), category: 'Complaint' },
    ]);
    await load('RiskFlags', [{ status: 'Reviewed', openedOnUtc: day(4), closedOnUtc: day(4) }]);
    await load('FraudReferrals', [{ status: 'Referred', openedOnUtc: day(6) }]);
    const report = await api.get(`/api/analytics/compliance/counts?from=${day(30)}&to=${day(0)}`);
    assert.equal(report.ok, true, JSON.stringify(report).slice(0, 220));
    const complaints = report.rows.find((r) => r.category === 'complaints');
    assert.equal(complaints.inWarehouse, true);
    assert.equal(complaints.count, 2, 'the counts');
    assert.equal(complaints.byStatus.Closed, 1, 'the statuses');
    assert.ok(complaints.averageHandlingHours > 0, 'and the handling times');
    const privacy = report.rows.find((r) => r.category === 'privacy requests');
    assert.equal(privacy.inWarehouse, false, 'a dataset that is not loaded says so');
    assert.match(privacy.why, /not loaded into the warehouse/);
    assert.equal(privacy.count, null, 'and reports no number');
  });

  test('AC-RPT-006-02-02', async () => {
    // "a regulator format is defined, when the report is produced for that regulator, then it
    //  follows that format"
    const undefinedFormat = await api.get(`/api/analytics/compliance/counts?from=${day(30)}&to=${day(0)}&regulator=RBM`);
    assert.equal(undefinedFormat.regulatorFormat.defined, false);
    assert.match(undefinedFormat.regulatorFormat.why, /no format is defined/);
    await saveSettingAsync('rpt.regulatorformat.rbm', 'the RBM quarterly return layout', 0);
    const defined = await api.get(`/api/analytics/compliance/counts?from=${day(30)}&to=${day(0)}&regulator=RBM`);
    assert.equal(defined.regulatorFormat.defined, true);
    assert.equal(defined.regulatorFormat.format, 'the RBM quarterly return layout');
    assert.equal(defined.regulatorFormat.followed, true);
  });

  test('AC-RPT-006-03-01', async () => {
    // "staff read access to customer personal data is recorded as AUD-IAM-010 by the IAM filter
    //  and stored in the SEC-004 audit store, when the auditor runs the access report for a
    //  period, read through IC-SEC-01 QueryAsync, then who viewed which customer and order
    //  records, and when, is listed with the staff member"
    const { auditAsync } = await import('../../packages/server/src/core/audit.js');
    await auditAsync({
      event: 'AUD-IAM-010',
      area: 'IAM',
      feature: 'PRD-IAM-010',
      entity: 'Customer',
      entityId: 4242,
      actor: 'support@example.com',
      actorRole: 'Support',
      storeId: 1,
    });
    const report = await api.get(`/api/analytics/compliance/staff-access?from=${day(1)}&to=${day(0)}`);
    assert.equal(report.ok, true, JSON.stringify(report).slice(0, 220));
    assert.equal(report.event, 'AUD-IAM-010');
    assert.match(report.writtenBy, /BR-IAM-080/);
    assert.equal(report.readThrough, 'IC-SEC-01 QueryAsync');
    assert.equal(report.rptRecordsNoAccessItself, true);
    const row = report.rows.find((r) => Number(r.recordId) === 4242);
    assert.ok(row, JSON.stringify(report.rows.slice(0, 3)));
    assert.equal(row.staff, 'support@example.com', 'who viewed it');
    assert.equal(row.entity, 'Customer', 'which record');
    assert.ok(row.at, 'and when');
    const filtered = await api.get(`/api/analytics/compliance/staff-access?staff=someone.else@example.com`);
    assert.ok(!filtered.rows.some((r) => r.staff === 'support@example.com'), 'the filter works');
  });
});

/* ====================================================== PRD-RPT-007 ==================== */

describe('PRD-RPT-007 the public transparency dashboard', () => {
  test('AC-RPT-007-01-03', async () => {
    // "a metric would expose a field classed as personal data in the data dictionary, when the
    //  administrator selects it, then the selection is refused"
    await api.post('/api/analytics/datasets', {
      name: 'Public dataset',
      sourceTable: 'Customer',
      mode: 'Full',
      fields: [
        { name: 'customerCount', type: 'number', sourceColumn: 'id', dataClass: 'None' },
        { name: 'homeAddress', type: 'string', sourceColumn: 'address1', dataClass: 'Personal' },
      ],
    });
    const refused = await api.post('/api/analytics/public/metrics', {
      code: 'ADDRESSES', label: 'Where people live', fields: ['homeAddress'], aggregate: 'count',
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.refused, true);
    assert.deepEqual(refused.personalFields, ['homeAddress']);
    assert.equal(refused.nothingSaved, true);
    assert.equal(refused.rule, 'BR-RPT-040');
    const allowed = await api.post('/api/analytics/public/metrics', {
      code: 'CUSTOMERS.TOTAL', label: 'Customers', fields: ['customerCount'], aggregate: 'count',
    });
    assert.equal(allowed.ok, true, JSON.stringify(allowed).slice(0, 200));
  });

  test('AC-RPT-007-01-01', async () => {
    // "public metrics are selected and the page is published, when a visitor opens the public
    //  page, then aggregate figures are shown from the latest snapshot, refreshed on the
    //  configured schedule"
    await api.post('/api/analytics/public/metrics', {
      code: 'ORDERS.TOTAL', label: 'Orders placed', fields: [], aggregate: 'count',
    });
    const beforePublishing = await api.get('/api/analytics/public/page');
    assert.equal(beforePublishing.published, false);
    await saveSettingAsync('rpt.publicdashboardpublished', true, 0);
    await saveSettingAsync('analyticssettings.publicdashboardrefreshcron', '0 2 * * *', 0);
    const built = await api.post('/api/analytics/public/snapshot', {});
    assert.equal(built.ok, true, JSON.stringify(built).slice(0, 220));
    assert.equal(built.aggregatesOnly, true);
    assert.equal(built.refreshSchedule, '0 2 * * *');
    assert.equal(built.refreshNotConfigured, false);
    // a visitor reads it without signing in
    const page = await api.get('/api/analytics/public/page', 'a-visitor-with-no-account');
    assert.equal(page.ok, true, JSON.stringify(page).slice(0, 200));
    assert.equal(page.published, true);
    assert.equal(page.signInRequired, false);
    assert.equal(page.aggregatesOnly, true);
    assert.ok(page.figures.length > 0, 'the figures of the latest snapshot');
    assert.ok(page.builtOnUtc);
  });

  test('AC-RPT-007-01-02', async () => {
    // "a figure would come from fewer records than the minimum group size, when the snapshot is
    //  built, then the figure is suppressed and Rpt.SuppressedSmallGroup is shown in its place"
    await saveSettingAsync('analyticssettings.minimumgroupsize', 1000000, 0);
    const built = await api.post('/api/analytics/public/snapshot', {});
    assert.equal(built.minimumGroupSize, 1000000);
    const suppressed = built.snapshot.figures.find((f) => f.suppressed === true);
    assert.ok(suppressed, JSON.stringify(built.snapshot.figures));
    assert.equal(suppressed.value, null, 'the figure is not shown');
    assert.equal(suppressed.messageKey, 'Rpt.SuppressedSmallGroup');
    assert.equal(suppressed.message, 'Not shown: too few records to publish safely.');
    await saveSettingAsync('analyticssettings.minimumgroupsize', 1, 0);
    const again = await api.post('/api/analytics/public/snapshot', {});
    assert.ok(again.snapshot.figures.some((f) => f.suppressed === false && f.value !== null),
      'a group above the minimum is shown');
    // the minimum itself has no default in the source
    await saveSettingAsync('analyticssettings.minimumgroupsize', null, 0);
    const unset = await api.post('/api/analytics/public/snapshot', {});
    assert.equal(unset.minimumNotConfigured, true);
    await saveSettingAsync('analyticssettings.minimumgroupsize', 1, 0);
  });
});

/* ====================================================== PRD-RPT-009 ==================== */

describe('PRD-RPT-009 operator performance metrics', () => {
  // section 4: Analytics.Core.OperatorMetrics.View is OperationsManager's and SupportManager's,
  // not an administrator's, so the test signs in as a manager of that kind
  let manager;
  before(async () => {
    await repository('PermissionRecordCustomerRoleMapping').insertAsync({
      systemName: 'Analytics.Core.OperatorMetrics.View', roleSystemName: 'OperationsManager',
    });
    manager = await repository('Customer').insertAsync({
      email: 'operations.manager@example.com', roles: ['OperationsManager'], storeId: 1,
    });
    await repository('WorkQueueItem').insertAsync({
      queue: 'Catalogue approvals', assignedTo: 'operations@example.com', status: 'Done', department: 'Operations', createdOnUtc: now(), storeId: 1,
    });
    await repository('WorkQueueItem').insertAsync({
      queue: 'Catalogue approvals', assignedTo: 'operations@example.com', status: 'Open', department: 'Operations', exception: true, createdOnUtc: now(), storeId: 1,
    });
    await repository('Ticket').insertAsync({
      number: 'T-OPS-1', assignedAgent: 'support@example.com', status: 'Closed', department: 'Support', reopened: true, createdOnUtc: now(), storeId: 1,
    });
    await repository('ReturnRequest').insertAsync({
      assignedTo: 'support@example.com', status: 'Closed', disputed: true, createdOnUtc: now(), storeId: 1,
    });
    await repository('SlaTimer').insertAsync({ assignedTo: 'support@example.com', status: 'Met', storeId: 1 });
    await repository('SlaTimer').insertAsync({ assignedTo: 'support@example.com', status: 'Breached', storeId: 1 });
  });

  test('AC-RPT-009-01-01', async () => {
    // "work-queue items, tickets, returns and cases record their assignee, when the manager opens
    //  operator metrics for a period, then items handled per operator and per team are shown"
    const { operatorMetricsAsync } = await import('../../packages/server/src/plugins/product-rpt/services/dashboards.js');
    const metrics = await operatorMetricsAsync({ customer: manager, storeId: 1 });
    assert.equal(metrics.ok, true, JSON.stringify(metrics).slice(0, 220));
    const ops = metrics.rows.find((r) => r.operator === 'operations@example.com');
    const support = metrics.rows.find((r) => r.operator === 'support@example.com');
    assert.ok(ops, JSON.stringify(metrics.rows.map((r) => r.operator)));
    assert.equal(ops.handled, 2, 'items handled per operator');
    assert.equal(support.handled, 2, 'from the ticket and the return');
    assert.ok(support.kinds.ticket >= 1, 'counted by kind');
    assert.ok(support.kinds.return >= 1);
    assert.ok(metrics.byTeam.some((t) => t.team === 'Operations' && t.handled >= 2), 'and per team');
  });

  test('AC-RPT-009-01-02', async () => {
    // "SLA timers exist for the operator's items, when the metrics are shown, then the share of
    //  timers Met and Breached per operator is shown"
    const { operatorMetricsAsync } = await import('../../packages/server/src/plugins/product-rpt/services/dashboards.js');
    const metrics = await operatorMetricsAsync({ customer: manager, storeId: 1 });
    const support = metrics.rows.find((r) => r.operator === 'support@example.com');
    assert.equal(support.timers.met, 1);
    assert.equal(support.timers.breached, 1);
    assert.equal(support.slaMetShare, 0.5, 'the share met');
    assert.equal(support.slaBreachedShare, 0.5, 'and breached');
  });

  test('AC-RPT-009-01-03', async () => {
    // "the rework and dispute-rate definitions are configured, when the metrics are shown, then
    //  rework rate and dispute rate per operator are shown by those definitions"
    await saveSettingAsync('analyticssettings.reworkdefinition', null, 0);
    await saveSettingAsync('analyticssettings.disputedefinition', null, 0);
    const { operatorMetricsAsync } = await import('../../packages/server/src/plugins/product-rpt/services/dashboards.js');
    const without = await operatorMetricsAsync({ customer: manager, storeId: 1 });
    const unset = without.rows.find((r) => r.operator === 'support@example.com');
    assert.equal(unset.reworkRate, null, 'no definition, so no rate is claimed');
    assert.equal(unset.disputeRate, null);
    assert.equal(without.definitionsNotStatedInSource, true);
    await saveSettingAsync('analyticssettings.reworkdefinition', 'an item reopened after it was closed', 0);
    await saveSettingAsync('analyticssettings.disputedefinition', 'an item the customer escalated', 0);
    const withDefinitions = await operatorMetricsAsync({ customer: manager, storeId: 1 });
    const support = withDefinitions.rows.find((r) => r.operator === 'support@example.com');
    assert.equal(support.reworkRate, 0.5, 'one of the two was reworked');
    assert.equal(support.disputeRate, 0.5);
    assert.equal(withDefinitions.reworkDefinition, 'an item reopened after it was closed');
  });

  test('AC-RPT-009-01-04', async () => {
    // "a user has Analytics.Core.OperatorMetrics.ViewOwn only, when they open operator metrics,
    //  then they see their own figures only"
    const own = await api.get('/api/analytics/operator-metrics', SESSIONS.support);
    assert.equal(own.ok, true, JSON.stringify(own).slice(0, 220));
    assert.equal(own.ownFiguresOnly, true);
    assert.equal(own.operator, 'support@example.com');
    assert.ok(own.rows.every((r) => r.operator === 'support@example.com'), JSON.stringify(own.rows.map((r) => r.operator)));
    const { operatorMetricsAsync } = await import('../../packages/server/src/plugins/product-rpt/services/dashboards.js');
    const all = await operatorMetricsAsync({ customer: manager, storeId: 1 });
    assert.equal(all.ownFiguresOnly, false, 'a manager sees everyone');
    assert.ok(all.rows.length >= 2);
  });

  test('AC-RPT-PERM-08', async () => {
    const refused = await api.get('/api/analytics/operator-metrics', SESSIONS.buyer);
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Analytics.Core.OperatorMetrics.View');
    assert.deepEqual(refused.rows, []);
    assert.equal(refused.noDataShown, true);
  });

  test('AC-RPT-PERM-09', async () => {
    const { authorizeAsync } = await import('../../packages/server/src/core/permissions.js');
    const support = await api.actorAsync(SESSIONS.support);
    const buyer = await api.actorAsync(SESSIONS.buyer);
    assert.equal(await authorizeAsync('Analytics.Core.OperatorMetrics.ViewOwn', support), true);
    assert.equal(await authorizeAsync('Analytics.Core.OperatorMetrics.ViewOwn', buyer), false);
  });

  test('AC-RPT-PERM-10', async () => {
    const refused = await api.post('/api/analytics/public/metrics', {
      code: 'NOPE', label: 'Not allowed', fields: [],
    }, SESSIONS.buyer);
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Analytics.Core.PublicDashboard.CreateEditDelete');
  });

  test('AC-RPT-PERM-06', async () => {
    const refused = await api.post('/api/analytics/ad-spend', {
      fileName: 'spend.csv', content: 'date,source,campaign,channel,amount,currency\n',
    }, SESSIONS.buyer);
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Analytics.Core.AdSpend.CreateEditDelete');
  });
});

/* ====================================================== PRD-RPT-010 ==================== */

describe('PRD-RPT-010 operational dashboards', () => {
  test('AC-RPT-010-01-01', async () => {
    // "shipment and tracking data are in the warehouse, when the logistics report runs for a
    //  period, then on-time delivery rate, delivery success rate and average transit time are
    //  shown by outlet, hub, user and service, using the KPI catalogue definitions shared with
    //  LOG-018"
    await api.post('/api/analytics/kpis/load-logistics', {});
    const drafts = await api.get('/api/analytics/kpis?owner=LOG-018');
    for (const draft of drafts) {
      // eslint-disable-next-line no-await-in-loop
      await api.post('/api/analytics/kpis/activate', { kpiId: draft.id });
    }
    await load('Shipment', [{ onTime: true }, { onTime: false }]);
    const report = await api.get(`/api/analytics/dashboards/logistics?from=${day(7)}&to=${day(0)}`);
    assert.equal(report.ok, true, JSON.stringify(report).slice(0, 220));
    assert.deepEqual(report.dimensions, ['outlet', 'hub', 'user', 'service']);
    assert.equal(report.definitionsSharedWith, 'PRD-LOG-018');
    const codes = report.figures.map((f) => f.code);
    assert.ok(codes.includes('LOG.OnTimeRate'));
    assert.ok(codes.includes('LOG.DeliverySuccessRate'));
    assert.ok(codes.includes('LOG.AverageTransitTime'));
    assert.ok(report.figures.every((f) => f.shown === true), JSON.stringify(report.figures));
    assert.ok(report.figures.every((f) => f.definition.formula), 'each by its catalogue definition');
  });

  test('AC-RPT-010-02-01', async () => {
    // "PAY transactions, refunds and reconciliation lines are in the warehouse, when the payments
    //  report runs, then payment success rate, method mix, reconciliation exceptions by class and
    //  refunds by status are shown per payment method"
    await load('PaymentTransaction', [
      { paymentMethodSystemName: 'Payments.Mpesa', status: 'Successful', amount: 500 },
      { paymentMethodSystemName: 'Payments.Mpesa', status: 'Failed', amount: 0 },
      { paymentMethodSystemName: 'Payments.CashOnDelivery', status: 'Successful', amount: 200 },
    ]);
    await load('Refund', [{ status: 'Completed' }, { status: 'Pending' }]);
    await load('ReconciliationLine', [{ exceptionClass: 'missing at the provider' }]);
    const report = await api.get(`/api/analytics/dashboards/payments?from=${day(7)}&to=${day(0)}`);
    assert.equal(report.shown, true, JSON.stringify(report).slice(0, 220));
    const mpesa = report.rows.find((r) => r.method === 'Payments.Mpesa');
    assert.equal(mpesa.attempts, 2);
    assert.equal(mpesa.successful, 1);
    assert.equal(mpesa.successRate, 0.5, 'the payment success rate');
    assert.equal(mpesa.amount, 500);
    assert.ok(report.methodMix.some((m) => m.method === 'Payments.CashOnDelivery'), 'the method mix');
    assert.equal(report.refundsByStatus.Completed, 1, 'refunds by status');
    assert.equal(report.reconciliationExceptionsByClass['missing at the provider'], 1,
      'and reconciliation exceptions by class');
  });

  test('AC-RPT-010-03-01', async () => {
    // "seller orders, cancellations, returns and seller ratings are in the warehouse, when the
    //  seller report runs, then fulfilment SLA adherence, cancellations, returns rate and ratings
    //  are shown per seller and can be exported to Excel or CSV"
    await load('SellerOrderSplit', [
      { vendorId: 201, fulfilledWithinSla: true },
      { vendorId: 201, fulfilledWithinSla: false, cancelled: true },
      { vendorId: 202, fulfilledWithinSla: true },
    ]);
    await load('ReturnRequest', [{ vendorId: 201 }]);
    await load('SellerRating', [{ vendorId: 201, rating: 4 }, { vendorId: 201, rating: 5 }]);
    const report = await api.get(`/api/analytics/dashboards/sellers?from=${day(7)}&to=${day(0)}`);
    assert.equal(report.shown, true, JSON.stringify(report).slice(0, 220));
    const seller = report.rows.find((r) => r.vendorId === 201);
    assert.equal(seller.orders, 2);
    assert.equal(seller.cancellations, 1);
    assert.equal(seller.returnsRate, 0.5, 'the returns rate');
    assert.equal(seller.slaAdherence, 0.5, 'the SLA adherence');
    assert.equal(seller.averageRating, 4.5, 'and the ratings');
    assert.deepEqual(report.exports, ['xlsx', 'csv']);
  });

  test('AC-RPT-010-04-01', async () => {
    // "risk flags and fraud referrals are in the warehouse, when the fraud report runs, then
    //  flagged transactions, triggers per rule and referral outcomes are shown for the period"
    await load('RiskFlags', [
      { rule: 'velocity', status: 'Reviewed' },
      { rule: 'velocity', status: 'Reviewed' },
      { rule: 'new device', status: 'Open' },
    ]);
    await load('FraudReferrals', [{ outcome: 'confirmed' }, { outcome: 'dismissed' }]);
    const report = await api.get(`/api/analytics/dashboards/fraud?from=${day(7)}&to=${day(0)}`);
    assert.equal(report.shown, true, JSON.stringify(report).slice(0, 220));
    assert.equal(report.flaggedTransactions, 3);
    assert.equal(report.triggersPerRule.velocity, 2, 'triggers per rule');
    assert.equal(report.referralOutcomes.confirmed, 1, 'and referral outcomes');
  });

  test('AC-RPT-010-05-01', async () => {
    // "queue, ticket, case and timer data are in the warehouse, when the operations dashboard
    //  refreshes, then open case-load, throughput, exception rate and SLA compliance per queue,
    //  the complaint backlog, average post-resolution rating and, where the schemes pack is
    //  active, scheme review queues are shown; ticket, timer and rating data are read from the
    //  warehouse views, never from the plugin tables"
    await load('WorkQueueItem', [
      { queue: 'Approvals', status: 'Open' },
      { queue: 'Approvals', status: 'Done' },
      { queue: 'Approvals', status: 'Open', exception: true },
    ]);
    await load('Tickets', [
      { category: 'Complaint', status: 'Open' },
      { category: 'Complaint', status: 'Closed' },
    ]);
    await load('SlaTimer', [{ status: 'Met' }, { status: 'Met' }, { status: 'Breached' }]);
    await load('PostResolutionRating', [{ rating: 4 }, { rating: 2 }]);
    await saveSettingAsync('analyticssettings.operationsrefreshseconds', 60, 0);
    const board = await api.get(`/api/analytics/dashboards/operations?from=${day(7)}&to=${day(0)}`);
    assert.equal(board.ok, true, JSON.stringify(board).slice(0, 250));
    assert.equal(board.refreshSeconds, 60);
    assert.equal(board.caseLoad, 3, 'two open queue items and one open ticket');
    assert.equal(board.throughput, 1, 'one done');
    assert.ok(board.exceptionRate > 0, 'the exception rate');
    assert.equal(board.slaCompliance, 0.667, 'the SLA compliance');
    assert.equal(board.complaintBacklog, 1, 'the complaint backlog');
    assert.equal(board.averagePostResolutionRating, 3, 'the average rating');
    assert.equal(board.readFromWarehouseViews, true);
    assert.equal(board.neverFromPluginTables, true);
    assert.equal(board.schemesPackActive, false, 'the schemes view is not loaded');
    await load('SchemeReviewQueue', [{ scheme: 'A scheme', open: 2 }]);
    const withSchemes = await api.get(`/api/analytics/dashboards/operations?from=${day(7)}&to=${day(0)}`);
    assert.equal(withSchemes.schemesPackActive, true);
    assert.equal(withSchemes.schemeReviewQueues, 1);
    // the refresh interval has no default in the source
    await saveSettingAsync('analyticssettings.operationsrefreshseconds', null, 0);
    const unset = await api.get(`/api/analytics/dashboards/operations?from=${day(7)}&to=${day(0)}`);
    assert.equal(unset.refreshNotConfigured, true);
  });
});

/* ====================================================== PRD-RPT-011 ==================== */

describe('PRD-RPT-011 commerce and marketing analytics', () => {
  const CSV = [
    'date,source,campaign,channel,amount,currency',
    `${day(3)},Google,Spring,search,1000,MWK`,
    `${day(2)},Google,Spring,search,500,MWK`,
  ].join('\n');

  test('AC-RPT-011-02-01', async () => {
    // "a user with Analytics.Core.AdSpend.CreateEditDelete uploads a spend file in the IC-RPT-02
    //  layout and the file passes the ADM-008 upload policy for the data imports context, then
    //  each row is validated; invalid rows are listed with Rpt.AdSpendRowRejected"
    await repository('Currency').insertAsync({ currencyCode: 'MWK', name: 'Malawi kwacha', storeId: 1 });
    const context = await api.get('/api/analytics/ad-spend/upload-context');
    assert.equal(context.ok, true, JSON.stringify(context).slice(0, 220));
    assert.equal(context.rptRegistersNoContextOfItsOwn, true, 'ADM-008 owns the context');
    assert.equal(context.rule, 'SINGLE-FILTER');
    const loaded = await api.post('/api/analytics/ad-spend', { fileName: 'spend.csv', content: CSV });
    assert.equal(loaded.ok, true, JSON.stringify(loaded).slice(0, 250));
    assert.equal(loaded.status, 'Loaded');
    assert.equal(loaded.loaded, 2);
    assert.equal(loaded.uploadCheckedBy, 'PRD-ADM-008');
    assert.equal(loaded.contract, 'IC-RPT-02');
    assert.deepEqual(loaded.layout, ['date', 'source', 'campaign', 'channel', 'amount', 'currency']);
    // the invalid rows the AC names: a bad date, a negative amount, an unknown currency
    const bad = [
      'date,source,campaign,channel,amount,currency',
      'not-a-date,Google,Spring,search,100,MWK',
      `${day(1)},Google,Spring,search,-50,MWK`,
      `${day(1)},Google,Spring,search,100,XYZ`,
      `${day(1)},Google,Spring,search,100,MWK`,
    ].join('\n');
    const mixed = await api.post('/api/analytics/ad-spend', { fileName: 'mixed.csv', content: bad });
    assert.equal(mixed.ok, true, JSON.stringify(mixed).slice(0, 250));
    assert.equal(mixed.loaded, 1, 'the one good row is loaded');
    assert.equal(mixed.rejected.length, 3);
    assert.ok(mixed.rejected.every((r) => r.messageKey === 'Rpt.AdSpendRowRejected'));
    assert.equal(mixed.rejected[0].message, 'This row was not loaded. See the reason shown.');
    assert.ok(mixed.rejected.some((r) => r.reasons.includes('the date is not a date')));
    assert.ok(mixed.rejected.some((r) => r.reasons.includes('the amount is negative')));
    assert.ok(mixed.rejected.some((r) => r.reasons.some((x) => /not a currency/.test(x))));
    // a file with no valid row at all is Rejected
    const allBad = ['date,source,campaign,channel,amount,currency', 'x,,,,,'].join('\n');
    const rejected = await api.post('/api/analytics/ad-spend', { fileName: 'all-bad.csv', content: allBad });
    assert.equal(rejected.status, 'Rejected');
    assert.equal(rejected.loaded, 0);
    assert.equal(rejected.stateModel, 'SM-RPT-02');
  });

  test('AC-RPT-011-02-02', async () => {
    // "spend for the same source and date range was loaded before, when a new file for that scope
    //  is loaded, then the earlier rows are replaced, so spend is never counted twice"
    const first = await api.post('/api/analytics/ad-spend', {
      fileName: 'again-1.csv',
      content: ['date,source,campaign,channel,amount,currency', `${day(10)},Meta,Winter,social,800,MWK`].join('\n'),
    });
    assert.equal(first.loaded, 1);
    const before = await api.get('/api/analytics/ad-spend?source=Meta');
    assert.equal(before.length, 1);
    const second = await api.post('/api/analytics/ad-spend', {
      fileName: 'again-2.csv',
      content: ['date,source,campaign,channel,amount,currency', `${day(10)},Meta,Winter,social,950,MWK`].join('\n'),
    });
    assert.equal(second.ok, true, JSON.stringify(second).slice(0, 220));
    assert.equal(second.replacedEarlierRows, 1, 'the earlier rows are replaced');
    assert.equal(second.neverCountedTwice, true);
    assert.equal(second.rule, 'BR-RPT-050');
    const after = await api.get('/api/analytics/ad-spend?source=Meta');
    assert.equal(after.length, 1, 'only the new row counts');
    assert.equal(after[0].amount, 950);
    const withReplaced = await api.get('/api/analytics/ad-spend?source=Meta&includeReplaced=true');
    assert.equal(withReplaced.length, 2, 'and the replaced row is kept for the record');
    const imports = await api.get('/api/analytics/ad-spend/imports');
    assert.ok(imports.some((i) => i.status === 'Replaced'), 'the earlier import is Replaced');
  });

  test('AC-RPT-011-01-01', async () => {
    // "orders, refunds, return fees and imported spend are in the warehouse, when the cost
    //  dashboard runs for a period, then product cost, shipping charged, returns, discounts,
    //  advertising spend and taxes are shown"
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const product = await repository('Product').insertAsync({
      name: 'Cost product', sku: 'COST-1', price: 300, published: true, storeId: 1,
    });
    const order = await repository('Order').insertAsync({
      customerId: buyer.id,
      orderNumber: 'COST-1',
      orderStatus: 'Complete',
      paymentStatus: 'Paid',
      total: 300,
      subtotal: 300,
      orderTax: 48,
      orderShippingInclTax: 50,
      orderDiscount: 20,
      orderSubTotalDiscountInclTax: 10,
      customerCurrencyCode: 'MWK',
      currencyRate: 1,
      createdOnUtc: new Date().toISOString(),
      storeId: 1,
    });
    await repository('OrderItem').insertAsync({
      orderId: order.id, productId: product.id, quantity: 2, unitPrice: 150, subtotal: 300, originalProductCost: 100, storeId: 1,
    });
    await repository('Refund').insertAsync({ orderId: order.id, amount: 30, createdOnUtc: new Date().toISOString(), storeId: 1 });
    const board = await api.get(`/api/analytics/dashboards/cost?from=${day(1)}&to=${day(0)}`);
    assert.equal(board.ok, true, JSON.stringify(board).slice(0, 250));
    assert.equal(board.figures.productCost, 200, 'OriginalProductCost x quantity');
    assert.equal(board.figures.shippingCharged, 50, 'OrderShippingInclTax');
    assert.equal(board.figures.discounts, 30, 'OrderDiscount and OrderSubTotalDiscountInclTax');
    assert.equal(board.figures.taxes, 48, 'OrderTax');
    assert.ok(board.figures.returns >= 30, 'the refunded amounts and the return fees');
    assert.ok(board.figures.advertisingSpend > 0, 'and the imported spend');
    assert.match(board.sources.productCost, /OriginalProductCost/);
  });

  test('AC-RPT-011-01-02', async () => {
    // "orders were placed in several customer currencies, when a cost or sales figure is shown,
    //  then amounts are in the primary store currency as nopCommerce stores them, labelled with
    //  that currency; customer-currency totals are also offered"
    const buyer = await api.actorAsync(SESSIONS.buyer);
    await repository('Order').insertAsync({
      customerId: buyer.id,
      orderNumber: 'CURRENCY-1',
      orderStatus: 'Complete',
      paymentStatus: 'Paid',
      total: 1000,
      subtotal: 1000,
      customerCurrencyCode: 'USD',
      currencyRate: 0.0006,
      createdOnUtc: new Date().toISOString(),
      storeId: 1,
    });
    const mwk = await repository('Currency').getOneAsync((c) => c.currencyCode === 'MWK')
      ?? await repository('Currency').insertAsync({ currencyCode: 'MWK', name: 'Malawi kwacha', storeId: 1 });
    await saveSettingAsync('currencysettings.primarystorecurrencyid', mwk.id, 0);
    const board = await api.get(`/api/analytics/dashboards/cost?from=${day(1)}&to=${day(0)}`);
    assert.equal(board.currency, 'MWK', 'the primary store currency is named');
    assert.equal(board.currencyLabelled, true);
    assert.equal(board.rule, 'BR-RPT-011');
    const usd = board.customerCurrencyTotals.find((r) => r.currency === 'USD');
    assert.ok(usd, JSON.stringify(board.customerCurrencyTotals));
    assert.ok(usd.total > 0, 'the customer-currency total is offered as well');
  });

  test('AC-RPT-011-03-01', async () => {
    // "customer data is in the warehouse, when the demographics dashboard runs, then customers and
    //  sales are shown by gender and age band (only where the native settings collect them),
    //  location, customer role and MKT-011 attributes; behaviour shows orders per customer, repeat
    //  rate, average order value and categories bought, plus GA4 behaviour where connected"
    await saveSettingAsync('customersettings.genderenabled', false, 0);
    await saveSettingAsync('customersettings.dateofbirthenabled', false, 0);
    const without = await api.get(`/api/analytics/dashboards/demographics?from=${day(30)}&to=${day(0)}`);
    assert.equal(without.genderCollected, false);
    assert.equal(without.byGender, null, 'not shown where the setting does not collect it');
    assert.equal(without.byAgeBand, null);
    await saveSettingAsync('customersettings.genderenabled', true, 0);
    await saveSettingAsync('customersettings.dateofbirthenabled', true, 0);
    await repository('Customer').insertAsync({
      email: 'demographic@example.com', gender: 'F', dateOfBirth: '1990-05-05', roles: ['Registered'], createdOnUtc: new Date().toISOString(), storeId: 1,
    });
    const board = await api.get(`/api/analytics/dashboards/demographics?from=${day(30)}&to=${day(0)}`);
    assert.equal(board.genderCollected, true);
    assert.ok(board.byGender.length > 0, 'by gender');
    assert.ok(board.byAgeBand.length > 0, 'by age band');
    assert.ok(board.byCustomerRole.some((r) => r.role === 'Registered'), 'by customer role');
    assert.ok(board.behaviour.ordersPerCustomer !== null, 'orders per customer');
    assert.ok(board.behaviour.repeatRate !== null, 'the repeat rate');
    assert.ok(board.behaviour.averageOrderValue !== null, 'and the average order value');
    assert.equal(board.attributesFrom, 'PRD-MKT-011');
    assert.equal(board.googleAnalytics.connected, false, 'GA4 behaviour is not loaded');
    await load('GoogleAnalytics4Behaviour', [{ sessions: 10 }]);
    const withGa = await api.get(`/api/analytics/dashboards/demographics?from=${day(30)}&to=${day(0)}`);
    assert.equal(withGa.googleAnalytics.connected, true);
  });

  test('AC-RPT-011-04-01', async () => {
    // "cart items are extracted, when the abandoned-cart dashboard runs, then carts idle longer
    //  than the RPT abandoned-cart idle time are counted"
    await saveSettingAsync('analyticssettings.abandonedcartidleminutes', null, 0);
    const unset = await api.get('/api/analytics/dashboards/abandoned-carts');
    assert.equal(unset.shown, false);
    assert.equal(unset.notConfigured, true);
    assert.equal(unset.setting, 'analyticssettings.abandonedcartidleminutes');
    await saveSettingAsync('analyticssettings.abandonedcartidleminutes', 60, 0);
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const product = await repository('Product').insertAsync({
      name: 'Abandoned product', sku: 'ABAND-1', price: 200, published: true, storeId: 1,
    });
    await repository('ShoppingCartItem').insertAsync({
      customerId: buyer.id,
      productId: product.id,
      quantity: 1,
      cartType: 1,
      unitPrice: 200,
      createdOnUtc: new Date(Date.now() - 5 * 3600000).toISOString(),
      updatedOnUtc: new Date(Date.now() - 5 * 3600000).toISOString(),
      storeId: 1,
    });
    await repository('Customer').updateAsync({
      ...await repository('Customer').getByIdAsync(buyer.id), lastAbandonedCartFollowUpNumber: 2,
    });
    const board = await api.get('/api/analytics/dashboards/abandoned-carts');
    assert.equal(board.shown, true, JSON.stringify(board).slice(0, 220));
    assert.equal(board.idleMinutes, 60);
    assert.ok(board.carts >= 1, 'the idle cart is counted');
    assert.ok(board.value >= 200, 'with its value');
    assert.ok(board.reminderStepsReached.some((r) => r.step === 2), 'and the reminder step reached');
    assert.equal(board.remindersOwner, 'PRD-MKT-012');
    assert.ok(board.nativeFields.includes('Customer.LastAbandonedCartFollowUpNumber'));
  });

  test('AC-RPT-011-05-01', async () => {
    // "discount usage, newsletter campaigns, campaign tags and imported spend are in the
    //  warehouse, when the campaign dashboard runs, then orders and revenue per discount or
    //  coupon, newsletter campaigns sent, campaign traffic and conversions from GA4 where
    //  connected, and cost per order are shown"
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const order = await repository('Order').insertAsync({
      customerId: buyer.id, orderNumber: 'CAMPAIGN-1', orderStatus: 'Complete', paymentStatus: 'Paid', total: 600, subtotal: 600, createdOnUtc: new Date().toISOString(), storeId: 1,
    });
    await repository('DiscountUsageHistory').insertAsync({
      discountId: 77, orderId: order.id, createdOnUtc: new Date().toISOString(), storeId: 1,
    });
    await repository('Campaign').insertAsync({
      name: 'A newsletter', sentOnUtc: new Date().toISOString(), storeId: 1,
    });
    const board = await api.get(`/api/analytics/dashboards/campaigns?from=${day(1)}&to=${day(0)}`);
    assert.equal(board.ok, true, JSON.stringify(board).slice(0, 220));
    const discount = board.perDiscount.find((d) => Number(d.discountId) === 77);
    assert.ok(discount, JSON.stringify(board.perDiscount));
    assert.equal(discount.orders, 1, 'orders per discount');
    assert.equal(discount.revenue, 600, 'and the revenue');
    assert.ok(board.newsletterCampaignsSent >= 1, 'newsletter campaigns sent');
    assert.equal(board.googleAnalytics.utmTagsOwner, 'PRD-MKT-010');
    await load('GoogleAnalytics4Campaigns', [{ campaign: 'Spring', conversions: 3 }]);
    const withGa = await api.get(`/api/analytics/dashboards/campaigns?from=${day(1)}&to=${day(0)}`);
    assert.equal(withGa.googleAnalytics.connected, true, 'campaign traffic where GA4 is connected');
    assert.ok(withGa.costPerOrder !== null, 'and the cost per order from the imported spend');
  });

  test('AC-RPT-011-06-01', async () => {
    // "address, outlet, role, MKT-011 attributes and seller attributes are in the warehouse, when
    //  the segmentation report runs, then buyers and sales are shown by district or outlet, buyer
    //  type, age band, gender, rural or urban location and seller type"
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const address = await repository('Address').insertAsync({
      address1: 'A road', city: 'Blantyre', county: 'Blantyre district', storeId: 1,
    });
    await repository('Order').insertAsync({
      customerId: buyer.id,
      orderNumber: 'SEGMENT-1',
      orderStatus: 'Complete',
      paymentStatus: 'Paid',
      total: 400,
      subtotal: 400,
      shippingAddressId: address.id,
      pickupPointName: 'Blantyre counter',
      createdOnUtc: new Date().toISOString(),
      storeId: 1,
    });
    const report = await api.get(`/api/analytics/dashboards/segmentation?from=${day(1)}&to=${day(0)}`);
    assert.equal(report.ok, true, JSON.stringify(report).slice(0, 220));
    const district = report.byDistrict.find((r) => r.district === 'Blantyre district');
    assert.ok(district, JSON.stringify(report.byDistrict));
    assert.ok(district.buyers >= 1, 'buyers by district');
    assert.ok(district.sales >= 400, 'and sales');
    assert.ok(report.byOutlet.some((r) => r.outlet === 'Blantyre counter'), 'and by outlet');
    for (const dimension of ['buyer type', 'age band', 'gender', 'rural or urban', 'seller type']) {
      assert.ok(report.dimensions.includes(dimension), `${dimension} is a dimension`);
    }
  });

  test('AC-RPT-011-07-01', async () => {
    // "at least two years of data are loaded, when the trend view runs, then time series with
    //  year-over-year comparison and moving averages are shown; cohorts by sign-up month and
    //  first-order month are shown"
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const lastYear = new Date(Date.now() - 400 * 86400000).toISOString();
    await repository('Order').insertAsync({
      customerId: buyer.id, orderNumber: 'TREND-OLD', orderStatus: 'Complete', paymentStatus: 'Paid', total: 100, subtotal: 100, createdOnUtc: lastYear, storeId: 1,
    });
    const report = await api.get(`/api/analytics/dashboards/trends?from=${day(430)}&to=${day(0)}`);
    assert.equal(report.ok, true, JSON.stringify(report).slice(0, 220));
    // the periods come from the PLT-012 fiscal calendar where the client configured one, and from
    // the calendar otherwise (BR-RPT-012), so the series is as long as that calendar makes it
    assert.ok(report.series.length >= 2, `a time series over the period: ${JSON.stringify(report.series.map((p) => p.label))}`);
    assert.ok(report.series.every((p) => Object.prototype.hasOwnProperty.call(p, 'yearOverYear')),
      'each point carries its year-over-year comparison');
    assert.ok(report.movingAverage.length === report.series.length, 'and a moving average');
    assert.ok(report.signUpCohorts.length > 0, 'cohorts by sign-up month');
    assert.ok(report.firstOrderCohorts.length > 0, 'and by first-order month');
    assert.equal(report.atLeastTwoYearsOfData, true);
  });
});

/* ====================================================== PRD-RPT-012 ==================== */

describe('PRD-RPT-012 e-Government and engagement reports', () => {
  test('AC-RPT-012-01-01', async () => {
    // "EGV ServiceApplication records and RemittanceLine records are in the warehouse, when the
    //  report runs for a period, then applications, fees collected and remitted, and fulfilment
    //  status are shown by agency and service type"
    const notLoaded = await api.get(`/api/analytics/dashboards/egov?from=${day(30)}&to=${day(0)}`);
    assert.equal(notLoaded.shown, false, 'nothing is claimed before the datasets are loaded');
    assert.equal(notLoaded.held.label, 'Prototype default - decision FG-06 pending');
    await load('ServiceApplication', [
      { agencyId: 205, serviceType: 'Birth certificate', feeAmount: 5000, status: 'Issued' },
      { agencyId: 205, serviceType: 'Birth certificate', feeAmount: 5000, status: 'UnderReview' },
      { agencyId: 206, serviceType: 'Driving licence', feeAmount: 12000, status: 'Issued' },
    ]);
    await load('RemittanceLine', [{ agencyId: 205, amount: 9000 }]);
    const report = await api.get(`/api/analytics/dashboards/egov?from=${day(30)}&to=${day(0)}`);
    assert.equal(report.shown, true, JSON.stringify(report).slice(0, 250));
    const birth = report.rows.find((r) => r.serviceType === 'Birth certificate');
    assert.ok(birth, JSON.stringify(report.rows));
    assert.equal(birth.agencyId, 205, 'by agency');
    assert.equal(birth.applications, 2, 'the applications');
    assert.equal(birth.feesCollected, 10000, 'the fees collected');
    assert.equal(birth.feesRemitted, 9000, 'and remitted');
    assert.equal(birth.byStatus.Issued, 1, 'with the fulfilment status');
    assert.deepEqual(report.dataFrom, ['PRD-EGV-002 ServiceApplication', 'PRD-EGV-005 RemittanceLine']);
  });

  test('AC-RPT-012-02-01', async () => {
    // "a community engagement data source is named, when its data is loaded to the warehouse, then
    //  it is joined by district and period into the adoption dashboards"
    const unnamed = await api.get(`/api/analytics/dashboards/engagement?from=${day(30)}&to=${day(0)}`);
    assert.equal(unnamed.shown, false);
    assert.equal(unnamed.sourceNamed, false);
    assert.match(unnamed.why, /no community engagement data source is named/);
    await saveSettingAsync('rpt.engagementdatasource', 'CommunityEngagement', 0);
    await load('CommunityEngagement', [
      { district: 'Blantyre', period: `${day(5).slice(0, 7)}-01`, people: 40 },
      { district: 'Lilongwe', period: `${day(5).slice(0, 7)}-01`, people: 25 },
    ]);
    const joined = await api.get(`/api/analytics/dashboards/engagement?from=${day(30)}&to=${day(0)}`);
    assert.equal(joined.sourceNamed, true);
    assert.equal(joined.source, 'CommunityEngagement');
    assert.equal(joined.shown, true);
    assert.deepEqual(joined.joinedBy, ['district', 'period']);
    assert.ok(joined.rows.some((r) => r.district === 'Blantyre'), JSON.stringify(joined.rows));
  });
});
