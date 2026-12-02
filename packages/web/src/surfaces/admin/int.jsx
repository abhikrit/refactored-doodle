// nopCommerce administration - PRD-INT section 11.1:
//
//   Admin         | API clients and versions (scopes, store limits, keys, change log) | INT-001 | New
//   Admin         | Webhook subscriptions and delivery history                        | INT-003 | New
//   Admin         | Integration messages: log, failures, dead-letter with replay      | INT-004 | New
//   Admin         | Connectors: ERP, SAGE 200, PostGlobal, banks, government, sync    | INT-005..010, 012, 013 | New
//   Admin         | Posting batches and reconciliation exceptions                     | INT-005, INT-006 | New
//   Admin         | Government submissions: approval queue                            | INT-009 | New
//   Admin         | Local plugins (install, store and role limits)                    | INT-011 | Native
//   Admin         | ERP-managed field marker on the product edit page                 | INT-005 | Native page extended
//   Seller portal | Own webhook subscriptions                                         | INT-003 | New
//   External      | Integration console, registry, developer portal, sandbox, health  | INT-002, INT-004 | External product
//
// The gateway screens belong to the gateway product (decision API-GW); the console page here is
// the prototype's stand-in for them and says so.

import React, { useCallback, useEffect, useState } from 'react';
import { api, readOr } from '../../lib/api.js';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, Field, Grid, Input, KeyValue, Panel, Select, Spinner,
  StatTile, Tabs, Textarea, useTabs,
} from '../../ui/nop/kit.jsx';

const when = (value) => (value ? new Date(value).toLocaleString() : '-');
const crumb = (...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, ...items]} />
);
const post = (path, body) => api.post(path, body ?? {})
  .catch((err) => err.data ?? { ok: false, message: err.message });
// A read the caller's permission refuses answers with a reason, not with data; readOr returns a
// value shaped like the fallback with that reason carried on it, so the screen still renders.
const get = (path, fallback) => readOr(path, fallback);

const stateTone = (status) => {
  if (['Delivered', 'Active', 'Posted', 'Reconciled', 'Acknowledged', 'Sent', 'Ordered'].includes(status)) return 'success';
  if (['Queued', 'Sending', 'PendingVerification', 'PendingApproval', 'Open', 'Ready', 'Started', 'CartReturned'].includes(status)) return 'default';
  return 'warning';
};

/* =============================== API clients and versions ============================= */

