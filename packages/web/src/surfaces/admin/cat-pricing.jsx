// nopCommerce administration - what a buyer pays (batch D of PRD-CAT section 11.1):
//
//   Price lists (native Catalog > Price lists, plus the CAT pricing-conflicts list)  CAT-039
//   Units of measure                                                                CAT-041
//   Product edit: prices, tier prices, the tax category and the packs                CAT-012,
//                                                                                    CAT-014, CAT-041

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, Checkbox, Citation, Field, Grid, Input, KeyValue, Panel,
  Select, Spinner, Textarea,
} from '../../ui/nop/kit.jsx';

const crumb = (...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: 'Catalog' }, ...items]} />
);
const amount = (value) => (value === null || value === undefined ? '-' : Number(value).toFixed(2));
const day = (value) => (value ? new Date(value).toLocaleDateString() : 'any time');

/** CAT-039: the price lists, their conflicts with tier prices, and the import and export. */
export function AdminPriceLists() {
  const [view, setView] = useState(null);
  const [conflicts, setConflicts] = useState(null);
  const [products, setProducts] = useState([]);
  const [roles, setRoles] = useState([]);
  const [notice, setNotice] = useState(null);
  const [form, setForm] = useState({
    id: null,
    name: '',
    isActive: true,
    startDateUtc: '',
    endDateUtc: '',
    calculationType: 'FixedPrice',
    calculationValue: '',
    priority: 1,
    items: '',
    customerRoleNames: [],
  });

  const load = useCallback(() => {
    api.get('/catalogue/price-lists').then(setView).catch((err) => setView({ ok: false, message: err.message }));
    api.get('/catalogue/price-lists/conflicts').then(setConflicts).catch(() => setConflicts(null));
    api.get('/catalogue/products').then((d) => setProducts(Array.isArray(d) ? d : [])).catch(() => setProducts([]));
    api.get('/identity/roles').then((d) => setRoles(Array.isArray(d) ? d : (d.roles ?? []))).catch(() => setRoles([]));
  }, []);
  useEffect(load, [load]);

  const save = async () => {
    const items = form.items.split('\n').map((line) => line.trim()).filter(Boolean)
      .map((line) => {
        const [sku, price] = line.split('|').map((p) => p.trim());
        const product = products.find((p) => String(p.sku) === sku || String(p.id) === sku);
        return {
          productId: product?.id ?? Number(sku),
          manualPrice: price === undefined || price === '' ? null : Number(price),
        };
      })
      .filter((i) => Number.isFinite(i.productId));
    const res = await api.post('/catalogue/price-lists', {
      id: form.id,
      name: form.name,
      isActive: form.isActive,
      startDateUtc: form.startDateUtc === '' ? null : new Date(form.startDateUtc).toISOString(),
      endDateUtc: form.endDateUtc === '' ? null : new Date(form.endDateUtc).toISOString(),
      calculationType: form.calculationType,
      calculationValue: form.calculationValue === '' ? 0 : Number(form.calculationValue),
      priority: Number(form.priority),
      items,
      customerRoleNames: form.customerRoleNames,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({
        tone: 'warning',
        text: res.denied === true
          ? 'Price lists are maintained by the people allowed to change them.'
          : res.message ?? 'The price list was not saved.',
      });
      return;
    }
    setNotice({
      tone: 'success',
      text: `Saved, with ${res.items.length} products and ${res.roles} customer roles. The change is in the audit trail.`,
    });
    setForm({
      id: null,
      name: '',
      isActive: true,
      startDateUtc: '',
      endDateUtc: '',
      calculationType: 'FixedPrice',
      calculationValue: '',
      priority: 1,
      items: '',
      customerRoleNames: [],
    });
    load();
  };

  const remove = async (id) => {
    const res = await api.del(`/catalogue/price-lists/${id}`).catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: 'Deleted.' }
      : { tone: 'warning', text: res.message ?? 'It was not deleted.' });
    load();
  };

  const exportLists = async () => {
    const res = await api.get('/catalogue/price-lists/export').catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: `${res.rows.length} rows ready to download as a spreadsheet.` }
      : { tone: 'warning', text: res.message ?? 'Nothing was exported.' });
  };

  if (!view) {
    return <AdminPage title="Price lists" breadcrumb={crumb({ label: 'Price lists' })}><Spinner /></AdminPage>;
  }
  if (view.ok !== true) {
    return (
      <AdminPage title="Price lists" breadcrumb={crumb({ label: 'Price lists' })}>
        <Alert tone="warning">{view.message}</Alert>
      </AdminPage>
    );
  }

  const customerLevel = (view.priceLists ?? []).filter((l) => (l.customerIds ?? []).length > 0);

  return (
    <AdminPage
      title="Price lists"
      breadcrumb={crumb({ label: 'Price lists' })}
      intro="The prices a customer or a customer role has agreed. A list applies while it is active and inside its dates; a tier price for the same buyer is charged instead of it."
      actions={<Button onClick={exportLists}>Export</Button>}
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      {view.strategyInForce === null && (
        <Alert tone="info">
          When a buyer is on more than one list, which one applies is a client value with no default; until it is set
          the lowest of the list prices is charged, as a new shop does.
        </Alert>
      )}
      {customerLevel.length > 0 && view.cacheProductPrices === true && (
        <Alert tone="warning" title="The price cache is on while lists are assigned to individual customers">
          The cache remembers a price by customer role and store, not by customer, so one buyer could be shown
          another&apos;s agreed price. Switch the cache off, or give those lists a customer role.
        </Alert>
      )}

      <Panel title="Lists" bodyClass="p-0">
        <Grid
          columns={[
            { key: 'name', header: 'Name' },
            {
              key: 'isActive',
              header: 'State',
              render: (l) => (l.isActive ? <Badge tone="green">active</Badge> : <Badge tone="slate">off</Badge>),
            },
            { key: 'dates', header: 'From', render: (l) => day(l.startDateUtc) },
            { key: 'until', header: 'Until', render: (l) => day(l.endDateUtc) },
            {
              key: 'calculationType',
              header: 'How the price is worked out',
              render: (l) => `${l.calculationType} ${amount(l.calculationValue)}`,
            },
            { key: 'priority', header: 'Order' },
            { key: 'items', header: 'Products', render: (l) => (l.items ?? []).length },
            {
              key: 'for',
              header: 'For',
              render: (l) => [
                (l.customerRoleNames ?? []).join(', '),
                (l.customerIds ?? []).length > 0 ? `${l.customerIds.length} named customers` : null,
              ].filter(Boolean).join('; ') || 'nobody yet',
            },
            {
              key: 'edit',
              header: '',
              align: 'right',
              render: (l) => (
                <span className="flex gap-2 justify-end">
                  <Button
                    size="sm"
                    onClick={() => setForm({
                      id: l.id,
                      name: l.name,
                      isActive: l.isActive === true,
                      startDateUtc: l.startDateUtc ? String(l.startDateUtc).slice(0, 10) : '',
                      endDateUtc: l.endDateUtc ? String(l.endDateUtc).slice(0, 10) : '',
                      calculationType: l.calculationType,
                      calculationValue: l.calculationValue ?? '',
                      priority: l.priority ?? 1,
                      items: (l.items ?? []).map((i) => {
                        const product = products.find((p) => Number(p.id) === Number(i.productId));
                        return `${product?.sku ?? i.productId}${i.manualPrice === null ? '' : ` | ${i.manualPrice}`}`;
                      }).join('\n'),
                      customerRoleNames: l.customerRoleNames ?? [],
                    })}
                  >
                    Edit
                  </Button>
                  <Button size="sm" onClick={() => remove(l.id)}>Delete</Button>
                </span>
              ),
            },
          ]}
          rows={view.priceLists ?? []}
          rowKey={(l) => l.id}
          empty="No price list yet, so every buyer pays the product price."
        />
      </Panel>

      <Panel title={form.id ? 'Edit the price list' : 'Add a price list'}>
        <Field label="Name" required>
          <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </Field>
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Active from" hint="Leave empty for straight away.">
            <Input type="date" value={form.startDateUtc} onChange={(e) => setForm({ ...form, startDateUtc: e.target.value })} />
          </Field>
          <Field label="Active until" hint="Leave empty for no end.">
            <Input type="date" value={form.endDateUtc} onChange={(e) => setForm({ ...form, endDateUtc: e.target.value })} />
          </Field>
          <Field label="How the price is worked out" required>
            <Select value={form.calculationType} onChange={(e) => setForm({ ...form, calculationType: e.target.value })}>
              {(view.calculationTypes ?? []).map((t) => <option key={t} value={t}>{t}</option>)}
            </Select>
          </Field>
          <Field label="Value" required hint="A price for a fixed price, otherwise the amount or the percentage.">
            <Input type="number" step="0.01" value={form.calculationValue} onChange={(e) => setForm({ ...form, calculationValue: e.target.value })} />
          </Field>
          <Field label="Order" hint="Lower numbers are preferred where the shop chooses by order.">
            <Input type="number" value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })} />
          </Field>
        </div>
        <Field
          label="Products"
          hint="One a line: the product code, and after a bar an agreed price for that product. Without a price the list works it out."
        >
          <Textarea rows={4} value={form.items} onChange={(e) => setForm({ ...form, items: e.target.value })} />
        </Field>
        <Field label="Which customer roles">
          <Select
            multiple
            value={form.customerRoleNames}
            onChange={(e) => setForm({
              ...form, customerRoleNames: [...e.target.selectedOptions].map((o) => o.value),
            })}
          >
            {roles.map((r) => (
              <option key={r.systemName ?? r.name} value={r.systemName ?? r.name}>{r.name ?? r.systemName}</option>
            ))}
          </Select>
        </Field>
        <div className="mb-3">
          <Checkbox
            label="Active"
            checked={form.isActive}
            onChange={(e) => setForm({ ...form, isActive: e.target.checked })}
          />
        </div>
        <Button variant="brand" onClick={save} disabled={form.name === ''}>{form.id ? 'Save' : 'Add'}</Button>
        <Citation className="mt-3">
          A list has no store and no currency of its own: it applies in every store, and its amounts are in the shop&apos;s
          main currency, converted when they are shown. Giving a company its price is better done through the
          company&apos;s own customer role than customer by customer.
        </Citation>
      </Panel>

      <Panel
        title="Where a price list and a tier price both apply"
        subtitle="The tier price is charged, so these need a decision"
        bodyClass={(conflicts?.conflicts ?? []).length === 0 ? '' : 'p-0'}
      >
        {(conflicts?.conflicts ?? []).length === 0
          ? <p className="text-[13px] text-nop-muted">No product has both.</p>
          : (
            <Grid
              columns={[
                { key: 'productName', header: 'Product' },
                { key: 'priceListName', header: 'Price list' },
                { key: 'listPrice', header: 'List price', align: 'right', render: (c) => amount(c.listPrice) },
                {
                  key: 'tierPrices',
                  header: 'Tier prices',
                  render: (c) => c.tierPrices.map((t) => `${t.quantity}+ at ${amount(t.price)}`).join(', '),
                },
                { key: 'charged', header: 'What the buyer pays' },
              ]}
              rows={conflicts.conflicts}
              rowKey={(c) => `${c.priceListId}-${c.productId}`}
            />
          )}
      </Panel>
    </AdminPage>
  );
}

