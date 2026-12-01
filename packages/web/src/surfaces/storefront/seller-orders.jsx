// Seller portal - batch C of PRD-ORD section 11.1:
//
//   Seller portal | Order dashboard (accept, pack, hand over, reject, partial supply), batch
//                   printing | ORD-005, ORD-006, ORD-004
//
// The seller works its own sub-orders only. Each step is the one the state model allows, and a
// rejection or a partial supply carries a reason the client configured.

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import {
  Alert, Badge, Button, Field, Grid, Input, KeyValue, Panel, Select, Spinner,
} from '../../ui/nop/kit.jsx';
import { AccountLayout } from './account.jsx';

const when = (value) => (value ? new Date(value).toLocaleString('en-GB') : '-');
const tone = {
  New: 'slate', Accepted: 'blue', Packed: 'amber', HandedOver: 'green', Rejected: 'red',
};

export function AccountSellerOrders() {
  const [board, setBoard] = useState(null);
  const [notice, setNotice] = useState(null);
  const [reasons, setReasons] = useState([]);
  const [reasonCode, setReasonCode] = useState('');
  const [comment, setComment] = useState('');
  const [chosen, setChosen] = useState([]);
  const [shortfall, setShortfall] = useState({});

  const load = useCallback(() => {
    api.get('/orders/seller/dashboard')
      .then(setBoard)
      .catch((err) => setBoard({ tasks: [], denied: err.status === 403 }));
    api.get('/orders/reason-codes').then((d) => setReasons(d.codes ?? [])).catch(() => setReasons([]));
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

  const step = async (row, path, done) => say(await post(`/orders/seller/tasks/${row.taskId}/${path}`), done);

  const reject = async (row) => {
    const res = await post(`/orders/${row.orderNumber}/seller-reject`, {
      reasonCode, comment: comment || null,
    });
    say(res, 'The order is rejected, the buyer has been told and any charge has been passed on.');
  };

  const partial = async (row) => {
    const lines = (row.items ?? [])
      .map((i) => ({
        orderItemId: i.orderItemId,
        unavailableQuantity: Number(shortfall[`${row.taskId}:${i.orderItemId}`] ?? 0),
      }))
      .filter((l) => l.unavailableQuantity > 0);
    if (lines.length === 0) {
      setNotice({ tone: 'warning', text: 'Say how many of a line you cannot supply.' });
      return;
    }
    const res = await post(`/orders/seller/tasks/${row.taskId}/partial-supply`, { lines });
    say(res, 'The buyer has been asked whether to take what you can supply.');
  };

  const print = async () => {
    const res = await post('/orders/seller/batch-print', { taskIds: chosen });
    say(res, `The pick list and the packing lists for ${chosen.length} order(s) are ready.`);
  };

  const needsComment = (reasons.find((r) => r.code === reasonCode) ?? {}).commentRequired === true;

  return (
    <AccountLayout title="Orders to work">
      <div className="space-y-4">
        {notice && <Alert tone={notice.tone === 'success' ? 'success' : 'warning'}>{notice.text}</Alert>}
        {board === null ? <Spinner /> : null}
        {board?.denied === true ? (
          <Alert tone="warning">This page is for sellers.</Alert>
        ) : null}

        {board?.ok === true ? (
          <>
            <Panel title={`Your orders (${board.tasks.length})`} bodyClass="p-0">
              <Grid
                columns={[
                  { key: 'orderNumber', header: 'Order', render: (r) => <span className="font-mono text-[12px]">{r.orderNumber}</span> },
                  { key: 'taskStatus', header: 'Step', render: (r) => <Badge tone={tone[r.taskStatus] ?? 'slate'}>{r.taskStatus}</Badge> },
                  { key: 'stageName', header: 'Stage' },
                  {
                    key: 'dueOnUtc',
                    header: 'Due',
                    render: (r) => (r.dueOnUtc
                      ? <span className={r.overdue ? 'text-nop-red font-semibold' : undefined}>{when(r.dueOnUtc)}</span>
                      : '-'),
                  },
                  {
                    key: 'onHold',
                    header: 'On hold',
                    render: (r) => (r.onHold ? <Badge tone="red">yes</Badge> : '-'),
                  },
                  {
                    key: 'items',
                    header: 'Items',
                    render: (r) => (r.items ?? []).map((i) => `${i.quantity} × ${i.productName}`).join(', '),
                  },
                  {
                    key: 'choose',
                    header: 'Print',
                    render: (r) => (
                      <input
                        type="checkbox"
                        aria-label={`Choose ${r.orderNumber} for printing`}
                        checked={chosen.includes(r.taskId)}
                        onChange={(e) => setChosen(e.target.checked
                          ? [...chosen, r.taskId]
                          : chosen.filter((id) => id !== r.taskId))}
                      />
                    ),
                  },
                ]}
                rows={board.tasks}
                rowKey={(r) => r.taskId}
                empty="Nothing to work just now."
              />
            </Panel>

            {chosen.length > 0 && (
              <div>
                <Button variant="brand" size="sm" onClick={print}>
                  {`Print the pick and packing lists (${chosen.length})`}
                </Button>
              </div>
            )}

            {board.tasks.map((row) => (
              <Panel key={row.taskId} title={`Order ${row.orderNumber}`} subtitle={`Step: ${row.taskStatus}`}>
                <KeyValue rows={[
                  ['Stage', row.stageName],
                  ['Due', when(row.dueOnUtc)],
                  ['Payment', row.paymentStatus],
                  ['On hold', row.onHold ? row.holds.map((h) => h.reason).join('; ') : 'no'],
                ]}
                />
                <div className="mt-3 flex flex-wrap gap-2">
                  {row.taskStatus === 'New' && (
                    <Button size="sm" variant="brand" onClick={() => step(row, 'accept', 'The order is accepted.')}>
                      Accept this order
                    </Button>
                  )}
                  {row.taskStatus === 'Accepted' && (
                    <Button size="sm" variant="brand" onClick={() => step(row, 'pack', 'The order is packed.')}>
                      Mark it packed
                    </Button>
                  )}
                  {row.taskStatus === 'Packed' && (
                    <Button size="sm" variant="brand" onClick={() => step(row, 'hand-over', 'The parcel is handed over.')}>
                      Hand it over
                    </Button>
                  )}
                  {['New', 'Accepted'].includes(row.taskStatus) && (
                    <Button size="sm" onClick={() => reject(row)} disabled={!reasonCode}>
                      Reject this order
                    </Button>
                  )}
                </div>
                {['New', 'Accepted'].includes(row.taskStatus) && (
                  <div className="grid gap-3 sm:grid-cols-2 mt-3">
                    <Field label="Why can you not supply it?">
                      <Select aria-label="Why can you not supply it" value={reasonCode} onChange={(e) => setReasonCode(e.target.value)}>
                        <option value="">Choose a reason</option>
                        {reasons.map((r) => <option key={r.code} value={r.code}>{r.text}</option>)}
                      </Select>
                    </Field>
                    {needsComment && (
                      <Field label="Tell us a little more">
                        <Input aria-label="Tell us a little more" value={comment} onChange={(e) => setComment(e.target.value)} />
                      </Field>
                    )}
                  </div>
                )}
                {row.taskStatus === 'Accepted' && (
                  <div className="mt-3">
                    <div className="text-[12.5px] font-semibold mb-1.5">
                      Cannot supply everything? Say how many are short.
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      {(row.items ?? []).map((i) => (
                        <Field key={i.orderItemId} label={`${i.productName} (ordered ${i.quantity})`}>
                          <Input
                            aria-label={`Short of ${i.productName}`}
                            type="number"
                            min="0"
                            max={i.quantity}
                            value={shortfall[`${row.taskId}:${i.orderItemId}`] ?? ''}
                            onChange={(e) => setShortfall({
                              ...shortfall, [`${row.taskId}:${i.orderItemId}`]: e.target.value,
                            })}
                          />
                        </Field>
                      ))}
                    </div>
                    <div className="mt-2">
                      <Button size="sm" onClick={() => partial(row)}>Ask the buyer about the shortfall</Button>
                    </div>
                  </div>
                )}
              </Panel>
            ))}
          </>
        ) : null}
      </div>
    </AccountLayout>
  );
}

export default AccountSellerOrders;
