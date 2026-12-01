// Storefront - batch E of PRD-ORD section 11.1:
//
//   Storefront - B2B | Requests for quote with custom items, quote comparison and negotiation
//                    | ORD-012, ORD-013
//   Seller portal    | RFQ invitations and quotes | ORD-012, ORD-013
//
// The buyer asks, the invited sellers answer, and the buyer compares, negotiates and accepts. The
// pages are the bundled request pages extended, so nothing here invents a flow of its own.

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import {
  Alert, Badge, Button, Field, Grid, Input, KeyValue, Panel, Select, Spinner,
} from '../../ui/nop/kit.jsx';
import { AccountLayout } from './account.jsx';

const when = (value) => (value ? new Date(value).toLocaleString('en-GB') : '-');
const tone = {
  Submitted: 'blue', Countered: 'amber', Accepted: 'green', Declined: 'slate', Expired: 'red', OrderCreated: 'green',
};

export function AccountQuoteRequests() {
  const [requests, setRequests] = useState(null);
  const [quotes, setQuotes] = useState([]);
  const [comparison, setComparison] = useState(null);
  const [notice, setNotice] = useState(null);
  const [description, setDescription] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [unit, setUnit] = useState('');
  const [notes, setNotes] = useState('');
  const [counter, setCounter] = useState('');

  const load = useCallback(() => {
    api.get('/orders/rfq/requests?mine=true')
      .then((d) => setRequests(d.requests ?? []))
      .catch(() => setRequests([]));
    api.get('/orders/rfq/quotes').then((d) => setQuotes(d.quotes ?? [])).catch(() => setQuotes([]));
  }, []);
  useEffect(() => { load(); }, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };
  const post = (path, body) => api.post(path, body ?? {})
    .catch((err) => err.data ?? { ok: false, message: err.message });

  const ask = async () => {
    const res = await post('/orders/rfq/requests', {
      notes,
      customLines: description
        ? [{ description, quantity: Number(quantity || 1), unit: unit || null }]
        : [],
    });
    say(res, 'Your request has been sent to the sellers who can supply it.');
  };

  const compare = async (request) => {
    const res = await api.get(`/orders/rfq/requests/${request.id}/compare`)
      .catch((err) => err.data ?? { ok: false, message: err.message });
    setComparison(res?.ok === true ? res : null);
    if (res?.ok !== true) setNotice({ tone: 'warning', text: res?.message ?? 'That request could not be compared.' });
  };

  return (
    <AccountLayout title="Requests for a quote">
      <div className="space-y-4">
        {notice && <Alert tone={notice.tone === 'success' ? 'success' : 'warning'}>{notice.text}</Alert>}
        {requests === null ? <Spinner /> : null}

        <Panel title="Ask for a quote" subtitle="Add something we do not list, with the quantity and the unit you buy in.">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="What do you need?">
              <Input aria-label="What do you need" value={description} onChange={(e) => setDescription(e.target.value)} />
            </Field>
            <Field label="How many">
              <Input aria-label="How many" type="number" min="1" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
            </Field>
            <Field label="In what unit">
              <Input aria-label="In what unit" value={unit} onChange={(e) => setUnit(e.target.value)} />
            </Field>
            <Field label="Anything else we should know">
              <Input aria-label="Anything else we should know" value={notes} onChange={(e) => setNotes(e.target.value)} />
            </Field>
          </div>
          <div className="mt-3">
            <Button variant="brand" size="sm" onClick={ask}>Send the request</Button>
          </div>
        </Panel>

        <Panel title={`Your requests (${(requests ?? []).length})`} bodyClass="p-0">
          <Grid
            columns={[
              { key: 'id', header: 'Request' },
              { key: 'status', header: 'State' },
              { key: 'notes', header: 'Notes', render: (r) => (r.notes ?? '-') },
              { key: 'createdOnUtc', header: 'Asked', render: (r) => when(r.createdOnUtc) },
              {
                key: 'compare',
                header: '',
                render: (r) => (
                  <Button size="sm" onClick={() => compare(r)}>Compare the quotes</Button>
                ),
              },
            ]}
            rows={requests ?? []}
            rowKey={(r) => r.id}
            empty="You have not asked for a quote yet."
          />
        </Panel>

        {comparison ? (
          <Panel title="The quotes side by side">
            <Grid
              columns={[
                { key: 'seller', header: 'Seller', render: (q) => (q.seller ?? '-') },
                {
                  key: 'total',
                  header: 'Total',
                  render: (q) => (
                    <span className={Number(q.quoteId) === Number(comparison.lowestTotalQuoteId) ? 'font-semibold text-nop-green' : undefined}>
                      {q.total}
                    </span>
                  ),
                },
                { key: 'validUntil', header: 'Good until', render: (q) => (q.validUntil ? when(q.validUntil) : '-') },
                { key: 'paymentTerms', header: 'Payment', render: (q) => (q.paymentTerms ?? '-') },
                { key: 'deliveryCommitment', header: 'Delivery', render: (q) => (q.deliveryCommitment ?? '-') },
                { key: 'status', header: 'State', render: (q) => <Badge tone={tone[q.status] ?? 'slate'}>{q.status}</Badge> },
                {
                  key: 'act',
                  header: '',
                  render: (q) => (['Submitted', 'Countered'].includes(q.status) ? (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        variant="brand"
                        onClick={async () => {
                          const first = await post(`/orders/rfq/quotes/${q.quoteId}/accept`, {});
                          if (first?.confirmationNeeded) {
                            setNotice({ tone: 'warning', text: first.message });
                            const confirmed = await post(`/orders/rfq/quotes/${q.quoteId}/accept`, { confirmed: true });
                            say(confirmed, 'The quote is accepted and its items are in your basket.');
                          } else {
                            say(first, 'The quote is accepted and its items are in your basket.');
                          }
                          compare({ id: comparison.quotes[0]?.requestQuoteId ?? 0 });
                        }}
                      >
                        Accept
                      </Button>
                      <Button
                        size="sm"
                        onClick={async () => say(
                          await post(`/orders/rfq/quotes/${q.quoteId}/counter`, {
                            party: 'buyer',
                            lines: q.lines.map((l, i) => ({
                              quoteItemId: l.quoteItemId ?? i, unitPrice: Number(counter || l.unitPrice),
                            })),
                          }),
                          'Your price has gone back to the seller.',
                        )}
                      >
                        Offer a price
                      </Button>
                    </div>
                  ) : null),
                },
              ]}
              rows={comparison.quotes}
              rowKey={(q) => q.quoteId}
              empty="No seller has quoted yet."
            />
            <div className="grid gap-3 sm:grid-cols-2 mt-3">
              <Field label="The price you would pay for each">
                <Input aria-label="The price you would pay for each" type="number" value={counter} onChange={(e) => setCounter(e.target.value)} />
              </Field>
            </div>
            <p className="mt-2 text-[11.5px] text-nop-muted">
              The lowest total is marked. Accepting one quote declines the others, and the items of
              the quote replace what is in your basket.
            </p>
          </Panel>
        ) : null}

        <Panel title={`Quotes you have received (${quotes.length})`} bodyClass="p-0">
          <Grid
            columns={[
              { key: 'id', header: 'Quote' },
              { key: 'requestQuoteId', header: 'For request' },
              { key: 'total', header: 'Total', render: (q) => (q.total ?? '-') },
              { key: 'status', header: 'State', render: (q) => <Badge tone={tone[q.status] ?? 'slate'}>{q.status}</Badge> },
              { key: 'expirationDateUtc', header: 'Good until', render: (q) => when(q.expirationDateUtc) },
            ]}
            rows={quotes}
            rowKey={(q) => q.id}
            empty="No quote yet."
          />
        </Panel>
      </div>
    </AccountLayout>
  );
}

