// Storefront account screens.
//   Login / Register  IAM-001, IAM-002 (mobile number with a one-time code)
//   My account        IAM-025 customer home page, IAM-014 addresses, IAM-021 order history
//   Order details     ORD-001 buyer view, CHK-012 pickup code block, TRK-001 tracking
//   Order status      TRK-011 guest order status check

import React, { useCallback, useEffect, useState } from 'react';
import { PrototypeDefaults } from '../../ui/nop/screen-row.jsx';
import {
  Link, NavLink, useNavigate, useParams, useSearchParams,
} from 'react-router-dom';
import { api } from '../../lib/api.js';
import { useProduct, money } from '../../lib/store.jsx';
import {
  Alert, Badge, Button, Checkbox, Field, Grid, Input, KeyValue, Panel, Select, Spinner,
} from '../../ui/nop/kit.jsx';

/**
 * Login - Presentation/Nop.Web/Views/Customer/Login.cshtml in the DefaultClean theme:
 * page title "Welcome, Please Sign In!", then .customer-blocks with the New Customer block
 * beside the Returning Customer fieldset (Email, Password, Remember me?, Forgot password?,
 * LOG IN), with the mobile-number block the store adds below it.
 *
 * nopCommerce has no separate administrator login: /Admin is an authenticated area, so an
 * unauthenticated request to it is sent to this same page with ReturnUrl, and the user lands in
 * the administration area once signed in.
 */
