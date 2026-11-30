// nopCommerce administration - batch J of PRD-CAT section 11.1:
//
//   Catalogue analytics                    CAT-034   New
//   Product edit: trade fields             CAT-015   Native page + CAT tab (in cat.jsx)
//
// The Catalogue API page below is not in the chapter's screen table, because the API clients,
// tokens, scopes and rate limits belong to PRD-INT-001 and its surfaces. It is here so the held
// CAT-011 can be shown and tried; it moves to the integration module when that is built.

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, Citation, Field, Grid, Input, KeyValue, Panel, Select,
  Spinner, StatTile,
} from '../../ui/nop/kit.jsx';

const when = (value) => (value ? new Date(value).toLocaleString() : '-');
const pct = (value) => (value === null || value === undefined ? 'not available' : `${(Number(value) * 100).toFixed(1)}%`);
const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (count) => new Date(Date.now() - count * 86400000).toISOString().slice(0, 10);

/* ===================================================== CAT-034 the analytics === */

export function AdminCatalogueAnalytics() {
  const [from, setFrom] = useState(daysAgo(30));
  const [to, setTo] = useState(today());
  const [listings, setListings] = useState(null);
  const [engagement, setEngagement] = useState(null);

  const load = useCallback(() => {
    const query = `?from=${from}&to=${to}`;
    api.get(`/catalogue/analytics/listings${query}`)
      .then(setListings)
      .catch((err) => setListings({ ok: false, denied: err.status === 403 }));
    api.get(`/catalogue/analytics/engagement${query}`)
      .then(setEngagement)
      .catch((err) => setEngagement({ ok: false, denied: err.status === 403 }));
  }, [from, to]);
  useEffect(load, [load]);

  return (
    <AdminPage title="Catalogue analytics">
      <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: 'Reports' }, { label: 'Catalogue analytics' }]} />
      <Alert tone="info">Prototype default - decision PAID-STUB pending</Alert>
      {listings?.denied === true || engagement?.denied === true ? (
        <Alert tone="warning">This report is for the people allowed to see catalogue analytics.</Alert>
      ) : null}

      <Panel title="Period">
        <Field label="From"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="To"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        <Button onClick={load}>Show</Button>
      </Panel>

      {listings === null || engagement === null ? <Spinner /> : null}

      {listings?.ok === true ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatTile label="Listings on sale" value={listings.published} tone="green" />
            <StatTile label="On sale with no stock" value={listings.publishedOutOfStock} tone="yellow" />
            <StatTile label="Out-of-stock rate" value={pct(listings.outOfStockRate)} tone="red" />
            <StatTile label="Turned down in the period" value={listings.rejectionsTotal} tone="blue" />
          </div>

          <Panel title="Listings by state">
            <Grid
              columns={[
                { header: 'State', render: (row) => row.state },
                { header: 'Listings', render: (row) => row.count, align: 'right' },
              ]}
              rows={Object.entries(listings.byState).map(([state, count]) => ({ state, count }))}
              empty="No listing has been created yet."
            />
          </Panel>

          <Panel title="Listings by category">
            <Grid
              columns={[
                { header: 'Category', render: (row) => row.name ?? `#${row.categoryId}` },
                { header: 'Listings', render: (row) => row.listings, align: 'right' },
                { header: 'On sale', render: (row) => row.published, align: 'right' },
                { header: 'With no stock', render: (row) => row.outOfStock, align: 'right' },
              ]}
              rows={listings.byCategory}
              empty="No listing is mapped to a category."
            />
          </Panel>

          <Panel title="Why listings were turned down">
            <Grid
              columns={[
                { header: 'Reason', render: (row) => row.reason },
                { header: 'Times', render: (row) => row.count, align: 'right' },
              ]}
              rows={Object.entries(listings.rejections).map(([reason, count]) => ({ reason, count }))}
              empty="No listing was turned down in this period."
            />
          </Panel>
        </>
      ) : null}

      {engagement?.ok === true ? (
        <>
          <Panel title="Products">
            <Grid
              columns={[
                { header: 'Product', render: (row) => row.name ?? `#${row.productId}` },
                { header: 'Views', render: (row) => row.views, align: 'right' },
                { header: 'In lists', render: (row) => row.listImpressions, align: 'right' },
                { header: 'Clicks from lists', render: (row) => row.listClicks, align: 'right' },
                { header: 'Click-through', render: (row) => pct(row.clickThrough), align: 'right' },
                { header: 'Added to a cart', render: (row) => row.cartAdds, align: 'right' },
                { header: 'Added to a wishlist', render: (row) => row.wishlistAdds, align: 'right' },
                { header: 'Ordered', render: (row) => row.orders, align: 'right' },
                { header: 'Conversion', render: (row) => pct(row.conversion), align: 'right' },
              ]}
              rows={engagement.products}
              empty="Nothing has been viewed in this period."
            />
          </Panel>

          <Panel title="Categories and search">
            <Grid
              columns={[
                { header: 'List', render: (row) => row.name },
                { header: 'In lists', render: (row) => row.listImpressions, align: 'right' },
                { header: 'Clicks', render: (row) => row.listClicks, align: 'right' },
                { header: 'Click-through', render: (row) => pct(row.clickThrough), align: 'right' },
                { header: 'Ordered', render: (row) => row.orders, align: 'right' },
                { header: 'Conversion', render: (row) => pct(row.conversion), align: 'right' },
              ]}
              rows={[
                ...engagement.categories.map((c) => ({ ...c, name: c.name ?? `#${c.categoryId}` })),
                { ...engagement.search, name: 'Search results' },
              ]}
              empty="No list has been shown in this period."
            />
          </Panel>

          <Panel title="From the web analytics feed">
            <KeyValue
              rows={[
                ['Bounce rate', engagement.webAnalytics.available ? pct(engagement.webAnalytics.bounceRate) : 'not available'],
                ['Filter use', engagement.webAnalytics.available
                  ? Object.entries(engagement.webAnalytics.filterUse ?? {}).map(([k, v]) => `${k}: ${v}`).join(', ')
                  : 'not available'],
              ]}
            />
            {engagement.note ? <Citation>{engagement.note}</Citation> : null}
          </Panel>
        </>
      ) : null}
    </AdminPage>
  );
}

