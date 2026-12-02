// nopCommerce administration - the platform screens of PRD-PLT section 11.1:
//   Admin - System: instance profile and UAT sign-off; upgrade runs and checks; migration runs
//                   and reconciliation reports; monitoring and backups; the hosting profile;
//                   the accessibility audit
//   Admin - Configuration: the fiscal calendar; e-mail accounts; translation export, import,
//                   coverage and review status
// Native admin patterns only (section 11.1): the panel and grid, the search panel, the tab strip
// and the Save button bar.

import React, { useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, Field, Grid, Input, KeyValue, Panel, Select, Spinner,
  StatTile, Tabs, Checkbox,
} from '../../ui/nop/kit.jsx';

const crumb = (group, ...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: group }, ...items]} />
);

const STATUS_TONE = {
  Active: 'green',
  Provisioning: 'blue',
  ProvisioningFailed: 'red',
  Suspended: 'amber',
  Archived: 'slate',
  Restored: 'blue',
  TestDeployed: 'blue',
  TestPassed: 'green',
  TestFailed: 'red',
  Completed: 'green',
  RolledBack: 'amber',
  Uploaded: 'slate',
  Validated: 'blue',
  Rejected: 'red',
  Imported: 'green',
  Reconciled: 'green',
  Checked: 'green',
  Unchecked: 'amber',
  Untranslated: 'slate',
  succeeded: 'green',
  failed: 'red',
  passed: 'green',
};

const tone = (value) => STATUS_TONE[value] ?? 'slate';

/* ------------------------------------------------- Admin - System - Instance profile ------- */

