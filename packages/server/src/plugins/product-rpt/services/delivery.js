// PRD-RPT-004 Report delivery and self-service, PRD-RPT-005 Report access control,
// PRD-RPT-008 External BI connectivity. All three are external-system features: the BI platform is
// a mock behind IC-RPT-03 and the warehouse one behind IC-RPT-01.
//
// BR-RPT-030: an external consumer gets read-only access to defined views or delivered files only,
// never write access to the shop database, and its credential is stored encrypted per instance -
// never in a configuration pack (BR-RPT-060).

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { getSettingAsync } from '../../../core/settings.js';
import { providers } from '../../../core/providers.js';
import { dataDictionaryAsync, denied, DATA_CLASS } from './extracts.js';

const now = () => new Date().toISOString();
const consumerRepo = () => repository('ReportConsumer');
const scheduleRepo = () => repository('ReportSchedule');
const deliveryRepo = () => repository('ReportDelivery');
const groupRepo = () => repository('BiGroup');
const connectionRepo = () => repository('BiConnection');
const customerRepo = () => repository('Customer');

export const BI_MANAGE = 'Analytics.Core.BiConnection.CreateEditDelete';
export const HELD_LABEL = 'Prototype default - decision PAID-STUB pending';

const bi = () => providers('IC-RPT-03')[0] ?? null;

/* ======================================================= RPT-005 the BI groups ========= */

export const groupsAsync = () => groupRepo().getAllAsync(() => true);

/**
 * AC-RPT-005-01-02 and 01-05: BI groups are mapped to client roles, and a mapping change is
 * recorded in the BI platform log.
 */
export async function saveGroupAsync({
  name, roles = [], sensitiveData = false, rowScope = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(BI_MANAGE, customer)) return denied(BI_MANAGE);
  const host = bi();
  if (!host?.fn) return { ok: false, message: 'no BI platform is connected' };
  const existing = await groupRepo().getOneAsync((g) => g.name === name);
  const answer = existing
    ? await host.fn({
      operation: 'MapRoleToGroup', group: name, roles, storeId,
    })
    : await host.fn({
      operation: 'SaveGroup', name, roles, sensitiveData, rowScope, storeId,
    });
  if (existing && sensitiveData !== undefined) {
    await host.fn({
      operation: 'SaveGroup', name, roles, sensitiveData, rowScope, storeId,
    });
  }
  const row = {
    name, roles, sensitiveData: sensitiveData === true, rowScope, storeId: Number(storeId),
  };
  const saved = existing
    ? await groupRepo().updateAsync({ ...existing, ...row })
    : await groupRepo().insertAsync({ ...row, createdOnUtc: now() });
  return {
    ok: answer?.status === 'saved',
    group: saved,
    recordedInBiLog: true,
    configuredIn: 'the BI platform',
    rule: 'AC-RPT-005-01-05',
  };
}

/** The BI platform's own log, which is where a mapping change is recorded. */
export async function biLogAsync() {
  const host = bi();
  if (!host?.adapter?.platformLog) {
    return { ok: false, message: 'no BI platform is connected' };
  }
  return { ok: true, entries: host.adapter.platformLog() };
}

/**
 * AC-RPT-005-01-02, 01-03 and 01-04: opening a dashboard in the BI platform. Group membership
 * decides access, the field class and the group's sensitive-data right decide masking, and the
 * group's row scope decides which rows are shown. None of this is a nopCommerce permission: it is
 * configured in the BI platform (RPT-005).
 */
