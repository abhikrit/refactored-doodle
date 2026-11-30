// nopCommerce administration - the money of the marketplace (PRD-SEL section 11.1):
//
//   Commission and fee rules with versions   SEL-016
//   Settlement batches, payouts, statements  SEL-017
//   Commission invoices                      SEL-025

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, Citation, Field, Grid, Input, KeyValue, Panel, Select,
  Spinner, StatTile,
} from '../../ui/nop/kit.jsx';

const configurationCrumb = (...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: 'Configuration' }, ...items]} />
);
const salesCrumb = (...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: 'Sales' }, ...items]} />
);

const moment = (value) => (value ? new Date(value).toLocaleString('en-GB') : '-');
const day = (value) => (value ? new Date(value).toLocaleDateString('en-GB') : '-');
const amount = (value) => Number(value ?? 0).toFixed(2);

const batchTone = (status) => ({
  Paid: 'green',
  Calculated: 'amber',
  PayoutSent: 'amber',
  CarriedForward: 'slate',
  Failed: 'red',
  Open: 'slate',
}[status] ?? 'slate');

const invoiceTone = (status) => ({
  Paid: 'green',
  FiscalAccepted: 'green',
  Issued: 'amber',
  PartlyPaid: 'amber',
  Overdue: 'red',
}[status] ?? 'slate');

