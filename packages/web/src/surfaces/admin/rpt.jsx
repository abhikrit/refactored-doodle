// nopCommerce administration - the analytics screens of PRD-RPT section 11.1:
//   Fast and slow movers and stock-level report (RPT-001)
//   Extract datasets, runs, manifests, data dictionary (RPT-003)
//   KPI catalogue (RPT-002)
//   Advertising spend import (RPT-011)
//   External consumers and BI connections (RPT-004, RPT-008)
//   Operator metrics (RPT-009)
//   Public metrics selection (RPT-007)
// The dashboards themselves live in the BI platform, which the source does not name; the screens
// here are the nopCommerce side.

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, Field, Grid, Input, KeyValue, Panel, Select, Spinner,
  StatTile, Tabs, Textarea, Checkbox,
} from '../../ui/nop/kit.jsx';

const crumb = (group, ...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: group }, ...items]} />
);
const when = (v) => (v ? new Date(v).toLocaleString('en-GB') : '-');
const TONE = {
  Running: 'blue', Succeeded: 'green', Failed: 'red',
  Draft: 'slate', Active: 'green', Superseded: 'amber', Retired: 'slate',
  Validating: 'blue', Loaded: 'green', Rejected: 'red', Replaced: 'slate',
  Sent: 'green',
};
const tone = (v) => TONE[v] ?? 'slate';

/* ------------------------------------------------- the movers report --------------------- */

export function AdminMoversReport() {
  const [report, setReport] = useState(null);
  const [sort, setSort] = useState('desc');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [message, setMessage] = useState(null);

  const run = async () => {
    const query = [from ? `from=${from}` : null, to ? `to=${to}` : null, `sort=${sort}`]
      .filter(Boolean).join('&');
    const out = await api.get(`/analytics/movers?${query}`);
    if (out.ok !== true) { setMessage(out.message ?? 'That report could not be run.'); setReport(null); return; }
    setMessage(null);
    setReport(out);
  };

  return (
    <AdminPage
      title="Fast and slow movers"
      breadcrumb={crumb('Reports', { label: 'Fast and slow movers' })}
      intro="What sold in the period, what is left on the shelf and how many days that stock will last. The stock figures come from the inventory module; this report never changes stock."
    >
      {message && <Alert tone="warning">{message}</Alert>}
      <Panel title="Choose a period">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="From"><Input aria-label="From" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="To"><Input aria-label="To" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          <Field label="Show">
            <Select aria-label="Show" value={sort} onChange={(e) => setSort(e.target.value)}>
              <option value="desc">the fast movers first</option>
              <option value="asc">the slow movers first</option>
            </Select>
          </Field>
        </div>
        <Button variant="primary" onClick={run}>Run</Button>
      </Panel>
      {report && (
        <Panel title={report.report} subtitle={`${report.periodDays} days`} bodyClass="p-0">
          <Grid
            dense
            columns={[
              { key: 'product', header: 'Product' },
              { key: 'unitsSold', header: 'Sold', align: 'right' },
              { key: 'sellableStock', header: 'On the shelf', align: 'right' },
              { key: 'daysOfCover', header: 'Days of cover', align: 'right', render: (r) => (r.daysOfCover === null ? 'nothing sold' : r.daysOfCover) },
              { key: 'perWarehouse', header: 'Where', render: (r) => (r.perWarehouse ?? []).map((w) => `${w.warehouseId ?? 'main'}: ${w.sellable}`).join(', ') || '-' },
            ]}
            rows={report.rows}
            rowKey={(r) => r.productId}
            empty="Nothing to show for that period."
          />
        </Panel>
      )}
    </AdminPage>
  );
}

/* ------------------------------------------------- extracts and the dictionary ----------- */