/** CAT-041: the units a product is sold in, and what the open decision means for quantities. */
export function AdminMeasureUnits() {
  const [view, setView] = useState(null);
  const [notice, setNotice] = useState(null);
  const [form, setForm] = useState({
    id: null, code: '', name: '', baseUnitCode: '', conversionFactor: '',
  });

  const load = useCallback(() => {
    api.get('/catalogue/measure-units').then(setView).catch((err) => setView({ ok: false, message: err.message }));
  }, []);
  useEffect(load, [load]);

  const save = async () => {
    const res = await api.post('/catalogue/measure-units', {
      id: form.id,
      code: form.code,
      name: form.name,
      baseUnitCode: form.baseUnitCode === '' ? null : form.baseUnitCode,
      conversionFactor: form.conversionFactor === '' ? null : Number(form.conversionFactor),
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({ tone: 'warning', text: res.message ?? 'The unit was not saved.' });
      return;
    }
    setNotice({ tone: 'success', text: 'Saved.' });
    setForm({
      id: null, code: '', name: '', baseUnitCode: '', conversionFactor: '',
    });
    load();
  };

  if (!view) {
    return <AdminPage title="Units of measure" breadcrumb={crumb({ label: 'Units of measure' })}><Spinner /></AdminPage>;
  }

  return (
    <AdminPage
      title="Units of measure"
      breadcrumb={crumb({ label: 'Units of measure' })}
      intro="The units products are sold in, and how many base units each one is."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      <Alert tone="info" title="Whole units only, for now">
        This shop sells in whole base units: a quantity such as 2.5 kg is refused. Selling fractions would change how
        quantities are stored everywhere, so it waits on a decision that is still open.
      </Alert>

      <Panel title="Units" bodyClass="p-0">
        <Grid
          columns={[
            { key: 'code', header: 'Code' },
            { key: 'name', header: 'Name' },
            { key: 'baseUnitCode', header: 'Base unit', render: (u) => u.baseUnitCode ?? 'it is a base unit' },
            { key: 'conversionFactor', header: 'Base units in one', align: 'right' },
            {
              key: 'edit',
              header: '',
              align: 'right',
              render: (u) => (
                <Button
                  size="sm"
                  onClick={() => setForm({
                    id: u.id,
                    code: u.code,
                    name: u.name,
                    baseUnitCode: u.baseUnitCode ?? '',
                    conversionFactor: u.conversionFactor,
                  })}
                >
                  Edit
                </Button>
              ),
            },
          ]}
          rows={view.units ?? []}
          rowKey={(u) => u.id}
          empty="No unit yet."
        />
      </Panel>

      <Panel title={form.id ? 'Edit the unit' : 'Add a unit'}>
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Code" required>
            <Input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} />
          </Field>
          <Field label="Name" required>
            <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </Field>
          <Field label="Base unit" hint="The code of the unit this one is counted in.">
            <Input value={form.baseUnitCode} onChange={(e) => setForm({ ...form, baseUnitCode: e.target.value })} />
          </Field>
          <Field label="Base units in one" required hint="Above zero.">
            <Input
              type="number"
              step="0.001"
              value={form.conversionFactor}
              onChange={(e) => setForm({ ...form, conversionFactor: e.target.value })}
            />
          </Field>
        </div>
        <Button variant="brand" onClick={save} disabled={form.code === '' || form.name === ''}>
          {form.id ? 'Save' : 'Add'}
        </Button>
      </Panel>
    </AdminPage>
  );
}

