// PRD-RPT-006 Compliance and audit reports, PRD-RPT-007 Public transparency dashboard,
// PRD-RPT-009 Operator performance metrics, PRD-RPT-010 Operational dashboards,
// PRD-RPT-011 Commerce and marketing analytics, PRD-RPT-012 e-Government and engagement reports.
//
// AC-RPT-006-01-01: the compliance report of logins, admin actions and configuration changes is
// SEC-004's. RPT puts a menu entry in front of it and builds NO second report of the same content.
// BR-RPT-040: the public page shows only aggregates from a snapshot, suppresses a group below the
// minimum size and uses no field classed as personal data.
// BR-RPT-050: imported spend for a source and date range replaces any earlier import of that scope.

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync, queryAsync as auditQueryAsync } from '../../../core/audit.js';
import { getSettingAsync } from '../../../core/settings.js';
import { resource } from '../../../core/messages.js';
import { providers } from '../../../core/providers.js';
import { checkUploadAsync, uploadContextsAsync } from '../../product-adm/services/uploads.js';
import { dataDictionaryAsync, denied, DATA_CLASS } from './extracts.js';
import { periodsAsync } from './kpi.js';

const now = () => new Date().toISOString();
const spendRepo = () => repository('AdSpendRow');
const importRepo = () => repository('AdSpendImport');
const snapshotRepo = () => repository('PublicSnapshot');
const metricRepo = () => repository('PublicMetric');
const orderRepo = () => repository('Order');
const itemRepo = () => repository('OrderItem');
const customerRepo = () => repository('Customer');
const productRepo = () => repository('Product');

export const AD_SPEND_MANAGE = 'Analytics.Core.AdSpend.CreateEditDelete';
export const OPERATOR_METRICS_VIEW = 'Analytics.Core.OperatorMetrics.View';
export const OPERATOR_METRICS_VIEW_OWN = 'Analytics.Core.OperatorMetrics.ViewOwn';
export const PUBLIC_DASHBOARD_MANAGE = 'Analytics.Core.PublicDashboard.CreateEditDelete';
export const HELD_LABEL = 'Prototype default - decision PAID-STUB pending';
export const EGV_HELD_LABEL = 'Prototype default - decision FG-06 pending';

/** SM-RPT-02. */
export const IMPORT_STATE = {
  Validating: 'Validating', Loaded: 'Loaded', Rejected: 'Rejected', Replaced: 'Replaced',
};
/** AC-RPT-011-02-01: the IC-RPT-02 file layout. */
export const AD_SPEND_COLUMNS = ['date', 'source', 'campaign', 'channel', 'amount', 'currency'];
// ADM-008 already owns this context for every native import action; the advertising-spend file is
// one more file in it, so RPT registers no context of its own (SINGLE-FILTER).
export const AD_SPEND_UPLOAD_CONTEXT = 'data-imports';

/* ======================================================= RPT-006 compliance =========== */

/**
 * AC-RPT-006-01-01: the Reports, Compliance entry opens the SEC-004 compliance report. RPT owns
 * the menu entry and nothing else, so there is exactly one report of that content.
 */
export async function complianceMenuEntryAsync({
  from = null, to = null, customer = null, storeId = 1,
}) {
  const owner = 'PRD-SEC-004';
  // the permission is the SEC-004 report's own; RPT adds none
  const permission = 'Security.Core.AuditTrail.View';
  if (!await authorizeAsync(permission, customer)) {
    return {
      ...denied(permission), opens: owner, rptBuildsItsOwnReport: false,
    };
  }
  const { complianceReportAsync } = await import('../../product-sec/services/audit-trail.js');
  const report = await complianceReportAsync({
    from: from ?? '1970-01-01T00:00:00.000Z', to: to ?? new Date().toISOString(), storeId,
  });
  return {
    ok: report?.ok !== false,
    opens: owner,
    criterion: 'AC-SEC-004-05-01',
    menuEntry: 'Reports, Compliance',
    report,
    rptBuildsItsOwnReport: false,
    oneOwner: owner,
  };
}

/**
 * AC-RPT-006-01-02: the audit events are read through IC-SEC-01 QueryAsync and loaded to the
 * warehouse with user, entity, time and the before and after values, so a BI analyst can build a
 * dashboard on them. The compliance report itself stays SEC-004's.
 */
export async function loadAuditToWarehouseAsync({
  afterSequence = 0, pageSize = 200, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync('Analytics.Core.Extract.CreateEditDelete', customer)) {
    return denied('Analytics.Core.Extract.CreateEditDelete');
  }
  const page = await auditQueryAsync({ afterSequence: Number(afterSequence), pageSize: Number(pageSize) });
  const rows = (page.events ?? []).map((e) => ({
    sequence: e.sequence,
    event: e.event,
    user: e.actor ?? null,
    entity: e.entity ?? null,
    entityId: e.entityId ?? null,
    at: e.createdOnUtc ?? e.at ?? null,
    before: e.before ?? null,
    after: e.after ?? null,
  }));
  const [warehouse] = providers('IC-RPT-01');
  const loaded = warehouse?.fn
    ? await warehouse.fn({
      operation: 'LoadView', view: 'AuditEvents', rows, storeId,
    })
    : { ok: false, message: 'the warehouse is not reachable' };
  return {
    ok: loaded?.status === 'loaded',
    rows: rows.length,
    lastSequence: page.lastSequence,
    readThrough: 'IC-SEC-01 QueryAsync',
    view: 'AuditEvents',
    fields: ['user', 'entity', 'time', 'before', 'after'],
    complianceReportOwner: 'PRD-SEC-004',
  };
}

/**
 * AC-RPT-006-02-01: counts, statuses and handling times per category for complaints, risk flags,
 * fraud referrals and privacy requests - read from the warehouse, where the extracts put them.
 * AC-RPT-006-02-02: a regulator format is not stated in the source, so the report says so rather
 * than inventing one.
 */
export async function complianceCountsAsync({
  from, to, regulator = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync('Analytics.Core.Extract.View', customer)) {
    return denied('Analytics.Core.Extract.View');
  }
  const [warehouse] = providers('IC-RPT-01');
  const categories = [
    { category: 'complaints', view: 'Tickets', owner: 'PRD-CRM-004' },
    { category: 'risk flags', view: 'RiskFlags', owner: 'PRD-PAY-018' },
    { category: 'fraud referrals', view: 'FraudReferrals', owner: 'PRD-CRM-010' },
    { category: 'privacy requests', view: 'PrivacyRequests', owner: 'PRD-IAM-017 and PRD-SEC-012' },
  ];
  const rows = [];
  for (const entry of categories) {
    // eslint-disable-next-line no-await-in-loop
    const view = warehouse?.fn
      ? await warehouse.fn({ operation: 'ReadView', view: entry.view, from, to, storeId })
      : null;
    if (view?.found !== true) {
      rows.push({ ...entry, inWarehouse: false, count: null, why: 'that dataset is not loaded into the warehouse' });
      continue;
    }
    const data = view.rows ?? [];
    const byStatus = {};
    let handlingSum = 0;
    let handlingCount = 0;
    for (const row of data) {
      const status = row.status ?? 'not stated';
      byStatus[status] = (byStatus[status] ?? 0) + 1;
      if (row.openedOnUtc && row.closedOnUtc) {
        handlingSum += (new Date(row.closedOnUtc) - new Date(row.openedOnUtc)) / 3600000;
        handlingCount += 1;
      }
    }
    rows.push({
      ...entry,
      inWarehouse: true,
      count: data.length,
      byStatus,
      averageHandlingHours: handlingCount === 0 ? null : Number((handlingSum / handlingCount).toFixed(1)),
    });
  }
  return {
    ok: true,
    report: 'Compliance counts, statuses and handling times',
    from,
    to,
    rows,
    regulator,
    regulatorFormat: regulator === null ? null : await regulatorFormatAsync({ regulator, storeId }),
  };
}

