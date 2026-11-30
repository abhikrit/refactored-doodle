// Seller portal - the money (PRD-SEL section 11.1): statements (SEL-017) and the commission
// invoices a seller pays where buyers paid them directly (SEL-025).

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import {
  Alert, Badge, Button, Field, Grid, Input, KeyValue, Panel, Spinner,
} from '../../ui/nop/kit.jsx';
import { AccountLayout } from './account.jsx';
import { SellerPortalNav } from './seller-verification.jsx';

const day = (value) => (value ? new Date(value).toLocaleDateString('en-GB') : '-');
const amount = (value) => Number(value ?? 0).toFixed(2);

const batchTone = (status) => ({
  Paid: 'green', Calculated: 'amber', PayoutSent: 'amber', CarriedForward: 'slate', Failed: 'red',
}[status] ?? 'slate');

/** SEL-017: what the seller has been paid, and the statement for a month. */
export function AccountSellerStatements() {
  const [view, setView] = useState(null);
  const [statement, setStatement] = useState(null);
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    api.get('/sellers/my-settlements').then(setView).catch((err) => setView({ ok: false, message: err.message }));
  }, []);
  useEffect(load, [load]);

  const open = async () => {
    const res = await api.get(`/sellers/my-statement/${month}`).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'warning', text: res.message ?? 'That statement could not be opened.' }); return; }
    setNotice(null);
    setStatement(res);
  };

  if (!view) return <AccountLayout title="Your money"><Spinner /></AccountLayout>;
  if (view.ok !== true) {
    return (
      <AccountLayout title="Your money">
        <SellerPortalNav here="/account/seller/statements" />
        <Alert tone="info">{view.message ?? 'This page is for sellers.'}</Alert>
      </AccountLayout>
    );
  }

  return (
    <AccountLayout title="Your money">
      <SellerPortalNav here="/account/seller/statements" />
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      {view.hold?.label && <Alert tone="info">{view.hold.label}</Alert>}

      <Panel title="What we have paid you" bodyClass={(view.batches ?? []).length === 0 ? '' : 'p-0'}>
        {(view.batches ?? []).length === 0
          ? <p className="text-[13px] text-nop-muted">Nothing has been worked out yet. Your first settlement comes at the end of your cycle.</p>
          : (
            <Grid
              columns={[
                { key: 'periodTo', header: 'Up to', render: (b) => day(b.periodTo) },
                { key: 'net', header: 'Amount', render: (b) => amount(b.net) },
                { key: 'status', header: 'State', render: (b) => <Badge tone={batchTone(b.status)}>{b.status}</Badge> },
                {
                  key: 'paid',
                  header: 'Paid to',
                  render: (b) => (b.payouts ?? [])
                    .map((p) => p.accountSnapshot?.accountIdentifier)
                    .filter(Boolean)
                    .join(', ') || '-',
                },
                {
                  key: 'reference',
                  header: 'Reference',
                  render: (b) => (b.payouts ?? []).map((p) => p.providerReference ?? p.reason).filter(Boolean).join(', ') || '-',
                },
              ]}
              rows={view.batches}
              rowKey={(b) => b.id}
            />
          )}
      </Panel>

      <Panel title="Your monthly statement">
        <Field label="Month" hint="For example 2026-11.">
          <Input value={month} onChange={(e) => setMonth(e.target.value)} />
        </Field>
        <Button variant="brand" onClick={open}>Open it</Button>
        {statement && (
          <>
            <KeyValue
              className="mt-4"
              rows={[
                ['You earned', amount(statement.totals.earned)],
                ['Our commission', amount(statement.totals.commission)],
                ['Tax on the commission', amount(statement.totals.commissionTax)],
                ['Fees', amount(statement.totals.fees)],
                ['Refunds', amount(statement.totals.refunds)],
                ['Penalties', amount(statement.totals.penalties)],
                ['Repayments to your lender', amount(statement.totals.repaymentDeductions)],
                ['Other charges', amount(statement.totals.otherCharges)],
                ['Paid out to you', amount(statement.totals.paidOut)],
                ['Closing balance', amount(statement.totals.closingBalance)],
              ]}
            />
            {statement.rows.length > 0 && (
              <div className="mt-3">
                <Grid
                  dense
                  columns={[
                    { key: 'kind', header: 'Line' },
                    { key: 'orderNumber', header: 'Order', render: (r) => r.orderNumber ?? '-' },
                    { key: 'earned', header: 'Earned', render: (r) => amount(r.earned) },
                    { key: 'commission', header: 'Commission', render: (r) => amount(r.commission) },
                    { key: 'commissionTax', header: 'Tax', render: (r) => amount(r.commissionTax) },
                    { key: 'fees', header: 'Fees', render: (r) => amount(r.fees) },
                    { key: 'refunds', header: 'Refunds', render: (r) => amount(r.refunds) },
                    { key: 'penalties', header: 'Penalties', render: (r) => amount(r.penalties) },
                    {
                      key: 'repaymentDeduction',
                      header: 'Repayment',
                      render: (r) => (r.repaymentDeduction
                        ? `${amount(r.repaymentDeduction)}${r.lenderReference ? ` (${r.lenderReference})` : ''}`
                        : '-'),
                    },
                    { key: 'batchId', header: 'Batch' },
                    { key: 'payoutReference', header: 'Payout', render: (r) => r.payoutReference ?? '-' },
                  ]}
                  rows={statement.rows}
                  rowKey={(r, i) => `${r.batchId}-${r.kind}-${i}`}
                />
              </div>
            )}
            <p className="text-[12px] text-nop-muted mt-3">
              {statement.pdf?.rendered
                ? 'A PDF of this statement is ready to download.'
                : `A spreadsheet of this statement is ready to download. ${statement.pdf?.note ?? ''}`}
            </p>
          </>
        )}
      </Panel>
    </AccountLayout>
  );
}