/** SEL-016: what the marketplace earns, and from when. */
export function AdminCommissionRules() {
  const [view, setView] = useState(null);
  const [denied, setDenied] = useState(null);
  const [notice, setNotice] = useState(null);
  const [sellers, setSellers] = useState([]);
  const [categories, setCategories] = useState([]);
  const [tiers, setTiers] = useState([]);
  const [form, setForm] = useState({
    name: '', scopeKind: 'default', scopeValue: '', commissionRate: '', logisticsFee: '', effectiveFromUtc: '',
  });
  const [fee, setFee] = useState({ name: '', event: 'ListingPublished', amount: '' });

  const load = useCallback(() => {
    api.get('/sellers/admin/commission')
      .then((d) => { setView(d); setDenied(null); })
      .catch((err) => setDenied(err.message ?? 'Access denied'));
    api.get('/sellers').then(setSellers).catch(() => setSellers([]));
    api.get('/catalogue/categories').then(setCategories).catch(() => setCategories([]));
    api.get('/sellers/admin/tiers').then(setTiers).catch(() => setTiers([]));
  }, []);
  useEffect(load, [load]);

  const save = async () => {
    const scope = {};
    if (form.scopeKind === 'vendorId' && form.scopeValue) scope.vendorId = Number(form.scopeValue);
    if (form.scopeKind === 'tierId' && form.scopeValue) scope.tierId = Number(form.scopeValue);
    if (form.scopeKind === 'categoryId' && form.scopeValue) scope.categoryId = Number(form.scopeValue);
    if (form.scopeKind === 'logisticsServiceCode' && form.scopeValue) {
      scope.logisticsServiceCode = form.scopeValue;
    }
    const res = await api.post('/sellers/admin/commission/rules', {
      name: form.name || 'commission rule',
      scope,
      commissionRate: form.commissionRate === '' ? null : Number(form.commissionRate) / 100,
      logisticsFee: form.logisticsFee === '' ? null : Number(form.logisticsFee),
      effectiveFromUtc: form.effectiveFromUtc ? new Date(form.effectiveFromUtc).toISOString() : null,
      isDefault: form.scopeKind === 'default',
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'warning', text: res.message ?? 'The rule was not saved.' }); return; }
    setNotice({ tone: 'success', text: `Saved as version ${res.version.version}. ${res.note}` });
    setForm({
      name: '', scopeKind: 'default', scopeValue: '', commissionRate: '', logisticsFee: '', effectiveFromUtc: '',
    });
    load();
  };

  const saveFee = async () => {
    const res = await api.post('/sellers/admin/commission/fee-rules', {
      name: fee.name, event: fee.event, amount: fee.amount === '' ? null : Number(fee.amount),
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'warning', text: res.message ?? 'The fee was not saved.' }); return; }
    setNotice({ tone: 'success', text: 'Saved. It is charged when its event happens and deducted in the next settlement.' });
    setFee({ name: '', event: 'ListingPublished', amount: '' });
    load();
  };

  const runFeeTask = async () => {
    const res = await api.post('/sellers/admin/commission/run-fee-task', {}).catch(() => ({ charges: [] }));
    setNotice({
      tone: 'info',
      text: `${(res.charges ?? []).length} fee charge(s) were recorded for the next settlement.`,
    });
    load();
  };

  if (denied) {
    return (
      <AdminPage title="Commission and fees" breadcrumb={configurationCrumb({ label: 'Commission and fees' })}>
        <Alert tone="error" title="Access denied">{denied}</Alert>
      </AdminPage>
    );
  }
  if (!view) {
    return (
      <AdminPage title="Commission and fees" breadcrumb={configurationCrumb({ label: 'Commission and fees' })}>
        <Spinner />
      </AdminPage>
    );
  }

  const scopeText = (rule) => {
    if (rule.isDefault) return 'every line with no better match';
    const scope = rule.scope ?? {};
    if (scope.vendorId) return sellers.find((s) => Number(s.id) === Number(scope.vendorId))?.name ?? `seller ${scope.vendorId}`;
    if (scope.tierId) return `tier: ${tiers.find((t) => Number(t.id) === Number(scope.tierId))?.name ?? scope.tierId}`;
    if (scope.categoryId) return `category: ${categories.find((c) => Number(c.id) === Number(scope.categoryId))?.name ?? scope.categoryId}`;
    if (scope.logisticsServiceCode) return `delivery service: ${scope.logisticsServiceCode}`;
    if (scope.sellerTypeId) return `seller type ${scope.sellerTypeId}`;
    return 'every line';
  };

  return (
    <AdminPage
      title="Commission and fees"
      breadcrumb={configurationCrumb({ label: 'Commission and fees' })}
      intro="What the marketplace earns on each line, and the fees sellers pay. A rule applies from its date; the most specific rule wins and an order keeps the version that applied when it was placed."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="How a line is matched">
        <KeyValue rows={[
          ['In this order', (view.precedence ?? []).join(' → ')],
          ['Tax on the commission', view.taxOnCommission?.rule
            ? `${view.taxOnCommission.rule.percentage}% (${view.taxOnCommission.owner})`
            : `not stated yet; the rate belongs to ${view.taxOnCommission?.owner ?? 'the payments module'}`],
        ]}
        />
      </Panel>

      <Panel title="Rules" bodyClass="p-0">
        {(view.rules ?? []).length === 0
          ? <p className="p-4 text-[13px] text-nop-muted">No rule is written yet, so no line can be split: finance staff see an exception instead.</p>
          : (
            <Grid
              columns={[
                { key: 'name', header: 'Rule' },
                { key: 'scope', header: 'Applies to', render: scopeText },
                {
                  key: 'commission',
                  header: 'Commission',
                  render: (r) => (r.inForce?.commissionRate === null || r.inForce?.commissionRate === undefined
                    ? '-'
                    : `${(Number(r.inForce.commissionRate) * 100).toFixed(2)}%`),
                },
                {
                  key: 'fee',
                  header: 'Delivery fee',
                  render: (r) => (r.inForce?.logisticsFee === null || r.inForce?.logisticsFee === undefined
                    ? '-' : amount(r.inForce.logisticsFee)),
                },
                { key: 'version', header: 'Version', render: (r) => (r.inForce ? `v${r.inForce.version}` : 'none in force') },
                { key: 'from', header: 'From', render: (r) => day(r.inForce?.effectiveFromUtc) },
                { key: 'versions', header: 'History', render: (r) => `${r.versions.length} version(s)` },
              ]}
              rows={view.rules}
              rowKey={(r) => r.id}
            />
          )}
      </Panel>

      <Panel title="Write a rule">
        <Field label="Name">
          <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </Field>
        <Field label="Applies to" required>
          <Select
            value={form.scopeKind}
            onChange={(e) => setForm({ ...form, scopeKind: e.target.value, scopeValue: '' })}
          >
            <option value="default">everything (the default rule)</option>
            <option value="vendorId">one seller</option>
            <option value="tierId">a tier</option>
            <option value="categoryId">a category</option>
            <option value="logisticsServiceCode">a delivery service</option>
          </Select>
        </Field>
        {form.scopeKind !== 'default' && (
          <Field label="Which one" required>
            {form.scopeKind === 'logisticsServiceCode'
              ? <Input value={form.scopeValue} onChange={(e) => setForm({ ...form, scopeValue: e.target.value })} />
              : (
                <Select value={form.scopeValue} onChange={(e) => setForm({ ...form, scopeValue: e.target.value })}>
                  <option value="">choose</option>
                  {(form.scopeKind === 'vendorId' ? sellers
                    : form.scopeKind === 'tierId' ? tiers : categories)
                    .map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </Select>
              )}
          </Field>
        )}
        <Field label="Commission (%)" hint="Left empty, this rule sets no commission.">
          <Input
            type="number"
            step="0.01"
            value={form.commissionRate}
            onChange={(e) => setForm({ ...form, commissionRate: e.target.value })}
          />
        </Field>
        <Field label="Delivery fee" hint="A fixed amount for the delivery service.">
          <Input
            type="number"
            step="0.01"
            value={form.logisticsFee}
            onChange={(e) => setForm({ ...form, logisticsFee: e.target.value })}
          />
        </Field>
        <Field label="From" hint="Left empty, it applies from now. A future date leaves the current version in force.">
          <Input
            type="datetime-local"
            value={form.effectiveFromUtc}
            onChange={(e) => setForm({ ...form, effectiveFromUtc: e.target.value })}
          />
        </Field>
        <Button variant="brand" onClick={save}>Save the rule</Button>
        <Citation className="mt-3">
          Saving a rule needs no release: it is a new version with its own date. An order that was already placed keeps
          the version that applied then, so what a seller was told is what they are paid.
        </Citation>
      </Panel>

      <Panel title="Fees" bodyClass={(view.feeRules ?? []).length === 0 ? '' : 'p-0'}>
        {(view.feeRules ?? []).length === 0
          ? <p className="text-[13px] text-nop-muted">No fee of its own is configured.</p>
          : (
            <Grid
              columns={[
                { key: 'name', header: 'Fee' },
                { key: 'event', header: 'Charged when' },
                { key: 'amount', header: 'Amount', render: (f) => amount(f.amount) },
              ]}
              rows={view.feeRules}
              rowKey={(f) => f.id}
            />
          )}
        <div className="mt-3 grid gap-3 md:grid-cols-3">
          <Field label="Fee name">
            <Input value={fee.name} onChange={(e) => setFee({ ...fee, name: e.target.value })} />
          </Field>
          <Field label="Charged when">
            <Select value={fee.event} onChange={(e) => setFee({ ...fee, event: e.target.value })}>
              {(view.feeEvents ?? ['ListingPublished']).map((e) => <option key={e} value={e}>{e}</option>)}
            </Select>
          </Field>
          <Field label="Amount">
            <Input type="number" step="0.01" value={fee.amount} onChange={(e) => setFee({ ...fee, amount: e.target.value })} />
          </Field>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={saveFee}>Add the fee</Button>
          <Button onClick={runFeeTask}>Record the fees waiting</Button>
        </div>
      </Panel>

      <Panel title="Fees waiting for the next settlement" bodyClass={(view.charges ?? []).length === 0 ? '' : 'p-0'}>
        {(view.charges ?? []).length === 0
          ? <p className="text-[13px] text-nop-muted">Nothing is waiting.</p>
          : (
            <Grid
              columns={[
                { key: 'vendorId', header: 'Seller', render: (c) => sellers.find((s) => Number(s.id) === Number(c.vendorId))?.name ?? `seller ${c.vendorId}` },
                { key: 'name', header: 'Fee' },
                { key: 'amount', header: 'Amount', render: (c) => amount(c.amount) },
                { key: 'reference', header: 'For' },
                {
                  key: 'settlementBatchId',
                  header: 'Settled in',
                  render: (c) => (c.settlementBatchId ? `batch ${c.settlementBatchId}` : 'the next batch'),
                },
              ]}
              rows={view.charges}
              rowKey={(c) => c.id}
            />
          )}
      </Panel>
    </AdminPage>
  );
}