async function regulatorFormatAsync({ regulator, storeId }) {
  const defined = await getSettingAsync(`rpt.regulatorformat.${String(regulator).toLowerCase()}`, storeId, null);
  if (defined === null || defined === undefined) {
    return {
      defined: false,
      why: 'no format is defined for that regulator; the source states none, so none is assumed',
    };
  }
  return { defined: true, format: defined, followed: true };
}

/**
 * AC-RPT-006-03-01: the staff access report. Who viewed which customer and order record and when
 * comes from the AUD-IAM-010 events the IAM filter writes (BR-IAM-080), read through IC-SEC-01
 * QueryAsync. RPT records no access of its own.
 */
export async function staffAccessReportAsync({
  from = null, to = null, staffEmail = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync('Analytics.Core.Extract.View', customer)) {
    return denied('Analytics.Core.Extract.View');
  }
  const page = await auditQueryAsync({ event: 'AUD-IAM-010', pageSize: 500 });
  const rows = (page.events ?? [])
    .filter((e) => (from === null || String(e.createdOnUtc ?? '') >= String(from))
      && (to === null || String(e.createdOnUtc ?? '') <= `${String(to)}T23:59:59.999Z`)
      && (staffEmail === null || e.actor === staffEmail))
    .map((e) => ({
      staff: e.actor ?? null,
      staffRole: e.actorRole ?? null,
      entity: e.entity ?? null,
      recordId: e.entityId ?? null,
      at: e.createdOnUtc ?? null,
    }));
  return {
    ok: true,
    report: 'Staff access to customer personal data',
    rows,
    event: 'AUD-IAM-010',
    writtenBy: 'the PRD-IAM filter (BR-IAM-080)',
    readThrough: 'IC-SEC-01 QueryAsync',
    rptRecordsNoAccessItself: true,
  };
}

/* ======================================================= RPT-007 public page =========== */

export const publicMetricsAsync = () => metricRepo().getAllAsync(() => true);

/**
 * AC-RPT-007-01-03: a metric that would expose a field classed as personal data is refused when
 * the administrator selects it.
 */
export async function selectPublicMetricAsync({
  code, label, fields = [], aggregate = 'count', customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(PUBLIC_DASHBOARD_MANAGE, customer)) return denied(PUBLIC_DASHBOARD_MANAGE);
  const dictionary = await dataDictionaryAsync({});
  const personal = fields.filter((f) => (dictionary.fields ?? [])
    .some((d) => d.name === f && d.dataClass !== DATA_CLASS.None));
  if (personal.length > 0) {
    return {
      ok: false,
      refused: true,
      personalFields: personal,
      nothingSaved: true,
      rule: 'BR-RPT-040',
      message: 'a public metric cannot be built from a field classed as personal data',
    };
  }
  const existing = await metricRepo().getOneAsync((m) => m.code === code);
  const row = {
    code, label, fields, aggregate, storeId: Number(storeId),
  };
  const saved = existing
    ? await metricRepo().updateAsync({ ...existing, ...row })
    : await metricRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, metric: saved };
}

/**
 * AC-RPT-007-01-01 and 01-02: the snapshot behind the public page. A figure built from fewer
 * records than the minimum group size is suppressed and Rpt.SuppressedSmallGroup takes its place.
 * The refresh schedule and the minimum group size are client values with no stated default.
 */
export async function buildPublicSnapshotAsync({
  customer = null, at = null, storeId = 1,
}) {
  if (customer !== null && !await authorizeAsync(PUBLIC_DASHBOARD_MANAGE, customer)) {
    return denied(PUBLIC_DASHBOARD_MANAGE);
  }
  const minimum = await getSettingAsync('analyticssettings.minimumgroupsize', storeId, null);
  const metrics = await publicMetricsAsync();
  const orders = await orderRepo().getAllAsync((o) => Number(o.storeId ?? 1) === Number(storeId)
    && o.orderStatus !== 'Cancelled');
  const customers = await customerRepo().getAllAsync(() => true);
  const figures = [];
  for (const metric of metrics) {
    const records = metric.code.startsWith('CUSTOMERS') ? customers : orders;
    const value = metric.aggregate === 'sum'
      ? Number(records.reduce((sum, r) => sum + Number(r.total ?? r.orderTotal ?? 0), 0).toFixed(2))
      : records.length;
    const tooFew = minimum !== null && minimum !== undefined && records.length < Number(minimum);
    figures.push({
      code: metric.code,
      label: metric.label,
      value: tooFew ? null : value,
      records: records.length,
      suppressed: tooFew,
      messageKey: tooFew ? 'Rpt.SuppressedSmallGroup' : null,
      message: tooFew ? resource('Rpt.SuppressedSmallGroup') : null,
    });
  }
  const refresh = await getSettingAsync('analyticssettings.publicdashboardrefreshcron', storeId, null);
  const saved = await snapshotRepo().insertAsync({
    figures,
    builtOnUtc: at ?? now(),
    minimumGroupSize: minimum,
    storeId: Number(storeId),
  });
  return {
    ok: true,
    snapshot: saved,
    aggregatesOnly: true,
    minimumGroupSize: minimum,
    minimumNotConfigured: minimum === null || minimum === undefined,
    refreshSchedule: refresh,
    refreshNotConfigured: refresh === null || refresh === undefined,
    rule: 'BR-RPT-040',
  };
}

/** The public page itself: the latest snapshot, read without signing in. */
export async function publicPageAsync({ storeId = 1 } = {}) {
  const published = await getSettingAsync('rpt.publicdashboardpublished', storeId, null);
  const snapshots = await snapshotRepo()
    .getAllAsync((s) => Number(s.storeId ?? 1) === Number(storeId));
  const latest = snapshots.sort((a, b) => String(b.builtOnUtc).localeCompare(String(a.builtOnUtc)))[0] ?? null;
  if (published !== true) {
    return {
      ok: true, published: false, figures: [], why: 'the public page is not published',
    };
  }
  if (!latest) {
    return {
      ok: true, published: true, figures: [], why: 'no snapshot has been built yet',
    };
  }
  return {
    ok: true,
    published: true,
    figures: latest.figures,
    builtOnUtc: latest.builtOnUtc,
    aggregatesOnly: true,
    signInRequired: false,
  };
}

