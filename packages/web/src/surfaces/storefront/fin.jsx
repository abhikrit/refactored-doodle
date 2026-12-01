// Storefront - the financial-services screens of PRD-FIN section 11.1:
//   Seller portal: finance offers, consent and referrals; repayment deductions; invoice discounting
//   My account:    consents (withdraw); referrals; insurance policies and claims
// DefaultClean patterns only, inside the customer-navigation layout.

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import {
  Alert, Badge, Button, Field, Grid, Input, KeyValue, Panel, Select, Spinner, Checkbox,
} from '../../ui/nop/kit.jsx';
import { AccountLayout } from './account.jsx';
import { SellerPortalNav } from './seller-verification.jsx';

const day = (v) => (v ? new Date(v).toLocaleDateString('en-GB') : '-');
const amount = (v) => Number(v ?? 0).toFixed(2);
const TONE = {
  Referred: 'slate', Submitted: 'blue', Approved: 'green', Declined: 'red', Disbursed: 'blue',
  Closed: 'slate', Offered: 'amber', Financed: 'green', Settled: 'green', Requested: 'slate',
  Issued: 'green', Failed: 'red', Cancelled: 'slate', UnderReview: 'blue', Rejected: 'red',
  Active: 'green', Suspended: 'amber', Ended: 'slate',
};
const tone = (v) => TONE[v] ?? 'slate';

/* ------------------------------------------------------ seller portal: finance (FIN-001/002) */

/** FIN-001 and FIN-002: what a partner offers a seller, the consent step, and the referrals. */
export function AccountSellerFinance() {
  const [offers, setOffers] = useState(null);
  const [referrals, setReferrals] = useState(null);
  const [step, setStep] = useState(null);
  const [agreed, setAgreed] = useState(false);
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    api.get('/finance/offers?audience=sellers').then(setOffers).catch((e) => setOffers({ ok: false, message: e.message }));
    api.get('/finance/referrals/mine').then(setReferrals).catch(() => setReferrals([]));
  }, []);
  useEffect(load, [load]);

  const open = async (partnerProductId) => {
    const res = await api.get(`/finance/consent/step?partnerProductId=${partnerProductId}`).catch((e) => ({ ok: false, message: e.message }));
    if (res.ok !== true) { setNotice({ tone: 'warning', text: res.message }); return; }
    setNotice(null);
    setAgreed(false);
    setStep({ ...res, partnerProductId });
  };
  const apply = async () => {
    const res = await api.post('/finance/apply', { partnerProductId: step.partnerProductId, agreed });
    if (res.ok !== true) { setNotice({ tone: 'warning', text: res.message }); return; }
    setNotice({ tone: 'success', text: 'Your details have gone to the partner. The partner decides, not us, and will be in touch.' });
    setStep(null);
    load();
  };

  if (!offers) return <AccountLayout title="Finance"><Spinner /></AccountLayout>;
  if (offers.ok === false) {
    return (
      <AccountLayout title="Finance">
        <SellerPortalNav here="/account/seller/finance" />
        <Alert tone="info">{offers.message ?? 'This page is for sellers.'}</Alert>
      </AccountLayout>
    );
  }

  return (
    <AccountLayout title="Finance">
      <SellerPortalNav here="/account/seller/finance" />
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      {offers.hold?.label && <Alert tone="info">{offers.hold.label}</Alert>}
      <Panel title="What our partners offer">
        <p className="text-[13px] text-nop-muted mb-3">
          These are our partners&apos; products. We pass on what you agree to share and nothing else; the
          decision, the terms and the money are the partner&apos;s.
        </p>
        {(offers.offers ?? []).length === 0
          ? <p className="text-[13px] text-nop-muted">No partner is offering anything to sellers in this shop yet.</p>
          : (
            <div className="grid gap-3 sm:grid-cols-2">
              {(offers.offers ?? []).map((o) => (
                <div key={o.id} className="border border-gray-200 rounded p-3">
                  <div className="font-semibold text-[14px]">{o.name}</div>
                  <div className="text-[12px] text-nop-muted">{o.partnerName} - {o.kind}</div>
                  {o.summary && <p className="text-[13px] mt-1">{o.summary}</p>}
                  <Button size="sm" className="mt-2" onClick={() => open(o.id)}>Apply</Button>
                </div>
              ))}
            </div>
          )}
      </Panel>
      {step && (
        <Panel title="Before we send anything">
          <p className="text-[13px] mb-2">{step.partnerName} would receive:</p>
          <ul className="list-disc ml-5 text-[13px] mb-3">
            {(step.dataCategories ?? []).map((c) => <li key={c}>{c}</li>)}
          </ul>
          {step.purpose && <KeyValue rows={[{ label: 'Why', value: step.purpose }]} />}
          <Checkbox
            label="I agree to share the data listed above with this partner."
            checked={agreed}
            onChange={(e) => setAgreed(e.target.checked)}
          />
          <div className="flex gap-2 mt-2">
            <Button onClick={apply}>Send my details</Button>
            <Button variant="secondary" onClick={() => setStep(null)}>Cancel</Button>
          </div>
        </Panel>
      )}
      <Panel title="Your applications" bodyClass={(referrals ?? []).length === 0 ? '' : 'p-0'}>
        {(referrals ?? []).length === 0
          ? <p className="text-[13px] text-nop-muted">You have not applied for anything yet.</p>
          : (
            <Grid
              columns={[
                { key: 'createdOnUtc', header: 'Applied', render: (r) => day(r.createdOnUtc) },
                { key: 'productName', header: 'Product', render: (r) => r.productName ?? '-' },
                { key: 'status', header: 'Where it is', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
                { key: 'partnerReference', header: 'Partner reference', render: (r) => r.partnerReference ?? '-' },
              ]}
              rows={referrals ?? []}
              rowKey={(r) => r.id}
            />
          )}
      </Panel>
    </AccountLayout>
  );
}

