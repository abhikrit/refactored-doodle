// Storefront and seller portal - the services screens of PRD-SVC section 11.1:
//   My account:    bookings (reschedule, cancel with the fee shown first), pay balance, service
//                  stages and sign-off, vouchers, downloads
//   Seller portal: resources and schedules; bookings and stages; no-shows; voucher redemption
//   Outlet:        voucher redemption at the counter
// DefaultClean patterns only, inside the customer-navigation layout.

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import {
  Alert, Badge, Button, Field, Grid, Input, KeyValue, Panel, Select, Spinner, Checkbox,
} from '../../ui/nop/kit.jsx';
import { AccountLayout } from './account.jsx';
import { SellerPortalNav } from './seller-verification.jsx';

const day = (v) => (v ? new Date(v).toLocaleString('en-GB') : '-');
const amount = (v) => Number(v ?? 0).toFixed(2);
const TONE = {
  Requested: 'slate', Confirmed: 'blue', Scheduled: 'blue', InProgress: 'amber',
  Completed: 'amber', Accepted: 'green', NotDelivered: 'red', Failed: 'red', Cancelled: 'slate',
  Issued: 'green', Redeemed: 'slate', Expired: 'slate', DepositDue: 'amber', BalanceDue: 'amber',
  BalanceOverdue: 'red', FullyPaid: 'green', Held: 'amber',
};
const tone = (v) => TONE[v] ?? 'slate';

/* ------------------------------------------------------ My account: service orders -------- */

/** SVC-005: where each service of an order stands, and the customer's sign-off. */
export function AccountServiceOrders() {
  const [orderId, setOrderId] = useState('');
  const [view, setView] = useState(null);
  const [reason, setReason] = useState('');
  const [notice, setNotice] = useState(null);

  const open = async () => {
    const res = await api.get(`/services/orders/${orderId}/service-lines`).catch((e) => ({ ok: false, message: e.message }));
    if (res.ok !== true) { setNotice({ tone: 'warning', text: res.message ?? 'That order could not be opened.' }); return; }
    setNotice(null);
    setView(res);
  };
  const act = async (orderItemId, path) => {
    const res = await api.post(`/services/stages/${path}`, { orderItemId, reason });
    setNotice(res.ok
      ? {
        tone: 'success',
        text: path === 'accept'
          ? 'Thank you. The provider can now be paid for this service.'
          : 'Thank you. We have told our staff, and they will look into it. Nothing is paid to the provider while this is open.',
      }
      : { tone: 'warning', text: res.message });
    open();
  };

  return (
    <AccountLayout title="Your services">
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      <Panel title="Open an order">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Order number or id"><Input aria-label="Order" value={orderId} onChange={(e) => setOrderId(e.target.value)} /></Field>
        </div>
        <Button onClick={open}>Open</Button>
      </Panel>
      {view && (
        <>
          {view.lines.map((line) => (
            <Panel key={line.orderItemId} title={line.service ?? `Line ${line.orderItemId}`}>
              <KeyValue
                rows={[
                  { label: 'Where it is', value: <Badge tone={tone(line.stage)}>{line.stage}</Badge> },
                  { label: 'Next step', value: line.nextStep ?? 'nothing more' },
                  { label: 'What the provider wrote', value: line.completionNote ?? '-' },
                ]}
              />
              <div className="mt-2 text-[13px]">
                <div className="font-medium mb-1">What has happened</div>
                <ul className="space-y-0.5">
                  {line.stageHistory.map((h, i) => (
                    <li key={`${h.to}-${i}`} className="text-nop-muted">
                      {day(h.at)} - {h.to}
                      {h.by ? ` (${h.by})` : ''}
                    </li>
                  ))}
                </ul>
              </div>
              {line.signOffWaiting && (
                <div className="mt-3 border-t border-gray-200 pt-3">
                  <p className="text-[13px] mb-2">
                    The provider says this service is finished. Please confirm it was delivered, or
                    tell us it was not.
                  </p>
                  <Field label="If it was not delivered, what happened?">
                    <Input aria-label="What happened" value={reason} onChange={(e) => setReason(e.target.value)} />
                  </Field>
                  <div className="flex flex-wrap gap-2">
                    <Button onClick={() => act(line.orderItemId, 'accept')}>It was delivered</Button>
                    <Button variant="secondary" onClick={() => act(line.orderItemId, 'not-delivered')}>
                      It was not delivered
                    </Button>
                  </div>
                </div>
              )}
            </Panel>
          ))}
        </>
      )}
    </AccountLayout>
  );
}