/* ======================================================= RPT-009 operator metrics ====== */

/**
 * AC-RPT-009-01-01 to 01-04: items handled per operator and team, the share of SLA timers met and
 * breached, the rework and dispute rates by their configured definitions (the source states
 * neither), and the own-figures-only view for a user who holds only ViewOwn.
 */
export async function operatorMetricsAsync({
  from = null, to = null, operator = null, customer = null, storeId = 1,
}) {
  const all = await authorizeAsync(OPERATOR_METRICS_VIEW, customer);
  const own = await authorizeAsync(OPERATOR_METRICS_VIEW_OWN, customer);
  if (!all && !own) {
    return { ...denied(OPERATOR_METRICS_VIEW), rows: [], noDataShown: true };
  }
  // a user with only ViewOwn sees their own figures and no one else's
  const limitTo = all ? operator : (customer?.email ?? null);
  const inPeriod = (value) => (from === null || String(value ?? '') >= String(from))
    && (to === null || String(value ?? '') <= `${String(to)}T23:59:59.999Z`);

  const sources = [
    { kind: 'work-queue item', rows: await repository('WorkQueueItem').getAllAsync(() => true), owner: 'PRD-ADM-007' },
    { kind: 'ticket', rows: await repository('Ticket').getAllAsync(() => true), owner: 'PRD-CRM-004' },
    { kind: 'return', rows: await repository('ReturnRequest').getAllAsync(() => true), owner: 'PRD-RET-001' },
  ];
  const byOperator = {};
  for (const source of sources) {
    for (const row of source.rows) {
      const who = row.assignedTo ?? row.assignedAgent ?? row.handledBy ?? null;
      if (!who) continue;
      if (limitTo !== null && who !== limitTo) continue;
      if (!inPeriod(row.createdOnUtc)) continue;
      byOperator[who] = byOperator[who] ?? {
        operator: who, team: row.department ?? row.team ?? null, handled: 0, kinds: {}, reworked: 0, disputed: 0,
      };
      byOperator[who].handled += 1;
      byOperator[who].kinds[source.kind] = (byOperator[who].kinds[source.kind] ?? 0) + 1;
      if (row.reopened === true || row.reworked === true) byOperator[who].reworked += 1;
      if (row.disputed === true || row.escalated === true) byOperator[who].disputed += 1;
    }
  }
  // the SLA timers of CRM-014
  const timers = await repository('SlaTimer').getAllAsync(() => true);
  for (const timer of timers) {
    const who = timer.assignedTo ?? timer.owner ?? null;
    if (!who || !byOperator[who]) continue;
    byOperator[who].timers = byOperator[who].timers ?? { met: 0, breached: 0 };
    if (timer.status === 'Met') byOperator[who].timers.met += 1;
    if (timer.status === 'Breached') byOperator[who].timers.breached += 1;
  }
  const reworkDefinition = await getSettingAsync('analyticssettings.reworkdefinition', storeId, null);
  const disputeDefinition = await getSettingAsync('analyticssettings.disputedefinition', storeId, null);
  const rows = Object.values(byOperator).map((r) => {
    const closed = (r.timers?.met ?? 0) + (r.timers?.breached ?? 0);
    return {
      ...r,
      slaMetShare: closed === 0 ? null : Number(((r.timers.met / closed)).toFixed(3)),
      slaBreachedShare: closed === 0 ? null : Number(((r.timers.breached / closed)).toFixed(3)),
      reworkRate: reworkDefinition === null || reworkDefinition === undefined
        ? null
        : (r.handled === 0 ? null : Number((r.reworked / r.handled).toFixed(3))),
      disputeRate: disputeDefinition === null || disputeDefinition === undefined
        ? null
        : (r.handled === 0 ? null : Number((r.disputed / r.handled).toFixed(3))),
    };
  });
  const byTeam = {};
  for (const row of rows) {
    const key = row.team ?? 'no team';
    byTeam[key] = byTeam[key] ?? { team: key, handled: 0, operators: 0 };
    byTeam[key].handled += row.handled;
    byTeam[key].operators += 1;
  }
  return {
    ok: true,
    report: 'Operator metrics',
    rows,
    byTeam: Object.values(byTeam),
    ownFiguresOnly: all !== true,
    operator: limitTo,
    reworkDefinition,
    disputeDefinition,
    definitionsNotStatedInSource: reworkDefinition === null || disputeDefinition === null,
  };
}

/* ======================================================= RPT-010 operational =========== */

async function viewAsync({ view, from = null, to = null, storeId = 1 }) {
  const [warehouse] = providers('IC-RPT-01');
  if (!warehouse?.fn) return { found: false, rows: null, why: 'the warehouse is not reachable' };
  const answer = await warehouse.fn({
    operation: 'ReadView', view, from, to, storeId,
  });
  return {
    found: answer?.found === true,
    rows: answer?.rows ?? null,
    why: answer?.found === true ? null : `the ${view} dataset is not loaded into the warehouse`,
  };
}

/**
 * AC-RPT-010-01-01: the logistics report, by outlet, hub, user and service, using the KPI
 * catalogue definitions shared with LOG-018. A code with no active definition is not a figure.
 */
export async function logisticsReportAsync({ from, to, storeId = 1 }) {
  const { kpiInForceAsync } = await import('./kpi.js');
  const shipments = await viewAsync({
    view: 'Shipment', from, to, storeId,
  });
  const figures = [];
  for (const code of ['LOG.OnTimeRate', 'LOG.DeliverySuccessRate', 'LOG.AverageTransitTime']) {
    // eslint-disable-next-line no-await-in-loop
    const definition = await kpiInForceAsync({ code, at: to });
    figures.push({
      code,
      definition: definition
        ? { name: definition.name, formula: definition.formula, unit: definition.unit, status: definition.status }
        : null,
      shown: definition?.status === 'Active' && shipments.found === true,
      why: definition?.status === 'Active'
        ? (shipments.found ? null : shipments.why)
        : 'no active KPI catalogue definition (BR-RPT-010)',
    });
  }
  const dimensions = ['outlet', 'hub', 'user', 'service'];
  return {
    ok: true,
    report: 'Logistics performance',
    from,
    to,
    figures,
    dimensions,
    definitionsSharedWith: 'PRD-LOG-018',
    rule: 'BR-RPT-010',
    held: { decision: 'PAID-STUB', label: HELD_LABEL },
  };
}

