// nopCommerce administration - the channel screens of PRD-CHN section 11.1:
//   SMS providers, log, inbound commands, opt-out keywords (CHN-005, CHN-012)
//   Channel accounts and templates: WhatsApp, WeChat, Telegram, push, voice
//     (CHN-004, CHN-006 to CHN-008, CHN-013)
//   USSD and IVR menu editor (CHN-003, CHN-004)
//   PWA settings per store (CHN-002)
//   Agent networks, members, commission rules and commissions (CHN-009)
// External authentication is the native screen (CHN-011), so it is linked, not rebuilt. The live
// chat console is the CRM-008 licensed plugin and the mobile and field apps are external products.

import React, { useCallback, useEffect, useState } from 'react';
import { api, asList, isRefused } from '../../lib/api.js';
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
  Queued: 'slate', Sending: 'blue', Sent: 'blue', Delivered: 'green', Failed: 'red',
  Suppressed: 'amber', Refused: 'red', Received: 'blue',
  Active: 'green', Suspended: 'amber', Deactivated: 'slate',
  Accrued: 'blue', Paid: 'green', Reversed: 'slate',
  InMenu: 'blue', Completed: 'green', TimedOut: 'amber',
};
const tone = (v) => TONE[v] ?? 'slate';

/* ------------------------------------------------- SMS ----------------------------------- */

