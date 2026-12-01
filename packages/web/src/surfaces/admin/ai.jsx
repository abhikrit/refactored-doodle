// nopCommerce administration - the AI screens of PRD-AI section 11.1:
//   Translation approval queue (AI-001)
//   Chatbot settings, conversations and unanswered questions (AI-003)
//   AI use register and AI use log (AI-010)
//   Document checks review (AI-005)
// The description, meta-tag, price, quality-flag and image functions of AI-002 live on the native
// product and content edit pages, and the fraud score of AI-006 on the PAY-018 review queue, so
// they are not rebuilt here. The help-desk and document drafting of AI-004 and AI-009 sit on the
// licensed help desk and the DOC pages.

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { useProduct } from '../../lib/store.jsx';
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
  Pending: 'amber', Approved: 'green', Rejected: 'red',
  Generated: 'blue', Accepted: 'green', Discarded: 'slate',
  NeedsReview: 'amber', Confirmed: 'green',
  BotActive: 'blue', HandedOff: 'amber', Ticketed: 'amber', Closed: 'slate',
  Verified: 'green', NotVerified: 'red', Inconclusive: 'amber', Unavailable: 'slate',
};
const tone = (v) => TONE[v] ?? 'slate';

/* ------------------------------------------------- the translation approval queue -------- */

export function AdminTranslationApprovals() {
  const [drafts, setDrafts] = useState(null);
  const [settings, setSettings] = useState(null);
  const [review, setReview] = useState(null);
  const [tab, setTab] = useState('drafts');
  const [note, setNote] = useState(null);
  const [reason, setReason] = useState('');

  const load = useCallback(() => {
    api.get('/ai/translation/drafts?status=Pending').then(setDrafts).catch(() => setDrafts([]));
    api.get('/ai/translation/settings').then(setSettings).catch(() => {});
    api.get('/ai/translation/resource-review').then(setReview).catch(() => setReview([]));
  }, []);
  useEffect(load, [load]);

  const approve = async (draftId) => {
    const out = await api.post('/ai/translation/drafts/approve', { draftId });
    setNote(out.ok
      ? 'Approved. The shop shows the new text now, and the translation is marked as checked.'
      : (out.message ?? 'That could not be approved.'));
    load();
  };
  const reject = async (draftId) => {
    if (!reason) { setNote('A rejection needs a reason, so the editor knows what to change.'); return; }
    const out = await api.post('/ai/translation/drafts/reject', { draftId, reason });
    setNote(out.ok ? 'Rejected, and nothing on the shop changed.' : (out.message ?? 'That could not be rejected.'));
    setReason('');
    load();
  };
  const accept = async (reviewId) => {
    const out = await api.post('/ai/translation/resource-review/accept', { reviewId });
    setNote(out.ok ? 'That wording is in the language pack now.' : (out.message ?? 'That could not be accepted.'));
    load();
  };

  if (!drafts) return <AdminPage title="Translations waiting"><Spinner /></AdminPage>;
  return (
    <AdminPage
      title="Translations waiting"
      breadcrumb={crumb('Configuration', { label: 'Translations waiting' })}
      intro="Machine translations an editor saved, held until someone who knows the language approves them. Until then the shop keeps showing the text it has."
    >
      {note && <Alert tone="info">{note}</Alert>}
      {settings && (
        <Panel title="How translations are filled in">
          <KeyValue
            rows={[
              ['Pre-translation', settings.settings?.allowPreTranslate ? 'on' : 'off'],
              ['Translated from', settings.settings?.translateFromLanguageId ?? 'not set'],
              ['Never translated into', (settings.settings?.notTranslateLanguages ?? []).join(', ') || 'nothing is excluded'],
              ['Service', settings.settings?.translationServiceId ?? 'not set'],
              ['Key on this instance', settings.settings?.googleKeyEntered || settings.settings?.deepLKeyEntered ? 'entered' : 'not entered'],
              ['Approval needed for', (settings.approvalFor ?? []).join(', ') || 'nothing - translations save straight away'],
            ]}
          />
        </Panel>
      )}
      <Tabs
        tabs={[
          { id: 'drafts', label: 'Waiting', count: drafts.length },
          { id: 'resources', label: 'Wording for the language packs', count: (review ?? []).length },
        ]}
        active={tab}
        onChange={setTab}
      />
      {tab === 'drafts' && (
        <>
          <Panel title="Waiting for approval" bodyClass="p-0">
            <Grid
              columns={[
                { key: 'entityName', header: 'What' },
                { key: 'entityId', header: 'Which', align: 'right' },
                { key: 'propertyName', header: 'Field' },
                { key: 'languageId', header: 'Language', align: 'right' },
                { key: 'value', header: 'The new text', render: (r) => (r.value ?? '').slice(0, 60) },
                { key: 'createdBy', header: 'Filled in by', render: (r) => r.createdBy ?? '-' },
                { key: 'createdOnUtc', header: 'When', render: (r) => when(r.createdOnUtc) },
                {
                  key: 'actions',
                  header: '',
                  align: 'right',
                  render: (r) => (
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="success" onClick={() => approve(r.id)}>Approve</Button>
                      <Button size="sm" variant="danger" onClick={() => reject(r.id)}>Reject</Button>
                    </div>
                  ),
                },
              ]}
              rows={drafts}
              rowKey={(r) => r.id}
              empty="Nothing is waiting for approval."
            />
          </Panel>
          <Panel title="Why you are rejecting it">
            <Field label="Reason" hint="The editor sees this.">
              <Input aria-label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} />
            </Field>
          </Panel>
        </>
      )}
      {tab === 'resources' && (
        <Panel
          title="Wording for the language packs"
          bodyClass="p-0"
          footer="Nothing here is in the shop yet. Accept a line and it becomes part of that language."
        >
          <Grid
            dense
            columns={[
              { key: 'resourceName', header: 'Where it shows' },
              { key: 'value', header: 'Suggested wording' },
              { key: 'languageId', header: 'Language', align: 'right' },
              { key: 'accepted', header: 'In the pack', render: (r) => (r.accepted ? <Badge tone="green">yes</Badge> : <Badge>not yet</Badge>) },
              {
                key: 'actions',
                header: '',
                align: 'right',
                render: (r) => (r.accepted
                  ? null
                  : <Button size="sm" onClick={() => accept(r.id)}>Accept</Button>),
              },
            ]}
            rows={review ?? []}
            rowKey={(r) => r.id}
            empty="Nothing has been suggested yet."
          />
        </Panel>
      )}
    </AdminPage>
  );
}