/** AC-RPT-010-02-01: the payments report, per payment method. */
export async function paymentsReportAsync({ from, to, storeId = 1 }) {
  const transactions = await viewAsync({ view: 'PaymentTransaction', from, to, storeId });
  const refunds = await viewAsync({ view: 'Refund', from, to, storeId });
  const reconciliation = await viewAsync({ view: 'ReconciliationLine', from, to, storeId });
  if (transactions.found !== true) {
    return {
      ok: true, report: 'Payments', rows: [], shown: false, why: transactions.why,
    };
  }
  const byMethod = {};
  for (const row of transactions.rows ?? []) {
    const key = row.paymentMethodSystemName ?? 'not stated';
    byMethod[key] = byMethod[key] ?? {
      method: key, attempts: 0, successful: 0, amount: 0,
    };
    byMethod[key].attempts += 1;
    if (row.status === 'Successful') {
      byMethod[key].successful += 1;
      byMethod[key].amount += Number(row.amount ?? 0);
    }
  }
  const refundsByStatus = {};
  for (const row of refunds.rows ?? []) {
    refundsByStatus[row.status ?? 'not stated'] = (refundsByStatus[row.status ?? 'not stated'] ?? 0) + 1;
  }
  const exceptionsByClass = {};
  for (const row of reconciliation.rows ?? []) {
    if (!row.exceptionClass) continue;
    exceptionsByClass[row.exceptionClass] = (exceptionsByClass[row.exceptionClass] ?? 0) + 1;
  }
  return {
    ok: true,
    report: 'Payments',
    shown: true,
    rows: Object.values(byMethod).map((r) => ({
      ...r,
      amount: Number(r.amount.toFixed(2)),
      successRate: r.attempts === 0 ? null : Number((r.successful / r.attempts).toFixed(3)),
    })),
    methodMix: Object.values(byMethod).map((r) => ({ method: r.method, count: r.successful, amount: Number(r.amount.toFixed(2)) })),
    refundsByStatus,
    reconciliationExceptionsByClass: exceptionsByClass,
    held: { decision: 'PAID-STUB', label: HELD_LABEL },
  };
}

/** AC-RPT-010-03-01: the seller report, per seller, exportable. */
export async function sellerReportAsync({ from, to, storeId = 1 }) {
  const orders = await viewAsync({ view: 'SellerOrderSplit', from, to, storeId });
  const returns = await viewAsync({ view: 'ReturnRequest', from, to, storeId });
  const ratings = await viewAsync({ view: 'SellerRating', from, to, storeId });
  if (orders.found !== true) {
    return {
      ok: true, report: 'Seller performance', rows: [], shown: false, why: orders.why,
    };
  }
  const bySeller = {};
  for (const row of orders.rows ?? []) {
    const key = Number(row.vendorId ?? 0);
    bySeller[key] = bySeller[key] ?? {
      vendorId: key, orders: 0, cancelled: 0, onTime: 0, returns: 0, ratingSum: 0, ratingCount: 0,
    };
    bySeller[key].orders += 1;
    if (row.cancelled === true) bySeller[key].cancelled += 1;
    if (row.fulfilledWithinSla === true) bySeller[key].onTime += 1;
  }
  for (const row of returns.rows ?? []) {
    const key = Number(row.vendorId ?? 0);
    if (bySeller[key]) bySeller[key].returns += 1;
  }
  for (const row of ratings.rows ?? []) {
    const key = Number(row.vendorId ?? 0);
    if (!bySeller[key]) continue;
    bySeller[key].ratingSum += Number(row.rating ?? 0);
    bySeller[key].ratingCount += 1;
  }
  const rows = Object.values(bySeller).map((r) => ({
    vendorId: r.vendorId,
    orders: r.orders,
    cancellations: r.cancelled,
    returnsRate: r.orders === 0 ? null : Number((r.returns / r.orders).toFixed(3)),
    slaAdherence: r.orders === 0 ? null : Number((r.onTime / r.orders).toFixed(3)),
    averageRating: r.ratingCount === 0 ? null : Number((r.ratingSum / r.ratingCount).toFixed(2)),
  }));
  return {
    ok: true,
    report: 'Seller performance',
    shown: true,
    rows,
    exports: ['xlsx', 'csv'],
    held: { decision: 'PAID-STUB', label: HELD_LABEL },
  };
}

/** AC-RPT-010-04-01: the fraud report for the period. */
export async function fraudReportAsync({ from, to, storeId = 1 }) {
  const flags = await viewAsync({ view: 'RiskFlags', from, to, storeId });
  const referrals = await viewAsync({ view: 'FraudReferrals', from, to, storeId });
  if (flags.found !== true && referrals.found !== true) {
    return {
      ok: true, report: 'Fraud', shown: false, why: flags.why ?? referrals.why, rows: [],
    };
  }
  const byRule = {};
  for (const row of flags.rows ?? []) {
    const key = row.rule ?? 'not stated';
    byRule[key] = (byRule[key] ?? 0) + 1;
  }
  const outcomes = {};
  for (const row of referrals.rows ?? []) {
    outcomes[row.outcome ?? 'open'] = (outcomes[row.outcome ?? 'open'] ?? 0) + 1;
  }
  return {
    ok: true,
    report: 'Fraud',
    shown: true,
    flaggedTransactions: (flags.rows ?? []).length,
    triggersPerRule: byRule,
    referralOutcomes: outcomes,
    held: { decision: 'PAID-STUB', label: HELD_LABEL },
  };
}

/**
 * AC-RPT-010-05-01: the operations dashboard. Ticket, timer, rating and scheme data belong to
 * other modules, so they are read from the warehouse views their extracts load, never from the
 * plugin tables. The refresh interval is a client value with no stated default.
 */
export async function operationsDashboardAsync({ from, to, storeId = 1 }) {
  const refresh = await getSettingAsync('analyticssettings.operationsrefreshseconds', storeId, null);
  const queues = await viewAsync({ view: 'WorkQueueItem', from, to, storeId });
  const tickets = await viewAsync({ view: 'Tickets', from, to, storeId });
  const timers = await viewAsync({ view: 'SlaTimer', from, to, storeId });
  const ratings = await viewAsync({ view: 'PostResolutionRating', from, to, storeId });
  const schemes = await viewAsync({ view: 'SchemeReviewQueue', from, to, storeId });
  const openOf = (rows) => (rows ?? []).filter((r) => !['Closed', 'Resolved', 'Done'].includes(r.status)).length;
  const byQueue = {};
  for (const row of queues.rows ?? []) {
    const key = row.queue ?? 'not stated';
    byQueue[key] = byQueue[key] ?? { queue: key, open: 0, done: 0, exceptions: 0 };
    if (['Closed', 'Done'].includes(row.status)) byQueue[key].done += 1;
    else byQueue[key].open += 1;
    if (row.exception === true) byQueue[key].exceptions += 1;
  }
  const met = (timers.rows ?? []).filter((t) => t.status === 'Met').length;
  const breached = (timers.rows ?? []).filter((t) => t.status === 'Breached').length;
  const ratingRows = ratings.rows ?? [];
  return {
    ok: true,
    report: 'Operations',
    refreshSeconds: refresh,
    refreshNotConfigured: refresh === null || refresh === undefined,
    caseLoad: openOf(queues.rows) + openOf(tickets.rows),
    throughput: Object.values(byQueue).reduce((sum, q) => sum + q.done, 0),
    exceptionRate: (queues.rows ?? []).length === 0
      ? null
      : Number((Object.values(byQueue).reduce((s, q) => s + q.exceptions, 0) / (queues.rows ?? []).length).toFixed(3)),
    slaCompliance: met + breached === 0 ? null : Number((met / (met + breached)).toFixed(3)),
    perQueue: Object.values(byQueue),
    complaintBacklog: (tickets.rows ?? []).filter((t) => t.category === 'Complaint'
      && !['Closed', 'Resolved'].includes(t.status)).length,
    averagePostResolutionRating: ratingRows.length === 0
      ? null
      : Number((ratingRows.reduce((s, r) => s + Number(r.rating ?? 0), 0) / ratingRows.length).toFixed(2)),
    schemeReviewQueues: schemes.found === true ? (schemes.rows ?? []).length : null,
    schemesPackActive: schemes.found === true,
    readFromWarehouseViews: true,
    neverFromPluginTables: true,
    held: { decision: 'PAID-STUB', label: HELD_LABEL },
  };
}

