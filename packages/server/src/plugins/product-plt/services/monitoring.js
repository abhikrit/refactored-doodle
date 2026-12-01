// PRD-PLT-014 Instance health and SLA monitoring, PRD-PLT-016 Backup and disaster recovery.
//
// Spec: docs/prd/modules/PRD-PLT.md sections 7.14 and 7.16, IC-PLT-04, BR-PLT-003, BR-PLT-096.
//
// Both features are external-system features (P-3): the monitoring platform and the backup
// service are "not named in source", so each stands behind a mock adapter under packages/mocks
// and this service is the product side - the health endpoint (IC-PLT-04), the telemetry the
// product exports, the alert rules and the reports.

import { repository, plainRepository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { registerProvider, providers } from '../../../core/providers.js';
import { productRelease } from './promotion.js';

const now = () => new Date().toISOString();
const telemetryRepo = () => plainRepository('InstanceTelemetry');
const alertRuleRepo = () => repository('MonitoringAlertRule');
const alertRepo = () => plainRepository('MonitoringAlert');
const backupRepo = () => plainRepository('InstanceBackup');
const restoreRepo = () => plainRepository('RestoreTest');

export const RELEASES_VIEW = 'Platform.Core.Releases.View';
export const MANAGE_INSTANCE = 'Platform.Core.Instance.CreateEditDelete';

/** AC-PLT-014-01-03: the key transactions the chapter names. */
export const KEY_TRANSACTIONS = ['search', 'checkout', 'payment confirmation'];

/** AC-PLT-016-01-02: the native Maintenance > Backup database action is SQL Server only. */
export const PROVIDERS_WITHOUT_NATIVE_BACKUP = ['MySQL', 'PostgreSQL'];

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

const monitoringMock = () => providers('Platform.MonitoringPlatform')[0] ?? null;
const backupMock = () => providers('Platform.BackupService')[0] ?? null;

/** The mocks behind PLT-014 and PLT-016 (P-3). */
export function registerMonitoringAdapters(mocks = {}) {
  for (const systemName of ['Platform.MonitoringPlatform', 'Platform.BackupService']) {
    const adapter = mocks?.[systemName] ?? null;
    if (adapter) {
      registerProvider(systemName, {
        owner: 'Product.PLT',
        feature: systemName === 'Platform.BackupService' ? 'PRD-PLT-016' : 'PRD-PLT-014',
        external: true,
        ...adapter,
      });
    }
  }
  return providers('Platform.MonitoringPlatform').length > 0;
}

/* ------------------------------------------------------------- IC-PLT-04 the health route --- */

/**
 * AC-PLT-014-01-01: the health endpoint returns the status of the database connection, the cache,
 * the scheduled-task runner (last success time of each enabled task), the queued-e-mail backlog
 * and the product release version, with no personal data. Access is by token or IP allow-list;
 * the native keepalive route stays for liveness.
 */
export async function healthAsync({
  token = null, remoteIp = null, storeId = 1,
} = {}) {
  const expected = await getSettingAsync('plt.health.token', 0, null);
  const allowList = await getSettingAsync('plt.health.allowedips', 0, null);
  const byToken = expected !== null && token !== null && token === expected;
  const byIp = Array.isArray(allowList) && remoteIp !== null && allowList.includes(remoteIp);
  if (!byToken && !byIp) {
    return {
      ok: false,
      unauthorised: true,
      status: 401,
      message: 'The health endpoint is reached with the configured token or from an allow-listed address.',
      contract: 'IC-PLT-04',
      ...(expected === null && allowList === null
        ? { _notStatedInSource: 'plt.health.token (secret) and plt.health.allowedips - "Not stated" in PRD-PLT section 10.2; the instance enters them' }
        : {}),
    };
  }

  const tasks = await repository('ScheduleTask').getAllAsync();
  const queuedEmails = await repository('MessageDelivery').getAllAsync(
    (d) => d.channel === 'email' && ['Queued', 'Pending'].includes(d.status),
  );
  const components = {
    database: { status: 'up', note: 'the in-memory repository answers (prototype deviation P-4)' },
    cache: { status: 'up', note: 'the settings cache answers' },
    scheduledTaskRunner: {
      status: 'up',
      tasks: tasks.filter((t) => t.enabled !== false).map((t) => ({
        systemName: t.systemName ?? t.name ?? null,
        lastSuccessUtc: t.lastSuccessUtc ?? t.lastEndUtc ?? null,
      })),
    },
    queuedEmailBacklog: { status: queuedEmails.length > 0 ? 'backlog' : 'clear', count: queuedEmails.length },
  };
  return {
    ok: true,
    status: 200,
    components,
    releaseVersion: productRelease(),
    personalDataIncluded: false,
    nativeLivenessRoute: '/keepalive/index',
    contract: 'IC-PLT-04',
    authorisedBy: byToken ? 'token' : 'ip allow-list',
  };
}

/* -------------------------------------------------------------------------- telemetry ------ */

/**
 * AC-PLT-014-01-02 and 01-03: request telemetry and key-transaction latency are exported to the
 * monitoring platform, which holds the dashboards.
 */
export async function recordTelemetryAsync({
  instanceCode, kind = 'request', route = null, transaction = null, status = 200, ms = 0, occurredOnUtc = null,
}) {
  const row = await telemetryRepo().insertAsync({
    instanceCode,
    kind,
    route,
    transaction,
    status,
    ms,
    occurredOnUtc: occurredOnUtc ?? now(),
  });
  const mock = monitoringMock();
  const exported = mock ? await mock.exportTelemetryAsync({ ...row }) : null;
  return { ok: true, sample: row, exported: Boolean(exported) };
}

const percentile = (values, p) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)];
};