/* ------------------------------------------------- the assistant ------------------------- */

export function AdminChatbot() {
  const [settings, setSettings] = useState(null);
  const [conversations, setConversations] = useState(null);
  const [unanswered, setUnanswered] = useState(null);
  const [widget, setWidget] = useState(null);
  const [transcript, setTranscript] = useState(null);
  const [tab, setTab] = useState('settings');
  const [note, setNote] = useState(null);
  const [form, setForm] = useState({
    channels: '', sources: '', languages: '', languageModelAnswers: false, handOffFailureCount: '', inactivityMinutes: '',
  });

  const load = useCallback(() => {
    api.get('/ai/chatbot/settings').then((out) => {
      setSettings(out);
      const s = out?.settings ?? {};
      setForm({
        channels: (s.channels ?? []).join(', '),
        sources: (s.sources ?? []).join(', '),
        languages: (s.languages ?? []).join(', '),
        languageModelAnswers: s.languageModelAnswers === true,
        handOffFailureCount: s.handOffFailureCount ?? '',
        inactivityMinutes: s.inactivityMinutes ?? '',
      });
    }).catch(() => setSettings({}));
    api.get('/ai/chatbot/conversations').then(setConversations).catch(() => setConversations([]));
    api.get('/ai/chatbot/unanswered').then(setUnanswered).catch(() => {});
    api.get('/ai/chatbot/widget').then(setWidget).catch(() => {});
  }, []);
  useEffect(load, [load]);

  const save = async () => {
    const list = (v) => v.split(',').map((p) => p.trim()).filter(Boolean);
    const out = await api.post('/ai/chatbot/settings', {
      channels: list(form.channels),
      sources: list(form.sources),
      languages: list(form.languages),
      languageModelAnswers: form.languageModelAnswers,
      handOffFailureCount: form.handOffFailureCount === '' ? null : Number(form.handOffFailureCount),
      inactivityMinutes: form.inactivityMinutes === '' ? null : Number(form.inactivityMinutes),
    });
    setNote(out.ok
      ? 'Saved. New conversations follow these settings; conversations already open finish on the old ones.'
      : (out.message ?? 'Those settings could not be saved.'));
    load();
  };
  const open = async (conversationId) => {
    const rows = await api.get(`/ai/chatbot/conversations/${conversationId}/transcript`);
    setTranscript({ conversationId, rows: Array.isArray(rows) ? rows : [] });
  };

  if (!settings) return <AdminPage title="The assistant"><Spinner /></AdminPage>;
  const rows = Array.isArray(conversations) ? conversations : [];
  return (
    <AdminPage
      title="The assistant"
      breadcrumb={crumb('Configuration', { label: 'The assistant' })}
      intro="The automated assistant that answers shoppers on the website and on WhatsApp. It answers only from the approved ready-made answers and the published pages of the shop, and hands over to a person when it cannot help."
    >
      {note && <Alert tone="info">{note}</Alert>}
      {widget && widget.enabled !== true && (
        <Alert tone="warning">The assistant is switched off for this store, so no chat window is shown.</Alert>
      )}
      <div className="grid gap-3 sm:grid-cols-4">
        <StatTile label="Conversations" value={rows.length} />
        <StatTile label="With the assistant" value={rows.filter((r) => r.status === 'BotActive').length} tone="blue" />
        <StatTile label="Passed to a person" value={rows.filter((r) => ['HandedOff', 'Ticketed'].includes(r.status)).length} tone="amber" />
        <StatTile label="Questions with no answer" value={(unanswered?.questions ?? []).length} tone={(unanswered?.questions ?? []).length > 0 ? 'amber' : 'slate'} />
      </div>
      <Tabs
        tabs={[
          { id: 'settings', label: 'Settings' },
          { id: 'conversations', label: 'Conversations', count: rows.length },
          { id: 'unanswered', label: 'No answer', count: (unanswered?.questions ?? []).length },
        ]}
        active={tab}
        onChange={setTab}
      />
      {tab === 'settings' && (
        <>
          <Panel title="What the assistant does">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Channels" hint="For example: web, whatsapp."><Input aria-label="Channels" value={form.channels} onChange={(e) => setForm({ ...form, channels: e.target.value })} /></Field>
              <Field label="What it may answer from"><Input aria-label="What it may answer from" value={form.sources} onChange={(e) => setForm({ ...form, sources: e.target.value })} /></Field>
              <Field label="Languages"><Input aria-label="Languages" value={form.languages} onChange={(e) => setForm({ ...form, languages: e.target.value })} /></Field>
              <Field label="Pass to a person after" hint="This many answers it could not give, one after another.">
                <Input aria-label="Pass to a person after" value={form.handOffFailureCount} onChange={(e) => setForm({ ...form, handOffFailureCount: e.target.value })} />
              </Field>
              <Field label="Close a quiet conversation after" hint="Minutes with no message.">
                <Input aria-label="Close a quiet conversation after" value={form.inactivityMinutes} onChange={(e) => setForm({ ...form, inactivityMinutes: e.target.value })} />
              </Field>
              <Field label="In its own words">
                <Checkbox
                  label="let it put an answer in its own words, from approved content only"
                  checked={form.languageModelAnswers}
                  onChange={(e) => setForm({ ...form, languageModelAnswers: e.target.checked })}
                />
              </Field>
            </div>
            <Button variant="primary" onClick={save}>Save</Button>
          </Panel>
          {widget && (
            <Panel title="What the shopper sees first">
              <Alert tone="info">{widget.disclosure}</Alert>
              <KeyValue
                rows={[
                  ['Chat window', widget.rendered ? 'shown on the website' : 'not shown'],
                  ['Cookie category', 'set with the other cookie categories, not here'],
                ]}
              />
            </Panel>
          )}
        </>
      )}
      {tab === 'conversations' && (
        <>
          <Panel title="Conversations" bodyClass="p-0">
            <Grid
              dense
              columns={[
                { key: 'channel', header: 'Channel' },
                { key: 'externalUserId', header: 'Who', render: (r) => r.externalUserId ?? (r.customerId ? `customer ${r.customerId}` : 'a visitor') },
                { key: 'status', header: 'State', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
                { key: 'failureCount', header: 'Could not answer', align: 'right' },
                { key: 'startedOnUtc', header: 'Started', render: (r) => when(r.startedOnUtc) },
                {
                  key: 'actions',
                  header: '',
                  align: 'right',
                  render: (r) => <Button size="sm" onClick={() => open(r.id)}>Read it</Button>,
                },
              ]}
              rows={rows}
              rowKey={(r) => r.id}
              empty="Nobody has chatted yet."
            />
          </Panel>
          {transcript && (
            <Panel title={`Conversation ${transcript.conversationId}`} bodyClass="p-0">
              <Grid
                dense
                columns={[
                  { key: 'role', header: 'From' },
                  { key: 'text', header: 'Message' },
                  { key: 'sourceTitles', header: 'Based on', render: (r) => (r.sourceTitles ?? []).join(', ') || '-' },
                  { key: 'createdOnUtc', header: 'When', render: (r) => when(r.createdOnUtc) },
                ]}
                rows={transcript.rows}
                rowKey={(r) => r.id}
                empty="Nothing was said."
              />
            </Panel>
          )}
        </>
      )}
      {tab === 'unanswered' && (
        <Panel
          title="Questions the assistant could not answer"
          bodyClass="p-0"
          footer="Write a ready-made answer for a question here and the assistant will use it from then on."
        >
          <Grid
            columns={[
              { key: 'question', header: 'Question' },
              { key: 'count', header: 'Asked', align: 'right' },
              { key: 'channel', header: 'Channel' },
              { key: 'lastAskedOnUtc', header: 'Last asked', render: (r) => when(r.lastAskedOnUtc) },
              {
                key: 'actions',
                header: '',
                align: 'right',
                render: (r) => (
                  <Button size="sm" as="link" to={r.createOrUpdateResponseAt}>Write an answer</Button>
                ),
              },
            ]}
            rows={unanswered?.questions ?? []}
            rowKey={(r) => r.id}
            empty="The assistant has answered everything it was asked."
          />
        </Panel>
      )}
    </AdminPage>
  );
}

/* ------------------------------------------------- the document checks ------------------- */

export function AdminDocumentChecks() {
  const [checks, setChecks] = useState(null);
  const [note, setNote] = useState(null);

  const load = useCallback(() => {
    api.get('/ai/documents/checks').then(setChecks).catch(() => setChecks([]));
  }, []);
  useEffect(load, [load]);

  const decide = async (checkId, confirmed) => {
    const out = await api.post('/ai/documents/checks/decide', { checkId, confirmed });
    setNote(out.ok ? `Recorded as ${out.status}.` : (out.message ?? 'That could not be recorded.'));
    load();
  };

  if (!checks) return <AdminPage title="Document checks"><Spinner /></AdminPage>;
  const rows = Array.isArray(checks) ? checks : [];
  return (
    <AdminPage
      title="Document checks"
      breadcrumb={crumb('Customers', { label: 'Document checks' })}
      intro="What the reading service found on a document, and what the identity service said about it. Both are suggestions: a member of staff decides, and the decision is recorded."
    >
      {note && <Alert tone="info">{note}</Alert>}
      <Alert tone="info">
        A service never decides about a person. Each check below waits for someone to confirm or
        reject it.
      </Alert>
      <Panel title="Waiting for a decision" bodyClass="p-0">
        <Grid
          columns={[
            { key: 'type', header: 'Check' },
            { key: 'documentRef', header: 'Document' },
            { key: 'documentType', header: 'Kind', render: (r) => r.documentType ?? '-' },
            { key: 'result', header: 'What came back', render: (r) => <Badge tone={tone(r.result)}>{r.result}</Badge> },
            {
              key: 'fields',
              header: 'Fields read',
              render: (r) => (r.fields ?? [])
                .map((f) => `${f.name}: ${f.value}${f.needsManualReview === true ? ' (check this)' : ''}`)
                .join('; ') || '-',
            },
            { key: 'reasons', header: 'Reasons', render: (r) => (r.reasons ?? []).join('; ') || '-' },
            { key: 'status', header: 'State', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
            { key: 'reviewedBy', header: 'Decided by', render: (r) => r.reviewedBy ?? '-' },
            {
              key: 'actions',
              header: '',
              align: 'right',
              render: (r) => (r.status === 'NeedsReview'
                ? (
                  <div className="flex justify-end gap-2">
                    <Button size="sm" variant="success" onClick={() => decide(r.id, true)}>Confirm</Button>
                    <Button size="sm" variant="danger" onClick={() => decide(r.id, false)}>Reject</Button>
                  </div>
                )
                : null),
            },
          ]}
          rows={rows}
          rowKey={(r) => r.id}
          empty="No document has been checked yet."
        />
      </Panel>
    </AdminPage>
  );
}

/* ------------------------------------------------- the AI use register ------------------- */

export function AdminAiRegister() {
  const { features } = useProduct();
  // the register is read by name, not by the code the specification uses
  const nameOf = (id) => (features ?? []).find((f) => f.id === id)?.name ?? id;
  const [register, setRegister] = useState(null);
  const [log, setLog] = useState(null);
  const [tab, setTab] = useState('register');
  const [note, setNote] = useState(null);
  const [form, setForm] = useState({
    feature: '', provider: '', dataCategoriesSent: '', disclosureText: '', owner: '', reviewDate: '',
  });
  const [report, setReport] = useState({ feature: '', period: '', link: '' });

  const load = useCallback(() => {
    api.get('/ai/governance/register').then(setRegister).catch(() => setRegister({}));
    api.get('/ai/governance/use-log').then(setLog).catch(() => setLog([]));
  }, []);
  useEffect(load, [load]);

  const save = async () => {
    const out = await api.post('/ai/governance/register', {
      ...form,
      dataCategoriesSent: form.dataCategoriesSent.split(',').map((p) => p.trim()).filter(Boolean),
    });
    setNote(out.ok ? 'The register entry is saved.' : (out.message ?? 'That entry could not be saved.'));
    setForm({
      feature: '', provider: '', dataCategoriesSent: '', disclosureText: '', owner: '', reviewDate: '',
    });
    load();
  };
  const link = async () => {
    const out = await api.post('/ai/governance/bias-report', report);
    setNote(out.ok ? 'The report is linked.' : (out.message ?? 'That report could not be linked.'));
    setReport({ ...report, link: '' });
    load();
  };

  if (!register) return <AdminPage title="AI use register"><Spinner /></AdminPage>;
  const entries = register.entries ?? [];
  // which features score or rank people is the register's own answer, not a list kept here
  const scoringModels = entries.filter((e) => e.scoresOrRanksPeople === true);
  return (
    <AdminPage
      title="AI use register"
      breadcrumb={crumb('System', { label: 'AI use register' })}
      intro="Every AI feature the shop uses: which service it talks to, what is sent to it, what shoppers are told, who owns it and when it is next reviewed. A feature with gaps is marked incomplete."
    >
      {note && <Alert tone="info">{note}</Alert>}
      <div className="grid gap-3 sm:grid-cols-3">
        <StatTile label="Features in use" value={entries.filter((e) => e.enabled).length} />
        <StatTile label="Incomplete entries" value={(register.incomplete ?? []).length} tone={(register.incomplete ?? []).length > 0 ? 'amber' : 'green'} />
        <StatTile label="Reports overdue" value={(register.overdue ?? []).length} tone={(register.overdue ?? []).length > 0 ? 'red' : 'green'} />
      </div>
      {(register.overdue ?? []).length > 0 && (
        <Alert tone="warning" title="A report is overdue">
          {`These models score or rank people and have no report for ${register.period}: ${register.overdue.map(nameOf).join(', ')}.`}
        </Alert>
      )}
      <Tabs
        tabs={[
          { id: 'register', label: 'The register', count: entries.length },
          { id: 'log', label: 'What AI was used for', count: (log ?? []).length },
        ]}
        active={tab}
        onChange={setTab}
      />
      {tab === 'register' && (
        <>
          <Panel title="The register" bodyClass="p-0">
            <Grid
              columns={[
                { key: 'feature', header: 'Feature', render: (r) => nameOf(r.feature) },
                { key: 'enabled', header: 'In use', render: (r) => (r.enabled ? <Badge tone="green">yes</Badge> : <Badge>no</Badge>) },
                { key: 'provider', header: 'Service', render: (r) => r.provider ?? 'not recorded' },
                { key: 'dataCategoriesSent', header: 'What is sent', render: (r) => (r.dataCategoriesSent ?? []).join(', ') || 'not recorded' },
                { key: 'owner', header: 'Owner', render: (r) => r.owner ?? 'not recorded' },
                { key: 'reviewDate', header: 'Next review', render: (r) => r.reviewDate ?? 'not set' },
                {
                  key: 'biasReportLink',
                  header: 'Fairness report',
                  render: (r) => {
                    if (!r.scoresOrRanksPeople) return 'not needed';
                    if (r.biasReportOverdue) return <Badge tone="red">overdue</Badge>;
                    return r.biasReportLink ? <Badge tone="green">linked</Badge> : '-';
                  },
                },
                { key: 'incomplete', header: 'Entry', render: (r) => (r.incomplete ? <Badge tone="amber">incomplete</Badge> : <Badge tone="green">complete</Badge>) },
              ]}
              rows={entries}
              rowKey={(r) => r.feature}
              empty="No AI feature is listed."
            />
          </Panel>
          <Panel title="Record a feature">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Feature">
                <Select aria-label="Feature" value={form.feature} onChange={(e) => setForm({ ...form, feature: e.target.value })}>
                  <option value="">choose a feature</option>
                  {entries.map((e) => <option key={e.feature} value={e.feature}>{nameOf(e.feature)}</option>)}
                </Select>
              </Field>
              <Field label="Service"><Input aria-label="Service" value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value })} /></Field>
              <Field label="What is sent to it" hint="One category per comma.">
                <Input aria-label="What is sent to it" value={form.dataCategoriesSent} onChange={(e) => setForm({ ...form, dataCategoriesSent: e.target.value })} />
              </Field>
              <Field label="Owner"><Input aria-label="Owner" value={form.owner} onChange={(e) => setForm({ ...form, owner: e.target.value })} /></Field>
              <Field label="Next review"><Input aria-label="Next review" value={form.reviewDate} onChange={(e) => setForm({ ...form, reviewDate: e.target.value })} /></Field>
            </div>
            <Field label="What shoppers are told">
              <Textarea aria-label="What shoppers are told" rows={2} value={form.disclosureText} onChange={(e) => setForm({ ...form, disclosureText: e.target.value })} />
            </Field>
            <Button variant="primary" onClick={save}>Save</Button>
          </Panel>
          <Panel title="Link a fairness report" subtitle="The report itself is produced outside the shop; the register only points to it.">
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Model">
                <Select aria-label="Model" value={report.feature} onChange={(e) => setReport({ ...report, feature: e.target.value })}>
                  <option value="">choose a model</option>
                  {scoringModels.map((e) => (
                    <option key={e.feature} value={e.feature}>{nameOf(e.feature)}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Period" hint="For example 2026-12."><Input aria-label="Period" value={report.period} onChange={(e) => setReport({ ...report, period: e.target.value })} /></Field>
              <Field label="Where the report is"><Input aria-label="Where the report is" value={report.link} onChange={(e) => setReport({ ...report, link: e.target.value })} /></Field>
            </div>
            <Button variant="primary" onClick={link}>Link it</Button>
          </Panel>
        </>
      )}
      {tab === 'log' && (
        <Panel
          title="What AI was used for"
          bodyClass="p-0"
          footer="One line each time a person accepted something AI produced."
        >
          <Grid
            dense
            columns={[
              { key: 'feature', header: 'Feature', render: (r) => nameOf(r.feature) },
              { key: 'userEmail', header: 'Who accepted it', render: (r) => r.userEmail ?? '-' },
              { key: 'entityName', header: 'What' },
              { key: 'entityId', header: 'Which', align: 'right' },
              { key: 'provider', header: 'Service', render: (r) => r.provider ?? '-' },
              { key: 'createdOnUtc', header: 'When', render: (r) => when(r.createdOnUtc) },
            ]}
            rows={log ?? []}
            rowKey={(r) => r.id}
            empty="Nobody has accepted anything AI produced yet."
          />
        </Panel>
      )}
    </AdminPage>
  );
}
