// nopCommerce administration - running the marketplace (PRD-SEL section 11.1):
//
//   Seller performance, onboarding funnel, diversity reports   SEL-011, SEL-021, SEL-022
//   Seller rating moderation                                   SEL-012
//   Supplier panels                                            SEL-014
//   Participant import and invitations                         SEL-015

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, Citation, Field, Grid, Input, KeyValue, Panel, Select,
  Spinner, StatTile, Textarea,
} from '../../ui/nop/kit.jsx';

const customersCrumb = (...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: 'Customers' }, ...items]} />
);
const reportsCrumb = (...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: 'Reports' }, ...items]} />
);

const day = (value) => (value ? new Date(value).toLocaleDateString('en-GB') : '-');
const percent = (value) => (value === null || value === undefined ? '-' : `${(Number(value) * 100).toFixed(1)}%`);

/** SEL-011: how each seller is doing, and what happens when a threshold is crossed. */
export function AdminSellerPerformance() {
  const [view, setView] = useState(null);
  const [denied, setDenied] = useState(null);
  const [notice, setNotice] = useState(null);
  const [form, setForm] = useState({
    kpi: 'returnRate', comparator: 'above', value: '', action: 'Warn',
  });

  const load = useCallback(() => {
    api.get('/sellers/admin/performance')
      .then((d) => { setView(d); setDenied(null); })
      .catch((err) => setDenied(err.message ?? 'Access denied'));
  }, []);
  useEffect(load, [load]);

  const act = async (path, body, success) => {
    const res = await api.post(path, body ?? {}).catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: typeof success === 'function' ? success(res) : success }
      : { tone: 'warning', text: res.message ?? 'That could not be done.' });
    load();
  };

  if (denied) {
    return (
      <AdminPage title="Seller performance" breadcrumb={customersCrumb({ label: 'Seller performance' })}>
        <Alert tone="error" title="Access denied">{denied}</Alert>
      </AdminPage>
    );
  }
  if (!view) {
    return (
      <AdminPage title="Seller performance" breadcrumb={customersCrumb({ label: 'Seller performance' })}>
        <Spinner />
      </AdminPage>
    );
  }

  return (
    <AdminPage
      title="Seller performance"
      breadcrumb={customersCrumb({ label: 'Seller performance' })}
      intro="What each seller delivers, how often an order is cancelled or returned, and what we do about it when it slips."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label="Sellers measured" value={new Set((view.snapshots ?? []).map((s) => s.vendorId)).size} tone="blue" />
        <StatTile label="Snapshots" value={(view.snapshots ?? []).length} tone="slate" />
        <StatTile label="Thresholds" value={(view.thresholds ?? []).length} tone="amber" />
        <StatTile label="Interventions" value={(view.interventions ?? []).length} tone="red" />
      </div>

      <Panel title="The latest snapshots" bodyClass="p-0">
        {(view.snapshots ?? []).length === 0
          ? <p className="p-4 text-[13px] text-nop-muted">Nothing has been measured yet. Run the daily check below.</p>
          : (
            <Grid
              columns={[
                { key: 'vendorName', header: 'Seller', render: (s) => s.vendorName ?? `seller ${s.vendorId}` },
                { key: 'periodTo', header: 'Up to', render: (s) => day(s.periodTo) },
                { key: 'orders', header: 'Orders' },
                { key: 'ordersFulfilled', header: 'Fulfilled' },
                { key: 'cancellationRate', header: 'Cancelled', render: (s) => percent(s.cancellationRate) },
                { key: 'returnRate', header: 'Returned', render: (s) => percent(s.returnRate) },
                {
                  key: 'complaintCount',
                  header: 'Complaints',
                  render: (s) => (s.complaintCountKnown
                    ? s.complaintCount
                    : <span title={`${s.complaintSource} is not built in this wave`}>not known</span>),
                },
                { key: 'onTimeDeliveryRate', header: 'On time', render: (s) => percent(s.onTimeDeliveryRate) },
              ]}
              rows={view.snapshots}
              rowKey={(s) => s.id}
            />
          )}
        <div className="mt-3 flex flex-wrap gap-2">
          <Button onClick={() => act('/sellers/admin/performance/run-task', {}, (res) => `${res.snapshots.length} seller(s) measured and ${res.interventions.length} threshold(s) crossed.`)}>
            Run the daily check
          </Button>
        </div>
      </Panel>

      <Panel title="Thresholds" bodyClass={(view.thresholds ?? []).length === 0 ? '' : 'p-0'}>
        {(view.thresholds ?? []).length === 0
          ? <p className="text-[13px] text-nop-muted">No threshold is set, so nothing is flagged.</p>
          : (
            <Grid
              columns={[
                { key: 'kpi', header: 'What is measured' },
                { key: 'comparator', header: 'When it is' },
                { key: 'value', header: 'Than' },
                { key: 'action', header: 'We', render: (t) => t.action },
                { key: 'periodDays', header: 'Over (days)', render: (t) => t.periodDays ?? 'the snapshot period' },
              ]}
              rows={view.thresholds}
              rowKey={(t) => t.id}
            />
          )}
        <div className="mt-3 grid gap-3 md:grid-cols-4">
          <Field label="What is measured">
            <Select value={form.kpi} onChange={(e) => setForm({ ...form, kpi: e.target.value })}>
              {(view.kpis ?? []).map((k) => <option key={k} value={k}>{k}</option>)}
            </Select>
          </Field>
          <Field label="When it is">
            <Select value={form.comparator} onChange={(e) => setForm({ ...form, comparator: e.target.value })}>
              {(view.comparators ?? ['above', 'below']).map((c) => <option key={c} value={c}>{c}</option>)}
            </Select>
          </Field>
          <Field label="Than">
            <Input type="number" step="0.01" value={form.value} onChange={(e) => setForm({ ...form, value: e.target.value })} />
          </Field>
          <Field label="Then we">
            <Select value={form.action} onChange={(e) => setForm({ ...form, action: e.target.value })}>
              {(view.actions ?? ['Warn', 'PauseListings', 'Suspend']).map((a) => <option key={a} value={a}>{a}</option>)}
            </Select>
          </Field>
        </div>
        <Button
          variant="brand"
          onClick={() => act('/sellers/admin/performance/thresholds', {
            kpi: form.kpi,
            comparator: form.comparator,
            value: form.value === '' ? null : Number(form.value),
            action: form.action,
          }, 'Saved. It applies at the next daily check.')}
        >
          Save the threshold
        </Button>
        <Citation className="mt-3">
          A threshold set to suspend a seller only proposes it: the seller stops selling when compliance staff confirm
          it in the approvals queue, never by itself.
        </Citation>
      </Panel>

      <Panel title="What we have done" bodyClass={(view.interventions ?? []).length === 0 ? '' : 'p-0'}>
        {(view.interventions ?? []).length === 0
          ? <p className="text-[13px] text-nop-muted">Nothing has been flagged.</p>
          : (
            <Grid
              columns={[
                { key: 'vendorId', header: 'Seller', render: (i) => `seller ${i.vendorId}` },
                { key: 'kpi', header: 'What' },
                { key: 'observed', header: 'Was', render: (i) => String(i.observed) },
                { key: 'threshold', header: 'Threshold', render: (i) => String(i.threshold) },
                { key: 'action', header: 'We' },
                {
                  key: 'status',
                  header: 'State',
                  render: (i) => (
                    <Badge tone={i.status === 'ProposedForSuspension' ? 'amber' : 'slate'}>{i.status}</Badge>
                  ),
                },
                { key: 'createdOnUtc', header: 'When', render: (i) => day(i.createdOnUtc) },
              ]}
              rows={view.interventions}
              rowKey={(i) => i.id}
            />
          )}
      </Panel>
    </AdminPage>
  );
}