/** AC-PLT-014-01-02: page views, API calls, error rates and response-time percentiles. */
export async function usageDashboardAsync({
  customer = null, fromUtc = null, toUtc = null,
} = {}) {
  if (!await authorizeAsync(RELEASES_VIEW, customer)) return denied(RELEASES_VIEW);
  const all = await telemetryRepo().getAllAsync();
  const rows = all.filter((r) => (fromUtc ? r.occurredOnUtc >= fromUtc : true)
    && (toUtc ? r.occurredOnUtc <= toUtc : true));
  const byInstance = {};
  for (const row of rows) {
    const bucket = byInstance[row.instanceCode] ?? {
      pageViews: 0, apiCalls: 0, errors: 0, requests: 0, times: [],
    };
    if (row.kind === 'page') bucket.pageViews += 1;
    if (row.kind === 'api') bucket.apiCalls += 1;
    if (Number(row.status) >= 500) bucket.errors += 1;
    bucket.requests += 1;
    bucket.times.push(Number(row.ms) || 0);
    byInstance[row.instanceCode] = bucket;
  }
  return {
    ok: true,
    heldBy: 'the monitoring platform (external, not named)',
    perInstance: Object.fromEntries(Object.entries(byInstance).map(([code, b]) => [code, {
      pageViews: b.pageViews,
      apiCalls: b.apiCalls,
      errorRate: b.requests === 0 ? 0 : Number((b.errors / b.requests).toFixed(4)),
      responseTimeMs: { p50: percentile(b.times, 50), p95: percentile(b.times, 95), p99: percentile(b.times, 99) },
    }])),
  };
}

/** AC-PLT-014-01-03: the latency of each key transaction per instance over a chosen period. */
export async function performanceDashboardAsync({
  customer = null, fromUtc = null, toUtc = null,
} = {}) {
  if (!await authorizeAsync(RELEASES_VIEW, customer)) return denied(RELEASES_VIEW);
  const rows = (await telemetryRepo().getAllAsync())
    .filter((r) => r.transaction && KEY_TRANSACTIONS.includes(r.transaction))
    .filter((r) => (fromUtc ? r.occurredOnUtc >= fromUtc : true)
      && (toUtc ? r.occurredOnUtc <= toUtc : true));
  const perInstance = {};
  for (const row of rows) {
    perInstance[row.instanceCode] = perInstance[row.instanceCode] ?? {};
    const bucket = perInstance[row.instanceCode][row.transaction] ?? [];
    bucket.push(Number(row.ms) || 0);
    perInstance[row.instanceCode][row.transaction] = bucket;
  }
  return {
    ok: true,
    period: { fromUtc, toUtc },
    keyTransactions: KEY_TRANSACTIONS,
    perInstance: Object.fromEntries(Object.entries(perInstance).map(([code, byTx]) => [code,
      Object.fromEntries(Object.entries(byTx).map(([tx, times]) => [tx, {
        samples: times.length, p50: percentile(times, 50), p95: percentile(times, 95),
      }]))])),
  };
}