export function AdminExtracts() {
  const [datasets, setDatasets] = useState(null);
  const [runs, setRuns] = useState(null);
  const [dictionary, setDictionary] = useState(null);
  const [quality, setQuality] = useState(null);
  const [states, setStates] = useState(null);
  const [tab, setTab] = useState('datasets');
  const [message, setMessage] = useState(null);
  const [form, setForm] = useState({
    name: '', sourceTable: 'Order', mode: 'ChangeFeed', insertOnly: false, fields: '',
  });

  const load = useCallback(() => {
    api.get('/analytics/datasets').then(setDatasets).catch(() => setDatasets([]));
    api.get('/analytics/extracts/runs').then(setRuns).catch(() => setRuns([]));
    api.get('/analytics/data-dictionary').then(setDictionary).catch(() => {});
    api.get('/analytics/data-quality').then(setQuality).catch(() => {});
    api.get('/analytics/states').then(setStates).catch(() => {});
  }, []);
  useEffect(load, [load]);

  const save = async () => {
    const fields = form.fields.split('\n').map((line) => {
      const [name, type, dataClass, treatment] = line.split(',').map((p) => p.trim());
      return name ? {
        name, type: type || 'string', sourceColumn: name, dataClass: dataClass || 'None', treatment: treatment || 'None',
      } : null;
    }).filter(Boolean);
    const out = await api.post('/analytics/datasets', { ...form, fields });
    setMessage(out.ok
      ? `${form.name} is configured. Its first run reads everything; after that only what changed.`
      : out.message);
    load();
  };
  const run = async (datasetId) => {
    const out = await api.post('/analytics/extracts/run', { datasetId });
    setMessage(out.ok
      ? `${out.rowCount} rows went to the warehouse${(out.treatedFields ?? []).length > 0 ? `, with ${out.treatedFields.join(', ')} hidden or hashed first` : ''}.`
      : `That run failed: ${out.error ?? out.message}. Nothing was lost - the next run starts where the last good one stopped.`);
    load();
  };
  const retry = async (runId) => {
    const out = await api.post('/analytics/extracts/retry', { runId });
    setMessage(out.ok ? 'The run was tried again and finished.' : (out.message ?? 'It could not be tried again.'));
    load();
  };

  return (
    <AdminPage
      title="Data extracts"
      breadcrumb={crumb('Configuration', { label: 'Data extracts' })}
      intro="What this shop sends to the reporting warehouse, when, and what is hidden or hashed before it leaves. Personal fields can be turned into a one-way code or dropped entirely; the key for that never leaves this instance."
    >
      {message && <Alert tone="info" title="Extracts">{message}</Alert>}
      <Tabs
        active={tab}
        onChange={setTab}
        tabs={[
          { id: 'datasets', label: 'Datasets', count: (datasets ?? []).length },
          { id: 'runs', label: 'Runs', count: (runs ?? []).length },
          { id: 'dictionary', label: 'Data dictionary' },
          { id: 'quality', label: 'Data quality' },
        ]}
      />
      {tab === 'datasets' && (
        <>
          <Panel bodyClass="p-0">
            {!datasets ? <Spinner /> : (
              <Grid
                dense
                columns={[
                  { key: 'name', header: 'Dataset' },
                  { key: 'sourceTable', header: 'From' },
                  { key: 'mode', header: 'Reads' },
                  { key: 'fields', header: 'Fields', align: 'right', render: (r) => (r.fields ?? []).length },
                  { key: 'watermark', header: 'Up to', align: 'right' },
                  {
                    key: 'actions',
                    header: '',
                    render: (r) => <Button size="sm" onClick={() => run(r.id)}>Send now</Button>,
                  },
                ]}
                rows={datasets}
                rowKey={(r) => r.id}
                empty="No dataset is configured yet."
              />
            )}
          </Panel>
          <Panel title="Add a dataset">
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Name"><Input aria-label="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
              <Field label="Table"><Input aria-label="Table" value={form.sourceTable} onChange={(e) => setForm({ ...form, sourceTable: e.target.value })} /></Field>
              <Field label="How it reads changes">
                <Select aria-label="How it reads changes" value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value })}>
                  <option value="ChangeFeed">from the change records</option>
                  <option value="Timestamp">by the last-changed time</option>
                  <option value="IdRange">by the record number</option>
                  <option value="Full">everything, every time</option>
                </Select>
              </Field>
            </div>
            <Checkbox
              label="This table is only ever added to"
              checked={form.insertOnly}
              onChange={(e) => setForm({ ...form, insertOnly: e.target.checked })}
            />
            <Field label="Fields, one per line: name, type, class (None, Personal, Sensitive), what to do (None, Pseudonymise, Remove)">
              <Textarea aria-label="Fields" rows={4} value={form.fields} onChange={(e) => setForm({ ...form, fields: e.target.value })} />
            </Field>
            <Button variant="primary" onClick={save}>Save</Button>
            {states && (
              <p className="text-[13px] text-nop-muted mt-2">
                {states.tablesWithoutUpdateTimestamp.join(', ')} keep no last-changed time, so those
                read from the change records or in full.
              </p>
            )}
          </Panel>
        </>
      )}
      {tab === 'runs' && (
        <Panel bodyClass="p-0">
          {!runs ? <Spinner /> : (
            <Grid
              dense
              columns={[
                { key: 'dataset', header: 'Dataset' },
                { key: 'startedOnUtc', header: 'Started', render: (r) => when(r.startedOnUtc) },
                { key: 'status', header: 'Status', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
                { key: 'rowCount', header: 'Rows', align: 'right', render: (r) => r.rowCount ?? '-' },
                { key: 'manifest', header: 'Checksum', render: (r) => r.manifest?.checksum ?? '-' },
                { key: 'treatedFields', header: 'Hidden or hashed', render: (r) => (r.treatedFields ?? []).join(', ') || '-' },
                { key: 'error', header: 'Problem', render: (r) => r.error ?? '-' },
                {
                  key: 'actions',
                  header: '',
                  render: (r) => (r.status === 'Failed'
                    ? <Button size="sm" onClick={() => retry(r.id)}>Try again</Button>
                    : null),
                },
              ]}
              rows={runs}
              rowKey={(r) => r.id}
              empty="No run yet."
            />
          )}
        </Panel>
      )}
      {tab === 'dictionary' && (
        <Panel bodyClass="p-0" subtitle="published with every manifest">
          {!dictionary ? <Spinner /> : (
            <Grid
              dense
              columns={[
                { key: 'dataset', header: 'Dataset' },
                { key: 'name', header: 'Field' },
                { key: 'type', header: 'Type' },
                { key: 'sourceTable', header: 'From table' },
                { key: 'sourceColumn', header: 'From column' },
                { key: 'dataClass', header: 'Class', render: (r) => <Badge tone={r.dataClass === 'None' ? 'slate' : 'amber'}>{r.dataClass}</Badge> },
                { key: 'treatment', header: 'Before it leaves' },
                { key: 'description', header: 'What it is', render: (r) => r.description ?? '-' },
              ]}
              rows={dictionary.fields ?? []}
              rowKey={(r) => r.id}
              empty="Nothing is extracted yet."
            />
          )}
        </Panel>
      )}
      {tab === 'quality' && (
        <Panel bodyClass="p-0">
          {!quality ? <Spinner /> : (
            <Grid
              dense
              columns={[
                { key: 'dataset', header: 'Dataset' },
                { key: 'rule', header: 'Rule' },
                { key: 'count', header: 'Rows', align: 'right' },
                { key: 'sampleKeys', header: 'For example', render: (r) => (r.sampleKeys ?? []).join(', ') },
                { key: 'blocking', header: 'Stopped the load', render: (r) => (r.blocking ? 'yes' : 'no') },
              ]}
              rows={quality.findings ?? []}
              rowKey={(r) => r.id}
              empty="No data-quality problem has been found."
            />
          )}
        </Panel>
      )}
    </AdminPage>
  );
}

