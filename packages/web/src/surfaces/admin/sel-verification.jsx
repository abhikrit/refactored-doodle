// nopCommerce administration - letting a seller in (PRD-SEL section 11.1):
//
//   Seller applications queue, application detail and decision   SEL-003, SEL-004
//   Tiers and seller types                                       SEL-003
//   Payout account change approvals                              SEL-005
//
// The approval or rejection of an application, and of a payout-account change, is taken in the
// approvals queue (PRD-ADM-006), which owns every maker-checker decision; these screens prepare
// the case, show what is still unmet, and record what only this module can record.

import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../lib/api.js';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, Citation, Field, Grid, Input, KeyValue, Panel, Select,
  Spinner, Textarea,
} from '../../ui/nop/kit.jsx';

const customersCrumb = (...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: 'Customers' }, ...items]} />
);

const configurationCrumb = (...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: 'Configuration' }, ...items]} />
);

const stateTone = (status) => ({
  Approved: 'green',
  Verified: 'green',
  Granted: 'green',
  Accepted: 'green',
  Submitted: 'amber',
  Open: 'amber',
  'Under Review': 'amber',
  UnderReview: 'amber',
  PendingVerification: 'amber',
  ChangePending: 'amber',
  PendingApproval: 'amber',
  Rejected: 'red',
  Declined: 'red',
  Suspended: 'red',
  Failed: 'red',
  Inactive: 'slate',
}[status] ?? 'slate');

const resultTone = (result) => ({
  Verified: 'green',
  NotVerified: 'red',
  Inconclusive: 'amber',
  Unavailable: 'amber',
  NotAvailable: 'slate',
}[result] ?? 'slate');

const day = (value) => (value ? new Date(value).toLocaleDateString('en-GB') : '-');
const moment = (value) => (value ? new Date(value).toLocaleString('en-GB') : '-');

/* ======================================================================= the queue ======= */

/**
 * SEL-003 and SEL-004: the applications in the compliance queue, what each one still owes, the
 * checks run against official sources, and the decisions this module records itself.
 */