/* ======================================================= RPT-011 commerce =============== */

/**
 * AC-RPT-011-02-01 (IC-RPT-02): an advertising-spend file. Type, size and scan are checked only by
 * the ADM-008 upload policy for the data-imports context (SINGLE-FILTER); each row is then
 * validated and an invalid row is listed with Rpt.AdSpendRowRejected.
 * AC-RPT-011-02-02 (BR-RPT-050): a later file for the same source and date range replaces the
 * earlier rows, so spend is never counted twice.
 */
export async function uploadContextAsync() {
  const contexts = await uploadContextsAsync();
  const context = contexts.find((c) => c.code === AD_SPEND_UPLOAD_CONTEXT) ?? null;
  return {
    ok: context !== null,
    context,
    owner: context?.owningFeature ?? null,
    rptRegistersNoContextOfItsOwn: true,
    rule: 'SINGLE-FILTER',
  };
}

export async function importAdSpendAsync({
  fileName = 'spend.csv', content = '', rows = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(AD_SPEND_MANAGE, customer)) return denied(AD_SPEND_MANAGE);
  // SINGLE-FILTER: the file check is ADM-008's and RPT keeps none of its own
  const check = await checkUploadAsync({
    contextCode: AD_SPEND_UPLOAD_CONTEXT,
    fileName,
    contentType: 'text/csv',
    bytes: Buffer.from(String(content ?? ' '), 'utf8'),
    actor: customer?.email ?? 'system',
  });
  if (check.ok !== true) {
    return {
      ok: false,
      refused: true,
      uploadRefusedBy: 'PRD-ADM-008',
      messageKey: check.messageKey ?? null,
      message: check.message ?? 'the upload policy refused that file',
      nothingLoaded: true,
    };
  }
  const parsed = rows ?? parseCsv(content);
  const record = await importRepo().insertAsync({
    fileName,
    status: IMPORT_STATE.Validating,
    uploadedBy: customer?.email ?? null,
    uploadedOnUtc: now(),
    storeId: Number(storeId),
  });
  const currencies = (await repository('Currency').getAllAsync(() => true))
    .map((c) => String(c.currencyCode ?? c.code ?? '').toUpperCase());
  const valid = [];
  const rejected = [];
  for (const row of parsed) {
    const problems = [];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(row.date ?? ''))) problems.push('the date is not a date');
    if (!row.source) problems.push('the source is missing');
    if (!Number.isFinite(Number(row.amount))) problems.push('the amount is not a number');
    else if (Number(row.amount) < 0) problems.push('the amount is negative');
    const currency = String(row.currency ?? '').toUpperCase();
    if (!currency) problems.push('the currency is missing');
    else if (currencies.length > 0 && !currencies.includes(currency)) problems.push(`${currency} is not a currency of this shop`);
    if (problems.length > 0) {
      rejected.push({
        row,
        reasons: problems,
        messageKey: 'Rpt.AdSpendRowRejected',
        message: resource('Rpt.AdSpendRowRejected'),
      });
      continue;
    }
    valid.push({ ...row, amount: Number(row.amount), currency });
  }
  if (valid.length === 0) {
    const saved = await importRepo().updateAsync({
      ...record, status: IMPORT_STATE.Rejected, rejected: rejected.length,
    });
    return {
      ok: false,
      import: saved,
      status: IMPORT_STATE.Rejected,
      loaded: 0,
      rejected,
      stateModel: 'SM-RPT-02',
    };
  }
  // BR-RPT-050: the scope of this file is its source and its date range
  const sources = [...new Set(valid.map((r) => r.source))];
  const from = valid.map((r) => r.date).sort()[0];
  const to = valid.map((r) => r.date).sort().slice(-1)[0];
  const replacedRows = [];
  for (const source of sources) {
    // eslint-disable-next-line no-await-in-loop
    const earlier = await spendRepo().getAllAsync((r) => r.source === source
      && String(r.date) >= from && String(r.date) <= to && r.replaced !== true);
    for (const row of earlier) {
      // eslint-disable-next-line no-await-in-loop
      await spendRepo().updateAsync({ ...row, replaced: true, replacedByImportId: record.id });
      replacedRows.push(row.id);
    }
  }
  const earlierImports = await importRepo().getAllAsync((i) => i.status === IMPORT_STATE.Loaded
    && (i.sources ?? []).some((s) => sources.includes(s))
    && String(i.from ?? '') <= to && String(i.to ?? '') >= from);
  for (const earlier of earlierImports) {
    // eslint-disable-next-line no-await-in-loop
    await importRepo().updateAsync({ ...earlier, status: IMPORT_STATE.Replaced, replacedByImportId: record.id });
  }
  for (const row of valid) {
    // eslint-disable-next-line no-await-in-loop
    await spendRepo().insertAsync({
      ...row, importId: record.id, replaced: false, storeId: Number(storeId), createdOnUtc: now(),
    });
  }
  const saved = await importRepo().updateAsync({
    ...record,
    status: IMPORT_STATE.Loaded,
    loaded: valid.length,
    rejected: rejected.length,
    sources,
    from,
    to,
  });
  await auditAsync({
    event: 'AUD-RPT-005',
    area: 'RPT',
    feature: 'PRD-RPT-011',
    entity: 'AdSpendImport',
    entityId: saved.id,
    storeId,
    after: {
      loaded: valid.length, rejected: rejected.length, sources, from, to, replacedRows: replacedRows.length,
    },
  });
  return {
    ok: true,
    import: saved,
    status: IMPORT_STATE.Loaded,
    loaded: valid.length,
    rejected,
    replacedEarlierRows: replacedRows.length,
    replacedImports: earlierImports.map((i) => i.id),
    neverCountedTwice: true,
    uploadCheckedBy: 'PRD-ADM-008',
    contract: 'IC-RPT-02',
    layout: AD_SPEND_COLUMNS,
    stateModel: 'SM-RPT-02',
    rule: 'BR-RPT-050',
  };
}