/** SVC-003 and SVC-004: the customer's bookings, with the fee shown before they confirm. */
export function AccountBookings() {
  const [bookingId, setBookingId] = useState('');
  const [quote, setQuote] = useState(null);
  const [slot, setSlot] = useState('');
  const [notice, setNotice] = useState(null);
  const [balance, setBalance] = useState(null);

  const askQuote = async () => {
    const res = await api.get(`/services/bookings/${bookingId}/cancellation-quote`).catch((e) => ({ ok: false, message: e.message }));
    if (res.ok !== true) { setNotice({ tone: 'warning', text: res.message ?? 'That booking could not be found.' }); return; }
    setNotice(null);
    setQuote(res);
  };
  const cancel = async () => {
    const res = await api.post('/services/bookings/cancel', { bookingId: Number(bookingId), confirmed: true });
    setNotice(res.ok
      ? { tone: 'success', text: `Your booking is cancelled. ${res.refund > 0 ? `${amount(res.refund)} will be refunded` : 'Nothing is refundable'}${res.fee > 0 ? `, after a fee of ${amount(res.fee)}` : ''}.` }
      : { tone: 'warning', text: res.message });
    setQuote(null);
  };
  const reschedule = async () => {
    const res = await api.post('/services/bookings/reschedule', {
      bookingId: Number(bookingId), toSlotId: Number(slot),
    });
    setNotice(res.ok
      ? { tone: 'success', text: 'Your booking has moved. We have sent you a confirmation.' }
      : { tone: 'warning', text: res.message });
  };
  const payBalance = async () => {
    const res = await api.post('/services/plans/pay-balance', { bookingId: Number(bookingId) });
    if (res.ok !== true) { setNotice({ tone: 'warning', text: res.message }); return; }
    setBalance(res);
    setNotice({ tone: 'info', text: `The balance of ${amount(res.unitPrice)} is in your basket. Pay it to finish paying for this booking.` });
  };

  return (
    <AccountLayout title="Your bookings">
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      <Panel title="Change or cancel a booking">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Booking number"><Input aria-label="Booking" value={bookingId} onChange={(e) => setBookingId(e.target.value)} /></Field>
          <Field label="Move it to this slot"><Input aria-label="New slot" value={slot} onChange={(e) => setSlot(e.target.value)} /></Field>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={askQuote}>See what cancelling costs</Button>
          <Button variant="secondary" onClick={reschedule}>Move it</Button>
          <Button variant="secondary" onClick={payBalance}>Pay the balance</Button>
        </div>
      </Panel>
      {quote && (
        <Panel title="Before you cancel">
          <KeyValue
            rows={[
              { label: 'Paid so far', value: amount(quote.paid) },
              { label: 'Free to change until', value: `${quote.freeChangePeriodHours} hours before the start` },
              { label: 'Fee', value: amount(quote.fee) },
              { label: 'You would get back', value: amount(quote.refund) },
            ]}
          />
          {quote.fee > 0 && <Alert tone="warning" className="mt-2">{quote.message}</Alert>}
          <div className="flex gap-2 mt-2">
            <Button onClick={cancel}>Cancel the booking</Button>
            <Button variant="secondary" onClick={() => setQuote(null)}>Keep it</Button>
          </div>
        </Panel>
      )}
      {balance && (
        <Panel title="The balance">
          <KeyValue
            rows={[
              { label: 'To pay', value: amount(balance.unitPrice) },
              { label: 'In your basket as', value: `line ${balance.cartItemId}` },
            ]}
          />
          <p className="text-[13px] text-nop-muted">
            You can also pay it at a post office counter: the staff there will take the payment
            against this booking.
          </p>
        </Panel>
      )}
    </AccountLayout>
  );
}