export function AdminSellerVerification() {
  const [view, setView] = useState(null);
  const [denied, setDenied] = useState(null);
  const [notice, setNotice] = useState(null);
  const [open, setOpen] = useState(null);
  const [blockers, setBlockers] = useState(null);
  const [checks, setChecks] = useState(null);
  const [assign, setAssign] = useState({ sellerTypeId: '', tierId: '' });
  const [reason, setReason] = useState('');
  const [checkForm, setCheckForm] = useState({
    identityType: '', identifier: '', name: '', country: '',
  });
  const [checkInput, setCheckInput] = useState({});

  const load = useCallback(() => {
    api.get('/sellers/admin/verification')
      .then((d) => { setView(d); setDenied(null); })
      .catch((err) => setDenied(err.message ?? 'Access denied'));
  }, []);
  useEffect(load, [load]);

  const loadCase = useCallback(async (vendorId) => {
    setOpen(Number(vendorId));
    const [b, c] = await Promise.all([
      api.get(`/sellers/admin/applications/${vendorId}/blockers`).catch((err) => ({ ok: false, message: err.message })),
      api.get(`/sellers/admin/applications/${vendorId}/checks`).catch((err) => ({ ok: false, message: err.message })),
    ]);
    setBlockers(b);
    setChecks(c);
    const row = (view?.applications ?? []).find((a) => Number(a.vendorId) === Number(vendorId));
    setAssign({ sellerTypeId: row?.sellerTypeId ?? '', tierId: row?.tierId ?? '' });
    setReason('');
  }, [view]);

  const act = async (path, body, success) => {
    const res = await api.post(path, body ?? {}).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({ tone: 'warning', text: res.message ?? res.reason ?? res.moduleError ?? 'That could not be recorded.' });
    } else {
      setNotice({ tone: 'success', text: typeof success === 'function' ? success(res) : success });
    }
    load();
    if (open !== null) await loadCase(open);
    return res;
  };

  if (denied) {
    return (
      <AdminPage title="Seller verification" breadcrumb={customersCrumb({ label: 'Seller verification' })}>
        <Alert tone="error" title="Access denied">{denied}</Alert>
      </AdminPage>
    );
  }
  if (!view) {
    return (
      <AdminPage title="Seller verification" breadcrumb={customersCrumb({ label: 'Seller verification' })}>
        <Spinner />
      </AdminPage>
    );
  }

  const row = (view.applications ?? []).find((a) => Number(a.vendorId) === Number(open)) ?? null;

  return (
    <AdminPage
      title="Seller verification"
      breadcrumb={customersCrumb({ label: 'Seller verification' })}
      intro="Every application in the compliance queue: its type and tier, what it still owes, the checks run against official sources, and where it stands."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      {view.hold?.label && <Alert tone="info">{view.hold.label}</Alert>}

      <Panel title="Applications" bodyClass="p-0">
        {(view.applications ?? []).length === 0
          ? <p className="p-4 text-[13px] text-nop-muted">No business has applied yet.</p>
          : (
            <Grid
              columns={[
                { key: 'vendorName', header: 'Business' },
                { key: 'status', header: 'State', render: (a) => <Badge tone={stateTone(a.status)}>{a.status}</Badge> },
                { key: 'sellerTypeName', header: 'Type', render: (a) => a.sellerTypeName ?? 'not set' },
                { key: 'tierName', header: 'Tier', render: (a) => a.tierName ?? 'not set' },
                { key: 'assignedTo', header: 'With', render: (a) => a.assignedTo ?? 'nobody yet' },
                {
                  key: 'unmet',
                  header: 'Open items',
                  render: (a) => ((a.unmet ?? []).length === 0
                    ? <Badge tone="green">none</Badge>
                    : <Badge tone="amber">{`${a.unmet.length}`}</Badge>),
                },
                { key: 'vendorActive', header: 'Selling', render: (a) => (a.vendorActive ? 'yes' : 'no') },
                {
                  key: 'open',
                  header: '',
                  align: 'right',
                  render: (a) => <Button size="sm" onClick={() => loadCase(a.vendorId)}>Open</Button>,
                },
              ]}
              rows={view.applications}
              rowKey={(a) => a.vendorId}
            />
          )}
      </Panel>

      {row && (
        <>
          <Panel title={`Application: ${row.vendorName ?? ''}`} subtitle={row.status}>
            <KeyValue rows={[
              ['State', <Badge tone={stateTone(row.status)}>{row.status}</Badge>],
              ['Applied', moment(row.submittedOnUtc)],
              ['Reviewer', row.assignedTo ?? 'nobody has taken it yet'],
              ['Selling now', row.vendorActive ? 'yes' : 'no'],
              row.reason ? ['Last reason given', row.reason] : null,
            ]}
            />

            {blockers && blockers.unmet?.length > 0 && (
              <Alert tone="warning" className="mt-3" title="This application cannot be approved yet">
                <ul className="space-y-1">
                  {blockers.unmet.map((item) => <li key={item}>{item}</li>)}
                </ul>
              </Alert>
            )}
            {blockers && blockers.unmet?.length === 0 && (
              <Alert tone="success" className="mt-3">
                Nothing is outstanding. The approval itself is taken in the
                {' '}
                <Link to="/admin/operations/approvals" className="underline">approvals queue</Link>
                , which records who decided and when.
              </Alert>
            )}

            <div className="mt-4 grid gap-4 md:grid-cols-2">
              <div>
                <h3 className="text-[13px] font-semibold mb-1.5">Type and tier</h3>
                <Field label="Seller type">
                  <Select
                    value={assign.sellerTypeId ?? ''}
                    onChange={(e) => setAssign({ ...assign, sellerTypeId: e.target.value })}
                  >
                    <option value="">not set</option>
                    {(view.sellerTypes ?? []).map((t) => (
                      <option key={t.id} value={t.id}>{t.name}</option>
                    ))}
                  </Select>
                </Field>
                <Field label="Tier" hint="Left empty, the rule of the seller type chooses the tier.">
                  <Select
                    value={assign.tierId ?? ''}
                    onChange={(e) => setAssign({ ...assign, tierId: e.target.value })}
                  >
                    <option value="">by the rule of the type</option>
                    {(view.tiers ?? []).map((t) => (
                      <option key={t.id} value={t.id}>{t.name}</option>
                    ))}
                  </Select>
                </Field>
                <Button
                  size="sm"
                  onClick={() => act(
                    `/sellers/admin/applications/${row.vendorId}/type-and-tier`,
                    {
                      sellerTypeId: assign.sellerTypeId || null,
                      tierId: assign.tierId || null,
                    },
                    (res) => `Tier set to ${res.tier?.name ?? 'none'} ${res.assignedBy ? `(${res.assignedBy})` : ''}.`,
                  )}
                >
                  Save type and tier
                </Button>
              </div>
              <div>
                <h3 className="text-[13px] font-semibold mb-1.5">Where it goes next</h3>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    onClick={() => act(
                      `/sellers/admin/applications/${row.vendorId}/submit-to-queue`,
                      {},
                      (res) => `In the ${res.queueCode ?? 'compliance'} queue${res.assignmentRule ? `, assigned ${res.assignmentRule}` : ''}.`,
                    )}
                  >
                    Send to the queue
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => act(
                      `/sellers/admin/applications/${row.vendorId}/take`,
                      {},
                      'Taken for review: you are recorded as the reviewer.',
                    )}
                  >
                    Take for review
                  </Button>
                </div>
                <Field label="Reason" hint="A suspension or a reinstatement is recorded with its reason." className="mt-3">
                  <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
                </Field>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => act(
                      `/sellers/admin/applications/${row.vendorId}/suspend`,
                      { reason },
                      (res) => `Suspended. ${res.listingPause?.ok ? 'The listings were asked to pause.' : res.listingPause?.note ?? ''}`,
                    )}
                  >
                    Suspend
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => act(
                      `/sellers/admin/applications/${row.vendorId}/reinstate`,
                      { reason },
                      'Reinstated: the seller is selling again and the pause is lifted.',
                    )}
                  >
                    Reinstate
                  </Button>
                </div>
              </div>
            </div>

            <Citation className="mt-3">
              Switching a seller off on its own leaves its products on sale, so a seller that must stop selling is
              suspended here: that pauses the listings and keeps the reason with the decision.
            </Citation>
          </Panel>

          <Panel
            title="Checks against official sources"
            subtitle={checks?.owner}
          >
            {!checks ? <Spinner /> : checks.ok !== true
              ? <Alert tone="warning">{checks.message}</Alert>
              : (
                <>
                  {(checks.outstanding ?? []).length > 0 && (
                    <Alert tone="warning" title="Outstanding">
                      <ul className="space-y-1">
                        {checks.outstanding.map((item) => <li key={item}>{item}</li>)}
                      </ul>
                    </Alert>
                  )}
                  <div className="mt-3">
                    <Grid
                      dense
                      columns={[
                        { key: 'identityType', header: 'Check' },
                        { key: 'result', header: 'Answer', render: (c) => <Badge tone={resultTone(c.result)}>{c.result}</Badge> },
                        { key: 'checkedOnUtc', header: 'Asked', render: (c) => moment(c.checkedOnUtc) },
                        { key: 'adapterReference', header: 'Reference', render: (c) => c.adapterReference ?? '-' },
                        {
                          key: 'matchedFields',
                          header: 'Matched',
                          render: (c) => ((c.matchedFields ?? []).length > 0 ? c.matchedFields.join(', ') : '-'),
                        },
                        {
                          key: 'settled',
                          header: 'Settled by',
                          render: (c) => (c.overrideBy
                            ? `override by ${c.overrideBy}`
                            : (c.manualReviewOutcome ? `${c.manualReviewOutcome} by ${c.manualReviewBy ?? ''}` : '-')),
                        },
                      ]}
                      rows={checks.checks ?? []}
                      rowKey={(c) => c.id}
                    />
                  </div>

                  {(checks.checks ?? []).filter((c) => !c.overrideBy
                    && (c.result === 'NotVerified' || c.result === 'Inconclusive'
                      || c.manualReviewOutcome === 'NotConfirmed')).map((c) => (
                        <div key={c.id} className="mt-3 border border-gray-200 rounded p-3">
                          <p className="text-[13px] font-semibold mb-2">
                            {c.identityType}
                            {': '}
                            {c.result === 'Inconclusive' && !c.manualReviewOutcome
                              ? 'this one came back inconclusive and needs a person to look at it'
                              : 'this one is not verified; a second person may record an override'}
                          </p>
                          <Field label="Reason">
                            <Input
                              value={checkInput[c.id]?.reason ?? ''}
                              onChange={(e) => setCheckInput({
                                ...checkInput, [c.id]: { ...checkInput[c.id], reason: e.target.value },
                              })}
                            />
                          </Field>
                          {c.result === 'Inconclusive' && !c.manualReviewOutcome && (
                            <Field label="Evidence reference" hint="What was seen, and where it is filed.">
                              <Input
                                value={checkInput[c.id]?.evidenceReference ?? ''}
                                onChange={(e) => setCheckInput({
                                  ...checkInput,
                                  [c.id]: { ...checkInput[c.id], evidenceReference: e.target.value },
                                })}
                              />
                            </Field>
                          )}
                          <div className="flex flex-wrap gap-2">
                            {c.result === 'Inconclusive' && !c.manualReviewOutcome ? (
                              <>
                                <Button
                                  size="sm"
                                  onClick={() => act(`/sellers/admin/checks/${c.id}/manual-review`, {
                                    outcome: 'Confirmed',
                                    reason: checkInput[c.id]?.reason ?? null,
                                    evidenceReference: checkInput[c.id]?.evidenceReference ?? null,
                                  }, 'Confirmed: this check is settled.')}
                                >
                                  Confirmed
                                </Button>
                                <Button
                                  size="sm"
                                  variant="danger"
                                  onClick={() => act(`/sellers/admin/checks/${c.id}/manual-review`, {
                                    outcome: 'NotConfirmed',
                                    reason: checkInput[c.id]?.reason ?? null,
                                    evidenceReference: checkInput[c.id]?.evidenceReference ?? null,
                                  }, 'Recorded as not confirmed, which counts as not verified.')}
                                >
                                  Not confirmed
                                </Button>
                              </>
                            ) : (
                              <Button
                                size="sm"
                                onClick={() => act(`/sellers/admin/checks/${c.id}/override`, {
                                  reason: checkInput[c.id]?.reason ?? null,
                                }, 'Override recorded.')}
                              >
                                Override this check
                              </Button>
                            )}
                          </div>
                          <p className="text-[12px] text-nop-muted mt-2">
                            An override cannot be recorded by the person who asked for the check, and it needs a reason.
                          </p>
                        </div>
                  ))}

                  <div className="mt-4 border-t border-gray-200 pt-3">
                    <h3 className="text-[13px] font-semibold mb-1.5">Ask a source</h3>
                    <div className="grid gap-3 md:grid-cols-4">
                      <Field label="Country" hint="The country whose register answers.">
                        <Select
                          value={checkForm.country}
                          onChange={(e) => setCheckForm({ ...checkForm, country: e.target.value })}
                        >
                          <option value="">the seller's own country</option>
                          {[...new Set((checks.capabilities?.adapters ?? []).map((a) => a.country))]
                            .map((c) => <option key={c} value={c}>{c}</option>)}
                        </Select>
                      </Field>
                      <Field label="Which check">
                        <Select
                          value={checkForm.identityType}
                          onChange={(e) => setCheckForm({ ...checkForm, identityType: e.target.value })}
                        >
                          <option value="">choose</option>
                          {((checks.capabilities?.identityTypes ?? []).length > 0
                            ? checks.capabilities.identityTypes
                            : ['national-id', 'business-registration', 'tax-number', 'mobile-number']
                          ).map((t) => <option key={t} value={t}>{t}</option>)}
                        </Select>
                      </Field>
                      <Field label="Identifier">
                        <Input
                          value={checkForm.identifier}
                          onChange={(e) => setCheckForm({ ...checkForm, identifier: e.target.value })}
                        />
                      </Field>
                      <Field label="Name to compare">
                        <Input
                          value={checkForm.name}
                          onChange={(e) => setCheckForm({ ...checkForm, name: e.target.value })}
                        />
                      </Field>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        onClick={() => act(`/sellers/admin/applications/${row.vendorId}/checks`, {
                          identityType: checkForm.identityType || null,
                          identifier: checkForm.identifier || null,
                          name: checkForm.name || null,
                          country: checkForm.country || null,
                        }, (res) => `The source answered ${res.result}.`)}
                      >
                        Ask
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => act('/sellers/admin/checks/run-retry-task', {},
                          (res) => `${(res.retried ?? []).length} check(s) that could not be answered were asked again.`)}
                      >
                        Run the retry task
                      </Button>
                    </div>
                    {checks.capabilities && (
                      <p className="text-[12px] text-nop-muted mt-2">
                        {checks.capabilities.supported === true
                          ? `This country has adapters for: ${(checks.capabilities.identityTypes ?? []).join(', ')}.`
                          : 'No adapter covers this country yet, so these checks are recorded as not available and the documents stand instead.'}
                      </p>
                    )}
                  </div>
                </>
              )}
          </Panel>
        </>
      )}

      <VerificationRequests requests={view.requests ?? []} onDone={load} />
    </AdminPage>
  );
}