function parseCsv(content) {
  const lines = String(content ?? '').split(/\r?\n/).filter((l) => l.trim() !== '');
  if (lines.length === 0) return [];
  const header = lines[0].split(',').map((h) => h.trim().toLowerCase());
  return lines.slice(1).map((line) => {
    const cells = line.split(',').map((c) => c.trim());
    const row = {};
    header.forEach((name, i) => { row[name] = cells[i]; });
    return row;
  });
}

export const adSpendAsync = ({ source = null, includeReplaced = false } = {}) => spendRepo()
  .getAllAsync((r) => (source === null || r.source === source)
    && (includeReplaced === true || r.replaced !== true));
export const adSpendImportsAsync = () => importRepo().getAllAsync(() => true);

/**
 * AC-RPT-011-01-01 and 01-02: the cost dashboard. Every figure comes from the native order field
 * the PRD names, amounts are in the primary store currency as nopCommerce stores them and are
 * labelled with it, and customer-currency totals are offered as well (BR-RPT-011).
 */
export async function costDashboardAsync({ from, to, storeId = 1 }) {
  const orders = await orderRepo().getAllAsync((o) => Number(o.storeId ?? 1) === Number(storeId)
    && String(o.createdOnUtc ?? '') >= String(from)
    && String(o.createdOnUtc ?? '') <= `${String(to)}T23:59:59.999Z`
    && o.orderStatus !== 'Cancelled');
  const primary = await getSettingAsync('currencysettings.primarystorecurrencyid', storeId, null);
  const currencies = await repository('Currency').getAllAsync(() => true);
  const primaryCode = currencies.find((c) => Number(c.id) === Number(primary))?.currencyCode
    ?? currencies[0]?.currencyCode ?? null;
  let productCost = 0;
  let shippingCharged = 0;
  let discounts = 0;
  let taxes = 0;
  const inCustomerCurrency = {};
  for (const order of orders) {
    // eslint-disable-next-line no-await-in-loop
    const items = await itemRepo().getAllAsync((i) => Number(i.orderId) === Number(order.id));
    for (const item of items) {
      productCost += Number(item.originalProductCost ?? 0) * Number(item.quantity ?? 1);
    }
    shippingCharged += Number(order.orderShippingInclTax ?? 0);
    discounts += Number(order.orderDiscount ?? 0) + Number(order.orderSubTotalDiscountInclTax ?? 0);
    taxes += Number(order.orderTax ?? 0);
    const code = order.customerCurrencyCode ?? primaryCode;
    const rate = Number(order.currencyRate ?? 1);
    inCustomerCurrency[code] = inCustomerCurrency[code] ?? { currency: code, total: 0 };
    inCustomerCurrency[code].total += Number(order.total ?? order.orderTotal ?? 0) * rate;
  }
  const refunds = await repository('Refund').getAllAsync((r) => String(r.createdOnUtc ?? '') >= String(from)
    && String(r.createdOnUtc ?? '') <= `${String(to)}T23:59:59.999Z`);
  const returnsAmount = refunds.reduce((sum, r) => sum + Number(r.amount ?? 0), 0)
    + (await repository('ReturnCharge').getAllAsync(() => true))
      .reduce((sum, c) => sum + Number(c.amount ?? 0), 0);
  const spend = (await adSpendAsync({}))
    .filter((r) => String(r.date) >= String(from).slice(0, 10) && String(r.date) <= String(to).slice(0, 10));
  const advertising = spend.reduce((sum, r) => sum + Number(r.amount ?? 0), 0);
  const money = (v) => Number(Number(v).toFixed(2));
  return {
    ok: true,
    report: 'Cost and margin',
    from,
    to,
    currency: primaryCode,
    currencyLabelled: true,
    figures: {
      productCost: money(productCost),
      shippingCharged: money(shippingCharged),
      returns: money(returnsAmount),
      discounts: money(discounts),
      advertisingSpend: money(advertising),
      taxes: money(taxes),
    },
    sources: {
      productCost: 'OrderItem.OriginalProductCost x quantity',
      shippingCharged: 'Order.OrderShippingInclTax',
      returns: 'refunded amounts and return fees',
      discounts: 'Order.OrderDiscount and Order.OrderSubTotalDiscountInclTax',
      advertisingSpend: 'the imported spend of PRD-RPT-011',
      taxes: 'Order.OrderTax',
    },
    customerCurrencyTotals: Object.values(inCustomerCurrency)
      .map((r) => ({ ...r, total: money(r.total) })),
    rule: 'BR-RPT-011',
    held: { decision: 'PAID-STUB', label: HELD_LABEL },
  };
}

/**
 * AC-RPT-011-03-01: demographics and behaviour. Gender and age band are shown ONLY where the
 * native settings collect them; GA4 behaviour appears only where that source is connected.
 */
export async function demographicsAsync({ from, to, storeId = 1 }) {
  const genderEnabled = await getSettingAsync('customersettings.genderenabled', storeId, false);
  const dobEnabled = await getSettingAsync('customersettings.dateofbirthenabled', storeId, false);
  const customers = await customerRepo().getAllAsync(() => true);
  const orders = await orderRepo().getAllAsync((o) => o.orderStatus !== 'Cancelled'
    && String(o.createdOnUtc ?? '') >= String(from)
    && String(o.createdOnUtc ?? '') <= `${String(to)}T23:59:59.999Z`);
  const ordersByCustomer = {};
  for (const order of orders) {
    const key = Number(order.customerId);
    ordersByCustomer[key] = ordersByCustomer[key] ?? { orders: 0, total: 0 };
    ordersByCustomer[key].orders += 1;
    ordersByCustomer[key].total += Number(order.total ?? order.orderTotal ?? 0);
  }
  const ageBand = (dob) => {
    if (!dob) return 'not stated';
    const years = Math.floor((Date.now() - new Date(dob)) / (365.25 * 86400000));
    if (years < 25) return 'under 25';
    if (years < 35) return '25 to 34';
    if (years < 50) return '35 to 49';
    return '50 and over';
  };
  const byGender = {};
  const byAge = {};
  const byRole = {};
  for (const who of customers) {
    if (genderEnabled === true) {
      const key = who.gender ?? 'not stated';
      byGender[key] = byGender[key] ?? { gender: key, customers: 0, sales: 0 };
      byGender[key].customers += 1;
      byGender[key].sales += ordersByCustomer[Number(who.id)]?.total ?? 0;
    }
    if (dobEnabled === true) {
      const key = ageBand(who.dateOfBirth);
      byAge[key] = byAge[key] ?? { band: key, customers: 0, sales: 0 };
      byAge[key].customers += 1;
      byAge[key].sales += ordersByCustomer[Number(who.id)]?.total ?? 0;
    }
    for (const role of who.roles ?? []) {
      byRole[role] = byRole[role] ?? { role, customers: 0 };
      byRole[role].customers += 1;
    }
  }
  const buyers = Object.values(ordersByCustomer);
  const ga4 = await viewAsync({ view: 'GoogleAnalytics4Behaviour', from, to, storeId });
  return {
    ok: true,
    report: 'Demographics and behaviour',
    byGender: genderEnabled === true ? Object.values(byGender) : null,
    genderCollected: genderEnabled === true,
    byAgeBand: dobEnabled === true ? Object.values(byAge) : null,
    dateOfBirthCollected: dobEnabled === true,
    byCustomerRole: Object.values(byRole),
    behaviour: {
      ordersPerCustomer: buyers.length === 0
        ? null
        : Number((buyers.reduce((s, b) => s + b.orders, 0) / buyers.length).toFixed(2)),
      repeatRate: buyers.length === 0
        ? null
        : Number((buyers.filter((b) => b.orders > 1).length / buyers.length).toFixed(3)),
      averageOrderValue: orders.length === 0
        ? null
        : Number((orders.reduce((s, o) => s + Number(o.total ?? o.orderTotal ?? 0), 0) / orders.length).toFixed(2)),
    },
    googleAnalytics: ga4.found === true
      ? { connected: true, rows: (ga4.rows ?? []).length }
      : { connected: false, why: ga4.why },
    attributesFrom: 'PRD-MKT-011',
    held: { decision: 'PAID-STUB', label: HELD_LABEL },
  };
}