/** SEL-017: what each seller is owed, and the payouts. */
export function AdminSettlements() {
  const [view, setView] = useState(null);
  const [denied, setDenied] = useState(null);
  const [notice, setNotice] = useState(null);
  const [sellers, setSellers] = useState([]);
  const [cycle, setCycle] = useState({ vendorId: '', frequency: 'Weekly', holdDays: '' });
  const [open, setOpen] = useState(null);

  const load = useCallback(() => {
    api.get('/sellers/admin/settlements')
      .then((d) => { setView(d); setDenied(null); })
      .catch((err) => setDenied(err.message ?? 'Access denied'));
    api.get('/sellers').then(setSellers).catch(() => setSellers([]));
  }, []);
  useEffect(load, [load]);

  const saveCycle = async () => {
    const res = await api.post('/sellers/admin/settlements/cycles', {
      vendorId: cycle.vendorId ? Number(cycle.vendorId) : null,
      frequency: cycle.frequency,
      holdDays: cycle.holdDays === '' ? null : Number(cycle.holdDays),
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'warning', text: res.message ?? 'The cycle was not saved.' }); return; }
    setNotice({
      tone: 'success',
      text: `Saved; it applies from ${res.appliesFrom}.${res.note ? ` ${res.note}` : ''}`,
    });
    setCycle({ vendorId: '', frequency: 'Weekly', holdDays: '' });
    load();
  };

  const act = async (path, body, success) => {
    const res = await api.post(path, body ?? {}).catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: typeof success === 'function' ? success(res) : success }
      : {
        tone: 'warning',
        text: res.messageKey === 'Sel.NoVerifiedPayoutAccount'
          ? `${res.message} The seller has been told.`
          : res.message ?? 'That could not be done.',
      });
    load();
  };

  if (denied) {
    return (
      <AdminPage title="Seller settlements" breadcrumb={salesCrumb({ label: 'Seller settlements' })}>
        <Alert tone="error" title="Access denied">{denied}</Alert>
      </AdminPage>
    );
  }
  if (!view) {
    return (
      <AdminPage title="Seller settlements" breadcrumb={salesCrumb({ label: 'Seller settlements' })}>
        <Spinner />
      </AdminPage>
    );
  }

  const batch = (view.batches ?? []).find((b) => Number(b.id) === Number(open)) ?? null;
  const due = (view.batches ?? []).filter((b) => b.status === 'Calculated');

  return (
    <AdminPage
      title="Seller settlements"
      breadcrumb={salesCrumb({ label: 'Seller settlements' })}
      intro="What each seller is owed from the payments we took, less what they owe us, and the payouts that follow."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      {view.hold?.label && <Alert tone="info">{view.hold.label}</Alert>}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label="Batches" value={(view.batches ?? []).length} tone="blue" />
        <StatTile label="Waiting for release" value={due.length} tone="amber" />
        <StatTile
          label="Paid"
          value={(view.batches ?? []).filter((b) => b.status === 'Paid').length}
          tone="green"
        />
        <StatTile label="Charges on sellers" value={(view.charges ?? []).length} tone="slate" />
      </div>

      <Panel title="Batches" bodyClass="p-0">
        {(view.batches ?? []).length === 0
          ? <p className="p-4 text-[13px] text-nop-muted">No batch has been calculated yet.</p>
          : (
            <Grid
              columns={[
                { key: 'vendorName', header: 'Seller', render: (b) => b.vendorName ?? `seller ${b.vendorId}` },
                { key: 'periodTo', header: 'Period to', render: (b) => day(b.periodTo) },
                { key: 'frequency', header: 'Cycle' },
                { key: 'net', header: 'Net', render: (b) => amount(b.net) },
                { key: 'status', header: 'State', render: (b) => <Badge tone={batchTone(b.status)}>{b.status}</Badge> },
                { key: 'releasedBy', header: 'Released by', render: (b) => b.releasedBy ?? '-' },
                {
                  key: 'act',
                  header: '',
                  align: 'right',
                  render: (b) => (
                    <div className="flex flex-wrap gap-1.5 justify-end">
                      <Button size="sm" onClick={() => setOpen(b.id)}>Open</Button>
                      {['Calculated', 'Failed'].includes(b.status) && (
                        <Button
                          size="sm"
                          variant="brand"
                          onClick={() => act(
                            `/sellers/admin/settlements/${b.id}/release`,
                            {},
                            (res) => `Sent to the provider (attempt ${res.attempt}); the batch is ${res.batch.status}.`,
                          )}
                        >
                          Release
                        </Button>
                      )}
                    </div>
                  ),
                },
              ]}
              rows={view.batches}
              rowKey={(b) => b.id}
            />
          )}
      </Panel>

      {batch && (
        <Panel title={`Batch ${batch.id}: ${batch.vendorName ?? ''}`} subtitle={batch.status}>
          <KeyValue rows={[
            ['Period', `${day(batch.periodFrom)} to ${day(batch.periodTo)}`],
            ['Net', amount(batch.net)],
            ['Cycle', `${batch.frequency} (${batch.cycleMatchedOn})`],
            ['Released', batch.releasedOnUtc ? `${moment(batch.releasedOnUtc)} by ${batch.releasedBy}` : 'not yet'],
            batch.failureReason ? ['Why it failed', batch.failureReason] : null,
          ]}
          />
          <div className="mt-3">
            <h3 className="text-[13px] font-semibold mb-1.5">What is in it</h3>
            <Grid
              dense
              columns={[
                { key: 'kind', header: 'Line' },
                { key: 'orderNumber', header: 'Order', render: (l) => l.orderNumber ?? '-' },
                { key: 'amount', header: 'Amount', render: (l) => amount(l.amount) },
                {
                  key: 'reference',
                  header: 'Reference',
                  render: (l) => l.lenderReference ?? l.orderReference ?? l.returnReference
                    ?? l.ruleReference ?? l.reference ?? l.note ?? '-',
                },
              ]}
              rows={batch.lines ?? []}
              rowKey={(l) => l.id ?? `${l.kind}-${l.splitId ?? l.chargeId ?? l.feeChargeId ?? Math.random()}`}
            />
          </div>
          {(batch.payouts ?? []).length > 0 && (
            <div className="mt-4">
              <h3 className="text-[13px] font-semibold mb-1.5">Payouts</h3>
              <Grid
                dense
                columns={[
                  { key: 'attempt', header: 'Attempt' },
                  { key: 'amount', header: 'Amount', render: (p) => amount(p.amount) },
                  { key: 'systemName', header: 'Through', render: (p) => p.systemName ?? 'no adapter' },
                  {
                    key: 'account',
                    header: 'To the account',
                    render: (p) => p.accountSnapshot?.accountIdentifier ?? '-',
                  },
                  { key: 'idempotencyKey', header: 'Idempotency key' },
                  { key: 'status', header: 'Result', render: (p) => <Badge tone={p.status === 'Succeeded' ? 'green' : 'red'}>{p.status}</Badge> },
                  { key: 'providerReference', header: 'Provider reference', render: (p) => p.providerReference ?? p.reason ?? '-' },
                ]}
                rows={batch.payouts}
                rowKey={(p) => p.id}
              />
            </div>
          )}
          <Citation className="mt-3">
            A payout goes only to the verified account the seller has asked us to pay, as it stood when the batch was
            released, and each attempt carries its own key so the same money is never sent twice.
          </Citation>
        </Panel>
      )}

      <Panel title="Cycles">
        {(view.cycles ?? []).length > 0 && (
          <div className="mb-3">
            <Grid
              dense
              columns={[
                {
                  key: 'vendorId',
                  header: 'For',
                  render: (c) => (c.vendorId
                    ? sellers.find((s) => Number(s.id) === Number(c.vendorId))?.name ?? `seller ${c.vendorId}`
                    : `tier ${c.tierId}`),
                },
                { key: 'frequency', header: 'Closes' },
                { key: 'holdDays', header: 'Held back', render: (c) => (c.holdDays === null ? 'not stated' : `${c.holdDays} day(s)`) },
                { key: 'eligibilityEvent', header: 'Counted from', render: (c) => c.eligibilityEvent ?? 'not stated' },
              ]}
              rows={view.cycles}
              rowKey={(c) => c.id}
            />
          </div>
        )}
        <Field label="Seller" hint="A cycle may belong to a seller or to a tier.">
          <Select value={cycle.vendorId} onChange={(e) => setCycle({ ...cycle, vendorId: e.target.value })}>
            <option value="">choose a seller</option>
            {sellers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
        </Field>
        <Field label="Closes" required>
          <Select value={cycle.frequency} onChange={(e) => setCycle({ ...cycle, frequency: e.target.value })}>
            {(view.frequencies ?? ['Daily', 'Weekly']).map((f) => <option key={f} value={f}>{f}</option>)}
          </Select>
        </Field>
        <Field label="Held back (days)" hint="Left empty, nothing is held back: the source states no value.">
          <Input type="number" value={cycle.holdDays} onChange={(e) => setCycle({ ...cycle, holdDays: e.target.value })} />
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button variant="brand" onClick={saveCycle}>Save the cycle</Button>
          <Button onClick={() => act('/sellers/admin/settlements/run-task', {}, (res) => `${res.closed.length} batch(es) closed.`)}>
            Close the batches now
          </Button>
        </div>
      </Panel>
    </AdminPage>
  );
}