/** SVC-009: the vouchers and e-tickets a customer holds. */
export function AccountVouchers() {
  const [rows, setRows] = useState(null);
  useEffect(() => {
    api.get('/services/vouchers/mine').then((r) => setRows(r.vouchers ?? [])).catch(() => setRows([]));
  }, []);
  return (
    <AccountLayout title="Vouchers and tickets">
      <Panel bodyClass={(rows ?? []).length === 0 ? '' : 'p-0'}>
        {!rows ? <Spinner /> : (rows.length === 0
          ? <p className="text-[13px] text-nop-muted">You hold no vouchers or tickets.</p>
          : (
            <Grid
              columns={[
                { key: 'code', header: 'Code' },
                { key: 'service', header: 'For' },
                { key: 'validToUtc', header: 'Valid until', render: (r) => day(r.validToUtc) },
                { key: 'usesLeft', header: 'Uses left', align: 'right', render: (r) => `${r.usesLeft} of ${r.usesTotal}` },
                { key: 'status', header: 'Status', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
                { key: 'qr', header: 'Show this', render: (r) => <span className="font-mono text-[11px]">{r.qr}</span> },
              ]}
              rows={rows}
              rowKey={(r) => r.code}
            />
          ))}
      </Panel>
      <Alert tone="info">
        Show the code or the square code to the provider. Each one can be used the number of times
        shown and no more.
      </Alert>
    </AccountLayout>
  );
}

/** SVC-007: the native downloadable-products page. */
export function AccountDownloads() {
  const [page, setPage] = useState(null);
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    api.get('/services/downloads/mine').then(setPage).catch((e) => setPage({ ok: false, message: e.message }));
  }, []);
  useEffect(load, [load]);

  const accept = async (orderItemId) => {
    const res = await api.post('/services/downloads/agreement', { orderItemId });
    setNotice(res.ok ? { tone: 'success', text: 'Thank you. The file is ready.' } : { tone: 'warning', text: res.message });
    load();
  };
  const download = async (orderItemId) => {
    const res = await api.post('/services/downloads/record', { orderItemId });
    setNotice(res.ok
      ? { tone: 'success', text: `Downloaded. That is ${res.downloadCount} so far.` }
      : { tone: 'warning', text: res.message ?? res.reason });
    load();
  };

  if (!page) return <AccountLayout title="Downloads"><Spinner /></AccountLayout>;
  if (page.ok !== true) {
    return <AccountLayout title="Downloads"><Alert tone="info">{page.message}</Alert></AccountLayout>;
  }
  if (page.tabShown === false) {
    return (
      <AccountLayout title="Downloads">
        <Alert tone="info">This shop does not show downloads in your account.</Alert>
      </AccountLayout>
    );
  }

  return (
    <AccountLayout title="Downloads">
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      <Panel bodyClass={page.rows.length === 0 ? '' : 'p-0'}>
        {page.rows.length === 0
          ? <p className="text-[13px] text-nop-muted">You have nothing to download.</p>
          : (
            <Grid
              columns={[
                { key: 'product', header: 'Item' },
                { key: 'orderedOnUtc', header: 'Ordered', render: (r) => day(r.orderedOnUtc) },
                { key: 'downloadCount', header: 'Downloaded', align: 'right' },
                {
                  key: 'actions',
                  header: '',
                  render: (r) => (r.allowed
                    ? (
                      <span className="flex gap-1">
                        <Button size="sm" onClick={() => download(r.orderItemId)}>Download</Button>
                        {r.licenceLink && <Button size="sm" variant="secondary" onClick={() => download(r.orderItemId)}>Licence</Button>}
                      </span>
                    )
                    : (/agreement/i.test(r.reason ?? '')
                      ? <Button size="sm" onClick={() => accept(r.orderItemId)}>Accept the terms</Button>
                      : <span className="text-[12px] text-nop-muted">{r.reason}</span>)),
                },
              ]}
              rows={page.rows}
              rowKey={(r) => r.orderItemId}
            />
          )}
      </Panel>
    </AccountLayout>
  );
}

/* ------------------------------------------------------ seller portal --------------------- */

