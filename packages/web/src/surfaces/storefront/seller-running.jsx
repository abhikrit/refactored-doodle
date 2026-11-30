// Storefront and seller portal - the rest of what sellers and buyers do (PRD-SEL section 11.1):
//
//   Rate the seller of a completed order   SEL-012 (My account)
//   Seller help pages and templates        SEL-023
//   How you are doing                      SEL-011 (the seller's own KPIs)

import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../lib/api.js';
import {
  Alert, Badge, Button, Field, Grid, Input, KeyValue, Panel, Select, Spinner, Textarea,
} from '../../ui/nop/kit.jsx';
import { AccountLayout } from './account.jsx';
import { SellerPortalNav } from './seller-verification.jsx';

const day = (value) => (value ? new Date(value).toLocaleDateString('en-GB') : '-');
const percent = (value) => (value === null || value === undefined ? '-' : `${(Number(value) * 100).toFixed(1)}%`);

/** SEL-012: the buyer rates the seller of a completed order. */
export function AccountRateSeller() {
  const [orders, setOrders] = useState(null);
  const [state, setState] = useState({});
  const [form, setForm] = useState({});
  const [notice, setNotice] = useState(null);

  const load = useCallback(async () => {
    const mine = await api.get('/orders/mine').catch(() => []);
    const list = Array.isArray(mine) ? mine : (mine.orders ?? []);
    setOrders(list);
    const checks = {};
    for (const order of list) {
      // eslint-disable-next-line no-await-in-loop
      checks[order.id] = await api.get(`/sellers/ratings/can-rate/${order.id}`).catch(() => null);
    }
    setState(checks);
  }, []);
  useEffect(() => { load(); }, [load]);

  const rate = async (order) => {
    const res = await api.post('/sellers/ratings', {
      orderId: order.id,
      score: Number(form[order.id]?.score ?? 0),
      comment: form[order.id]?.comment ?? null,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({ tone: 'warning', text: res.message ?? 'That could not be saved.' });
      return;
    }
    setNotice({
      tone: 'success',
      text: res.waitsForModeration
        ? 'Thank you. We look at every rating before it goes on the seller’s page.'
        : 'Thank you. Your rating is on the seller’s page.',
    });
    load();
  };

  if (!orders) return <AccountLayout title="Rate a seller"><Spinner /></AccountLayout>;

  const rateable = orders.filter((o) => state[o.id]?.allowed === true);
  const already = orders.filter((o) => state[o.id]?.alreadyRated === true);

  return (
    <AccountLayout title="Rate a seller">
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      <Panel title="Orders you can rate">
        {rateable.length === 0
          ? (
            <p className="text-[13px] text-nop-muted">
              You can rate the seller of an order once it is complete.
            </p>
          )
          : (
            <ul className="divide-y divide-gray-100">
              {rateable.map((order) => (
                <li key={order.id} className="py-3">
                  <p className="text-[13px] font-medium mb-2">
                    Order
                    {' '}
                    {order.orderNumber}
                    {' '}
                    <span className="text-nop-muted">{day(order.placedOnUtc)}</span>
                  </p>
                  <div className="grid gap-3 md:grid-cols-3">
                    <Field label="Your score" required>
                      <Select
                        value={form[order.id]?.score ?? ''}
                        onChange={(e) => setForm({
                          ...form, [order.id]: { ...form[order.id], score: e.target.value },
                        })}
                      >
                        <option value="">choose</option>
                        {[1, 2, 3, 4, 5].map((score) => (
                          <option key={score} value={score}>{score}</option>
                        ))}
                      </Select>
                    </Field>
                    <div className="md:col-span-2">
                      <Field label="Anything you would like to say">
                        <Input
                          value={form[order.id]?.comment ?? ''}
                          onChange={(e) => setForm({
                            ...form, [order.id]: { ...form[order.id], comment: e.target.value },
                          })}
                        />
                      </Field>
                    </div>
                  </div>
                  <Button variant="brand" onClick={() => rate(order)}>Send my rating</Button>
                </li>
              ))}
            </ul>
          )}
      </Panel>

      {already.length > 0 && (
        <Panel title="You have already rated these">
          <ul className="text-[13px] space-y-1">
            {already.map((order) => (
              <li key={order.id}>
                {order.orderNumber}
                {' - '}
                {state[order.id]?.rating?.score}
                {' out of 5'}
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </AccountLayout>
  );
}

/** SEL-023: the help pages and templates, for sellers only. */
export function AccountSellerHelp() {
  const [page, setPage] = useState(null);

  useEffect(() => {
    api.get('/sellers/help').then(setPage).catch((err) => setPage({ ok: false, message: err.message }));
  }, []);

  if (!page) return <AccountLayout title="Help for sellers"><Spinner /></AccountLayout>;

  return (
    <AccountLayout title="Help for sellers">
      <SellerPortalNav here="/account/seller/help" />
      {page.denied === true && <Alert tone="info">{page.message}</Alert>}
      {(page.topics ?? []).length === 0 && page.denied !== true && (
        <Alert tone="info">No help pages have been published yet.</Alert>
      )}
      {(page.topics ?? []).map((topic) => (
        <Panel key={topic.systemName} title={topic.title}>
          {topic.body && <p className="text-[13px] whitespace-pre-line">{topic.body}</p>}
          {(topic.templates ?? []).length > 0 && (
            <ul className="mt-3 text-[13px] space-y-1">
              {topic.templates.map((template) => (
                <li key={template.downloadId}>
                  <Badge tone="slate">template</Badge>
                  {' '}
                  {template.filename}
                </li>
              ))}
            </ul>
          )}
        </Panel>
      ))}
    </AccountLayout>
  );
}

/** SEL-011: the seller's own numbers, which only it can see. */
export function AccountSellerPerformance() {
  const [view, setView] = useState(null);

  useEffect(() => {
    api.get('/sellers/my-performance')
      .then(setView)
      .catch((err) => setView({ ok: false, message: err.message }));
  }, []);

  if (!view) return <AccountLayout title="How you are doing"><Spinner /></AccountLayout>;
  if (view.ok !== true) {
    return (
      <AccountLayout title="How you are doing">
        <SellerPortalNav here="/account/seller/performance" />
        <Alert tone="info">{view.message ?? 'This page is for sellers.'}</Alert>
      </AccountLayout>
    );
  }

  const latest = (view.snapshots ?? [])[0] ?? null;

  return (
    <AccountLayout title="How you are doing">
      <SellerPortalNav here="/account/seller/performance" />
      {latest
        ? (
          <Panel title={`Up to ${day(latest.periodTo)}`}>
            <KeyValue rows={[
              ['Orders', String(latest.orders)],
              ['Fulfilled', String(latest.ordersFulfilled)],
              ['Cancelled', percent(latest.cancellationRate)],
              ['Returned', percent(latest.returnRate)],
              ['Delivered on time', percent(latest.onTimeDeliveryRate)],
              ['Complaints', latest.complaintCountKnown ? String(latest.complaintCount) : 'not counted yet'],
            ]}
            />
          </Panel>
        )
        : <Alert tone="info">We have not measured your account yet.</Alert>}

      {(view.interventions ?? []).length > 0 && (
        <Panel title="What we have asked you about" bodyClass="p-0">
          <Grid
            columns={[
              { key: 'kpi', header: 'What' },
              { key: 'observed', header: 'Yours', render: (i) => String(i.observed) },
              { key: 'threshold', header: 'Our limit', render: (i) => String(i.threshold) },
              { key: 'action', header: 'What happened' },
              { key: 'createdOnUtc', header: 'When', render: (i) => day(i.createdOnUtc) },
            ]}
            rows={view.interventions}
            rowKey={(i) => i.id}
          />
        </Panel>
      )}

      {(view.snapshots ?? []).length > 1 && (
        <Panel title="Before" bodyClass="p-0">
          <Grid
            columns={[
              { key: 'periodTo', header: 'Up to', render: (s) => day(s.periodTo) },
              { key: 'orders', header: 'Orders' },
              { key: 'cancellationRate', header: 'Cancelled', render: (s) => percent(s.cancellationRate) },
              { key: 'returnRate', header: 'Returned', render: (s) => percent(s.returnRate) },
              { key: 'onTimeDeliveryRate', header: 'On time', render: (s) => percent(s.onTimeDeliveryRate) },
            ]}
            rows={view.snapshots.slice(1)}
            rowKey={(s) => s.id}
          />
        </Panel>
      )}
    </AccountLayout>
  );
}