/* ------------------------------------------------- the KPI catalogue --------------------- */

export function AdminKpiCatalogue() {
  const [kpis, setKpis] = useState(null);
  const [message, setMessage] = useState(null);
  const [form, setForm] = useState({
    code: '', name: '', description: '', formula: '', unit: '', owner: '', target: '', dimensions: '',
  });

  const load = useCallback(() => {
    api.get('/analytics/kpis').then(setKpis).catch(() => setKpis([]));
  }, []);
  useEffect(load, [load]);

  const save = async () => {
    const out = await api.post('/analytics/kpis', {
      ...form,
      target: form.target === '' ? null : Number(form.target),
      dimensions: form.dimensions.split(',').map((d) => d.trim()).filter(Boolean),
    });
    setMessage(out.ok
      ? `${form.code} is saved as a draft. Activate it to make every dashboard use it.`
      : `${out.message}${(out.unknownFields ?? []).length > 0 ? ` (${out.unknownFields.join(', ')})` : ''}`);
    load();
  };
  const activate = async (kpiId) => {
    const out = await api.post('/analytics/kpis/activate', { kpiId });
    setMessage(out.ok
      ? `It is active${out.supersededVersion ? `, and version ${out.supersededVersion} stays for the periods it covered` : ''}.`
      : out.message);
    load();
  };
  const retire = async (kpiId) => {
    const out = await api.post('/analytics/kpis/retire', { kpiId });
    setMessage(out.ok ? 'It is retired and will not appear on a new dashboard.' : out.message);
    load();
  };
  const loadLogistics = async () => {
    const out = await api.post('/analytics/kpis/load-logistics', {});
    setMessage(out.ok ? `${(out.loaded ?? []).length} logistics definitions are in the catalogue as drafts.` : out.message);
    load();
  };

  const rows = Array.isArray(kpis) ? kpis : [];

  return (
    <AdminPage
      title="KPI catalogue"
      breadcrumb={crumb('Reports', { label: 'KPI catalogue' })}
      intro="One definition per figure. Every dashboard reads from here, so a number means the same thing wherever it appears. Changing a definition makes a new version: the old one stays for the periods it covered."
    >
      {message && <Alert tone="info" title="KPI catalogue">{message}</Alert>}
      <div className="grid gap-3 sm:grid-cols-3">
        <StatTile label="Active" value={rows.filter((k) => k.status === 'Active').length} tone="green" />
        <StatTile label="Draft" value={rows.filter((k) => k.status === 'Draft').length} tone="amber" />
        <StatTile label="Superseded" value={rows.filter((k) => k.status === 'Superseded').length} tone="slate" />
      </div>
      <Panel bodyClass="p-0" actions={<Button size="sm" onClick={loadLogistics}>Add the logistics definitions</Button>}>
        {!kpis ? <Spinner /> : (
          <Grid
            dense
            columns={[
              { key: 'code', header: 'Code' },
              { key: 'name', header: 'Name' },
              { key: 'formula', header: 'How it is worked out' },
              { key: 'unit', header: 'Unit' },
              { key: 'owner', header: 'Owner' },
              { key: 'version', header: 'Version', align: 'right' },
              { key: 'status', header: 'Status', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
              {
                key: 'actions',
                header: '',
                render: (r) => (
                  <span className="flex gap-1">
                    {r.status === 'Draft' && <Button size="sm" onClick={() => activate(r.id)}>Activate</Button>}
                    {r.status === 'Active' && <Button size="sm" variant="secondary" onClick={() => retire(r.id)}>Retire</Button>}
                  </span>
                ),
              },
            ]}
            rows={rows}
            rowKey={(r) => r.id}
            empty="The catalogue is empty."
          />
        )}
      </Panel>
      <Panel title="Add a definition">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Code"><Input aria-label="Code" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} /></Field>
          <Field label="Name"><Input aria-label="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Unit"><Input aria-label="Unit" value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} /></Field>
          <Field label="Who owns the definition"><Input aria-label="Who owns the definition" value={form.owner} onChange={(e) => setForm({ ...form, owner: e.target.value })} /></Field>
          <Field label="Target (optional)"><Input aria-label="Target" value={form.target} onChange={(e) => setForm({ ...form, target: e.target.value })} /></Field>
          <Field label="Drill-down order"><Input aria-label="Drill-down order" value={form.dimensions} onChange={(e) => setForm({ ...form, dimensions: e.target.value })} /></Field>
        </div>
        <Field label="How it is worked out (only fields in the data dictionary)">
          <Input aria-label="Formula" value={form.formula} onChange={(e) => setForm({ ...form, formula: e.target.value })} />
        </Field>
        <Field label="What it means"><Input aria-label="What it means" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
        <Button variant="primary" onClick={save}>Save as a draft</Button>
      </Panel>
    </AdminPage>
  );
}