export function AdminApiClients() {
  const [clients, setClients] = useState(null);
  const [versions, setVersions] = useState(null);
  const [calls, setCalls] = useState(null);
  const [changeLog, setChangeLog] = useState(null);
  const [form, setForm] = useState({
    name: '', scopes: [], storeIds: '1', rateLimit: '', windowSeconds: '60',
  });
  const [notice, setNotice] = useState(null);
  const TABS = ['Clients', 'Versions', 'Change log', 'Call log'].map((id) => ({ id, label: id }));
  const [active, setActive] = useTabs(TABS, 'Clients');

  const load = useCallback(() => {
    get('/integrations/clients', null).then(setClients);
    get('/integrations/versions', null).then(setVersions);
    get('/integrations/change-log', null).then(setChangeLog);
    get('/integrations/calls', []).then(setCalls);
  }, []);
  useEffect(load, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true || Array.isArray(res)
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  const toggleScope = (scope) => setForm((f) => ({
    ...f,
    scopes: f.scopes.includes(scope) ? f.scopes.filter((s) => s !== scope) : [...f.scopes, scope],
  }));

  return (
    <AdminPage title="API clients" intro="Which outside systems may call us, what each of them may do, and which versions of our interface are live.">
      {crumb({ label: 'Configuration' }, { label: 'API clients' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {clients === null ? <Spinner /> : null}

      <div className="grid gap-4 md:grid-cols-4">
        <StatTile label="Registered systems" value={(clients?.clients ?? []).length} />
        <StatTile label="Live interface versions" value={(versions?.versions ?? []).filter((v) => v.status === 'Active').length} />
        <StatTile label="Calls recorded" value={(calls ?? []).length} />
        <StatTile label="Refused calls" value={(calls ?? []).filter((c) => Number(c.status) >= 400).length} />
      </div>

      <Tabs tabs={TABS} active={active} onChange={setActive} />

      {active === 'Clients' ? (
        <>
          <Panel title="Let a new system in">
            <div className="grid gap-4 md:grid-cols-4 items-end">
              <Field label="System name"><Input aria-label="System name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
              <Field label="Stores it may read" hint="Leave as 1 for the only store."><Input aria-label="Stores it may read" value={form.storeIds} onChange={(e) => setForm({ ...form, storeIds: e.target.value })} /></Field>
              <Field label="Calls allowed in the window" hint="Leave empty for no limit."><Input aria-label="Calls allowed in the window" value={form.rateLimit} onChange={(e) => setForm({ ...form, rateLimit: e.target.value })} /></Field>
              <Field label="Window in seconds"><Input aria-label="Window in seconds" value={form.windowSeconds} onChange={(e) => setForm({ ...form, windowSeconds: e.target.value })} /></Field>
            </div>
            <div className="mt-3 flex flex-wrap gap-3">
              {(clients?.scopes ?? []).map((scope) => (
                <label key={scope} className="flex items-center gap-1.5 text-[13px]">
                  <input
                    type="checkbox"
                    checked={form.scopes.includes(scope)}
                    onChange={() => toggleScope(scope)}
                    aria-label={scope}
                  />
                  <span>{scope}</span>
                </label>
              ))}
            </div>
            <div className="mt-3">
              <Button onClick={async () => say(
                await post('/integrations/clients', {
                  name: form.name,
                  scopes: form.scopes,
                  storeIds: String(form.storeIds).split(',').map((s) => Number(s.trim())).filter((x) => !Number.isNaN(x)),
                  rateLimit: form.rateLimit === '' ? null : Number(form.rateLimit),
                  windowSeconds: Number(form.windowSeconds),
                }),
                'The system may now call us.',
              )}
              >
                Save
              </Button>
            </div>
          </Panel>

          <Panel title={`Systems (${(clients?.clients ?? []).length})`}>
            <Grid
              columns={[
                { header: 'Name', render: (row) => row.name },
                { header: 'What it may do', render: (row) => (row.scopes ?? []).join(', ') || '-' },
                { header: 'Stores', render: (row) => ((row.storeIds ?? []).length ? row.storeIds.join(', ') : 'every store') },
                { header: 'Calls allowed', render: (row) => (row.rateLimit ? `${row.rateLimit} per ${row.windowSeconds}s` : 'no limit set') },
                { header: 'Status', render: (row) => <Badge tone={row.status === 'Active' ? 'success' : 'warning'}>{row.status}</Badge> },
                {
                  header: '',
                  render: (row) => (
                    <div className="flex gap-2">
                      <Button variant="secondary" onClick={async () => say(await post(`/integrations/clients/${row.id}/rotate-key`), 'A new key was issued. It is shown once.')}>New key</Button>
                      <Button variant="secondary" onClick={async () => say(await post(`/integrations/clients/${row.id}/revoke`), 'The system can no longer call us.')}>Revoke</Button>
                    </div>
                  ),
                },
              ]}
              rows={clients?.clients ?? []}
              empty="No outside system is registered."
            />
          </Panel>
        </>
      ) : null}

      {active === 'Versions' ? (
        <Panel title="Interface versions">
          <Grid
            columns={[
              { header: 'Version', render: (row) => row.version },
              { header: 'Status', render: (row) => <Badge tone={stateTone(row.status)}>{row.status}</Badge> },
              { header: 'Published', render: (row) => when(row.releasedOnUtc) },
              { header: 'Notice given', render: (row) => when(row.deprecatedOnUtc) },
              { header: 'Stops working', render: (row) => when(row.retirementDate) },
              {
                header: '',
                render: (row) => (
                  <div className="flex gap-2">
                    <Button variant="secondary" onClick={async () => say(await post('/integrations/versions/deprecate', { version: row.version }), 'The version now carries its retirement date.')}>Give notice</Button>
                    <Button variant="secondary" onClick={async () => say(await post('/integrations/versions/retire', { version: row.version }), 'The version no longer answers.')}>Retire</Button>
                  </div>
                ),
              },
            ]}
            rows={versions?.versions ?? []}
            empty="No version is published."
          />
        </Panel>
      ) : null}

      {active === 'Change log' ? (
        <Panel title="What changed in each version">
          {(changeLog ?? []).map((row) => (
            <div key={row.version} className="mb-4">
              <div className="text-[13px] font-semibold">{row.version}</div>
              <Grid
                columns={[
                  { header: 'Change', render: (item) => item.change },
                  { header: 'Kind', render: (item) => item.kind ?? '-' },
                  { header: 'When', render: (item) => when(item.onUtc) },
                ]}
                rows={row.items ?? []}
                empty="Nothing recorded."
              />
            </div>
          ))}
        </Panel>
      ) : null}

      {active === 'Call log' ? (
        <Panel title="Calls we answered or refused">
          <Grid
            columns={[
              { header: 'When', render: (row) => when(row.atUtc) },
              { header: 'System', render: (row) => row.clientName ?? 'unknown' },
              { header: 'Asked for', render: (row) => row.resource },
              { header: 'Version', render: (row) => row.version ?? '-' },
              { header: 'Answer', render: (row) => <Badge tone={Number(row.status) < 400 ? 'success' : 'warning'}>{row.status}</Badge> },
              { header: 'Why', render: (row) => row.message ?? '-' },
            ]}
            rows={(calls ?? []).slice().reverse().slice(0, 100)}
            empty="No call has been made."
          />
        </Panel>
      ) : null}
    </AdminPage>
  );
}

/* ================================ webhook subscriptions =============================== */

export function AdminWebhooks({ sellerView = false }) {
  const [data, setData] = useState(null);
  const [deliveries, setDeliveries] = useState(null);
  const [form, setForm] = useState({ url: '', eventTypes: [] });
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    get('/integrations/subscriptions', null).then(setData);
  }, []);
  useEffect(load, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  const toggle = (type) => setForm((f) => ({
    ...f,
    eventTypes: f.eventTypes.includes(type) ? f.eventTypes.filter((t) => t !== type) : [...f.eventTypes, type],
  }));

  return (
    <AdminPage
      title={sellerView ? 'My notifications' : 'Notifications to other systems'}
      intro="Where we send a message when something happens, and whether each message arrived."
    >
      {crumb({ label: sellerView ? 'Seller' : 'Configuration' }, { label: 'Notifications' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {data === null ? <Spinner /> : null}

      <Panel title="Add an address">
        <div className="grid gap-4 md:grid-cols-2 items-end">
          <Field label="Address" hint="Must start with https://."><Input aria-label="Address" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} /></Field>
          <Button onClick={async () => say(
            await post('/integrations/subscriptions', { url: form.url, eventTypes: form.eventTypes }),
            'The address was saved. It starts receiving once it answers our check.',
          )}
          >
            Save
          </Button>
        </div>
        <div className="mt-3 flex flex-wrap gap-3">
          {(data?.eventTypes ?? []).map((type) => (
            <label key={type} className="flex items-center gap-1.5 text-[13px]">
              <input type="checkbox" checked={form.eventTypes.includes(type)} onChange={() => toggle(type)} aria-label={type} />
              <span>{type}</span>
            </label>
          ))}
        </div>
      </Panel>

      <Panel title={`Addresses (${(data?.subscriptions ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Address', render: (row) => row.url },
            { header: 'What it receives', render: (row) => (row.eventTypes ?? []).join(', ') },
            { header: 'Status', render: (row) => <Badge tone={stateTone(row.status)}>{row.status}</Badge> },
            { header: 'Failures in a row', render: (row) => row.consecutiveFailures ?? 0 },
            {
              header: '',
              render: (row) => (
                <div className="flex gap-2">
                  {row.status === 'PendingVerification' ? (
                    <Button variant="secondary" onClick={async () => say(await post(`/integrations/subscriptions/${row.id}/verify`), 'The address now receives messages.')}>Confirm</Button>
                  ) : null}
                  {row.status === 'Active' ? (
                    <Button variant="secondary" onClick={async () => say(await post(`/integrations/subscriptions/${row.id}/state`, { state: 'Paused', reason: 'the owner paused it' }), 'Paused.')}>Pause</Button>
                  ) : null}
                  {row.status === 'Paused' ? (
                    <Button variant="secondary" onClick={async () => say(await post(`/integrations/subscriptions/${row.id}/state`, { state: 'Active' }), 'Receiving again.')}>Resume</Button>
                  ) : null}
                  <Button variant="secondary" onClick={async () => setDeliveries(await get(`/integrations/subscriptions/${row.id}/deliveries`, null))}>History</Button>
                </div>
              ),
            },
          ]}
          rows={data?.subscriptions ?? []}
          empty="No address is set up."
        />
      </Panel>

      {deliveries ? (
        <Panel title="What we sent to this address">
          <Grid
            columns={[
              { header: 'When', render: (row) => when(row.enqueuedOnUtc) },
              { header: 'What happened', render: (row) => row.messageType },
              { header: 'About', render: (row) => `${row.entityName ?? ''} ${row.entityId ?? ''}`.trim() },
              { header: 'Status', render: (row) => <Badge tone={stateTone(row.status)}>{row.status}</Badge> },
              { header: 'Tries', render: (row) => row.attempts },
              { header: 'Last problem', render: (row) => row.lastError ?? '-' },
            ]}
            rows={deliveries.deliveries ?? []}
            empty="Nothing has been sent yet."
          />
        </Panel>
      ) : null}
    </AdminPage>
  );
}

/* ================================ integration messages =============================== */

export function AdminIntegrationMessages() {
  const [messages, setMessages] = useState(null);
  const [deadLetter, setDeadLetter] = useState(null);
  const [health, setHealth] = useState(null);
  const [policy, setPolicy] = useState(null);
  const [reason, setReason] = useState('');
  const [notice, setNotice] = useState(null);
  const TABS = ['Everything', 'Not delivered', 'How they are going'].map((id) => ({ id, label: id }));
  const [active, setActive] = useTabs(TABS, 'Everything');

  const load = useCallback(() => {
    get('/integrations/messages', []).then(setMessages);
    get('/integrations/dead-letter', []).then(setDeadLetter);
    get('/integrations/health?minutes=1440', null).then(setHealth);
    get('/integrations/retry-policy', null).then(setPolicy);
  }, []);
  useEffect(load, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  const rows = Array.isArray(messages) ? messages : [];
  const dead = Array.isArray(deadLetter) ? deadLetter : [];

  return (
    <AdminPage title="Messages to other systems" intro="Everything we are sending out, what failed, and what we are doing about it.">
      {crumb({ label: 'System' }, { label: 'Messages to other systems' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {messages === null ? <Spinner /> : null}

      <div className="grid gap-4 md:grid-cols-4">
        <StatTile label="Waiting" value={rows.filter((r) => r.status === 'Queued' || r.status === 'RetryWaiting').length} />
        <StatTile label="Delivered" value={rows.filter((r) => r.status === 'Delivered').length} />
        <StatTile label="Not delivered" value={dead.length} tone={dead.length ? 'warning' : 'default'} />
        <StatTile label="Tries allowed" value={policy?.maxAttempts ?? 'not set'} />
      </div>

      <Tabs tabs={TABS} active={active} onChange={setActive} />

      {active === 'Everything' ? (
        <Panel title={`Messages (${rows.length})`}>
          <Grid
            columns={[
              { header: 'When', render: (row) => when(row.enqueuedOnUtc) },
              { header: 'Going to', render: (row) => row.channel },
              { header: 'What happened', render: (row) => row.messageType ?? '-' },
              { header: 'Status', render: (row) => <Badge tone={stateTone(row.status)}>{row.status}</Badge> },
              { header: 'Tries', render: (row) => `${row.attempts ?? 0}${row.maxAttempts ? ` of ${row.maxAttempts}` : ''}` },
              { header: 'Next try', render: (row) => when(row.nextAttemptOnUtc) },
            ]}
            rows={rows.slice().reverse().slice(0, 100)}
            empty="Nothing is being sent."
          />
        </Panel>
      ) : null}

      {active === 'Not delivered' ? (
        <Panel title={`Kept for investigation (${dead.length})`}>
          <Field label="Reason" hint="A reason is needed before you send it again or drop it.">
            <Input aria-label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <Grid
            columns={[
              { header: 'When', render: (row) => when(row.enqueuedOnUtc) },
              { header: 'Going to', render: (row) => row.channel },
              { header: 'What happened', render: (row) => row.messageType ?? '-' },
              { header: 'Tries', render: (row) => row.attempts },
              { header: 'Last problem', render: (row) => row.lastError ?? '-' },
              {
                header: '',
                render: (row) => (
                  <div className="flex gap-2">
                    <Button variant="secondary" onClick={async () => say(await post(`/integrations/dead-letter/${row.id}/decide`, { action: 'replay', reason }), 'It is queued again.')}>Send again</Button>
                    <Button variant="secondary" onClick={async () => say(await post(`/integrations/dead-letter/${row.id}/decide`, { action: 'discard', reason }), 'It was dropped.')}>Drop</Button>
                  </div>
                ),
              },
            ]}
            rows={dead}
            empty="Everything has been delivered."
          />
        </Panel>
      ) : null}

      {active === 'How they are going' ? (
        <>
          <Panel title="Each connection in the last day">
            <Grid
              columns={[
                { header: 'Connection', render: (row) => row.integration },
                { header: 'Worked', render: (row) => row.success },
                { header: 'Failed', render: (row) => row.failure },
                { header: 'Share failing', render: (row) => `${Math.round((row.errorRate ?? 0) * 100)}%` },
                { header: 'Average wait', render: (row) => (row.averageLatencyMs === null ? '-' : `${row.averageLatencyMs} ms`) },
                { header: 'Calls a minute', render: (row) => row.throughputPerMinute },
                { header: 'Reachable', render: (row) => <Badge tone={row.up ? 'success' : 'warning'}>{row.up ? 'yes' : 'no'}</Badge> },
              ]}
              rows={health?.integrations ?? []}
              empty="No connection has been used yet."
            />
            <div className="mt-3">
              <Button variant="secondary" onClick={async () => say(await post('/integrations/health-check'), 'The check ran.')}>Check now</Button>
            </div>
          </Panel>
          <Panel title="What we do when a message fails">
            <KeyValue
              rows={[
                ['Tries allowed', policy?.maxAttempts ?? 'not set for this client'],
                ['Waits between tries', (policy?.delaySeconds ?? []).join(', ') || 'not set for this client'],
                ['Give up after', `${policy?.maxAttempts ?? '-'} tries, then it is kept for investigation`],
                ['Who may send it again', policy?.permissionToReplay ?? '-'],
              ]}
            />
          </Panel>
        </>
      ) : null}
    </AdminPage>
  );
}

/* ====================================== connectors =================================== */

export function AdminConnectors() {
  const [data, setData] = useState(null);
  const [form, setForm] = useState({
    systemName: '', adapterType: 'ERP', environment: 'Test', endpointUrl: '', credentials: '', interfaceVersion: '',
  });
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    get('/integrations/connectors', null).then(setData);
  }, []);
  useEffect(load, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  return (
    <AdminPage title="Connections to other systems" intro="The accounting, postal, bank, government and reference-data systems we exchange data with.">
      {crumb({ label: 'Configuration' }, { label: 'Connections' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {data === null ? <Spinner /> : null}

      <Panel title="Set up a connection">
        <div className="grid gap-4 md:grid-cols-6 items-end">
          <Field label="System"><Input aria-label="System" value={form.systemName} onChange={(e) => setForm({ ...form, systemName: e.target.value })} /></Field>
          <Field label="Kind">
            <Select aria-label="Kind" value={form.adapterType} onChange={(e) => setForm({ ...form, adapterType: e.target.value })}>
              {(data?.adapterTypes ?? []).map((t) => <option key={t} value={t}>{t}</option>)}
            </Select>
          </Field>
          <Field label="Which copy">
            <Select aria-label="Which copy" value={form.environment} onChange={(e) => setForm({ ...form, environment: e.target.value })}>
              {(data?.environments ?? []).map((t) => <option key={t} value={t}>{t}</option>)}
            </Select>
          </Field>
          <Field label="Address" hint="Must start with https://."><Input aria-label="Address" value={form.endpointUrl} onChange={(e) => setForm({ ...form, endpointUrl: e.target.value })} /></Field>
          <Field label="Sign-in secret" hint="Kept encrypted; never exported."><Input aria-label="Sign-in secret" value={form.credentials} onChange={(e) => setForm({ ...form, credentials: e.target.value })} /></Field>
          <Button onClick={async () => say(
            await post('/integrations/connectors', { ...form, isActive: true }),
            'The connection is set up and switched on.',
          )}
          >
            Save
          </Button>
        </div>
      </Panel>

      <Panel title={`Connections (${(data?.connectors ?? []).length})`}>
        <Grid
          columns={[
            { header: 'System', render: (row) => row.systemName },
            { header: 'Kind', render: (row) => row.adapterType },
            { header: 'Which copy', render: (row) => row.environment },
            { header: 'Address', render: (row) => row.endpointUrl ?? '-' },
            { header: 'Secret', render: (row) => (row.credentials ? 'kept' : 'not set') },
            { header: 'Who owns which data', render: (row) => Object.entries(row.masterOfRecord ?? {}).map(([k, v]) => `${k}: ${v}`).join('; ') || '-' },
            { header: 'On', render: (row) => <Badge tone={row.isActive ? 'success' : 'warning'}>{row.isActive ? 'yes' : 'no'}</Badge> },
          ]}
          rows={data?.connectors ?? []}
          empty="No connection is set up."
        />
      </Panel>

      <Panel title="Adapters installed">
        <Grid
          columns={[
            { header: 'System', render: (row) => row.systemName },
            { header: 'Kind', render: (row) => row.adapterType },
            { header: 'What it can do', render: (row) => (row.operations ?? []).join(', ') },
            { header: 'Built by', render: (row) => row.owner ?? '-' },
          ]}
          rows={data?.adapters ?? []}
          empty="No adapter is installed."
        />
      </Panel>
    </AdminPage>
  );
}

/* ================================ posting and reconciliation ========================= */

export function AdminPostings() {
  const [batches, setBatches] = useState(null);
  const [exceptions, setExceptions] = useState(null);
  const [report, setReport] = useState(null);
  const [note, setNote] = useState('');
  const [system, setSystem] = useState('SAGE200');
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    get('/integrations/posting/batches', null).then(setBatches);
    get('/integrations/posting/exceptions', null).then(setExceptions);
    get('/integrations/posting/report', null).then(setReport);
  }, []);
  useEffect(load, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  return (
    <AdminPage title="Posting to the accounts system" intro="What we sent to the accounts system, what it accepted, and where the two disagree.">
      {crumb({ label: 'Sales' }, { label: 'Posting to the accounts system' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {batches === null ? <Spinner /> : null}

      <Panel title="Close the period and send">
        <div className="grid gap-4 md:grid-cols-4 items-end">
          <Field label="System"><Input aria-label="System" value={system} onChange={(e) => setSystem(e.target.value)} /></Field>
          <Button onClick={async () => say(await post('/integrations/erp/close-period', { systemName: system }), 'The period is ready to send.')}>Close the period</Button>
          <Button onClick={async () => say(await post('/integrations/erp/posting-task', { systemName: system }), 'What was ready has been sent.')}>Send now</Button>
          <Button variant="secondary" onClick={async () => say(await post('/integrations/posting/reconcile', { systemName: system }), 'The two sets of figures were compared.')}>Compare figures</Button>
        </div>
      </Panel>

      <Panel title={`Batches (${(batches?.batches ?? []).length})`}>
        <Grid
          columns={[
            { header: 'System', render: (row) => row.systemName },
            { header: 'What', render: (row) => row.postingType },
            { header: 'Period from', render: (row) => when(row.periodStart) },
            { header: 'Amount', render: (row) => row.amount },
            { header: 'Status', render: (row) => <Badge tone={stateTone(row.status)}>{row.status}</Badge> },
            { header: 'Their reference', render: (row) => row.externalReference ?? '-' },
            { header: 'Open differences', render: (row) => row.openExceptions ?? 0 },
            {
              header: '',
              render: (row) => (row.status === 'Failed' ? (
                <Button variant="secondary" onClick={async () => say(await post(`/integrations/posting/batches/${row.id}/repost`), 'It will be sent again.')}>Send again</Button>
              ) : null),
            },
          ]}
          rows={batches?.batches ?? []}
          empty="Nothing has been posted."
        />
      </Panel>

      <Panel title={`Differences to resolve (${(exceptions?.exceptions ?? []).length})`}>
        <Field label="Note" hint="A note is needed before a difference can be closed.">
          <Input aria-label="Note" value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <Grid
          columns={[
            { header: 'System', render: (row) => row.systemName },
            { header: 'What', render: (row) => row.kind },
            { header: 'Ours', render: (row) => row.platformAmount ?? '-' },
            { header: 'Theirs', render: (row) => row.externalAmount ?? '-' },
            { header: 'Difference', render: (row) => row.difference ?? '-' },
            { header: 'Why', render: (row) => row.reason ?? '-' },
            {
              header: '',
              render: (row) => (
                <Button variant="secondary" onClick={async () => say(await post(`/integrations/posting/exceptions/${row.id}/resolve`, { note }), 'The difference is closed.')}>Close</Button>
              ),
            },
          ]}
          rows={exceptions?.exceptions ?? []}
          empty="The two sets of figures agree."
        />
      </Panel>

      {report ? (
        <Panel title="Posting and reconciliation report">
          <Grid
            columns={[
              { header: 'System', render: (row) => row.systemName },
              { header: 'What', render: (row) => row.postingType },
              { header: 'Amount', render: (row) => row.amount },
              { header: 'Status', render: (row) => row.status },
              { header: 'Open differences', render: (row) => row.openExceptions },
            ]}
            rows={report.rows ?? []}
            empty="Nothing to report."
          />
        </Panel>
      ) : null}
    </AdminPage>
  );
}

/* ============================== government submissions =============================== */

export function AdminSubmissions() {
  const [data, setData] = useState(null);
  const [form, setForm] = useState({ systemName: '', submissionType: 'report', payload: '' });
  const [reason, setReason] = useState('');
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    get('/integrations/submissions', null).then(setData);
  }, []);
  useEffect(load, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  return (
    <AdminPage title="Submissions to government" intro="What we are about to send to a regulator or a government system, and who approved it.">
      {crumb({ label: 'Reports' }, { label: 'Submissions to government' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {data === null ? <Spinner /> : null}

      <Panel title="Prepare a submission">
        <div className="grid gap-4 md:grid-cols-4 items-end">
          <Field label="System"><Input aria-label="System" value={form.systemName} onChange={(e) => setForm({ ...form, systemName: e.target.value })} /></Field>
          <Field label="What it is">
            <Select aria-label="What it is" value={form.submissionType} onChange={(e) => setForm({ ...form, submissionType: e.target.value })}>
              {(data?.types ?? ['report', 'complaint escalation']).map((t) => <option key={t} value={t}>{t}</option>)}
            </Select>
          </Field>
          <Field label="What is being sent"><Textarea aria-label="What is being sent" rows={2} value={form.payload} onChange={(e) => setForm({ ...form, payload: e.target.value })} /></Field>
          <Button onClick={async () => say(
            await post('/integrations/submissions', { ...form, payload: form.payload }),
            'It is saved and waits for a second person to approve it. Nothing has been sent.',
          )}
          >
            Save
          </Button>
        </div>
      </Panel>

      <Panel title={`Waiting for approval (${(data?.submissions ?? []).filter((s) => s.status === 'PendingApproval').length})`}>
        <Field label="Reason to decline">
          <Input aria-label="Reason to decline" value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <Grid
          columns={[
            { header: 'System', render: (row) => row.systemName },
            { header: 'What it is', render: (row) => row.submissionType },
            { header: 'Prepared by', render: (row) => row.preparedBy ?? '-' },
            { header: 'Status', render: (row) => <Badge tone={stateTone(row.status)}>{row.status}</Badge> },
            { header: 'Their reference', render: (row) => row.reference ?? '-' },
            {
              header: '',
              render: (row) => (row.status === 'PendingApproval' ? (
                <div className="flex gap-2">
                  <Button onClick={async () => say(await post(`/integrations/submissions/${row.id}/decide`, { decision: 'approve' }), 'Approved and sent.')}>Approve</Button>
                  <Button variant="secondary" onClick={async () => say(await post(`/integrations/submissions/${row.id}/decide`, { decision: 'decline', reason }), 'Declined. Nothing was sent.')}>Decline</Button>
                </div>
              ) : null),
            },
          ]}
          rows={data?.submissions ?? []}
          empty="Nothing is waiting."
        />
      </Panel>
    </AdminPage>
  );
}

/* ============================== the gateway console (external) ======================= */

export function AdminGatewayConsole() {
  const [console_, setConsole] = useState(null);
  const [portal, setPortal] = useState(null);
  const [systems, setSystems] = useState(null);
  const [traffic, setTraffic] = useState(null);
  const TABS = ['Connections', 'Registry', 'Developer portal', 'Traffic'].map((id) => ({ id, label: id }));
  const [active, setActive] = useTabs(TABS, 'Connections');

  useEffect(() => {
    get('/integrations/gateway/console', null).then(setConsole);
    get('/integrations/gateway/portal', null).then(setPortal);
    get('/integrations/gateway/systems', null).then(setSystems);
    get('/integrations/gateway/traffic', []).then(setTraffic);
  }, []);

  return (
    <AdminPage title="Integration console" intro="The gateway that sits in front of our interface: which systems are connected, how they are behaving, and what partners can read.">
      {crumb({ label: 'Configuration' }, { label: 'Integration console' })}
      <Alert tone="default">
        The gateway is a separate product and these screens belong to it. What is shown here is
        the prototype standing in for them.
      </Alert>
      <Tabs tabs={TABS} active={active} onChange={setActive} />

      {active === 'Connections' ? (
        <Panel title="Endpoints">
          <Grid
            columns={[
              { header: 'Route', render: (row) => row.route },
              { header: 'Method', render: (row) => row.method },
              { header: 'Goes to', render: (row) => row.target },
              { header: 'Secret', render: (row) => row.credential },
              { header: 'Reachable', render: (row) => <Badge tone={row.health === 'up' ? 'success' : 'warning'}>{row.health}</Badge> },
              { header: 'Last problem', render: (row) => when(row.lastErrorOnUtc) },
              { header: 'Test area', render: (row) => (row.sandbox ? 'yes' : 'no') },
            ]}
            rows={console_?.endpoints ?? []}
            empty="No endpoint is set up."
          />
        </Panel>
      ) : null}

      {active === 'Registry' ? (
        <Panel title="Connected systems">
          <Grid
            columns={[
              { header: 'System', render: (row) => row.systemName },
              { header: 'Owner', render: (row) => row.owner ?? '-' },
              { header: 'Interface version', render: (row) => row.interfaceVersion ?? '-' },
              { header: 'Test address', render: (row) => row.testEndpoint ?? '-' },
              { header: 'Live address', render: (row) => row.productionEndpoint ?? '-' },
              { header: 'Earlier versions', render: (row) => (row.history ?? []).length },
            ]}
            rows={systems?.systems ?? []}
            empty="No system is registered."
          />
        </Panel>
      ) : null}

      {active === 'Developer portal' ? (
        <Panel title="What a partner developer sees">
          <Grid
            columns={[
              { header: 'Version', render: (row) => row.version },
              { header: 'Status', render: (row) => row.status },
              { header: 'Reference', render: (row) => row.openApi },
              { header: 'Changes listed', render: (row) => row.changeLog },
            ]}
            rows={portal?.published ?? []}
            empty="No version is published."
          />
          <div className="mt-3 text-[13px] text-nop-muted">
            {`What a partner may ask for: ${(portal?.scopes ?? []).join(', ')}`}
          </div>
        </Panel>
      ) : null}

      {active === 'Traffic' ? (
        <Panel title="Calls through the gateway">
          <Grid
            columns={[
              { header: 'When', render: (row) => when(row.atUtc) },
              { header: 'System', render: (row) => row.clientName ?? 'unknown' },
              { header: 'Route', render: (row) => row.route },
              { header: 'Answer', render: (row) => <Badge tone={Number(row.status) < 400 ? 'success' : 'warning'}>{row.status}</Badge> },
              { header: 'Why', render: (row) => row.reason ?? '-' },
            ]}
            rows={(Array.isArray(traffic) ? traffic : []).slice().reverse().slice(0, 100)}
            empty="No call has passed through."
          />
        </Panel>
      ) : null}
    </AdminPage>
  );
}