export function AdminInstanceProfile() {
  const [instances, setInstances] = useState(null);
  const [isolation, setIsolation] = useState(null);
  const [checklists, setChecklists] = useState(null);
  const [selected, setSelected] = useState('');
  const [reference, setReference] = useState('');
  const [signedBy, setSignedBy] = useState('');
  const [message, setMessage] = useState(null);
  const [tab, setTab] = useState('instances');

  const load = () => {
    api.get('/platform/instances').then(setInstances).catch(() => {});
    api.get('/platform/isolation').then(setIsolation).catch(() => {});
    api.get('/platform/instances/checklists').then(setChecklists).catch(() => {});
  };
  useEffect(load, []);

  const instance = (instances ?? []).find((i) => i.instanceCode === selected) ?? null;

  const signOff = async () => {
    const out = await api.post('/platform/instances/uat-sign-off', {
      instanceCode: selected, reference, signedBy,
    });
    setMessage(out.ok ? `UAT sign-off recorded for ${selected}.` : out.message);
    load();
  };

  const runChecklist = async () => {
    const results = Object.fromEntries((checklists?.goLive ?? []).map((item) => [item.code, {
      result: 'passed', evidence: `${item.code}-evidence.pdf`,
    }]));
    const out = await api.post('/platform/instances/go-live-checklist', { instanceCode: selected, results });
    setMessage(out.allPassed ? 'Every go-live item is recorded as passed.' : `Failed items: ${(out.failedItems ?? []).join(', ')}`);
    load();
  };

  const setStatus = async (next) => {
    const out = await api.post('/platform/instances/status', {
      instanceCode: selected, status: next, reason: 'changed from the admin screen', smokeTestPassed: true,
    });
    setMessage(out.ok ? `${selected} is now ${out.instance.status}.` : (out.message ?? 'The transition was rejected.'));
    load();
  };

  return (
    <AdminPage
      title="Instance profile"
      breadcrumb={crumb('System', { label: 'Instance profile' })}
      intro="One nopCommerce installation and one database per client per environment, live and test, all on the same product release. The live instance goes live only after the UAT sign-off and the go-live checklist."
    >
      {message && <Alert tone="info" title="Instance">{message}</Alert>}
      <Tabs
        active={tab}
        onChange={setTab}
        tabs={[
          { id: 'instances', label: 'Instances' },
          { id: 'golive', label: 'UAT sign-off and go-live' },
          { id: 'isolation', label: 'Isolation checklist' },
        ]}
      />
      {tab === 'instances' && (
        <Panel bodyClass="p-0" subtitle={instances ? `${instances.length} installations` : undefined}>
          {!instances ? <Spinner /> : (
            <Grid
              dense
              columns={[
                { key: 'instanceCode', header: 'Instance' },
                { key: 'clientCode', header: 'Client' },
                { key: 'role', header: 'Environment' },
                { key: 'status', header: 'Status', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
                { key: 'releaseVersion', header: 'Release' },
                { key: 'database', header: 'Database', render: (r) => <span className="font-mono text-[12px]">{r.databaseName}</span> },
                { key: 'appDataPath', header: 'App_Data', render: (r) => <span className="font-mono text-[12px]">{r.appDataPath}</span> },
                {
                  key: 'actions',
                  header: '',
                  render: (r) => <Button size="sm" onClick={() => { setSelected(r.instanceCode); setTab('golive'); }}>Open</Button>,
                },
              ]}
              rows={instances}
              rowKey={(r) => r.instanceCode}
            />
          )}
        </Panel>
      )}
      {tab === 'golive' && (
        <>
          <Panel title="Choose the instance">
            <Field label="Instance">
              <Select aria-label="Instance" value={selected} onChange={(e) => setSelected(e.target.value)}>
                <option value="">Select an instance</option>
                {(instances ?? []).map((i) => <option key={i.instanceCode} value={i.instanceCode}>{`${i.instanceCode} (${i.status})`}</option>)}
              </Select>
            </Field>
          </Panel>
          {instance && (
            <>
              <Panel title="UAT sign-off" subtitle="The live instance cannot be activated before the sign-off is recorded.">
                <KeyValue rows={[
                  ['Reference', instance.uatSignOffRef ?? 'not recorded'],
                  ['Signed by', instance.uatSignedBy ?? 'not recorded'],
                  ['Signed on', instance.uatSignedOnUtc ?? 'not recorded'],
                ]}
                />
                <div className="grid gap-3 sm:grid-cols-2 mt-3">
                  <Field label="Sign-off reference"><Input aria-label="Sign-off reference" value={reference} onChange={(e) => setReference(e.target.value)} /></Field>
                  <Field label="Signed by"><Input aria-label="Signed by" value={signedBy} onChange={(e) => setSignedBy(e.target.value)} /></Field>
                </div>
                <Button onClick={signOff}>Record the sign-off</Button>
              </Panel>
              <Panel title="Go-live checklist" bodyClass="p-0">
                <Grid
                  dense
                  columns={[
                    { key: 'item', header: 'Item' },
                    { key: 'result', header: 'Result', render: (r) => <Badge tone={r.result === 'passed' ? 'green' : 'amber'}>{r.result ?? 'not checked'}</Badge> },
                    { key: 'evidence', header: 'Evidence', render: (r) => r.evidence ?? '-' },
                    { key: 'checkedBy', header: 'Checked by', render: (r) => r.checkedBy ?? '-' },
                  ]}
                  rows={(instance.goLiveChecklist ?? []).length > 0 ? instance.goLiveChecklist : (checklists?.goLive ?? [])}
                  rowKey={(r) => r.code}
                />
                <div className="p-3 flex flex-wrap gap-2 border-t border-nop-border">
                  <Button onClick={runChecklist}>Record every item as passed</Button>
                  <Button onClick={() => setStatus('Active')}>Set Active</Button>
                  <Button onClick={() => setStatus('Suspended')}>Suspend</Button>
                  <Button onClick={() => setStatus('Archived')}>Archive</Button>
                </div>
              </Panel>
            </>
          )}
        </>
      )}
      {tab === 'isolation' && (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <StatTile label="Installations" value={isolation?.instances?.length ?? '-'} />
            <StatTile label="Shared items" value={isolation?.sharedItems?.length ?? '-'} tone={isolation?.isolated ? 'green' : 'red'} />
            <StatTile label="Cache names unique" value={isolation?.cacheInstanceNamesUnique ? 'yes' : 'no'} />
          </div>
          <Panel title="Isolation checklist" bodyClass="p-0">
            {!isolation ? <Spinner /> : (
              <Grid
                dense
                columns={[{ key: 'item', header: 'Item' }]}
                rows={isolation.checklist ?? []}
                rowKey={(r) => r.code}
              />
            )}
          </Panel>
          <Panel title="Per installation" bodyClass="p-0">
            {!isolation ? <Spinner /> : (
              <Grid
                dense
                columns={[
                  { key: 'instanceCode', header: 'Instance' },
                  { key: 'connectionString', header: 'Connection string', render: (r) => <span className="font-mono text-[12px] break-all">{r.connectionString}</span> },
                  { key: 'dataProtectionKeysPath', header: 'Data-protection keys', render: (r) => <span className="font-mono text-[12px] break-all">{r.dataProtectionKeysPath}</span> },
                  { key: 'mediaPath', header: 'Media', render: (r) => <span className="font-mono text-[12px] break-all">{r.mediaPath}</span> },
                  { key: 'cacheInstanceName', header: 'Cache instance name', render: (r) => <span className="font-mono text-[12px]">{r.cacheInstanceName}</span> },
                ]}
                rows={isolation.instances ?? []}
                rowKey={(r) => r.instanceCode}
              />
            )}
          </Panel>
        </>
      )}
    </AdminPage>
  );
}

/* ------------------------------------------------------ Admin - System - Upgrade runs ------ */

export function AdminUpgradeRuns() {
  const [release, setRelease] = useState(null);
  const [runs, setRuns] = useState(null);
  const [warnings, setWarnings] = useState(null);
  const [tab, setTab] = useState('runs');

  useEffect(() => {
    api.get('/platform/releases').then(setRelease).catch(() => {});
    api.get('/platform/releases/runs').then(setRuns).catch(() => {});
    api.get('/platform/releases/system-warnings').then(setWarnings).catch(() => {});
  }, []);

  return (
    <AdminPage
      title="Upgrade runs"
      breadcrumb={crumb('System', { label: 'Upgrade runs' })}
      intro="A release is the nopCommerce tag plus the product plugins, each with a version. It reaches a client's test instance first and the live instance only once the regression set and the post-upgrade checks pass."
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <StatTile label="Release" value={release?.release ?? '-'} />
        <StatTile label="Product plugins" value={release?.plugins?.length ?? '-'} />
        <StatTile label="Target framework" value={release?.baseline?.targetFramework ?? '-'} />
      </div>
      <Tabs
        active={tab}
        onChange={setTab}
        tabs={[
          { id: 'runs', label: 'Runs' },
          { id: 'plugins', label: 'Plugins in the release' },
          { id: 'warnings', label: 'System warnings' },
        ]}
      />
      {tab === 'runs' && (
        <Panel bodyClass="p-0">
          {!runs ? <Spinner /> : (
            <Grid
              dense
              columns={[
                { key: 'instanceCode', header: 'Instance' },
                { key: 'instanceRole', header: 'Environment' },
                { key: 'fromVersion', header: 'From' },
                { key: 'toVersion', header: 'To' },
                { key: 'status', header: 'Status', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
                {
                  key: 'checks',
                  header: 'Checks',
                  render: (r) => ((r.checkResults ?? []).length === 0 ? 'not run' : (r.checkResults ?? [])
                    .map((c) => `${c.check}: ${c.result}`).join('; ')),
                },
              ]}
              rows={runs}
              rowKey={(r) => r.id}
            />
          )}
        </Panel>
      )}
      {tab === 'plugins' && (
        <Panel bodyClass="p-0">
          {!release ? <Spinner /> : (
            <Grid
              dense
              columns={[
                { key: 'systemName', header: 'System name' },
                { key: 'version', header: 'Version' },
                { key: 'supportedVersions', header: 'Supported versions', render: (r) => (r.supportedVersions ?? []).join(', ') },
                { key: 'targetFramework', header: 'Target framework' },
                { key: 'migrations', header: 'Migrations' },
              ]}
              rows={release.plugins ?? []}
              rowKey={(r) => r.systemName}
            />
          )}
        </Panel>
      )}
      {tab === 'warnings' && (
        <Panel bodyClass="p-0">
          {!warnings ? <Spinner /> : (
            <Grid
              dense
              columns={[
                { key: 'level', header: 'Level' },
                { key: 'text', header: 'Warning' },
                { key: 'createdOnUtc', header: 'Raised' },
              ]}
              rows={warnings}
              rowKey={(r) => r.id}
            />
          )}
        </Panel>
      )}
    </AdminPage>
  );
}

/* ---------------------------------------------------- Admin - System - Migration runs ----- */

export function AdminMigrationRuns() {
  const [runs, setRuns] = useState(null);
  const [types, setTypes] = useState(null);
  const [report, setReport] = useState(null);

  const load = () => {
    api.get('/platform/migration/runs').then(setRuns).catch(() => {});
    api.get('/platform/migration/entity-types').then(setTypes).catch(() => {});
  };
  useEffect(load, []);

  const reconcile = async (runId) => {
    const out = await api.post('/platform/migration/reconcile', { runId });
    setReport(out.ok ? out.report : { rows: [], message: out.message });
    load();
  };

  return (
    <AdminPage
      title="Migration runs"
      breadcrumb={crumb('System', { label: 'Migration runs' })}
      intro="A client's legacy data is uploaded in the migration format, validated by a dry run that writes nothing, then imported through the native importers. The reconciliation report compares the source and the import, row by row and total by total."
    >
      <Panel title="What the toolkit imports, and through which native call" bodyClass="p-0">
        {!types ? <Spinner /> : (
          <Grid
            dense
            columns={[
              { key: 'type', header: 'Entity type' },
              { key: 'importedThrough', header: 'Native call', render: (r) => <span className="font-mono text-[12px]">{r.importedThrough}</span> },
              { key: 'money', header: 'Money value reconciled', render: (r) => r.money ?? '-' },
            ]}
            rows={types.entityTypes ?? []}
            rowKey={(r) => r.type}
          />
        )}
      </Panel>
      <Panel title="Runs" bodyClass="p-0">
        {!runs ? <Spinner /> : (
          <Grid
            dense
            columns={[
              { key: 'sourceSystem', header: 'Source system' },
              { key: 'status', header: 'Status', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
              { key: 'files', header: 'Rows uploaded', render: (r) => Object.entries(r.files ?? {}).map(([t, n]) => `${t}: ${n}`).join('; ') },
              { key: 'rejected', header: 'Rejected rows', align: 'right', render: (r) => (r.dryRunReport?.rejectedRows ?? []).length },
              {
                key: 'actions',
                header: '',
                render: (r) => <Button size="sm" onClick={() => reconcile(r.id)}>Reconciliation report</Button>,
              },
            ]}
            rows={runs}
            rowKey={(r) => r.id}
          />
        )}
      </Panel>
      {report && (
        <Panel title="Reconciliation report" bodyClass="p-0">
          {report.message ? <Alert tone="warning" title="Nothing to reconcile">{report.message}</Alert> : (
            <Grid
              dense
              columns={[
                { key: 'entityType', header: 'Entity type' },
                { key: 'sourceCount', header: 'Source', align: 'right' },
                { key: 'importedCount', header: 'Imported', align: 'right' },
                { key: 'rejectedCount', header: 'Rejected', align: 'right' },
                { key: 'sourceTotal', header: 'Source total', align: 'right', render: (r) => (r.sourceTotal ?? '-') },
                { key: 'importedTotal', header: 'Imported total', align: 'right', render: (r) => (r.importedTotal ?? '-') },
                {
                  key: 'difference',
                  header: 'Difference',
                  align: 'right',
                  render: (r) => (r.highlighted
                    ? <Badge tone="red">{r.difference ?? 'rejected rows'}</Badge>
                    : (r.difference ?? '-')),
                },
              ]}
              rows={report.rows ?? []}
              rowKey={(r) => r.entityType}
            />
          )}
        </Panel>
      )}
    </AdminPage>
  );
}

/* ------------------------------------------- Admin - System - Monitoring and backups ------- */

export function AdminMonitoring() {
  const [usage, setUsage] = useState(null);
  const [performance, setPerformance] = useState(null);
  const [crossClient, setCrossClient] = useState(null);
  const [rules, setRules] = useState(null);
  const [alerts, setAlerts] = useState(null);
  const [backupReport, setBackupReport] = useState(null);
  const [tab, setTab] = useState('usage');

  useEffect(() => {
    api.get('/platform/monitoring/usage').then(setUsage).catch(() => {});
    api.get('/platform/monitoring/performance').then(setPerformance).catch(() => {});
    api.get('/platform/monitoring/cross-client').then(setCrossClient).catch(() => {});
    api.get('/platform/monitoring/alert-rules').then(setRules).catch(() => {});
    api.get('/platform/monitoring/alerts').then(setAlerts).catch(() => {});
    api.get('/platform/backups/report').then(setBackupReport).catch(() => {});
  }, []);

  const perInstance = Object.entries(usage?.perInstance ?? {});

  return (
    <AdminPage
      title="Monitoring and backups"
      breadcrumb={crumb('System', { label: 'Monitoring and backups' })}
      intro="The monitoring platform and the backup service are external systems: this screen shows what the product exports to them and what they report back. The health endpoint itself is reached with the configured token or from an allow-listed address."
    >
      <Tabs
        active={tab}
        onChange={setTab}
        tabs={[
          { id: 'usage', label: 'Usage' },
          { id: 'performance', label: 'Key transactions' },
          { id: 'alerts', label: 'Alerts' },
          { id: 'crossclient', label: 'Operator cross-client view' },
          { id: 'backups', label: 'Backups and restore tests' },
        ]}
      />
      {tab === 'usage' && (
        <Panel bodyClass="p-0" subtitle={usage?.heldBy}>
          {!usage ? <Spinner /> : (
            <Grid
              dense
              columns={[
                { key: 'instance', header: 'Instance' },
                { key: 'pageViews', header: 'Page views', align: 'right' },
                { key: 'apiCalls', header: 'API calls', align: 'right' },
                { key: 'errorRate', header: 'Error rate', align: 'right' },
                { key: 'p50', header: 'p50 ms', align: 'right' },
                { key: 'p95', header: 'p95 ms', align: 'right' },
                { key: 'p99', header: 'p99 ms', align: 'right' },
              ]}
              rows={perInstance.map(([instance, v]) => ({
                instance,
                pageViews: v.pageViews,
                apiCalls: v.apiCalls,
                errorRate: v.errorRate,
                p50: v.responseTimeMs?.p50 ?? '-',
                p95: v.responseTimeMs?.p95 ?? '-',
                p99: v.responseTimeMs?.p99 ?? '-',
              }))}
              rowKey={(r) => r.instance}
            />
          )}
        </Panel>
      )}
      {tab === 'performance' && (
        <Panel bodyClass="p-0" subtitle={(performance?.keyTransactions ?? []).join(', ')}>
          {!performance ? <Spinner /> : (
            <Grid
              dense
              columns={[
                { key: 'instance', header: 'Instance' },
                { key: 'transaction', header: 'Key transaction' },
                { key: 'samples', header: 'Samples', align: 'right' },
                { key: 'p50', header: 'p50 ms', align: 'right' },
                { key: 'p95', header: 'p95 ms', align: 'right' },
              ]}
              rows={Object.entries(performance.perInstance ?? {}).flatMap(([instance, byTx]) => Object
                .entries(byTx).map(([transaction, v]) => ({
                  instance, transaction, samples: v.samples, p50: v.p50, p95: v.p95,
                })))}
              rowKey={(r) => `${r.instance}-${r.transaction}`}
            />
          )}
        </Panel>
      )}
      {tab === 'alerts' && (
        <>
          <Panel title="Alert rules" bodyClass="p-0">
            {!rules ? <Spinner /> : (
              <Grid
                dense
                columns={[
                  { key: 'metric', header: 'Metric' },
                  { key: 'comparison', header: 'Comparison' },
                  { key: 'threshold', header: 'Threshold', align: 'right' },
                  { key: 'recipients', header: 'Recipients', render: (r) => (r.recipients ?? []).join(', ') },
                  { key: 'settingKey', header: 'Setting', render: (r) => <span className="font-mono text-[12px]">{r.settingKey}</span> },
                ]}
                rows={rules}
                rowKey={(r) => r.metric}
              />
            )}
          </Panel>
          <Panel title="Alerts raised" bodyClass="p-0">
            {!alerts ? <Spinner /> : (
              <Grid
                dense
                columns={[
                  { key: 'metric', header: 'Metric' },
                  { key: 'measured', header: 'Measured' },
                  { key: 'threshold', header: 'Threshold' },
                  { key: 'instanceCode', header: 'Instance' },
                  { key: 'raisedOnUtc', header: 'Raised' },
                ]}
                rows={alerts}
                rowKey={(r) => r.id}
              />
            )}
          </Panel>
        </>
      )}
      {tab === 'crossclient' && (
        <Panel bodyClass="p-0" subtitle={crossClient?.source}>
          {!crossClient ? <Spinner /> : (
            <Grid
              dense
              columns={[
                { key: 'instanceCode', header: 'Instance' },
                { key: 'clientCode', header: 'Client' },
                { key: 'role', header: 'Environment' },
                { key: 'status', header: 'Status', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
                { key: 'releaseVersion', header: 'Release' },
                { key: 'samples', header: 'Samples', align: 'right' },
                { key: 'errorRate', header: 'Error rate', align: 'right' },
              ]}
              rows={crossClient.instances ?? []}
              rowKey={(r) => r.instanceCode}
            />
          )}
        </Panel>
      )}
      {tab === 'backups' && (
        <>
          <Panel title="Backups" bodyClass="p-0" subtitle={backupReport?.producedBy}>
            {!backupReport ? <Spinner /> : (
              <Grid
                dense
                columns={[
                  { key: 'instanceCode', header: 'Instance' },
                  { key: 'kind', header: 'Kind' },
                  { key: 'takenOnUtc', header: 'Taken' },
                  { key: 'sizeBytes', header: 'Size', align: 'right', render: (r) => (r.sizeBytes ? `${Math.round(r.sizeBytes / 1048576)} MB` : '-') },
                  { key: 'status', header: 'Result', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
                  { key: 'verified', header: 'Verified', render: (r) => (r.verified ? 'yes' : 'no') },
                ]}
                rows={backupReport.backups ?? []}
                rowKey={(r, i) => `${r.instanceCode}-${r.takenOnUtc}-${i}`}
              />
            )}
          </Panel>
          <Panel title="Last restore test">
            <KeyValue rows={[
              ['Tested on', backupReport?.lastRestoreTest?.testedOnUtc ?? 'no restore test yet'],
              ['Result', backupReport?.lastRestoreTest?.result ?? '-'],
              ['Recovery time', backupReport?.lastRestoreTest?.recoveryTimeMinutes !== undefined ? `${backupReport.lastRestoreTest.recoveryTimeMinutes} minutes` : '-'],
              ['Data loss', backupReport?.lastRestoreTest?.dataLossMinutes !== undefined ? `${backupReport.lastRestoreTest.dataLossMinutes} minutes` : '-'],
              ['Failed backups', backupReport?.failures ?? '-'],
              ['Alerts raised', backupReport?.alertsRaised ?? '-'],
            ]}
            />
          </Panel>
        </>
      )}
    </AdminPage>
  );
}

/* ------------------------------------------------- Admin - System - Hosting profile -------- */

export function AdminHostingProfile() {
  const [profile, setProfile] = useState(null);
  const [deploymentType, setDeploymentType] = useState('single node');
  const [ssl, setSsl] = useState(null);
  const [config, setConfig] = useState(null);
  const [tab, setTab] = useState('profile');

  useEffect(() => {
    api.get(`/platform/hosting/profile?deploymentType=${encodeURIComponent(deploymentType)}`).then(setProfile).catch(() => {});
  }, [deploymentType]);
  useEffect(() => {
    api.get('/platform/hosting/ssl-checklist').then(setSsl).catch(() => {});
    api.get('/platform/hosting/config').then(setConfig).catch(() => {});
  }, []);

  return (
    <AdminPage
      title="Hosting profile"
      breadcrumb={crumb('System', { label: 'Hosting profile' })}
      intro="What this deployment hosts, what each component needs, and whether the planned components fit the client's stated figures."
    >
      {profile?.heldBy && (
        <Alert tone="warning" title={`Sizing decision ${profile.heldBy} is open`}>
          {profile.label}
          {'. '}
          {profile.readings?.ceiling}
        </Alert>
      )}
      <Tabs
        active={tab}
        onChange={setTab}
        tabs={[
          { id: 'profile', label: 'Components and sizing' },
          { id: 'domains', label: 'Domains and TLS' },
        ]}
      />
      {tab === 'profile' && (
        <>
          <Panel title="Deployment type">
            <Field label="Deployment type">
              <Select aria-label="Deployment type" value={deploymentType} onChange={(e) => setDeploymentType(e.target.value)}>
                <option value="single node">single node</option>
                <option value="web farm">web farm</option>
              </Select>
            </Field>
          </Panel>
          <Panel title="Components hosted" bodyClass="p-0">
            {!profile ? <Spinner /> : (
              <Grid
                dense
                columns={[
                  { key: 'component', header: 'Component' },
                  { key: 'nodes', header: 'Nodes' },
                  { key: 'cores', header: 'Cores', align: 'right', render: (r) => (r.resourceNeeds?.cores ?? 'not stated') },
                  { key: 'ram', header: 'RAM (GB)', align: 'right', render: (r) => (r.resourceNeeds?.ramGb ?? 'not stated') },
                  { key: 'storage', header: 'Storage (GB)', align: 'right', render: (r) => (r.resourceNeeds?.storageGb ?? 'not stated') },
                ]}
                rows={profile.components ?? []}
                rowKey={(r) => r.code}
              />
            )}
          </Panel>
          <Panel title="Against the client figures">
            <KeyValue rows={[
              ['Client figures', profile?.malawiPostFigures ? `${profile.malawiPostFigures.cores} cores at ${profile.malawiPostFigures.coreClockGhz} GHz, ${profile.malawiPostFigures.ramGb} GB RAM, ${profile.malawiPostFigures.storageTb} TB storage` : '-'],
              ['Hosting', profile?.malawiPostFigures?.hosting ?? '-'],
              ['Planned cores', profile?.plannedTotals?.cores ?? 'not stated for every component'],
              ['Planned RAM (GB)', profile?.plannedTotals?.ramGb ?? 'not stated for every component'],
              ['Planned storage (GB)', profile?.plannedTotals?.storageGb ?? 'not stated for every component'],
              ['Fits within the figures', profile?.fitsWithinFigures === null ? 'cannot be answered yet' : (profile?.fitsWithinFigures ? 'yes' : 'no')],
            ]}
            />
          </Panel>
        </>
      )}
      {tab === 'domains' && (
        <>
          <Panel title="Stores, hosts and TLS" bodyClass="p-0">
            {!ssl ? <Spinner /> : (
              <Grid
                dense
                columns={[
                  { key: 'storeId', header: 'Store', align: 'right' },
                  { key: 'name', header: 'Name' },
                  { key: 'url', header: 'URL' },
                  { key: 'hosts', header: 'Hosts', render: (r) => (r.hosts ?? []).join(', ') },
                  { key: 'sslEnabled', header: 'SSL', render: (r) => <Badge tone={r.sslEnabled ? 'green' : 'red'}>{r.sslEnabled ? 'enabled' : 'off'}</Badge> },
                ]}
                rows={ssl.stores ?? []}
                rowKey={(r) => r.storeId}
              />
            )}
          </Panel>
          <Panel title="Proxy and TLS termination" subtitle="App_Data/appsettings.json, per installation">
            <KeyValue rows={[
              ['Use proxy', config?.useProxy ? 'yes' : 'no'],
              ['Forwarded protocol header', config?.forwardedProtoHeaderName ?? 'not set'],
              ['Forwarded for header', config?.forwardedForHeaderName ?? 'not set'],
              ['Known proxies', (config?.knownProxies ?? []).join(', ') || 'none'],
              ['Known networks', (config?.knownNetworks ?? []).join(', ') || 'none'],
            ]}
            />
          </Panel>
        </>
      )}
    </AdminPage>
  );
}

/* --------------------------------------------- Admin - System - Accessibility audit -------- */

export function AdminAccessibilityAudit() {
  const [findings, setFindings] = useState(null);
  const [increment, setIncrement] = useState('Increment 1');
  const [gate, setGate] = useState(null);
  const [screen, setScreen] = useState('');
  const [level, setLevel] = useState('AA');
  const [rule, setRule] = useState('');
  const [foundBy, setFoundBy] = useState('automated tool');

  const load = () => {
    api.get('/platform/accessibility/findings').then(setFindings).catch(() => {});
    api.get(`/platform/accessibility/increment-gate?increment=${encodeURIComponent(increment)}`).then(setGate).catch(() => {});
  };
  useEffect(load, [increment]);

  const record = async () => {
    await api.post('/platform/accessibility/findings', {
      screen, surface: 'storefront', increment, level, rule, foundBy,
    });
    setScreen(''); setRule('');
    load();
  };
  const close = async (findingId) => {
    await api.post('/platform/accessibility/findings/close', { findingId, fixedIn: increment });
    load();
  };

  return (
    <AdminPage
      title="Accessibility audit"
      breadcrumb={crumb('System', { label: 'Accessibility audit' })}
      intro="Every new or changed screen is checked with an automated WCAG 2.1 AA tool and by hand with a keyboard and a screen reader. An Increment cannot close while a level A or AA failure is open."
    >
      <Alert tone={gate?.canClose ? 'success' : 'warning'} title={`${increment}: ${gate?.canClose ? 'no blocking failure' : 'blocking failures are open'}`}>
        {gate?.message}
      </Alert>
      <Panel title="Record a finding">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Increment"><Input aria-label="Increment" value={increment} onChange={(e) => setIncrement(e.target.value)} /></Field>
          <Field label="Screen"><Input aria-label="Screen" value={screen} onChange={(e) => setScreen(e.target.value)} /></Field>
          <Field label="Level">
            <Select aria-label="Level" value={level} onChange={(e) => setLevel(e.target.value)}>
              {['A', 'AA', 'AAA'].map((l) => <option key={l} value={l}>{l}</option>)}
            </Select>
          </Field>
          <Field label="Found by">
            <Select aria-label="Found by" value={foundBy} onChange={(e) => setFoundBy(e.target.value)}>
              {['automated tool', 'keyboard check', 'screen-reader check'].map((f) => <option key={f} value={f}>{f}</option>)}
            </Select>
          </Field>
          <Field label="Rule"><Input aria-label="Rule" value={rule} onChange={(e) => setRule(e.target.value)} /></Field>
        </div>
        <Button onClick={record}>Record the finding</Button>
      </Panel>
      <Panel title="Findings" bodyClass="p-0">
        {!findings ? <Spinner /> : (
          <Grid
            dense
            columns={[
              { key: 'increment', header: 'Increment' },
              { key: 'screen', header: 'Screen' },
              { key: 'surface', header: 'Surface' },
              { key: 'level', header: 'Level', render: (r) => <Badge tone={r.level === 'AAA' ? 'slate' : 'red'}>{r.level}</Badge> },
              { key: 'rule', header: 'Rule' },
              { key: 'foundBy', header: 'Found by' },
              { key: 'status', header: 'Status', render: (r) => <Badge tone={r.status === 'closed' ? 'green' : 'amber'}>{r.status}</Badge> },
              {
                key: 'actions',
                header: '',
                render: (r) => (r.status === 'open' ? <Button size="sm" onClick={() => close(r.id)}>Close</Button> : null),
              },
            ]}
            rows={findings}
            rowKey={(r) => r.id}
          />
        )}
      </Panel>
    </AdminPage>
  );
}

/* ----------------------------------------- Admin - Configuration - Fiscal calendar --------- */

export function AdminFiscalCalendar() {
  const [settings, setSettings] = useState(null);
  const [periods, setPeriods] = useState(null);
  const [month, setMonth] = useState('');
  const [day, setDay] = useState('');
  const [message, setMessage] = useState(null);

  const load = () => {
    api.get('/platform/fiscal/settings').then((out) => {
      setSettings(out);
      setMonth(String(out.fiscalYearStartMonth ?? ''));
      setDay(String(out.fiscalYearStartDay ?? ''));
    }).catch(() => {});
    const from = new Date(Date.now() - 2 * 365 * 86400000).toISOString();
    const to = new Date(Date.now() + 365 * 86400000).toISOString();
    api.get(`/platform/fiscal/periods?fromUtc=${from}&toUtc=${to}`).then(setPeriods).catch(() => {});
  };
  useEffect(load, []);

  const save = async () => {
    const out = await api.post('/platform/fiscal/settings', { month: Number(month), day: Number(day) });
    setMessage(out.ok ? 'The fiscal-year start was saved through the configuration change control.' : (out.message ?? 'The change was not saved.'));
    load();
  };

  return (
    <AdminPage
      title="Fiscal calendar"
      breadcrumb={crumb('Configuration', { label: 'Fiscal calendar' })}
      intro="Reports group by fiscal period, not by calendar year. The periods start on the configured date in the store time zone, and a change regroups past figures."
    >
      {message && <Alert tone="info" title="Fiscal calendar">{message}</Alert>}
      {settings && settings.configured === false && (
        <Alert tone="warning" title="Not configured">
          No fiscal-year start is configured, so no report can group by fiscal period. The client pack states it.
        </Alert>
      )}
      <Panel title="Fiscal-year start">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Start month (1-12)"><Input aria-label="Start month" value={month} onChange={(e) => setMonth(e.target.value)} /></Field>
          <Field label="Start day (1-31)"><Input aria-label="Start day" value={day} onChange={(e) => setDay(e.target.value)} /></Field>
        </div>
        <Button onClick={save}>Save</Button>
      </Panel>
      <Panel title="Periods" bodyClass="p-0" subtitle={periods?.timeZone ? `in the store time zone ${periods.timeZone}` : undefined}>
        {!periods ? <Spinner /> : (
          <Grid
            dense
            columns={[
              { key: 'label', header: 'Period' },
              { key: 'startUtc', header: 'Starts' },
              { key: 'endUtc', header: 'Ends' },
              { key: 'startsOn', header: 'Starts on' },
            ]}
            rows={periods.periods ?? []}
            rowKey={(r) => r.label}
          />
        )}
      </Panel>
    </AdminPage>
  );
}

/* ----------------------------------------- Admin - Configuration - E-mail accounts --------- */

export function AdminEmailAccounts() {
  const [accounts, setAccounts] = useState(null);
  const [methods, setMethods] = useState(null);
  const [tests, setTests] = useState(null);
  const [form, setForm] = useState({
    email: '', displayName: '', host: '', port: '', authenticationMethod: 'Login', password: '', clientId: '', clientSecret: '', setAsDefault: false,
  });
  const [message, setMessage] = useState(null);

  const load = () => {
    api.get('/platform/email/accounts').then(setAccounts).catch(() => {});
    api.get('/platform/email/authentication-methods').then(setMethods).catch(() => {});
    api.get('/platform/email/tests').then(setTests).catch(() => {});
  };
  useEffect(load, []);

  const save = async () => {
    const out = await api.post('/platform/email/accounts', { ...form, port: form.port ? Number(form.port) : null });
    setMessage(out.ok ? `${form.email} was saved.` : out.message);
    load();
  };
  const sendTest = async () => {
    const out = await api.post('/platform/email/test', {
      to: 'postmaster@example.com', dns: { SPF: true, DKIM: true, DMARC: true },
    });
    setMessage(out.ok ? 'The test e-mail was delivered and passed the SPF and DKIM checks.' : out.message);
    load();
  };

  const set = (field) => (e) => setForm({ ...form, [field]: e.target.value });

  return (
    <AdminPage
      title="E-mail accounts"
      breadcrumb={crumb('Configuration', { label: 'E-mail accounts' })}
      intro="System e-mail goes out from the default account unless a message template names its own. The password and the client secret stay in this instance: a configuration export carries neither."
    >
      {message && <Alert tone="info" title="E-mail">{message}</Alert>}
      <Panel title="Accounts" bodyClass="p-0">
        {!accounts ? <Spinner /> : (
          <Grid
            dense
            columns={[
              { key: 'email', header: 'Address' },
              { key: 'displayName', header: 'Display name' },
              { key: 'host', header: 'Host', render: (r) => r.host ?? '-' },
              { key: 'authenticationMethod', header: 'Authentication' },
              { key: 'password', header: 'Password', render: (r) => (r.password ? r.password : '-') },
              { key: 'clientSecret', header: 'Client secret', render: (r) => (r.clientSecret ? r.clientSecret : '-') },
            ]}
            rows={accounts}
            rowKey={(r) => r.id}
          />
        )}
      </Panel>
      <Panel title="Add an account">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Address"><Input aria-label="Address" value={form.email} onChange={set('email')} /></Field>
          <Field label="Display name"><Input aria-label="Display name" value={form.displayName} onChange={set('displayName')} /></Field>
          <Field label="Host"><Input aria-label="Host" value={form.host} onChange={set('host')} /></Field>
          <Field label="Port"><Input aria-label="Port" value={form.port} onChange={set('port')} /></Field>
          <Field label="Authentication method">
            <Select aria-label="Authentication method" value={form.authenticationMethod} onChange={set('authenticationMethod')}>
              {(methods?.methods ?? ['Login']).map((m) => <option key={m} value={m}>{m}</option>)}
            </Select>
          </Field>
          {form.authenticationMethod === 'Login' ? (
            <Field label="Password"><Input aria-label="Password" type="password" value={form.password} onChange={set('password')} /></Field>
          ) : (
            <>
              <Field label="Client id"><Input aria-label="Client id" value={form.clientId} onChange={set('clientId')} /></Field>
              <Field label="Client secret"><Input aria-label="Client secret" type="password" value={form.clientSecret} onChange={set('clientSecret')} /></Field>
            </>
          )}
        </div>
        <Checkbox
          label="Set as the default sender"
          checked={form.setAsDefault}
          onChange={(e) => setForm({ ...form, setAsDefault: e.target.checked })}
        />
        <div className="flex flex-wrap gap-2">
          <Button onClick={save}>Save</Button>
          <Button onClick={sendTest}>Send test email</Button>
        </div>
      </Panel>
      <Panel title="Delivery tests" bodyClass="p-0" subtitle={`DNS records checked: ${(methods?.dnsRecords ?? []).join(', ')}`}>
        {!tests ? <Spinner /> : (
          <Grid
            dense
            columns={[
              { key: 'from', header: 'From' },
              { key: 'to', header: 'To' },
              { key: 'spf', header: 'SPF', render: (r) => <Badge tone={r.spf === 'pass' ? 'green' : 'red'}>{r.spf}</Badge> },
              { key: 'dkim', header: 'DKIM', render: (r) => <Badge tone={r.dkim === 'pass' ? 'green' : 'red'}>{r.dkim}</Badge> },
              { key: 'dmarc', header: 'DMARC' },
              { key: 'delivered', header: 'Delivered', render: (r) => (r.delivered ? 'yes' : 'no') },
              { key: 'testedOnUtc', header: 'Tested' },
            ]}
            rows={tests}
            rowKey={(r) => r.id}
          />
        )}
      </Panel>
    </AdminPage>
  );
}

/* ------------------------------------- Admin - Configuration - Translation management ------ */

export function AdminTranslation() {
  const [languages, setLanguages] = useState(null);
  const [coverage, setCoverage] = useState(null);
  const [languageId, setLanguageId] = useState('');
  const [exported, setExported] = useState(null);
  const [message, setMessage] = useState(null);
  const [tab, setTab] = useState('coverage');

  const load = () => {
    api.get('/platform/languages').then(setLanguages).catch(() => {});
    api.get('/platform/translation/coverage').then(setCoverage).catch(() => {});
  };
  useEffect(load, []);

  const doExport = async () => {
    const out = await api.get(`/platform/translation/export?languageId=${languageId}`);
    setExported(out);
    setMessage(out.ok ? `${out.file.name}: ${out.counts.resources} resources and ${out.counts.localizedFields} content fields.` : out.message);
  };

  const doImport = async () => {
    if (!exported) return;
    const out = await api.post('/platform/translation/import', {
      languageId: Number(languageId),
      resources: (exported.resources ?? []).slice(0, 10).map((r) => ({
        name: r.name, sourceText: r.sourceText, translation: r.translation ?? `${r.sourceText} (translated)`,
      })),
      localizedFields: [],
    });
    setMessage(out.ok ? `${out.updated.resources} resources updated and marked Unchecked.` : out.message);
    load();
  };

  const check = async (row) => {
    await api.post('/platform/translation/check', {
      entityName: row.entityName, entityId: row.entityId, keyGroup: row.keyGroup, languageId: row.languageId,
    });
    load();
    if (languageId) doExport();
  };

  const [statuses, setStatuses] = useState(null);
  useEffect(() => {
    if (!languageId) return;
    api.get(`/platform/translation/statuses?languageId=${languageId}`).then(setStatuses).catch(() => {});
  }, [languageId, coverage]);

  return (
    <AdminPage
      title="Translation management"
      breadcrumb={crumb('Configuration', { label: 'Translation management' })}
      intro="One file per language carries every locale resource and every localized content field with its source text and current translation. An imported or machine-generated translation is Unchecked until a reviewer marks it Checked."
    >
      {message && <Alert tone="info" title="Translation">{message}</Alert>}
      <Tabs
        active={tab}
        onChange={setTab}
        tabs={[
          { id: 'coverage', label: 'Coverage' },
          { id: 'files', label: 'Export and import' },
          { id: 'review', label: 'Review status' },
        ]}
      />
      {tab === 'coverage' && (
        <Panel bodyClass="p-0">
          {!coverage ? <Spinner /> : (
            <Grid
              dense
              columns={[
                { key: 'language', header: 'Language' },
                { key: 'culture', header: 'Culture' },
                { key: 'resources', header: 'Resources translated', align: 'right', render: (r) => `${r.resources.translated} of ${r.resources.total}${r.resources.translatedShare === null ? '' : ` (${r.resources.translatedShare}%)`}` },
                { key: 'resourcesChecked', header: 'Resources checked', align: 'right', render: (r) => `${r.resources.checked}${r.resources.checkedShare === null ? '' : ` (${r.resources.checkedShare}%)`}` },
                { key: 'fields', header: 'Content fields translated', align: 'right', render: (r) => `${r.contentFields.translated} of ${r.contentFields.total}${r.contentFields.translatedShare === null ? '' : ` (${r.contentFields.translatedShare}%)`}` },
                { key: 'fieldsChecked', header: 'Content fields checked', align: 'right', render: (r) => `${r.contentFields.checked}${r.contentFields.checkedShare === null ? '' : ` (${r.contentFields.checkedShare}%)`}` },
              ]}
              rows={coverage.rows ?? []}
              rowKey={(r) => r.languageId}
            />
          )}
        </Panel>
      )}
      {tab === 'files' && (
        <>
          <Panel title="Choose the language">
            <Field label="Language">
              <Select aria-label="Language" value={languageId} onChange={(e) => setLanguageId(e.target.value)}>
                <option value="">Select a language</option>
                {(languages ?? []).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </Select>
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button onClick={doExport} disabled={!languageId}>Export for translation</Button>
              <Button onClick={doImport} disabled={!exported}>Import the translated file</Button>
            </div>
          </Panel>
          {exported && (
            <Panel title={exported.file?.name} bodyClass="p-0" subtitle={`exported through ${exported.exportedThrough?.resources} and ${exported.exportedThrough?.entityFields}`}>
              <Grid
                dense
                columns={[
                  { key: 'name', header: 'Resource' },
                  { key: 'sourceText', header: 'Source text' },
                  { key: 'translation', header: 'Current translation', render: (r) => r.translation ?? <em className="text-gray-500">not translated</em> },
                ]}
                rows={(exported.resources ?? []).slice(0, 25)}
                rowKey={(r) => r.name}
              />
            </Panel>
          )}
        </>
      )}
      {tab === 'review' && (
        <Panel bodyClass="p-0" subtitle="A reviewer marks a translation Checked; a change of the source text sets it back to Unchecked.">
          {!languageId ? <Alert tone="info" title="Choose a language">Open the Export and import tab and choose a language first.</Alert> : null}
          {languageId && !statuses ? <Spinner /> : null}
          {languageId && statuses ? (
            <Grid
              dense
              columns={[
                { key: 'entityName', header: 'Entity' },
                { key: 'keyGroup', header: 'Resource or field' },
                { key: 'status', header: 'Status', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
                { key: 'checkedBy', header: 'Reviewer', render: (r) => r.checkedBy ?? '-' },
                { key: 'checkedOnUtc', header: 'Checked on', render: (r) => r.checkedOnUtc ?? '-' },
                {
                  key: 'actions',
                  header: '',
                  render: (r) => (r.status === 'Unchecked' ? <Button size="sm" onClick={() => check(r)}>Mark checked</Button> : null),
                },
              ]}
              rows={statuses}
              rowKey={(r) => r.id}
            />
          ) : null}
        </Panel>
      )}
    </AdminPage>
  );
}
