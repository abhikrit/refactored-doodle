// nopCommerce administration - batch A of PRD-ORD section 11.1:
//
//   Admin - configuration: stage model, reason codes          ORD-002, ORD-003
//   Admin - new: intervention approval queue; stage exceptions ORD-002, ORD-003
//
// The stage model and the reason codes come from the configuration pack, so this screen shows
// what the applied pack carries and lets an administrator change it for the store; nothing here
// is a default written into the prototype.

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, Citation, Field, Grid, Input, Panel, Select, Spinner,
} from '../../ui/nop/kit.jsx';

const when = (value) => (value ? new Date(value).toLocaleString() : '-');
const crumb = (...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, ...items]} />
);

export function AdminOrderStages() {
  const [model, setModel] = useState(null);
  const [codes, setCodes] = useState(null);
  const [notice, setNotice] = useState(null);
  const [code, setCode] = useState('');
  const [text, setText] = useState('');
  const [commentRequired, setCommentRequired] = useState('no');
  const [needsApproval, setNeedsApproval] = useState('no');

  const load = useCallback(() => {
    api.get('/orders/stages').then(setModel).catch(() => setModel({ stages: [], transitions: [] }));
    api.get('/orders/reason-codes').then(setCodes).catch(() => setCodes({ codes: [] }));
  }, []);
  useEffect(load, [load]);

  const saveCode = async () => {
    const res = await api.post('/orders/reason-codes', {
      code,
      text,
      commentRequired: commentRequired === 'yes',
      needsApproval: needsApproval === 'yes',
    }).catch((err) => ({ ok: false, message: err.data?.message ?? err.message }));
    setNotice(res?.ok === true
      ? { tone: 'success', text: 'The reason is saved. Staff can choose it when they change an order.' }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  return (
    <AdminPage
      title="Order stages and reasons"
      intro="The stages an order moves through, the moves that are allowed between them, and the reasons staff must give when they change an order by hand."
    >
      {crumb({ label: 'Configuration' }, { label: 'Order stages and reasons' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {model === null ? <Spinner /> : null}

      <Panel
        title={`Stages (${(model?.stages ?? []).length})`}
        subtitle="Each stage says which of the four built-in order statuses it can sit with. The built-in list itself is never changed."
      >
        <Grid
          columns={[
            { header: 'Stage', render: (row) => row.name },
            { header: 'Order status it sits with', render: (row) => (row.nativeStatuses ?? []).join(', ') },
            { header: 'Moves to', render: (row) => (model?.transitions ?? []).filter((t) => t.from === row.code).map((t) => t.to).join(', ') || 'nowhere' },
            {
              header: 'Shown to the customer',
              render: (row) => (row.visibleToCustomer ? <Badge tone="info">shown</Badge> : '-'),
            },
            {
              header: 'Tells the customer',
              render: (row) => (row.notify ? <Badge tone="success">yes</Badge> : '-'),
            },
            { header: 'Moves by itself on', render: (row) => (row.autoEvent ?? '-') },
            { header: 'Operations view', render: (row) => (row.operationalStage ?? '-') },
            {
              header: 'Keeps a copy',
              render: (row) => (row.isSnapshotStage ? 'yes' : '-'),
            },
          ]}
          rows={model?.stages ?? []}
          empty="No stage model is configured for this store."
        />
        <Citation>
          The stages, their moves and the events that move them come from the configuration pack
          this client runs on. Changing client changes the stages with no change to the code.
        </Citation>
      </Panel>

      <Panel title={`Reasons for changing an order (${(codes?.codes ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Reason', render: (row) => row.code },
            { header: 'What staff see', render: (row) => row.text },
            { header: 'Needs a comment', render: (row) => (row.commentRequired ? 'yes' : '-') },
            {
              header: 'Needs approval',
              render: (row) => (row.needsApproval ? <Badge tone="warning">yes</Badge> : '-'),
            },
          ]}
          rows={codes?.codes ?? []}
          empty="No reasons are configured, so no order can be changed by hand."
        />
        <div className="grid gap-4 md:grid-cols-5 items-end mt-4">
          <Field label="Reason" required>
            <Input aria-label="Reason code" value={code} onChange={(e) => setCode(e.target.value)} />
          </Field>
          <Field label="What staff see" required>
            <Input aria-label="Reason text" value={text} onChange={(e) => setText(e.target.value)} />
          </Field>
          <Field label="Needs a comment">
            <Select aria-label="Needs a comment" value={commentRequired} onChange={(e) => setCommentRequired(e.target.value)}>
              <option value="no">No</option>
              <option value="yes">Yes</option>
            </Select>
          </Field>
          <Field label="Needs approval">
            <Select aria-label="Needs approval" value={needsApproval} onChange={(e) => setNeedsApproval(e.target.value)}>
              <option value="no">No</option>
              <option value="yes">Yes</option>
            </Select>
          </Field>
          <Button onClick={saveCode}>Save the reason</Button>
        </div>
        <Citation>
          A change that needs approval waits for a second person; the one who asked for it cannot
          approve it.
        </Citation>
      </Panel>
    </AdminPage>
  );
}

export function AdminOrderInterventions() {
  const [data, setData] = useState(null);
  const [exceptions, setExceptions] = useState(null);
  const [notice, setNotice] = useState(null);
  const [reason, setReason] = useState('');

  const load = useCallback(() => {
    api.get('/orders/interventions?status=Pending')
      .then(setData)
      .catch((err) => setData({ interventions: [], denied: err.status === 403 }));
    api.get('/orders/stage-exceptions').then(setExceptions).catch(() => setExceptions({ exceptions: [] }));
  }, []);
  useEffect(load, [load]);

  const decide = async (row, decision) => {
    const res = await api.post(`/orders/interventions/${row.id}/decide`, {
      decision, reason: decision === 'reject' ? (reason || null) : null,
    }).catch((err) => ({ ok: false, message: err.data?.message ?? err.message }));
    setNotice(res?.ok === true
      ? {
        tone: 'success',
        text: decision === 'approve'
          ? 'The change is approved and has been applied.'
          : 'The change is rejected and the person who asked has been told.',
      }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  const retry = async () => {
    const res = await api.post('/orders/stage-exceptions/retry', {})
      .catch((err) => ({ ok: false, message: err.data?.message ?? err.message }));
    setNotice(res?.ok === true
      ? { tone: 'success', text: `${res.cleared} of ${res.checked} waiting move(s) went through.` }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  return (
    <AdminPage
      title="Order changes waiting for approval"
      intro="Changes to orders that need a second pair of eyes, and the stage moves that could not be made when they were due."
    >
      {crumb({ label: 'Sales' }, { label: 'Order changes' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {data === null ? <Spinner /> : null}
      {data?.denied === true ? <Alert tone="warning">This screen is for order staff.</Alert> : null}

      <Panel title={`Waiting for approval (${(data?.interventions ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Order', render: (row) => row.orderNumber },
            { header: 'Change', render: (row) => row.action },
            { header: 'Reason', render: (row) => row.reasonCode },
            { header: 'Comment', render: (row) => (row.comment ?? '-') },
            { header: 'Asked by', render: (row) => row.requestedBy },
            { header: 'Asked', render: (row) => when(row.createdOnUtc) },
            {
              header: '',
              render: (row) => (
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" onClick={() => decide(row, 'approve')}>Approve</Button>
                  <Button variant="secondary" onClick={() => decide(row, 'reject')}>Reject</Button>
                </div>
              ),
            },
          ]}
          rows={data?.interventions ?? []}
          empty="Nothing is waiting."
        />
        <div className="grid gap-4 md:grid-cols-2 items-end mt-4">
          <Field label="Reason for rejecting">
            <Input aria-label="Reason for rejecting" value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
        </div>
      </Panel>

      <Panel title={`Stage moves that did not go through (${(exceptions?.exceptions ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Order', render: (row) => row.orderNumber },
            { header: 'Was going to', render: (row) => row.toStage },
            { header: 'From', render: (row) => (row.fromStage ?? '-') },
            { header: 'Because of', render: (row) => row.event },
            { header: 'Why not', render: (row) => row.reason },
            { header: 'When', render: (row) => when(row.createdOnUtc) },
          ]}
          rows={exceptions?.exceptions ?? []}
          empty="Every stage move went through."
        />
        <div className="mt-4">
          <Button variant="secondary" onClick={retry}>Try the waiting moves again</Button>
        </div>
        <Citation>
          A move that cannot be made when its event arrives is never forced: it waits here and is
          tried again, so an order never lands in a stage its model does not allow.
        </Citation>
      </Panel>
    </AdminPage>
  );
}

export default AdminOrderStages;

/* ============================================ the carts screen ================== */

/**
 * AC-ORD-001-03-01: the current shopping carts and wish lists, so staff can help a customer who
 * is stuck. It is a native screen; the rows come from the console service.
 */
export function AdminCurrentCarts() {
  const [data, setData] = useState(null);
  useEffect(() => {
    api.get('/orders/console/current-carts')
      .then(setData)
      .catch((err) => setData({ customers: [], denied: err.status === 403 }));
  }, []);
  return (
    <AdminPage
      title="Current shopping carts"
      intro="What customers have in their carts and wish lists right now."
    >
      {crumb({ label: 'Customers' }, { label: 'Current shopping carts' })}
      {data === null ? <Spinner /> : null}
      {data?.denied === true ? <Alert tone="warning">This screen needs the carts permission.</Alert> : null}
      <Panel title={`Customers with something in a cart or a list (${(data?.customers ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Customer', render: (row) => (row.name || row.email) },
            { header: 'E-mail', render: (row) => row.email },
            { header: 'In the cart', render: (row) => row.cart.map((i) => `${i.quantity} × ${i.productName}`).join(', ') || '-' },
            { header: 'On the wish list', render: (row) => row.wishlist.map((i) => `${i.quantity} × ${i.productName}`).join(', ') || '-' },
          ]}
          rows={data?.customers ?? []}
          empty="No cart or wish list has anything in it."
        />
      </Panel>
    </AdminPage>
  );
}

/* ============================================ numbering and cancellation ======= */

/**
 * Section 11.1: the numbering masks and the cancellation policy on the ORD configuration screen
 * (PRD-ORD-004, PRD-ORD-007).
 */
export function AdminOrderNumbering() {
  const [settings, setSettings] = useState(null);
  const [mask, setMask] = useState('');
  const [orderType, setOrderType] = useState('');
  const [preview, setPreview] = useState(null);
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    api.get('/orders/cancellation-settings').then(setSettings).catch(() => setSettings(null));
    api.get('/orders/number-preview?sequence=123').then(setPreview).catch(() => setPreview(null));
  }, []);
  useEffect(load, [load]);

  const save = async () => {
    const res = await api.post('/orders/number-masks', { mask, orderType: orderType || null })
      .catch((err) => err.data ?? { ok: false, message: err.message });
    setNotice(res?.ok === true
      ? { tone: 'success', text: `The format is saved. New orders will look like this: ${mask}.` }
      : { tone: 'warning', text: res?.message ?? 'The format was refused.' });
    load();
  };

  return (
    <AdminPage
      title="Order numbers and cancellation"
      intro="How order numbers are built, and when an order may still be cancelled."
    >
      {crumb({ label: 'Configuration' }, { label: 'Order numbers and cancellation' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {settings === null ? <Spinner /> : null}

      <Panel title="Order numbers">
        <div className="grid gap-4 md:grid-cols-4 items-end">
          <Field label="Format" required>
            <Input aria-label="Order number format" value={mask} onChange={(e) => setMask(e.target.value)} />
          </Field>
          <Field label="For one kind of order only">
            <Select aria-label="Order kind" value={orderType} onChange={(e) => setOrderType(e.target.value)}>
              <option value="">Every order of this store</option>
              {['goods', 'service', 'quote', 'recurring'].map((t) => <option key={t} value={t}>{t}</option>)}
            </Select>
          </Field>
          <Button onClick={save}>Save the format</Button>
        </div>
        <p className="mt-3 text-[12.5px]">
          {preview?.number
            ? `Order 123 would be numbered ${preview.number}.`
            : 'No format is set, so orders keep their own identifier.'}
        </p>
        <Citation>
          {`The pieces you can use are ${(settings?.maskTokens ?? []).join(', ')}. Anything else is refused.`}
        </Citation>
      </Panel>

      <Panel title="Cancelling an order">
        <Citation>
          Customers cancel through this product, not the built-in action, because a cancellation
          must carry a reason and follow the policy. The built-in automatic cancellation of unpaid
          orders is used for none of these rules and stays switched off.
        </Citation>
        {settings?.nativeAutoCancel ? (
          <Grid
            columns={[
              { header: 'Setting', render: (row) => row.name },
              { header: 'State', render: (row) => row.value },
            ]}
            rows={[
              { name: 'Built-in automatic cancellation', value: settings.nativeAutoCancel.staysOff ? 'off' : 'on' },
              { name: 'Used for any rule here', value: settings.nativeAutoCancel.usedForAnyRule ? 'yes' : 'no' },
              { name: 'Unpaid-order timeout belongs to', value: settings.nativeAutoCancel.unpaidTimeoutOwnedBy },
            ]}
          />
        ) : null}
      </Panel>
    </AdminPage>
  );
}

/* ============================================ holds, levels and subscriptions === */

/**
 * Section 11.1: the holds on the order pages (PRD-ORD-010), the service levels on the
 * configuration screen (PRD-ORD-011) and the recurring orders (PRD-ORD-028).
 */
export function AdminOrderHolds() {
  const [holds, setHolds] = useState(null);
  const [levels, setLevels] = useState(null);
  const [recurring, setRecurring] = useState(null);
  const [notice, setNotice] = useState(null);
  const [orderNumber, setOrderNumber] = useState('');
  const [reason, setReason] = useState('');
  const [releaseReason, setReleaseReason] = useState('');

  const load = useCallback(() => {
    api.get('/orders/holds?status=Active').then(setHolds).catch(() => setHolds({ holds: [] }));
    api.get('/orders/service-levels').then(setLevels).catch(() => setLevels({ levels: [] }));
    api.get('/orders/recurring').then(setRecurring).catch(() => setRecurring({ recurringPayments: [] }));
  }, []);
  useEffect(load, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };
  const post = (path, body) => api.post(path, body ?? {})
    .catch((err) => err.data ?? { ok: false, message: err.message });

  return (
    <AdminPage
      title="Holds, service levels and subscriptions"
      intro="Orders held back from fulfilment, the times each service promises, and the orders that repeat."
    >
      {crumb({ label: 'Sales' }, { label: 'Holds and service levels' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {holds === null ? <Spinner /> : null}

      <Panel title={`Orders on hold (${(holds?.holds ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Order', render: (row) => row.orderNumber },
            { header: 'Why', render: (row) => row.reason },
            { header: 'Put on hold by', render: (row) => row.placedBy },
            { header: 'Source', render: (row) => row.source },
            { header: 'When', render: (row) => when(row.placedOnUtc) },
            {
              header: '',
              render: (row) => (
                <Button
                  variant="secondary"
                  onClick={() => say(
                    post(`/orders/holds/${row.id}/release`, { reason: releaseReason || null }),
                    'The hold is lifted and the order can be fulfilled again.',
                  )}
                >
                  Lift the hold
                </Button>
              ),
            },
          ]}
          rows={holds?.holds ?? []}
          empty="No order is on hold."
        />
        <div className="grid gap-4 md:grid-cols-4 items-end mt-4">
          <Field label="Order" required>
            <Input aria-label="Order to hold" value={orderNumber} onChange={(e) => setOrderNumber(e.target.value)} />
          </Field>
          <Field label="Why" required>
            <Input aria-label="Why hold it" value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <Button onClick={async () => say(
            await post('/orders/holds', { orderNumber, reason }),
            'The order is on hold: nothing can be shipped or handed over until it is lifted.',
          )}
          >
            Hold this order
          </Button>
          <Field label="Why lift it">
            <Input aria-label="Why lift it" value={releaseReason} onChange={(e) => setReleaseReason(e.target.value)} />
          </Field>
        </div>
        <Citation>
          A hold stops a shipment being created and stops the ship, ready-for-collection and
          delivered steps. It never stops a cancellation or a payment.
        </Citation>
      </Panel>

      <Panel title={`What each service promises (${(levels?.levels ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Service', render: (row) => row.name },
            { header: 'Cut-off', render: (row) => (row.cutOffTime ?? 'none') },
            {
              header: 'Handling time',
              render: (row) => (row.handlingStated ? `${row.handlingTimeDays} working day(s)` : 'not set'),
            },
            { header: 'Collection deadline', render: (row) => (row.pickupDeadlineDays ?? '-') },
            { header: 'Told to', render: (row) => (row.escalationRoles ?? []).join(', ') || '-' },
          ]}
          rows={levels?.levels ?? []}
          empty="No service level is configured."
        />
        <div className="mt-4">
          <Button variant="secondary" onClick={async () => say(
            await post('/orders/service-level-task', {}),
            'The late orders have been flagged and the people who should know have been told.',
          )}
          >
            Check for late orders now
          </Button>
        </div>
        <Citation>
          {levels?.onTimeIndicator ?? 'The stored due time and the hand-over time are what the on-time figure measures.'}
        </Citation>
      </Panel>

      <Panel title={`Orders that repeat (${(recurring?.recurringPayments ?? []).length})`}>
        <Grid
          columns={[
            { header: 'First order', render: (row) => row.initialOrderId },
            { header: 'Every', render: (row) => `${row.cycleLength} ${row.cyclePeriod}` },
            { header: 'Cycles', render: (row) => `${row.cyclesProcessed} of ${row.totalCycles}` },
            { header: 'Kind', render: (row) => row.paymentType },
            { header: 'Next payment', render: (row) => when(row.nextPaymentDateUtc) },
            {
              header: 'Running',
              render: (row) => (row.isActive ? <Badge tone="success">yes</Badge> : 'no'),
            },
          ]}
          rows={recurring?.recurringPayments ?? []}
          empty="No order repeats."
        />
        <div className="mt-4">
          <Button variant="secondary" onClick={async () => say(
            await post('/orders/recurring-task', {}),
            'The cycles that were due have been processed.',
          )}
          >
            Process the cycles that are due
          </Button>
        </div>
        <Citation>
          A cycle is processed once and only for the methods we charge ourselves; a gateway that
          charges on its own tells us when it has.
        </Citation>
      </Panel>
    </AdminPage>
  );
}