/** SVC-002: the people, teams, equipment and vehicles that deliver a seller's services. */
export function AccountSellerResources() {
  const [view, setView] = useState(null);
  const [states, setStates] = useState(null);
  const [notice, setNotice] = useState(null);
  const [form, setForm] = useState({
    type: 'Staff', name: '', serviceProductIds: '', capacityPerSlot: 1, coverageAreaIds: '',
  });
  const [schedule, setSchedule] = useState({
    resourceId: '', dayOfWeek: 1, from: '09:00', to: '17:00', closures: '',
  });
  const [qualification, setQualification] = useState({ resourceId: '', type: '', validTo: '' });

  const load = useCallback(() => {
    api.get('/services/resources/mine').then(setView).catch((e) => setView({ ok: false, message: e.message }));
    api.get('/services/states').then(setStates).catch(() => {});
  }, []);
  useEffect(load, [load]);

  const save = async () => {
    const res = await api.post('/services/resources', {
      type: form.type,
      name: form.name,
      serviceProductIds: form.serviceProductIds.split(',').map((s) => Number(s.trim())).filter(Boolean),
      capacityPerSlot: Number(form.capacityPerSlot),
      coverageAreaIds: form.coverageAreaIds.split(',').map((s) => Number(s.trim())).filter(Boolean),
    });
    setNotice(res.ok ? { tone: 'success', text: `${form.name} is saved.` } : { tone: 'warning', text: res.message });
    load();
  };
  const saveSchedule = async () => {
    const res = await api.post('/services/resources/schedule', {
      resourceId: Number(schedule.resourceId),
      weeklyHours: [{ dayOfWeek: Number(schedule.dayOfWeek), from: schedule.from, to: schedule.to }],
      closures: schedule.closures.split(',').map((c) => c.trim()).filter(Boolean),
    });
    setNotice(res.ok
      ? { tone: 'success', text: `Saved. ${res.regenerated?.written ?? 0} slots were written for the next fortnight${(res.regenerated?.capacityConflicts ?? []).length > 0 ? `, and ${res.regenerated.capacityConflicts.length} slot(s) already hold more bookings than the new capacity - move those first.` : '.'}` }
      : { tone: 'warning', text: res.message });
    load();
  };
  const saveQualification = async () => {
    const res = await api.post('/services/resources/qualification', {
      resourceId: Number(qualification.resourceId),
      type: qualification.type,
      validTo: qualification.validTo === '' ? null : qualification.validTo,
    });
    setNotice(res.ok ? { tone: 'success', text: 'Saved.' } : { tone: 'warning', text: res.message });
    load();
  };

  if (!view) return <AccountLayout title="Who does the work"><Spinner /></AccountLayout>;
  if (view.ok !== true) {
    return (
      <AccountLayout title="Who does the work">
        <SellerPortalNav here="/account/seller/resources" />
        <Alert tone="info">{view.message ?? 'This page is for service providers.'}</Alert>
      </AccountLayout>
    );
  }

  return (
    <AccountLayout title="Who does the work">
      <SellerPortalNav here="/account/seller/resources" />
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      <Panel title="Your people, teams, equipment and vehicles" bodyClass={(view.resources ?? []).length === 0 ? '' : 'p-0'}>
        {(view.resources ?? []).length === 0
          ? <p className="text-[13px] text-nop-muted">You have not added anyone or anything yet. Bookings are only offered when someone is free and qualified.</p>
          : (
            <Grid
              columns={[
                { key: 'name', header: 'Name' },
                { key: 'type', header: 'Kind' },
                { key: 'capacityPerSlot', header: 'Per slot', align: 'right' },
                { key: 'serviceProductIds', header: 'Services', render: (r) => (r.serviceProductIds ?? []).join(', ') },
                { key: 'coverageAreaIds', header: 'Areas', render: (r) => ((r.coverageAreaIds ?? []).length === 0 ? 'everywhere' : r.coverageAreaIds.join(', ')) },
                { key: 'isActive', header: 'Active', render: (r) => (r.isActive ? 'yes' : 'no') },
              ]}
              rows={view.resources}
              rowKey={(r) => r.id}
            />
          )}
      </Panel>
      <Panel title="Add someone or something">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Kind">
            <Select aria-label="Kind" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
              {(states?.resourceTypes ?? ['Staff']).map((t) => <option key={t} value={t}>{t}</option>)}
            </Select>
          </Field>
          <Field label="Name"><Input aria-label="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Services it delivers (ids, comma separated)"><Input aria-label="Services" value={form.serviceProductIds} onChange={(e) => setForm({ ...form, serviceProductIds: e.target.value })} /></Field>
          <Field label="How many bookings per slot"><Input aria-label="Capacity per slot" value={form.capacityPerSlot} onChange={(e) => setForm({ ...form, capacityPerSlot: e.target.value })} /></Field>
          <Field label="Areas it covers (ids, blank for everywhere)"><Input aria-label="Areas" value={form.coverageAreaIds} onChange={(e) => setForm({ ...form, coverageAreaIds: e.target.value })} /></Field>
        </div>
        <Button onClick={save}>Save</Button>
      </Panel>
      <Panel title="Working hours and closures">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Resource"><Input aria-label="Resource for hours" value={schedule.resourceId} onChange={(e) => setSchedule({ ...schedule, resourceId: e.target.value })} /></Field>
          <Field label="Day">
            <Select aria-label="Day" value={schedule.dayOfWeek} onChange={(e) => setSchedule({ ...schedule, dayOfWeek: e.target.value })}>
              {['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((d, i) => (
                <option key={d} value={i}>{d}</option>
              ))}
            </Select>
          </Field>
          <Field label="From"><Input aria-label="From" value={schedule.from} onChange={(e) => setSchedule({ ...schedule, from: e.target.value })} /></Field>
          <Field label="To"><Input aria-label="To" value={schedule.to} onChange={(e) => setSchedule({ ...schedule, to: e.target.value })} /></Field>
          <Field label="Closed on (dates, comma separated)"><Input aria-label="Closures" value={schedule.closures} onChange={(e) => setSchedule({ ...schedule, closures: e.target.value })} /></Field>
        </div>
        <Button onClick={saveSchedule}>Save and rebuild the slots</Button>
      </Panel>
      <Panel title="Qualifications">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Resource"><Input aria-label="Resource for qualification" value={qualification.resourceId} onChange={(e) => setQualification({ ...qualification, resourceId: e.target.value })} /></Field>
          <Field label="Qualification"><Input aria-label="Qualification" value={qualification.type} onChange={(e) => setQualification({ ...qualification, type: e.target.value })} /></Field>
          <Field label="Valid until"><Input aria-label="Valid until" value={qualification.validTo} onChange={(e) => setQualification({ ...qualification, validTo: e.target.value })} /></Field>
        </div>
        <Button onClick={saveQualification}>Save</Button>
        <p className="text-[13px] text-nop-muted mt-2">
          A service that needs a qualification is only offered when someone holds a valid one. When
          one runs out we tell you and list the bookings that need somebody else.
        </p>
      </Panel>
    </AccountLayout>
  );
}

