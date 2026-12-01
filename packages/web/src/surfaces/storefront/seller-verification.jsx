// Seller portal (PRD-SEL section 11.1: "verification and tier", "payout accounts"):
//
//   Verification and tier   SEL-003, SEL-004 - where the application stands, what this tier
//                           allows, what the next one asks for, and how to ask for it
//   Payout accounts         SEL-005 - where the seller is paid, and asking to change it
//
// Account numbers are shown with their last digits only, here as everywhere else.

import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../lib/api.js';
import {
  Alert, Badge, Button, Field, Grid, Input, KeyValue, Panel, Select, Spinner, Textarea,
} from '../../ui/nop/kit.jsx';
import { AccountLayout } from './account.jsx';

const stateTone = (status) => ({
  Approved: 'green',
  Verified: 'green',
  Granted: 'green',
  Submitted: 'amber',
  Open: 'amber',
  UnderReview: 'amber',
  'Under Review': 'amber',
  PendingVerification: 'amber',
  ChangePending: 'amber',
  Rejected: 'red',
  Declined: 'red',
  Suspended: 'red',
  Failed: 'red',
  Inactive: 'slate',
}[status] ?? 'slate');

/** The links between the seller's own pages. */
export function SellerPortalNav({ here }) {
  const items = [
    { to: '/account/seller', label: 'Application and documents' },
    { to: '/account/seller/verification', label: 'Verification and tier' },
    { to: '/account/seller/payout-accounts', label: 'Payout accounts' },
    { to: '/account/seller/staff', label: 'Your people' },
    { to: '/account/seller/locations', label: 'Locations and delivery' },
    { to: '/account/seller/delivery-coverage', label: 'Delivery coverage' },
    { to: '/account/seller/vacation', label: 'Time away' },
    { to: '/account/seller/statements', label: 'Your money' },
    { to: '/account/seller/commission-invoices', label: 'Commission invoices' },
    { to: '/account/seller/resources', label: 'Who does the work' },
    { to: '/account/seller/service-orders', label: 'Service orders' },
    { to: '/account/seller/vouchers', label: 'Redeem a voucher' },
    { to: '/account/seller/finance', label: 'Finance' },
    { to: '/account/seller/repayments', label: 'Loan repayments' },
    { to: '/account/seller/invoice-finance', label: 'Invoice discounting' },
    { to: '/account/seller/performance', label: 'How you are doing' },
    { to: '/account/seller/help', label: 'Help for sellers' },
    { to: '/account/seller/terms', label: 'Seller terms' },
  ];
  return (
    <nav className="mb-3 flex flex-wrap gap-2 text-[13px]">
      {items.map((i) => (i.to === here
        ? <span key={i.to} className="px-2.5 py-1 rounded bg-gray-100 font-medium">{i.label}</span>
        : <Link key={i.to} to={i.to} className="px-2.5 py-1 rounded border border-gray-200 hover:bg-gray-50">{i.label}</Link>
      ))}
    </nav>
  );
}