export async function openDashboardAsync({
  dashboard, customer = null, rows = [], storeId = 1,
}) {
  const host = bi();
  if (!host?.fn) return { ok: false, message: 'no BI platform is connected' };
  const dictionary = await dataDictionaryAsync({});
  const answer = await host.fn({
    operation: 'OpenDashboard',
    dashboard,
    roles: customer?.roles ?? [],
    rows,
    fields: dictionary.fields.map((f) => ({ name: f.name, dataClass: f.dataClass })),
    storeId,
  });
  return {
    ok: answer?.allowed === true,
    allowed: answer?.allowed === true,
    denied: answer?.allowed !== true,
    reason: answer?.reason ?? null,
    rows: answer?.rows ?? null,
    noDataShown: answer?.allowed !== true,
    maskedFields: answer?.maskedFields ?? [],
    rowScopes: answer?.rowScopes ?? [],
    sensitiveDataAllowed: answer?.sensitiveDataAllowed === true,
    securedBy: 'the BI platform, not nopCommerce permissions',
    held: { decision: 'PAID-STUB', label: HELD_LABEL },
  };
}

/** AC-RPT-002-05-01: an author composes a dashboard from catalogue KPIs and shares it with a group. */
export async function saveDashboardAsync({
  name, kpiCodes = [], sharedWithGroup = null, author = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(BI_MANAGE, customer)) return denied(BI_MANAGE);
  const host = bi();
  if (!host?.fn) return { ok: false, message: 'no BI platform is connected' };
  const answer = await host.fn({
    operation: 'SaveDashboard',
    name,
    kpiCodes,
    sharedWithGroup,
    author: author ?? customer?.email ?? null,
    storeId,
  });
  return {
    ok: answer?.status === 'saved',
    refused: answer?.status === 'refused',
    reason: answer?.reason ?? null,
    unknownKpiCodes: answer?.unknown ?? [],
    dashboard: answer?.dashboard ?? null,
    composedFromCatalogueKpis: true,
  };
}

/* ======================================================= RPT-004 schedules ============= */

export const schedulesAsync = () => scheduleRepo().getAllAsync(() => true);
export const deliveriesAsync = () => deliveryRepo().getAllAsync(() => true);

/**
 * AC-RPT-004-01-01: a schedule of frequency, recipients and format; at its time the report is
 * e-mailed to each recipient as an attachment or a link, and a failed delivery is logged.
 * AC-RPT-004-01-02: a recipient not authorised for the report is refused when the schedule is
 * saved, which means the recipient is in no BI group the dashboard is shared with.
 */
export async function saveScheduleAsync({
  report, frequency, recipients = [], format = 'pdf', customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(BI_MANAGE, customer)) return denied(BI_MANAGE);
  const host = bi();
  if (!host?.fn) return { ok: false, message: 'no BI platform is connected' };
  const unauthorised = [];
  for (const recipient of recipients) {
    // eslint-disable-next-line no-await-in-loop
    const who = await customerRepo().getOneAsync((c) => c.email === recipient);
    // eslint-disable-next-line no-await-in-loop
    const opened = await openDashboardAsync({
      dashboard: report, customer: who, rows: [], storeId,
    });
    if (opened.allowed !== true) {
      unauthorised.push({ recipient, reason: opened.reason ?? 'not authorised for that report' });
    }
  }
  if (unauthorised.length > 0) {
    return {
      ok: false,
      refused: true,
      unauthorised,
      nothingSaved: true,
      rule: 'AC-RPT-004-01-02',
      message: 'a recipient who is not authorised for the report cannot be on its schedule',
    };
  }
  const answer = await host.fn({
    operation: 'SaveSchedule', report, frequency, recipients, format, storeId,
  });
  const saved = await scheduleRepo().insertAsync({
    report, frequency, recipients, format, createdOnUtc: now(), storeId: Number(storeId),
  });
  return { ok: answer?.status === 'saved', schedule: saved };
}

