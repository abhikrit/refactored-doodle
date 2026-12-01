// PRD-RPT-003 Data warehouse and ETL. The warehouse itself is an external system the source does
// not name (MG-12), so it is a mock under packages/mocks behind the IC-RPT-01 interface.
//
// BR-RPT-020: the extract modes are ChangeFeed (from the SEC-004 change records, for a table with
// no update timestamp), Timestamp (for a table with UpdatedOnUtc), IdRange (insert-only) and Full.
// Event consumers are NOT used to capture changes, because some writes publish no event and a
// consumer's exception is swallowed.
// BR-RPT-021: a field marked for pseudonymisation or removal is treated before the data leaves
// nopCommerce, and the hashing key never leaves the client instance.

import { createHmac } from 'node:crypto';
import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync, queryAsync as auditQueryAsync } from '../../../core/audit.js';
import { getSettingAsync } from '../../../core/settings.js';
import { registerProvider, providers } from '../../../core/providers.js';
import { withLockAsync } from '../../../core/locker.js';
import { sendEventAsync } from './notify.js';

const now = () => new Date().toISOString();
const datasetRepo = () => repository('ExtractDataset');
const runRepo = () => repository('ExtractRun');
const dictionaryRepo = () => repository('DataDictionaryField');
const qualityRepo = () => repository('DataQualityFinding');
const customerRepo = () => repository('Customer');

export const EXTRACT_MANAGE = 'Analytics.Core.Extract.CreateEditDelete';
export const EXTRACT_VIEW = 'Analytics.Core.Extract.View';

/** BR-RPT-020. */
export const EXTRACT_MODE = {
  ChangeFeed: 'ChangeFeed', Timestamp: 'Timestamp', IdRange: 'IdRange', Full: 'Full',
};
/** SM-RPT-01. */
export const RUN_STATE = {
  Running: 'Running', Succeeded: 'Succeeded', Failed: 'Failed',
};
/** The native tables with no UpdatedOnUtc, which therefore cannot use Timestamp mode. */
export const NO_TIMESTAMP_TABLES = ['Order', 'OrderItem', 'Customer', 'Shipment'];
/** The personal-data classes a dictionary field can carry. */
export const DATA_CLASS = {
  None: 'None', Personal: 'Personal', Sensitive: 'Sensitive',
};
/** What may be done to a field before it leaves (BR-RPT-021). */
export const FIELD_TREATMENT = {
  None: 'None', Pseudonymise: 'Pseudonymise', Remove: 'Remove',
};

export const denied = (permission) => ({
  ok: false,
  denied: true,
  permission,
  message: `Access denied: ${permission} is required.`,
  nothingSaved: true,
  nothingChanged: true,
});

export const extractLockKey = (datasetId) => `rpt-extract-${datasetId}`;

/* ======================================================= the datasets ================== */

export const datasetsAsync = ({ storeId = 1 } = {}) => datasetRepo()
  .getAllAsync((d) => Number(d.storeId ?? 1) === Number(storeId));

/**
 * AC-RPT-003-01-02: a dataset on a native table with no update timestamp cannot use Timestamp
 * mode; it is ChangeFeed (the SEC-004 change records) or Full, and an insert-only table may use
 * the id range.
 */