/** SVC-003, SVC-005: the seller's service orders - confirm, start, finish, record a no-show. */
export function AccountSellerServiceOrders() {
  const [rows, setRows] = useState(null);
  const [notice, setNotice] = useState(null);
  const [note, setNote] = useState('');
  const [scheduledFor, setScheduledFor] = useState('');
  const [bookingId, setBookingId] = useState('');

  const load = useCallback(() => {
    api.get('/services/stages').then((r) => setRows(Array.isArray(r) ? r : [])).catch(() => setRows([]));
  }, []);
  useEffect(load, [load]);

  const move = async (orderItemId, path) => {
    const res = await api.post(`/services/stages/${path}`, {
      orderItemId,
      completionNote: note,
      scheduledForUtc: scheduledFor === '' ? null : scheduledFor,
    });
    setNotice(res.ok
      ? { tone: 'success', text: path === 'complete' ? 'Marked as finished. The customer has been asked to confirm it.' : 'Saved.' }
      : { tone: 'warning', text: res.message });
    load();
  };
  const noShow = async () => {
    const res = await api.post('/services/bookings/no-show-customer', { bookingId: Number(bookingId) });
    setNotice(res.ok
      ? { tone: 'success', text: 'Recorded. Your time is protected by the no-show policy.' }
      : { tone: 'warning', text: res.message ?? res.reason });
    load();
  };

  return (
    <AccountLayout title="Your service orders">
      <SellerPortalNav here="/account/seller/service-orders" />
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      <Panel title="What you write when you finish a job">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="What you did"><Input aria-label="What you did" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          <Field label="Date, for a service with no slot"><Input aria-label="Scheduled for" value={scheduledFor} onChange={(e) => setScheduledFor(e.target.value)} /></Field>
        </div>
      </Panel>
      <Panel bodyClass={(rows ?? []).length === 0 ? '' : 'p-0'}>
        {!rows ? <Spinner /> : (rows.length === 0
          ? <p className="text-[13px] text-nop-muted">You have no service orders.</p>
          : (
            <Grid
              columns={[
                { key: 'orderId', header: 'Order', align: 'right' },
                { key: 'orderItemId', header: 'Line', align: 'right' },
                { key: 'stage', header: 'Where it is', render: (r) => <Badge tone={tone(r.stage)}>{r.stage}</Badge> },
                {
                  key: 'actions',
                  header: '',
                  render: (r) => (
                    <span className="flex flex-wrap gap-1">
                      {r.stage === 'Requested' && <Button size="sm" onClick={() => move(r.orderItemId, 'confirm')}>Accept it</Button>}
                      {r.stage === 'Scheduled' && <Button size="sm" onClick={() => move(r.orderItemId, 'start')}>Start</Button>}
                      {r.stage === 'InProgress' && <Button size="sm" onClick={() => move(r.orderItemId, 'complete')}>Finished</Button>}
                    </span>
                  ),
                },
              ]}
              rows={rows}
              rowKey={(r) => r.id}
            />
          ))}
      </Panel>
      <Panel title="The customer did not come">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Booking number"><Input aria-label="Booking for no-show" value={bookingId} onChange={(e) => setBookingId(e.target.value)} /></Field>
        </div>
        <Button onClick={noShow}>Record a no-show</Button>
        <p className="text-[13px] text-nop-muted mt-2">
          You can record this once the start time and the grace period have passed.
        </p>
      </Panel>
    </AccountLayout>
  );
}