/** SEL-025: the commission we invoice where the buyer paid the seller directly. */
export function AdminCommissionInvoices() {
  const [view, setView] = useState(null);
  const [denied, setDenied] = useState(null);
  const [notice, setNotice] = useState(null);
  const [amounts, setAmounts] = useState({});

  const load = useCallback(() => {
    api.get('/sellers/admin/commission-invoices')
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
      <AdminPage title="Commission invoices" breadcrumb={salesCrumb({ label: 'Commission invoices' })}>
        <Alert tone="error" title="Access denied">{denied}</Alert>
      </AdminPage>
    );
  }
  if (!view) {
    return (
      <AdminPage title="Commission invoices" breadcrumb={salesCrumb({ label: 'Commission invoices' })}>
        <Spinner />
      </AdminPage>
    );
  }

  return (
    <AdminPage
      title="Commission invoices"
      breadcrumb={salesCrumb({ label: 'Commission invoices' })}
      intro="Where the buyer pays the seller directly we cannot take our commission from the payment, so each seller is invoiced for it."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      {view.hold?.label && <Alert tone="info">{view.hold.label}</Alert>}
      {(view.settings?.notStatedInSource ?? []).length > 0 && (
        <Alert tone="warning" title="Not stated in source">
          These values have no default and must be set for this client:
          {' '}
          {view.settings.notStatedInSource.join(', ')}
          .
        </Alert>
      )}

      <Panel title="What is waiting to be invoiced" bodyClass={(view.accruals ?? []).length === 0 ? '' : 'p-0'}>
        {(view.accruals ?? []).length === 0
          ? <p className="text-[13px] text-nop-muted">Nothing is waiting.</p>
          : (
            <Grid
              columns={[
                { key: 'orderNumber', header: 'Order' },
                { key: 'lineAmount', header: 'Line', render: (a) => amount(a.lineAmount) },
                { key: 'commission', header: 'Commission', render: (a) => amount(a.commission) },
                { key: 'fees', header: 'Fees', render: (a) => amount(a.fees) },
                { key: 'commissionTax', header: 'Tax', render: (a) => amount(a.commissionTax) },
                { key: 'placedOnUtc', header: 'Order placed', render: (a) => day(a.placedOnUtc) },
              ]}
              rows={view.accruals}
              rowKey={(a) => a.id}
            />
          )}
        <div className="mt-3 flex flex-wrap gap-2">
          <Button onClick={() => act('/sellers/admin/commission-invoices/run-accruals', {}, (res) => `${res.orders.length} order(s) worked through.`)}>
            Work through the paid orders
          </Button>
          <Button
            variant="brand"
            onClick={() => act('/sellers/admin/commission-invoices/run-invoicing', {}, (res) => `${res.issued.length} invoice(s) issued and posted as receivables.`)}
          >
            Close the period and invoice
          </Button>
          <Button onClick={() => act('/sellers/admin/commission-invoices/run-overdue', {}, (res) => `${res.overdue.length} invoice(s) are overdue.`)}>
            Check what is overdue
          </Button>
        </div>
      </Panel>

      <Panel title="Invoices" bodyClass={(view.invoices ?? []).length === 0 ? '' : 'p-0'}>
        {(view.invoices ?? []).length === 0
          ? <p className="text-[13px] text-nop-muted">No invoice has been issued.</p>
          : (
            <Grid
              columns={[
                { key: 'reference', header: 'Invoice', render: (i) => i.reference ?? `COMM-${i.id}` },
                { key: 'vendorName', header: 'Seller', render: (i) => i.vendorName ?? `seller ${i.vendorId}` },
                { key: 'period', header: 'Period' },
                { key: 'commission', header: 'Commission', render: (i) => amount(i.commission) },
                { key: 'tax', header: 'Tax', render: (i) => amount(i.tax) },
                { key: 'total', header: 'Total', render: (i) => amount(i.total) },
                { key: 'openAmount', header: 'Open', render: (i) => amount(i.openAmount) },
                { key: 'dueDate', header: 'Due', render: (i) => (i.dueDate ? day(i.dueDate) : 'not stated') },
                { key: 'status', header: 'State', render: (i) => <Badge tone={invoiceTone(i.status)}>{i.status}</Badge> },
                {
                  key: 'act',
                  header: '',
                  align: 'right',
                  render: (i) => (i.status === 'Paid' ? (i.fiscalNumber ?? '') : (
                    <div className="flex flex-wrap gap-1.5 justify-end">
                      <Input
                        className="w-28"
                        placeholder="amount"
                        value={amounts[i.id] ?? ''}
                        onChange={(e) => setAmounts({ ...amounts, [i.id]: e.target.value })}
                      />
                      <Button
                        size="sm"
                        onClick={() => act(
                          `/sellers/admin/commission-invoices/${i.id}/allocate`,
                          { amount: Number(amounts[i.id] ?? 0) },
                          (res) => `Allocated; the invoice is ${res.status}.${res.overdueCleared ? ' Nothing is overdue now.' : ''}`,
                        )}
                      >
                        Allocate a payment
                      </Button>
                      {i.status === 'Issued' && i.fiscalSubmissionId && (
                        <Button
                          size="sm"
                          onClick={() => act(
                            `/sellers/admin/commission-invoices/${i.id}/fiscal-accepted`,
                            { fiscalNumber: `FISCAL-${i.id}` },
                            'The authority accepted it.',
                          )}
                        >
                          Authority accepted
                        </Button>
                      )}
                    </div>
                  )),
                },
              ]}
              rows={view.invoices}
              rowKey={(i) => i.id}
            />
          )}
        <Citation className="mt-3">
          An invoice is a receivable like any other, so it appears in accounts receivable and on the seller's statement.
          Where electronic invoicing applies it is also sent to the authority. An unpaid invoice can pause a seller's
          listings, if the client asks for that.
        </Citation>
      </Panel>
    </AdminPage>
  );
}