export function AdminSmsChannel() {
  const [list, setList] = useState(null);
  const [queue, setQueue] = useState(null);
  const [inbound, setInbound] = useState(null);
  const [check, setCheck] = useState(null);
  const [quiet, setQuiet] = useState(null);
  const [capabilities, setCapabilities] = useState(null);
  const [tab, setTab] = useState('providers');
  const [message, setMessage] = useState(null);
  const [form, setForm] = useState({
    systemName: '', name: '', primary: false, secondary: false, credential: '',
  });

  const load = useCallback(() => {
    api.get('/channels/sms/providers').then(setList).catch(() => setList([]));
    api.get('/channels/sms/queue').then(setQueue).catch(() => setQueue([]));
    api.get('/channels/sms/inbound').then(setInbound).catch(() => setInbound([]));
    api.get('/channels/sms/configuration-check').then(setCheck).catch(() => {});
    api.get('/channels/sms/quiet-hours').then(setQuiet).catch(() => {});
    api.get('/channels/sms/capabilities').then(setCapabilities).catch(() => {});
  }, []);
  useEffect(load, [load]);

  const save = async () => {
    const out = await api.post('/channels/sms/providers', {
      ...form, credential: form.credential || null,
    });
    setMessage(out.ok
      ? `${form.name} is saved.${form.primary ? ' It is now the provider the shop sends through.' : ''}`
      : (out.message ?? 'That provider could not be saved.'));
    setForm({
      systemName: '', name: '', primary: false, secondary: false, credential: '',
    });
    load();
  };
  const send = async (id) => {
    const out = await api.post('/channels/sms/send', { queuedSmsId: id });
    setMessage(out.ok
      ? `Sent. The provider reference is ${out.providerMessageId ?? 'not given'}.`
      : `${out.reason ?? out.message}${out.retrying ? ' It will be tried again.' : ''}`);
    load();
  };

  if (!list) return <AdminPage title="SMS"><Spinner /></AdminPage>;
  const rows = Array.isArray(queue) ? queue : [];
  return (
    <AdminPage
      title="SMS"
      breadcrumb={crumb('Configuration', { label: 'SMS' })}
      intro="The aggregator the shop sends text messages through, the messages waiting to go out, what customers texted in, and the keywords that stop and start messages. The engine decides what is sent; this channel delivers it."
    >
      {message && <Alert tone="info">{message}</Alert>}
      {check && check.brevoInstalled === true && (
        <Alert tone="danger" title="A bundled plugin is in the way">{check.message}</Alert>
      )}
      {check && check.twilioNeedsClientConfirmation === true && (
        <Alert tone="warning" title="Open item">
          The bundled Twilio plugin is not used as the main provider until the client confirms it.
          {check.activeSmsProviderSystemName
            ? ` The shop sends through ${check.activeSmsProviderSystemName}.`
            : ' No provider is set yet.'}
        </Alert>
      )}
      <div className="grid gap-3 sm:grid-cols-3">
        <StatTile label="Waiting to go out" value={rows.filter((r) => r.status === 'Queued').length} />
        <StatTile label="Delivered" value={rows.filter((r) => r.status === 'Delivered').length} tone="green" />
        <StatTile label="Not sent" value={rows.filter((r) => ['Failed', 'Suppressed'].includes(r.status)).length} tone="amber" />
      </div>
      <Tabs
        tabs={[
          { id: 'providers', label: 'Providers', count: list.length },
          { id: 'queue', label: 'Message log', count: rows.length },
          { id: 'inbound', label: 'What came in', count: (inbound ?? []).length },
          { id: 'keywords', label: 'Keywords and quiet hours' },
        ]}
        active={tab}
        onChange={setTab}
      />
      {tab === 'providers' && (
        <>
          <Panel title="The providers" bodyClass="p-0">
            <Grid
              columns={[
                { key: 'name', header: 'Provider' },
                { key: 'systemName', header: 'System name' },
                { key: 'primary', header: 'Main', render: (r) => (r.primary ? <Badge tone="green">main</Badge> : '-') },
                { key: 'secondary', header: 'Fallback', render: (r) => (r.secondary ? <Badge tone="blue">fallback</Badge> : '-') },
                { key: 'credentialStored', header: 'Key', render: (r) => (r.credentialStored ? 'stored on this instance' : 'not set') },
              ]}
              rows={list}
              rowKey={(r) => r.id}
              empty="No provider is set up yet."
            />
          </Panel>
          <Panel title="Add a provider" subtitle="The key stays on this instance and is never written into a configuration pack.">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="System name"><Input aria-label="System name" value={form.systemName} onChange={(e) => setForm({ ...form, systemName: e.target.value })} /></Field>
              <Field label="Name"><Input aria-label="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
              <Field label="Key or token"><Input aria-label="Key or token" type="password" value={form.credential} onChange={(e) => setForm({ ...form, credential: e.target.value })} /></Field>
              <Field label="Use it for">
                <div className="space-y-1">
                  <Checkbox label="the main provider" checked={form.primary} onChange={(e) => setForm({ ...form, primary: e.target.checked })} />
                  <Checkbox label="the fallback after the retries" checked={form.secondary} onChange={(e) => setForm({ ...form, secondary: e.target.checked })} />
                </div>
              </Field>
            </div>
            <Button variant="primary" onClick={save}>Save</Button>
          </Panel>
          {capabilities && (
            <Panel title="What an adapter has to do">
              <KeyValue
                rows={[
                  ['Operations', (capabilities.contractOperations ?? []).join(', ')],
                  ['Also implements', capabilities.implementsCoreSmsProvider ? `the shop's own SMS provider type (${capabilities.coreMethod})` : 'nothing else'],
                  ['Longest message', `${capabilities.maximumLength} characters`],
                  ['Delivery receipts', capabilities.supportsDeliveryReceipt ? 'yes' : 'no'],
                  ['Pictures', capabilities.supportsMedia ? 'yes' : 'no'],
                ]}
              />
            </Panel>
          )}
        </>
      )}
      {tab === 'queue' && (
        <Panel title="Message log" bodyClass="p-0">
          <Grid
            dense
            columns={[
              { key: 'to', header: 'To' },
              { key: 'text', header: 'Message', render: (r) => (r.text ?? '').slice(0, 60) },
              { key: 'senderId', header: 'Sender ID', render: (r) => r.senderId ?? 'not set' },
              { key: 'status', header: 'State', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
              { key: 'suppressedReason', header: 'Why not', render: (r) => r.suppressedReason ?? r.failedReason ?? '-' },
              { key: 'queuedOnUtc', header: 'Queued', render: (r) => when(r.queuedOnUtc) },
              {
                key: 'actions',
                header: '',
                align: 'right',
                render: (r) => (r.status === 'Queued'
                  ? <Button size="sm" onClick={() => send(r.id)}>Send now</Button>
                  : null),
              },
            ]}
            rows={rows}
            rowKey={(r) => r.id}
            empty="Nothing has been queued yet."
          />
        </Panel>
      )}
      {tab === 'inbound' && (
        <Panel title="What came in" bodyClass="p-0">
          <Grid
            dense
            columns={[
              { key: 'from', header: 'From' },
              { key: 'text', header: 'Message' },
              { key: 'handledAs', header: 'Treated as', render: (r) => r.handledAs ?? 'not handled' },
              { key: 'keyword', header: 'Keyword', render: (r) => r.keyword ?? '-' },
              { key: 'receivedOnUtc', header: 'Received', render: (r) => when(r.receivedOnUtc) },
            ]}
            rows={inbound ?? []}
            rowKey={(r) => r.id}
            empty="Nobody has texted in yet."
          />
        </Panel>
      )}
      {tab === 'keywords' && (
        <>
          <Panel
            title="Keywords"
            subtitle="A customer texts one of these to stop or start messages, or to ask something. The words themselves are set in the configuration pack."
          >
            <Alert tone="info">
              A stop or start keyword is passed straight to the preference store, which is the one
              place a customer&apos;s choice is kept. This channel keeps no list of its own.
            </Alert>
          </Panel>
          {quiet && (
            <Panel title="Quiet hours">
              <KeyValue
                rows={[
                  ['Kept by', 'the notification preferences module'],
                  ['Held by', quiet.heldByTrk005 ? 'the message engine, which releases it afterwards' : '-'],
                  ['This channel', quiet.chnHoldsNoQuietHoursSetting ? 'holds no quiet hours of its own' : '-'],
                  ['One-time codes', quiet.securityCodesSentAtOnce ? 'go at once, quiet hours and all' : '-'],
                  ['Set', quiet.trkSettings?.quietHours ? JSON.stringify(quiet.trkSettings.quietHours) : 'not set'],
                ]}
              />
            </Panel>
          )}
        </>
      )}
    </AdminPage>
  );
}

/* ------------------------------------------------- channel accounts ---------------------- */

export function AdminChannelAccounts() {
  const [accounts, setAccounts] = useState(null);
  const [messages, setMessages] = useState(null);
  const [capabilities, setCapabilities] = useState(null);
  const [keys, setKeys] = useState(null);
  const [tab, setTab] = useState('accounts');
  const [note, setNote] = useState(null);
  const [form, setForm] = useState({
    channel: 'whatsapp', accountRef: '', credential: '', templates: '', chatRoutingOn: true,
  });

  const load = useCallback(() => {
    api.get('/channels/accounts').then(setAccounts).catch(() => setAccounts([]));
    api.get('/channels/messages').then(setMessages).catch(() => setMessages([]));
    api.get('/channels/messages/capabilities').then(setCapabilities).catch(() => {});
    api.get('/channels/keys').then(setKeys).catch(() => {});
  }, []);
  useEffect(load, [load]);

  const save = async () => {
    const templates = form.templates.split('\n').map((line) => line.trim()).filter(Boolean)
      .map((name) => ({ name, approved: true }));
    const out = await api.post('/channels/accounts', {
      ...form, templates, credential: form.credential || null,
    });
    setNote(out.ok
      ? `The ${form.channel} account is saved. The key is encrypted on this instance and never leaves it in a configuration pack.`
      : (out.message ?? 'That account could not be saved.'));
    setForm({ ...form, accountRef: '', credential: '' });
    load();
  };

  if (!accounts) return <AdminPage title="Channel accounts"><Spinner /></AdminPage>;
  const outbound = (messages ?? []).filter((m) => m.direction === 'outbound');
  const inbound = (messages ?? []).filter((m) => m.direction === 'inbound');
  return (
    <AdminPage
      title="Channel accounts"
      breadcrumb={crumb('Configuration', { label: 'Channel accounts' })}
      intro="The WhatsApp, WeChat, Telegram, push and voice accounts the shop uses, the templates the provider approved, and every message that went out or came in."
    >
      {note && <Alert tone="info">{note}</Alert>}
      <Tabs
        tabs={[
          { id: 'accounts', label: 'Accounts', count: accounts.length },
          { id: 'sent', label: 'Sent', count: outbound.length },
          { id: 'received', label: 'Received', count: inbound.length },
          { id: 'capabilities', label: 'What each channel can carry' },
        ]}
        active={tab}
        onChange={setTab}
      />
      {tab === 'accounts' && (
        <>
          <Panel title="The accounts" bodyClass="p-0">
            <Grid
              columns={[
                { key: 'channel', header: 'Channel' },
                { key: 'accountRef', header: 'Account' },
                { key: 'credentialStored', header: 'Key', render: (r) => (r.credentialStored ? 'stored on this instance' : 'not set') },
                { key: 'templates', header: 'Templates', render: (r) => (r.templates ?? []).map((t) => t.name ?? t).join(', ') || '-' },
                { key: 'chatRoutingOn', header: 'Chat', render: (r) => (r.chatRoutingOn ? <Badge tone="green">on</Badge> : <Badge>off</Badge>) },
              ]}
              rows={accounts}
              rowKey={(r) => r.id}
              empty="No channel account is connected yet."
            />
          </Panel>
          <Panel title="Connect an account" subtitle="Keys are encrypted per instance and refused in configuration packs.">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Channel">
                <Select aria-label="Channel" value={form.channel} onChange={(e) => setForm({ ...form, channel: e.target.value })}>
                  <option value="whatsapp">WhatsApp</option>
                  <option value="wechat">WeChat</option>
                  <option value="telegram">Telegram</option>
                  <option value="push">Push</option>
                  <option value="voice">Voice</option>
                </Select>
              </Field>
              <Field label="Account reference"><Input aria-label="Account reference" value={form.accountRef} onChange={(e) => setForm({ ...form, accountRef: e.target.value })} /></Field>
              <Field label="Key or token"><Input aria-label="Key or token" type="password" value={form.credential} onChange={(e) => setForm({ ...form, credential: e.target.value })} /></Field>
              <Field label="Chat">
                <Checkbox label="route what customers send to the console" checked={form.chatRoutingOn} onChange={(e) => setForm({ ...form, chatRoutingOn: e.target.checked })} />
              </Field>
            </div>
            <Field label="Templates the provider approved" hint="One per line.">
              <Textarea aria-label="Templates the provider approved" rows={3} value={form.templates} onChange={(e) => setForm({ ...form, templates: e.target.value })} />
            </Field>
            <Button variant="primary" onClick={save}>Save</Button>
          </Panel>
          {keys && (keys.nativeSecretKeysRefusedInPacks ?? []).length > 0 && (
            <Panel title="Keys a configuration pack may never carry">
              <ul className="list-disc pl-5 text-sm text-slate-600 dark:text-slate-300">
                {[...(keys.keys ?? []).filter((k) => k.secret).map((k) => k.key),
                  ...(keys.nativeSecretKeysRefusedInPacks ?? [])].map((k) => <li key={k}>{k}</li>)}
              </ul>
            </Panel>
          )}
        </>
      )}
      {tab === 'sent' && (
        <Panel title="Sent" bodyClass="p-0">
          <Grid
            dense
            columns={[
              { key: 'channel', header: 'Channel' },
              { key: 'to', header: 'To' },
              { key: 'templateName', header: 'Template', render: (r) => r.templateName ?? '-' },
              { key: 'text', header: 'Message', render: (r) => (r.text ?? '').slice(0, 50) },
              { key: 'status', header: 'State', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
              { key: 'reason', header: 'Why not', render: (r) => r.reason ?? '-' },
              { key: 'queuedOnUtc', header: 'When', render: (r) => when(r.queuedOnUtc) },
            ]}
            rows={outbound}
            rowKey={(r) => r.id}
            empty="Nothing has gone out yet."
          />
        </Panel>
      )}
      {tab === 'received' && (
        <Panel title="Received" bodyClass="p-0">
          <Grid
            dense
            columns={[
              { key: 'channel', header: 'Channel' },
              { key: 'from', header: 'From' },
              { key: 'text', header: 'Message' },
              { key: 'attachments', header: 'Files', render: (r) => (r.attachments ?? []).join(', ') || '-' },
              { key: 'refusedAttachments', header: 'Files refused', render: (r) => (r.refusedAttachments ?? []).join(', ') || '-' },
              { key: 'receivedOnUtc', header: 'When', render: (r) => when(r.receivedOnUtc) },
            ]}
            rows={inbound}
            rowKey={(r) => r.id}
            empty="Nothing has come in yet."
          />
        </Panel>
      )}
      {tab === 'capabilities' && (
        <Panel title="What each channel can carry" bodyClass="p-0">
          <Grid
            columns={[
              { key: 'channel', header: 'Channel' },
              { key: 'supportsTemplates', header: 'Templates', render: (r) => (r.supportsTemplates ? 'yes' : 'no') },
              { key: 'supportsMedia', header: 'Pictures and files', render: (r) => (r.supportsMedia ? 'yes' : 'no') },
              { key: 'supportsDeliveryReceipt', header: 'Delivery receipts', render: (r) => (r.supportsDeliveryReceipt ? 'yes' : 'no') },
              { key: 'needsOptIn', header: 'Needs an opt-in', render: (r) => (r.needsOptIn ? 'yes' : 'no') },
            ]}
            rows={capabilities?.channels ?? []}
            rowKey={(r) => r.channel}
            empty="No channel reports its capabilities."
          />
        </Panel>
      )}
    </AdminPage>
  );
}

/* ------------------------------------------------- USSD and IVR menus -------------------- */

export function AdminVoiceMenus() {
  const [menus, setMenus] = useState(null);
  const [sessions, setSessions] = useState(null);
  const [tab, setTab] = useState('ussd');
  const [note, setNote] = useState(null);
  const [form, setForm] = useState({ channel: 'ussd', language: 'en', tree: '' });
  const choose = (next) => {
    setTab(next);
    if (next !== 'sessions') setForm((f) => ({ ...f, channel: next }));
  };

  const load = useCallback(() => {
    api.get('/channels/menus').then(setMenus).catch(() => setMenus([]));
    api.get('/channels/ussd/sessions').then(setSessions).catch(() => setSessions([]));
  }, []);
  useEffect(load, [load]);

  const save = async () => {
    let tree;
    try { tree = JSON.parse(form.tree); } catch { setNote('The menu has to be valid JSON.'); return; }
    const out = await api.post('/channels/menus', { ...form, tree });
    setNote(out.ok
      ? `Version ${out.version} is saved. New calls get it; calls already in a menu finish on the old one${(out.openSessionsFinishOnTheOldMenu ?? []).length > 0 ? ` (${out.openSessionsFinishOnTheOldMenu.length} open now)` : ''}.`
      : (out.message ?? 'That menu could not be saved.'));
    load();
  };

  if (!menus) return <AdminPage title="Phone menus"><Spinner /></AdminPage>;
  const rows = menus.filter((m) => m.channel === tab);
  return (
    <AdminPage
      title="Phone menus"
      breadcrumb={crumb('Configuration', { label: 'Phone menus' })}
      intro="The menu a caller hears or keys through, one per language. Saving a menu makes a new version: calls already in progress finish on the version they started on."
    >
      {note && <Alert tone="info">{note}</Alert>}
      <Tabs
        tabs={[
          { id: 'ussd', label: 'Keyed menu', count: menus.filter((m) => m.channel === 'ussd').length },
          { id: 'ivr', label: 'Spoken menu', count: menus.filter((m) => m.channel === 'ivr').length },
          { id: 'sessions', label: 'Calls', count: (sessions ?? []).length },
        ]}
        active={tab}
        onChange={choose}
      />
      {tab !== 'sessions' && (
        <>
          <Panel
            title={tab === 'ussd' ? 'Keyed menu versions' : 'Spoken menu versions'}
            subtitle={tab === 'ussd'
              ? 'What a caller sees and keys on a basic phone.'
              : 'What a caller hears and answers with a keypress.'}
            bodyClass="p-0"
          >
            <Grid
              columns={[
                { key: 'language', header: 'Language' },
                { key: 'version', header: 'Version', align: 'right' },
                { key: 'savedOnUtc', header: 'Saved', render: (r) => when(r.savedOnUtc ?? r.createdOnUtc) },
                { key: 'tree', header: 'First thing the caller gets', render: (r) => (r.tree?.text ?? '').slice(0, 60) },
              ]}
              rows={rows}
              rowKey={(r) => r.id}
              empty="No menu is set up for this channel yet."
            />
          </Panel>
          <Panel title={tab === 'ussd' ? 'Save a keyed menu' : 'Save a spoken menu'}>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Channel">
                <Select aria-label="Channel" value={form.channel} onChange={(e) => setForm({ ...form, channel: e.target.value })}>
                  <option value="ussd">the keyed menu</option>
                  <option value="ivr">the spoken menu</option>
                </Select>
              </Field>
              <Field label="Language"><Input aria-label="Language" value={form.language} onChange={(e) => setForm({ ...form, language: e.target.value })} /></Field>
            </div>
            <Field
              label="The menu"
              hint='For example: {"text":"Welcome. 1 My orders.","options":{"1":{"action":"myOrders"}}}'
            >
              <Textarea aria-label="The menu" rows={6} value={form.tree} onChange={(e) => setForm({ ...form, tree: e.target.value })} />
            </Field>
            <Button variant="primary" onClick={save}>Save</Button>
          </Panel>
        </>
      )}
      {tab === 'sessions' && (
        <Panel title="Calls" bodyClass="p-0">
          <Grid
            dense
            columns={[
              { key: 'sessionId', header: 'Session' },
              { key: 'phoneNumber', header: 'Number' },
              { key: 'language', header: 'Language' },
              { key: 'menuVersion', header: 'Menu version', align: 'right' },
              { key: 'status', header: 'State', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
              { key: 'startedOnUtc', header: 'Started', render: (r) => when(r.startedOnUtc) },
            ]}
            rows={sessions ?? []}
            rowKey={(r) => r.id}
            empty="Nobody has called yet."
          />
        </Panel>
      )}
    </AdminPage>
  );
}

/* ------------------------------------------------- the installable website --------------- */

export function AdminPwaSettings() {
  const [manifest, setManifest] = useState(null);
  const [light, setLight] = useState(null);
  const [weight, setWeight] = useState(null);
  const [note, setNote] = useState(null);
  const [form, setForm] = useState({
    name: '', shortName: '', startUrl: '/', display: 'standalone', themeColor: '#0b5f94', icons: '',
  });

  const load = useCallback(() => {
    api.get('/channels/pwa/manifest').then((out) => {
      setManifest(out);
      if (out?.settings) {
        setForm({
          name: out.settings.name ?? '',
          shortName: out.settings.shortName ?? '',
          startUrl: out.settings.startUrl ?? '/',
          display: out.settings.display ?? 'standalone',
          themeColor: out.settings.themeColor ?? '#0b5f94',
          icons: (out.settings.icons ?? []).map((i) => `${i.src}${i.sizes ? `,${i.sizes}` : ''}`).join('\n'),
        });
      }
    }).catch(() => setManifest({}));
    api.get('/channels/pwa/light-mode').then(setLight).catch(() => {});
    api.get('/channels/pwa/page-weight').then(setWeight).catch(() => {});
  }, []);
  useEffect(load, [load]);

  const save = async () => {
    const icons = form.icons.split('\n').map((line) => line.trim()).filter(Boolean)
      .map((line) => {
        const [src, sizes] = line.split(',').map((p) => p.trim());
        return sizes ? { src, sizes } : { src };
      });
    const out = await api.post('/channels/pwa/settings', { ...form, icons });
    setNote(out.ok
      ? 'Saved. A phone browser will now offer to install this store.'
      : (out.message ?? 'Those settings could not be saved.'));
    load();
  };

  if (!manifest) return <AdminPage title="Installable website"><Spinner /></AdminPage>;
  return (
    <AdminPage
      title="Installable website"
      breadcrumb={crumb('Configuration', { label: 'Installable website' })}
      intro="What a phone shows when a shopper installs this store: its name, the page it opens on, its colour and its icons. Each store has its own."
    >
      {note && <Alert tone="info">{note}</Alert>}
      {manifest.featureOff === true && (
        <Alert tone="warning">
          This is switched off for this store, so no install prompt and no offline pages are served.
        </Alert>
      )}
      {manifest.notConfigured === true && (
        <Alert tone="warning">Nothing is set yet, so the store cannot be installed.</Alert>
      )}
      <Panel title="The install details">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name"><Input aria-label="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Short name" hint="What fits under the icon."><Input aria-label="Short name" value={form.shortName} onChange={(e) => setForm({ ...form, shortName: e.target.value })} /></Field>
          <Field label="Opens on"><Input aria-label="Opens on" value={form.startUrl} onChange={(e) => setForm({ ...form, startUrl: e.target.value })} /></Field>
          <Field label="How it opens">
            <Select aria-label="How it opens" value={form.display} onChange={(e) => setForm({ ...form, display: e.target.value })}>
              <option value="standalone">as its own app</option>
              <option value="browser">in the browser</option>
              <option value="minimal-ui">as its own app with a small bar</option>
            </Select>
          </Field>
          <Field label="Colour"><Input aria-label="Colour" value={form.themeColor} onChange={(e) => setForm({ ...form, themeColor: e.target.value })} /></Field>
          <Field label="Icons" hint="One per line: address, then the size.">
            <Textarea aria-label="Icons" rows={3} value={form.icons} onChange={(e) => setForm({ ...form, icons: e.target.value })} />
          </Field>
        </div>
        <Button variant="primary" onClick={save}>Save</Button>
      </Panel>
      {light && (
        <Panel title="Low-bandwidth mode">
          <KeyValue
            rows={[
              ['Low-bandwidth mode', light.lightMode ? 'on for this store' : 'off'],
              ['Picture size', light.pictureSizeConfigured ? `${light.pictureSize} pixels` : `not set, so the shop's own ${light.pictureSize} is used`],
              ['Pictures below the fold', light.lazyLoadBelowTheFold ? 'load when scrolled to' : 'load with the page'],
              ['Scripts and styles', light.bundling?.javaScript ? 'served bundled' : 'served separately'],
            ]}
          />
        </Panel>
      )}
      {weight && (
        <Panel title="Page weight target">
          <KeyValue
            rows={[
              ['Pages measured', (weight.pages ?? []).join(', ')],
              ['Target', weight.targetStated ? weight.target : 'no value is stated yet'],
            ]}
          />
          {weight.targetStated !== true && (
            <Alert tone="info">{weight.why}</Alert>
          )}
        </Panel>
      )}
    </AdminPage>
  );
}

/* ------------------------------------------------- agent networks ------------------------ */

export function AdminAgentNetworks() {
  const [networks, setNetworks] = useState(null);
  const [members, setMembers] = useState(null);
  const [rules, setRules] = useState(null);
  const [commissions, setCommissions] = useState(null);
  const [exceptions, setExceptions] = useState(null);
  const [records, setRecords] = useState(null);
  const [tab, setTab] = useState('networks');
  const [note, setNote] = useState(null);
  const [networkForm, setNetworkForm] = useState({ name: '', externalReference: '' });
  const [memberForm, setMemberForm] = useState({ networkId: '', customerId: '', externalCode: '' });
  const [ruleForm, setRuleForm] = useState({ networkId: '', basis: 'orderTotal', value: '' });

  // Each of these reads needs Channels.Core.Agents.View. Without it the answer is a refusal, not a
  // list, so it is kept as the refusal (the lists below show why they are empty) and never read as
  // one.
  const load = useCallback(() => {
    api.get('/channels/agents/networks').then(setNetworks).catch((err) => setNetworks(err.data ?? []));
    api.get('/channels/agents/members').then(setMembers).catch((err) => setMembers(err.data ?? []));
    api.get('/channels/agents/rules').then(setRules).catch((err) => setRules(err.data ?? []));
    api.get('/channels/agents/commissions').then(setCommissions).catch((err) => setCommissions(err.data ?? []));
    api.get('/channels/agents/exceptions').then(setExceptions).catch((err) => setExceptions(err.data ?? []));
    api.get('/channels/field/records').then(setRecords).catch((err) => setRecords(err.data ?? []));
  }, []);
  const networkList = asList(networks, 'networks');
  const memberList = asList(members, 'members');
  const ruleList = asList(rules, 'rules');
  const commissionList = asList(commissions, 'commissions');
  const exceptionList = asList(exceptions, 'exceptions');
  const recordList = asList(records, 'records');
  const agentsRefused = isRefused(networks) || isRefused(members);
  useEffect(load, [load]);

  const saveNetwork = async () => {
    const out = await api.post('/channels/agents/networks', networkForm);
    setNote(out.ok ? `${networkForm.name} is saved.` : (out.message ?? 'That network could not be saved.'));
    setNetworkForm({ name: '', externalReference: '' });
    load();
  };
  const addMember = async () => {
    const out = await api.post('/channels/agents/members', {
      networkId: Number(memberForm.networkId),
      customerId: Number(memberForm.customerId),
      externalCode: memberForm.externalCode || null,
    });
    setNote(out.ok
      ? 'The agent is in the network. Their outlets and who they may serve stay with the identity module.'
      : (out.message ?? 'That agent could not be added.'));
    setMemberForm({ networkId: '', customerId: '', externalCode: '' });
    load();
  };
  const setState = async (memberId, status) => {
    const out = await api.post('/channels/agents/members/state', { memberId, status });
    setNote(out.ok ? `That membership is now ${out.status}.` : (out.message ?? 'That could not be changed.'));
    load();
  };
  const saveRule = async () => {
    const out = await api.post('/channels/agents/rules', {
      networkId: Number(ruleForm.networkId), basis: ruleForm.basis, value: Number(ruleForm.value),
    });
    setNote(out.ok
      ? `Version ${out.version} of the commission rule is saved. Orders paid from now on use it.`
      : (out.message ?? 'That rule could not be saved.'));
    setRuleForm({ networkId: '', basis: 'orderTotal', value: '' });
    load();
  };
  const run = async () => {
    const out = await api.post('/channels/agents/commissions/run', {});
    setNote(out.ok
      ? `${(out.accrued ?? []).length} commissions were worked out and ${(out.skipped ?? []).length} orders were passed over.`
      : (out.message ?? 'That task could not run.'));
    load();
  };
  const pay = async (commissionId) => {
    const out = await api.post('/channels/agents/commissions/pay', { commissionId });
    setNote(out.ok ? 'Marked as paid.' : (out.message ?? 'That could not be marked as paid.'));
    load();
  };

  if (!networks) return <AdminPage title="Agent networks"><Spinner /></AdminPage>;
  return (
    <AdminPage
      title="Agent networks"
      breadcrumb={crumb('Customers', { label: 'Agent networks' })}
      intro="The agents who sell on the shop's behalf, grouped into networks, with the commission each earns on the orders they place for customers. Who an agent is, which outlet they work at and who they may serve stay with the identity module."
    >
      {note && <Alert tone="info">{note}</Alert>}
      {agentsRefused && (
        <Alert tone="warning">
          This page is for the people who run the agent networks. You are signed in without that
          permission, so the networks, the agents and their commissions are not shown.
        </Alert>
      )}
      <div className="grid gap-3 sm:grid-cols-4">
        <StatTile label="Networks" value={networkList.length} />
        <StatTile label="Agents" value={memberList.filter((m) => m.status === 'Active').length} tone="green" />
        <StatTile label="Owed" value={commissionList.filter((c) => c.status === 'Accrued').length} tone="blue" />
        <StatTile label="Unmatched transactions" value={exceptionList.length} tone={exceptionList.length > 0 ? 'amber' : 'slate'} />
      </div>
      <Tabs
        tabs={[
          { id: 'networks', label: 'Networks', count: networkList.length },
          { id: 'members', label: 'Agents', count: memberList.length },
          { id: 'rules', label: 'Commission rules', count: ruleList.length },
          { id: 'commissions', label: 'Commissions', count: commissionList.length },
          { id: 'field', label: 'Field records', count: recordList.length },
        ]}
        active={tab}
        onChange={setTab}
      />
      {tab === 'networks' && (
        <>
          <Panel title="The networks" bodyClass="p-0">
            <Grid
              columns={[
                { key: 'name', header: 'Network' },
                { key: 'externalReference', header: 'Reference', render: (r) => r.externalReference ?? '-' },
                { key: 'createdOnUtc', header: 'Added', render: (r) => when(r.createdOnUtc) },
              ]}
              rows={networks}
              rowKey={(r) => r.id}
              empty="No network has been set up yet."
            />
          </Panel>
          <Panel title="Add a network">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Name"><Input aria-label="Name" value={networkForm.name} onChange={(e) => setNetworkForm({ ...networkForm, name: e.target.value })} /></Field>
              <Field label="Reference" hint="How an outside network calls itself."><Input aria-label="Reference" value={networkForm.externalReference} onChange={(e) => setNetworkForm({ ...networkForm, externalReference: e.target.value })} /></Field>
            </div>
            <Button variant="primary" onClick={saveNetwork}>Save</Button>
          </Panel>
          {exceptionList.length > 0 && (
            <Panel title="Transactions nobody matched" bodyClass="p-0">
              <Grid
                dense
                columns={[
                  { key: 'externalCode', header: 'Their code' },
                  { key: 'reason', header: 'Why' },
                  { key: 'receivedOnUtc', header: 'Received', render: (r) => when(r.receivedOnUtc) },
                ]}
                rows={exceptions}
                rowKey={(r) => r.id}
                empty="None."
              />
            </Panel>
          )}
        </>
      )}
      {tab === 'members' && (
        <>
          <Panel title="The agents" bodyClass="p-0">
            <Grid
              columns={[
                { key: 'customerId', header: 'Account', align: 'right' },
                { key: 'externalCode', header: 'Their code', render: (r) => r.externalCode ?? '-' },
                { key: 'status', header: 'State', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
                { key: 'joinedOnUtc', header: 'Joined', render: (r) => when(r.joinedOnUtc) },
                {
                  key: 'actions',
                  header: '',
                  align: 'right',
                  render: (r) => (
                    <div className="flex justify-end gap-2">
                      {r.status === 'Active' && <Button size="sm" onClick={() => setState(r.id, 'Suspended')}>Suspend</Button>}
                      {r.status === 'Suspended' && <Button size="sm" onClick={() => setState(r.id, 'Active')}>Reinstate</Button>}
                      {r.status !== 'Deactivated' && <Button size="sm" variant="danger" onClick={() => setState(r.id, 'Deactivated')}>Deactivate</Button>}
                    </div>
                  ),
                },
              ]}
              rows={members}
              rowKey={(r) => r.id}
              empty="No agent is in a network yet."
            />
          </Panel>
          <Panel
            title="Add an agent"
            subtitle="The account has to be an agent with an outlet already assigned in the identity module."
          >
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Network">
                <Select aria-label="Network" value={memberForm.networkId} onChange={(e) => setMemberForm({ ...memberForm, networkId: e.target.value })}>
                  <option value="">choose a network</option>
                  {networkList.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
                </Select>
              </Field>
              <Field label="Account"><Input aria-label="Account" value={memberForm.customerId} onChange={(e) => setMemberForm({ ...memberForm, customerId: e.target.value })} /></Field>
              <Field label="Their code"><Input aria-label="Their code" value={memberForm.externalCode} onChange={(e) => setMemberForm({ ...memberForm, externalCode: e.target.value })} /></Field>
            </div>
            <Button variant="primary" onClick={addMember}>Add</Button>
          </Panel>
        </>
      )}
      {tab === 'rules' && (
        <>
          <Panel title="Commission rules" subtitle="Each save makes a new version; an order keeps the version in force when it was paid." bodyClass="p-0">
            <Grid
              columns={[
                { key: 'networkId', header: 'Network', align: 'right' },
                { key: 'basis', header: 'Worked out on', render: (r) => (r.basis === 'fixed' ? 'a fixed amount' : 'the order total') },
                { key: 'value', header: 'Value', align: 'right' },
                { key: 'version', header: 'Version', align: 'right' },
                { key: 'effectiveFromUtc', header: 'In force from', render: (r) => when(r.effectiveFromUtc) },
              ]}
              rows={rules}
              rowKey={(r) => r.id}
              empty="No commission rule is set yet, so nothing accrues."
            />
          </Panel>
          <Panel title="Save a rule">
            <Alert tone="info">
              Neither the basis nor the value is stated in any client source, so both are set here
              and nothing is assumed.
            </Alert>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Network">
                <Select aria-label="Network" value={ruleForm.networkId} onChange={(e) => setRuleForm({ ...ruleForm, networkId: e.target.value })}>
                  <option value="">choose a network</option>
                  {networkList.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
                </Select>
              </Field>
              <Field label="Worked out on">
                <Select aria-label="Worked out on" value={ruleForm.basis} onChange={(e) => setRuleForm({ ...ruleForm, basis: e.target.value })}>
                  <option value="orderTotal">the order total, as a percentage</option>
                  <option value="fixed">a fixed amount per order</option>
                </Select>
              </Field>
              <Field label="Value"><Input aria-label="Value" value={ruleForm.value} onChange={(e) => setRuleForm({ ...ruleForm, value: e.target.value })} /></Field>
            </div>
            <Button variant="primary" onClick={saveRule}>Save</Button>
          </Panel>
        </>
      )}
      {tab === 'commissions' && (
        <Panel
          title="Commissions"
          actions={<Button onClick={run}>Work out what is owed</Button>}
          bodyClass="p-0"
          footer="A commission is worked out after the order is paid, and reduced in step with any refund."
        >
          <Grid
            dense
            columns={[
              { key: 'memberId', header: 'Agent', align: 'right' },
              { key: 'orderId', header: 'Order', align: 'right' },
              { key: 'base', header: 'Order total', align: 'right' },
              { key: 'amount', header: 'Commission', align: 'right' },
              { key: 'reversedAmount', header: 'Given back', align: 'right', render: (r) => r.reversedAmount ?? 0 },
              { key: 'ruleVersion', header: 'Rule version', align: 'right' },
              { key: 'status', header: 'State', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
              {
                key: 'actions',
                header: '',
                align: 'right',
                render: (r) => (r.status === 'Accrued'
                  ? <Button size="sm" onClick={() => pay(r.id)}>Mark as paid</Button>
                  : null),
              },
            ]}
            rows={commissions}
            rowKey={(r) => r.id}
            empty="Nothing is owed yet."
          />
        </Panel>
      )}
      {tab === 'field' && (
        <Panel
          title="Field records"
          bodyClass="p-0"
          footer="Records come from the field app once connectivity returns. Each is applied once; one the office changed in the meantime comes back to the agent as a clash."
        >
          <Grid
            dense
            columns={[
              { key: 'clientId', header: 'Record' },
              { key: 'kind', header: 'What' },
              { key: 'agentCustomerId', header: 'Agent', align: 'right' },
              {
                key: 'where',
                header: 'Where',
                render: (r) => (r.noLocation
                  ? 'no location'
                  : `${r.latitude}, ${r.longitude}`),
              },
              { key: 'photos', header: 'Photos', render: (r) => (r.photos ?? []).join(', ') || '-' },
              {
                key: 'verificationSteps',
                header: 'Checks done',
                render: (r) => Object.entries(r.verificationSteps ?? {})
                  .filter(([, done]) => done === true).map(([step]) => step).join(', ') || '-',
              },
              { key: 'capturedOnUtc', header: 'Captured', render: (r) => when(r.capturedOnUtc) },
            ]}
            rows={records}
            rowKey={(r) => r.id}
            empty="No field record has been synced yet."
          />
        </Panel>
      )}
    </AdminPage>
  );
}