/* ============================================ the seller's side ================ */

export function AccountSellerQuotes() {
  const [data, setData] = useState(null);
  const [notice, setNotice] = useState(null);
  const [price, setPrice] = useState({});
  const [validUntil, setValidUntil] = useState('');
  const [paymentTerms, setPaymentTerms] = useState('');
  const [delivery, setDelivery] = useState('');
  const [question, setQuestion] = useState('');

  const load = useCallback(() => {
    api.get('/orders/rfq/seller')
      .then(setData)
      .catch((err) => setData({ requests: [], denied: err.status === 403 }));
  }, []);
  useEffect(() => { load(); }, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };
  const post = (path, body) => api.post(path, body ?? {})
    .catch((err) => err.data ?? { ok: false, message: err.message });

  const quote = async (row) => {
    const lines = (row.lines ?? [])
      .map((l) => ({
        requestQuoteItemId: l.id,
        quantity: l.requestedQuantity,
        unitPrice: Number(price[`${row.requestQuoteId}:${l.id}`] ?? 0),
      }))
      .filter((l) => l.unitPrice > 0);
    if (lines.length === 0) {
      setNotice({ tone: 'warning', text: 'Put a price against at least one line.' });
      return;
    }
    const res = await post(`/orders/rfq/requests/${row.requestQuoteId}/quotes`, {
      lines,
      validUntil: validUntil ? new Date(validUntil).toISOString() : null,
      paymentTerms: paymentTerms || null,
      deliveryCommitment: delivery || null,
    });
    say(res, 'Your quote has gone to the buyer.');
  };

  return (
    <AccountLayout title="Requests you are invited to">
      <div className="space-y-4">
        {notice && <Alert tone={notice.tone === 'success' ? 'success' : 'warning'}>{notice.text}</Alert>}
        {data === null ? <Spinner /> : null}
        {data?.denied === true ? <Alert tone="warning">This page is for sellers.</Alert> : null}

        {(data?.requests ?? []).map((row) => (
          <Panel key={row.requestQuoteId} title={`Request ${row.requestQuoteId}`} subtitle={row.notes ?? null}>
            <KeyValue rows={[
              ['Your lines', String((row.lines ?? []).length)],
              ['Lines of other sellers', String(row.otherLines ?? 0)],
              ['Items we do not list', String((row.customLines ?? []).length)],
            ]}
            />
            {(row.lines ?? []).map((line) => (
              <div key={line.id} className="grid gap-3 sm:grid-cols-2 mt-3">
                <Field label={`${line.productName} (${line.requestedQuantity} asked for)`}>
                  <Input
                    aria-label={`Your price for ${line.productName}`}
                    type="number"
                    value={price[`${row.requestQuoteId}:${line.id}`] ?? ''}
                    onChange={(e) => setPrice({ ...price, [`${row.requestQuoteId}:${line.id}`]: e.target.value })}
                  />
                </Field>
              </div>
            ))}
            <div className="grid gap-3 sm:grid-cols-3 mt-3">
              <Field label="Good until">
                <Input aria-label="Good until" type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} />
              </Field>
              <Field label="Payment terms">
                <Input aria-label="Payment terms" value={paymentTerms} onChange={(e) => setPaymentTerms(e.target.value)} />
              </Field>
              <Field label="When you can deliver">
                <Input aria-label="When you can deliver" value={delivery} onChange={(e) => setDelivery(e.target.value)} />
              </Field>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="brand" size="sm" onClick={() => quote(row)}>Send your quote</Button>
            </div>
            <div className="mt-4">
              <div className="text-[12.5px] font-semibold mb-1.5">Questions about this request</div>
              {(row.questions ?? []).length === 0 ? (
                <p className="text-[12.5px] text-nop-muted">Nobody has asked anything yet.</p>
              ) : (
                <ul className="text-[12.5px] space-y-1">
                  {row.questions.map((q) => (
                    <li key={q.id}>
                      <strong>{q.text}</strong>
                      {q.answer ? ` — ${q.answer}` : ' — not answered yet'}
                    </li>
                  ))}
                </ul>
              )}
              <div className="grid gap-3 sm:grid-cols-[1fr_auto] items-end mt-2">
                <Field label="Ask the buyer something">
                  <Input aria-label="Ask the buyer something" value={question} onChange={(e) => setQuestion(e.target.value)} />
                </Field>
                <Button
                  size="sm"
                  onClick={async () => say(
                    await post(`/orders/rfq/requests/${row.requestQuoteId}/questions`, { text: question }),
                    'Your question has gone to the buyer. Every invited seller sees the answer.',
                  )}
                >
                  Ask
                </Button>
              </div>
            </div>
          </Panel>
        ))}
        {data?.ok === true && (data.requests ?? []).length === 0 ? (
          <Panel title="Nothing to quote"><p className="text-[13px]">You have no open invitations.</p></Panel>
        ) : null}
      </div>
    </AccountLayout>
  );
}

export default AccountQuoteRequests;