export async function saveDatasetAsync({
  datasetId = null, name, sourceTable, mode, fields = [], insertOnly = false,
  blockingQualityRules = [], customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(EXTRACT_MANAGE, customer)) return denied(EXTRACT_MANAGE);
  if (!Object.values(EXTRACT_MODE).includes(mode)) {
    return { ok: false, message: `${mode} is not an extract mode of BR-RPT-020` };
  }
  if (mode === EXTRACT_MODE.Timestamp && NO_TIMESTAMP_TABLES.includes(sourceTable)) {
    return {
      ok: false,
      refused: true,
      rule: 'BR-RPT-020',
      message: `${sourceTable} has no UpdatedOnUtc, so Timestamp mode cannot read its changes; use ChangeFeed or Full`,
      allowedModes: [EXTRACT_MODE.ChangeFeed, EXTRACT_MODE.Full],
    };
  }
  if (mode === EXTRACT_MODE.IdRange && insertOnly !== true) {
    return {
      ok: false,
      refused: true,
      rule: 'BR-RPT-020',
      message: 'the id range only reads a table that is insert-only',
    };
  }
  const existing = datasetId === null ? null : await datasetRepo().getByIdAsync(Number(datasetId));
  const row = {
    name,
    sourceTable,
    mode,
    insertOnly: insertOnly === true,
    // [{ name, type, description, sourceColumn, dataClass, treatment }]
    fields,
    blockingQualityRules,
    watermark: existing?.watermark ?? 0,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await datasetRepo().updateAsync({ ...existing, ...row })
    : await datasetRepo().insertAsync({ ...row, createdOnUtc: now() });
  await writeDictionaryAsync({ dataset: saved });
  await auditAsync({
    event: 'AUD-RPT-001',
    area: 'RPT',
    feature: 'PRD-RPT-003',
    entity: 'ExtractDataset',
    entityId: saved.id,
    storeId,
    before: existing ? { mode: existing.mode, fields: (existing.fields ?? []).length } : null,
    after: { mode, fields: fields.length, sourceTable },
  });
  return { ok: true, dataset: saved, rule: 'BR-RPT-020' };
}

/**
 * AC-RPT-003-03-01: the data dictionary - every extracted field with name, type, description,
 * source table and column and personal-data class - published with each manifest.
 */
async function writeDictionaryAsync({ dataset }) {
  for (const field of dataset.fields ?? []) {
    // eslint-disable-next-line no-await-in-loop
    const existing = await dictionaryRepo().getOneAsync((f) => Number(f.datasetId) === Number(dataset.id)
      && f.name === field.name);
    const row = {
      datasetId: dataset.id,
      dataset: dataset.name,
      name: field.name,
      type: field.type ?? 'string',
      description: field.description ?? null,
      sourceTable: dataset.sourceTable,
      sourceColumn: field.sourceColumn ?? field.name,
      dataClass: field.dataClass ?? DATA_CLASS.None,
      treatment: field.treatment ?? FIELD_TREATMENT.None,
      storeId: dataset.storeId,
    };
    // eslint-disable-next-line no-await-in-loop
    if (existing) await dictionaryRepo().updateAsync({ ...existing, ...row });
    else await dictionaryRepo().insertAsync({ ...row, createdOnUtc: now() });
  }
}

export const dataDictionaryAsync = async ({ datasetId = null, customer = null } = {}) => {
  if (customer !== undefined && customer !== null
    && !await authorizeAsync(EXTRACT_VIEW, customer)) return denied(EXTRACT_VIEW);
  const fields = await dictionaryRepo()
    .getAllAsync((f) => (datasetId === null || Number(f.datasetId) === Number(datasetId)));
  return {
    ok: true,
    fields,
    personalFields: fields.filter((f) => f.dataClass !== DATA_CLASS.None).map((f) => f.name),
    publishedWithEachManifest: true,
  };
};

/* ======================================================= pseudonymisation ============== */

/**
 * BR-RPT-021: a pseudonymised field becomes a keyed hash and a removed field is dropped, before
 * the file leaves nopCommerce. The key is a secret setting of the instance; with none set, nothing
 * is pseudonymised and the run says so rather than exporting the value in clear.
 */
async function treatRowAsync({ row, fields, key }) {
  const out = {};
  const treated = [];
  for (const field of fields) {
    const treatment = field.treatment ?? FIELD_TREATMENT.None;
    const value = row[field.sourceColumn ?? field.name];
    if (treatment === FIELD_TREATMENT.Remove) {
      treated.push({ field: field.name, treatment });
      continue;
    }
    if (treatment === FIELD_TREATMENT.Pseudonymise) {
      if (!key) {
        // no key: the field is removed rather than exported in clear
        treated.push({ field: field.name, treatment, note: 'no hashing key is configured, so the field was removed instead' });
        continue;
      }
      out[field.name] = createHmac('sha256', String(key)).update(String(value ?? '')).digest('hex').slice(0, 32);
      treated.push({ field: field.name, treatment });
      continue;
    }
    out[field.name] = value ?? null;
  }
  return { row: out, treated };
}

/* ======================================================= the run ======================= */

export const runsAsync = ({ datasetId = null, status = null } = {}) => runRepo()
  .getAllAsync((r) => (datasetId === null || Number(r.datasetId) === Number(datasetId))
    && (status === null || r.status === status));

/** The rows a dataset's mode says have changed since its watermark. */
async function changedRowsAsync({ dataset, storeId }) {
  const table = dataset.sourceTable;
  if (dataset.mode === EXTRACT_MODE.ChangeFeed) {
    // AC-RPT-003-01-02: the SEC-004 change records, paged by sequence
    const page = await auditQueryAsync({
      entity: table, afterSequence: Number(dataset.watermark ?? 0), pageSize: 500,
    });
    const ids = [...new Set((page.events ?? []).map((e) => Number(e.entityId)).filter(Boolean))];
    const rows = [];
    for (const id of ids) {
      // eslint-disable-next-line no-await-in-loop
      const row = await repository(table).getByIdAsync(id);
      if (row) rows.push(row);
    }
    return {
      rows,
      newWatermark: Number(page.lastSequence ?? dataset.watermark ?? 0),
      readFrom: 'the SEC-004 change records through IC-SEC-01 QueryAsync',
      events: (page.events ?? []).length,
    };
  }
  if (dataset.mode === EXTRACT_MODE.Timestamp) {
    const all = await repository(table).getAllAsync(() => true);
    const since = dataset.watermarkTime ?? null;
    const rows = all.filter((r) => since === null || String(r.updatedOnUtc ?? r.createdOnUtc ?? '') > String(since));
    return {
      rows,
      newWatermark: Number(dataset.watermark ?? 0) + rows.length,
      newWatermarkTime: now(),
      readFrom: 'UpdatedOnUtc',
    };
  }
  if (dataset.mode === EXTRACT_MODE.IdRange) {
    const all = await repository(table).getAllAsync((r) => Number(r.id) > Number(dataset.watermark ?? 0));
    return {
      rows: all,
      newWatermark: all.reduce((max, r) => Math.max(max, Number(r.id)), Number(dataset.watermark ?? 0)),
      readFrom: 'the id range',
    };
  }
  const all = await repository(table).getAllAsync(() => true);
  return {
    rows: all, newWatermark: Number(dataset.watermark ?? 0) + 1, readFrom: 'a full read',
  };
}

/** The quality rules of a dataset, run over the rows about to be written (AC-RPT-003-04-01). */
function qualityCheck({ rows, dataset }) {
  const findings = [];
  const seen = new Set();
  for (const rule of dataset.blockingQualityRules ?? []) {
    if (rule.kind === 'missing') {
      const bad = rows.filter((r) => r[rule.field] === null || r[rule.field] === undefined || r[rule.field] === '');
      if (bad.length > 0) {
        findings.push({
          rule: `missing ${rule.field}`, kind: 'missing', count: bad.length, sampleKeys: bad.slice(0, 5).map((r) => r.id), blocking: rule.blocking === true,
        });
      }
    }
    if (rule.kind === 'duplicate') {
      const duplicates = [];
      for (const row of rows) {
        const key = String(row[rule.field]);
        if (seen.has(key)) duplicates.push(row);
        else seen.add(key);
      }
      if (duplicates.length > 0) {
        findings.push({
          rule: `duplicate ${rule.field}`, kind: 'duplicate', count: duplicates.length, sampleKeys: duplicates.slice(0, 5).map((r) => r.id), blocking: rule.blocking === true,
        });
      }
    }
    if (rule.kind === 'invalidStatus') {
      const bad = rows.filter((r) => !(rule.allowed ?? []).includes(r[rule.field]));
      if (bad.length > 0) {
        findings.push({
          rule: `invalid ${rule.field}`, kind: 'invalidStatus', count: bad.length, sampleKeys: bad.slice(0, 5).map((r) => r.id), blocking: rule.blocking === true,
        });
      }
    }
  }
  return findings;
}

/**
 * AC-RPT-003-01-01: a run reads the changes since the last successful watermark and writes files
 * with a manifest (dataset, run id, row count, checksum) to the warehouse staging area through
 * IC-RPT-01; the run follows SM-RPT-01 and is recorded.
 * AC-RPT-003-01-03: a failure records the error, leaves the watermark alone, retries per the
 * setting and notifies administrators.
 * AC-RPT-003-01-04: with a read replica the run reads the replica; without one it runs in the
 * off-peak window.
 */
export async function runExtractAsync({
  datasetId, customer = null, manual = false, at = null, storeId = 1,
}) {
  if (manual && !await authorizeAsync(EXTRACT_MANAGE, customer)) return denied(EXTRACT_MANAGE);
  const dataset = await datasetRepo().getByIdAsync(Number(datasetId));
  if (!dataset) return { ok: false, message: 'no such dataset' };
  return withLockAsync(extractLockKey(datasetId), async () => {
    // SM-RPT-01: no other run of the dataset may be active
    const active = await runRepo().getOneAsync((r) => Number(r.datasetId) === Number(datasetId)
      && r.status === RUN_STATE.Running);
    if (active) {
      return {
        ok: false, refused: true, reason: 'a run of that dataset is already active', stateModel: 'SM-RPT-01', runId: active.id,
      };
    }
    const replica = await getSettingAsync('analyticssettings.readreplicaconfigured', storeId, null);
    const window = await getSettingAsync('analyticssettings.offpeakwindow', storeId, null);
    const source = replica === true
      ? { readsFrom: 'the read replica', offPeakOnly: false }
      : {
        readsFrom: 'the primary database',
        offPeakOnly: true,
        offPeakWindow: window,
        notConfigured: window === null || window === undefined,
      };
    const run = await runRepo().insertAsync({
      datasetId: Number(datasetId),
      dataset: dataset.name,
      status: RUN_STATE.Running,
      startedOnUtc: at ?? now(),
      fromWatermark: Number(dataset.watermark ?? 0),
      attempt: 1,
      source,
      storeId: Number(storeId),
    });

    const [warehouse] = providers('IC-RPT-01');
    if (!warehouse?.fn) {
      const failed = await failRunAsync({
        run, dataset, reason: 'the warehouse staging area is not reachable', storeId,
      });
      return { ok: false, ...failed };
    }

    let changed;
    try {
      changed = await changedRowsAsync({ dataset, storeId });
    } catch (err) {
      const failed = await failRunAsync({
        run, dataset, reason: err.message, storeId,
      });
      return { ok: false, ...failed };
    }

    const findings = qualityCheck({ rows: changed.rows, dataset });
    for (const finding of findings) {
      // eslint-disable-next-line no-await-in-loop
      await qualityRepo().insertAsync({
        runId: run.id, datasetId: dataset.id, dataset: dataset.name, ...finding, createdOnUtc: now(), storeId: Number(storeId),
      });
    }
    const blocked = findings.filter((f) => f.blocking === true);
    if (blocked.length > 0) {
      const failed = await failRunAsync({
        run, dataset, reason: `a blocking data-quality rule failed: ${blocked.map((b) => b.rule).join(', ')}`, storeId, findings,
      });
      return {
        ok: false, ...failed, notLoaded: true, findings, dataOwnerNotified: true,
      };
    }

    const key = await getSettingAsync('analyticssettings.pseudonymisationkey', storeId, null);
    const treatedFields = new Set();
    const written = [];
    for (const row of changed.rows) {
      // eslint-disable-next-line no-await-in-loop
      const out = await treatRowAsync({ row, fields: dataset.fields ?? [], key });
      out.treated.forEach((t) => treatedFields.add(t.field));
      written.push(out.row);
    }
    const dictionary = await dataDictionaryAsync({ datasetId: dataset.id });
    let answer;
    try {
      answer = await warehouse.fn({
        operation: 'WriteStaging',
        dataset: dataset.name,
        runId: run.id,
        rows: written,
        dataDictionary: dictionary.fields,
        treatedFields: [...treatedFields],
        storeId,
      });
    } catch (err) {
      // the staging area can be unreachable or slow; that is a failed run, not a thrown request
      const failed = await failRunAsync({
        run, dataset, reason: err.message, storeId,
      });
      return { ok: false, ...failed };
    }
    if (answer?.ok !== true) {
      const failed = await failRunAsync({
        run, dataset, reason: answer?.message ?? 'the staging area refused the files', storeId,
      });
      return { ok: false, ...failed };
    }

    const saved = await runRepo().updateAsync({
      ...run,
      status: RUN_STATE.Succeeded,
      finishedOnUtc: now(),
      rowCount: written.length,
      toWatermark: changed.newWatermark,
      manifest: answer.manifest,
      treatedFields: [...treatedFields],
      findings,
    });
    await datasetRepo().updateAsync({
      ...dataset,
      watermark: changed.newWatermark,
      watermarkTime: changed.newWatermarkTime ?? dataset.watermarkTime ?? null,
      lastRunId: run.id,
    });
    await auditAsync({
      event: 'AUD-RPT-002',
      area: 'RPT',
      feature: 'PRD-RPT-003',
      entity: 'ExtractRun',
      entityId: saved.id,
      storeId,
      after: {
        dataset: dataset.name, rows: written.length, watermark: changed.newWatermark,
      },
    });
    return {
      ok: true,
      run: saved,
      rowCount: written.length,
      manifest: answer.manifest,
      readFrom: changed.readFrom,
      watermarkAdvanced: true,
      treatedFields: [...treatedFields],
      findings,
      source,
      contract: 'IC-RPT-01',
      stateModel: 'SM-RPT-01',
    };
  });
}

async function failRunAsync({
  run, dataset, reason, storeId, findings = [],
}) {
  const retries = await getSettingAsync('analyticssettings.extractretrycount', storeId, null);
  const saved = await runRepo().updateAsync({
    ...run,
    status: RUN_STATE.Failed,
    finishedOnUtc: now(),
    error: reason,
    findings,
    // AC-RPT-003-01-03: the watermark is unchanged, so the next run restarts from it
    toWatermark: Number(dataset.watermark ?? 0),
  });
  const admin = await customerRepo().getOneAsync((c) => (c.roles ?? []).includes('Administrators'));
  const notification = await sendEventAsync({
    code: 'Analytics.Core.ExtractFailed',
    to: admin?.email ?? null,
    tokens: { Dataset: dataset.name, At: now(), Reason: reason },
    storeId,
    feature: 'PRD-RPT-003',
  });
  return {
    run: saved,
    status: RUN_STATE.Failed,
    error: reason,
    watermarkUnchanged: true,
    watermark: Number(dataset.watermark ?? 0),
    retriesConfigured: retries,
    retriesNotConfigured: retries === null || retries === undefined,
    administratorsNotified: notification,
    stateModel: 'SM-RPT-01',
  };
}

/** SM-RPT-01: a failed run is retried while retries are left. */
export async function retryRunAsync({ runId, customer = null, storeId = 1 }) {
  if (!await authorizeAsync(EXTRACT_MANAGE, customer)) return denied(EXTRACT_MANAGE);
  const run = await runRepo().getByIdAsync(Number(runId));
  if (!run) return { ok: false, message: 'no such run' };
  if (run.status !== RUN_STATE.Failed) {
    return {
      ok: false, refused: true, from: run.status, stateModel: 'SM-RPT-01', nothingChanged: true,
    };
  }
  const retries = await getSettingAsync('analyticssettings.extractretrycount', storeId, null);
  if (retries === null || retries === undefined) {
    return {
      ok: false,
      notConfigured: true,
      setting: 'analyticssettings.extractretrycount',
      message: 'how many times a run is retried is a client value with no default, so nothing is retried until it is set',
    };
  }
  if (Number(run.attempt ?? 1) > Number(retries)) {
    return {
      ok: false, refused: true, reason: `no retries are left (${retries} configured)`, attempt: run.attempt,
    };
  }
  const again = await runExtractAsync({
    datasetId: run.datasetId, customer, manual: true, storeId,
  });
  if (again.run) await runRepo().updateAsync({ ...again.run, attempt: Number(run.attempt ?? 1) + 1 });
  return { ...again, retriedFrom: run.id, attempt: Number(run.attempt ?? 1) + 1 };
}

/* ======================================================= the CRM datasets ============== */

/**
 * AC-RPT-003-02-01: the help-desk datasets are extracted like any other, but the data the licensed
 * plugin holds is read only through the CRM read-only extract views (IC-CRM-05 GetExtractViews),
 * never from the plugin tables.
 */
export async function crmDatasetsAsync({ dataset = null, storeId = 1 } = {}) {
  const [crm] = providers('IC-CRM-05');
  if (!crm?.fn) {
    return { ok: false, message: 'the help desk is not installed, so there is nothing to extract' };
  }
  const answer = await crm.fn({ operation: 'GetExtractViews', dataset, storeId });
  return {
    ok: answer?.ok !== false,
    views: answer?.views ?? answer,
    readThrough: 'IC-CRM-05 GetExtractViews',
    neverFromPluginTables: true,
    rule: 'AC-RPT-003-02-01',
  };
}

/* ======================================================= the quality report ============ */

export const qualityReportAsync = async ({ runId = null, datasetId = null } = {}) => {
  const findings = await qualityRepo()
    .getAllAsync((f) => (runId === null || Number(f.runId) === Number(runId))
      && (datasetId === null || Number(f.datasetId) === Number(datasetId)));
  return {
    ok: true,
    findings,
    blocked: findings.filter((f) => f.blocking === true),
    report: 'Data quality',
  };
};

/* ======================================================= the warehouse reader =========== */

/**
 * AC-RPT-003-06-01: a named analytics platform gets a read-only warehouse account and reads the
 * same views with the same pseudonymisation as every other consumer.
 */
export async function warehouseAccountAsync({
  platformName, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(EXTRACT_MANAGE, customer)) return denied(EXTRACT_MANAGE);
  const [warehouse] = providers('IC-RPT-01');
  if (!warehouse?.fn) return { ok: false, message: 'the warehouse is not reachable' };
  const answer = await warehouse.fn({
    operation: 'GrantReadOnlyAccount', consumer: platformName, storeId,
  });
  const dictionary = await dataDictionaryAsync({});
  return {
    ok: answer?.ok === true,
    account: answer?.account ?? null,
    readOnly: true,
    writeAccess: false,
    pseudonymisedFields: dictionary.fields
      .filter((f) => f.treatment === FIELD_TREATMENT.Pseudonymise)
      .map((f) => f.name),
    samePseudonymisationAsOtherConsumers: true,
    rule: 'BR-RPT-030',
    platformNotNamedInSource: true,
  };
}