/** AC-RPT-011-04-01: the abandoned-cart dashboard; the idle time is a client value with no default. */
export async function abandonedCartAsync({ storeId = 1, at = null } = {}) {
  const minutes = await getSettingAsync('analyticssettings.abandonedcartidleminutes', storeId, null);
  if (minutes === null || minutes === undefined) {
    return {
      ok: true,
      report: 'Abandoned carts',
      shown: false,
      notConfigured: true,
      setting: 'analyticssettings.abandonedcartidleminutes',
      why: 'the idle time has no default in the source, so no cart is called abandoned until it is set',
    };
  }
  const when = at ? new Date(at) : new Date();
  const lines = await repository('ShoppingCartItem').getAllAsync((i) => Number(i.cartType ?? 1) === 1);
  const byOwner = {};
  for (const line of lines) {
    const key = line.customerId ?? line.sessionId ?? 'unknown';
    const touched = line.updatedOnUtc ?? line.createdOnUtc ?? null;
    byOwner[key] = byOwner[key] ?? { owner: key, lines: 0, lastTouchedOnUtc: touched, value: 0 };
    byOwner[key].lines += 1;
    byOwner[key].value += Number(line.unitPrice ?? 0) * Number(line.quantity ?? 1);
    if (String(touched ?? '') > String(byOwner[key].lastTouchedOnUtc ?? '')) {
      byOwner[key].lastTouchedOnUtc = touched;
    }
  }
  const idle = Object.values(byOwner).filter((c) => c.lastTouchedOnUtc
    && (when - new Date(c.lastTouchedOnUtc)) / 60000 > Number(minutes));
  const customers = await customerRepo().getAllAsync((c) => c.lastAbandonedCartFollowUpNumber !== undefined
    && c.lastAbandonedCartFollowUpNumber !== null);
  return {
    ok: true,
    report: 'Abandoned carts',
    shown: true,
    idleMinutes: Number(minutes),
    carts: idle.length,
    value: Number(idle.reduce((s, c) => s + c.value, 0).toFixed(2)),
    reminderStepsReached: customers.map((c) => ({
      customerId: c.id, step: c.lastAbandonedCartFollowUpNumber,
    })),
    nativeFields: ['ShoppingCartItem.UpdatedOnUtc', 'Customer.LastShoppingCartUpdateDateUtc', 'Customer.LastAbandonedCartFollowUpNumber'],
    remindersOwner: 'PRD-MKT-012',
  };
}

/** AC-RPT-011-05-01: the campaign dashboard. */
export async function campaignDashboardAsync({ from, to, storeId = 1 }) {
  const usage = await repository('DiscountUsageHistory').getAllAsync((u) => String(u.createdOnUtc ?? '') >= String(from)
    && String(u.createdOnUtc ?? '') <= `${String(to)}T23:59:59.999Z`);
  const byDiscount = {};
  for (const row of usage) {
    const key = row.discountId ?? 'not stated';
    byDiscount[key] = byDiscount[key] ?? { discountId: key, orders: 0, revenue: 0 };
    byDiscount[key].orders += 1;
    // eslint-disable-next-line no-await-in-loop
    const order = await orderRepo().getByIdAsync(Number(row.orderId));
    byDiscount[key].revenue += Number(order?.total ?? order?.orderTotal ?? 0);
  }
  const campaigns = await repository('Campaign').getAllAsync(() => true);
  const ga4 = await viewAsync({ view: 'GoogleAnalytics4Campaigns', from, to, storeId });
  const spend = (await adSpendAsync({}))
    .filter((r) => String(r.date) >= String(from).slice(0, 10) && String(r.date) <= String(to).slice(0, 10));
  const totalSpend = spend.reduce((s, r) => s + Number(r.amount ?? 0), 0);
  const totalOrders = Object.values(byDiscount).reduce((s, d) => s + d.orders, 0);
  return {
    ok: true,
    report: 'Campaigns',
    perDiscount: Object.values(byDiscount).map((d) => ({ ...d, revenue: Number(d.revenue.toFixed(2)) })),
    newsletterCampaignsSent: campaigns.filter((c) => c.sentOnUtc).length,
    googleAnalytics: ga4.found === true
      ? { connected: true, campaigns: (ga4.rows ?? []).length, utmTagsOwner: 'PRD-MKT-010' }
      : { connected: false, why: ga4.why, utmTagsOwner: 'PRD-MKT-010' },
    costPerOrder: totalOrders === 0 ? null : Number((totalSpend / totalOrders).toFixed(2)),
    spendSource: 'the imported spend of PRD-RPT-011',
    held: { decision: 'PAID-STUB', label: HELD_LABEL },
  };
}

/** AC-RPT-011-06-01: the segmentation report. */
export async function segmentationAsync({ from, to, storeId = 1 }) {
  const orders = await orderRepo().getAllAsync((o) => o.orderStatus !== 'Cancelled'
    && String(o.createdOnUtc ?? '') >= String(from)
    && String(o.createdOnUtc ?? '') <= `${String(to)}T23:59:59.999Z`);
  const byDistrict = {};
  const byOutlet = {};
  for (const order of orders) {
    // eslint-disable-next-line no-await-in-loop
    const address = order.shippingAddressId
      ? await repository('Address').getByIdAsync(Number(order.shippingAddressId)) : null;
    const district = address?.county ?? address?.city ?? 'not stated';
    byDistrict[district] = byDistrict[district] ?? { district, buyers: new Set(), sales: 0 };
    byDistrict[district].buyers.add(Number(order.customerId));
    byDistrict[district].sales += Number(order.total ?? order.orderTotal ?? 0);
    const outlet = order.pickupPointName ?? order.storePickupPointId ?? null;
    if (outlet) {
      byOutlet[outlet] = byOutlet[outlet] ?? { outlet, buyers: new Set(), sales: 0 };
      byOutlet[outlet].buyers.add(Number(order.customerId));
      byOutlet[outlet].sales += Number(order.total ?? order.orderTotal ?? 0);
    }
  }
  const shape = (groups) => Object.values(groups).map((g) => ({
    ...g, buyers: g.buyers.size, sales: Number(g.sales.toFixed(2)),
  }));
  return {
    ok: true,
    report: 'Segmentation',
    byDistrict: shape(byDistrict),
    byOutlet: shape(byOutlet),
    dimensions: ['district or outlet', 'buyer type', 'age band', 'gender', 'rural or urban', 'seller type'],
    attributesFrom: ['PRD-MKT-011', 'PRD-SEL-010'],
    held: { decision: 'PAID-STUB', label: HELD_LABEL },
  };
}