/** SEL-003: the upgrades and appeals sellers have asked for. */
function VerificationRequests({ requests, onDone }) {
  const [input, setInput] = useState({});
  const [notice, setNotice] = useState(null);

  const act = async (path, body, success) => {
    const res = await api.post(path, body).catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: success }
      : { tone: 'warning', text: res.reason ?? res.message ?? 'That could not be recorded.' });
    onDone();
  };

  return (
    <Panel title="Upgrades and appeals" bodyClass={requests.length === 0 ? '' : 'p-0'}>
      {notice && <Alert tone={notice.tone} className={requests.length === 0 ? '' : 'm-3'}>{notice.text}</Alert>}
      {requests.length === 0
        ? <p className="text-[13px] text-nop-muted">Nobody has asked for an upgrade or appealed a decision.</p>
        : (
          <Grid
            columns={[
              { key: 'vendorId', header: 'Seller', render: (r) => r.vendorName ?? `seller ${r.vendorId}` },
              { key: 'type', header: 'Asking for' },
              { key: 'status', header: 'State', render: (r) => <Badge tone={stateTone(r.status)}>{r.status}</Badge> },
              { key: 'openedOnUtc', header: 'Opened', render: (r) => day(r.openedOnUtc) },
              { key: 'assignedTo', header: 'With', render: (r) => r.assignedTo ?? 'nobody yet' },
              {
                key: 'originalDecidedBy',
                header: 'Decided before by',
                render: (r) => r.originalDecidedBy ?? '-',
              },
              {
                key: 'act',
                header: '',
                align: 'right',
                render: (r) => (['Granted', 'Declined'].includes(r.status)
                  ? <span className="text-[12px] text-nop-muted">{r.reason ?? ''}</span>
                  : (
                    <div className="flex flex-wrap gap-1.5 justify-end">
                      <Button size="sm" onClick={() => act(`/sellers/admin/verification-requests/${r.id}/assign`, {}, 'Taken.')}>
                        Take
                      </Button>
                      <Input
                        className="w-40"
                        placeholder="reason"
                        value={input[r.id] ?? ''}
                        onChange={(e) => setInput({ ...input, [r.id]: e.target.value })}
                      />
                      <Button
                        size="sm"
                        onClick={() => act(`/sellers/admin/verification-requests/${r.id}/decide`, { decision: 'grant', reason: input[r.id] ?? null }, 'Granted.')}
                      >
                        Grant
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={() => act(`/sellers/admin/verification-requests/${r.id}/decide`, { decision: 'decline', reason: input[r.id] ?? null }, 'Declined.')}
                      >
                        Decline
                      </Button>
                    </div>
                  )),
              },
            ]}
            rows={requests}
            rowKey={(r) => r.id}
          />
        )}
      <Citation className="mt-3">
        An appeal is not given to the reviewer who took the decision being appealed, and every decision carries a
        reason, which the seller is shown.
      </Citation>
    </Panel>
  );
}