/** SEL-021 and SEL-022: where onboarding gets stuck, and who the sellers are. */
export function AdminSellerReports() {
  const [funnel, setFunnel] = useState(null);
  const [diversity, setDiversity] = useState(null);
  const [denied, setDenied] = useState(null);

  const load = useCallback(() => {
    api.get('/sellers/admin/reports/onboarding-funnel')
      .then((d) => { setFunnel(d); setDenied(null); })
      .catch((err) => setDenied(err.message ?? 'Access denied'));
    api.get('/sellers/admin/reports/diversity').then(setDiversity).catch(() => {});
  }, []);
  useEffect(load, [load]);

  if (denied) {
    return (
      <AdminPage title="Seller reports" breadcrumb={reportsCrumb({ label: 'Seller reports' })}>
        <Alert tone="error" title="Access denied">{denied}</Alert>
      </AdminPage>
    );
  }
  if (!funnel) {
    return (
      <AdminPage title="Seller reports" breadcrumb={reportsCrumb({ label: 'Seller reports' })}>
        <Spinner />
      </AdminPage>
    );
  }

  return (
    <AdminPage
      title="Seller reports"
      breadcrumb={reportsCrumb({ label: 'Seller reports' })}
      intro="How many sellers come through onboarding and how long each step takes, and the share of sellers, listings and sales by the characteristics sellers declare."
    >
      <Panel title="Onboarding funnel">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <StatTile label="Registered" value={funnel.counts.registered} tone="slate" />
          <StatTile label="Submitted" value={funnel.counts.submitted} tone="blue" />
          <StatTile label="Under review" value={funnel.counts.underReview} tone="amber" />
          <StatTile label="Approved" value={funnel.counts.approved} tone="green" />
          <StatTile label="Rejected" value={funnel.counts.rejected} tone="red" />
        </div>
        <KeyValue
          className="mt-3"
          rows={[
            ['From submitted to a decision (hours)', funnel.hoursFromSubmittedToDecision.median === null
              ? 'nothing has been decided yet'
              : `median ${funnel.hoursFromSubmittedToDecision.median}, longest ${funnel.hoursFromSubmittedToDecision.maximum}`],
            ['Submitted to under review (hours)', funnel.hoursPerStep.submittedToUnderReview.median === null
              ? '-'
              : `median ${funnel.hoursPerStep.submittedToUnderReview.median}, longest ${funnel.hoursPerStep.submittedToUnderReview.maximum}`],
            ['Under review to a decision (hours)', funnel.hoursPerStep.underReviewToDecision.median === null
              ? '-'
              : `median ${funnel.hoursPerStep.underReviewToDecision.median}, longest ${funnel.hoursPerStep.underReviewToDecision.maximum}`],
            ['What "registered" counts', funnel.definitions.registered],
          ]}
        />
      </Panel>

      <Panel title="Who our sellers are">
        {diversity?.ok !== true
          ? <Spinner />
          : (diversity.characteristics ?? []).length === 0
            ? <Alert tone="info">{diversity.note ?? 'No characteristic is configured.'}</Alert>
            : (
              <>
                {diversity.characteristics.map((characteristic) => (
                  <div key={characteristic.attributeId} className="mb-4">
                    <h3 className="text-[13px] font-semibold mb-1.5">{characteristic.name}</h3>
                    <Grid
                      dense
                      columns={[
                        { key: 'value', header: 'Answer' },
                        { key: 'sellers', header: 'Sellers' },
                        { key: 'shareOfApprovedSellers', header: 'Share of sellers', render: (v) => percent(v.shareOfApprovedSellers) },
                        { key: 'activeListings', header: 'Listings' },
                        { key: 'shareOfActiveListings', header: 'Share of listings', render: (v) => percent(v.shareOfActiveListings) },
                        { key: 'salesValue', header: 'Sales', render: (v) => Number(v.salesValue).toFixed(2) },
                        { key: 'shareOfSalesValue', header: 'Share of sales', render: (v) => percent(v.shareOfSalesValue) },
                      ]}
                      rows={characteristic.values}
                      rowKey={(v) => v.value}
                    />
                  </div>
                ))}
                <Citation>
                  {diversity.sharesOnly
                    ? 'This report shows shares only. Which seller declared what is seen by the staff who handle applications.'
                    : 'You can see which seller declared what because you handle seller applications.'}
                </Citation>
              </>
            )}
      </Panel>
    </AdminPage>
  );
}

