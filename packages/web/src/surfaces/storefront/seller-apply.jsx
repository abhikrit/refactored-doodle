// Storefront - applying to sell, and the applicant's own view of the application afterwards
// (PRD-SEL section 11.1: the native apply-for-vendor page extended, and a new My account page).

import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../lib/api.js';
import { useProduct } from '../../lib/store.jsx';
import {
  Alert, Badge, Button, Checkbox, Field, Input, KeyValue, Panel, Spinner, Textarea,
} from '../../ui/nop/kit.jsx';
import { AccountLayout } from './account.jsx';
import { SellerPortalNav } from './seller-verification.jsx';

/** The apply-for-vendor page: the native form, with the seller terms and the profile fields. */
export function ApplyToSell() {
  const { customer } = useProduct();
  const [page, setPage] = useState(null);
  const [form, setForm] = useState({
    name: '', email: '', description: '', termsAccepted: false, attributes: {},
  });
  const [notice, setNotice] = useState(null);
  const [warnings, setWarnings] = useState([]);
  const [done, setDone] = useState(null);

  const load = useCallback(() => {
    api.get('/sellers/apply').then(setPage).catch(() => setPage({ ok: false }));
  }, []);
  useEffect(load, [load]);

  const submit = async () => {
    setWarnings([]);
    const res = await api.post('/sellers/apply', {
      name: form.name,
      email: form.email || null,
      description: form.description || null,
      termsAccepted: form.termsAccepted,
      attributes: form.attributes,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      if (res.warnings) { setWarnings(res.warnings); return; }
      setNotice({
        tone: res.blocked ? 'error' : 'warning',
        text: res.message ?? 'Your application was not submitted.',
      });
      return;
    }
    setDone(res);
  };

  if (!page) return <Spinner />;

  if (page.ok !== true) {
    return (
      <div className="max-w-2xl mx-auto space-y-3">
        <h1 className="nop-page-title">Sell with us</h1>
        <Alert tone="info">
          We are not taking applications from sellers at the moment.
        </Alert>
        <Button as="link" to="/" variant="brand">Back to the shop</Button>
      </div>
    );
  }

  if (page.signInRequired) {
    return (
      <div className="max-w-2xl mx-auto space-y-3">
        <h1 className="nop-page-title">Sell with us</h1>
        <Alert tone="warning">Please sign in or create an account first, then come back to this page.</Alert>
        <div className="flex gap-2">
          <Button as="link" to="/login" variant="brand">Log in</Button>
          <Button as="link" to="/register">Register</Button>
        </div>
      </div>
    );
  }

  if (done) {
    return (
      <div className="max-w-2xl mx-auto space-y-3">
        <h1 className="nop-page-title">Thank you</h1>
        <Alert tone="success">
          Your application for {done.vendor.name} has been received. We will look at it and come back to you.
        </Alert>
        <KeyValue rows={[
          ['State', done.application.status],
          ['What happens next', 'We check your documents and your details, then tell you by email'],
        ]}
        />
        <Button as="link" to="/account/seller" variant="brand">Follow your application</Button>
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto space-y-4">
      <h1 className="nop-page-title">Sell with us</h1>
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      {warnings.length > 0 && (
        <Alert tone="warning" title="Please check the form">
          <ul className="space-y-1">
            {warnings.map((w) => <li key={w.attributeId}>{w.message}</li>)}
          </ul>
        </Alert>
      )}
      <Panel title="Your business">
        <div className="space-y-3">
          <Field label="Business name" hint="as it should appear to shoppers">
            <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </Field>
          <Field label="Contact email">
            <Input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder={customer?.email ?? ''} />
          </Field>
          <Field label="About your business">
            <Textarea rows={4} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          </Field>
          {(page.attributes ?? []).map((attribute) => (
            <Field
              key={attribute.id}
              label={`${attribute.name}${attribute.isRequired ? ' *' : ''}`}
            >
              <Input
                value={form.attributes[attribute.id] ?? ''}
                onChange={(e) => setForm({
                  ...form, attributes: { ...form.attributes, [attribute.id]: e.target.value },
                })}
              />
            </Field>
          ))}
        </div>
      </Panel>

      {page.terms?.required && (
        <Panel title="Seller terms">
          <p className="text-[13px] mb-2">
            Please read the seller agreement (version {String(page.terms.version)}) and accept it to apply.
          </p>
          <Checkbox
            checked={form.termsAccepted}
            onChange={(e) => setForm({ ...form, termsAccepted: e.target.checked })}
            label="I accept the seller terms"
          />
        </Panel>
      )}

      <div className="flex gap-2">
        <Button variant="brand" onClick={submit}>Send my application</Button>
        <Button as="link" to="/">Cancel</Button>
      </div>
    </div>
  );
}

/** My account - the applicant's own view: where the application stands and what is still needed. */
export function AccountSellerApplication() {
  const [state, setState] = useState(null);
  const [documents, setDocuments] = useState(null);
  const [checklist, setChecklist] = useState(null);
  const [onboarding, setOnboarding] = useState(null);
  const [form, setForm] = useState({
    typeId: '', fileName: '', issuedOn: '', expiresOn: '',
  });
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    api.get('/sellers/my-application').then(setState).catch(() => setState({ ok: false }));
    api.get('/sellers/my-documents').then(setDocuments).catch(() => setDocuments(null));
    api.get('/sellers/my-checklist').then(setChecklist).catch(() => setChecklist(null));
    api.get('/sellers/onboarding-content').then(setOnboarding).catch(() => setOnboarding(null));
  }, []);
  useEffect(load, [load]);

  const upload = async () => {
    const res = await api.post('/sellers/my-documents', {
      typeId: Number(form.typeId),
      fileName: form.fileName,
      contentType: form.fileName.endsWith('.pdf') ? 'application/pdf' : 'image/png',
      // the prototype has no file picker: these bytes stand in for the scan the seller would attach
      fileContent: form.fileName ? '%PDF-1.4 a scan of the document' : null,
      issuedOn: form.issuedOn || null,
      expiresOn: form.expiresOn || null,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({
        tone: 'warning',
        text: res.refusedByUploadCheck ? `${res.message} Nothing was stored.` : res.message ?? 'The document was not uploaded.',
      });
      return;
    }
    setNotice({ tone: 'success', text: 'Uploaded. We will look at it and tell you.' });
    setForm({
      typeId: '', fileName: '', issuedOn: '', expiresOn: '',
    });
    load();
  };

  if (!state) return <AccountLayout title="Selling with us"><Spinner /></AccountLayout>;

  if (state.ok !== true || state.applied !== true) {
    return (
      <AccountLayout title="Selling with us">
        {state.canApply
          ? (
            <Panel title="Would you like to sell with us?">
              <p className="text-[13px] mb-3">You have not applied yet.</p>
              <Button as="link" to="/apply-to-sell" variant="brand">Apply to sell</Button>
            </Panel>
          )
          : <Alert tone="info">We are not taking applications from sellers at the moment.</Alert>}
      </AccountLayout>
    );
  }

  return (
    <AccountLayout title="Selling with us">
      <SellerPortalNav here="/account/seller" />
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      <Panel title="Your application">
        <KeyValue rows={[
          ['State', <Badge tone={state.status === 'Approved' ? 'green' : state.status === 'Rejected' ? 'red' : 'amber'}>{state.status}</Badge>],
          ['What to do next', state.nextAction],
          state.terms?.required
            ? ['Seller terms', state.terms.accepted ? `accepted (version ${String(state.terms.version)})` : 'not accepted yet']
            : null,
        ]}
        />
        {state.outstanding.length > 0 && (
          <Alert tone="warning" className="mt-3" title="Still needed">
            <ul className="space-y-1">
              {state.outstanding.map((item) => <li key={item}>{item}</li>)}
            </ul>
          </Alert>
        )}
      </Panel>

      {checklist?.ok === true && (
        <Panel
          title={checklist.complete ? 'Your checklist: all done' : 'What is left to do'}
          subtitle={checklist.complete ? 'nothing is outstanding' : undefined}
        >
          {checklist.complete
            ? <p className="text-[13px] text-nop-muted">Everything on your checklist is done.</p>
            : (
              <ul className="divide-y divide-gray-100">
                {checklist.items.map((item) => (
                  <li key={item.key} className="flex flex-wrap items-center gap-3 py-2 text-[13px]">
                    <Badge tone={item.done ? 'green' : 'amber'}>{item.done ? 'done' : 'to do'}</Badge>
                    <span className={item.done ? 'text-nop-muted' : 'font-medium'}>{item.label}</span>
                    {(item.open ?? []).length > 0 && (
                      <span className="text-nop-muted">{item.open.join(', ')}</span>
                    )}
                    {!item.done && (
                      <Link to={item.to} className="underline brand-text ml-auto">Go there</Link>
                    )}
                  </li>
                ))}
              </ul>
            )}
          {(onboarding?.links ?? []).length > 0 && (
            <div className="mt-4 border-t border-gray-100 pt-3">
              <h3 className="text-[13px] font-semibold mb-1.5">Worth reading while you wait</h3>
              <ul className="text-[13px] space-y-1">
                {onboarding.links.map((link) => (
                  <li key={link.systemName}>
                    <Link to={link.to} className="underline brand-text">{link.title}</Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Panel>
      )}

      {documents?.ok === true && (
        <Panel title="Your documents">
          <ul className="divide-y divide-gray-100 mb-3">
            {documents.requirements.map((requirement) => (
              <li key={requirement.typeId} className="flex flex-wrap items-center gap-3 py-2 text-[13px]">
                <span className="font-medium">{requirement.name}</span>
                <Badge tone={requirement.status === 'Accepted' ? 'green' : requirement.status === 'Missing' ? 'slate' : requirement.status === 'Rejected' || requirement.status === 'ResubmitRequested' ? 'red' : 'amber'}>
                  {requirement.status === 'ResubmitRequested' ? 'please send a new one' : requirement.status}
                </Badge>
                {requirement.expiresOn && <span className="text-nop-muted">expires {requirement.expiresOn}</span>}
                {requirement.reason && <span className="text-nop-muted">{requirement.reason}</span>}
              </li>
            ))}
          </ul>
          <div className="grid gap-3 md:grid-cols-5">
            <Field label="Document">
              <select
                aria-label="Document type"
                className="w-full border border-nop-border rounded-sm px-2.5 py-1.5 text-[13px] bg-white"
                value={form.typeId}
                onChange={(e) => setForm({ ...form, typeId: e.target.value })}
              >
                <option value="">Choose a document</option>
                {documents.requirements.map((r) => <option key={r.typeId} value={r.typeId}>{r.name}</option>)}
              </select>
            </Field>
            <Field label="File" hint="pdf, png or jpg">
              <Input value={form.fileName} onChange={(e) => setForm({ ...form, fileName: e.target.value })} placeholder="registration.pdf" />
            </Field>
            <Field label="Issued on"><Input value={form.issuedOn} onChange={(e) => setForm({ ...form, issuedOn: e.target.value })} placeholder="2026-01-15" /></Field>
            <Field label="Expires on"><Input value={form.expiresOn} onChange={(e) => setForm({ ...form, expiresOn: e.target.value })} placeholder="2027-01-14" /></Field>
            <div className="flex items-end"><Button variant="brand" onClick={upload}>Upload</Button></div>
          </div>
        </Panel>
      )}

      {state.history.length > 0 && (
        <Panel title="What has happened">
          <ul className="text-[12.5px] text-nop-muted space-y-1">
            {state.history.map((h) => (
              <li key={h.id}>
                {new Date(h.at).toLocaleString('en-GB')} - {h.to}
                {h.reason ? `: ${h.reason}` : ''}
              </li>
            ))}
          </ul>
        </Panel>
      )}

      <p className="text-[12px] text-nop-muted">
        Need the seller agreement again? <Link to="/account/seller/terms" className="underline">Open it here</Link>.
      </p>
    </AccountLayout>
  );
}

/** The seller terms page the re-acceptance prompt sends the owner to. */
export function AccountSellerTerms() {
  const [state, setState] = useState(null);
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    api.get('/sellers/terms').then(setState).catch(() => setState(null));
  }, []);
  useEffect(load, [load]);

  const accept = async () => {
    const res = await api.post('/sellers/terms/accept', {}).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'warning', text: res.message ?? 'That was not recorded.' }); return; }
    setNotice({ tone: 'success', text: 'Thank you - your acceptance is recorded.' });
    load();
  };

  return (
    <AccountLayout title="Seller terms">
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      {!state ? <Spinner /> : (
        <Panel title={`Seller agreement, version ${String(state.version)}`}>
          <p className="text-[13px] mb-3">
            {state.accepted
              ? 'You have accepted the current version of the seller agreement.'
              : 'Please accept the current version of the seller agreement to carry on selling.'}
          </p>
          {!state.accepted && <Button variant="brand" onClick={accept}>I accept the seller terms</Button>}
        </Panel>
      )}
    </AccountLayout>
  );
}