/* ------------------------------------------------- the spend import --------------------- */

export function AdminAdSpend() {
  const [rows, setRows] = useState(null);
  const [imports, setImports] = useState(null);
  const [context, setContext] = useState(null);
  const [content, setContent] = useState('date,source,campaign,channel,amount,currency\n');
  const [result, setResult] = useState(null);
  const [message, setMessage] = useState(null);

  const load = useCallback(() => {
    api.get('/analytics/ad-spend').then((r) => setRows(Array.isArray(r) ? r : [])).catch(() => setRows([]));
    api.get('/analytics/ad-spend/imports').then((r) => setImports(Array.isArray(r) ? r : [])).catch(() => setImports([]));
    api.get('/analytics/ad-spend/upload-context').then(setContext).catch(() => {});
  }, []);
  useEffect(load, [load]);

  const upload = async () => {
    const out = await api.post('/analytics/ad-spend', { fileName: 'spend.csv', content });
    setResult(out);
    setMessage(out.ok
      ? `${out.loaded} rows loaded${out.rejected.length > 0 ? `, ${out.rejected.length} not` : ''}${out.replacedEarlierRows > 0 ? `. ${out.replacedEarlierRows} earlier rows for the same source and dates were replaced, so nothing is counted twice.` : '.'}`
      : (out.message ?? 'Nothing was loaded.'));
    load();
  };

  return (
    <AdminPage
      title="Advertising spend"
      breadcrumb={crumb('Reports', { label: 'Advertising spend' })}
      intro="What was spent on advertising, so the cost reports can show what an order really costs. Load the same source and dates again and the earlier figures are replaced, never added."
    >
      {message && <Alert tone={result?.ok ? 'success' : 'warning'} title="Advertising spend">{message}</Alert>}
      <Panel title="Load a file" subtitle={context?.context ? `checked by the ${context.context.code} upload policy` : null}>
        <Field label="The file: date, source, campaign, channel, amount, currency">
          <Textarea aria-label="The file" rows={6} value={content} onChange={(e) => setContent(e.target.value)} />
        </Field>
        <Button variant="primary" onClick={upload}>Load</Button>
      </Panel>
      {result?.rejected?.length > 0 && (
        <Panel title="Rows that were not loaded" bodyClass="p-0">
          <Grid
            dense
            columns={[
              { key: 'row', header: 'Row', render: (r) => JSON.stringify(r.row) },
              { key: 'reasons', header: 'Why', render: (r) => r.reasons.join('; ') },
            ]}
            rows={result.rejected}
            rowKey={(r, i) => i}
          />
        </Panel>
      )}
      <Panel title="Spend that counts" bodyClass="p-0">
        {!rows ? <Spinner /> : (
          <Grid
            dense
            columns={[
              { key: 'date', header: 'Date' },
              { key: 'source', header: 'Source' },
              { key: 'campaign', header: 'Campaign' },
              { key: 'channel', header: 'Channel' },
              { key: 'amount', header: 'Amount', align: 'right' },
              { key: 'currency', header: 'Currency' },
            ]}
            rows={rows}
            rowKey={(r) => r.id}
            empty="No spend has been loaded."
          />
        )}
      </Panel>
      <Panel title="Files loaded" bodyClass="p-0">
        {!imports ? <Spinner /> : (
          <Grid
            dense
            columns={[
              { key: 'fileName', header: 'File' },
              { key: 'uploadedOnUtc', header: 'Loaded', render: (r) => when(r.uploadedOnUtc) },
              { key: 'sources', header: 'Sources', render: (r) => (r.sources ?? []).join(', ') },
              { key: 'from', header: 'From', render: (r) => r.from ?? '-' },
              { key: 'to', header: 'To', render: (r) => r.to ?? '-' },
              { key: 'loaded', header: 'Rows', align: 'right', render: (r) => r.loaded ?? 0 },
              { key: 'status', header: 'Status', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
            ]}
            rows={imports}
            rowKey={(r) => r.id}
            empty="No file has been loaded."
          />
        )}
      </Panel>
    </AdminPage>
  );
}

/* ------------------------------------------------- consumers and BI connections --------- */

export function AdminBiConnections() {
  const [consumers, setConsumers] = useState(null);
  const [connections, setConnections] = useState(null);
  const [groups, setGroups] = useState(null);
  const [schedules, setSchedules] = useState(null);
  const [deliveries, setDeliveries] = useState(null);
  const [powerBi, setPowerBi] = useState(null);
  const [datasets, setDatasets] = useState(null);
  const [tab, setTab] = useState('consumers');
  const [message, setMessage] = useState(null);
  const [consumer, setConsumer] = useState({
    name: '', systemName: '', datasets: [], credential: '',
  });
  const [connection, setConnection] = useState({
    name: '', kind: 'ownBiTool', method: 'odata', credential: '',
  });
  const [group, setGroup] = useState({
    name: '', roles: '', sensitiveData: false,
  });

  const load = useCallback(() => {
    api.get('/analytics/consumers').then((r) => setConsumers(Array.isArray(r) ? r : [])).catch(() => setConsumers([]));
    api.get('/analytics/bi/connections').then((r) => setConnections(Array.isArray(r) ? r : [])).catch(() => setConnections([]));
    api.get('/analytics/bi/groups').then((r) => setGroups(Array.isArray(r) ? r : [])).catch(() => setGroups([]));
    api.get('/analytics/schedules').then((r) => setSchedules(Array.isArray(r) ? r : [])).catch(() => setSchedules([]));
    api.get('/analytics/deliveries').then((r) => setDeliveries(Array.isArray(r) ? r : [])).catch(() => setDeliveries([]));
    api.get('/analytics/bi/power-bi').then(setPowerBi).catch(() => {});
    api.get('/analytics/datasets').then((r) => setDatasets(Array.isArray(r) ? r : [])).catch(() => setDatasets([]));
  }, []);
  useEffect(load, [load]);

  const saveConsumer = async () => {
    const out = await api.post('/analytics/consumers', consumer);
    setMessage(out.ok
      ? `${consumer.name} may receive ${consumer.datasets.join(', ') || 'nothing yet'}. Its credential is kept here, encrypted, and never travels in a configuration pack.`
      : out.message);
    load();
  };
  const saveConnection = async () => {
    const out = await api.post('/analytics/bi/connections', connection);
    setMessage(out.ok ? 'The connection is saved, read-only.' : out.message);
    load();
  };
  const saveGroup = async () => {
    const out = await api.post('/analytics/bi/groups', {
      ...group, roles: group.roles.split(',').map((r) => r.trim()).filter(Boolean),
    });
    setMessage(out.ok ? 'The group is saved. The change is in the reporting platform log.' : out.message);
    load();
  };
  const deliver = async (consumerId) => {
    const out = await api.post('/analytics/consumers/deliver', { consumerId, mode: 'batch' });
    setMessage(out.ok
      ? `${out.delivered.length} dataset(s) sent.`
      : `Not sent: ${out.message} (${(out.notAuthorised ?? []).join(', ')})`);
    load();
  };
  const runSchedule = async (scheduleId) => {
    const out = await api.post('/analytics/schedules/run', { scheduleId });
    setMessage(out.ok ? `${out.sent} sent, ${out.failed.length} failed.` : out.message);
    load();
  };

  const toggleDataset = (name) => setConsumer({
    ...consumer,
    datasets: consumer.datasets.includes(name)
      ? consumer.datasets.filter((d) => d !== name)
      : [...consumer.datasets, name],
  });

  return (
    <AdminPage
      title="Reporting connections"
      breadcrumb={crumb('Configuration', { label: 'Reporting connections' })}
      intro="Who may read reporting data and how. Every connection is read-only and no outside system can write to the shop; credentials live here, encrypted, and never in a configuration pack."
    >
      {message && <Alert tone="info" title="Reporting connections">{message}</Alert>}
      <Tabs
        active={tab}
        onChange={setTab}
        tabs={[
          { id: 'consumers', label: 'Other systems', count: (consumers ?? []).length },
          { id: 'connections', label: 'BI connections', count: (connections ?? []).length },
          { id: 'groups', label: 'Who sees what', count: (groups ?? []).length },
          { id: 'schedules', label: 'Scheduled reports', count: (schedules ?? []).length },
          { id: 'powerbi', label: 'Power BI' },
        ]}
      />
      {tab === 'consumers' && (
        <>
          <Panel bodyClass="p-0">
            {!consumers ? <Spinner /> : (
              <Grid
                dense
                columns={[
                  { key: 'name', header: 'System' },
                  { key: 'systemName', header: 'Identifier' },
                  { key: 'datasets', header: 'May receive', render: (r) => (r.datasets ?? []).join(', ') },
                  { key: 'credentialStored', header: 'Credential', render: (r) => (r.credentialStored ? 'stored, encrypted' : 'not entered') },
                  {
                    key: 'actions',
                    header: '',
                    render: (r) => <Button size="sm" onClick={() => deliver(r.id)}>Send now</Button>,
                  },
                ]}
                rows={consumers}
                rowKey={(r) => r.id}
                empty="No other system is registered."
              />
            )}
          </Panel>
          <Panel title="Register a system">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Name"><Input aria-label="Name" value={consumer.name} onChange={(e) => setConsumer({ ...consumer, name: e.target.value })} /></Field>
              <Field label="Identifier"><Input aria-label="Identifier" value={consumer.systemName} onChange={(e) => setConsumer({ ...consumer, systemName: e.target.value })} /></Field>
              <Field label="Credential"><Input aria-label="Credential" type="password" value={consumer.credential} onChange={(e) => setConsumer({ ...consumer, credential: e.target.value })} /></Field>
            </div>
            <Field label="Datasets it may receive">
              <div className="flex flex-wrap gap-3">
                {(datasets ?? []).map((d) => (
                  <Checkbox
                    key={d.id}
                    label={d.name}
                    checked={consumer.datasets.includes(d.name)}
                    onChange={() => toggleDataset(d.name)}
                  />
                ))}
              </div>
            </Field>
            <Button variant="primary" onClick={saveConsumer}>Save</Button>
          </Panel>
        </>
      )}
      {tab === 'connections' && (
        <>
          <Panel bodyClass="p-0">
            {!connections ? <Spinner /> : (
              <Grid
                dense
                columns={[
                  { key: 'name', header: 'Connection' },
                  { key: 'kind', header: 'Kind' },
                  { key: 'method', header: 'How' },
                  { key: 'readOnly', header: 'Read-only', render: () => 'yes' },
                  { key: 'credentialStored', header: 'Credential', render: (r) => (r.credentialStored ? 'stored, encrypted' : 'not entered') },
                ]}
                rows={connections}
                rowKey={(r) => r.id}
                empty="No BI connection is configured."
              />
            )}
          </Panel>
          <Panel title="Add a connection">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Name"><Input aria-label="Connection name" value={connection.name} onChange={(e) => setConnection({ ...connection, name: e.target.value })} /></Field>
              <Field label="How it connects">
                <Select aria-label="How it connects" value={connection.method} onChange={(e) => setConnection({ ...connection, method: e.target.value })}>
                  <option value="odata">OData</option>
                  <option value="jdbc">JDBC</option>
                  <option value="directDatabase">a direct database connection</option>
                </Select>
              </Field>
              <Field label="Credential"><Input aria-label="Connection credential" type="password" value={connection.credential} onChange={(e) => setConnection({ ...connection, credential: e.target.value })} /></Field>
            </div>
            <Button variant="primary" onClick={saveConnection}>Save</Button>
          </Panel>
        </>
      )}
      {tab === 'groups' && (
        <>
          <Panel bodyClass="p-0" subtitle="who may open which dashboard, and who may see sensitive fields">
            {!groups ? <Spinner /> : (
              <Grid
                dense
                columns={[
                  { key: 'name', header: 'Group' },
                  { key: 'roles', header: 'Roles', render: (r) => (r.roles ?? []).join(', ') },
                  { key: 'sensitiveData', header: 'Sensitive fields', render: (r) => (r.sensitiveData ? 'yes' : 'masked') },
                  { key: 'rowScope', header: 'Rows limited to', render: (r) => (r.rowScope ? JSON.stringify(r.rowScope) : 'everything') },
                ]}
                rows={groups}
                rowKey={(r) => r.id}
                empty="No group is configured."
              />
            )}
          </Panel>
          <Panel title="Add or change a group">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Group"><Input aria-label="Group" value={group.name} onChange={(e) => setGroup({ ...group, name: e.target.value })} /></Field>
              <Field label="Roles (comma separated)"><Input aria-label="Roles" value={group.roles} onChange={(e) => setGroup({ ...group, roles: e.target.value })} /></Field>
            </div>
            <Checkbox
              label="This group may see sensitive and personal fields"
              checked={group.sensitiveData}
              onChange={(e) => setGroup({ ...group, sensitiveData: e.target.checked })}
            />
            <Button variant="primary" onClick={saveGroup}>Save</Button>
          </Panel>
        </>
      )}
      {tab === 'schedules' && (
        <>
          <Panel bodyClass="p-0">
            {!schedules ? <Spinner /> : (
              <Grid
                dense
                columns={[
                  { key: 'report', header: 'Report' },
                  { key: 'frequency', header: 'How often' },
                  { key: 'recipients', header: 'To', render: (r) => (r.recipients ?? []).join(', ') },
                  { key: 'format', header: 'As' },
                  {
                    key: 'actions',
                    header: '',
                    render: (r) => <Button size="sm" onClick={() => runSchedule(r.id)}>Send now</Button>,
                  },
                ]}
                rows={schedules}
                rowKey={(r) => r.id}
                empty="Nothing is scheduled."
              />
            )}
          </Panel>
          <Panel title="What was sent" bodyClass="p-0">
            {!deliveries ? <Spinner /> : (
              <Grid
                dense
                columns={[
                  { key: 'report', header: 'Report' },
                  { key: 'to', header: 'To' },
                  { key: 'at', header: 'When', render: (r) => when(r.at) },
                  { key: 'status', header: 'Status', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
                  { key: 'reason', header: 'Problem', render: (r) => r.reason ?? '-' },
                ]}
                rows={deliveries}
                rowKey={(r) => r.id}
                empty="Nothing has been sent."
              />
            )}
          </Panel>
        </>
      )}
      {tab === 'powerbi' && (
        <Panel title="Power BI">
          {!powerBi ? <Spinner /> : (
            <>
              <KeyValue
                rows={[
                  { label: 'Licensed', value: powerBi.licensed ? 'yes' : 'no' },
                  { label: 'Workspace', value: powerBi.workspace ?? '-' },
                  { label: 'Reports', value: powerBi.licensed ? 'listed in the workspace' : 'none, because there is no licence' },
                ]}
              />
              {!powerBi.licensed && (
                <Alert tone="info" className="mt-2">
                  Only the bundled stub is installed: its page links to the paid plugin and there is
                  no data connection. The shop can read the warehouse with its own tool instead.
                </Alert>
              )}
            </>
          )}
        </Panel>
      )}
    </AdminPage>
  );
}

/* ------------------------------------------------- operator metrics and public metrics -- */

export function AdminOperatorMetrics() {
  const [metrics, setMetrics] = useState(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [message, setMessage] = useState(null);

  const run = async () => {
    const query = [from ? `from=${from}` : null, to ? `to=${to}` : null].filter(Boolean).join('&');
    const out = await api.get(`/analytics/operator-metrics${query ? `?${query}` : ''}`);
    if (out.ok !== true) { setMessage(out.message ?? 'Those metrics are not open to you.'); setMetrics(null); return; }
    setMessage(null);
    setMetrics(out);
  };
  useEffect(() => { run(); }, []);

  return (
    <AdminPage
      title="Operator metrics"
      breadcrumb={crumb('Reports', { label: 'Operator metrics' })}
      intro="How much each person and team handled, how often they met their promised times, and how often work came back. Staff who may see only their own figures see only their own."
    >
      {message && <Alert tone="warning">{message}</Alert>}
      <Panel title="Choose a period">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="From"><Input aria-label="From" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="To"><Input aria-label="To" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        </div>
        <Button variant="primary" onClick={run}>Run</Button>
      </Panel>
      {metrics && (
        <>
          {metrics.ownFiguresOnly && <Alert tone="info">You are seeing your own figures.</Alert>}
          {metrics.definitionsNotStatedInSource && (
            <Alert tone="warning">
              Rework and disputes are not counted until someone says what counts as each. Set those
              two definitions in the configuration.
            </Alert>
          )}
          <Panel bodyClass="p-0">
            <Grid
              dense
              columns={[
                { key: 'operator', header: 'Person' },
                { key: 'team', header: 'Team', render: (r) => r.team ?? '-' },
                { key: 'handled', header: 'Handled', align: 'right' },
                { key: 'slaMetShare', header: 'On time', align: 'right', render: (r) => (r.slaMetShare === null ? '-' : `${Math.round(r.slaMetShare * 100)}%`) },
                { key: 'reworkRate', header: 'Came back', align: 'right', render: (r) => (r.reworkRate === null ? 'not defined' : `${Math.round(r.reworkRate * 100)}%`) },
                { key: 'disputeRate', header: 'Disputed', align: 'right', render: (r) => (r.disputeRate === null ? 'not defined' : `${Math.round(r.disputeRate * 100)}%`) },
              ]}
              rows={metrics.rows}
              rowKey={(r) => r.operator}
              empty="Nothing was handled in that period."
            />
          </Panel>
          <Panel title="By team" bodyClass="p-0">
            <Grid
              dense
              columns={[
                { key: 'team', header: 'Team' },
                { key: 'operators', header: 'People', align: 'right' },
                { key: 'handled', header: 'Handled', align: 'right' },
              ]}
              rows={metrics.byTeam}
              rowKey={(r) => r.team}
            />
          </Panel>
        </>
      )}
    </AdminPage>
  );
}

export function AdminPublicMetrics() {
  const [metrics, setMetrics] = useState(null);
  const [dictionary, setDictionary] = useState(null);
  const [snapshot, setSnapshot] = useState(null);
  const [message, setMessage] = useState(null);
  const [form, setForm] = useState({
    code: '', label: '', fields: '', aggregate: 'count',
  });

  const load = useCallback(() => {
    api.get('/analytics/public/metrics').then((r) => setMetrics(Array.isArray(r) ? r : [])).catch(() => setMetrics([]));
    api.get('/analytics/data-dictionary').then(setDictionary).catch(() => {});
    api.get('/analytics/public/page').then(setSnapshot).catch(() => {});
  }, []);
  useEffect(load, [load]);

  const save = async () => {
    const out = await api.post('/analytics/public/metrics', {
      ...form, fields: form.fields.split(',').map((f) => f.trim()).filter(Boolean),
    });
    setMessage(out.ok
      ? `${form.label} will appear on the public page.`
      : `${out.message}${(out.personalFields ?? []).length > 0 ? ` (${out.personalFields.join(', ')})` : ''}`);
    load();
  };
  const build = async () => {
    const out = await api.post('/analytics/public/snapshot', {});
    setMessage(out.ok
      ? `The page was rebuilt${out.minimumNotConfigured ? ', but no smallest-group size is set, so nothing is held back yet' : ''}.`
      : out.message);
    load();
  };

  return (
    <AdminPage
      title="Public figures"
      breadcrumb={crumb('Content management', { label: 'Public figures' })}
      intro="The handful of totals anyone may see without signing in. Only totals, never a person: a figure built from too few records is held back, and a field that identifies someone cannot be chosen at all."
    >
      {message && <Alert tone="info" title="Public figures">{message}</Alert>}
      <Panel bodyClass="p-0">
        {!metrics ? <Spinner /> : (
          <Grid
            dense
            columns={[
              { key: 'code', header: 'Code' },
              { key: 'label', header: 'Shown as' },
              { key: 'aggregate', header: 'Worked out by' },
              { key: 'fields', header: 'From', render: (r) => (r.fields ?? []).join(', ') || '-' },
            ]}
            rows={metrics}
            rowKey={(r) => r.id}
            empty="No figure is published."
          />
        )}
      </Panel>
      <Panel title="Add a figure" actions={<Button size="sm" onClick={build}>Rebuild the page</Button>}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Code"><Input aria-label="Code" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} /></Field>
          <Field label="Shown as"><Input aria-label="Shown as" value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} /></Field>
          <Field label="Worked out by">
            <Select aria-label="Worked out by" value={form.aggregate} onChange={(e) => setForm({ ...form, aggregate: e.target.value })}>
              <option value="count">counting the records</option>
              <option value="sum">adding the amounts</option>
            </Select>
          </Field>
          <Field label="Fields (comma separated)"><Input aria-label="Fields" value={form.fields} onChange={(e) => setForm({ ...form, fields: e.target.value })} /></Field>
        </div>
        <Button variant="primary" onClick={save}>Save</Button>
        {dictionary?.personalFields?.length > 0 && (
          <p className="text-[13px] text-nop-muted mt-2">
            These fields identify a person and cannot be published: {dictionary.personalFields.join(', ')}.
          </p>
        )}
      </Panel>
      {snapshot?.published && (
        <Panel title="What the public page shows now" bodyClass="p-0" subtitle={when(snapshot.builtOnUtc)}>
          <Grid
            dense
            columns={[
              { key: 'label', header: 'Figure' },
              { key: 'value', header: 'Value', align: 'right', render: (r) => (r.suppressed ? r.message : r.value) },
              { key: 'records', header: 'From records', align: 'right' },
            ]}
            rows={snapshot.figures}
            rowKey={(r) => r.code}
          />
        </Panel>
      )}
    </AdminPage>
  );
}