/* ----------------------------------------------------------------------- alert rules ------- */

/**
 * AC-PLT-014-01-04: an alert rule with a threshold; when the metric crosses it the monitoring
 * platform raises an alert to the configured recipients. Thresholds are client settings with no
 * stated default.
 */
export async function saveAlertRuleAsync({
  metric, threshold = undefined, comparison = 'greater-than', recipients = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(MANAGE_INSTANCE, customer)) return denied(MANAGE_INSTANCE);
  if (!metric) return { ok: false, message: 'the metric is required' };
  const settingKey = `plt.monitoring.threshold.${metric}`;
  const configured = threshold === undefined ? await getSettingAsync(settingKey, storeId, null) : threshold;
  if (configured === null || configured === undefined) {
    return {
      ok: false,
      message: `No threshold is configured for ${metric} and the sources state none.`,
      settingKey,
      _notStatedInSource: `${settingKey} - PRD-PLT section 10.2 states the alert thresholds are client settings, "Not stated" for both clients`,
    };
  }
  const existing = await alertRuleRepo().getOneAsync((r) => r.metric === metric);
  const row = {
    metric,
    threshold: configured,
    comparison,
    recipients: recipients ?? await getSettingAsync('plt.monitoring.alertrecipients', storeId, []),
    settingKey,
    isActive: true,
  };
  const saved = existing
    ? await alertRuleRepo().updateAsync({ ...existing, ...row })
    : await alertRuleRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, rule: saved };
}

export const alertRulesAsync = () => alertRuleRepo().getAllAsync();
export const alertsAsync = () => alertRepo().getAllAsync();

/** AC-PLT-014-01-04: the metric is measured and the platform raises the alert. */
export async function evaluateMetricAsync({ metric, measured, instanceCode = null }) {
  const rule = await alertRuleRepo().getOneAsync((r) => r.metric === metric && r.isActive !== false);
  if (!rule) return { ok: true, raised: false, message: `no alert rule for ${metric}` };
  const crossed = rule.comparison === 'less-than'
    ? Number(measured) < Number(rule.threshold)
    : Number(measured) > Number(rule.threshold);
  if (!crossed) {
    return {
      ok: true, raised: false, metric, measured, threshold: rule.threshold,
    };
  }
  const mock = monitoringMock();
  const answer = mock
    ? await mock.raiseAlertAsync({
      rule: metric, metric, measured, threshold: rule.threshold, recipients: rule.recipients, instanceCode,
    })
    : null;
  const row = await alertRepo().insertAsync({
    metric,
    measured,
    threshold: rule.threshold,
    recipients: rule.recipients,
    instanceCode,
    raisedBy: 'the monitoring platform (external)',
    raisedOnUtc: now(),
  });
  return {
    ok: true, raised: true, alert: row, platformAnswer: answer, recipients: rule.recipients,
  };
}

/**
 * AC-PLT-014-02-01: the operator cross-client view reads only the monitoring data each instance
 * exported; client staff cannot open it and no instance stores another client's data.
 */