/** CAT-012, CAT-014 and CAT-041 on the product edit page: the prices a buyer may be charged. */
export function PricesTab({ productId, product, onChanged }) {
  const [parts, setParts] = useState(null);
  const [tax, setTax] = useState(null);
  const [packs, setPacks] = useState(null);
  const [categories, setCategories] = useState(null);
  const [notice, setNotice] = useState(null);
  const [form, setForm] = useState({
    price: product?.price ?? '', taxCategoryId: product?.taxCategoryId ?? '', isTaxExempt: product?.isTaxExempt === true,
  });
  const [tier, setTier] = useState({
    quantity: '', price: '', customerRole: '', startDateTimeUtc: '', endDateTimeUtc: '', storeId: '',
  });
  const [roles, setRoles] = useState([]);

  const load = useCallback(() => {
    api.get(`/catalogue/products/${productId}/price-parts`).then(setParts).catch(() => setParts(null));
    api.get(`/catalogue/products/${productId}/tax?amount=100`).then(setTax).catch(() => setTax(null));
    api.get(`/catalogue/products/${productId}/packs`).then(setPacks).catch(() => setPacks(null));
    api.get('/catalogue/tax-categories').then(setCategories).catch(() => setCategories(null));
    api.get('/identity/roles').then((d) => setRoles(Array.isArray(d) ? d : (d.roles ?? []))).catch(() => setRoles([]));
  }, [productId]);
  useEffect(load, [load]);

  const save = async () => {
    const res = await api.patch(`/catalogue/products/${productId}`, {
      price: form.price === '' ? null : Number(form.price),
      taxCategoryId: form.taxCategoryId === '' ? null : Number(form.taxCategoryId),
      isTaxExempt: form.isTaxExempt,
    }).catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: 'Saved.' }
      : { tone: 'warning', text: res.message ?? 'Nothing was saved.' });
    load();
    onChanged?.();
  };

  const addTier = async () => {
    const existing = (product?.tierPrices ?? []);
    const res = await api.patch(`/catalogue/products/${productId}`, {
      tierPrices: [...existing, {
        quantity: Number(tier.quantity),
        price: Number(tier.price),
        customerRole: tier.customerRole === '' ? null : tier.customerRole,
        startDateTimeUtc: tier.startDateTimeUtc === '' ? null : new Date(tier.startDateTimeUtc).toISOString(),
        endDateTimeUtc: tier.endDateTimeUtc === '' ? null : new Date(tier.endDateTimeUtc).toISOString(),
        storeId: tier.storeId === '' ? null : Number(tier.storeId),
      }],
    }).catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: 'The tier price applies from the date you gave, and is kept in the version history.' }
      : { tone: 'warning', text: res.message ?? 'The tier price was not added.' });
    setTier({
      quantity: '', price: '', customerRole: '', startDateTimeUtc: '', endDateTimeUtc: '', storeId: '',
    });
    load();
    onChanged?.();
  };

  return (
    <div className="space-y-4">
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="Price">
        <Field label="Price" required>
          <Input type="number" step="0.01" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
        </Field>
        <Field label="Tax category" hint="The tax provider reads the rate from this.">
          <Select value={form.taxCategoryId} onChange={(e) => setForm({ ...form, taxCategoryId: e.target.value })}>
            <option value="">none</option>
            {(categories?.categories ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        {categories?.defaultStated === false && (
          <p className="text-[11.5px] text-nop-muted mb-3">
            No default tax category is set for this shop, so nothing is pre-selected here.
          </p>
        )}
        <div className="mb-3">
          <Checkbox
            label="No tax on this product"
            checked={form.isTaxExempt}
            onChange={(e) => setForm({ ...form, isTaxExempt: e.target.checked })}
          />
        </div>
        <Button variant="brand" onClick={save}>Save</Button>
        {tax?.ok && (
          <KeyValue
            className="mt-3"
            rows={[
              ['Tax on 100', tax.taxExempt ? `none - ${tax.reason}` : `${amount(tax.tax)} at ${tax.rate}%`],
              ['Where the rate comes from', tax.rateSource ?? tax.owner],
            ]}
          />
        )}
      </Panel>

      <Panel title="Tier prices" subtitle="A price for buying more, for a role, a store and a period" bodyClass="p-0">
        <Grid
          columns={[
            { key: 'quantity', header: 'From quantity' },
            { key: 'price', header: 'Price', align: 'right', render: (t) => amount(t.price) },
            { key: 'customerRole', header: 'Which customers', render: (t) => t.customerRole ?? 'everyone' },
            { key: 'storeId', header: 'Store', render: (t) => (t.storeId ? `store ${t.storeId}` : 'every store') },
            { key: 'startDateTimeUtc', header: 'From', render: (t) => day(t.startDateTimeUtc) },
            { key: 'endDateTimeUtc', header: 'Until', render: (t) => day(t.endDateTimeUtc) },
          ]}
          rows={product?.tierPrices ?? []}
          rowKey={(t, i) => `${t.quantity}-${i}`}
          empty="No tier price, so the price above applies at every quantity."
        />
      </Panel>

      <Panel title="Add a tier price">
        <div className="grid gap-3 md:grid-cols-3">
          <Field label="From quantity" required>
            <Input type="number" value={tier.quantity} onChange={(e) => setTier({ ...tier, quantity: e.target.value })} />
          </Field>
          <Field label="Price" required>
            <Input type="number" step="0.01" value={tier.price} onChange={(e) => setTier({ ...tier, price: e.target.value })} />
          </Field>
          <Field label="Which customers">
            <Select value={tier.customerRole} onChange={(e) => setTier({ ...tier, customerRole: e.target.value })}>
              <option value="">everyone</option>
              {roles.map((r) => (
                <option key={r.systemName ?? r.name} value={r.systemName ?? r.name}>{r.name ?? r.systemName}</option>
              ))}
            </Select>
          </Field>
          <Field label="From">
            <Input type="date" value={tier.startDateTimeUtc} onChange={(e) => setTier({ ...tier, startDateTimeUtc: e.target.value })} />
          </Field>
          <Field label="Until">
            <Input type="date" value={tier.endDateTimeUtc} onChange={(e) => setTier({ ...tier, endDateTimeUtc: e.target.value })} />
          </Field>
          <Field label="Only in store" hint="A store number; empty means every store.">
            <Input type="number" value={tier.storeId} onChange={(e) => setTier({ ...tier, storeId: e.target.value })} />
          </Field>
        </div>
        <Button onClick={addTier} disabled={tier.quantity === '' || tier.price === ''}>Add</Button>
      </Panel>

      {parts?.ok && (
        <Panel title="What a buyer would be charged" subtitle="The agreed prices this product is in">
          <KeyValue rows={[
            ['Price lists this product is in', (parts.priceList?.candidates ?? []).length === 0
              ? 'none'
              : parts.priceList.candidates.map((c) => `${c.name} at ${amount(c.price)}`).join(', ')],
            parts.priceList?.applies
              ? ['Which one applies', `${parts.priceList.chosen.name} (${parts.priceList.strategy})`]
              : null,
            ['Tier price at this quantity', parts.tierPrice
              ? `${amount(parts.tierPrice.price)} from ${parts.tierPrice.quantity}`
              : 'none'],
          ]}
          />
          <Citation className="mt-3">
            Where both apply, the tier price is charged: that is how nopCommerce works. The price-lists page lists every
            product where that happens, so sales staff can decide.
          </Citation>
        </Panel>
      )}

      {(packs?.packs ?? []).length > 0 && (
        <Panel title="Packs" bodyClass="p-0">
          <Grid
            columns={[
              { key: 'name', header: 'Pack' },
              { key: 'baseUnits', header: 'Base units', align: 'right' },
            ]}
            rows={packs.packs}
            rowKey={(p) => p.code}
            footer={(
              <tr>
                <td colSpan={2} className="text-[12px] text-nop-muted px-3 py-2">
                  Quantities are whole numbers of packs while the decision on fractional selling is open.
                </td>
              </tr>
            )}
          />
        </Panel>
      )}
    </div>
  );
}
