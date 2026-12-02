// Product.RPT - Reporting and analytics.
//
// Spec: docs/prd/modules/PRD-RPT.md. 12 features, 74 acceptance criteria. Eight of the twelve are
// external-system features and five are held by PAID-STUB (RPT-012 also by FG-06): the data
// warehouse (MG-12) and the BI platform (KG-17) are named nowhere in the source, so both are mocks
// under packages/mocks behind IC-RPT-01 and IC-RPT-03 (decision P-3).
//
// BR-RPT-001: the native reports and the native dashboard are used as delivered and not modified;
// a new panel goes in an admin widget zone. AC-RPT-006-01-01: the compliance report of logins,
// admin actions and configuration changes is PRD-SEC-004's and RPT builds no second one - it owns
// the menu entry only. RPT owns no override and no action filter.

import { Router } from 'express';
import { answerFor } from '../../core/answer.js';
import { definePlugin } from '../../core/plugin-host.js';
import { registerProvider } from '../../core/providers.js';
import {
  declareRptKeys, registerRptPackValidation, keyCatalogueAsync, notStatedInSource,
} from './services/keys.js';
import { registerEventCodes, RPT_EVENT_CODES } from './services/notify.js';
import {
  saveDatasetAsync, datasetsAsync, runExtractAsync, retryRunAsync, runsAsync,
  dataDictionaryAsync, crmDatasetsAsync, qualityReportAsync, warehouseAccountAsync,
  EXTRACT_MODE, RUN_STATE, DATA_CLASS, FIELD_TREATMENT, NO_TIMESTAMP_TABLES,
} from './services/extracts.js';
import {
  saveKpiAsync, activateKpiAsync, retireKpiAsync, kpisAsync, kpiInForceAsync,
  exportCatalogueAsync, loadLogisticsKpisAsync, registerCatalogueHost, periodsAsync,
  executiveDashboardAsync, drillDownAsync, monthlyReportAsync, ga4VisitsAsync, KPI_STATE,
} from './services/kpi.js';
import {
  adminDashboardAsync, nativeReportAccessAsync, salesSummaryAsync, bestsellersAsync,
  neverPurchasedAsync, lowStockAsync, customerAndCountryReportsAsync, exportReportAsync,
  movementReportAsync, registerDashboardPanel, dashboardPanelsRegistered,
  NATIVE_REPORTS, DASHBOARD_WIDGET_ZONES,
} from './services/reports.js';
import {
  saveGroupAsync, groupsAsync, biLogAsync, openDashboardAsync, saveDashboardAsync,
  saveScheduleAsync, runScheduleAsync, schedulesAsync, deliveriesAsync, runAnalystQueryAsync,
  sqlManagerConnectionAsync, exportOptionsAsync, saveQueryAsync, commentOnQueryAsync,
  saveConsumerAsync, consumersAsync, deliverToConsumerAsync, saveConnectionAsync,
  connectionsAsync, powerBiStateAsync,
} from './services/delivery.js';
import {
  complianceMenuEntryAsync, loadAuditToWarehouseAsync, complianceCountsAsync,
  staffAccessReportAsync, selectPublicMetricAsync, publicMetricsAsync, buildPublicSnapshotAsync,
  publicPageAsync, operatorMetricsAsync, logisticsReportAsync, paymentsReportAsync,
  sellerReportAsync, fraudReportAsync, operationsDashboardAsync, importAdSpendAsync,
  adSpendAsync, adSpendImportsAsync, costDashboardAsync,
  demographicsAsync, abandonedCartAsync, campaignDashboardAsync, segmentationAsync,
  trendsAsync, egovReportAsync, engagementAdoptionAsync, uploadContextAsync,
  IMPORT_STATE, AD_SPEND_COLUMNS, AD_SPEND_UPLOAD_CONTEXT,
} from './services/dashboards.js';

const RPT_FEATURES = [
  'PRD-RPT-001', 'PRD-RPT-002', 'PRD-RPT-003', 'PRD-RPT-004', 'PRD-RPT-005', 'PRD-RPT-006',
  'PRD-RPT-007', 'PRD-RPT-008', 'PRD-RPT-009', 'PRD-RPT-010', 'PRD-RPT-011', 'PRD-RPT-012',
];
const HELD = {
  'PRD-RPT-002': ['PAID-STUB'],
  'PRD-RPT-008': ['PAID-STUB'],
  'PRD-RPT-010': ['PAID-STUB'],
  'PRD-RPT-011': ['PAID-STUB'],
  'PRD-RPT-012': ['FG-06', 'PAID-STUB'],
};

