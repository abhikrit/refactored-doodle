// nopCommerce administration - batch E of PRD-CAT section 11.1:
//
//   Company assortments                                   CAT-040
//   Product edit: fixed prices per currency               CAT-042
//   Order detail: the adjustments on the order total      CAT-042

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { useProduct } from '../../lib/store.jsx';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, Citation, Field, Grid, Input, KeyValue, Panel, Select, Spinner,
  Textarea,
} from '../../ui/nop/kit.jsx';

const crumb = (...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: 'Catalog' }, ...items]} />
);
const amount = (value) => (value === null || value === undefined ? '-' : Number(value).toFixed(2));

/** CAT-040: which products each company may see. */
export function AdminAssortments() {
  const [view, setView] = useState(null);
  const [companies, setCompanies] = useState([]);
  const [products, setProducts] = useState([]);
  const [notice, setNotice] = useState(null);
  const [search, setSearch] = useState('');
  const [form, setForm] = useState({ companyId: '', productIds: [] });

  const load = useCallback(() => {
    api.get('/catalogue/assortments').then(setView).catch((err) => setView({ ok: false, message: err.message }));
    api.get('/identity/companies').then((d) => setCompanies(Array.isArray(d) ? d : (d.companies ?? []))).catch(() => setCompanies([]));
  }, []);
  useEffect(load, [load]);

  // a shop may hold thousands of products, so the picker searches rather than listing them all
  useEffect(() => {
    const timer = setTimeout(() => {
      api.get(`/catalogue/products/all${search ? `?q=${encodeURIComponent(search)}` : ''}`)
        .then((d) => setProducts(d.products ?? []))
        .catch(() => setProducts([]));
    }, 250);
    return () => clearTimeout(timer);
  }, [search]);

  const save = async () => {
    const res = await api.post('/catalogue/assortments', {
      companyId: Number(form.companyId),
      productIds: form.productIds.map(Number),
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({
        tone: 'warning',
        text: res.denied === true
          ? 'Assortments are maintained by the people allowed to change them.'
          : res.message ?? 'The assortment was not saved.',
      });
      return;
    }
    setNotice({
      tone: 'success',
      text: `Saved. ${res.members} members of the company now see only what is on the list.`,
    });
    setForm({ companyId: '', productIds: [] });
    load();
  };

  if (!view) {
    return <AdminPage title="Company assortments" breadcrumb={crumb({ label: 'Company assortments' })}><Spinner /></AdminPage>;
  }

  return (
    <AdminPage
      title="Company assortments"
      breadcrumb={crumb({ label: 'Company assortments' })}
      intro="What each company's buyers may see. A product on a company's list is shown only to that company; a product on no list follows the shop's usual rules."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="Assortments" bodyClass="p-0">
        <Grid
          columns={[
            { key: 'companyName', header: 'Company' },
            { key: 'productIds', header: 'Products', render: (a) => (a.productIds ?? []).length },
            {
              key: 'roleSystemName',
              header: 'Through the role',
              render: (a) => <span className="font-mono text-[12px]">{a.roleSystemName}</span>,
            },
            {
              key: 'edit',
              header: '',
              align: 'right',
              render: (a) => (
                <Button
                  size="sm"
                  onClick={() => setForm({
                    companyId: String(a.companyId),
                    productIds: (a.productIds ?? []).map(String),
                  })}
                >
                  Edit
                </Button>
              ),
            },
          ]}
          rows={view.assortments ?? []}
          rowKey={(a) => a.id}
          empty="No company has its own list, so every buyer sees the whole catalogue."
        />
      </Panel>

      <Panel title={form.companyId ? 'Change the assortment' : 'Add an assortment'}>
        <Field label="Which company" required>
          <Select value={form.companyId} onChange={(e) => setForm({ ...form, companyId: e.target.value })}>
            <option value="">choose one</option>
            {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        <Field label="Find a product" hint="Type part of the name, then pick from the list below.">
          <Input value={search} onChange={(e) => setSearch(e.target.value)} />
        </Field>
        <Field label="Which products" hint="Only these are shown to that company's buyers.">
          <Select
            multiple
            value={form.productIds}
            onChange={(e) => setForm({ ...form, productIds: [...e.target.selectedOptions].map((o) => o.value) })}
          >
            {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
        <Button variant="brand" onClick={save} disabled={form.companyId === ''}>Save</Button>
        <Citation className="mt-3">
          The list works through a customer role of the company's own, so a buyer gains the assortment when they join
          the company and loses it when they leave. Clearing a list opens the products again.
        </Citation>
      </Panel>
    </AdminPage>
  );
}

/** CAT-042 on the product edit page: a price fixed in a currency, instead of a converted one. */
export function CurrencyPricesTab({ productId, onChanged }) {
  const { entities } = useProduct();
  const currencies = entities.currencies ?? [];
  const [rows, setRows] = useState(null);
  const [notice, setNotice] = useState(null);
  const [form, setForm] = useState({ currencyCode: '', price: '' });
  const [check, setCheck] = useState(null);

  const load = useCallback(() => {
    api.get(`/catalogue/products/${productId}/fixed-prices`).then(setRows).catch(() => setRows({ fixedPrices: [] }));
  }, [productId]);
  useEffect(load, [load]);

  const save = async () => {
    const res = await api.post(`/catalogue/products/${productId}/fixed-prices`, {
      currencyCode: form.currencyCode, price: Number(form.price),
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({ tone: 'warning', text: res.message ?? 'The price was not saved.' });
      return;
    }
    setNotice({ tone: 'success', text: 'Saved. Shoppers working in that currency are charged exactly this.' });
    setForm({ currencyCode: '', price: '' });
    load();
    onChanged?.();
  };

  const explain = async (currencyCode, rate) => {
    const res = await api.get(`/catalogue/products/${productId}/price-in/${currencyCode}?rate=${rate ?? 1}`)
      .catch(() => null);
    setCheck(res);
  };

  if (!rows) return <Spinner />;

  return (
    <div className="space-y-4">
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="Prices fixed in a currency" bodyClass={(rows.fixedPrices ?? []).length === 0 ? '' : 'p-0'}>
        {(rows.fixedPrices ?? []).length === 0
          ? (
            <p className="text-[13px] text-nop-muted">
              No fixed price, so every currency shows the shop price converted at the day&apos;s rate.
            </p>
          )
          : (
            <Grid
              columns={[
                { key: 'currencyCode', header: 'Currency' },
                { key: 'price', header: 'Charged', align: 'right', render: (r) => amount(r.price) },
                {
                  key: 'check',
                  header: '',
                  align: 'right',
                  render: (r) => (
                    <Button
                      size="sm"
                      onClick={() => explain(r.currencyCode, currencies.find((c) => c.code === r.currencyCode)?.rate)}
                    >
                      What a buyer pays
                    </Button>
                  ),
                },
              ]}
              rows={rows.fixedPrices}
              rowKey={(r) => r.id}
            />
          )}
      </Panel>

      <Panel title="Fix a price in a currency">
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Currency" required>
            <Select value={form.currencyCode} onChange={(e) => setForm({ ...form, currencyCode: e.target.value })}>
              <option value="">choose one</option>
              {currencies.map((c) => <option key={c.code} value={c.code}>{`${c.code} - ${c.name}`}</option>)}
            </Select>
          </Field>
          <Field label="Price in that currency" required>
            <Input type="number" step="0.01" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
          </Field>
        </div>
        <Button variant="brand" onClick={save} disabled={form.currencyCode === '' || form.price === ''}>Save</Button>
        <Citation className="mt-3">
          A fixed price is what the shopper sees and pays in that currency, whatever the day&apos;s rate. The order keeps
          the amount in the shop&apos;s main currency so the usual conversion gives the fixed price back. A price a
          company has agreed is never replaced by a fixed price.
        </Citation>
      </Panel>

      {check?.ok && (
        <Panel title="What a buyer would pay">
          <KeyValue rows={[
            ['Fixed price applies', check.fixed.applies ? 'yes' : `no - ${check.fixed.reason ?? check.fixed.fallback}`],
            ['Charged', check.fixed.applies ? amount(check.fixed.price) : amount(check.orderLine.shownAmount)],
            ['Kept on the order as', amount(check.orderLine.storedAmount)],
          ]}
          />
        </Panel>
      )}
    </div>
  );
}

/** CAT-042 on the order page: the adjustments the total carries, and a recalculation. */
export function OrderAdjustments({ orderId }) {
  const [view, setView] = useState(null);

  useEffect(() => {
    api.get(`/catalogue/orders/${orderId}/adjustments`)
      .then(setView)
      .catch(() => setView({ ok: false }));
  }, [orderId]);

  if (!view || view.ok !== true) return null;
  if ((view.adjustments ?? []).length === 0) return null;

  return (
    <Panel title="Adjustments on the total" bodyClass="p-0">
      <Grid
        columns={[
          { key: 'label', header: 'What' },
          { key: 'provider', header: 'From' },
          {
            key: 'amount',
            header: 'Amount',
            align: 'right',
            render: (a) => `${a.kind === 'Deduction' ? '-' : '+'}${amount(a.amount)}`,
          },
          { key: 'reference', header: 'Reference', render: (a) => a.reference ?? '-' },
        ]}
        rows={view.adjustments}
        rowKey={(a, i) => `${a.feature}-${i}`}
      />
      <p className="px-3 py-2 text-[12.5px] text-nop-muted">
        Editing the order re-applies these amounts to the new total; nothing is charged or refunded a second time.
      </p>
    </Panel>
  );
}