/** SVC-009: redemption, used by a provider in the seller portal and by staff at a counter. */
export function VoucherRedemption({ atOutlet = false }) {
  const [code, setCode] = useState('');
  const [outlet, setOutlet] = useState('');
  const [checked, setChecked] = useState(null);
  const [notice, setNotice] = useState(null);

  const validate = async () => {
    const res = await api.post('/services/vouchers/validate', { code, outlet: atOutlet ? outlet : null });
    setChecked(res);
    setNotice(res.valid === true
      ? null
      : { tone: 'warning', text: res.message ?? 'This voucher is not valid.' });
  };
  const redeem = async () => {
    const res = await api.post('/services/vouchers/redeem', { code, outlet: atOutlet ? outlet : null });
    setNotice(res.ok
      ? { tone: 'success', text: res.status === 'Redeemed' ? 'Redeemed. That was its last use.' : `Redeemed. ${res.usesLeft} use(s) left.` }
      : { tone: 'warning', text: res.message ?? 'This voucher is not valid.' });
    setChecked(null);
    setCode('');
  };

  const body = (
    <>
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      <Panel title="Check a voucher or ticket">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Code (or scan it)"><Input aria-label="Code" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} /></Field>
          {atOutlet && (
            <Field label="Which counter"><Input aria-label="Counter" value={outlet} onChange={(e) => setOutlet(e.target.value)} /></Field>
          )}
        </div>
        <div className="flex gap-2">
          <Button onClick={validate}>Check it</Button>
          {checked?.valid === true && <Button variant="primary" onClick={redeem}>Redeem it</Button>}
        </div>
      </Panel>
      {checked?.valid === true && (
        <Panel title="It is valid">
          <KeyValue
            rows={[
              { label: 'Uses left', value: `${checked.usesLeft} of ${checked.usesTotal}` },
              { label: 'Valid until', value: day(checked.validToUtc) },
            ]}
          />
        </Panel>
      )}
      <Alert tone="info">
        A voucher can only be redeemed for the service it was bought for, inside its dates, while
        uses remain. If two people scan the same code at once, only one goes through.
      </Alert>
    </>
  );

  if (atOutlet) return body;
  return (
    <AccountLayout title="Redeem a voucher">
      <SellerPortalNav here="/account/seller/vouchers" />
      {body}
    </AccountLayout>
  );
}

/** The outlet page: redemption at a counter, inside the outlet shell. */
export function OutletVoucherRedemption() {
  return (
    <div className="max-w-3xl mx-auto p-4 space-y-3">
      <h1 className="text-[22px] font-semibold">Vouchers and tickets at the counter</h1>
      <p className="text-[13px] text-nop-muted">
        Type or scan the code the customer shows you. A customer paying the balance of a booking is
        served through assisted checkout.
      </p>
      <VoucherRedemption atOutlet />
    </div>
  );
}