/** The two external systems, wired to their mocks (P-3). */
function registerExternalSystems(mocks) {
  const warehouse = mocks['Analytics.DataWarehouse'] ?? null;
  const bi = mocks['Analytics.BiPlatform'] ?? null;
  if (warehouse) {
    registerProvider('IC-RPT-01', {
      area: 'RPT',
      feature: 'PRD-RPT-003',
      name: 'the data warehouse staging area and its views (not named in the source, MG-12)',
      adapter: warehouse,
      operations: ['WriteStaging', 'ReadView', 'LoadView', 'GrantReadOnlyAccount'],
      fn: async ({ operation, ...args }) => {
        switch (operation) {
          case 'WriteStaging': {
            const out = await warehouse.writeStagingAsync(args);
            return { ok: out?.status === 'accepted', ...out };
          }
          case 'ReadView': {
            const out = await warehouse.readViewAsync(args);
            return { ok: true, ...out };
          }
          case 'LoadView': {
            const out = await warehouse.loadViewAsync(args);
            return { ok: out?.status === 'loaded', ...out };
          }
          case 'GrantReadOnlyAccount': {
            const out = await warehouse.grantReadOnlyAccountAsync(args);
            return { ok: Boolean(out?.account), ...out };
          }
          default: return { ok: false, message: `IC-RPT-01 has no operation ${operation}` };
        }
      },
    });
  }
  if (bi) {
    registerProvider('IC-RPT-03', {
      area: 'RPT',
      feature: 'PRD-RPT-002',
      name: 'the BI platform (licensed, not named in the source, KG-17)',
      adapter: bi,
      operations: [
        'ImportKpiCatalogue', 'GetMonthlyTemplate', 'SaveGroup', 'MapRoleToGroup', 'SaveDashboard',
        'OpenDashboard', 'SaveSchedule', 'Deliver', 'RunQuery', 'SaveQuery', 'CommentOnQuery', 'Export',
      ],
      fn: async ({ operation, ...args }) => {
        const call = {
          ImportKpiCatalogue: () => bi.importKpiCatalogueAsync(args),
          GetMonthlyTemplate: () => bi.getMonthlyTemplateAsync(args),
          SaveGroup: () => bi.saveGroupAsync(args),
          MapRoleToGroup: () => bi.mapRoleToGroupAsync(args),
          SaveDashboard: () => bi.saveDashboardAsync(args),
          OpenDashboard: () => bi.openDashboardAsync(args),
          SaveSchedule: () => bi.saveScheduleAsync(args),
          Deliver: () => bi.deliverAsync(args),
          RunQuery: () => bi.runQueryAsync(args),
          SaveQuery: () => bi.saveQueryAsync(args),
          CommentOnQuery: () => bi.commentOnQueryAsync(args),
          Export: () => bi.exportAsync(args),
        }[operation];
        if (!call) return { ok: false, message: `IC-RPT-03 has no operation ${operation}` };
        const out = await call();
        return { ok: out?.status !== 'refused' && out?.status !== 'failed', ...out };
      },
    });
  }
  return { warehouse: Boolean(warehouse), biPlatform: Boolean(bi) };
}

