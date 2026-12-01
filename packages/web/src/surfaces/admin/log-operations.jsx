// nopCommerce administration - batch E of PRD-LOG section 11.1:
//
//   Admin - operations: delivery exceptions and incidents; COD remittances   LOG-013, LOG-014
//   Outlet counter: code check and hand-over                                 LOG-012
//   Admin - configuration: proof methods                                     LOG-012
//
// The hand-over panel is the outlet counter: the code is checked, the proof is stored and the
// delivery is recorded in one step, and nothing is handed over when the code does not match.

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, Citation, Field, Grid, Input, Panel, Select, Spinner,
} from '../../ui/nop/kit.jsx';

const crumb = (...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: 'Operations' }, ...items]} />
);
const when = (value) => (value ? new Date(value).toLocaleString() : '-');

const exceptionTone = { Open: 'warning', Escalated: 'danger', Resolved: 'success' };
const remittanceTone = {
  Expected: 'default', Reconciled: 'success', Discrepancy: 'danger', Resolved: 'info',
};

export function AdminLogisticsOperations() {
  const [data, setData] = useState(null);
  const [remittances, setRemittances] = useState(null);
  const [notice, setNotice] = useState(null);

  // the hand-over panel
  const [shipmentId, setShipmentId] = useState('');
  const [code, setCode] = useState('');
  const [recipient, setRecipient] = useState('');

  // the failed attempt panel
  const [failShipment, setFailShipment] = useState('');
  const [reason, setReason] = useState('');

  // the remittance panel
  const [runId, setRunId] = useState('');
  const [remitted, setRemitted] = useState('');
  const [note, setNote] = useState('');

  const load = useCallback(() => {
    api.get('/logistics/exceptions')
      .then(setData)
      .catch((err) => setData({ denied: err.status === 403 }));
    api.get('/logistics/remittances')
      .then(setRemittances)
      .catch(() => setRemittances({ remittances: [] }));
  }, []);
  useEffect(load, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : {
        tone: 'warning',
        text: res?.message ?? (res?.denied ? 'You do not have the permission for this.' : 'Nothing was changed.'),
      });
    load();
  };

  const handOver = async () => {
    const res = await api.post('/logistics/outlet-handover', {
      shipmentId: Number(shipmentId), code, recipientName: recipient || null,
    }).catch((err) => ({ ok: false, message: err.data?.message ?? err.message }));
    say(res, 'The parcel has been handed over and the delivery is recorded.');
  };

  const recordFailure = async () => {
    const res = await api.post('/logistics/attempts/failed', {
      shipmentId: Number(failShipment), reasonCode: reason,
    }).catch((err) => ({ ok: false, message: err.data?.message ?? err.message }));
    say(res, res?.returnToSender
      ? 'The attempt is recorded. No further redelivery is offered: the parcel goes back to the sender.'
      : 'The attempt is recorded and the buyer has been told, with a link to choose another date.');
  };

  const act = async (exception, path, payload, done) => {
    const res = await api.post(`/logistics/exceptions/${exception.id}/${path}`, payload ?? {})
      .catch((err) => ({ ok: false, message: err.data?.message ?? err.message }));
    say(res, done);
  };

  const recordRemittance = async () => {
    const res = await api.post('/logistics/remittances/record', {
      runId, remitted: Number(remitted),
    }).catch((err) => ({ ok: false, message: err.data?.message ?? err.message }));
    say(res, res?.status === 'Discrepancy'
      ? `The cash does not match: the difference is ${res.difference}. Finance has been alerted.`
      : 'The cash matches what was collected.');
  };

  const resolveRemittance = async () => {
    const res = await api.post('/logistics/remittances/resolve', { runId, note })
      .catch((err) => ({ ok: false, message: err.data?.message ?? err.message }));
    say(res, 'The remittance is resolved and locked.');
  };

  return (
    <AdminPage
      title="Delivery operations"
      intro="What went wrong on the road, what is being done about it, and the cash couriers collected on delivery."
    >
      {crumb({ label: 'Delivery operations' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {data === null ? <Spinner /> : null}
      {data?.denied === true ? (
        <Alert tone="warning">This screen is for logistics staff.</Alert>
      ) : null}

      <Panel title="Hand over at the counter" subtitle="The collection code is checked before anything is handed over.">
        <div className="grid gap-4 md:grid-cols-4 items-end">
          <Field label="Shipment" required>
            <Input aria-label="Shipment" value={shipmentId} onChange={(e) => setShipmentId(e.target.value)} />
          </Field>
          <Field label="Collection code" required>
            <Input aria-label="Collection code" value={code} onChange={(e) => setCode(e.target.value)} />
          </Field>
          <Field label="Who collected it">
            <Input aria-label="Who collected it" value={recipient} onChange={(e) => setRecipient(e.target.value)} />
          </Field>
          <Button onClick={handOver}>Hand over</Button>
        </div>
        <Citation>
          The code is checked, the proof is stored, the delivery is recorded and only then is the
          code marked used.
        </Citation>
      </Panel>

      {data?.exceptions ? (
        <>
          <Panel title={`Delivery exceptions (${data.exceptions.length})`}>
            <Grid
              columns={[
                { header: 'Shipment', render: (row) => row.shipmentId },
                { header: 'Type', render: (row) => row.type },
                { header: 'Reason', render: (row) => row.reasonCode ?? '-' },
                { header: 'Attempts', render: (row) => row.attempts ?? 0 },
                {
                  header: 'State',
                  render: (row) => <Badge tone={exceptionTone[row.status] ?? 'default'}>{row.status}</Badge>,
                },
                { header: 'Action', render: (row) => row.action ?? '-' },
                { header: 'Outcome', render: (row) => row.outcome ?? '-' },
                { header: 'Opened', render: (row) => when(row.openedOnUtc) },
                {
                  header: '',
                  render: (row) => (row.status === 'Resolved' ? null : (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        tone="secondary"
                        onClick={() => act(row, 'return-to-sender', {}, 'The parcel goes back to the sender.')}
                      >
                        Return to sender
                      </Button>
                      <Button
                        tone="secondary"
                        onClick={() => act(row, 'resolve', { outcome: 'Redelivered' }, 'The exception is closed.')}
                      >
                        Redelivered
                      </Button>
                    </div>
                  )),
                },
              ]}
              rows={data.exceptions}
              empty="Nothing has gone wrong."
            />
            <div className="grid gap-4 md:grid-cols-3 items-end mt-4">
              <Field label="Shipment" required>
                <Input aria-label="Failed shipment" value={failShipment} onChange={(e) => setFailShipment(e.target.value)} />
              </Field>
              <Field label="Reason">
                <Select aria-label="Reason" value={reason} onChange={(e) => setReason(e.target.value)}>
                  <option value="">Choose a reason</option>
                  {(data.reasonCodes?.codes ?? []).map((c) => <option key={c} value={c}>{c}</option>)}
                </Select>
              </Field>
              <Button onClick={recordFailure}>Record a failed attempt</Button>
            </div>
          </Panel>

          <Panel title={`Cash collected on delivery (${(remittances?.remittances ?? []).length})`}>
            <Grid
              columns={[
                { header: 'Run', render: (row) => row.runId },
                { header: 'Date', render: (row) => row.date },
                { header: 'Parcels', render: (row) => (row.lines ?? []).length },
                { header: 'Expected', render: (row) => row.expected },
                { header: 'Handed over', render: (row) => (row.remitted ?? '-') },
                { header: 'Difference', render: (row) => (row.difference ?? '-') },
                {
                  header: 'State',
                  render: (row) => <Badge tone={remittanceTone[row.status] ?? 'default'}>{row.status}</Badge>,
                },
              ]}
              rows={remittances?.remittances ?? []}
              empty="No cash has been collected on delivery."
            />
            <div className="grid gap-4 md:grid-cols-4 items-end mt-4">
              <Field label="Run" required>
                <Input aria-label="Run" value={runId} onChange={(e) => setRunId(e.target.value)} />
              </Field>
              <Field label="Cash handed over">
                <Input aria-label="Cash handed over" type="number" step="0.01" value={remitted} onChange={(e) => setRemitted(e.target.value)} />
              </Field>
              <Button onClick={recordRemittance}>Record the cash</Button>
              <div />
              <Field label="Note for a difference">
                <Input aria-label="Note for a difference" value={note} onChange={(e) => setNote(e.target.value)} />
              </Field>
              <Button tone="secondary" onClick={resolveRemittance}>Resolve and lock</Button>
            </div>
            <Citation>
              What the couriers collected is compared with what they handed over at the depot. A
              difference is resolved with a note, and the run is then locked.
            </Citation>
          </Panel>
        </>
      ) : null}
    </AdminPage>
  );
}

export default AdminLogisticsOperations;