/** SEL-003 and SEL-004: the seller's own verification page. */
export function AccountSellerVerification() {
  const [page, setPage] = useState(null);
  const [notice, setNotice] = useState(null);
  const [form, setForm] = useState({ type: 'Upgrade', statement: '' });
  const [mobile, setMobile] = useState({ mobileNumber: '', ownerName: '' });

  const load = useCallback(() => {
    api.get('/sellers/my-verification').then(setPage).catch((err) => setPage({ ok: false, message: err.message }));
  }, []);
  useEffect(load, [load]);

  const ask = async () => {
    const res = await api.post('/sellers/my-verification/requests', {
      type: form.type,
      statement: form.statement || null,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({ tone: 'warning', text: res.message ?? 'That could not be sent.' });
      return;
    }
    setNotice({ tone: 'success', text: 'Sent. Someone from compliance will look at it and tell you what they decide.' });
    setForm({ type: 'Upgrade', statement: '' });
    load();
  };

  const checkMobile = async () => {
    const res = await api.post('/sellers/my-mobile-money-check', {
      mobileNumber: mobile.mobileNumber,
      ownerName: mobile.ownerName || null,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({ tone: 'warning', text: res.message ?? 'That number could not be checked.' });
      return;
    }
    setNotice({
      tone: res.result === 'Verified' ? 'success' : 'info',
      text: res.documentVerificationApplies
        ? 'There is no mobile-money check for your country yet, so your documents are what we go by.'
        : `The provider answered ${res.result}${res.nameComparedWith ? `, comparing the name with ${res.nameComparedWith}` : ''}.`,
    });
    load();
  };

  if (!page) return <AccountLayout title="Verification and tier"><Spinner /></AccountLayout>;
  if (page.ok !== true) {
    return (
      <AccountLayout title="Verification and tier">
        <SellerPortalNav here="/account/seller/verification" />
        <Alert tone="info">{page.message ?? 'This page is for sellers.'}</Alert>
      </AccountLayout>
    );
  }

  return (
    <AccountLayout title="Verification and tier">
      <SellerPortalNav here="/account/seller/verification" />
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      {page.hold?.label && <Alert tone="info">{page.hold.label}</Alert>}

      <Panel title="Where you stand">
        <KeyValue rows={[
          ['Application', <Badge tone={stateTone(page.status)}>{page.status}</Badge>],
          ['Your tier', page.tier ? `${page.tier.name} (rank ${page.tier.rank})` : 'no tier has been set yet'],
          ['What it allows', page.tier && Object.keys(page.tier.allows ?? {}).length > 0
            ? Object.entries(page.tier.allows).map(([k, v]) => `${k}: ${v}`).join(', ')
            : 'nothing is limited by your tier'],
          page.tier?.settlementCycle ? ['When you are paid', page.tier.settlementCycle] : null,
          ['Documents outstanding', String(page.documents?.outstanding ?? 0)],
        ]}
        />
      </Panel>

      {page.nextTier && (
        <Panel title={`The next tier: ${page.nextTier.name}`}>
          <KeyValue rows={[
            ['What it would allow', Object.keys(page.nextTier.allows ?? {}).length > 0
              ? Object.entries(page.nextTier.allows).map(([k, v]) => `${k}: ${v}`).join(', ')
              : 'not stated'],
          ]}
          />
          {(page.toReachNextTier ?? []).length > 0 ? (
            <div className="mt-3">
              <h3 className="text-[13px] font-semibold mb-1.5">To reach it you would need</h3>
              <ul className="text-[13px] space-y-1 list-disc pl-5">
                {page.toReachNextTier.map((item) => <li key={item}>{item}</li>)}
              </ul>
            </div>
          ) : <p className="text-[13px] text-nop-muted mt-2">It asks for nothing more than your tier.</p>}
        </Panel>
      )}

      {(page.canRequestUpgrade || page.canAppeal) && (
        <Panel title={page.canRequestUpgrade ? 'Ask to move up a tier' : 'Appeal the decision'}>
          <Field label="What you are asking for">
            <Select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
              {page.canRequestUpgrade && <option value="Upgrade">to move up a tier</option>}
              {page.canAppeal && <option value="Appeal">to appeal the decision</option>}
              <option value="Reverification">to be verified again</option>
            </Select>
          </Field>
          <Field label="Anything you would like them to know">
            <Textarea rows={3} value={form.statement} onChange={(e) => setForm({ ...form, statement: e.target.value })} />
          </Field>
          <Button variant="brand" onClick={ask}>Send it</Button>
          {page.canAppeal && (
            <p className="text-[12px] text-nop-muted mt-2">
              An appeal is looked at by someone other than the person who took the decision.
            </p>
          )}
        </Panel>
      )}

      <Panel title="What you have asked for" bodyClass={(page.requests ?? []).length === 0 ? '' : 'p-0'}>
        {(page.requests ?? []).length === 0
          ? <p className="text-[13px] text-nop-muted">You have not asked for anything yet.</p>
          : (
            <Grid
              columns={[
                { key: 'type', header: 'Asked for' },
                { key: 'status', header: 'State', render: (r) => <Badge tone={stateTone(r.status)}>{r.status}</Badge> },
                { key: 'openedOnUtc', header: 'Sent', render: (r) => (r.openedOnUtc ? new Date(r.openedOnUtc).toLocaleDateString('en-GB') : '-') },
                { key: 'reason', header: 'What they said', render: (r) => r.reason ?? 'nothing yet' },
              ]}
              rows={page.requests}
              rowKey={(r) => r.id}
            />
          )}
      </Panel>

      <Panel title="Your mobile-money number">
        <p className="text-[13px] mb-3">
          Where your mobile-money provider can confirm the name a number is registered to, we check it against yours.
        </p>
        <Field label="Mobile number">
          <Input value={mobile.mobileNumber} onChange={(e) => setMobile({ ...mobile, mobileNumber: e.target.value })} />
        </Field>
        <Field label="The name it is registered to">
          <Input value={mobile.ownerName} onChange={(e) => setMobile({ ...mobile, ownerName: e.target.value })} />
        </Field>
        <Button onClick={checkMobile}>Check it</Button>
      </Panel>
    </AccountLayout>
  );
}

/** SEL-005: where the seller is paid, and asking to change it. */
export function AccountPayoutAccounts() {
  const [view, setView] = useState(null);
  const [notice, setNotice] = useState(null);
  const [form, setForm] = useState({
    type: 'MobileMoney', provider: '', bank: '', branch: '', accountIdentifier: '', accountName: '',
  });
  const [change, setChange] = useState({});

  const load = useCallback(() => {
    api.get('/sellers/my-payout-accounts').then(setView).catch((err) => setView({ ok: false, message: err.message }));
  }, []);
  useEffect(load, [load]);

  const add = async () => {
    const res = await api.post('/sellers/my-payout-accounts', {
      type: form.type,
      provider: form.provider || null,
      bank: form.bank || null,
      branch: form.branch || null,
      accountIdentifier: form.accountIdentifier,
      accountName: form.accountName,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({ tone: 'warning', text: res.message ?? 'The account was not saved.' });
      return;
    }
    setNotice({
      tone: 'success',
      text: 'Saved. We will check it before anything is paid to it, and we keep only its last digits on screen.',
    });
    setForm({
      type: 'MobileMoney', provider: '', bank: '', branch: '', accountIdentifier: '', accountName: '',
    });
    load();
  };

  const act = async (path, body, success) => {
    const res = await api.post(path, body ?? {}).catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: typeof success === 'function' ? success(res) : success }
      : { tone: 'warning', text: res.message ?? 'That could not be done.' });
    load();
  };

  if (!view) return <AccountLayout title="Payout accounts"><Spinner /></AccountLayout>;
  if (view.ok !== true) {
    return (
      <AccountLayout title="Payout accounts">
        <SellerPortalNav here="/account/seller/payout-accounts" />
        <Alert tone="info">{view.message ?? 'This page is for sellers.'}</Alert>
      </AccountLayout>
    );
  }

  return (
    <AccountLayout title="Payout accounts">
      <SellerPortalNav here="/account/seller/payout-accounts" />
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      {view.hold?.label && <Alert tone="info">{view.hold.label}</Alert>}

      <Panel title="Where we pay you" bodyClass={(view.accounts ?? []).length === 0 ? '' : 'p-0'}>
        {(view.accounts ?? []).length === 0
          ? <p className="text-[13px] text-nop-muted">You have not given us an account yet.</p>
          : (
            <Grid
              columns={[
                { key: 'type', header: 'Kind' },
                { key: 'provider', header: 'Provider or bank', render: (a) => a.provider ?? a.bank ?? '-' },
                { key: 'accountIdentifier', header: 'Account' },
                { key: 'accountName', header: 'In the name of' },
                { key: 'status', header: 'State', render: (a) => <Badge tone={stateTone(a.status)}>{a.status}</Badge> },
                {
                  key: 'isDefault',
                  header: '',
                  render: (a) => (a.isDefault ? <Badge tone="green">we pay you here</Badge> : ''),
                },
                {
                  key: 'act',
                  header: '',
                  align: 'right',
                  render: (a) => (a.status === 'Inactive' ? null : (
                    <div className="flex flex-wrap gap-1.5 justify-end">
                      {a.status === 'Verified' && !a.isDefault && (
                        <Button
                          size="sm"
                          onClick={() => act(`/sellers/my-payout-accounts/${a.id}/default`, {}, 'We will pay you here from now on.')}
                        >
                          Pay me here
                        </Button>
                      )}
                      {a.status === 'Verified' && (
                        <>
                          <Input
                            className="w-40"
                            placeholder="new account number"
                            value={change[a.id] ?? ''}
                            onChange={(e) => setChange({ ...change, [a.id]: e.target.value })}
                          />
                          <Button
                            size="sm"
                            onClick={() => act(
                              `/sellers/my-payout-accounts/${a.id}/change`,
                              { newDetails: { accountIdentifier: change[a.id] } },
                              'Asked for. Until someone here approves it, we keep paying you where we do now.',
                            )}
                          >
                            Change it
                          </Button>
                        </>
                      )}
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={() => act(`/sellers/my-payout-accounts/${a.id}/remove`, {}, 'Taken off.')}
                      >
                        Take it off
                      </Button>
                    </div>
                  )),
                },
              ]}
              rows={view.accounts}
              rowKey={(a) => a.id}
            />
          )}
      </Panel>

      {(view.changes ?? []).filter((c) => c.status === 'PendingApproval').length > 0 && (
        <Alert tone="warning" title="A change is waiting">
          A change to your payout account was asked for and is waiting for approval. Until then we pay you where we do
          now.
        </Alert>
      )}

      <Panel title="Add an account">
        <Field label="Kind" required>
          <Select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
            {(view.accountTypes ?? ['MobileMoney', 'Bank']).map((t) => <option key={t} value={t}>{t}</option>)}
          </Select>
        </Field>
        {form.type === 'MobileMoney' ? (
          <Field label="Provider" required>
            <Input value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value })} />
          </Field>
        ) : (
          <>
            <Field label="Bank" required>
              <Input value={form.bank} onChange={(e) => setForm({ ...form, bank: e.target.value })} />
            </Field>
            <Field label="Branch">
              <Input value={form.branch} onChange={(e) => setForm({ ...form, branch: e.target.value })} />
            </Field>
          </>
        )}
        <Field label="Account number" required hint="We hold it encrypted and show only its last digits.">
          <Input
            value={form.accountIdentifier}
            onChange={(e) => setForm({ ...form, accountIdentifier: e.target.value })}
          />
        </Field>
        <Field label="The name on the account" required>
          <Input value={form.accountName} onChange={(e) => setForm({ ...form, accountName: e.target.value })} />
        </Field>
        <Button variant="brand" onClick={add}>Add it</Button>
        <p className="text-[12px] text-nop-muted mt-2">
          A new account is checked before we pay anything to it, and a change to one you already have needs someone
          other than whoever asks for it.
        </p>
      </Panel>
    </AccountLayout>
  );
}
