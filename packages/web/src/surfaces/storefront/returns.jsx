// Storefront - PRD-RET section 11.1:
//
//   Storefront    | Return form with eligibility, conditions, evidence, fees notice, policy | RET-001, RET-002, RET-006
//   Storefront    | Return requests with the shipment choice, label and refund breakdown    | RET-001, RET-003, RET-005, RET-006
//   Storefront    | My cases: detail, evidence, remedy accept or reject, messages           | RET-007, RET-011
//   Seller portal | Returns of own products, seller inspection, case messages               | RET-004, RET-010, RET-011

import React, { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api } from '../../lib/api.js';
import {
  Alert, Badge, Button, Checkbox, Field, Grid, Input, KeyValue, Panel, Select, Spinner, Textarea,
} from '../../ui/nop/kit.jsx';
import { AccountLayout } from './account.jsx';

const when = (value) => (value ? new Date(value).toLocaleString('en-GB') : '-');
const post = (path, body) => api.post(path, body ?? {})
  .catch((err) => err.data ?? { ok: false, message: err.message });

export function ReturnForm() {
  const { orderNumber } = useParams();
  const [form, setForm] = useState(null);
  const [notice, setNotice] = useState(null);
  const [chosen, setChosen] = useState({});
  const [reasonId, setReasonId] = useState('');
  const [actionId, setActionId] = useState('');
  const [comments, setComments] = useState('');

  const load = useCallback(() => {
    api.get(`/returns/form/${orderNumber}`)
      .then(setForm)
      .catch((err) => setForm(err.data ?? { ok: false }));
  }, [orderNumber]);
  useEffect(() => { load(); }, [load]);

  const submit = async () => {
    const lines = Object.entries(chosen)
      .filter(([, line]) => Number(line.quantity ?? 0) > 0)
      .map(([orderItemId, line]) => ({
        orderItemId: Number(orderItemId),
        quantity: Number(line.quantity),
        conditionsConfirmed: line.confirmed === true,
      }));
    const res = await post('/returns/submit', {
      orderNumber,
      lines,
      reasonId: reasonId === '' ? null : Number(reasonId),
      actionId: actionId === '' ? null : Number(actionId),
      comments: comments || null,
    });
    setNotice(res?.ok === true
      ? { tone: 'success', text: `Thank you. Your return ${res.customNumbers.join(', ')} has been logged and we will tell you what happens next.` }
      : { tone: 'warning', text: res?.message ?? 'Nothing was sent.' });
    load();
  };

  return (
    <AccountLayout title="Send something back">
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {form === null ? <Spinner /> : null}
      {form && form.ok === false ? (
        <Panel title="We cannot show this return form">
          <Alert tone="warning">
            {form.message ?? 'This order cannot be opened with your account.'}
          </Alert>
        </Panel>
      ) : null}
      {form?.formShown === false ? (
        <Panel title="This order cannot be returned">
          <ul className="list-disc ml-5 text-sm">
            {(form.reasons ?? []).map((reason) => <li key={reason}>{reason}</li>)}
          </ul>
        </Panel>
      ) : null}

      {form?.formShown === true ? (
        <>
          {form.policy ? (
            <Panel title="Our returns policy">
              <p className="text-sm">{form.policy.title}</p>
              <a className="text-sm underline" href={form.policy.link}>Read the full policy</a>
            </Panel>
          ) : null}

          <Panel title={`What would you like to send back? (order ${form.order.orderNumber})`}>
            <Grid
              columns={[
                { header: 'Item', render: (row) => row.productName },
                { header: 'You may send back', render: (row) => row.quantityAvailable },
                {
                  header: 'How many',
                  render: (row) => (
                    <Input
                      aria-label={`How many of ${row.productName}`}
                      value={chosen[row.orderItemId]?.quantity ?? ''}
                      onChange={(e) => setChosen({
                        ...chosen,
                        [row.orderItemId]: { ...chosen[row.orderItemId], quantity: e.target.value },
                      })}
                    />
                  ),
                },
                {
                  header: 'Conditions',
                  render: (row) => (row.conditions ? (
                    <Checkbox
                      label={row.conditions}
                      checked={chosen[row.orderItemId]?.confirmed === true}
                      onChange={(e) => setChosen({
                        ...chosen,
                        [row.orderItemId]: { ...chosen[row.orderItemId], confirmed: e.target.checked },
                      })}
                    />
                  ) : '-'),
                },
              ]}
              rows={form.items}
              empty="There is nothing on this order you can send back."
            />
            {(form.withheld ?? []).length > 0 ? (
              <>
                <h3 className="mt-6 font-semibold">What cannot come back</h3>
                <Grid
                  columns={[
                    { header: 'Item', render: (row) => row.productName },
                    { header: 'Why', render: (row) => row.why },
                  ]}
                  rows={form.withheld}
                  empty="-"
                />
              </>
            ) : null}
            {(form.estimatedFees ?? []).length > 0 ? (
              <Alert tone="info">
                {form.feesMessage}
                {' '}
                {form.estimatedFees.map((f) => `${f.kind}: ${f.estimate}`).join(', ')}
              </Alert>
            ) : null}
            <div className="grid gap-4 md:grid-cols-3 items-end mt-4">
              <Field label="Why are you sending it back?">
                <Select aria-label="Why are you sending it back?" value={reasonId} onChange={(e) => setReasonId(e.target.value)}>
                  <option value="">Choose a reason</option>
                  {form.reasons.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                </Select>
              </Field>
              <Field label="What would you like us to do?">
                <Select aria-label="What would you like us to do?" value={actionId} onChange={(e) => setActionId(e.target.value)}>
                  <option value="">Choose one</option>
                  {form.actions.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </Select>
              </Field>
              <Button onClick={submit}>Send the request</Button>
            </div>
            <Field label="Anything else we should know">
              <Textarea aria-label="Anything else we should know" rows={3} value={comments} onChange={(e) => setComments(e.target.value)} />
            </Field>
            {form.filesAllowed ? (
              <p className="text-sm text-gray-600 dark:text-gray-300">
                You can add photographs after you have sent the request.
              </p>
            ) : null}
          </Panel>
        </>
      ) : null}
    </AccountLayout>
  );
}

export function AccountReturns() {
  const [returns, setReturns] = useState(null);
  const [notice, setNotice] = useState(null);
  const [slot, setSlot] = useState('');
  const [points, setPoints] = useState(null);

  const load = useCallback(() => {
    api.get('/returns/my-returns').then(setReturns).catch(() => setReturns({ returns: [] }));
  }, []);
  useEffect(() => { load(); }, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  return (
    <AccountLayout title="Things I have sent back">
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {returns === null ? <Spinner /> : null}
      <Panel title={`My returns (${(returns?.returns ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Number', render: (row) => row.customNumber },
            { header: 'Order', render: (row) => row.orderNumber },
            { header: 'Item', render: (row) => (row.item ?? '-') },
            { header: 'How many', render: (row) => row.quantity },
            { header: 'Why', render: (row) => row.reason },
            { header: 'Asked for', render: (row) => row.requestedAction },
            { header: 'Where it stands', render: (row) => <Badge>{row.nativeStatus}</Badge> },
            { header: 'Sent', render: (row) => when(row.date) },
          ]}
          rows={returns?.returns ?? []}
          empty="You have not sent anything back."
        />
      </Panel>

      {(returns?.returns ?? []).map((row) => (
        <Panel key={row.customNumber} title={`Return ${row.customNumber}`}>
          <KeyValue
            rows={[
              ['Our decision', row.approval],
              ['On its way back', row.returnShipment
                ? `${row.returnShipment.type ?? 'not chosen'} - ${row.returnShipment.status}`
                : 'we will tell you how to send it'],
              ['Tracking', row.returnShipment?.trackingReference ?? '-'],
              ['When we checked it', row.inspection
                ? `${row.inspection.outcome}, ${row.inspection.acceptedQuantity} accepted`
                : 'not yet'],
              ['Fees', (row.fees ?? []).length === 0
                ? 'none'
                : row.fees.map((f) => `${f.kind}: ${f.amount}`).join(', ')],
              ['Your money back', `${row.refund.state}${row.refund.amount ? ` (${row.refund.amount})` : ''}`],
            ]}
          />
          {row.approval === 'approved' ? (
            <div className="grid gap-4 md:grid-cols-3 items-end mt-4">
              <Field label="A time that suits you">
                <Input aria-label="A time that suits you" value={slot} onChange={(e) => setSlot(e.target.value)} />
              </Field>
              <Button onClick={async () => say(
                await post('/returns/pickup', {
                  returnRequestId: row.returnRequestId ?? row.id,
                  slot: slot || null,
                }),
                'Your collection is booked. Please have the item ready at the time shown.',
              )}
              >
                Ask us to collect it
              </Button>
              <Button variant="secondary" onClick={async () => {
                const res = await api.get(`/returns/drop-off/${row.returnRequestId ?? row.id}`)
                  .catch((err) => err.data ?? { ok: false });
                setPoints(res);
              }}
              >
                I will drop it off
              </Button>
            </div>
          ) : null}
          {points?.ok === true ? (
            <>
              <Alert tone="info">{`${points.message} Your reference is ${points.reference}.`}</Alert>
              <Grid
                columns={[
                  { header: 'Where', render: (one) => one.name },
                  { header: 'Address', render: (one) => (one.address ?? '-') },
                ]}
                rows={points.outlets}
                empty="No outlet near you takes returns."
              />
            </>
          ) : null}
        </Panel>
      ))}
    </AccountLayout>
  );
}

export function AccountCases() {
  const [cases, setCases] = useState(null);
  const [detail, setDetail] = useState(null);
  const [notice, setNotice] = useState(null);
  const [message, setMessage] = useState('');
  const [reason, setReason] = useState('');

  const load = useCallback(() => {
    api.get('/returns/cases').then(setCases).catch(() => setCases({ cases: [] }));
  }, []);
  useEffect(() => { load(); }, [load]);

  const open = useCallback(async (id) => {
    const view = await api.get(`/returns/cases/${id}`).catch((err) => err.data ?? { ok: false });
    const messages = await api.get(`/returns/cases/${id}/messages`).catch(() => ({ messages: [] }));
    setDetail({ ...view, messages: messages.messages ?? [] });
  }, []);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
    if (detail?.case?.id) open(detail.case.id);
  };

  const mine = (cases?.cases ?? []);

  return (
    <AccountLayout title="My cases">
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {cases === null ? <Spinner /> : null}
      <Panel title={`Cases I have raised (${mine.length})`}>
        <Grid
          columns={[
            { header: 'Case', render: (row) => row.number },
            { header: 'About', render: (row) => (row.description ?? '-') },
            { header: 'Order', render: (row) => (row.orderNumber ?? '-') },
            { header: 'Where it stands', render: (row) => <Badge>{row.status}</Badge> },
            { header: 'Opened', render: (row) => when(row.openedOnUtc) },
            {
              header: '',
              render: (row) => <Button variant="secondary" onClick={() => open(row.id)}>Open</Button>,
            },
          ]}
          rows={mine}
          empty="You have raised no case."
        />
      </Panel>

      {detail?.ok === true ? (
        <Panel title={`Case ${detail.case.number}`}>
          <KeyValue
            rows={[
              ['Where it stands', detail.status],
              ['What we offered', detail.case.remedy ?? 'nothing yet'],
              ['Amount', detail.case.remedyAmount ?? '-'],
              ['Answer due', detail.dueTimeUtc ? when(detail.dueTimeUtc) : 'no date set'],
            ]}
          />
          {detail.status === 'RemedyProposed' ? (
            <div className="grid gap-4 md:grid-cols-3 items-end mt-4">
              <Button onClick={async () => say(
                await post('/returns/cases/remedy', { caseId: detail.case.id, decision: 'accept' }),
                'Thank you. We will carry out what we agreed.',
              )}
              >
                I accept
              </Button>
              <Field label="Why not">
                <Input aria-label="Why not" value={reason} onChange={(e) => setReason(e.target.value)} />
              </Field>
              <Button variant="secondary" onClick={async () => say(
                await post('/returns/cases/remedy', {
                  caseId: detail.case.id, decision: 'reject', reason,
                }),
                'We will look at your case again.',
              )}
              >
                I do not accept
              </Button>
            </div>
          ) : null}

          <h3 className="mt-6 font-semibold">Messages</h3>
          <Grid
            columns={[
              { header: 'From', render: (row) => row.sender },
              { header: 'When', render: (row) => when(row.at) },
              { header: 'Message', render: (row) => row.body },
            ]}
            rows={detail.messages ?? []}
            empty="No message yet."
          />
          <div className="grid gap-4 md:grid-cols-3 items-end mt-4">
            <Field label="Write a message">
              <Input aria-label="Write a message" value={message} onChange={(e) => setMessage(e.target.value)} />
            </Field>
            <Button onClick={async () => say(
              await post('/returns/cases/messages', { caseId: detail.case.id, body: message }),
              'Your message has been sent.',
            )}
            >
              Send
            </Button>
          </div>
        </Panel>
      ) : null}
    </AccountLayout>
  );
}

export function SellerReturns() {
  const [returns, setReturns] = useState(null);
  const [notice, setNotice] = useState(null);
  const [reason, setReason] = useState('');
  const [inspection, setInspection] = useState({ conditionGrade: 'AsNew', acceptedQuantity: '' });

  const load = useCallback(() => {
    api.get('/returns/seller/returns').then(setReturns).catch((err) => setReturns(err.data ?? { returns: [] }));
  }, []);
  useEffect(() => { load(); }, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  return (
    <AccountLayout title="Returns of my products (seller)">
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {returns === null ? <Spinner /> : null}
      {returns?.denied === true ? <Alert tone="warning">{returns.message}</Alert> : null}
      <Panel title={`Waiting for me (${(returns?.returns ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Number', render: (row) => row.customNumber },
            { header: 'Order', render: (row) => row.orderNumber },
            { header: 'How many', render: (row) => row.quantity },
            { header: 'Why', render: (row) => row.reason },
            { header: 'Evidence', render: (row) => (row.evidence ?? []).length },
            { header: 'Answer by', render: (row) => (row.dueTimeUtc ? when(row.dueTimeUtc) : 'no date set') },
            { header: 'State', render: (row) => <Badge>{row.status}</Badge> },
            {
              header: '',
              render: (row) => (row.status === 'Requested' ? (
                <div className="flex flex-wrap gap-2">
                  <Button onClick={async () => say(
                    await post('/returns/decide', { returnRequestId: row.id, decision: 'approve' }),
                    'You have accepted the return. The shopper has been told how to send it back.',
                  )}
                  >
                    Accept
                  </Button>
                  <Button variant="secondary" onClick={async () => say(
                    await post('/returns/decide', {
                      returnRequestId: row.id, decision: 'reject', reason,
                    }),
                    'You have refused the return and the shopper has been told why.',
                  )}
                  >
                    Refuse
                  </Button>
                  <Button variant="secondary" onClick={async () => say(
                    await post('/returns/decide', {
                      returnRequestId: row.id, decision: 'more-information', reason,
                    }),
                    'We have asked the shopper for more.',
                  )}
                  >
                    Ask for more
                  </Button>
                </div>
              ) : (row.status === 'Received' ? (
                <Button variant="secondary" onClick={async () => say(
                  await post('/returns/inspections', {
                    returnRequestId: row.id,
                    conditionGrade: inspection.conditionGrade,
                    acceptedQuantity: Number(inspection.acceptedQuantity || 0),
                    asSeller: true,
                  }),
                  'Your inspection is recorded.',
                )}
                >
                  Record my inspection
                </Button>
              ) : null)),
            },
          ]}
          rows={returns?.returns ?? []}
          empty="Nothing is waiting for you."
        />
        <div className="grid gap-4 md:grid-cols-3 items-end mt-4">
          <Field label="Why, or what you need">
            <Input aria-label="Why, or what you need" value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <Field label="Condition">
            <Select aria-label="Condition" value={inspection.conditionGrade} onChange={(e) => setInspection({ ...inspection, conditionGrade: e.target.value })}>
              {['AsNew', 'Used', 'Damaged', 'Unusable'].map((g) => <option key={g} value={g}>{g}</option>)}
            </Select>
          </Field>
          <Field label="How many you accept">
            <Input aria-label="How many you accept" value={inspection.acceptedQuantity} onChange={(e) => setInspection({ ...inspection, acceptedQuantity: e.target.value })} />
          </Field>
        </div>
      </Panel>
    </AccountLayout>
  );
}