/* ======================================================= CAT-011 the API ====== */

export function AdminCatalogueApi() {
  const [data, setData] = useState(null);
  const [client, setClient] = useState({
    name: '', token: '', scopes: ['products.read'], storeIds: '1', rateLimit: '', windowSeconds: 60,
  });
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    api.get('/catalogue/api-clients')
      .then(setData)
      .catch((err) => setData({ denied: err.status === 403, message: err.message }));
  }, []);
  useEffect(load, [load]);

  const save = async () => {
    const res = await api.post('/catalogue/api-clients', {
      ...client,
      storeIds: String(client.storeIds).split(',').map((s) => s.trim()).filter(Boolean).map(Number),
      rateLimit: client.rateLimit === '' ? null : Number(client.rateLimit),
    }).catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: 'Saved. The token is kept and never shown again.' }
      : { tone: 'warning', text: res.message ?? 'The client was not saved.' });
    if (res.ok === true) {
      setClient({
        name: '', token: '', scopes: ['products.read'], storeIds: '1', rateLimit: '', windowSeconds: 60,
      });
      load();
    }
  };

  return (
    <AdminPage title="Catalogue API">
      <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: 'Configuration' }, { label: 'Catalogue API' }]} />
      <Alert tone="info">Prototype default - decisions API-01, API-GW and PAID-STUB pending</Alert>
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {data?.denied === true ? <Alert tone="warning">This page is for the platform team.</Alert> : null}
      {data === null ? <Spinner /> : null}

      {data?.clients ? (
        <>
          <Panel title="Clients that may read and write the catalogue">
            <Grid
              columns={[
                { header: 'Name', render: (row) => row.name },
                { header: 'What it may do', render: (row) => (row.scopes ?? []).join(', ') },
                { header: 'Shops', render: (row) => ((row.storeIds ?? []).length === 0 ? 'Any' : row.storeIds.join(', ')) },
                { header: 'Calls allowed', render: (row) => (row.rateLimit ? `${row.rateLimit} every ${row.windowSeconds}s` : 'No limit set') },
                { header: 'Added', render: (row) => when(row.createdOnUtc) },
              ]}
              rows={data.clients}
              empty="No client has been registered."
            />
            <Citation>
              {'The clients, their tokens, what each may do and how many calls each may make belong to the '
              + 'integration module. They are kept here until it is built, and the catalogue answers on '
              + `version ${data.version}.`}
            </Citation>
          </Panel>

          <Panel title="Register a client">
            <Field label="Name"><Input value={client.name} onChange={(e) => setClient({ ...client, name: e.target.value })} /></Field>
            <Field label="Token" hint="The client sends it as a bearer token. It is stored and never shown again.">
              <Input value={client.token} onChange={(e) => setClient({ ...client, token: e.target.value })} />
            </Field>
            <Field label="What it may do">
              <Select
                aria-label="What it may do"
                multiple
                value={client.scopes}
                onChange={(e) => setClient({
                  ...client,
                  scopes: [...e.target.selectedOptions].map((o) => o.value),
                })}
              >
                {(data.scopes ?? []).map((s) => <option key={s} value={s}>{s}</option>)}
              </Select>
            </Field>
            <Field label="Shops" hint="Shop numbers, separated by commas. Empty means any shop.">
              <Input value={client.storeIds} onChange={(e) => setClient({ ...client, storeIds: e.target.value })} />
            </Field>
            <Field label="Calls allowed in the window" hint="Leave it empty for no limit.">
              <Input type="number" value={client.rateLimit} onChange={(e) => setClient({ ...client, rateLimit: e.target.value })} />
            </Field>
            <Field label="Window in seconds">
              <Input type="number" value={client.windowSeconds} onChange={(e) => setClient({ ...client, windowSeconds: e.target.value })} />
            </Field>
            <Button onClick={save} disabled={!client.name || !client.token}>Register client</Button>
          </Panel>

          <Panel title="Calls">
            <Grid
              columns={[
                { header: 'Client', render: (row) => row.clientName ?? 'not known' },
                { header: 'Resource', render: (row) => row.resource },
                {
                  header: 'Answer',
                  render: (row) => (
                    <Badge tone={row.status < 300 ? 'success' : (row.status === 429 ? 'warning' : 'danger')}>
                      {row.status}
                    </Badge>
                  ),
                },
                { header: 'Why', render: (row) => row.message ?? '-' },
                { header: 'When', render: (row) => when(row.atUtc) },
              ]}
              rows={[...(data.calls ?? [])].reverse().slice(0, 50)}
              empty="No call has been made yet."
            />
            <Citation>
              Every call that is refused is written down here, with the reason and the client.
            </Citation>
          </Panel>
        </>
      ) : null}
    </AdminPage>
  );
}