/** FIN-001: the deductions taken from the seller's settlements to repay a loan. */
export function AccountSellerRepayments() {
  const [rows, setRows] = useState(null);

  useEffect(() => {
    api.get('/finance/repayments').then((r) => setRows(Array.isArray(r) ? r : (r.instructions ?? [])))
      .catch(() => setRows([]));
  }, []);

  return (
    <AccountLayout title="Loan repayments">
      <SellerPortalNav here="/account/seller/repayments" />
      <Panel title="What is deducted from your settlements" bodyClass={(rows ?? []).length === 0 ? '' : 'p-0'}>
        {!rows ? <Spinner /> : (rows.length === 0
          ? (
            <p className="text-[13px] text-nop-muted">
              Nothing is being deducted. A deduction only starts when a lender asks us to collect from your
              settlements, and it never takes more than what is left after our own charges.
            </p>
          )
          : (
            <Grid
              columns={[
                { key: 'lenderReference', header: 'Loan' },
                { key: 'fixedAmount', header: 'Each settlement', align: 'right', render: (r) => (r.fixedAmount != null ? amount(r.fixedAmount) : `${(r.sharePerSettlement ?? 0) * 100}%`) },
                { key: 'outstandingBalance', header: 'Still owed', align: 'right', render: (r) => amount(r.outstandingBalance) },
                { key: 'status', header: 'Status', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
              ]}
              rows={rows}
              rowKey={(r) => r.id}
            />
          ))}
      </Panel>
    </AccountLayout>
  );
}

/** FIN-002: the seller offers an unpaid invoice to a partner for an early advance. */
export function AccountSellerInvoiceFinance() {
  const [eligible, setEligible] = useState(null);
  const [mine, setMine] = useState(null);
  const [partners, setPartners] = useState([]);
  const [chosen, setChosen] = useState({});
  const [agreed, setAgreed] = useState({});
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    api.get('/finance/invoices/eligible').then(setEligible).catch((e) => setEligible({ ok: false, message: e.message }));
    api.get('/finance/invoices/financings/mine').then((r) => setMine(Array.isArray(r) ? r : [])).catch(() => setMine([]));
    api.get('/finance/offers?audience=sellers').then((r) => setPartners((r.offers ?? []).filter((o) => o.kind === 'invoice-finance'))).catch(() => {});
  }, []);
  useEffect(load, [load]);

  const offer = async (receivableId) => {
    const res = await api.post('/finance/invoices/offer', {
      receivableId, partnerId: Number(chosen[receivableId]), agreed: agreed[receivableId] === true,
    });
    if (res.ok !== true) { setNotice({ tone: 'warning', text: res.message }); return; }
    setNotice({ tone: 'success', text: 'The invoice has gone to the partner. Once it is financed, the money for it is paid to the partner instead of to you.' });
    load();
  };

  if (!eligible) return <AccountLayout title="Invoice discounting"><Spinner /></AccountLayout>;
  if (eligible.ok === false) {
    return (
      <AccountLayout title="Invoice discounting">
        <SellerPortalNav here="/account/seller/invoice-finance" />
        <Alert tone="info">{eligible.message ?? 'This page is for sellers.'}</Alert>
      </AccountLayout>
    );
  }

  return (
    <AccountLayout title="Invoice discounting">
      <SellerPortalNav here="/account/seller/invoice-finance" />
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      <Panel title="Invoices you could discount">
        <p className="text-[13px] text-nop-muted mb-3">
          An unpaid invoice from a buyer on account can be offered to a finance partner for an advance now.
          If the partner takes it, the buyer&apos;s payment is sent to the partner, not to you.
        </p>
        {(eligible.invoices ?? []).length === 0
          ? <p className="text-[13px] text-nop-muted">You have no invoice that can be discounted at the moment.</p>
          : (
            <div className="space-y-3">
              {(eligible.invoices ?? []).map((i) => (
                <div key={i.id} className="border border-gray-200 rounded p-3">
                  <div className="flex flex-wrap gap-x-6 gap-y-1 text-[13px]">
                    <span><span className="text-nop-muted">Invoice</span> {i.invoiceNumber ?? i.id}</span>
                    <span><span className="text-nop-muted">Buyer</span> {i.buyerName ?? i.customerId}</span>
                    <span><span className="text-nop-muted">Amount</span> {amount(i.amount)}</span>
                    <span><span className="text-nop-muted">Due</span> {day(i.dueOnUtc)}</span>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2 mt-2">
                    <Field label="Partner">
                      <Select
                        aria-label={`Partner for invoice ${i.invoiceNumber ?? i.id}`}
                        value={chosen[i.id] ?? ''}
                        onChange={(e) => setChosen({ ...chosen, [i.id]: e.target.value })}
                      >
                        <option value="">Choose a partner</option>
                        {partners.map((p) => <option key={p.partnerId} value={p.partnerId}>{p.partnerName}</option>)}
                      </Select>
                    </Field>
                  </div>
                  <Checkbox
                    label="I agree to share this invoice and the buyer's payment terms with the partner."
                    checked={agreed[i.id] === true}
                    onChange={(e) => setAgreed({ ...agreed, [i.id]: e.target.checked })}
                  />
                  <Button size="sm" className="mt-2" onClick={() => offer(i.id)}>Offer this invoice</Button>
                </div>
              ))}
            </div>
          )}
      </Panel>
      <Panel title="Invoices you have offered" bodyClass={(mine ?? []).length === 0 ? '' : 'p-0'}>
        {!mine ? <Spinner /> : (mine.length === 0
          ? <p className="text-[13px] text-nop-muted">You have not offered an invoice yet.</p>
          : (
            <Grid
              columns={[
                { key: 'receivableId', header: 'Invoice', align: 'right' },
                { key: 'amount', header: 'Amount', align: 'right', render: (r) => amount(r.amount) },
                { key: 'advanceAmount', header: 'Advanced', align: 'right', render: (r) => (r.advanceAmount != null ? amount(r.advanceAmount) : '-') },
                { key: 'status', header: 'Status', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
                { key: 'lenderReference', header: 'Partner reference', render: (r) => r.lenderReference ?? '-' },
              ]}
              rows={mine}
              rowKey={(r) => r.id}
            />
          ))}
      </Panel>
    </AccountLayout>
  );
}