export function Login() {
  const { refreshCustomer, refreshCart, settings } = useProduct();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const returnUrl = params.get('returnUrl');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('demo');
  const [remember, setRemember] = useState(true);
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [otp, setOtp] = useState(null);
  const [error, setError] = useState(null);
  const [customers, setCustomers] = useState([]);
  const [showAccounts, setShowAccounts] = useState(false);
  const otpEnabled = settings('otpsettings.loginbyphoneenabled', false);

  useEffect(() => { api.get('/identity/customers').then(setCustomers).catch(() => {}); }, []);

  // Where the user lands after signing in: ReturnUrl when the admin area (or any page) sent them
  // here, otherwise the administration area for a user who may open it, else the home page.
  const landAfterSignIn = async () => {
    await refreshCustomer();
    await refreshCart();
    if (returnUrl) { navigate(returnUrl); return; }
    let canOpenAdmin = false;
    try { canOpenAdmin = (await api.get('/admin-console/console')).canOpenAdmin === true; } catch { /* storefront customer */ }
    navigate(canOpenAdmin ? '/admin' : '/');
  };

  const signIn = async (e) => {
    e?.preventDefault?.();
    const res = await api.post('/identity/sign-in', { email, password });
    if (!res.ok) { setError(res.message); return; }
    await landAfterSignIn();
  };

  const requestOtp = async () => {
    const res = await api.post('/identity/otp/request', { phone });
    if (!res.ok) { setError(res.message); return; }
    setOtp(res);
    setError(null);
  };

  const verifyOtp = async () => {
    const res = await api.post('/identity/otp/verify', { phone, code });
    if (!res.ok) { setError(res.message); return; }
    await landAfterSignIn();
  };

  const staff = customers.filter((c) => !(c.roles ?? []).includes('Registered'));
  const shoppers = customers.filter((c) => (c.roles ?? []).includes('Registered'));

  return (
    <div className="max-w-5xl mx-auto">
      <h1 className="nop-page-title">Welcome, Please Sign In!</h1>

      {returnUrl && (
        <div className="mb-5">
          <Alert tone="info" title="Sign-in required">
            <span className="font-mono text-[12.5px]">{returnUrl}</span> is an authenticated area. nopCommerce has no
            separate administrator login: sign in here and you are taken back there.
          </Alert>
        </div>
      )}
      {error && <div className="mb-5"><Alert tone="error">{error}</Alert></div>}

      <div className="grid gap-6 md:grid-cols-2 items-start">
        {/* .new-wrapper .register-block */}
        <div className="border border-store-border">
          <div className="nop-block-title">New Customer</div>
          <div className="p-5 text-[14px] text-store-dark space-y-3">
            <p>Registration is free and easy.</p>
            <ul className="list-disc pl-5 space-y-1 text-store-text">
              <li>Faster checkout</li>
              <li>Save multiple shipping addresses</li>
              <li>View and track orders and more</li>
            </ul>
            <button type="button" className="nop-button" onClick={() => navigate('/register')}>Register</button>
          </div>
        </div>

        {/* .returning-wrapper .fieldset */}
        <form className="border border-store-border" onSubmit={signIn}>
          <div className="nop-block-title">Returning Customer</div>
          <div className="p-5 space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <label className="w-28 text-[14px] text-store-dark" htmlFor="login-email">Email:</label>
              <Input id="login-email" className="flex-1 min-w-[12rem]" value={email} autoComplete="username" onChange={(e) => setEmail(e.target.value)} />
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <label className="w-28 text-[14px] text-store-dark" htmlFor="login-password">Password:</label>
              <Input id="login-password" className="flex-1 min-w-[12rem]" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 pl-0 sm:pl-[7.75rem]">
              <Checkbox label="Remember me?" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
              <button
                type="button"
                className="text-[13px] text-store-accent-text hover:underline"
                onClick={() => setError('Password recovery is not switched on for this store yet. Every demonstration account uses the password demo.')}
              >
                Forgot password?
              </button>
            </div>
            <div className="pt-1">
              <button type="submit" className="nop-button">Log in</button>
            </div>
          </div>
        </form>
      </div>

      {/* sign in with a mobile number and a one-time code */}
      <div className="mt-6 border border-store-border">
        <div className="nop-block-title">Sign in with a mobile number</div>
        <div className="p-5">
          {!otpEnabled ? (
            <Alert tone="info">
              This client has not switched on mobile-number sign-in (otpsettings.loginbyphoneenabled). Switch the client
              pack to Malawi Post, where REQ-MPC-FR-001 and FR-002 require it.
            </Alert>
          ) : (
            <div className="space-y-3 max-w-md">
              <Field label="Mobile number"><Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+265880000001" /></Field>
              {!otp ? <button type="button" className="nop-button" onClick={requestOtp} disabled={!phone}>Send me a code</button> : (
                <>
                  <Alert tone="info">
                    We sent a code by SMS. For this demonstration store the code is <span className="font-mono font-semibold">{otp.prototypeCode}</span>
                  </Alert>
                  <Field label="One-time code"><Input value={code} onChange={(e) => setCode(e.target.value)} /></Field>
                  <button type="button" className="nop-button" onClick={verifyOtp} disabled={!code}>Verify and sign in</button>
                </>
              )}
</div>
          )}
        </div>
      </div>

      {/* demonstration accounts */}
      <div className="mt-6 border border-dashed border-store-border bg-store-panel">
        <button
          type="button"
          className="w-full text-left px-4 py-2.5 text-[13px] text-store-text hover:text-store-dark"
          onClick={() => setShowAccounts((v) => !v)}
        >
          {showAccounts ? '-' : '+'}
          {' '}
          Demonstration accounts - every account uses the password
          {' '}
          <span className="font-mono">demo</span>
        </button>
        {showAccounts && (
          <div className="px-4 pb-4 space-y-4">
            {[['Staff - these open the administration area', staff], ['Shoppers', shoppers]].map(([label, rows]) => (
              <div key={label}>
                <div className="text-[12.5px] font-semibold text-store-dark mb-1">{label}</div>
                <Grid
                  dense
                  columns={[
                    { key: 'email', header: 'E-mail' },
                    { key: 'name', header: 'Name', render: (c) => `${c.firstName} ${c.lastName}` },
                    { key: 'roles', header: 'Roles', render: (c) => <span className="flex flex-wrap gap-1">{(c.roles ?? []).map((r) => <Badge key={r} tone="slate">{r}</Badge>)}</span> },
                    {
                      key: 'use',
                      header: '',
                      align: 'right',
                      render: (c) => <Button size="sm" onClick={() => { setEmail(c.email); setPassword('demo'); setError(null); }}>Use</Button>,
                    },
                  ]}
                  rows={rows}
                  rowKey={(c) => c.email}
                />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function Register() {
  return (
    <div className="max-w-xl mx-auto space-y-4">
      <h1 className="nop-page-title">Register</h1>
      <Alert tone="info" title="Registration is not open yet">
        This store registers customers by mobile number. Use the one-time code on the sign-in page, or ask an
        outlet agent to open an account for you.
      </Alert>
      <Button as="link" to="/login" variant="brand">Go to sign in</Button>
    </div>
  );
}

export const ACCOUNT_NAV = [
  { to: '/account', label: 'Customer info', end: true },
  { to: '/account/dashboard', label: 'My dashboard' },
  { to: '/account/orders', label: 'Orders' },
  { to: '/account/history', label: 'Quotes and returns' },
  { to: '/account/addresses', label: 'Addresses' },
  { to: '/account/preferences', label: 'Delivery and notices' },
  { to: '/account/notifications', label: 'Messages from us' },
  { to: '/account/company', label: 'My company' },
  { to: '/account/quick-order', label: 'Order by product code' },
  { to: '/account/saved-lists', label: 'Saved lists' },
  { to: '/account/approvals', label: 'Orders waiting for approval' },
  { to: '/account/privacy', label: 'Privacy' },
  { to: '/account/activity', label: 'Account activity' },
  { to: '/account/wishlist', label: 'Wishlist' },
  { to: '/account/rewards', label: 'Points and recommendations' },
  // PRD-EGV section 11.1: the citizen's own applications to a government agency
  { to: '/account/applications', label: 'Applications' },
  { to: '/account/bookings', label: 'Your bookings' },
  { to: '/account/service-orders', label: 'Your services' },
  { to: '/account/vouchers', label: 'Vouchers and tickets' },
  { to: '/account/downloads', label: 'Downloads' },
  { to: '/account/finance-consents', label: 'Data sharing' },
  { to: '/account/finance-referrals', label: 'Finance applications' },
  { to: '/account/insurance', label: 'Insurance' },
  // PRD-CHN section 11.1: linking Telegram, allowing notifications, text messages on or off
  { to: '/account/channels', label: 'Phone and chat' },
  // SRC-011 and SRC-012: what the shopper asked to be told about, and what they searched for
  { to: '/account/saved-searches', label: 'Saved searches and watches' },
  { to: '/account/search-history', label: 'Recent searches' },
  // SRC-025: one box over the catalogue and the buyer's own orders, quotes and records
  { to: '/search-everything', label: 'Search everything' },
  // PAY-009 and PAY-033: the shopper's own money in the shop, and what they owe on account
  { to: '/account/wallet', label: 'Wallet' },
  { to: '/account/statement', label: 'Statement' },
  // SEL-012: the buyer rates the seller of a completed order
  { to: '/account/rate-a-seller', label: 'Rate a seller' },
  // ORD-005 and ORD-006: the seller's own orders to work
  { to: '/account/seller/orders', label: 'Orders to work (seller)' },
  // ORD-012 and ORD-013: the buyer's requests for a quote and the seller's invitations
  { to: '/account/quote-requests', label: 'Requests for a quote' },
  { to: '/account/seller/quotes', label: 'Requests to quote (seller)' },
  // ORD-016, ORD-017, ORD-022 and ORD-025: the buyer's own contracts, drawdowns and proformas
  { to: '/account/contracts', label: 'My contracts' },
  { to: '/account/proformas', label: 'Proformas and invoices' },
  // DOC-002: the buyer's and the seller's own papers, kept once and attached when asked for
  { to: '/account/documents', label: 'My documents' },
  { to: '/account/seller/documents', label: 'My documents (seller)' },
  // RET-001, RET-003, RET-007 and RET-011: what the shopper sent back and the cases they raised
  { to: '/account/returns', label: 'Things I sent back' },
  { to: '/account/cases', label: 'My cases' },
  { to: '/account/seller/returns', label: 'Returns to handle (seller)' },
  // CRM-001, CRM-011 and CRM-015: what the shopper asked us, what they think, and who looks
  // after their account
  { to: '/account/tickets', label: 'My tickets' },
  { to: '/account/feedback', label: 'My feedback' },
  { to: '/account/account-manager', label: 'My account manager' },
];

/**
 * PAY-036: the seller says the buyer paid them directly. The buyer confirms it - which is what
 * marks the order paid - or contests it, which opens a dispute case.
 */
function OfflinePaymentConfirmation({ orderNumber, onDone }) {
  const [state, setState] = useState(null);
  const [statement, setStatement] = useState('');
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    api.get(`/payments/offline/${orderNumber}`).then(setState).catch(() => setState(null));
  }, [orderNumber]);
  useEffect(load, [load]);

  const decide = async (what) => {
    const res = await api.post(`/payments/offline/${what}`, {
      orderNumber,
      statement: what === 'contest' ? (statement || null) : undefined,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'warning', text: res.message ?? 'That could not be recorded.' }); return; }
    setNotice(what === 'confirm'
      ? { tone: 'success', text: 'Thank you - your order is now marked as paid.' }
      : { tone: 'info', text: 'We have opened a case about this payment and will come back to you.' });
    setStatement('');
    load();
    await onDone?.();
  };

  if (!state || state.ok !== true) return null;
  // once the shopper has answered, the question goes away but what they were told stays on the
  // page, so they can see their answer was taken
  if (!state.awaitingBuyer) {
    return notice ? <Panel title="This payment"><Alert tone={notice.tone}>{notice.text}</Alert></Panel> : null;
  }
  return (
    <Panel title="Did you pay the seller directly?" subtitle="The seller says this order was paid outside the shop.">
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      <ul className="text-[13px] space-y-1 mb-3">
        {state.proofs.map((proof) => (
          <li key={proof.orderNoteId}>
            {proof.note}
            {proof.downloadId && (
              <a className="ml-2 underline" href={`/api/downloads/order-notes/${proof.orderNoteId}`}>open the proof</a>
            )}
          </li>
        ))}
      </ul>
      <div className="grid gap-3 md:grid-cols-[1fr_auto_auto] items-end">
        <Field label="If this is wrong, tell us what happened">
          <Input value={statement} onChange={(e) => setStatement(e.target.value)} placeholder="I never made that payment" />
        </Field>
        <Button variant="brand" onClick={() => decide('confirm')}>Yes, I paid</Button>
        <Button onClick={() => decide('contest')}>No, I did not</Button>
      </div>
    </Panel>
  );
}

/**
 * PAY-016: what the shopper is told about money coming back - the state of each refund and how
 * long it should take for the method they paid with.
 */
function OrderRefunds({ orderNumber, currency }) {
  const [data, setData] = useState(null);
  useEffect(() => {
    api.get(`/payments/my/refunds/${orderNumber}`).then(setData).catch(() => setData(null));
  }, [orderNumber]);
  if (!data || data.ok !== true || data.refunds.length === 0) return null;
  return (
    <Panel title="Refunds" subtitle="Money going back to the way you paid.">
      <ul className="divide-y divide-gray-100">
        {data.refunds.map((refund) => (
          <li key={refund.refundId} className="py-3">
            <div className="flex flex-wrap items-center gap-3">
              <Badge tone={refund.status === 'Completed' ? 'green' : refund.status === 'Failed' ? 'red' : 'amber'}>
                {refund.status}
              </Badge>
              <span className="font-medium">{money(refund.amount, refund.currency ?? currency)}</span>
              {refund.reason && <span className="text-[12.5px] text-nop-muted">{refund.reason}</span>}
              <span className="ml-auto text-[12.5px] text-nop-muted">
                {refund.expectedCompletionNotStated
                  ? 'we will confirm how long this takes'
                  : `usually ${refund.expectedCompletionDays} day(s) for ${data.method}`}
              </span>
            </div>
            {refund.lines.length > 0 && (
              <ul className="mt-1 text-[12px] text-nop-muted">
                {refund.lines.map((line, index) => (
                  <li key={index}>
                    {line.component === 'Line' ? 'an item' : line.component}
                    {' · '}
                    {money(line.amount, refund.currency ?? currency)}
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

export function AccountLayout({ children, title }) {
  const { customer } = useProduct();
  if (!customer) {
    return (
      <div className="max-w-xl mx-auto space-y-3">
        <Alert tone="warning">Please sign in to see your account.</Alert>
        <Button as="link" to="/login" variant="brand">Log in</Button>
      </div>
    );
  }
  return (
    <div className="grid gap-6 lg:grid-cols-[220px_1fr]">
      <nav className="border border-nop-border rounded-sm bg-white overflow-hidden h-fit" aria-label="My account">
        <div className="px-3 py-2 bg-nop-head text-[12px] font-semibold uppercase tracking-wide text-gray-600">My account</div>
        {ACCOUNT_NAV.map((n) => (
          <NavLink
            key={n.to}
            to={n.to}
            end={n.end}
            className={({ isActive }) => `block px-3 py-2 text-[13px] border-t border-gray-100 ${isActive ? 'brand-text font-medium bg-gray-50' : 'hover:bg-gray-50'}`}
          >
            {n.label}
          </NavLink>
        ))}
      </nav>
      <div className="min-w-0">
        <h1 className="nop-page-title">{title}</h1>
        <PrototypeDefaults />
        {children}
      </div>
    </div>
  );
}

export function AccountInfo() {
  const { customer } = useProduct();
  return (
    <AccountLayout title="Customer info">
      <Panel>
        <KeyValue rows={[
          ['Name', `${customer?.firstName} ${customer?.lastName}`],
          ['E-mail', customer?.email],
          ['Phone', customer?.phone ?? '-'],
          ['Company', customer?.company ?? '-'],
          ['Roles', customer?.roles?.join(', ')],
          ['Credit limit', customer?.creditLimit ? money(customer.creditLimit, 'MWK') : '-'],
          customer?.acting && ['Acting session', `An agent at ${customer.acting.outlet} is acting for this customer`],
        ]}
        />
</Panel>
    </AccountLayout>
  );
}

export function AccountOrders() {
  const [orders, setOrders] = useState(null);
  useEffect(() => { api.get('/orders?mine=true').then(setOrders).catch(() => {}); }, []);
  return (
    <AccountLayout title="My orders">
      <Panel bodyClass="p-0">
        {!orders ? <Spinner /> : (
          <Grid
            columns={[
              { key: 'orderNumber', header: 'Order', render: (o) => <Link to={`/account/orders/${o.orderNumber}`} className="font-mono brand-text hover:underline">{o.orderNumber}</Link> },
              { key: 'placedOnUtc', header: 'Date', render: (o) => new Date(o.placedOnUtc).toLocaleString('en-GB') },
              { key: 'vendorName', header: 'Seller' },
              { key: 'fulfilment', header: 'Fulfilment', render: (o) => <Badge tone={o.fulfilment === 'pickup' ? 'amber' : 'blue'}>{o.fulfilment}</Badge> },
              { key: 'stage', header: 'Stage', render: (o) => <Badge tone={o.stage === 'Delivered' ? 'green' : 'slate'}>{o.stage}</Badge> },
              { key: 'paymentStatus', header: 'Payment', render: (o) => <Badge tone={o.paymentStatus === 'Paid' ? 'green' : 'amber'}>{o.paymentStatus}</Badge> },
              { key: 'total', header: 'Total', align: 'right', render: (o) => money(o.total, o.currency) },
            ]}
            rows={orders}
            rowKey={(o) => o.orderNumber}
            empty="You have not placed an order yet."
          />
        )}
      </Panel>
    </AccountLayout>
  );
}

/**
 * PRD-ORD-006 and PRD-ORD-008 on the storefront order page: the buyer decides what to do about a
 * shortfall, and orders the same things again.
 */
function PartialSupplyAndReorder({ order, onDone }) {
  const [proposals, setProposals] = useState([]);
  const [answer, setAnswer] = useState(null);

  const load = () => api.get('/orders/partial-supply?status=Open')
    .then((d) => setProposals((d.proposals ?? []).filter((p) => p.orderNumber === order.orderNumber)))
    .catch(() => setProposals([]));
  useEffect(() => { load(); }, [order.orderNumber]);

  const decide = async (proposal, decision) => {
    const res = await api.post(`/orders/partial-supply/${proposal.id}/decide`, { decision })
      .catch((err) => err.data ?? { ok: false, message: err.message });
    setAnswer(res?.ok === true
      ? (decision === 'accept'
        ? 'Thank you. We will send what is available and return the rest of your money.'
        : 'Your order has been cancelled and your money is being returned.')
      : (res?.message ?? 'That could not be done.'));
    load();
    if (onDone) onDone();
  };

  const reorder = async () => {
    const res = await api.post(`/orders/${order.orderNumber}/reorder`, {})
      .catch((err) => err.data ?? { ok: false, message: err.message });
    setAnswer(res?.ok === true
      ? `${res.added.length} item(s) are back in your basket${res.skipped.length > 0 ? `; ${res.skipped.length} could not be added` : ''}.`
      : (res?.message ?? 'The items could not be added.'));
  };

  return (
    <Panel title="Your choices">
      {answer && <Alert tone="info">{answer}</Alert>}
      {proposals.map((proposal) => (
        <div key={proposal.id} className="mb-3">
          <Alert tone="warning" title="Some items are not available">
            <ul className="text-[12.5px] mt-1 space-y-1">
              {(proposal.lines ?? []).map((line) => (
                <li key={line.id}>
                  {`${line.productName}: ${line.unavailableQty} of them, worth ${line.amount}`}
                </li>
              ))}
            </ul>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button variant="brand" size="sm" onClick={() => decide(proposal, 'accept')}>
                Send what is available
              </Button>
              <Button size="sm" onClick={() => decide(proposal, 'reject')}>
                Cancel the order instead
              </Button>
            </div>
          </Alert>
        </div>
      ))}
      <Button size="sm" onClick={reorder}>Order these items again</Button>
    </Panel>
  );
}

/**
 * PRD-ORD-004 on the storefront order page: the buyer cancels with a reason while nothing has been
 * fulfilled and the window the shop set is still open. The button is not offered otherwise.
 */
function CancelOrder({ order, onDone }) {
  const [state, setState] = useState(null);
  const [reasons, setReasons] = useState([]);
  const [reasonCode, setReasonCode] = useState('');
  const [comment, setComment] = useState('');
  const [answer, setAnswer] = useState(null);

  useEffect(() => {
    api.get(`/orders/${order.orderNumber}/cancellation`).then(setState).catch(() => setState(null));
    api.get('/orders/reason-codes').then((d) => setReasons(d.codes ?? [])).catch(() => setReasons([]));
  }, [order.orderNumber, order.stage]);

  const cancel = async () => {
    const res = await api.post(`/orders/${order.orderNumber}/cancel`, { reasonCode, comment: comment || null })
      .catch((err) => err.data ?? { ok: false, message: err.message });
    setAnswer(res);
    if (res?.ok === true && onDone) onDone();
  };

  if (!state?.ok) return null;
  const chosen = reasons.find((r) => r.code === reasonCode) ?? null;
  return (
    <Panel title="Cancel this order">
      {answer && (
        <Alert tone={answer.ok === true ? 'success' : 'warning'}>
          {answer.ok === true
            ? 'Your order has been cancelled. Any money you paid is returned to you.'
            : (answer.message ?? 'The order could not be cancelled.')}
        </Alert>
      )}
      {state.allowed !== true ? (
        <p className="text-[12.5px] text-nop-muted">{state.message}</p>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Why are you cancelling?">
              <Select aria-label="Why are you cancelling" value={reasonCode} onChange={(e) => setReasonCode(e.target.value)}>
                <option value="">Choose a reason</option>
                {reasons.map((r) => <option key={r.code} value={r.code}>{r.text}</option>)}
              </Select>
            </Field>
            {chosen?.commentRequired ? (
              <Field label="Tell us a little more">
                <Input aria-label="Tell us a little more" value={comment} onChange={(e) => setComment(e.target.value)} />
              </Field>
            ) : null}
          </div>
          <div className="mt-3">
            <Button variant="brand" size="sm" onClick={cancel} disabled={!reasonCode}>Cancel this order</Button>
          </div>
        </>
      )}
    </Panel>
  );
}

/**
 * PRD-ORD-002 on the storefront order page: the stage the shop shows customers, with its date,
 * and - where the shop asks for it - the button with which the buyer accepts a delivered order,
 * which is what lets the seller be paid.
 */
function OrderStageAndAcceptance({ order, onDone }) {
  const [stage, setStage] = useState(null);
  const [answer, setAnswer] = useState(null);

  useEffect(() => {
    api.get(`/orders/${order.orderNumber}/stage`).then(setStage).catch(() => setStage(null));
  }, [order.orderNumber, order.stage]);

  const accept = async () => {
    const res = await api.post(`/orders/${order.orderNumber}/accept`, {})
      .catch((err) => err.data ?? { ok: false, message: err.message });
    setAnswer(res);
    if (res?.ok === true && onDone) onDone();
  };

  if (!stage?.shown) return null;
  return (
    <Panel title="Where your order is">
      <KeyValue rows={[
        ['Stage', <Badge tone={stage.name === 'Delivered' ? 'green' : 'slate'}>{stage.name}</Badge>],
        ['Since', stage.changedOnUtc ? new Date(stage.changedOnUtc).toLocaleString('en-GB') : '-'],
      ]}
      />
      {answer && (
        <Alert tone={answer.ok === true ? 'success' : 'warning'} className="mt-3">
          {answer.ok === true
            ? 'Thank you. Your acceptance has been recorded.'
            : (answer.message ?? 'The order could not be accepted.')}
        </Alert>
      )}
      {order.stage === 'Delivered' && !answer?.ok && (
        <div className="mt-3">
          <Button variant="brand" size="sm" onClick={accept}>Accept this order</Button>
          <p className="mt-2 text-[11.5px] text-nop-muted">
            Accepting tells us the order arrived as it should, so the seller can be paid.
          </p>
        </div>
      )}
    </Panel>
  );
}

/**
 * PRD-LOG-017 on the storefront order page (section 11.1: "change address or instructions before
 * dispatch; holding charge due"). The form is only offered while nothing has left the warehouse
 * and the change window the client set is still open; a change that would change the delivery fee
 * is refused, and the amount owed for storage at an outlet is shown here as well as in the
 * reminders. PRD-LOG-016 adds the duty line where a connected system returns one.
 */
function DeliveryChanges({ order, onDone }) {
  const [address1, setAddress1] = useState(order.shippingAddress?.address1 ?? '');
  const [city, setCity] = useState(order.shippingAddress?.city ?? '');
  const [instructions, setInstructions] = useState(order.deliveryInstructions ?? '');
  const [answer, setAnswer] = useState(null);
  const [charge, setCharge] = useState(null);
  const [duty, setDuty] = useState(null);

  useEffect(() => {
    const shipment = order.shipments?.[0];
    if (shipment) {
      api.get(`/logistics/shipments/${shipment.id}/holding-charge`)
        .then(setCharge)
        .catch(() => setCharge(null));
    }
    api.get(`/logistics/orders/${order.id}/duty`).then(setDuty).catch(() => setDuty(null));
  }, [order.id, order.shipments]);

  const submit = async () => {
    const res = await api.post(`/logistics/orders/${order.id}/address-change`, {
      newAddress: address1 === (order.shippingAddress?.address1 ?? '') && city === (order.shippingAddress?.city ?? '')
        ? null
        : { ...(order.shippingAddress ?? {}), address1, city },
      newInstructions: instructions === (order.deliveryInstructions ?? '') ? null : instructions,
    }).catch((err) => err.data ?? { ok: false, message: err.message });
    setAnswer(res);
    if (res?.ok === true && onDone) onDone();
  };

  const dispatched = (order.shipments ?? []).some((s) => s.shippedDateUtc || s.readyForPickupDateUtc);

  return (
    <Panel title="Delivery details">
      {charge?.chargeable === true && (
        <Alert tone="warning" title="Storage charge due at collection">
          <p>{charge.message}</p>
          <p className="mt-1 text-[11.5px] text-nop-muted">
            Your parcel has been waiting {charge.daysAtOutlet} day(s). The first {charge.terms?.freeDays} are free.
          </p>
        </Alert>
      )}
      {duty?.shown === true && (
        <Alert tone="info" title="Import duty">
          {`${duty.amount} ${duty.currency ?? ''} was returned by ${duty.source}.`}
        </Alert>
      )}
      {answer && (
        <Alert tone={answer.ok === true ? 'success' : 'warning'}>
          {answer.ok === true
            ? 'Your delivery details have been changed.'
            : (answer.message ?? 'That change could not be made.')}
        </Alert>
      )}
      {dispatched ? (
        <p className="text-[12.5px] text-nop-muted">
          This order is already on its way, so the delivery address can no longer be changed.
        </p>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 mt-2">
            <Field label="Street address">
              <Input aria-label="Street address" value={address1} onChange={(e) => setAddress1(e.target.value)} />
            </Field>
            <Field label="City / town">
              <Input aria-label="City or town" value={city} onChange={(e) => setCity(e.target.value)} />
            </Field>
            <Field label="Instructions for the courier">
              <Input aria-label="Instructions for the courier" value={instructions} onChange={(e) => setInstructions(e.target.value)} />
            </Field>
          </div>
          <div className="mt-3">
            <Button variant="brand" size="sm" onClick={submit}>Save the delivery details</Button>
          </div>
          <p className="mt-2 text-[11.5px] text-nop-muted">
            A change that would change the delivery charge cannot be made here; please contact us.
          </p>
        </>
      )}
    </Panel>
  );
}

export function AccountOrderDetails() {
  const { orderNumber } = useParams();
  const [order, setOrder] = useState(null);
  const [tracking, setTracking] = useState(null);
  const [resumePayment, setResumePayment] = useState(null);
  const [pickupCode, setPickupCode] = useState(null);
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    api.get(`/orders/${orderNumber}`).then(async (o) => {
      setOrder(o);
      const t = o.shipments?.[0]?.trackingNumber;
      if (t) setTracking(await api.get(`/tracking/${t}`));
      // an interrupted payment can be completed from here (CHK-008)
      api.get(`/checkout-area/orders/${orderNumber}/resume-payment`).then(setResumePayment).catch(() => {});
      api.get(`/checkout-area/orders/${orderNumber}/pickup-code`).then(setPickupCode).catch(() => {});
    }).catch(() => {});
  }, [orderNumber]);
  useEffect(load, [load]);

  if (!order) return <AccountLayout title="Order"><Spinner /></AccountLayout>;

  return (
    <AccountLayout title={`Order ${order.orderNumber}`}>
      <div className="space-y-4">
        {resumePayment?.canCompletePayment && (
          <Alert tone="warning" title="Your payment has not been completed">
            <p>
              This order is waiting for payment of {money(resumePayment.total, resumePayment.currency)}.
              You can finish paying now, with the same reference.
            </p>
            <div className="mt-2">
              <Button
                variant="brand"
                size="sm"
                onClick={async () => {
                  const res = await api.post('/payments/retry', { orderNumber: order.orderNumber });
                  setNotice(res.ok === false
                    ? (res.message ?? 'The payment could not be started again.')
                    : 'The payment has been started again. Follow the prompt on your phone or at the counter.');
                }}
              >
                Complete the payment
              </Button>
            </div>
          </Alert>
        )}
        {notice && <Alert tone="info">{notice}</Alert>}

        <Panel title="Order information">
          <KeyValue rows={[
            ['Order number', <span className="font-mono">{order.orderNumber}</span>],
            ['Checkout reference', <span className="font-mono">{order.checkoutReference}</span>],
            ['Placed', new Date(order.placedOnUtc).toLocaleString('en-GB')],
            ['Seller', order.vendorName],
            ['Stage', <Badge tone={order.stage === 'Delivered' ? 'green' : 'slate'}>{order.stage}</Badge>],
            ['Payment', (
              <span className="flex flex-wrap items-center gap-2">
                <Badge tone={order.paymentStatus === 'Paid' ? 'green' : 'amber'}>{order.paymentStatus} · {order.paymentMethodSystemName}</Badge>
                {order.paymentStatus !== 'Paid' && (
                  <Link to={`/payment-status/${order.orderNumber}`} className="text-[12.5px] brand-text hover:underline">
                    payment status and retry
                  </Link>
                )}
              </span>
            )],
            ['Fulfilment', order.fulfilment === 'pickup' ? `Collection at ${order.pickupPoint?.name}` : 'Home delivery'],
            ['Total', money(order.total, order.currency)],
          ]}
          />
          {order.siblings.length > 0 && (
            <div className="mt-3 pt-3 border-t border-nop-border">
              <div className="text-[12.5px] font-semibold mb-1.5">Other sub-orders of this checkout</div>
              <ul className="text-[12.5px] space-y-1">
                {order.siblings.map((s) => (
                  <li key={s.orderNumber} className="flex items-center gap-2">
                    <Link to={`/account/orders/${s.orderNumber}`} className="font-mono brand-text hover:underline">{s.orderNumber}</Link>
                    <span className="text-nop-muted">{s.vendorName} · {s.stage}</span>
                    <span className="ml-auto">{money(s.total, order.currency)}</span>
                  </li>
                ))}
              </ul>
</div>
          )}
        </Panel>

        <OfflinePaymentConfirmation orderNumber={order.orderNumber} onDone={load} />
        <OrderRefunds orderNumber={order.orderNumber} currency={order.currency} />

        {order.hasPickupCode && (
          <Panel title="Collection">
            <Alert tone={pickupCode?.status === 'Used' ? 'success' : (pickupCode?.status === 'Locked' ? 'warning' : 'info')}>
              {pickupCode?.status === 'Used'
                ? 'This order has been collected: the code was used at the outlet.'
                : pickupCode?.status === 'Locked'
                  ? 'Too many wrong codes were entered. Bring something with your name on it and the staff will check who you are.'
                  : `Bring your ${pickupCode?.method === 'QR' ? 'QR code' : 'order code'} to ${order.pickupPoint?.name}. It is single use and was sent to you.`}
            </Alert>
            {pickupCode && (
              <KeyValue
                className="mt-3"
                rows={[
                  ['How you will be identified', pickupCode.method === 'QR' ? 'A QR code' : 'An order code'],
                  ['Where', pickupCode.outlet ? `${pickupCode.outlet.name}, ${pickupCode.outlet.city}` : '-'],
                  ['Sent to you', pickupCode.sentOnUtc ? new Date(pickupCode.sentOnUtc).toLocaleString('en-GB') : 'not yet'],
                  ['Collected', pickupCode.usedOnUtc ? new Date(pickupCode.usedOnUtc).toLocaleString('en-GB') : 'not yet'],
                ]}
              />
            )}
            <p className="mt-2 text-[11.5px] text-nop-muted">
              We keep only a scrambled copy of the code, so nobody here can read it back to you.
            </p>
</Panel>
        )}

        <OrderStageAndAcceptance order={order} onDone={load} />

        <CancelOrder order={order} onDone={load} />

        <PartialSupplyAndReorder order={order} onDone={load} />

        <DeliveryChanges order={order} onDone={load} />

        <Panel title="Products" bodyClass="p-0">
          <Grid
            columns={[
              { key: 'productName', header: 'Product' },
              { key: 'sku', header: 'SKU', render: (i) => <span className="font-mono text-[12px]">{i.sku}</span> },
              { key: 'quantity', header: 'Qty', align: 'right' },
              { key: 'unitPrice', header: 'Unit price', align: 'right', render: (i) => money(i.unitPrice, order.currency) },
              { key: 'subtotal', header: 'Total', align: 'right', render: (i) => money(i.subtotal, order.currency) },
            ]}
            rows={order.items}
            rowKey={(i) => i.id}
          />
        </Panel>

        {tracking && (
          <Panel title="Tracking" subtitle={`${tracking.carrier} · ${tracking.trackingNumber}`}>
            <ol className="relative border-l border-nop-border ml-2 space-y-3">
              {tracking.events.map((e) => (
                <li key={e.id} className="pl-4">
                  <span className="absolute -left-[5px] mt-1.5 size-2.5 rounded-full bg-nop-blue" />
                  <div className="text-[13px] font-medium">{e.description}</div>
                  <div className="text-[12px] text-nop-muted">{e.location} · {new Date(e.occurredOnUtc).toLocaleString('en-GB')} · {e.code}</div>
                </li>
              ))}
            </ol>
          </Panel>
        )}
      </div>
    </AccountLayout>
  );
}

export function AccountAddresses() {
  const { customer } = useProduct();
  return (
    <AccountLayout title="Addresses">
      <Panel>
        {(customer?.addresses ?? []).length === 0 ? (
          <Alert tone="info">No address has been saved yet.</Alert>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2">
            {customer.addresses.map((a, i) => (
              <li key={i} className="border border-nop-border rounded-sm p-3 text-[13px]">
                <div className="font-medium">{a.firstName} {a.lastName}</div>
                <div className="text-nop-muted">{a.addressLine1}</div>
                {a.landmark && <div className="text-nop-muted">Landmark: {a.landmark}</div>}
                <div className="text-nop-muted">{a.city}{a.county ? `, ${a.county}` : ''}{a.country ? `, ${a.country}` : ''}</div>
                {a.phone && <div className="text-nop-muted">{a.phone}</div>}
              </li>
            ))}
          </ul>
        )}
</Panel>
    </AccountLayout>
  );
}

/**
 * PRD-MKT section 11.1, My account: the reward-point balance and history (MKT-003) and the
 * referral link with the status of each referral (MKT-013).
 */
export function AccountRewards() {
  const [points, setPoints] = useState(null);
  const [referrals, setReferrals] = useState(null);

  useEffect(() => {
    api.get('/marketing/my/reward-points').then(setPoints).catch(() => setPoints({ shown: false }));
    api.get('/marketing/my/referrals').then(setReferrals).catch(() => setReferrals({ shown: false }));
  }, []);

  return (
    <AccountLayout title="Points and recommendations">
      {points === null ? <Spinner /> : null}
      <Panel title="My points">
        {points?.shown === true ? (
          <>
            <p className="text-[15px] mb-3">
              {`You have `}
              <span className="font-semibold">{points.balance}</span>
              {` points.`}
            </p>
            <table className="w-full text-[13px]">
              <thead className="bg-nop-head text-[12.5px] text-gray-600">
                <tr>
                  <th className="text-left px-3 py-2 font-medium">When</th>
                  <th className="text-left px-3 py-2 font-medium">What for</th>
                  <th className="text-right px-3 py-2 font-medium">Points</th>
                  <th className="text-left px-3 py-2 font-medium">Good until</th>
                </tr>
              </thead>
              <tbody>
                {(points.history ?? []).map((row, index) => (
                  <tr key={`${row.createdOnUtc}-${index}`} className="border-t border-nop-border">
                    <td className="px-3 py-2">{row.createdOnUtc ? new Date(row.createdOnUtc).toLocaleDateString() : '-'}</td>
                    <td className="px-3 py-2">{row.message}</td>
                    <td className="px-3 py-2 text-right">{row.points}</td>
                    <td className="px-3 py-2">{row.endDateUtc ? new Date(row.endDateUtc).toLocaleDateString() : 'no end date'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        ) : (
          <p className="text-[13px] text-nop-muted">Points are not switched on for this shop.</p>
        )}
      </Panel>

      <Panel title="Recommend us" className="mt-4">
        {referrals?.shown === true ? (
          <>
            <p className="text-[13px] mb-2">Share this link. When someone buys for the first time, you earn points.</p>
            <div className="font-mono text-[13px] border border-nop-border bg-nop-head px-3 py-2" aria-label="My referral link">
              {referrals.link}
            </div>
            <table className="w-full text-[13px] mt-3">
              <thead className="bg-nop-head text-[12.5px] text-gray-600">
                <tr>
                  <th className="text-left px-3 py-2 font-medium">When</th>
                  <th className="text-left px-3 py-2 font-medium">Where it stands</th>
                  <th className="text-right px-3 py-2 font-medium">Points</th>
                </tr>
              </thead>
              <tbody>
                {(referrals.referrals ?? []).map((row, index) => (
                  <tr key={`${row.createdOnUtc}-${index}`} className="border-t border-nop-border">
                    <td className="px-3 py-2">{row.createdOnUtc ? new Date(row.createdOnUtc).toLocaleDateString() : '-'}</td>
                    <td className="px-3 py-2">{row.status}</td>
                    <td className="px-3 py-2 text-right">{row.pointsAwarded ?? 0}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        ) : (
          <p className="text-[13px] text-nop-muted">Recommendations are not switched on for this shop.</p>
        )}
      </Panel>
    </AccountLayout>
  );
}

/** PRD-SRC-010: the wish list, its named lists, the share by e-mail and the move to the cart. */
export function AccountWishlist() {
  const { refreshCart } = useProduct();
  const [data, setData] = useState(null);
  const [notice, setNotice] = useState(null);
  const [picked, setPicked] = useState([]);
  const [share, setShare] = useState({ to: '', message: '' });
  const [listName, setListName] = useState('');

  const load = useCallback(() => {
    api.get('/search/wishlist').then(setData).catch(() => setData({ ok: false, items: [] }));
  }, []);
  useEffect(load, [load]);

  const toCart = async () => {
    const res = await api.post('/search/wishlist/to-cart', { itemIds: picked })
      .catch((err) => ({ ok: false, message: err.message }));
    await refreshCart();
    setNotice(res.ok === true
      ? `${res.added.length} item(s) went to your shopping cart${res.removedFromWishlist.length > 0 ? ' and left the wish list' : ''}.`
      : (res.message ?? 'Nothing was added.'));
    setPicked([]);
    load();
  };

  const sendList = async () => {
    const res = await api.post('/search/wishlist/email', share)
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true ? 'Your wish list has been sent.' : (res.message ?? 'It was not sent.'));
    if (res.ok === true) setShare({ to: '', message: '' });
  };

  const createList = async () => {
    const res = await api.post('/search/wishlist/lists', { name: listName })
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true ? `The list "${listName}" was created.` : (res.message ?? 'It was not created.'));
    if (res.ok === true) setListName('');
    load();
  };

  return (
    <AccountLayout title="Wishlist">
      {notice && <Alert tone="success">{notice}</Alert>}
      {data === null ? <Spinner /> : null}
      {data && data.items.length === 0 ? (
        <Alert tone="info" title="Your wishlist is empty">
          Items you save to your wishlist will appear here. You can also save items for later from the shopping cart.
        </Alert>
      ) : null}
      {data && data.items.length > 0 && (
        <div className="space-y-3">
          <table className="w-full border-collapse text-[13px]">
            <thead>
              <tr className="bg-nop-head text-left">
                <th className="p-2 w-8" />
                <th className="p-2">Product</th>
                <th className="p-2">Price</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((item) => (
                <tr key={item.itemId} className="border-t border-nop-border">
                  <td className="p-2">
                    <input
                      type="checkbox"
                      aria-label={`Choose ${item.name}`}
                      className="size-4"
                      checked={picked.includes(item.itemId)}
                      onChange={(e) => setPicked(e.target.checked
                        ? [...picked, item.itemId]
                        : picked.filter((x) => x !== item.itemId))}
                    />
                  </td>
                  <td className="p-2">
                    <Link to={`/product/${item.id}`} className="brand-text hover:underline">{item.name}</Link>
                  </td>
                  <td className="p-2">{item.callForPrice ? 'Call for price' : item.finalPrice}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Button variant="brand" onClick={toCart} disabled={picked.length === 0}>Add to cart</Button>
          {data.moveToCart && (
            <p className="text-[12px] text-nop-muted">
              Items you add to the cart leave your wish list.
            </p>
          )}
        </div>
      )}
      {data?.emailAFriend && (
        <div className="mt-5 border-t border-nop-border pt-3 space-y-2">
          <h2 className="text-[15px] font-medium">Send your wish list to a friend</h2>
          <input
            className="w-full max-w-sm border border-nop-border px-2 py-1.5 text-[13px]"
            placeholder="Their e-mail address"
            aria-label="Their e-mail address"
            value={share.to}
            onChange={(e) => setShare({ ...share, to: e.target.value })}
          />
          <textarea
            className="w-full max-w-sm border border-nop-border px-2 py-1.5 text-[13px]"
            rows={2}
            placeholder="A message (optional)"
            aria-label="A message"
            value={share.message}
            onChange={(e) => setShare({ ...share, message: e.target.value })}
          />
          <Button onClick={sendList} disabled={!share.to}>Send wish list</Button>
        </div>
      )}
      {data?.multiple && (
        <div className="mt-5 border-t border-nop-border pt-3 space-y-2">
          <h2 className="text-[15px] font-medium">Your lists</h2>
          <ul className="text-[13px] list-disc pl-5">
            {(data.lists ?? []).map((l) => <li key={l.id}>{l.name}</li>)}
          </ul>
          <input
            className="w-full max-w-sm border border-nop-border px-2 py-1.5 text-[13px]"
            placeholder="A name for a new list"
            aria-label="A name for a new list"
            value={listName}
            onChange={(e) => setListName(e.target.value)}
          />
          <Button onClick={createList} disabled={!listName}>Create list</Button>
        </div>
      )}
    </AccountLayout>
  );
}

/** PRD-SRC-011: the searches the shopper saved and the products they watch. */
export function AccountSavedSearches() {
  const [data, setData] = useState(null);
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    api.get('/search/saved-searches').then(setData).catch(() => setData({ savedSearches: [], watches: [] }));
  }, []);
  useEffect(load, [load]);

  const stop = async (token) => {
    const res = await api.post('/search/alerts/stop', { token })
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true ? `That ${res.stopped} was stopped.` : (res.message ?? 'Nothing was stopped.'));
    load();
  };

  if (data === null) return <AccountLayout title="Saved searches and watches"><Spinner /></AccountLayout>;
  return (
    <AccountLayout title="Saved searches and watches">
      {notice && <Alert tone="success">{notice}</Alert>}
      <h2 className="text-[15px] font-medium mb-2">Saved searches</h2>
      {(data.savedSearches ?? []).length === 0 ? (
        <Alert tone="info">
          You have not saved a search yet. Run a search and choose "save this search" to be told about new matches.
        </Alert>
      ) : (
        <ul className="divide-y divide-gray-100 text-[13px] border border-nop-border">
          {data.savedSearches.map((row) => (
            <li key={row.id} className="px-3 py-2 flex items-center justify-between gap-2">
              <span>
                {row.name}
                {row.stopped === true && <span className="text-nop-muted"> (stopped)</span>}
              </span>
              {row.stopped !== true && (
                <button type="button" className="underline text-[12px] text-nop-muted" onClick={() => stop(row.unsubscribeToken)}>
                  Stop telling me
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <h2 className="text-[15px] font-medium mt-5 mb-2">Products you watch</h2>
      {(data.watches ?? []).length === 0 ? (
        <Alert tone="info">You are not watching a product. Open a product and choose "tell me when the price drops".</Alert>
      ) : (
        <ul className="divide-y divide-gray-100 text-[13px] border border-nop-border">
          {data.watches.map((row) => (
            <li key={row.id} className="px-3 py-2 flex items-center justify-between gap-2">
              <Link to={`/product/${row.productId}`} className="brand-text hover:underline">
                {`Product #${row.productId}`}
              </Link>
              {row.stopped !== true && (
                <button type="button" className="underline text-[12px] text-nop-muted" onClick={() => stop(row.unsubscribeToken)}>
                  Stop telling me
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </AccountLayout>
  );
}

/** PRD-SRC-012: the shopper's own recent searches, each one removable. */
export function AccountSearchHistory() {
  const [data, setData] = useState(null);

  const load = useCallback(() => {
    api.get('/search/history').then(setData).catch(() => setData({ shown: false, items: [] }));
  }, []);
  useEffect(load, [load]);

  const remove = async (keyword) => {
    await api.del(`/search/history/${encodeURIComponent(keyword)}`).catch(() => null);
    load();
  };

  if (data === null) return <AccountLayout title="Recent searches"><Spinner /></AccountLayout>;
  return (
    <AccountLayout title="Recent searches">
      {data.shown !== true ? (
        <Alert tone="info">This shop does not keep a search history.</Alert>
      ) : (data.items.length === 0 ? (
        <Alert tone="info">You have not searched for anything yet.</Alert>
      ) : (
        <ul className="divide-y divide-gray-100 text-[13px] border border-nop-border">
          {data.items.map((item) => (
            <li key={item.id} className="px-3 py-2 flex items-center justify-between gap-2">
              <Link to={`/search?q=${encodeURIComponent(item.keyword)}`} className="brand-text hover:underline">
                {item.keyword}
              </Link>
              <button type="button" className="underline text-[12px] text-nop-muted" onClick={() => remove(item.keyword)}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      ))}
    </AccountLayout>
  );
}


/**
 * PAY-009 (AC-PAY-009-02-01): the balance the shopper holds in the shop and every movement of it.
 * The wallet only becomes a way to pay once the client has chosen a spend model (decision WAL-01).
 */
export function AccountWallet() {
  const [view, setView] = useState(null);
  const [form, setForm] = useState({ amount: '', method: '' });
  const [methods, setMethods] = useState([]);
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    api.get('/payments/wallet').then(setView).catch(() => setView({ ok: false }));
    api.get('/payments/methods').then((m) => setMethods(m.available ?? [])).catch(() => setMethods([]));
  }, []);
  useEffect(load, [load]);

  const topUp = async () => {
    const res = await api.post('/payments/wallet/top-up', {
      amount: Number(form.amount),
      paymentMethodSystemName: form.method || methods[0]?.systemName,
      paymentData: { phone: '265880000001' },
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'warning', text: res.message ?? 'The top-up did not start.' }); return; }
    setNotice({
      tone: 'info',
      text: `Your top-up is with ${form.method || methods[0]?.name}. ${res.balanceRisesWhen === undefined ? '' : 'Your balance goes up once that payment goes through.'}`,
    });
    setForm({ ...form, amount: '' });
    load();
  };

  return (
    <AccountLayout title="Wallet">
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      {!view ? <Spinner /> : view.ok !== true || view.enabled !== true ? (
        <Alert tone="info">This shop does not offer a wallet.</Alert>
      ) : (
        <>
          <Panel title="My balance">
            <KeyValue rows={[
              ['Balance', `${view.currencyCode ?? ''} ${view.balance}`],
              view.held > 0 ? ['Held for an order being placed', `${view.currencyCode ?? ''} ${view.held}`] : null,
              ['Available to spend', `${view.currencyCode ?? ''} ${view.available}`],
              ['How it can be spent', view.spendModel === 'a'
                ? 'On a whole order, as a way to pay'
                : view.spendModel === 'b'
                  ? 'Taken off the total of any order, with the rest paid another way'
                  : 'Not yet decided by the shop'],
            ]}
            />
          </Panel>

          <Panel title="Top up">
            <div className="grid gap-3 md:grid-cols-3">
              <Field label="Amount">
                <Input value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
              </Field>
              <Field label="Pay with">
                <Select value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value })}>
                  <option value="">Choose a way to pay</option>
                  {methods.filter((m) => m.systemName !== 'Payments.Wallet').map((m) => (
                    <option key={m.systemName} value={m.systemName}>{m.name}</option>
                  ))}
                </Select>
              </Field>
              <div className="flex items-end"><Button variant="brand" onClick={topUp}>Top up</Button></div>
            </div>
            <p className="text-[12.5px] text-nop-muted mt-2">
              Your balance goes up only when the top-up payment has gone through.
            </p>
          </Panel>

          <Panel title="Every movement" bodyClass="p-0">
            {view.entries.length === 0
              ? <p className="p-4 text-[13px] text-nop-muted">Nothing has moved yet.</p>
              : (
                <ul className="divide-y divide-gray-100">
                  {view.entries.map((entry) => (
                    <li key={entry.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-[13px]">
                      <Badge tone={entry.type === 'Spend' ? 'slate' : 'green'}>{entry.type}</Badge>
                      <span className="font-medium">{view.currencyCode ?? ''} {entry.amount}</span>
                      <span className="text-nop-muted">{entry.reference}</span>
                      <span className="ml-auto text-[12px] text-nop-muted">
                        {new Date(entry.createdOnUtc).toLocaleString('en-GB')}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
          </Panel>
        </>
      )}
    </AccountLayout>
  );
}

/**
 * PAY-033 (AC-PAY-033-02-01 and AC-PAY-033-02-02): the statement of a buyer who buys on account -
 * what is open, what is overdue, and who to pay where a lender has bought the invoice.
 */
export function AccountStatement() {
  const [view, setView] = useState(null);
  useEffect(() => {
    api.get('/payments/my/statement').then(setView).catch(() => setView({ ok: false }));
  }, []);

  return (
    <AccountLayout title="Statement">
      {!view ? <Spinner /> : view.ok !== true || view.statement.length === 0 ? (
        <Alert tone="info">You have nothing outstanding on account.</Alert>
      ) : (
        <>
          <Panel title="What is outstanding">
            <KeyValue rows={[
              ['Open in all', String(view.openTotal)],
              ['Of that, overdue', String(view.overdueTotal)],
            ]}
            />
          </Panel>
          <Panel title="Invoices" bodyClass="p-0">
            <ul className="divide-y divide-gray-100">
              {view.statement.map((line) => (
                <li key={line.receivableId} className="px-4 py-3 text-[13px]">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="font-mono">{line.invoiceId}</span>
                    {line.orderNumber && <span className="text-nop-muted">order {line.orderNumber}</span>}
                    <Badge tone={line.status === 'Settled' ? 'green' : line.overdue ? 'red' : 'amber'}>
                      {line.status === 'Settled' ? 'paid' : line.overdue ? 'overdue' : 'open'}
                    </Badge>
                    <span className="ml-auto font-medium">{line.openAmount} of {line.amount}</span>
                  </div>
                  <div className="text-[12.5px] text-nop-muted mt-1">
                    {line.dueDate ? `Due ${line.dueDate}. ` : 'No payment terms are set yet. '}
                    Pay {line.payTo.name ?? 'the shop'}
                    {line.payTo.type === 'Lender' ? ' - this invoice has been financed, so pay the lender, not the seller' : ''}
                    {line.payTo.remitToDetails ? `: ${line.payTo.remitToDetails}` : ''}
                  </div>
                </li>
              ))}
            </ul>
          </Panel>
        </>
      )}
    </AccountLayout>
  );
}

/**
 * PRD-EGV section 11.1, My account - Applications: the status of each application, its history,
 * the reason of any rejection or resubmission request, the appointment and the shipment tracking,
 * and the upload for a replacement document (AC-EGV-002-04-01).
 */
export function AccountApplications() {
  const [list, setList] = useState(null);
  const [selected, setSelected] = useState(null);
  const [detail, setDetail] = useState(null);
  const [message, setMessage] = useState(null);

  const load = () => { api.get('/egov/applications/mine').then(setList).catch(() => {}); };
  useEffect(load, []);
  useEffect(() => {
    if (!selected) { setDetail(null); return; }
    api.get(`/egov/applications/${selected}`).then(setDetail).catch(() => {});
    api.get(`/egov/delivery/tracking?applicationId=${selected}`).then(() => {}).catch(() => {});
  }, [selected, message]);

  const upload = async (productAttributeMappingId) => {
    const out = await api.post(`/egov/applications/${selected}/upload`, {
      productAttributeMappingId,
      fileName: 'replacement.pdf',
      contentType: 'application/pdf',
      contentBase64: btoa('%PDF-1.4 replacement'),
    }).catch((err) => ({ ok: false, message: err.message }));
    setMessage(out.ok ? 'Your new copy was uploaded and your application is back under review.' : out.message);
  };

  return (
    <AccountLayout title="Applications">
      {message && <Alert tone="info">{message}</Alert>}
      {list?.featureOff === true && <Alert tone="info">Government services are not available in this shop.</Alert>}
      <Panel bodyClass="p-0">
        {!list ? <Spinner /> : (
          <Grid
            dense
            columns={[
              { key: 'id', header: 'Application', align: 'right' },
              { key: 'statusText', header: 'Status', render: (r) => r.statusText ?? r.status },
              { key: 'issuedReference', header: 'Issued reference', render: (r) => r.issuedReference ?? '-' },
              {
                key: 'actions',
                header: '',
                render: (r) => <Button size="sm" onClick={() => setSelected(r.id)}>Open</Button>,
              },
            ]}
            rows={list.applications ?? []}
            rowKey={(r) => r.id}
          />
        )}
      </Panel>
      {detail?.ok && (
        <>
          <Panel title={`Application ${selected}`} subtitle={detail.application.statusText}>
            <KeyValue rows={[
              ['Status', detail.application.status],
              ['Fee', detail.application.feeAmount],
              ['Issued reference', detail.application.issuedReference ?? 'not issued yet'],
              ['Appointment', detail.appointment ? `booked (${detail.appointment.status})` : 'none'],
              ['Tracking number', detail.shipment?.trackingNumber ?? 'none yet'],
            ]}
            />
          </Panel>
          <Panel title="Your documents" bodyClass="p-0">
            <Grid
              dense
              columns={[
                { key: 'name', header: 'Document' },
                { key: 'version', header: 'Version', align: 'right' },
                { key: 'status', header: 'Status' },
                { key: 'reason', header: 'What the agency said', render: (r) => r.reason ?? '-' },
                {
                  key: 'actions',
                  header: '',
                  render: (r) => (r.status === 'Rejected'
                    ? <Button size="sm" onClick={() => upload(r.productAttributeMappingId ?? r.id)}>Upload a new copy</Button>
                    : null),
                },
              ]}
              rows={detail.documents ?? []}
              rowKey={(r) => r.id}
            />
          </Panel>
          <Panel title="What has happened" bodyClass="p-0">
            <Grid
              dense
              columns={[
                { key: 'atUtc', header: 'When' },
                { key: 'status', header: 'Status' },
                { key: 'reason', header: 'Reason', render: (r) => r.reason ?? r.note ?? '-' },
              ]}
              rows={detail.history ?? []}
              rowKey={(r, i) => `${r.atUtc}-${i}`}
            />
          </Panel>
        </>
      )}
    </AccountLayout>
  );
}