/* ========================= the product edit tabs of CAT-015 and CAT-019 ======= */

/** PRD-CAT-015: the customs code, the country of origin and the duty note. */
export function TradeFieldsTab({ productId, onChanged }) {
  const [data, setData] = useState(null);
  const [form, setForm] = useState({ hsCode: '', countryOfOriginId: '', dutyNote: '' });
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    api.get(`/catalogue/products/${productId}/trade-fields`)
      .then((d) => {
        setData(d);
        setForm({
          hsCode: d.tradeFields?.hsCode ?? '',
          countryOfOriginId: d.tradeFields?.countryOfOriginId ?? '',
          dutyNote: d.tradeFields?.dutyNote ?? '',
        });
      })
      .catch((err) => setData({ ok: false, message: err.message }));
  }, [productId]);
  useEffect(load, [load]);

  const save = async () => {
    const res = await api.post(`/catalogue/products/${productId}/trade-fields`, {
      hsCode: form.hsCode === '' ? null : form.hsCode,
      countryOfOriginId: form.countryOfOriginId === '' ? null : Number(form.countryOfOriginId),
      dutyNote: form.dutyNote === '' ? null : form.dutyNote,
    }).catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? {
        tone: 'success',
        text: res.formatStated === true
          ? 'Saved. These values are printed on the export papers.'
          : 'Saved. No shape has been set for a customs code yet, so any code is accepted.',
      }
      : { tone: 'warning', text: res.message ?? 'Nothing was saved.' });
    if (res.ok === true) {
      load();
      if (onChanged) onChanged();
    }
  };

  if (data === null) return <Spinner />;
  return (
    <>
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      <Field label="Customs (HS) code">
        <Input value={form.hsCode} onChange={(e) => setForm({ ...form, hsCode: e.target.value })} />
      </Field>
      <Field label="Country of origin">
        <Select
          aria-label="Country of origin"
          value={form.countryOfOriginId}
          onChange={(e) => setForm({ ...form, countryOfOriginId: e.target.value })}
        >
          <option value="">Not stated</option>
          {(data.countries ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </Select>
      </Field>
      <Field label="Duty information" hint="What the buyer or the carrier needs to know about duty.">
        <Input value={form.dutyNote} onChange={(e) => setForm({ ...form, dutyNote: e.target.value })} />
      </Field>
      <Button onClick={save}>Save</Button>
      <Citation>
        A listing offered for delivery abroad cannot be sent for review until the customs code and
        the country of origin are filled in.
      </Citation>
    </>
  );
}

/** PRD-CAT-019: the regulatory values, the certificates and the compliance status of one listing. */
export function RegulatoryTab({ productId, onChanged }) {
  const [fields, setFields] = useState(null);
  const [detail, setDetail] = useState(null);
  const [values, setValues] = useState({});
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    api.get(`/catalogue/products/${productId}/regulatory`)
      .then((d) => {
        setFields(d.fields ?? []);
        setValues(Object.fromEntries((d.fields ?? []).map((f) => [f.name, f.value ?? ''])));
      })
      .catch(() => setFields([]));
    api.get(`/catalogue/products/${productId}/certificates`)
      .then(setDetail)
      .catch((err) => setDetail({ message: err.message }));
  }, [productId]);
  useEffect(load, [load]);

  const save = async () => {
    const res = await api.post(`/catalogue/products/${productId}/regulatory`, { values })
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: `Saved ${res.stored} value${res.stored === 1 ? '' : 's'}.` }
      : { tone: 'warning', text: res.message ?? 'Nothing was saved.' });
    if (res.ok === true) {
      load();
      if (onChanged) onChanged();
    }
  };

  if (fields === null || detail === null) return <Spinner />;
  return (
    <>
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {fields.length === 0 ? (
        <p className="text-sm text-slate-600">
          This listing is not in a category that asks for regulatory details.
        </p>
      ) : (
        <>
          {fields.map((field) => (
            <Field key={field.id} label={field.name} required={field.isRequired}>
              <Input
                value={values[field.name] ?? ''}
                onChange={(e) => setValues({ ...values, [field.name]: e.target.value })}
              />
            </Field>
          ))}
          <Button onClick={save}>Save</Button>
        </>
      )}
      <div className="mt-4">
        <Grid
          columns={[
            { header: 'Certificate', render: (row) => row.type },
            { header: 'Number', render: (row) => row.number },
            { header: 'Issuer', render: (row) => row.issuer },
            { header: 'Valid to', render: (row) => String(row.validToUtc ?? '').slice(0, 10) },
            {
              header: 'Status',
              render: (row) => (
                <Badge tone={row.status === 'Valid' ? 'success' : (row.status === 'Expired' ? 'danger' : 'warning')}>
                  {row.status}
                </Badge>
              ),
            },
          ]}
          rows={detail.certificates ?? []}
          empty="No certificate is on file for this listing."
        />
      </div>
      <KeyValue
        rows={[
          ['Compliance status', detail.complianceStatus?.status ?? 'Pending'],
          ['Reason', detail.complianceStatus?.reason ?? '-'],
          ['Changed', when(detail.complianceStatus?.changedOnUtc)],
        ]}
      />
      <Citation>
        Certificates and the compliance status are kept on the Compliance and certificates page,
        where the people who look after them work.
      </Citation>
    </>
  );
}