/** SEL-012: the ratings waiting for a moderator, and the reports of abuse. */
export function AdminRatingModeration() {
  const [view, setView] = useState(null);
  const [denied, setDenied] = useState(null);
  const [notice, setNotice] = useState(null);
  const [reasons, setReasons] = useState({});

  const load = useCallback(() => {
    api.get('/sellers/admin/ratings')
      .then((d) => { setView(d); setDenied(null); })
      .catch((err) => setDenied(err.message ?? 'Access denied'));
  }, []);
  useEffect(load, [load]);

  const act = async (path, body, success) => {
    const res = await api.post(path, body ?? {}).catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: success }
      : { tone: 'warning', text: res.message ?? 'That could not be recorded.' });
    load();
  };

  if (denied) {
    return (
      <AdminPage title="Seller ratings" breadcrumb={customersCrumb({ label: 'Seller ratings' })}>
        <Alert tone="error" title="Access denied">{denied}</Alert>
      </AdminPage>
    );
  }
  if (!view) {
    return (
      <AdminPage title="Seller ratings" breadcrumb={customersCrumb({ label: 'Seller ratings' })}>
        <Spinner />
      </AdminPage>
    );
  }

  return (
    <AdminPage
      title="Seller ratings"
      breadcrumb={customersCrumb({ label: 'Seller ratings' })}
      intro="What buyers say about our sellers, and what we publish."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      {(view.settings?.notStatedInSource ?? []).length > 0 && (
        <Alert tone="warning" title="Not stated in source">
          These values have no default and must be set for this client:
          {' '}
          {view.settings.notStatedInSource.join(', ')}
          .
        </Alert>
      )}

      <Panel title="Ratings" bodyClass={(view.ratings ?? []).length === 0 ? '' : 'p-0'}>
        {(view.ratings ?? []).length === 0
          ? <p className="text-[13px] text-nop-muted">Nobody has rated a seller yet.</p>
          : (
            <Grid
              columns={[
                { key: 'vendorName', header: 'Seller', render: (r) => r.vendorName ?? `seller ${r.vendorId}` },
                { key: 'score', header: 'Score' },
                { key: 'comment', header: 'What the buyer said', render: (r) => r.comment ?? '-' },
                {
                  key: 'status',
                  header: 'State',
                  render: (r) => (
                    <Badge tone={r.status === 'Published' ? 'green' : r.status === 'Pending' ? 'amber' : 'red'}>
                      {r.status}
                    </Badge>
                  ),
                },
                { key: 'createdOnUtc', header: 'When', render: (r) => day(r.createdOnUtc) },
                { key: 'reason', header: 'Reason', render: (r) => r.reason ?? '-' },
                {
                  key: 'act',
                  header: '',
                  align: 'right',
                  render: (r) => (r.status === 'Pending'
                    ? (
                      <div className="flex flex-wrap gap-1.5 justify-end">
                        <Input
                          className="w-36"
                          placeholder="reason"
                          value={reasons[r.id] ?? ''}
                          onChange={(e) => setReasons({ ...reasons, [r.id]: e.target.value })}
                        />
                        <Button
                          size="sm"
                          onClick={() => act(`/sellers/admin/ratings/${r.id}/moderate`, { decision: 'publish' }, 'Published.')}
                        >
                          Publish
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          onClick={() => act(`/sellers/admin/ratings/${r.id}/moderate`, { decision: 'reject', reason: reasons[r.id] ?? null }, 'Rejected, with the reason kept.')}
                        >
                          Reject
                        </Button>
                      </div>
                    )
                    : (r.reports ?? []).filter((x) => x.status === 'Open').map((report) => (
                      <div key={report.id} className="flex flex-wrap gap-1.5 justify-end">
                        <Button
                          size="sm"
                          variant="danger"
                          onClick={() => act(`/sellers/admin/rating-reports/${report.id}/decide`, { decision: 'uphold' }, 'Upheld: the rating is hidden.')}
                        >
                          Hide it
                        </Button>
                        <Button
                          size="sm"
                          onClick={() => act(`/sellers/admin/rating-reports/${report.id}/decide`, { decision: 'dismiss' }, 'Dismissed: the rating stands.')}
                        >
                          Leave it
                        </Button>
                      </div>
                    ))),
                },
              ]}
              rows={view.ratings}
              rowKey={(r) => r.id}
            />
          )}
        <Citation className="mt-3">
          Only the buyer of a completed order may rate its seller, once. Where the client asks for approval, a rating
          waits here before anyone sees it; a rating reported as unfair can be hidden, and the reason stays with it.
        </Citation>
      </Panel>
    </AdminPage>
  );
}