export default definePlugin({
  area: 'RPT',
  // after every module whose data it extracts, so their datasets exist when RPT installs
  startupOrder: 3900,
  async install(ctx) {
    const mocks = ctx.mocks ?? {};
    const external = registerExternalSystems(mocks);

    // the KPI catalogue host another module hands its own definitions to (BR-LOG-120)
    registerCatalogueHost();

    // the key catalogue (BR-RPT-060) and the one event code (section 11.2)
    declareRptKeys();
    registerRptPackValidation();
    registerEventCodes();

    // BR-RPT-001: a new panel goes in an admin widget zone, not in a native view
    registerDashboardPanel({
      feature: 'PRD-RPT-001',
      zone: 'admin_dashboard_top',
      title: 'Fast and slow movers',
      widgetSystemName: 'Widgets.Analytics.Movers',
    });

    const r = Router();
    const send = (fn) => async (req, res, next) => {
      // answerFor: a refusal buried inside an answer becomes the answer, never a stand-in for a list
      try { res.json(answerFor(await fn(req))); } catch (err) { next(err); }
    };

    /* ------------------------------------------- PRD-RPT-001 standard reports ---------- */
    r.get('/dashboard', send((req) => adminDashboardAsync({ customer: req.actor, storeId: req.storeId })));
    r.get('/native/access', send((req) => nativeReportAccessAsync({
      report: req.query.report, customer: req.actor,
    })));
    r.get('/native/sales-summary', send((req) => salesSummaryAsync({
      from: req.query.from ?? null,
      to: req.query.to ?? null,
      groupBy: req.query.groupBy ?? 'Day',
      orderStatus: req.query.orderStatus ?? null,
      paymentStatus: req.query.paymentStatus ?? null,
      customer: req.actor,
      storeId: req.storeId,
    })));
    r.get('/native/bestsellers', send((req) => bestsellersAsync({
      from: req.query.from ?? null, to: req.query.to ?? null, sortBy: req.query.sortBy ?? 'Quantity', customer: req.actor, storeId: req.storeId,
    })));
    r.get('/native/never-purchased', send((req) => neverPurchasedAsync({
      from: req.query.from ?? null, to: req.query.to ?? null, customer: req.actor, storeId: req.storeId,
    })));
    r.get('/native/low-stock', send((req) => lowStockAsync({ customer: req.actor, storeId: req.storeId })));
    r.get('/native/report', send((req) => customerAndCountryReportsAsync({
      report: req.query.report, from: req.query.from ?? null, to: req.query.to ?? null, customer: req.actor, storeId: req.storeId,
    })));
    r.get('/native/export', send((req) => exportReportAsync({
      report: req.query.report,
      format: req.query.format ?? 'xlsx',
      from: req.query.from ?? null,
      to: req.query.to ?? null,
      customer: req.actor,
      storeId: req.storeId,
    })));
    r.get('/movers', send((req) => movementReportAsync({
      from: req.query.from ?? null,
      to: req.query.to ?? null,
      sort: req.query.sort ?? 'desc',
      warehouseId: req.query.warehouseId ?? null,
      customer: req.actor,
      storeId: req.storeId,
    })));
    r.get('/panels', send(() => ({ ok: true, panels: dashboardPanelsRegistered(), zones: DASHBOARD_WIDGET_ZONES })));

    /* ------------------------------------------- PRD-RPT-002 the KPI framework -------- */
    r.get('/kpis', send((req) => kpisAsync({ status: req.query.status ?? null, owner: req.query.owner ?? null })));
    r.post('/kpis', send((req) => saveKpiAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/kpis/activate', send((req) => activateKpiAsync({ kpiId: req.body?.kpiId, customer: req.actor, storeId: req.storeId })));
    r.post('/kpis/retire', send((req) => retireKpiAsync({ kpiId: req.body?.kpiId, customer: req.actor, storeId: req.storeId })));
    r.get('/kpis/in-force', send((req) => kpiInForceAsync({ code: req.query.code, at: req.query.at ?? null })));
    r.post('/kpis/export', send((req) => exportCatalogueAsync({ storeId: req.storeId })));
    r.post('/kpis/load-logistics', send((req) => loadLogisticsKpisAsync({ customer: req.actor, storeId: req.storeId })));
    r.get('/periods', send((req) => periodsAsync({
      from: req.query.from, to: req.query.to, groupBy: req.query.groupBy ?? 'month', storeId: req.storeId,
    })));
    r.get('/dashboards/executive', send((req) => executiveDashboardAsync({
      from: req.query.from, to: req.query.to, groupBy: req.query.groupBy ?? 'month', storeId: req.storeId,
    })));
    r.get('/dashboards/drill-down', send((req) => drillDownAsync({
      code: req.query.code,
      path: req.query.path ? String(req.query.path).split(',') : [],
      from: req.query.from,
      to: req.query.to,
      storeId: req.storeId,
    })));
    r.get('/reports/monthly', send((req) => monthlyReportAsync({ month: req.query.month, storeId: req.storeId })));
    r.get('/visits', send((req) => ga4VisitsAsync({ from: req.query.from, to: req.query.to, storeId: req.storeId })));

    /* ------------------------------------------- PRD-RPT-003 the extracts ------------- */
    r.get('/datasets', send((req) => datasetsAsync({ storeId: req.storeId })));
    r.post('/datasets', send((req) => saveDatasetAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/extracts/run', send((req) => runExtractAsync({
      datasetId: req.body?.datasetId, customer: req.actor, manual: true, storeId: req.storeId,
    })));
    r.post('/extracts/retry', send((req) => retryRunAsync({ runId: req.body?.runId, customer: req.actor, storeId: req.storeId })));
    r.get('/extracts/runs', send((req) => runsAsync({
      datasetId: req.query.datasetId ?? null, status: req.query.status ?? null,
    })));
    r.get('/data-dictionary', send((req) => dataDictionaryAsync({
      datasetId: req.query.datasetId ?? null, customer: req.actor,
    })));
    r.get('/datasets/crm', send((req) => crmDatasetsAsync({ dataset: req.query.dataset ?? null, storeId: req.storeId })));
    r.get('/data-quality', send((req) => qualityReportAsync({
      runId: req.query.runId ?? null, datasetId: req.query.datasetId ?? null,
    })));
    r.post('/warehouse/account', send((req) => warehouseAccountAsync({
      platformName: req.body?.platformName, customer: req.actor, storeId: req.storeId,
    })));

    /* ------------------------------------------- PRD-RPT-004, 005 and 008 ------------- */
    r.get('/bi/groups', send(() => groupsAsync()));
    r.post('/bi/groups', send((req) => saveGroupAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/bi/log', send(() => biLogAsync()));
    r.post('/bi/dashboards', send((req) => saveDashboardAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/bi/dashboards/open', send((req) => openDashboardAsync({
      dashboard: req.body?.dashboard, rows: req.body?.rows ?? [], customer: req.actor, storeId: req.storeId,
    })));
    r.get('/schedules', send(() => schedulesAsync()));
    r.post('/schedules', send((req) => saveScheduleAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/schedules/run', send((req) => runScheduleAsync({ ...req.body, storeId: req.storeId })));
    r.get('/deliveries', send(() => deliveriesAsync()));
    r.post('/self-service/query', send((req) => runAnalystQueryAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/self-service/sql-manager', send((req) => sqlManagerConnectionAsync({ customer: req.actor, storeId: req.storeId })));
    r.get('/self-service/exports', send((req) => exportOptionsAsync({ storeId: req.storeId })));
    r.post('/self-service/saved-query', send((req) => saveQueryAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/self-service/saved-query/comment', send((req) => commentOnQueryAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/consumers', send(() => consumersAsync()));
    r.post('/consumers', send((req) => saveConsumerAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/consumers/deliver', send((req) => deliverToConsumerAsync({ ...req.body, storeId: req.storeId })));
    r.get('/bi/connections', send(() => connectionsAsync()));
    r.post('/bi/connections', send((req) => saveConnectionAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/bi/power-bi', send((req) => powerBiStateAsync({ storeId: req.storeId })));

    /* ------------------------------------------- PRD-RPT-006 compliance -------------- */
    r.get('/compliance', send((req) => complianceMenuEntryAsync({
      from: req.query.from ?? null, to: req.query.to ?? null, customer: req.actor, storeId: req.storeId,
    })));
    r.post('/compliance/load-audit', send((req) => loadAuditToWarehouseAsync({
      afterSequence: req.body?.afterSequence ?? 0, customer: req.actor, storeId: req.storeId,
    })));
    r.get('/compliance/counts', send((req) => complianceCountsAsync({
      from: req.query.from, to: req.query.to, regulator: req.query.regulator ?? null, customer: req.actor, storeId: req.storeId,
    })));
    r.get('/compliance/staff-access', send((req) => staffAccessReportAsync({
      from: req.query.from ?? null, to: req.query.to ?? null, staffEmail: req.query.staff ?? null, customer: req.actor, storeId: req.storeId,
    })));

    /* ------------------------------------------- PRD-RPT-007 the public page --------- */
    r.get('/public/metrics', send(() => publicMetricsAsync()));
    r.post('/public/metrics', send((req) => selectPublicMetricAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/public/snapshot', send((req) => buildPublicSnapshotAsync({ customer: req.actor, storeId: req.storeId })));
    r.get('/public/page', send((req) => publicPageAsync({ storeId: req.storeId })));

    /* ------------------------------------------- PRD-RPT-009 operator metrics ------- */
    r.get('/operator-metrics', send((req) => operatorMetricsAsync({
      from: req.query.from ?? null, to: req.query.to ?? null, operator: req.query.operator ?? null, customer: req.actor, storeId: req.storeId,
    })));

    /* ------------------------------------------- PRD-RPT-010 operational ----------- */
    r.get('/dashboards/logistics', send((req) => logisticsReportAsync({ from: req.query.from, to: req.query.to, storeId: req.storeId })));
    r.get('/dashboards/payments', send((req) => paymentsReportAsync({ from: req.query.from, to: req.query.to, storeId: req.storeId })));
    r.get('/dashboards/sellers', send((req) => sellerReportAsync({ from: req.query.from, to: req.query.to, storeId: req.storeId })));
    r.get('/dashboards/fraud', send((req) => fraudReportAsync({ from: req.query.from, to: req.query.to, storeId: req.storeId })));
    r.get('/dashboards/operations', send((req) => operationsDashboardAsync({ from: req.query.from, to: req.query.to, storeId: req.storeId })));

    /* ------------------------------------------- PRD-RPT-011 commerce ------------- */
    r.post('/ad-spend', send((req) => importAdSpendAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/ad-spend', send((req) => adSpendAsync({
      source: req.query.source ?? null, includeReplaced: req.query.includeReplaced === 'true',
    })));
    r.get('/ad-spend/imports', send(() => adSpendImportsAsync()));
    r.get('/ad-spend/upload-context', send(() => uploadContextAsync()));
    r.get('/dashboards/cost', send((req) => costDashboardAsync({ from: req.query.from, to: req.query.to, storeId: req.storeId })));
    r.get('/dashboards/demographics', send((req) => demographicsAsync({ from: req.query.from, to: req.query.to, storeId: req.storeId })));
    r.get('/dashboards/abandoned-carts', send((req) => abandonedCartAsync({ storeId: req.storeId })));
    r.get('/dashboards/campaigns', send((req) => campaignDashboardAsync({ from: req.query.from, to: req.query.to, storeId: req.storeId })));
    r.get('/dashboards/segmentation', send((req) => segmentationAsync({ from: req.query.from, to: req.query.to, storeId: req.storeId })));
    r.get('/dashboards/trends', send((req) => trendsAsync({ from: req.query.from, to: req.query.to, storeId: req.storeId })));

    /* ------------------------------------------- PRD-RPT-012 e-Government -------- */
    r.get('/dashboards/egov', send((req) => egovReportAsync({ from: req.query.from, to: req.query.to, storeId: req.storeId })));
    r.get('/dashboards/engagement', send((req) => engagementAdoptionAsync({ from: req.query.from, to: req.query.to, storeId: req.storeId })));

    /* ------------------------------------------- the module's own facts --------- */
    r.get('/keys', send(() => keyCatalogueAsync()));
    r.get('/states', send(() => ({
      ok: true,
      'SM-RPT-01': { states: Object.values(RUN_STATE), modes: Object.values(EXTRACT_MODE) },
      'SM-RPT-02': { states: Object.values(IMPORT_STATE), columns: AD_SPEND_COLUMNS },
      'SM-RPT-03': { states: Object.values(KPI_STATE) },
      dataClasses: Object.values(DATA_CLASS),
      fieldTreatments: Object.values(FIELD_TREATMENT),
      tablesWithoutUpdateTimestamp: NO_TIMESTAMP_TABLES,
      nativeReports: Object.keys(NATIVE_REPORTS),
      dashboardWidgetZones: DASHBOARD_WIDGET_ZONES,
      eventCodes: RPT_EVENT_CODES.map((e) => e.code),
      externalSystems: {
        dataWarehouse: { connected: external.warehouse, namedInSource: false, note: 'MG-12' },
        biPlatform: { connected: external.biPlatform, namedInSource: false, note: 'KG-17, licensed (PAID-STUB)' },
      },
      notStatedInSource: notStatedInSource(),
    })));

    ctx.addRouter('/api/analytics', r);

    ctx.declare({
      built: true,
      owns: RPT_FEATURES,
      builtFeatures: RPT_FEATURES,
      heldBy: ['PAID-STUB', 'FG-06'],
      heldFeatures: HELD,
      label: 'Prototype default - decision PAID-STUB pending',
      note: 'the native dashboard and reports used as delivered with one new panel in a widget zone, the fast and slow movers report on INV-013 data, a versioned KPI catalogue every dashboard figure comes from, extracts that read the SEC-004 change records where a table has no update timestamp and pseudonymise before anything leaves, a data dictionary and quality findings, BI groups with field and row security, schedules and authorised consumers, the compliance entry that opens the SEC-004 report, a suppressed-small-group public page, operator metrics, five operational dashboards and the commerce and marketing set - the warehouse and the BI platform are mocks, because the source names neither',
    });
  },
});