/* --------------------------------------------- My account: consents, referrals, insurance --- */

/** FIN-001: what the customer has agreed to share, and withdrawing it. */
export function AccountFinanceConsents() {
  const [referrals, setReferrals] = useState(null);
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    api.get('/finance/referrals/mine').then((r) => setReferrals(Array.isArray(r) ? r : [])).catch(() => setReferrals([]));
  }, []);
  useEffect(load, [load]);

  const withdraw = async (partnerId) => {
    const res = await api.post('/finance/consent/withdraw', { partnerId });
    setNotice(res.ok
      ? { tone: 'success', text: 'Your agreement is withdrawn. We will send nothing more to that partner. What they already hold is theirs to keep or delete under their own terms, so ask them directly.' }
      : { tone: 'warning', text: res.message });
    load();
  };

  const partners = [];
  (referrals ?? []).forEach((r) => {
    if (!partners.some((p) => p.partnerId === r.partnerId)) {
      partners.push({ partnerId: r.partnerId, partnerName: r.partnerName ?? `Partner ${r.partnerId}`, acceptanceId: r.acceptanceId, at: r.createdOnUtc });
    }
  });

  return (
    <AccountLayout title="Data sharing">
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      <Panel title="Partners you have agreed to share with" bodyClass={partners.length === 0 ? '' : 'p-0'}>
        {!referrals ? <Spinner /> : (partners.length === 0
          ? <p className="text-[13px] text-nop-muted">You have not agreed to share your details with any finance partner.</p>
          : (
            <Grid
              columns={[
                { key: 'partnerName', header: 'Partner' },
                { key: 'at', header: 'Agreed on', render: (r) => day(r.at) },
                {
                  key: 'actions',
                  header: '',
                  render: (r) => <Button size="sm" variant="secondary" onClick={() => withdraw(r.partnerId)}>Withdraw</Button>,
                },
              ]}
              rows={partners}
              rowKey={(r) => r.partnerId}
            />
          ))}
      </Panel>
    </AccountLayout>
  );
}

