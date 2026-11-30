// DefaultClean storefront - the payment pages.
//
// The status page is where a shopper goes when they are not sure whether their payment went
// through: what the payment is doing now, what to do next, a button to try again where that is
// allowed, every attempt that has been made, and who to contact. The waiting page is what a
// mobile-money push shows while the handset has not answered yet, with the QR code where the
// provider offers one. The instructions page carries the reference a bank transfer or a counter
// payment is made against.

import React, { useCallback, useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { api } from '../../lib/api.js';
import {
  Alert, Badge, Button, Field, Grid, Input, KeyValue, Panel, Spinner,
} from '../../ui/nop/kit.jsx';

const when = (v) => (v ? new Date(v).toLocaleString('en-GB') : '');

const TONE = {
  Paid: 'green', Pending: 'amber', Authorized: 'blue', Refunded: 'slate', Voided: 'slate',
};

export function PaymentStatus() {
  const { orderNumber } = useParams();
  const [status, setStatus] = useState(null);
  const [phone, setPhone] = useState('');
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api.get(`/payments/status/${orderNumber}`)
      .then(setStatus)
      .catch((err) => setStatus({ ok: false, message: err.message ?? 'That order could not be found.' }));
  }, [orderNumber]);
  useEffect(load, [load]);

  const retry = async () => {
    setBusy(true);
    const res = await api.post('/payments/retry', { orderNumber, paymentData: { phone: phone || undefined } })
      .catch((err) => ({ ok: false, message: err.message }));
    setBusy(false);
    if (res.ok !== true) {
      setNotice({ tone: 'warning', text: res.message ?? 'The payment could not be started again.' });
      return;
    }
    setNotice({
      tone: 'info',
      text: res.customerAction ?? 'The payment has been started again. This page shows the result as soon as it arrives.',
    });
    load();
  };

  if (!status) return <Spinner label="Checking your payment" />;
  if (status.ok !== true) {
    return (
      <div className="max-w-xl mx-auto space-y-3">
        <h1 className="nop-page-title">Payment status</h1>
        <Alert tone="warning">{status.message}</Alert>
        <Button as="link" to="/account/orders" variant="brand">My orders</Button>
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto space-y-4">
      <h1 className="nop-page-title">Payment for order {status.orderNumber}</h1>

      <Panel>
        <div className="flex flex-wrap items-center gap-3">
          <Badge tone={TONE[status.paymentStatus] ?? 'amber'}>{status.paymentStatus}</Badge>
          {status.checkoutReference && (
            <span className="text-[12.5px] text-nop-muted">
              Checkout reference <span className="font-mono">{status.checkoutReference}</span>
            </span>
          )}
        </div>
        {status.message && <p className="text-[13.5px] text-store-text mt-3">{status.message}</p>}
        {status.nextStep && <p className="text-[12.5px] text-nop-muted mt-1">{status.nextStep}</p>}
      </Panel>

      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      {status.retry?.allowed === true ? (
        <Panel title="Try the payment again" subtitle="The order and its reference stay the same.">
          <div className="space-y-3 max-w-sm">
            <Field label="Mobile money number" hint="leave empty to use the number on the order">
              <Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="265880000000" />
            </Field>
            <Button variant="brand" onClick={retry} disabled={busy}>
              {busy ? 'Starting the payment' : 'Try again'}
            </Button>
          </div>
        </Panel>
      ) : (
        status.retry?.message && <Alert tone="warning">{status.retry.message}</Alert>
      )}

      <Panel title="Attempts" bodyClass="p-0">
        <Grid
          dense
          columns={[
            { key: 'attemptNo', header: 'Attempt' },
            { key: 'status', header: 'Result', render: (a) => <Badge tone={a.status === 'Successful' ? 'green' : a.status === 'Failed' ? 'red' : 'amber'}>{a.status}</Badge> },
            { key: 'providerRef', header: 'Provider reference', render: (a) => <span className="font-mono text-[12px]">{a.providerRef ?? '-'}</span> },
            { key: 'createdOnUtc', header: 'Started', render: (a) => when(a.createdOnUtc) },
          ]}
          rows={status.attempts}
          rowKey={(a) => `${a.attemptNo}-${a.providerRef ?? ''}`}
          empty="No attempt has been recorded for this order."
        />
      </Panel>

      <Panel title="Need help?">
        {status.supportContact?.value
          ? <p className="text-[13px]">Contact us on {status.supportContact.value} and quote order {status.orderNumber}.</p>
          : (
            <p className="text-[13px] text-nop-muted">
              A support contact has not been set for this shop yet. Quote order {status.orderNumber} when you get in
              touch.
            </p>
          )}
        <div className="mt-3 flex gap-2">
          <Button as="link" to={`/account/orders/${status.orderNumber}`}>Order details</Button>
          <Button as="link" to="/account/orders">My orders</Button>
        </div>
      </Panel>
    </div>
  );
}

/* ============================================= PRD-PAY-004 the mobile-money wait ====== */