/** SEL-014: the suppliers approved to quote in each category. */
export function AdminSupplierPanels() {
  const [view, setView] = useState(null);
  const [denied, setDenied] = useState(null);
  const [notice, setNotice] = useState(null);
  const [sellers, setSellers] = useState([]);
  const [categories, setCategories] = useState([]);
  const [form, setForm] = useState({ vendorId: '', categoryId: '', validTo: '' });

  const load = useCallback(() => {
    api.get('/sellers/admin/panels')
      .then((d) => { setView(d); setDenied(null); })
      .catch((err) => setDenied(err.message ?? 'Access denied'));
    api.get('/sellers').then(setSellers).catch(() => setSellers([]));
    api.get('/catalogue/categories').then(setCategories).catch(() => setCategories([]));
  }, []);
  useEffect(load, [load]);

  const act = async (path, body, success) => {
    const res = await api.post(path, body ?? {}).catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: typeof success === 'function' ? success(res) : success }
      : { tone: 'warning', text: res.message ?? 'That could not be done.' });
    load();
  };

  if (denied) {
    return (
      <AdminPage title="Supplier panels" breadcrumb={customersCrumb({ label: 'Supplier panels' })}>
        <Alert tone="error" title="Access denied">{denied}</Alert>
      </AdminPage>
    );
  }
  if (!view) {
    return (
      <AdminPage title="Supplier panels" breadcrumb={customersCrumb({ label: 'Supplier panels' })}>
        <Spinner />
      </AdminPage>
    );
  }

  return (
    <AdminPage
      title="Supplier panels"
      breadcrumb={customersCrumb({ label: 'Supplier panels' })}
      intro="The suppliers approved for each category. Only they are asked to quote, and each approval runs out unless it is renewed."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      {view.renewalLeadDays === null && (
        <Alert tone="warning" title="Not stated in source">
          sel.panels.renewalleaddays has no default, so nobody is warned before an approval ends until it is set.
        </Alert>
      )}

      <Panel title="Panels" bodyClass={(view.memberships ?? []).length === 0 ? '' : 'p-0'}>
        {(view.memberships ?? []).length === 0
          ? <p className="text-[13px] text-nop-muted">No supplier is on a panel yet.</p>
          : (
            <Grid
              columns={[
                { key: 'categoryName', header: 'Category', render: (m) => m.categoryName ?? `category ${m.categoryId}` },
                { key: 'vendorName', header: 'Supplier', render: (m) => m.vendorName ?? `seller ${m.vendorId}` },
                { key: 'validTo', header: 'Runs to', render: (m) => day(m.validTo) },
                {
                  key: 'status',
                  header: 'State',
                  render: (m) => (
                    <Badge tone={m.status === 'Approved' ? 'green' : m.status === 'RenewalDue' ? 'amber' : 'slate'}>
                      {m.status}
                    </Badge>
                  ),
                },
                { key: 'approvedBy', header: 'By', render: (m) => m.approvedBy ?? '-' },
                {
                  key: 'act',
                  header: '',
                  align: 'right',
                  render: (m) => (['Approved', 'RenewalDue'].includes(m.status)
                    ? (
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={() => act(`/sellers/admin/panels/${m.id}/remove`, { reason: 'taken off the panel' }, 'Taken off.')}
                      >
                        Take off
                      </Button>
                    )
                    : null),
                },
              ]}
              rows={view.memberships}
              rowKey={(m) => m.id}
            />
          )}
        <div className="mt-3">
          <Button onClick={() => act('/sellers/admin/panels/run-task', {}, (res) => `${res.renewalDue.length} approval(s) are due for renewal and ${res.expired.length} have run out.`)}>
            Run the renewal check
          </Button>
        </div>
      </Panel>

      <Panel title="Approve a supplier for a category">
        <Field label="Supplier" required>
          <Select value={form.vendorId} onChange={(e) => setForm({ ...form, vendorId: e.target.value })}>
            <option value="">choose a seller</option>
            {sellers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
        </Field>
        <Field label="Category" required>
          <Select value={form.categoryId} onChange={(e) => setForm({ ...form, categoryId: e.target.value })}>
            <option value="">choose a category</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        <Field label="Runs to" required>
          <Input type="date" value={form.validTo} onChange={(e) => setForm({ ...form, validTo: e.target.value })} />
        </Field>
        <Button
          variant="brand"
          onClick={() => act('/sellers/admin/panels', {
            vendorId: Number(form.vendorId),
            categoryId: Number(form.categoryId),
            validTo: form.validTo ? new Date(form.validTo).toISOString() : null,
          }, 'On the panel.')}
        >
          Approve
        </Button>
        <Citation className="mt-3">
          {view.quotingOwner}
          : the requests for quotation ask this list who may be invited, so an approval that has run out invites nobody.
        </Citation>
      </Panel>
    </AdminPage>
  );
}