/* ======================================================================= tiers =========== */

/** SEL-003: the tiers and the seller types, with what each tier requires and allows. */
export function AdminSellerTiers() {
  const [view, setView] = useState(null);
  const [documentTypes, setDocumentTypes] = useState([]);
  const [denied, setDenied] = useState(null);
  const [notice, setNotice] = useState(null);
  const [tier, setTier] = useState({
    id: null, name: '', rank: '', requiredDocumentTypeIds: [], requiredChecks: [], maxActiveListings: '', settlementCycle: '',
  });
  const [type, setType] = useState({ id: null, name: '', defaultTierId: '' });

  const load = useCallback(() => {
    api.get('/sellers/admin/verification')
      .then((d) => { setView(d); setDenied(null); })
      .catch((err) => setDenied(err.message ?? 'Access denied'));
    api.get('/sellers/admin/document-types').then(setDocumentTypes).catch(() => setDocumentTypes([]));
  }, []);
  useEffect(load, [load]);

  const saveTier = async () => {
    const res = await api.post('/sellers/admin/tiers', {
      id: tier.id,
      name: tier.name,
      rank: tier.rank === '' ? null : Number(tier.rank),
      requiredDocumentTypeIds: tier.requiredDocumentTypeIds.map(Number),
      requiredChecks: tier.requiredChecks,
      limits: tier.maxActiveListings === '' ? {} : { maxActiveListings: Number(tier.maxActiveListings) },
      settlementCycle: tier.settlementCycle || null,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'warning', text: res.message ?? 'The tier was not saved.' }); return; }
    setNotice({ tone: 'success', text: res.appliesTo ?? 'Saved.' });
    setTier({
      id: null, name: '', rank: '', requiredDocumentTypeIds: [], requiredChecks: [], maxActiveListings: '', settlementCycle: '',
    });
    load();
  };

  const saveType = async () => {
    const res = await api.post('/sellers/admin/seller-types', {
      id: type.id, name: type.name, defaultTierId: type.defaultTierId || null,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'warning', text: res.message ?? 'The type was not saved.' }); return; }
    setNotice({ tone: 'success', text: 'Saved.' });
    setType({ id: null, name: '', defaultTierId: '' });
    load();
  };

  if (denied) {
    return (
      <AdminPage title="Seller tiers and types" breadcrumb={configurationCrumb({ label: 'Seller tiers and types' })}>
        <Alert tone="error" title="Access denied">{denied}</Alert>
      </AdminPage>
    );
  }
  if (!view) {
    return (
      <AdminPage title="Seller tiers and types" breadcrumb={configurationCrumb({ label: 'Seller tiers and types' })}>
        <Spinner />
      </AdminPage>
    );
  }

  const checkValues = ['national-id', 'business-registration', 'tax-number', 'mobile-number'];
  const nameOfType = (id) => documentTypes.find((d) => Number(d.id) === Number(id))?.name ?? `type ${id}`;

  return (
    <AdminPage
      title="Seller tiers and types"
      breadcrumb={configurationCrumb({ label: 'Seller tiers and types' })}
      intro="What each tier of seller must send in, which checks it must pass and how much it may do. A change here applies to the decisions taken from then on; sellers already approved keep their tier until they are verified again."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="Tiers" bodyClass="p-0">
        {(view.tiers ?? []).length === 0
          ? <p className="p-4 text-[13px] text-nop-muted">No tier is configured.</p>
          : (
            <Grid
              columns={[
                { key: 'name', header: 'Tier' },
                { key: 'rank', header: 'Rank' },
                {
                  key: 'requiredDocumentTypeIds',
                  header: 'Documents it requires',
                  render: (t) => ((t.requiredDocumentTypeIds ?? []).length > 0
                    ? t.requiredDocumentTypeIds.map(nameOfType).join(', ') : 'none'),
                },
                {
                  key: 'requiredChecks',
                  header: 'Checks it requires',
                  render: (t) => ((t.requiredChecks ?? []).length > 0 ? t.requiredChecks.join(', ') : 'none'),
                },
                {
                  key: 'limits',
                  header: 'What it allows',
                  render: (t) => (Object.keys(t.limits ?? {}).length > 0
                    ? Object.entries(t.limits).map(([k, v]) => `${k}: ${v}`).join(', ')
                    : 'not stated'),
                },
                { key: 'settlementCycle', header: 'Settlement', render: (t) => t.settlementCycle ?? 'not stated' },
                {
                  key: 'edit',
                  header: '',
                  align: 'right',
                  render: (t) => (
                    <Button
                      size="sm"
                      onClick={() => setTier({
                        id: t.id,
                        name: t.name,
                        rank: t.rank ?? '',
                        requiredDocumentTypeIds: (t.requiredDocumentTypeIds ?? []).map(String),
                        requiredChecks: t.requiredChecks ?? [],
                        maxActiveListings: t.limits?.maxActiveListings ?? '',
                        settlementCycle: t.settlementCycle ?? '',
                      })}
                    >
                      Edit
                    </Button>
                  ),
                },
              ]}
              rows={view.tiers}
              rowKey={(t) => t.id}
            />
          )}
      </Panel>

      <Panel title={tier.id ? `Edit tier: ${tier.name}` : 'Add a tier'}>
        <Field label="Name" required>
          <Input value={tier.name} onChange={(e) => setTier({ ...tier, name: e.target.value })} />
        </Field>
        <Field label="Rank" required hint="A higher rank is a higher tier; the next tier up is the next rank.">
          <Input type="number" value={tier.rank} onChange={(e) => setTier({ ...tier, rank: e.target.value })} />
        </Field>
        <Field label="Documents it requires">
          <Select
            multiple
            value={tier.requiredDocumentTypeIds}
            onChange={(e) => setTier({
              ...tier,
              requiredDocumentTypeIds: [...e.target.selectedOptions].map((o) => o.value),
            })}
          >
            {documentTypes.map((d) => <option key={d.id} value={String(d.id)}>{d.name}</option>)}
          </Select>
        </Field>
        <Field label="Checks it requires">
          <Select
            multiple
            value={tier.requiredChecks}
            onChange={(e) => setTier({ ...tier, requiredChecks: [...e.target.selectedOptions].map((o) => o.value) })}
          >
            {checkValues.map((c) => <option key={c} value={c}>{c}</option>)}
          </Select>
        </Field>
        <Field label="Most active listings" hint="Left empty, this tier sets no limit of its own.">
          <Input
            type="number"
            value={tier.maxActiveListings}
            onChange={(e) => setTier({ ...tier, maxActiveListings: e.target.value })}
          />
        </Field>
        <Field label="Settlement cycle">
          <Input value={tier.settlementCycle} onChange={(e) => setTier({ ...tier, settlementCycle: e.target.value })} />
        </Field>
        <Button variant="brand" onClick={saveTier}>{tier.id ? 'Save' : 'Add'}</Button>
      </Panel>

      <Panel title="Seller types" bodyClass="p-0">
        {(view.sellerTypes ?? []).length === 0
          ? <p className="p-4 text-[13px] text-nop-muted">No seller type is configured.</p>
          : (
            <Grid
              columns={[
                { key: 'name', header: 'Type' },
                {
                  key: 'defaultTierId',
                  header: 'Tier its applications start in',
                  render: (t) => (view.tiers ?? []).find((x) => Number(x.id) === Number(t.defaultTierId))?.name ?? 'not set',
                },
                {
                  key: 'edit',
                  header: '',
                  align: 'right',
                  render: (t) => (
                    <Button
                      size="sm"
                      onClick={() => setType({ id: t.id, name: t.name, defaultTierId: t.defaultTierId ?? '' })}
                    >
                      Edit
                    </Button>
                  ),
                },
              ]}
              rows={view.sellerTypes}
              rowKey={(t) => t.id}
            />
          )}
      </Panel>

      <Panel title={type.id ? `Edit type: ${type.name}` : 'Add a seller type'}>
        <Field label="Name" required>
          <Input value={type.name} onChange={(e) => setType({ ...type, name: e.target.value })} />
        </Field>
        <Field label="Tier its applications start in">
          <Select value={type.defaultTierId} onChange={(e) => setType({ ...type, defaultTierId: e.target.value })}>
            <option value="">not set</option>
            {(view.tiers ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select>
        </Field>
        <Button variant="brand" onClick={saveType}>{type.id ? 'Save' : 'Add'}</Button>
        <Citation className="mt-3">
          The tier of an application is chosen by the rule of its seller type, so a change here needs no code change.
          A limit on a tier is checked again when a seller publishes a product.
        </Citation>
      </Panel>
    </AdminPage>
  );
}

/* ======================================================================= payouts ========= */

/** SEL-005: the payout accounts and the changes waiting for a second pair of eyes. */
export function AdminPayoutAccountApprovals() {
  const [view, setView] = useState(null);
  const [denied, setDenied] = useState(null);
  const [notice, setNotice] = useState(null);
  const [vendorId, setVendorId] = useState('');
  const [sellers, setSellers] = useState([]);
  const [verify, setVerify] = useState({});

  const load = useCallback((id = vendorId) => {
    api.get(`/sellers/admin/payout-accounts${id ? `?vendorId=${id}` : ''}`)
      .then((d) => { setView(d); setDenied(null); })
      .catch((err) => setDenied(err.message ?? 'Access denied'));
  }, [vendorId]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { api.get('/sellers').then(setSellers).catch(() => setSellers([])); }, []);

  const run = async (account) => {
    const res = await api.post(`/sellers/admin/payout-accounts/${account.id}/verify`, {
      method: verify[account.id]?.method || null,
      evidenceReference: verify[account.id]?.evidenceReference || null,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({
        tone: 'warning',
        text: res.evidenceRequired
          ? 'Confirming an account by hand needs the evidence that was seen.'
          : res.message ?? 'That could not be recorded.',
      });
      return;
    }
    setNotice({
      tone: res.status === 'Verified' ? 'success' : 'info',
      text: res.stillPending
        ? `The bank could not answer (${res.result}), so the account is still waiting; the next way to check it is ${res.nextMethod ?? 'not configured'}.`
        : `The account is ${res.status}.${res.reason ? ` ${res.reason}` : ''}${res.reference ? ` Reference ${res.reference}.` : ''}`,
    });
    load();
  };

  if (denied) {
    return (
      <AdminPage title="Payout account approvals" breadcrumb={customersCrumb({ label: 'Payout account approvals' })}>
        <Alert tone="error" title="Access denied">{denied}</Alert>
      </AdminPage>
    );
  }
  if (!view) {
    return (
      <AdminPage title="Payout account approvals" breadcrumb={customersCrumb({ label: 'Payout account approvals' })}>
        <Spinner />
      </AdminPage>
    );
  }

  return (
    <AdminPage
      title="Payout account approvals"
      breadcrumb={customersCrumb({ label: 'Payout account approvals' })}
      intro="Where each seller is paid, and the changes waiting for someone other than the person who asked for them."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      {view.hold?.label && <Alert tone="info">{view.hold.label}</Alert>}

      <Panel title="Changes waiting" bodyClass={(view.changes ?? []).length === 0 ? '' : 'p-0'}>
        {(view.changes ?? []).length === 0
          ? <p className="text-[13px] text-nop-muted">No change is waiting.</p>
          : (
            <Grid
              columns={[
                { key: 'vendorId', header: 'Seller', render: (c) => c.vendorName ?? `seller ${c.vendorId ?? c.sellerId}` },
                { key: 'status', header: 'State', render: (c) => <Badge tone={stateTone(c.status)}>{c.status}</Badge> },
                {
                  key: 'oldAccount',
                  header: 'Paid to now',
                  render: (c) => c.oldAccount?.accountIdentifier ?? '-',
                },
                {
                  key: 'newAccount',
                  header: 'Asked to change to',
                  render: (c) => c.newAccount?.accountIdentifier ?? '-',
                },
                { key: 'requestedBy', header: 'Asked by', render: (c) => c.requestedBy ?? '-' },
                { key: 'requestedOnUtc', header: 'Asked', render: (c) => moment(c.requestedOnUtc) },
                { key: 'reason', header: 'Reason given', render: (c) => c.reason ?? '-' },
              ]}
              rows={view.changes}
              rowKey={(c) => c.id}
            />
          )}
        <Alert tone="info" className="mt-3">
          The decision itself is taken in the
          {' '}
          <Link to="/admin/operations/approvals" className="underline">approvals queue</Link>
          , by someone other than the person who asked: payouts keep going to the current details until it is approved.
        </Alert>
      </Panel>

      <Panel title="A seller's accounts">
        <Field label="Seller">
          <Select
            value={vendorId}
            onChange={(e) => { setVendorId(e.target.value); load(e.target.value); }}
          >
            <option value="">choose a seller</option>
            {sellers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
        </Field>
        {vendorId === '' ? null : (view.accounts ?? []).length === 0
          ? <p className="text-[13px] text-nop-muted">This seller has no payout account.</p>
          : (
            <div className="mt-3">
              <Grid
                dense
                columns={[
                  { key: 'type', header: 'Kind' },
                  { key: 'provider', header: 'Provider or bank', render: (a) => a.provider ?? a.bank ?? '-' },
                  { key: 'accountIdentifier', header: 'Account' },
                  { key: 'accountName', header: 'In the name of' },
                  { key: 'status', header: 'State', render: (a) => <Badge tone={stateTone(a.status)}>{a.status}</Badge> },
                  { key: 'isDefault', header: 'Paid here', render: (a) => (a.isDefault ? 'yes' : '') },
                  {
                    key: 'verify',
                    header: '',
                    align: 'right',
                    render: (a) => (['PendingVerification', 'Failed'].includes(a.status)
                      ? (
                        <div className="flex flex-wrap gap-1.5 justify-end">
                          <Select
                            className="w-44"
                            value={verify[a.id]?.method ?? ''}
                            onChange={(e) => setVerify({
                              ...verify, [a.id]: { ...verify[a.id], method: e.target.value },
                            })}
                          >
                            <option value="">the configured way</option>
                            {(view.methods ?? []).map((m) => <option key={m} value={m}>{m}</option>)}
                          </Select>
                          <Input
                            className="w-40"
                            placeholder="evidence"
                            value={verify[a.id]?.evidenceReference ?? ''}
                            onChange={(e) => setVerify({
                              ...verify, [a.id]: { ...verify[a.id], evidenceReference: e.target.value },
                            })}
                          />
                          <Button size="sm" onClick={() => run(a)}>Check it</Button>
                        </div>
                      )
                      : null),
                  },
                ]}
                rows={view.accounts}
                rowKey={(a) => a.id}
              />
            </div>
          )}
        <KeyValue
          className="mt-3"
          rows={[
            ['How a bank account is checked', view.methodForBank?.method ?? 'not stated in source'],
            ['How a mobile-money account is checked', view.methodForMobileMoney?.method ?? 'not stated in source'],
          ]}
        />
        <Citation className="mt-3">
          Account numbers are held encrypted and shown with only their last digits, except to the people who approve
          payout changes, who have to compare them; they are never carried in a configuration pack. A bank that cannot
          answer leaves the account waiting and the next way of checking it applies - the bank itself changes nothing.
        </Citation>
      </Panel>
    </AdminPage>
  );
}