/** SEL-025: what the seller owes us for commission on the orders buyers paid them directly. */
export function AccountSellerCommissionInvoices() {
  const [view, setView] = useState(null);

  const load = useCallback(() => {
    api.get('/sellers/my-commission-invoices')
      .then(setView)
      .catch((err) => setView({ ok: false, message: err.message }));
  }, []);
  useEffect(load, [load]);

  if (!view) return <AccountLayout title="Commission invoices"><Spinner /></AccountLayout>;
  if (view.ok !== true) {
    return (
      <AccountLayout title="Commission invoices">
        <SellerPortalNav here="/account/seller/commission-invoices" />
        <Alert tone="info">{view.message ?? 'This page is for sellers.'}</Alert>
      </AccountLayout>
    );
  }

  const overdue = (view.invoices ?? []).filter((i) => i.status === 'Overdue');

  return (
    <AccountLayout title="Commission invoices">
      <SellerPortalNav here="/account/seller/commission-invoices" />
      {view.hold?.label && <Alert tone="info">{view.hold.label}</Alert>}
      {overdue.length > 0 && (
        <Alert tone="warning" title="An invoice is overdue">
          Please pay it so that your listings are not held back.
        </Alert>
      )}

      <Panel title="Your invoices" bodyClass={(view.invoices ?? []).length === 0 ? '' : 'p-0'}>
        {(view.invoices ?? []).length === 0
          ? (
            <p className="text-[13px] text-nop-muted">
              You have no commission invoice. We invoice commission only on the orders your buyers paid you directly.
            </p>
          )
          : (
            <Grid
              columns={[
                { key: 'reference', header: 'Invoice', render: (i) => i.reference ?? `COMM-${i.id}` },
                { key: 'period', header: 'Period' },
                { key: 'commission', header: 'Commission', render: (i) => amount(i.commission) },
                { key: 'tax', header: 'Tax', render: (i) => amount(i.tax) },
                { key: 'total', header: 'Total', render: (i) => amount(i.total) },
                { key: 'openAmount', header: 'Still to pay', render: (i) => amount(i.openAmount) },
                { key: 'dueDate', header: 'Due', render: (i) => (i.dueDate ? day(i.dueDate) : '-') },
                {
                  key: 'status',
                  header: 'State',
                  render: (i) => (
                    <Badge tone={i.status === 'Paid' ? 'green' : i.status === 'Overdue' ? 'red' : 'amber'}>
                      {i.status}
                    </Badge>
                  ),
                },
                {
                  key: 'download',
                  header: '',
                  align: 'right',
                  render: (i) => (i.downloadId ? <Badge tone="slate">ready to download</Badge> : null),
                },
              ]}
              rows={view.invoices}
              rowKey={(i) => i.id}
            />
          )}
      </Panel>

      {(view.accruals ?? []).length > 0 && (
        <Panel title="Not yet invoiced" bodyClass="p-0">
          <Grid
            columns={[
              { key: 'orderNumber', header: 'Order' },
              { key: 'commission', header: 'Commission', render: (a) => amount(a.commission) },
              { key: 'fees', header: 'Fees', render: (a) => amount(a.fees) },
              { key: 'commissionTax', header: 'Tax', render: (a) => amount(a.commissionTax) },
              { key: 'placedOnUtc', header: 'Order placed', render: (a) => day(a.placedOnUtc) },
            ]}
            rows={view.accruals}
            rowKey={(a) => a.id}
          />
        </Panel>
      )}
    </AccountLayout>
  );
}
