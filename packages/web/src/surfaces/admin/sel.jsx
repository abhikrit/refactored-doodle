// nopCommerce administration - the seller onboarding screens of this batch (PRD-SEL section 11.1).
//
//   Seller applications queue and detail      SEL-001, SEL-003 (the decision itself is batch B)
//   Document review queue                     SEL-002
//   Document types and required profile fields SEL-002
//   Block, watch and allow lists; appeals     SEL-013 (Platform core)

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, Checkbox, Citation, Field, Grid, Input, KeyValue, Panel,
  Select, Spinner,
} from '../../ui/nop/kit.jsx';

const customersCrumb = (...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: 'Customers' }, ...items]} />
);

const configurationCrumb = (...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: 'Configuration' }, ...items]} />
);

const stateTone = (status) => ({
  Approved: 'green',
  Accepted: 'green',
  Submitted: 'amber',
  'Under Review': 'amber',
  Uploaded: 'amber',
  ExpiringSoon: 'amber',
  Rejected: 'red',
  Expired: 'red',
  ResubmitRequested: 'red',
  Suspended: 'red',
  Superseded: 'slate',
}[status] ?? 'slate');

/** SEL-001 and SEL-002: the applications waiting for someone, and what each one still owes. */
export function AdminSellerApplications() {
  const [rows, setRows] = useState(null);
  const [denied, setDenied] = useState(null);
  const [open, setOpen] = useState(null);
  const [detail, setDetail] = useState(null);
  const [marketplace, setMarketplace] = useState(null);

  const load = useCallback(() => {
    api.get('/sellers/admin/applications')
      .then((d) => { setRows(d); setDenied(null); })
      .catch((err) => setDenied(err.message ?? 'Access denied'));
    api.get('/sellers/marketplace').then(setMarketplace).catch(() => {});
  }, []);
  useEffect(load, [load]);

  const show = async (row) => {
    setOpen(row.vendorId);
    const data = await api.get(`/sellers/admin/applications/${row.vendorId}`).catch((err) => ({ ok: false, message: err.message }));
    setDetail(data);
  };

  if (denied) {
    return (
      <AdminPage title="Seller applications" breadcrumb={customersCrumb({ label: 'Seller applications' })}>
        <Alert tone="error" title="Access denied">{denied}</Alert>
      </AdminPage>
    );
  }

  return (
    <AdminPage
      title="Seller applications"
      breadcrumb={customersCrumb({ label: 'Seller applications' })}
      intro="Businesses that have asked to sell here: what each one has sent in, what is still missing, and where the application stands."
    >
      {marketplace && !marketplace.marketplace && (
        <Alert tone="warning" title="This shop does not run a marketplace yet">
          Nobody can apply to sell until the client confirms a seller model. The pack switch and the native
          apply-for-vendor setting are both off.
        </Alert>
      )}
      <Panel title="Applications" bodyClass="p-0">
        {!rows ? <Spinner /> : rows.length === 0
          ? <p className="p-4 text-[13px] text-nop-muted">No business has applied yet.</p>
          : (
            <Grid
              columns={[
                { key: 'vendorName', header: 'Business' },
                {
                  key: 'status',
                  header: 'State',
                  render: (a) => <Badge tone={stateTone(a.status)}>{a.status}</Badge>,
                },
                { key: 'submittedOnUtc', header: 'Applied', render: (a) => (a.submittedOnUtc ? new Date(a.submittedOnUtc).toLocaleDateString('en-GB') : '-') },
                { key: 'assignedTo', header: 'With', render: (a) => a.assignedTo ?? 'nobody yet' },
                {
                  key: 'recordMissing',
                  header: '',
                  render: (a) => (a.recordMissing
                    ? <Badge tone="amber">no record: treated as submitted</Badge>
                    : (a.watchFlagged ? <Badge tone="amber">on the watch list</Badge> : '')),
                },
                {
                  key: 'open',
                  header: '',
                  align: 'right',
                  render: (a) => <Button size="sm" onClick={() => show(a)}>Open</Button>,
                },
              ]}
              rows={rows}
              rowKey={(a) => a.vendorId}
            />
          )}
      </Panel>

      {open !== null && detail && (detail.ok === false
        ? <Alert tone="warning">{detail.message}</Alert>
        : (
          <Panel
            title={`Application: ${detail.application.name ?? detail.application.vendorName ?? ''}`}
            subtitle={detail.hold?.label}
          >
            <KeyValue rows={[
              ['State', <Badge tone={stateTone(detail.application.status)}>{detail.application.status}</Badge>],
              ['Applied', detail.application.submittedOnUtc
                ? new Date(detail.application.submittedOnUtc).toLocaleString('en-GB') : '-'],
              ['Documents outstanding', String(detail.documents.outstanding)],
              ...Object.entries(detail.vendorAttributeValues ?? {}).map(([id, value]) => {
                const attribute = (detail.attributes ?? []).find((a) => String(a.id) === String(id));
                return [attribute?.name ?? `Attribute ${id}`, String(value)];
              }),
            ]}
            />
            <div className="mt-4">
              <h3 className="text-[13px] font-semibold mb-1.5">Documents</h3>
              <Grid
                dense
                columns={[
                  { key: 'name', header: 'Type' },
                  { key: 'status', header: 'State', render: (d) => <Badge tone={stateTone(d.status)}>{d.status}</Badge> },
                  { key: 'expiresOn', header: 'Expires', render: (d) => d.expiresOn ?? '-' },
                  { key: 'reason', header: 'Note', render: (d) => d.reason ?? '-' },
                ]}
                rows={detail.documents.requirements}
                rowKey={(d) => d.typeId}
              />
            </div>
            {detail.history.length > 0 && (
              <div className="mt-4">
                <h3 className="text-[13px] font-semibold mb-1.5">History</h3>
                <ul className="text-[12.5px] text-nop-muted space-y-1">
                  {detail.history.map((h) => (
                    <li key={h.id}>
                      {new Date(h.at).toLocaleString('en-GB')} - {h.from ?? 'new'} to {h.to} by {h.by}
                      {h.reason ? `: ${h.reason}` : ''}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <Citation className="mt-3">
              A seller is switched on only by the approval of this application, and the native vendor page refuses to do
              it any other way; an approved seller leaves by suspension, not by deactivation. The decision itself, the
              tiers and the appeals are the next batch of this module.
            </Citation>
          </Panel>
        ))}
    </AdminPage>
  );
}

/** SEL-002: the documents waiting for a compliance decision. */
export function AdminSellerDocuments() {
  const [view, setView] = useState(null);
  const [denied, setDenied] = useState(null);
  const [notice, setNotice] = useState(null);
  const [reasons, setReasons] = useState({});

  const load = useCallback(() => {
    api.get('/sellers/admin/documents')
      .then((d) => { setView(d); setDenied(null); })
      .catch((err) => setDenied(err.message ?? 'Access denied'));
  }, []);
  useEffect(load, [load]);

  const decide = async (document, decision) => {
    const res = await api.post(`/sellers/admin/documents/${document.id}/review`, {
      decision, reason: reasons[document.id] ?? null,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({
        tone: 'warning',
        text: res.reasonRequired
          ? 'Asking for a new document or rejecting one needs a reason: the seller is shown it.'
          : res.message ?? 'That could not be recorded.',
      });
      return;
    }
    setNotice({
      tone: res.decision === 'Accepted' ? 'success' : 'info',
      text: res.decision === 'Accepted'
        ? 'Accepted.'
        : `The seller has been told: ${res.reasonShownToSeller}`,
    });
    setReasons({ ...reasons, [document.id]: '' });
    load();
  };

  const runExpiry = async () => {
    const res = await api.post('/sellers/admin/documents/run-expiry-task', {})
      .catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'error', text: res.message ?? 'The check did not run.' }); return; }
    setNotice({
      tone: 'info',
      text: `${res.expiringSoon.length} document(s) are close to expiry and ${res.expired.length} have expired${res.pauseRequested.length ? `; ${res.pauseRequested.length} seller(s) had their listings paused` : ''}.`,
    });
    load();
  };

  if (denied) {
    return (
      <AdminPage title="Seller documents" breadcrumb={customersCrumb({ label: 'Seller documents' })}>
        <Alert tone="error" title="Access denied">{denied}</Alert>
      </AdminPage>
    );
  }

  return (
    <AdminPage
      title="Seller documents"
      breadcrumb={customersCrumb({ label: 'Seller documents' })}
      intro="Every document a seller has sent in, waiting for a decision. A document that is close to its expiry date, or past it, is found by the daily check."
      actions={<Button onClick={runExpiry}>Run the expiry check</Button>}
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      {!view ? <Spinner /> : (
        <>
          <Panel title="Waiting for a decision" bodyClass="p-0">
            {view.documents.length === 0
              ? <p className="p-4 text-[13px] text-nop-muted">Nothing is waiting.</p>
              : (
                <Grid
                  columns={[
                    { key: 'vendorName', header: 'Seller' },
                    { key: 'typeName', header: 'Document' },
                    { key: 'version', header: 'Version', align: 'right' },
                    { key: 'issuedOn', header: 'Issued', render: (d) => d.issuedOn ?? '-' },
                    { key: 'expiresOn', header: 'Expires', render: (d) => d.expiresOn ?? '-' },
                    {
                      key: 'decide',
                      header: '',
                      align: 'right',
                      render: (d) => (
                        <span className="flex items-center justify-end gap-2">
                          <Input
                            aria-label={`Reason for ${d.typeName}`}
                            className="w-44"
                            placeholder="reason, shown to the seller"
                            value={reasons[d.id] ?? ''}
                            onChange={(e) => setReasons({ ...reasons, [d.id]: e.target.value })}
                          />
                          <Button size="sm" variant="success" onClick={() => decide(d, 'accept')}>Accept</Button>
                          <Button size="sm" onClick={() => decide(d, 'resubmit')}>Ask again</Button>
                          <Button size="sm" onClick={() => decide(d, 'reject')}>Reject</Button>
                        </span>
                      ),
                    },
                  ]}
                  rows={view.documents}
                  rowKey={(d) => d.id}
                />
              )}
          </Panel>
          <Citation>
            The file itself is checked by the platform upload policy for the context &quot;{view.uploadContext}&quot;
            before anything is stored, and who may open it is decided by the single download rule, not by this module.
            {view.expiryAlert.notStatedInSource
              ? ' How long before expiry a seller is warned is a client value and is not stated in either source, so no warning is sent until it is set.'
              : ` A seller is warned ${view.expiryAlert.days} day(s) before a document expires.`}
            {view.pauseOnExpiry.notStatedInSource
              ? ' Whether an expired document pauses the listings is a client value and is not set.'
              : ''}
          </Citation>
        </>
      )}
    </AdminPage>
  );
}

/** SEL-002 configuration: the document types and the required profile fields. */
export function AdminSellerRequirements() {
  const [types, setTypes] = useState(null);
  const [attributes, setAttributes] = useState(null);
  const [denied, setDenied] = useState(null);
  const [notice, setNotice] = useState(null);
  const [typeForm, setTypeForm] = useState({
    name: '', hasExpiry: true, alertLeadDays: '', requiredForTiers: '',
  });
  const [attributeForm, setAttributeForm] = useState({ name: '', controlType: 'TextBox', isRequired: true });

  const load = useCallback(() => {
    api.get('/sellers/admin/document-types')
      .then((d) => { setTypes(d); setDenied(null); })
      .catch((err) => setDenied(err.message ?? 'Access denied'));
    api.get('/sellers/apply').then((d) => setAttributes(d.attributes ?? [])).catch(() => setAttributes([]));
  }, []);
  useEffect(load, [load]);

  const saveType = async () => {
    const res = await api.post('/sellers/admin/document-types', {
      name: typeForm.name,
      hasExpiry: typeForm.hasExpiry,
      alertLeadDays: typeForm.alertLeadDays === '' ? null : Number(typeForm.alertLeadDays),
      requiredForTiers: typeForm.requiredForTiers
        ? typeForm.requiredForTiers.split(',').map((t) => t.trim()).filter(Boolean)
        : [],
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'error', text: res.message ?? 'That was not saved.' }); return; }
    setNotice({ tone: 'success', text: 'Saved. New applications and the checklists of the sellers in that tier ask for it from now on.' });
    setTypeForm({
      name: '', hasExpiry: true, alertLeadDays: '', requiredForTiers: '',
    });
    load();
  };

  const saveAttribute = async () => {
    const res = await api.post('/sellers/admin/vendor-attributes', attributeForm)
      .catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({
        tone: 'error',
        text: res.allowed
          ? `${attributeForm.controlType} is not one of the control types a profile field may use: ${res.allowed.join(', ')}.`
          : res.message ?? 'That was not saved.',
      });
      return;
    }
    setNotice({ tone: 'success', text: 'Saved. Applicants are asked for it from now on.' });
    setAttributeForm({ name: '', controlType: 'TextBox', isRequired: true });
    load();
  };

  if (denied) {
    return (
      <AdminPage title="What sellers must provide" breadcrumb={configurationCrumb({ label: 'Seller requirements' })}>
        <Alert tone="error" title="Access denied">{denied}</Alert>
      </AdminPage>
    );
  }

  return (
    <AdminPage
      title="What sellers must provide"
      breadcrumb={configurationCrumb({ label: 'Seller requirements' })}
      intro="The documents each kind of seller has to send in, and the profile fields they have to fill in. Both change here, without a release."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="Document types">
        <div className="grid gap-3 md:grid-cols-5">
          <Field label="Name"><Input value={typeForm.name} onChange={(e) => setTypeForm({ ...typeForm, name: e.target.value })} /></Field>
          <Field label="Has an expiry date">
            <Checkbox checked={typeForm.hasExpiry} onChange={(e) => setTypeForm({ ...typeForm, hasExpiry: e.target.checked })} label="Yes" />
          </Field>
          <Field label="Warn this many days before" hint="leave empty to use the client value">
            <Input value={typeForm.alertLeadDays} onChange={(e) => setTypeForm({ ...typeForm, alertLeadDays: e.target.value })} />
          </Field>
          <Field label="Required for tiers" hint="tier ids, comma separated; empty means every seller">
            <Input value={typeForm.requiredForTiers} onChange={(e) => setTypeForm({ ...typeForm, requiredForTiers: e.target.value })} />
          </Field>
          <div className="flex items-end"><Button variant="primary" onClick={saveType}>Save</Button></div>
        </div>
        {!types ? <Spinner /> : (
          <div className="mt-3">
            <Grid
              dense
              columns={[
                { key: 'name', header: 'Document' },
                { key: 'hasExpiry', header: 'Expires', render: (t) => (t.hasExpiry ? 'Yes' : 'No') },
                { key: 'alertLeadDays', header: 'Warning', render: (t) => (t.alertLeadDays ? `${t.alertLeadDays} days` : 'client value') },
                {
                  key: 'requiredForTiers',
                  header: 'Required for',
                  render: (t) => ((t.requiredForTiers ?? []).length ? `tiers ${t.requiredForTiers.join(', ')}` : 'every seller'),
                },
              ]}
              rows={types}
              rowKey={(t) => t.id}
            />
          </div>
        )}
      </Panel>

      <Panel title="Required profile fields">
        <div className="grid gap-3 md:grid-cols-4">
          <Field label="Field name"><Input value={attributeForm.name} onChange={(e) => setAttributeForm({ ...attributeForm, name: e.target.value })} /></Field>
          <Field label="Control">
            <Select value={attributeForm.controlType} onChange={(e) => setAttributeForm({ ...attributeForm, controlType: e.target.value })}>
              <option value="TextBox">Text box</option>
              <option value="MultilineTextbox">Multi-line text</option>
              <option value="DropdownList">Drop-down list</option>
              <option value="RadioList">Radio list</option>
              <option value="Checkboxes">Checkboxes</option>
            </Select>
          </Field>
          <Field label="Required">
            <Checkbox checked={attributeForm.isRequired} onChange={(e) => setAttributeForm({ ...attributeForm, isRequired: e.target.checked })} label="Yes" />
          </Field>
          <div className="flex items-end"><Button variant="primary" onClick={saveAttribute}>Save</Button></div>
        </div>
        {attributes && attributes.length > 0 && (
          <div className="mt-3">
            <Grid
              dense
              columns={[
                { key: 'name', header: 'Field' },
                { key: 'controlType', header: 'Control' },
                { key: 'isRequired', header: 'Required', render: (a) => (a.isRequired ? 'Yes' : 'No') },
              ]}
              rows={attributes}
              rowKey={(a) => a.id}
            />
          </div>
        )}
        <Citation className="mt-2">
          A profile field uses one of the controls the platform allows for them; a file upload is not one of those,
          which is why documents are kept separately with their own review and expiry.
        </Citation>
      </Panel>
    </AdminPage>
  );
}

/** SEL-013: the lists themselves. Platform core, so this screen works with no marketplace. */
export function AdminPlatformLists() {
  const [view, setView] = useState(null);
  const [denied, setDenied] = useState(null);
  const [notice, setNotice] = useState(null);
  const [form, setForm] = useState({
    subjectType: 'email', value: '', listType: 'Block', scope: 'all', reason: '', endsOnUtc: '',
  });
  const [decisions, setDecisions] = useState({});

  const load = useCallback(() => {
    api.get('/sellers/admin/lists')
      .then((d) => { setView(d); setDenied(null); })
      .catch((err) => setDenied(err.message ?? 'Access denied'));
  }, []);
  useEffect(load, [load]);

  const add = async () => {
    const res = await api.post('/sellers/admin/lists', {
      ...form, endsOnUtc: form.endsOnUtc || null,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'error', text: res.message ?? 'That was not added.' }); return; }
    setNotice({
      tone: 'success',
      text: res.entry.listType === 'Block'
        ? 'Added. The actions in that scope are refused from now on, and the message says nothing about why.'
        : res.entry.listType === 'Watch'
          ? 'Added. Nothing is stopped; a flag is raised for someone to look at.'
          : 'Added. Watch flags for this subject are suppressed.',
    });
    setForm({
      subjectType: 'email', value: '', listType: 'Block', scope: 'all', reason: '', endsOnUtc: '',
    });
    load();
  };

  const revoke = async (entry) => {
    const res = await api.post(`/sellers/admin/lists/${entry.id}/revoke`, {
      reason: decisions[entry.id] ?? null,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({ tone: 'warning', text: res.message ?? 'A revocation carries its reason.' });
      return;
    }
    setNotice({ tone: 'success', text: `Revoked${res.linkedRevoked ? `, with ${res.linkedRevoked} linked entry(ies)` : ''}.` });
    load();
  };

  const decideAppeal = async (appeal, decision) => {
    const res = await api.post(`/sellers/admin/lists/appeals/${appeal.id}/decide`, {
      decision, reason: decisions[`appeal-${appeal.id}`] ?? null,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({
        tone: 'warning',
        text: res.reason ?? res.message ?? 'That could not be decided.',
      });
      return;
    }
    setNotice({
      tone: 'success',
      text: res.decision === 'Upheld'
        ? 'Upheld: the entry is revoked and the subject has been told.'
        : 'Dismissed: the entry stands and the subject has been told.',
    });
    load();
  };

  const runExpiry = async () => {
    const res = await api.post('/sellers/admin/lists/run-expiry-task', {})
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice({ tone: 'info', text: `${res.expired ?? 0} entry(ies) reached their end date and no longer apply.` });
    load();
  };

  if (denied) {
    return (
      <AdminPage title="Block, watch and allow lists" breadcrumb={customersCrumb({ label: 'Block, watch and allow lists' })}>
        <Alert tone="error" title="Access denied">{denied}</Alert>
      </AdminPage>
    );
  }

  return (
    <AdminPage
      title="Block, watch and allow lists"
      breadcrumb={customersCrumb({ label: 'Block, watch and allow lists' })}
      intro="Who is stopped, who is watched and who is let through: by customer, seller, email, phone, address or device, with a reason and a period."
      actions={<Button onClick={runExpiry}>Expire what has run out</Button>}
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="Add an entry">
        <div className="grid gap-3 md:grid-cols-6">
          <Field label="About">
            <Select value={form.subjectType} onChange={(e) => setForm({ ...form, subjectType: e.target.value })}>
              {(view?.subjectTypes ?? ['email']).map((t) => <option key={t} value={t}>{t}</option>)}
            </Select>
          </Field>
          <Field label="Value"><Input value={form.value} onChange={(e) => setForm({ ...form, value: e.target.value })} /></Field>
          <Field label="List">
            <Select value={form.listType} onChange={(e) => setForm({ ...form, listType: e.target.value })}>
              {(view?.listTypes ?? ['Block']).map((t) => <option key={t} value={t}>{t}</option>)}
            </Select>
          </Field>
          <Field label="Where it applies">
            <Select value={form.scope} onChange={(e) => setForm({ ...form, scope: e.target.value })}>
              {(view?.scopes ?? ['all']).map((t) => <option key={t} value={t}>{t}</option>)}
            </Select>
          </Field>
          <Field label="Reason"><Input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></Field>
          <div className="flex items-end"><Button variant="primary" onClick={add}>Add</Button></div>
        </div>
        <Citation className="mt-2">
          A block refuses the actions in its scope and the person is never told why; a watch stops nothing and raises a
          flag; an allow entry suppresses the watch flags for that subject. These lists are part of the platform itself,
          so they work whether or not this client runs a marketplace.
        </Citation>
      </Panel>

      {!view ? <Spinner /> : (
        <>
          <Panel title="Entries" bodyClass="p-0">
            {view.entries.length === 0
              ? <p className="p-4 text-[13px] text-nop-muted">Nothing is listed.</p>
              : (
                <Grid
                  columns={[
                    { key: 'subjectType', header: 'About' },
                    { key: 'value', header: 'Subject', render: (e) => <span className="font-mono text-[12px]">{e.value}</span> },
                    { key: 'listType', header: 'List', render: (e) => <Badge tone={e.listType === 'Block' ? 'red' : e.listType === 'Watch' ? 'amber' : 'green'}>{e.listType}</Badge> },
                    { key: 'scope', header: 'Where' },
                    { key: 'reason', header: 'Reason' },
                    { key: 'endsOnUtc', header: 'Until', render: (e) => (e.endsOnUtc ? new Date(e.endsOnUtc).toLocaleDateString('en-GB') : 'no end') },
                    { key: 'status', header: 'State', render: (e) => <Badge tone={e.status === 'Active' ? 'slate' : 'green'}>{e.status}</Badge> },
                    {
                      key: 'act',
                      header: '',
                      align: 'right',
                      render: (e) => (e.status === 'Active' ? (
                        <span className="flex items-center justify-end gap-2">
                          <Input
                            aria-label={`Revoke reason for ${e.value}`}
                            className="w-40"
                            placeholder="reason"
                            value={decisions[e.id] ?? ''}
                            onChange={(ev) => setDecisions({ ...decisions, [e.id]: ev.target.value })}
                          />
                          <Button size="sm" onClick={() => revoke(e)}>Revoke</Button>
                        </span>
                      ) : '-'),
                    },
                  ]}
                  rows={view.entries}
                  rowKey={(e) => e.id}
                />
              )}
          </Panel>

          {view.appeals.length > 0 && (
            <Panel title="Appeals" subtitle="The person who added the entry does not decide the appeal" bodyClass="p-0">
              <Grid
                columns={[
                  { key: 'entryId', header: 'Entry' },
                  { key: 'subject', header: 'From', render: (a) => a.subject ?? '-' },
                  { key: 'statement', header: 'What they say', render: (a) => a.statement ?? '-' },
                  { key: 'status', header: 'State', render: (a) => <Badge tone={a.status === 'Open' ? 'amber' : 'slate'}>{a.status}</Badge> },
                  {
                    key: 'decide',
                    header: '',
                    align: 'right',
                    render: (a) => (a.status === 'Open' ? (
                      <span className="flex items-center justify-end gap-2">
                        <Input
                          aria-label={`Appeal reason for ${a.id}`}
                          className="w-40"
                          placeholder="reason"
                          value={decisions[`appeal-${a.id}`] ?? ''}
                          onChange={(ev) => setDecisions({ ...decisions, [`appeal-${a.id}`]: ev.target.value })}
                        />
                        <Button size="sm" variant="success" onClick={() => decideAppeal(a, 'uphold')}>Uphold</Button>
                        <Button size="sm" onClick={() => decideAppeal(a, 'dismiss')}>Dismiss</Button>
                      </span>
                    ) : `${a.status} by ${a.decidedBy ?? ''}`),
                  },
                ]}
                rows={view.appeals}
                rowKey={(a) => a.id}
              />
            </Panel>
          )}

          {view.watchFlags.length > 0 && (
            <Panel title="Watch flags" subtitle="Nothing was stopped; someone should look" bodyClass="p-0">
              <Grid
                dense
                columns={[
                  { key: 'subjectValue', header: 'Subject' },
                  { key: 'action', header: 'What they did' },
                  { key: 'reason', header: 'Why it is watched' },
                  { key: 'createdOnUtc', header: 'When', render: (f) => new Date(f.createdOnUtc).toLocaleString('en-GB') },
                ]}
                rows={view.watchFlags}
                rowKey={(f) => f.id}
              />
            </Panel>
          )}
        </>
      )}
    </AdminPage>
  );
}