/** FIN-001: the customer's own applications to finance partners. */
export function AccountFinanceReferrals() {
  const [rows, setRows] = useState(null);
  useEffect(() => {
    api.get('/finance/referrals/mine').then((r) => setRows(Array.isArray(r) ? r : [])).catch(() => setRows([]));
  }, []);
  return (
    <AccountLayout title="Finance applications">
      <Panel bodyClass={(rows ?? []).length === 0 ? '' : 'p-0'}>
        {!rows ? <Spinner /> : (rows.length === 0
          ? <p className="text-[13px] text-nop-muted">You have not applied to a finance partner.</p>
          : (
            <Grid
              columns={[
                { key: 'createdOnUtc', header: 'Applied', render: (r) => day(r.createdOnUtc) },
                { key: 'productName', header: 'Product', render: (r) => r.productName ?? '-' },
                { key: 'status', header: 'Where it is', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
                { key: 'partnerReference', header: 'Partner reference', render: (r) => r.partnerReference ?? '-' },
              ]}
              rows={rows}
              rowKey={(r) => r.id}
            />
          ))}
      </Panel>
      <Alert tone="info">
        We pass your application on; the partner decides. Ask the partner about anything to do with the
        decision, the terms or the money.
      </Alert>
    </AccountLayout>
  );
}

/** FIN-003: the cover a customer bought at checkout, and claiming on it. */
export function AccountInsurance() {
  const [policies, setPolicies] = useState(null);
  const [claims, setClaims] = useState(null);
  const [form, setForm] = useState({ policyId: '', description: '' });
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    api.get('/finance/insurance/policies/mine').then((r) => setPolicies(Array.isArray(r) ? r : [])).catch(() => setPolicies([]));
    api.get('/finance/insurance/claims/mine').then((r) => setClaims(Array.isArray(r) ? r : [])).catch(() => setClaims([]));
  }, []);
  useEffect(load, [load]);

  const claim = async () => {
    const res = await api.post('/finance/insurance/claims', {
      policyId: Number(form.policyId), description: form.description,
    });
    setNotice(res.ok
      ? { tone: 'success', text: 'Your claim has gone to the insurer. They will contact you about it.' }
      : { tone: 'warning', text: res.message });
    load();
  };

  return (
    <AccountLayout title="Insurance">
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      <Panel title="Your cover" bodyClass={(policies ?? []).length === 0 ? '' : 'p-0'}>
        {!policies ? <Spinner /> : (policies.length === 0
          ? <p className="text-[13px] text-nop-muted">You have not bought cover with an order.</p>
          : (
            <Grid
              columns={[
                { key: 'orderId', header: 'Order', align: 'right' },
                { key: 'optionName', header: 'Cover' },
                { key: 'premium', header: 'Premium', align: 'right', render: (r) => amount(r.premium) },
                { key: 'status', header: 'Status', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
                { key: 'policyNumber', header: 'Policy number', render: (r) => r.policyNumber ?? 'being issued' },
              ]}
              rows={policies}
              rowKey={(r) => r.id}
            />
          ))}
      </Panel>
      <Panel title="Make a claim">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Policy">
            <Select aria-label="Policy" value={form.policyId} onChange={(e) => setForm({ ...form, policyId: e.target.value })}>
              <option value="">Choose a policy</option>
              {(policies ?? []).filter((p) => p.status === 'Issued').map((p) => (
                <option key={p.id} value={p.id}>{p.policyNumber ?? p.id} - {p.optionName}</option>
              ))}
            </Select>
          </Field>
          <Field label="What happened">
            <Input aria-label="What happened" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          </Field>
        </div>
        <Button onClick={claim}>Send the claim</Button>
      </Panel>
      <Panel title="Your claims" bodyClass={(claims ?? []).length === 0 ? '' : 'p-0'}>
        {!claims ? <Spinner /> : (claims.length === 0
          ? <p className="text-[13px] text-nop-muted">You have not made a claim.</p>
          : (
            <Grid
              columns={[
                { key: 'createdOnUtc', header: 'Sent', render: (r) => day(r.createdOnUtc) },
                { key: 'policyId', header: 'Policy', align: 'right' },
                { key: 'description', header: 'What happened' },
                { key: 'status', header: 'Status', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
                { key: 'approvedAmount', header: 'Approved', align: 'right', render: (r) => (r.approvedAmount != null ? amount(r.approvedAmount) : '-') },
              ]}
              rows={claims}
              rowKey={(r) => r.id}
            />
          ))}
      </Panel>
      <Alert tone="info">
        The insurer decides a claim and pays it. We only pass the claim on and show you where it is.
      </Alert>
    </AccountLayout>
  );
}