export async function crossClientViewAsync({ customer = null } = {}) {
  const permission = MANAGE_INSTANCE;
  if (!await authorizeAsync(permission, customer)) return denied(permission);
  const telemetry = await telemetryRepo().getAllAsync();
  const instances = await repository('InstanceProfile').getAllAsync();
  const perInstance = instances.map((i) => {
    const rows = telemetry.filter((t) => t.instanceCode === i.instanceCode);
    return {
      instanceCode: i.instanceCode,
      clientCode: i.clientCode,
      role: i.role,
      status: i.status,
      releaseVersion: i.releaseVersion,
      samples: rows.length,
      errorRate: rows.length === 0
        ? 0
        : Number((rows.filter((r) => Number(r.status) >= 500).length / rows.length).toFixed(4)),
    };
  });
  return {
    ok: true,
    openedBy: 'the platform operator',
    source: 'monitoring data exported by each instance',
    readsInstanceDatabases: false,
    instances: perInstance,
    clients: [...new Set(perInstance.map((p) => p.clientCode))],
    rule: 'BR-PLT-003',
  };
}

/* ------------------------------------------------------- PRD-PLT-016 backup and recovery --- */

/**
 * AC-PLT-016-01-01: a scheduled backup runs at the database or hosting layer; the storefront and
 * admin keep working and no user is locked out.
 */
export async function takeBackupAsync({
  instanceCode, kind = 'scheduled', verify = false, customer = null, storeId = 1, duringTradingHours = true,
}) {
  if (customer !== null && !await authorizeAsync(MANAGE_INSTANCE, customer)) return denied(MANAGE_INSTANCE);
  const mock = backupMock();
  if (!mock) return { ok: false, message: 'the backup service is not configured' };
  let answer;
  try {
    answer = await mock.runBackupAsync({ instanceCode, kind, duringTradingHours });
  } catch (err) {
    const failed = await backupRepo().insertAsync({
      instanceCode,
      kind,
      status: 'failed',
      reference: null,
      sizeBytes: null,
      error: err.message,
      takenOnUtc: now(),
      verified: false,
    });
    const alert = await evaluateBackupFailureAsync({ backup: failed, instanceCode });
    return {
      ok: false, backup: failed, alertRaised: alert.raised === true, alert,
    };
  }
  const row = await backupRepo().insertAsync({
    instanceCode,
    kind,
    status: answer.status === 'succeeded' ? 'succeeded' : answer.status,
    reference: answer.reference,
    sizeBytes: answer.sizeBytes,
    takenOnUtc: answer.startedAt ?? now(),
    databaseName: `nop_${String(instanceCode ?? '').toLowerCase()}`,
    storefrontAvailable: answer.applicationLocked !== true,
    adminAvailable: answer.applicationLocked !== true,
    usersLockedOut: answer.applicationLocked === true,
    runsAt: 'the database or hosting layer',
    verified: false,
  });
  let verified = false;
  if (verify) {
    const check = await mock.verifyBackupAsync({ reference: answer.reference });
    verified = check.status === 'verified';
    await backupRepo().updateAsync({ ...row, verified });
  }
  await auditAsync({
    event: 'AUD-PLT-001',
    area: 'PLT',
    feature: 'PRD-PLT-016',
    entity: 'InstanceBackup',
    entityId: row.id,
    actor: customer?.email ?? 'the backup service',
    after: { status: row.status, reference: row.reference, verified },
    note: `${kind} backup`,
    storeId,
  });
  return {
    ok: true,
    backup: { ...row, verified },
    verified,
    storefrontAvailable: row.storefrontAvailable,
    adminAvailable: row.adminAvailable,
    usersLockedOut: row.usersLockedOut,
  };
}

export const backupAsync = (id) => backupRepo().getByIdAsync(id);
export const backupsAsync = () => backupRepo().getAllAsync();

async function evaluateBackupFailureAsync({ backup, instanceCode }) {
  const mock = monitoringMock();
  const recipients = await getSettingAsync('plt.monitoring.alertrecipients', 0, []);
  const answer = mock
    ? await mock.raiseAlertAsync({
      rule: 'backup failed', metric: 'backup', measured: backup.status, threshold: 'succeeded', recipients, instanceCode,
    })
    : null;
  const row = await alertRepo().insertAsync({
    metric: 'backup',
    measured: backup.status,
    threshold: 'succeeded',
    recipients,
    instanceCode,
    raisedBy: 'the monitoring platform (external)',
    raisedOnUtc: now(),
  });
  return { raised: true, alert: row, platformAnswer: answer };
}