export function MobileMoneyWaiting() {
  const { providerRef } = useParams();
  const [state, setState] = useState(null);
  const [qr, setQr] = useState(null);
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    api.get(`/payments/mobile/waiting/${providerRef}`)
      .then(setState)
      .catch((err) => setState({ ok: false, message: err.message ?? 'That payment could not be found.' }));
  }, [providerRef]);
  useEffect(load, [load]);

  // the page follows the push until the provider answers
  useEffect(() => {
    if (!state?.ok || state.status === 'Successful' || state.status === 'Failed') return undefined;
    const timer = setInterval(load, 4000);
    return () => clearInterval(timer);
  }, [state?.ok, state?.status, load]);

  const showQr = async () => {
    const res = await api.post('/payments/mobile/qr', { transactionId: state.transactionId ?? null })
      .catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'warning', text: res.message ?? 'This provider does not offer a QR code.' }); return; }
    setQr(res);
  };

  if (!state) return <Spinner label="Waiting for the provider" />;
  if (state.ok !== true) {
    return (
      <div className="max-w-xl mx-auto space-y-3">
        <h1 className="nop-page-title">Mobile money</h1>
        <Alert tone="warning">{state.message}</Alert>
        <Button as="link" to="/account/orders" variant="brand">My orders</Button>
      </div>
    );
  }

  const done = state.status === 'Successful';
  const failed = state.status === 'Failed';
  return (
    <div className="max-w-xl mx-auto space-y-4">
      <h1 className="nop-page-title">
        {done ? 'Payment received' : failed ? 'Payment not completed' : 'Check your phone'}
      </h1>

      <Panel>
        <div className="flex flex-wrap items-center gap-3">
          <Badge tone={done ? 'green' : failed ? 'red' : 'amber'}>{state.status}</Badge>
          <span className="text-[13px]">{state.provider}</span>
          <span className="ml-auto font-medium">{state.amount} {state.currency}</span>
        </div>
        {!done && !failed && (
          <>
            <p className="text-[13.5px] mt-3">{state.customerAction ?? 'A payment request has been sent to your phone.'}</p>
            <div className="mt-3 flex items-center gap-2 text-[12.5px] text-nop-muted" role="status">
              <span className="size-2 rounded-full bg-amber-500 animate-pulse" />
              This page updates on its own as soon as the provider answers.
            </div>
          </>
        )}
        {state.message && <p className="text-[13px] text-store-text mt-2">{state.message}</p>}
      </Panel>

      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      {!done && !failed && state.supportsQr && (
        <Panel title="Or pay by scanning a code" subtitle="Open your wallet app and scan.">
          {qr || state.qrPayload ? (
            <div className="space-y-2">
              <div className="font-mono text-[12px] break-all border border-nop-border rounded-sm bg-gray-50 p-3">
                {qr?.qrPayload ?? state.qrPayload}
              </div>
              <div className="text-[12.5px] text-nop-muted">
                Payment reference <span className="font-mono">{qr?.reference ?? state.paymentReference}</span>
              </div>
            </div>
          ) : <Button onClick={showQr}>Show the QR code</Button>}
        </Panel>
      )}

      {state.orderNumbers.length > 0 && (
        <Panel title="Your order">
          <ul className="text-[13px] space-y-1">
            {state.orderNumbers.map((orderNumber) => (
              <li key={orderNumber} className="flex items-center gap-3">
                <Link to={`/account/orders/${orderNumber}`} className="font-mono brand-text hover:underline">{orderNumber}</Link>
                <Link to={`/payment-status/${orderNumber}`} className="text-[12.5px] underline">payment status</Link>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </div>
  );
}

/* ================== PRD-PAY-005 / PRD-PAY-008 the reference to pay against ============ */

export function PaymentInstructions() {
  const { orderNumber } = useParams();
  const [bank, setBank] = useState(null);
  const [cash, setCash] = useState(null);

  useEffect(() => {
    api.get(`/payments/bank/instructions/${orderNumber}`).then(setBank).catch(() => setBank({ ok: false }));
    api.get(`/payments/cash/instructions/${orderNumber}`).then(setCash).catch(() => setCash({ ok: false }));
  }, [orderNumber]);

  if (!bank || !cash) return <Spinner label="Fetching your payment details" />;
  const isCod = cash.payOn === 'delivery';
  const outlet = cash.ok === true && !isCod;

  return (
    <div className="max-w-xl mx-auto space-y-4">
      <h1 className="nop-page-title">How to pay for order {orderNumber}</h1>

      {isCod && (
        <Panel title="Cash on delivery">
          <p className="text-[13.5px]">{cash.instruction}</p>
          <p className="text-[13px] mt-2">
            Amount due on delivery: <strong>{cash.amount} {cash.currency}</strong>
          </p>
        </Panel>
      )}

      {outlet && (
        <Panel title="Pay in cash at a post office" subtitle="Show this reference at the counter.">
          <div className="font-mono text-[22px] tracking-widest">{cash.reference}</div>
          <p className="text-[13px] mt-2">Amount: <strong>{cash.amount} {cash.currency}</strong></p>
          <p className="text-[12.5px] text-nop-muted mt-1">
            The reference is for this payment only and carries a check character, so a mistyped one is
            refused at the counter.
          </p>
        </Panel>
      )}

      {bank.ok === true && (
        <Panel title="Pay by bank transfer" subtitle="Quote the reference exactly as it appears.">
          <div className="font-mono text-[22px] tracking-widest">{bank.reference}</div>
          <p className="text-[13px] mt-2">Amount: <strong>{bank.amount} {bank.currency}</strong></p>
          {bank.bankAccount ? (
            <div className="mt-3 text-[13px]">
              <div className="font-medium mb-1">Account to pay</div>
              <KeyValue rows={Object.entries(bank.bankAccount).map(([k, v]) => [k, String(v)])} />
            </div>
          ) : (
            <Alert tone="info" className="mt-3">
              The bank account for this shop has not been set yet. Please contact us before transferring.
            </Alert>
          )}
          <p className="text-[12.5px] text-nop-muted mt-2">
            Your order is released as soon as the payment arrives with this reference.
          </p>
        </Panel>
      )}

      <div className="flex gap-2">
        <Button as="link" to={`/payment-status/${orderNumber}`} variant="brand">Payment status</Button>
        <Button as="link" to={`/account/orders/${orderNumber}`}>Order details</Button>
      </div>
    </div>
  );
}