/** SEL-015: bringing many participants on at once, and the result of every row. */
export function AdminParticipantImport() {
  const [view, setView] = useState(null);
  const [denied, setDenied] = useState(null);
  const [notice, setNotice] = useState(null);
  const [text, setText] = useState('kind,email,phone,firstName,lastName,businessName\n');
  const [open, setOpen] = useState(null);

  const load = useCallback(() => {
    api.get('/sellers/admin/imports')
      .then((d) => { setView(d); setDenied(null); })
      .catch((err) => setDenied(err.message ?? 'Access denied'));
  }, []);
  useEffect(load, [load]);

  const act = async (path, body, success) => {
    const res = await api.post(path, body ?? {}).catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: typeof success === 'function' ? success(res) : success }
      : { tone: 'warning', text: res.message ?? 'That could not be done.' });
    load();
  };

  const resend = async (id) => act(
    `/sellers/admin/invitations/${id}/resend`, {}, 'Sent again.',
  );

  const run = async () => {
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) { setNotice({ tone: 'warning', text: 'Add at least one row under the header.' }); return; }
    const header = lines[0].split(',').map((h) => h.trim());
    const rows = lines.slice(1).map((line) => {
      const values = line.split(',').map((v) => v.trim());
      return Object.fromEntries(header.map((key, index) => [key, values[index] ?? '']));
    });
    const res = await api.post('/sellers/admin/imports', { fileName: 'pasted.csv', rows })
      .catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'warning', text: res.message ?? 'The import did not run.' }); return; }
    setNotice({
      tone: 'success',
      text: `${res.created} created, ${res.duplicates} duplicate(s), ${res.errors} error(s). Every row keeps its result.`,
    });
    setOpen(res.import.id);
    load();
  };

  if (denied) {
    return (
      <AdminPage title="Participant import" breadcrumb={customersCrumb({ label: 'Participant import' })}>
        <Alert tone="error" title="Access denied">{denied}</Alert>
      </AdminPage>
    );
  }
  if (!view) {
    return (
      <AdminPage title="Participant import" breadcrumb={customersCrumb({ label: 'Participant import' })}>
        <Spinner />
      </AdminPage>
    );
  }

  const chosen = (view.imports ?? []).find((i) => Number(i.id) === Number(open)) ?? null;

  return (
    <AdminPage
      title="Participant import"
      breadcrumb={customersCrumb({ label: 'Participant import' })}
      intro="Upload a list of customers or sellers and invite them with their details already filled in. Every row is checked and keeps its result."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="The template">
        <KeyValue rows={[
          ['Columns', (view.template?.columns ?? []).join(', ')],
          ['Required', (view.template?.required ?? []).join(', ')],
          ['Kinds', (view.template?.participantKinds ?? []).join(', ')],
          ['An invitation runs out after', view.expiryDays === null
            ? 'not stated in source: with no value an invitation does not run out'
            : `${view.expiryDays} day(s)`],
        ]}
        />
      </Panel>

      <Panel title="Paste the rows">
        <Field label="The file, as text" hint="The first line is the header; one participant per line.">
          <Textarea rows={6} value={text} onChange={(e) => setText(e.target.value)} />
        </Field>
        <Button variant="brand" onClick={run}>Run the import</Button>
      </Panel>

      <Panel title="Imports" bodyClass={(view.imports ?? []).length === 0 ? '' : 'p-0'}>
        {(view.imports ?? []).length === 0
          ? <p className="text-[13px] text-nop-muted">Nothing has been imported yet.</p>
          : (
            <Grid
              columns={[
                { key: 'fileName', header: 'File' },
                { key: 'rows', header: 'Rows' },
                { key: 'created', header: 'Created' },
                { key: 'duplicates', header: 'Duplicates' },
                { key: 'errors', header: 'Errors' },
                { key: 'createdOnUtc', header: 'When', render: (i) => day(i.createdOnUtc) },
                {
                  key: 'open',
                  header: '',
                  align: 'right',
                  render: (i) => <Button size="sm" onClick={() => setOpen(i.id)}>Open</Button>,
                },
              ]}
              rows={view.imports}
              rowKey={(i) => i.id}
            />
          )}
      </Panel>

      {chosen && (
        <Panel title={`Every row of ${chosen.fileName}`} bodyClass="p-0">
          <Grid
            columns={[
              { key: 'rowNumber', header: 'Row' },
              {
                key: 'status',
                header: 'Result',
                render: (r) => (
                  <Badge tone={r.status === 'Created' ? 'green' : r.status === 'Duplicate' ? 'amber' : 'red'}>
                    {r.status}
                  </Badge>
                ),
              },
              { key: 'email', header: 'E-mail', render: (r) => r.values?.email ?? '-' },
              { key: 'phone', header: 'Phone', render: (r) => r.values?.phone ?? '-' },
              { key: 'message', header: 'Why', render: (r) => r.message ?? '-' },
            ]}
            rows={chosen.rowResults ?? []}
            rowKey={(r) => `${chosen.id}-${r.rowNumber}`}
          />
          <p className="text-[12.5px] text-nop-muted p-3">
            The result of this import can be downloaded as a spreadsheet, corrected and run again.
          </p>
        </Panel>
      )}

      <Panel title="Invitations" bodyClass={(view.invitations ?? []).length === 0 ? '' : 'p-0'}>
        {(view.invitations ?? []).length === 0
          ? <p className="text-[13px] text-nop-muted">No invitation is outstanding.</p>
          : (
            <Grid
              columns={[
                { key: 'email', header: 'Who' },
                { key: 'kind', header: 'As' },
                { key: 'businessName', header: 'Business', render: (i) => i.businessName ?? '-' },
                {
                  key: 'status',
                  header: 'State',
                  render: (i) => (
                    <Badge tone={i.status === 'Accepted' ? 'green' : i.status === 'Pending' ? 'amber' : 'slate'}>
                      {i.status}
                    </Badge>
                  ),
                },
                { key: 'expiresOnUtc', header: 'Runs out', render: (i) => (i.expiresOnUtc ? day(i.expiresOnUtc) : 'no end') },
                {
                  key: 'act',
                  header: '',
                  align: 'right',
                  render: (i) => (i.status === 'Accepted' ? null : (
                    <Button
                      size="sm"
                      onClick={() => resend(i.id)}
                    >
                      Send it again
                    </Button>
                  )),
                },
              ]}
              rows={view.invitations}
              rowKey={(i) => i.id}
            />
          )}
        <div className="mt-3">
          <Button onClick={async () => {
            const res = await api.post('/sellers/admin/imports/run-expiry-task', {}).catch(() => ({ expired: [] }));
            setNotice({ tone: 'info', text: `${(res.expired ?? []).length} invitation(s) have run out and can be sent again.` });
            load();
          }}
          >
            Check what has run out
          </Button>
        </div>
      </Panel>
    </AdminPage>
  );
}