/**
 * AC-PLT-016-01-02: on MySQL or PostgreSQL the native Maintenance > Backup database action is not
 * offered, because those providers throw "does not support backup"; backups come from the
 * external backup service only.
 */
export async function nativeBackupActionAsync({ dataProvider = null, storeId = 1 } = {}) {
  const provider = dataProvider ?? await getSettingAsync('plt.dataprovider', 0, 'SqlServer');
  const unsupported = PROVIDERS_WITHOUT_NATIVE_BACKUP.includes(provider);
  return {
    ok: true,
    dataProvider: provider,
    offered: !unsupported,
    nativeError: unsupported ? `${provider} does not support backup` : null,
    backupsProvidedBy: unsupported ? 'the external backup service only' : 'the native action or the external backup service',
    screen: 'Admin - System - Maintenance - Backup database',
  };
}

/**
 * AC-PLT-016-02-01: a failover test restores the instance on the recovery site from the latest
 * backup, runs the smoke tests and records the measured recovery time and data loss.
 */
export async function runFailoverTestAsync({
  instanceCode, site, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(MANAGE_INSTANCE, customer)) return denied(MANAGE_INSTANCE);
  const backups = (await backupRepo().getAllAsync())
    .filter((b) => b.instanceCode === instanceCode && b.status === 'succeeded')
    .sort((a, b) => String(b.takenOnUtc).localeCompare(String(a.takenOnUtc)));
  const latest = backups[0] ?? null;
  if (!latest) return { ok: false, message: `no successful backup for ${instanceCode}` };
  const mock = backupMock();
  const answer = await mock.restoreToRecoverySiteAsync({ site, reference: latest.reference });
  const row = await restoreRepo().insertAsync({
    instanceCode,
    site,
    fromBackupReference: latest.reference,
    result: answer.smokeTests === 'passed' ? 'passed' : 'failed',
    smokeTests: answer.smokeTests,
    recoveryTimeMinutes: answer.recoveryTimeMinutes,
    dataLossMinutes: answer.dataLossMinutes,
    testedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-PLT-001',
    area: 'PLT',
    feature: 'PRD-PLT-016',
    entity: 'RestoreTest',
    entityId: row.id,
    actor: customer?.email ?? null,
    after: { result: row.result, recoveryTimeMinutes: row.recoveryTimeMinutes, dataLossMinutes: row.dataLossMinutes },
    storeId,
  });
  return { ok: true, test: row };
}

export const restoreTestsAsync = () => restoreRepo().getAllAsync();

/**
 * AC-PLT-016-03-01: the backup report lists each backup (time, size, success or failure) and the
 * date and result of the last restore test; failures raise an alert.
 */
export async function backupReportAsync({ customer = null, instanceCode = null } = {}) {
  if (!await authorizeAsync(RELEASES_VIEW, customer)) return denied(RELEASES_VIEW);
  const backups = (await backupRepo().getAllAsync())
    .filter((b) => (instanceCode ? b.instanceCode === instanceCode : true));
  const tests = (await restoreRepo().getAllAsync())
    .filter((t) => (instanceCode ? t.instanceCode === instanceCode : true))
    .sort((a, b) => String(b.testedOnUtc).localeCompare(String(a.testedOnUtc)));
  const failures = backups.filter((b) => b.status !== 'succeeded');
  const alerts = (await alertRepo().getAllAsync()).filter((a) => a.metric === 'backup');
  return {
    ok: true,
    backups: backups.map((b) => ({
      instanceCode: b.instanceCode,
      kind: b.kind,
      takenOnUtc: b.takenOnUtc,
      sizeBytes: b.sizeBytes,
      status: b.status,
      verified: b.verified === true,
    })),
    lastRestoreTest: tests[0]
      ? { testedOnUtc: tests[0].testedOnUtc, result: tests[0].result, recoveryTimeMinutes: tests[0].recoveryTimeMinutes, dataLossMinutes: tests[0].dataLossMinutes }
      : null,
    failures: failures.length,
    alertsRaised: alerts.length,
    producedBy: 'the backup and disaster-recovery service (external)',
  };
}
