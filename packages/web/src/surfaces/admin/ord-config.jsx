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
                  <Button tone="secondary" onClick={() => decide(row, 'approve')}>Approve</Button>
                  <Button tone="secondary" onClick={() => decide(row, 'reject')}>Reject</Button>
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
          <Button tone="secondary" onClick={retry}>Try the waiting moves again</Button>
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