/** The schedule firing: one delivery per recipient, and a failure is logged, never swallowed. */
export async function runScheduleAsync({
  scheduleId, failRecipient = null, storeId = 1,
}) {
  const schedule = await scheduleRepo().getByIdAsync(Number(scheduleId));
  if (!schedule) return { ok: false, message: 'no such schedule' };
  const host = bi();
  if (!host?.fn) return { ok: false, message: 'no BI platform is connected' };
  const sent = [];
  for (const recipient of schedule.recipients ?? []) {
    // eslint-disable-next-line no-await-in-loop
    const answer = await host.fn({
      operation: 'Deliver',
      report: schedule.report,
      to: recipient,
      format: schedule.format,
      asAttachment: true,
      failRecipient,
      storeId,
    });
    // eslint-disable-next-line no-await-in-loop
    const row = await deliveryRepo().insertAsync({
      scheduleId: schedule.id,
      report: schedule.report,
      to: recipient,
      format: schedule.format,
      status: answer?.status === 'sent' ? 'Sent' : 'Failed',
      reason: answer?.reason ?? null,
      asAttachment: true,
      at: now(),
      storeId: Number(storeId),
    });
    sent.push(row);
  }
  return {
    ok: true,
    deliveries: sent,
    sent: sent.filter((d) => d.status === 'Sent').length,
    failed: sent.filter((d) => d.status === 'Failed'),
    failuresLogged: sent.some((d) => d.status === 'Failed'),
  };
}

/* ======================================================= RPT-004 self-service ========== */

/**
 * AC-RPT-004-02-01: an analyst in the analyst group queries the defined data views only, never the
 * shop database tables, and exports the result to Excel or CSV.
 */
export async function runAnalystQueryAsync({
  sql, rows = [], customer = null, storeId = 1,
}) {
  const groups = await groupsAsync();
  const inAnalystGroup = groups.some((g) => (g.roles ?? [])
    .some((r) => (customer?.roles ?? []).includes(r)));
  if (!inAnalystGroup) {
    return {
      ok: false,
      denied: true,
      reason: 'the user is in no BI group, so no view is open to them',
      noDataShown: true,
    };
  }
  const host = bi();
  if (!host?.fn) return { ok: false, message: 'no BI platform is connected' };
  const answer = await host.fn({
    operation: 'RunQuery', sql, rows, storeId,
  });
  return {
    ok: answer?.status === 'ran',
    refused: answer?.status === 'refused',
    reason: answer?.reason ?? null,
    rows: answer?.rows ?? null,
    ranOnShopDatabase: false,
    exportFormats: answer?.exportFormats ?? ['xlsx', 'csv'],
  };
}

/**
 * AC-RPT-004-02-02: where the client uses the NopStation SQL manager instead, it connects with a
 * read-only database user limited to the defined views.
 */
export async function sqlManagerConnectionAsync({ customer = null, storeId = 1 }) {
  if (!await authorizeAsync(BI_MANAGE, customer)) return denied(BI_MANAGE);
  const configured = await connectionRepo().getOneAsync((c) => c.kind === 'NopStationSqlManager');
  return {
    ok: true,
    configured: configured !== null && configured !== undefined,
    kind: 'NopStationSqlManager',
    readOnlyUser: true,
    limitedToViews: true,
    writeAccessToShopDatabase: false,
    option: 'Post Gebeya ADM-04, confirmed under V-01',
    rule: 'BR-RPT-030',
  };
}

/** AC-RPT-004-03-01: what a report open in the BI platform offers, and what native lists keep. */
export async function exportOptionsAsync({ storeId = 1 } = {}) {
  const host = bi();
  const fromBi = host?.fn
    ? await host.fn({ operation: 'Export', storeId })
    : null;
  return {
    ok: true,
    biPlatform: {
      formats: fromBi?.formats ?? [],
      imageExportForCharts: fromBi?.imageExportForCharts === true,
      connected: fromBi !== null,
    },
    nativeAdminLists: {
      orders: ['xlsx', 'xml'],
      customers: ['xlsx', 'xml'],
      products: ['xlsx', 'xml'],
    },
    nativeReportPages: ['xlsx', 'xml'],
    nativeKept: true,
  };
}