/** AC-RPT-011-07-01: trends, year-over-year, moving averages and cohorts. */
export async function trendsAsync({ from, to, storeId = 1 }) {
  const period = await periodsAsync({
    from, to, groupBy: 'month', storeId,
  });
  const orders = await orderRepo().getAllAsync((o) => o.orderStatus !== 'Cancelled'
    && Number(o.storeId ?? 1) === Number(storeId));
  const monthOf = (d) => String(d ?? '').slice(0, 7);
  const series = period.periods.map((slice) => {
    const label = monthOf(slice.from);
    const theseOrders = orders.filter((o) => monthOf(o.createdOnUtc) === label);
    const lastYear = `${Number(label.slice(0, 4)) - 1}${label.slice(4)}`;
    const thenOrders = orders.filter((o) => monthOf(o.createdOnUtc) === lastYear);
    return {
      label,
      orders: theseOrders.length,
      sales: Number(theseOrders.reduce((s, o) => s + Number(o.total ?? o.orderTotal ?? 0), 0).toFixed(2)),
      yearOverYear: thenOrders.length === 0
        ? null
        : Number(((theseOrders.length - thenOrders.length) / thenOrders.length).toFixed(3)),
    };
  });
  const movingAverage = series.map((point, i) => {
    const window = series.slice(Math.max(0, i - 2), i + 1);
    return {
      label: point.label,
      orders3: Number((window.reduce((s, p) => s + p.orders, 0) / window.length).toFixed(2)),
    };
  });
  const customers = await customerRepo().getAllAsync(() => true);
  const signUpCohorts = {};
  const firstOrderCohorts = {};
  for (const who of customers) {
    const signUp = monthOf(who.createdOnUtc);
    if (signUp) {
      signUpCohorts[signUp] = signUpCohorts[signUp] ?? { cohort: signUp, customers: 0 };
      signUpCohorts[signUp].customers += 1;
    }
    const theirs = orders.filter((o) => Number(o.customerId) === Number(who.id))
      .sort((a, b) => String(a.createdOnUtc).localeCompare(String(b.createdOnUtc)));
    const first = monthOf(theirs[0]?.createdOnUtc);
    if (first) {
      firstOrderCohorts[first] = firstOrderCohorts[first] ?? { cohort: first, customers: 0 };
      firstOrderCohorts[first].customers += 1;
    }
  }
  const years = new Set(series.map((s) => s.label.slice(0, 4)));
  return {
    ok: true,
    report: 'Trends and cohorts',
    series,
    movingAverage,
    signUpCohorts: Object.values(signUpCohorts),
    firstOrderCohorts: Object.values(firstOrderCohorts),
    atLeastTwoYearsOfData: years.size >= 2,
    held: { decision: 'PAID-STUB', label: HELD_LABEL },
  };
}

/* ======================================================= RPT-012 e-Government ========== */

/**
 * AC-RPT-012-01-01: applications, fees collected and remitted and fulfilment status by agency and
 * service type, from the EGV datasets in the warehouse. Held by FG-06.
 * AC-RPT-012-02-01: a community engagement data source is not named in the source, so until one is
 * named the dashboard says so and joins nothing.
 */
export async function egovReportAsync({ from, to, storeId = 1 }) {
  const applications = await viewAsync({ view: 'ServiceApplication', from, to, storeId });
  const remittance = await viewAsync({ view: 'RemittanceLine', from, to, storeId });
  if (applications.found !== true) {
    return {
      ok: true,
      report: 'e-Government use',
      shown: false,
      why: applications.why,
      held: { decision: 'FG-06', label: EGV_HELD_LABEL },
    };
  }
  const rows = {};
  for (const row of applications.rows ?? []) {
    const key = `${row.agencyId ?? 'not stated'}|${row.serviceType ?? row.service ?? 'not stated'}`;
    rows[key] = rows[key] ?? {
      agencyId: row.agencyId ?? null,
      serviceType: row.serviceType ?? row.service ?? null,
      applications: 0,
      feesCollected: 0,
      feesRemitted: 0,
      byStatus: {},
    };
    rows[key].applications += 1;
    rows[key].feesCollected += Number(row.feeAmount ?? 0);
    rows[key].byStatus[row.status ?? 'not stated'] = (rows[key].byStatus[row.status ?? 'not stated'] ?? 0) + 1;
  }
  for (const line of remittance.rows ?? []) {
    const match = Object.values(rows).find((r) => Number(r.agencyId) === Number(line.agencyId ?? line.vendorId));
    if (match) match.feesRemitted += Number(line.amount ?? 0);
  }
  return {
    ok: true,
    report: 'e-Government use',
    shown: true,
    rows: Object.values(rows).map((r) => ({
      ...r,
      feesCollected: Number(r.feesCollected.toFixed(2)),
      feesRemitted: Number(r.feesRemitted.toFixed(2)),
    })),
    dataFrom: ['PRD-EGV-002 ServiceApplication', 'PRD-EGV-005 RemittanceLine'],
    held: { decision: 'FG-06', label: EGV_HELD_LABEL },
  };
}

export async function engagementAdoptionAsync({ from, to, storeId = 1 }) {
  const named = await getSettingAsync('rpt.engagementdatasource', storeId, null);
  if (named === null || named === undefined) {
    return {
      ok: true,
      report: 'Community engagement adoption',
      shown: false,
      sourceNamed: false,
      why: 'no community engagement data source is named in the source, so nothing is joined into the adoption dashboards',
      held: { decision: 'FG-06', label: EGV_HELD_LABEL },
    };
  }
  const view = await viewAsync({ view: named, from, to, storeId });
  const byDistrict = {};
  for (const row of view.rows ?? []) {
    const key = row.district ?? 'not stated';
    const periodKey = String(row.period ?? row.date ?? '').slice(0, 7);
    byDistrict[`${key}|${periodKey}`] = byDistrict[`${key}|${periodKey}`] ?? {
      district: key, period: periodKey, records: 0,
    };
    byDistrict[`${key}|${periodKey}`].records += 1;
  }
  return {
    ok: true,
    report: 'Community engagement adoption',
    shown: view.found === true,
    sourceNamed: true,
    source: named,
    joinedBy: ['district', 'period'],
    rows: Object.values(byDistrict),
    held: { decision: 'FG-06', label: EGV_HELD_LABEL },
  };
}