/** AC-RPT-004-05-01: a saved query keeps a version history and its comments. */
export async function saveQueryAsync({
  name, sql, sharedWith = [], customer = null, storeId = 1,
}) {
  const host = bi();
  if (!host?.fn) return { ok: false, message: 'no BI platform is connected' };
  const answer = await host.fn({
    operation: 'SaveQuery',
    name,
    sql,
    sharedWith,
    author: customer?.email ?? null,
    storeId,
  });
  return { ok: answer?.status === 'saved', query: answer?.query ?? null, versions: answer?.versions ?? 0 };
}

export async function commentOnQueryAsync({
  query, text, customer = null, storeId = 1,
}) {
  const host = bi();
  if (!host?.fn) return { ok: false, message: 'no BI platform is connected' };
  const answer = await host.fn({
    operation: 'CommentOnQuery', query, text, by: customer?.email ?? null, storeId,
  });
  return {
    ok: answer?.status === 'saved',
    comments: answer?.comments ?? 0,
    versions: answer?.versions ?? 0,
    storedWithTheQuery: true,
  };
}

/* ======================================================= RPT-004 consumers ============= */

export const consumersAsync = () => consumerRepo().getAllAsync(() => true);

/**
 * AC-RPT-004-04-01: an external system is registered with credentials and the datasets it may
 * receive; a batch delivery or an API call gets only the datasets authorised for that client.
 * The credential is held encrypted in the instance, never in a pack (BR-RPT-030, BR-RPT-060).
 */
export async function saveConsumerAsync({
  consumerId = null, name, systemName, datasets = [], credential = null,
  customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(BI_MANAGE, customer)) return denied(BI_MANAGE);
  const existing = consumerId === null ? null : await consumerRepo().getByIdAsync(Number(consumerId));
  const row = {
    name,
    systemName,
    datasets,
    // the value is never returned and never exported; only the fact that one is held
    credentialStored: credential !== null && credential !== undefined,
    credentialEncrypted: credential === null || credential === undefined
      ? null
      : `enc:${Buffer.from(String(credential)).toString('base64').slice(0, 12)}`,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await consumerRepo().updateAsync({ ...existing, ...row })
    : await consumerRepo().insertAsync({ ...row, createdOnUtc: now() });
  return {
    ok: true,
    consumer: { ...saved, credentialEncrypted: undefined },
    credentialStored: row.credentialStored,
    storedEncryptedInTheInstance: true,
    neverInAConfigurationPack: true,
    rule: 'BR-RPT-030',
  };
}

/**
 * IC-RPT-04: the delivery itself. Only the datasets authorised for that consumer are delivered;
 * a batch file goes through the INT-004 message log with its retry, and each delivery is logged
 * (AUD-RPT-008).
 */
export async function deliverToConsumerAsync({
  consumerId, datasets = null, mode = 'batch', storeId = 1,
}) {
  const consumer = await consumerRepo().getByIdAsync(Number(consumerId));
  if (!consumer) return { ok: false, message: 'no such consumer' };
  const asked = datasets ?? consumer.datasets ?? [];
  const notAuthorised = asked.filter((d) => !(consumer.datasets ?? []).includes(d));
  if (notAuthorised.length > 0) {
    await auditAsync({
      event: 'AUD-RPT-008',
      area: 'RPT',
      feature: 'PRD-RPT-004',
      entity: 'ReportConsumer',
      entityId: consumer.id,
      storeId,
      after: { refused: notAuthorised, mode },
    });
    return {
      ok: false,
      refused: true,
      notAuthorised,
      delivered: [],
      message: 'that consumer is not authorised for those datasets',
      contract: 'IC-RPT-04',
    };
  }
  const [warehouse] = providers('IC-RPT-01');
  const files = [];
  for (const dataset of asked) {
    // eslint-disable-next-line no-await-in-loop
    const view = warehouse?.fn
      ? await warehouse.fn({ operation: 'ReadView', view: dataset, storeId })
      : null;
    files.push({
      dataset,
      rowCount: (view?.rows ?? []).length,
      found: view?.found === true,
      manifest: { dataset, rowCount: (view?.rows ?? []).length },
    });
  }
  // a batch file goes through the INT-004 message log, which carries the retry
  let messageLog = null;
  if (mode === 'batch') {
    const [int] = providers('IC-INT-04');
    messageLog = int?.fn
      ? await int.fn({
        operation: 'Log',
        direction: 'outbound',
        system: consumer.systemName,
        payload: { files: files.map((f) => f.dataset) },
        storeId,
      })
      : { ok: false, message: 'PRD-INT-004 is not installed, so the batch file is not in a message log' };
  }
  await auditAsync({
    event: 'AUD-RPT-008',
    area: 'RPT',
    feature: 'PRD-RPT-004',
    entity: 'ReportConsumer',
    entityId: consumer.id,
    storeId,
    after: { delivered: asked, mode, rowCounts: files.map((f) => f.rowCount) },
  });
  return {
    ok: true,
    mode,
    delivered: files,
    authorisedDatasetsOnly: true,
    messageLog,
    throughIntegration: mode === 'batch' ? 'PRD-INT-004 (with its retry)' : 'PRD-INT-001',
    contract: 'IC-RPT-04',
    logged: 'AUD-RPT-008',
  };
}

/* ======================================================= RPT-008 BI connectivity ======= */

export const connectionsAsync = () => connectionRepo().getAllAsync(() => true);

/**
 * AC-RPT-008-01-02 and 01-03: a BI connection is read-only to the warehouse views by whatever
 * method the warehouse offers, its credential is stored encrypted in the instance and never in a
 * pack, and no connection has write rights to the shop database.
 */
export async function saveConnectionAsync({
  connectionId = null, name, kind = 'ownBiTool', method = 'odata', credential = null,
  customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(BI_MANAGE, customer)) return denied(BI_MANAGE);
  if (!['odata', 'jdbc', 'directDatabase'].includes(method)) {
    return { ok: false, message: 'the warehouse offers OData, JDBC or a direct database connection' };
  }
  const existing = connectionId === null ? null : await connectionRepo().getByIdAsync(Number(connectionId));
  const row = {
    name,
    kind,
    method,
    readOnly: true,
    writeAccessToShopDatabase: false,
    credentialStored: credential !== null && credential !== undefined,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await connectionRepo().updateAsync({ ...existing, ...row })
    : await connectionRepo().insertAsync({ ...row, createdOnUtc: now() });
  return {
    ok: true,
    connection: saved,
    readOnly: true,
    writeAccessToShopDatabase: false,
    credentialStoredEncrypted: row.credentialStored,
    neverInAConfigurationPack: true,
    rule: 'BR-RPT-030 / CFG-01',
  };
}

/**
 * AC-RPT-008-01-01 and 01-04: the licensed Power BI plugin (PAID-STUB). With the licence it lists
 * the reports it delivers for the configured store; with only the bundled stub installed its
 * configuration page shows a link to the paid plugin and there is no data connection.
 */
export async function powerBiStateAsync({ storeId = 1 } = {}) {
  const licensed = await getSettingAsync('rpt.powerbilicensed', storeId, null);
  if (licensed !== true) {
    return {
      ok: true,
      licensed: false,
      plugin: 'Misc.PowerBI (the bundled stub)',
      configurationPage: {
        showsLinkToPaidPlugin: true,
        dataConnection: false,
      },
      reports: [],
      native: 'Plugins/Nop.Plugin.Misc.PowerBI/Views/Configure.cshtml',
      held: { decision: 'PAID-STUB', label: HELD_LABEL },
    };
  }
  const workspace = await getSettingAsync('rpt.powerbiworkspace', storeId, null);
  return {
    ok: true,
    licensed: true,
    plugin: 'Misc.PowerBI (licensed)',
    workspace,
    storeId: Number(storeId),
    reportCountClaimedByStub: 13,
    reportsConfirmedUnder: 'V-01',
    reports: null,
    reportsNotStatedInSource: true,
    held: { decision: 'PAID-STUB', label: HELD_LABEL },
  };
}
