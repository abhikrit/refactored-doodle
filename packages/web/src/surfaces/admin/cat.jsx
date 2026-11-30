// nopCommerce administration - the catalogue of batch A (PRD-CAT section 11.1):
//
//   Categories (tree, ACL, stores, slugs)   CAT-001
//   Product edit and create                 CAT-002
//   Product code patterns                   CAT-003
//
// Editing a product goes through the one product-service host, so what the form may do and what
// the import or the API may do are the same thing.

import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../../lib/api.js';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, ButtonBar, Checkbox, Citation, Field, Grid, Input, KeyValue,
  Panel, Select, Spinner, Tabs, Textarea,
} from '../../ui/nop/kit.jsx';
import {
  AttributesTab, AuditTab, LanguagesTab, MediaTab, QualityTab, SpecificationsTab,
} from './cat-content.jsx';
import { LifecycleTab, VersionsTab } from './cat-lifecycle.jsx';
import { PricesTab } from './cat-pricing.jsx';
import { CurrencyPricesTab } from './cat-assortments.jsx';
import { VariantsTab } from './cat-build.jsx';
import { AvailabilityTab } from './cat-policy.jsx';
import { TradeFieldsTab, RegulatoryTab } from './cat-analytics.jsx';
import { ServiceTab } from './cat-services.jsx';

const catalogCrumb = (...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: 'Catalog' }, ...items]} />
);
const configurationCrumb = (...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: 'Configuration' }, ...items]} />
);

const stateTone = (state) => ({
  Published: 'green',
  Approved: 'green',
  InReview: 'amber',
  Draft: 'slate',
  Paused: 'amber',
  Rejected: 'red',
}[state] ?? 'slate');

/** CAT-001: the category tree, and what decides who sees a category. */
export function AdminCategories() {
  const [rows, setRows] = useState(null);
  const [tree, setTree] = useState(null);
  const [notice, setNotice] = useState(null);
  const [form, setForm] = useState({
    id: null,
    name: '',
    parentCategoryId: '',
    displayOrder: '',
    published: true,
    subjectToAcl: false,
    limitedToCustomerRoles: [],
    limitedToStores: '',
    localizedNames: '',
  });
  const [roles, setRoles] = useState([]);

  const load = useCallback(() => {
    api.get('/catalogue/taxonomy/admin').then(setRows).catch(() => setRows([]));
    api.get('/catalogue/taxonomy').then(setTree).catch(() => setTree(null));
    api.get('/identity/roles').then((d) => setRoles(Array.isArray(d) ? d : (d.roles ?? []))).catch(() => setRoles([]));
  }, []);
  useEffect(load, [load]);

  const save = async () => {
    const localized = {};
    for (const pair of form.localizedNames.split(',').map((p) => p.trim()).filter(Boolean)) {
      const [languageId, value] = pair.split(':').map((p) => p.trim());
      if (languageId) localized[languageId] = value ?? '';
    }
    const res = await api.post('/catalogue/taxonomy', {
      id: form.id,
      name: form.name,
      parentCategoryId: form.parentCategoryId === '' ? 0 : Number(form.parentCategoryId),
      displayOrder: form.displayOrder === '' ? 0 : Number(form.displayOrder),
      published: form.published,
      subjectToAcl: form.subjectToAcl,
      limitedToCustomerRoles: form.limitedToCustomerRoles,
      limitedToStores: form.limitedToStores
        ? form.limitedToStores.split(',').map((s) => Number(s.trim())).filter((x) => !Number.isNaN(x))
        : [],
      localizedNames: localized,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({
        tone: 'warning',
        text: res.denied === true
          ? `${res.message} The category tree is maintained by administrators.`
          : res.message ?? 'The category was not saved.',
      });
      return;
    }
    setNotice({
      tone: 'success',
      text: res.seNameUnique
        ? `Saved. Its web address is /${res.seName}.`
        : `Saved. Another category already used that web address, so this one is /${res.seName}.`,
    });
    setForm({
      id: null,
      name: '',
      parentCategoryId: '',
      displayOrder: '',
      published: true,
      subjectToAcl: false,
      limitedToCustomerRoles: [],
      limitedToStores: '',
      localizedNames: '',
    });
    load();
  };

  if (!rows) {
    return (
      <AdminPage title="Categories" breadcrumb={catalogCrumb({ label: 'Categories' })}>
        <Spinner />
      </AdminPage>
    );
  }

  const nameOf = (id) => rows.find((c) => Number(c.id) === Number(id))?.name ?? '-';

  return (
    <AdminPage
      title="Categories"
      breadcrumb={catalogCrumb({ label: 'Categories' })}
      intro="The tree shoppers browse. A category is shown only when it is published, allowed for the shopper's customer role and mapped to the store they are in."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="The tree" bodyClass="p-0">
        <Grid
          columns={[
            { key: 'name', header: 'Category', render: (c) => <span className="font-medium">{c.name}</span> },
            { key: 'parentCategoryId', header: 'Under', render: (c) => (c.parentCategoryId ? nameOf(c.parentCategoryId) : 'the top') },
            { key: 'displayOrder', header: 'Order', align: 'right' },
            {
              key: 'published',
              header: 'Published',
              render: (c) => <Badge tone={c.published ? 'green' : 'slate'}>{c.published ? 'yes' : 'no'}</Badge>,
            },
            {
              key: 'acl',
              header: 'Limited to',
              render: (c) => ((c.limitedToCustomerRoles ?? []).length > 0
                ? c.limitedToCustomerRoles.join(', ')
                : 'everyone'),
            },
            {
              key: 'stores',
              header: 'Stores',
              render: (c) => ((c.limitedToStores ?? []).length > 0 ? c.limitedToStores.join(', ') : 'all'),
            },
            {
              key: 'edit',
              header: '',
              align: 'right',
              render: (c) => (
                <Button
                  size="sm"
                  onClick={() => setForm({
                    id: c.id,
                    name: c.name,
                    parentCategoryId: c.parentCategoryId ?? '',
                    displayOrder: c.displayOrder ?? '',
                    published: c.published !== false,
                    subjectToAcl: c.subjectToAcl === true,
                    limitedToCustomerRoles: c.limitedToCustomerRoles ?? [],
                    limitedToStores: (c.limitedToStores ?? []).join(', '),
                    localizedNames: Object.entries(c.localizedNames ?? {})
                      .map(([k, v]) => `${k}:${v}`).join(', '),
                  })}
                >
                  Edit
                </Button>
              ),
            },
          ]}
          rows={rows}
          rowKey={(c) => c.id}
        />
      </Panel>

      {tree?.hidden?.length > 0 && (
        <Panel title="Not shown to shoppers" bodyClass="p-0">
          <Grid
            dense
            columns={[
              { key: 'name', header: 'Category' },
              { key: 'why', header: 'Why' },
            ]}
            rows={tree.hidden}
            rowKey={(c) => c.id}
          />
        </Panel>
      )}

      <Panel title={form.id ? `Edit category: ${form.name}` : 'Add a category'}>
        <Field label="Name" required>
          <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </Field>
        <Field label="Under" hint="Left empty, the category sits at the top of the tree.">
          <Select
            value={form.parentCategoryId}
            onChange={(e) => setForm({ ...form, parentCategoryId: e.target.value })}
          >
            <option value="">the top</option>
            {rows.filter((c) => Number(c.id) !== Number(form.id)).map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </Select>
        </Field>
        <Field label="Display order">
          <Input type="number" value={form.displayOrder} onChange={(e) => setForm({ ...form, displayOrder: e.target.value })} />
        </Field>
        <Field label="Names in other languages" hint="For example 2:Majani, 3:Tiyi - the language number, then the name.">
          <Input value={form.localizedNames} onChange={(e) => setForm({ ...form, localizedNames: e.target.value })} />
        </Field>
        <div className="mb-3">
          <Checkbox
            label="Published"
            checked={form.published}
            onChange={(e) => setForm({ ...form, published: e.target.checked })}
          />
        </div>
        <div className="mb-3">
          <Checkbox
            label="Only for certain customer roles"
            hint="The native access control list."
            checked={form.subjectToAcl}
            onChange={(e) => setForm({ ...form, subjectToAcl: e.target.checked })}
          />
        </div>
        {form.subjectToAcl && (
          <Field label="Which customer roles">
            <Select
              multiple
              value={form.limitedToCustomerRoles}
              onChange={(e) => setForm({
                ...form, limitedToCustomerRoles: [...e.target.selectedOptions].map((o) => o.value),
              })}
            >
              {roles.map((r) => (
                <option key={r.systemName ?? r.name} value={r.systemName ?? r.name}>
                  {r.name ?? r.systemName}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Only in these stores" hint="Store numbers, separated by commas. Left empty, every store shows it.">
          <Input value={form.limitedToStores} onChange={(e) => setForm({ ...form, limitedToStores: e.target.value })} />
        </Field>
        <Button variant="brand" onClick={save}>{form.id ? 'Save' : 'Add'}</Button>
        <Citation className="mt-3">
          Two categories with the same name do not fight over one web address: the second gets a number after it, as
          nopCommerce does. Only administrators maintain the tree.
        </Citation>
      </Panel>
    </AdminPage>
  );
}

/** CAT-002: the product itself, through the one product-service host. */
export function AdminProductEditor() {
  const { id } = useParams();
  if (id === 'new') return <AdminProductCreate />;
  return <AdminProductEdit productId={id} />;
}

/** CAT-002: a new product starts as a draft, with its code made from the active pattern. */
function AdminProductCreate() {
  const navigate = useNavigate();
  const [notice, setNotice] = useState(null);
  const [categories, setCategories] = useState([]);
  const [form, setForm] = useState({
    name: '', shortDescription: '', fullDescription: '', price: '', stockQuantity: '', categoryIds: [],
  });

  useEffect(() => {
    api.get('/catalogue/taxonomy/admin').then((d) => setCategories(Array.isArray(d) ? d : [])).catch(() => setCategories([]));
  }, []);

  const create = async () => {
    const res = await api.post('/catalogue/products', {
      name: form.name,
      shortDescription: form.shortDescription,
      fullDescription: form.fullDescription,
      price: form.price === '' ? null : Number(form.price),
      stockQuantity: form.stockQuantity === '' ? null : Number(form.stockQuantity),
      categoryIds: form.categoryIds.map(Number),
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({ tone: 'warning', text: res.message ?? 'The product was not created.' });
      return;
    }
    navigate(`/admin/catalog/products/${res.product.id}`);
  };

  return (
    <AdminPage
      title="Add a new product"
      breadcrumb={catalogCrumb({ label: 'Products', to: '/admin/catalog/products' }, { label: 'Add new' })}
      intro="A new product starts as a draft, whoever creates it, and goes on sale only once everything it needs is there."
      actions={<ButtonBar backTo="/admin/catalog/products" />}
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      <Panel title="Product info">
        <Field label="Product name" required>
          <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </Field>
        <Field label="Short description">
          <Input value={form.shortDescription} onChange={(e) => setForm({ ...form, shortDescription: e.target.value })} />
        </Field>
        <Field label="Full description">
          <Textarea rows={4} value={form.fullDescription} onChange={(e) => setForm({ ...form, fullDescription: e.target.value })} />
        </Field>
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Price">
            <Input type="number" step="0.01" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
          </Field>
          <Field label="Stock quantity">
            <Input type="number" value={form.stockQuantity} onChange={(e) => setForm({ ...form, stockQuantity: e.target.value })} />
          </Field>
        </div>
        <Field label="Categories">
          <Select
            multiple
            value={form.categoryIds}
            onChange={(e) => setForm({ ...form, categoryIds: [...e.target.selectedOptions].map((o) => o.value) })}
          >
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        <Button variant="brand" onClick={create} disabled={form.name === ''}>Create</Button>
        <Citation className="mt-3">
          A product code is made from the active pattern when none is given, and a seller's product is always its own.
        </Citation>
      </Panel>
    </AdminPage>
  );
}

function AdminProductEdit({ productId }) {
  const id = productId;
  const [state, setState] = useState(null);
  const [notice, setNotice] = useState(null);
  const [tab, setTab] = useState('info');
  const [form, setForm] = useState(null);
  const [file, setFile] = useState({ fileName: '', kind: 'picture' });

  const load = useCallback(() => {
    api.get(`/catalogue/products/${id}/state`)
      .then((d) => {
        setState(d);
        if (d.ok === true) {
          setForm({
            name: d.product.name ?? '',
            shortDescription: d.product.shortDescription ?? '',
            fullDescription: d.product.fullDescription ?? '',
            sku: d.product.sku ?? '',
            gtin: d.product.gtin ?? '',
            price: d.product.price ?? '',
            stockQuantity: d.product.stockQuantity ?? '',
            weightKg: d.product.weightKg ?? '',
            length: d.product.length ?? '',
            width: d.product.width ?? '',
            height: d.product.height ?? '',
            published: d.product.published === true,
          });
        }
      })
      .catch((err) => setState({ ok: false, message: err.message }));
  }, [id]);
  const [openedOnUtc] = useState(() => new Date().toISOString());
  useEffect(load, [load]);
  // CAT-032: opening the edit page is itself recorded, with the user, the time and the address
  useEffect(() => { api.post(`/catalogue/products/${id}/audit/view`, {}).catch(() => {}); }, [id]);
  // CAT-023: what is typed and not saved goes to this user's draft buffer, never to the product
  useEffect(() => {
    if (!form) return undefined;
    const timer = setTimeout(() => {
      api.post(`/catalogue/products/${id}/autosave`, { values: form }).catch(() => {});
    }, 4000);
    return () => clearTimeout(timer);
  }, [id, form]);

  const save = async () => {
    const res = await api.patch(`/catalogue/products/${id}`, {
      name: form.name,
      shortDescription: form.shortDescription,
      fullDescription: form.fullDescription,
      gtin: form.gtin,
      price: form.price === '' ? null : Number(form.price),
      stockQuantity: form.stockQuantity === '' ? null : Number(form.stockQuantity),
      weightKg: form.weightKg === '' ? null : Number(form.weightKg),
      length: form.length === '' ? null : Number(form.length),
      width: form.width === '' ? null : Number(form.width),
      height: form.height === '' ? null : Number(form.height),
      published: form.published,
      openedOnUtc,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({
        tone: 'warning',
        text: res.messageKey === 'Cat.EditConflict'
          ? `${res.message} It was saved by ${res.savedBy}.`
          : res.message ?? 'Nothing was saved.',
      });
      return;
    }
    if (res.lifecycle?.withdrawn === true) {
      setNotice({ tone: 'warning', text: res.lifecycle.message });
      load();
      return;
    }
    setNotice({
      tone: res.publishedRequested && res.published !== true ? 'warning' : 'success',
      text: res.publishedRequested && res.published !== true
        ? `Saved, but the listing is not on sale: ${res.decidedBy ?? 'the publish gate'} held it back.`
        : 'Saved.',
    });
    load();
  };

  const upload = async (kind = 'document') => {
    const path = kind === 'picture'
      ? `/catalogue/products/${id}/pictures`
      : `/catalogue/products/${id}/documents`;
    const res = await api.post(path, {
      fileName: file.fileName,
      contentType: kind === 'picture' ? 'image/jpeg' : 'application/pdf',
      fileContent: kind === 'picture' ? 'ÿØÿ a picture' : '%PDF-1.4 a document',
    }).catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: kind === 'picture' ? 'Picture added.' : 'Document added.' }
      : {
        tone: 'warning',
        text: res.refusedByUploadPolicy
          ? `${res.message} Nothing was stored.`
          : res.message ?? 'That file was not accepted.',
      });
    setFile({ fileName: '', kind: file.kind });
    load();
  };

  if (!state) {
    return (
      <AdminPage title="Edit product" breadcrumb={catalogCrumb({ label: 'Products', to: '/admin/catalog/products' })}>
        <Spinner />
      </AdminPage>
    );
  }
  if (state.ok !== true) {
    return (
      <AdminPage title="Edit product" breadcrumb={catalogCrumb({ label: 'Products', to: '/admin/catalog/products' })}>
        <Alert tone="warning">{state.message}</Alert>
      </AdminPage>
    );
  }

  const tabs = [
    { id: 'info', label: 'Product info' },
    { id: 'prices', label: 'Prices' },
    { id: 'currencies', label: 'Currency prices' },
    { id: 'inventory', label: 'Inventory' },
    { id: 'specifications', label: 'Specifications' },
    { id: 'attributes', label: 'Attributes' },
    { id: 'variants', label: 'Variants' },
    { id: 'media', label: 'Pictures and media' },
    { id: 'languages', label: 'Languages' },
    { id: 'shipping', label: 'Shipping' },
    { id: 'trade', label: 'Customs and trade' },
    { id: 'regulatory', label: 'Regulatory and certificates' },
    { id: 'availability', label: 'Availability and rules' },
    { id: 'service', label: 'Service and booking' },
    { id: 'quality', label: 'Quality check' },
    { id: 'lifecycle', label: 'Review and sale' },
    { id: 'versions', label: 'Versions' },
    { id: 'audit', label: 'History' },
  ];

  return (
    <AdminPage
      title={`Edit product details - ${state.product.name}`}
      breadcrumb={catalogCrumb(
        { label: 'Products', to: '/admin/catalog/products' },
        { label: state.product.name },
      )}
      actions={<ButtonBar onSave={save} backTo="/admin/catalog/products" />}
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="Where this listing stands">
        <KeyValue rows={[
          ['State', <Badge tone={stateTone(state.state)}>{state.state}</Badge>],
          ['On sale', state.product.published ? 'yes' : 'no'],
          ['Product code', state.product.sku ?? 'none yet'],
          state.pauseReasons.length > 0 ? ['Held back because', state.pauseReasons.join(', ')] : null,
          ['Publish gate', state.publishGateInstalled
            ? 'the listing lifecycle decides when this goes on sale'
            : 'no lifecycle is installed in this wave, so the value you save stands'],
        ]}
        />
        {state.mandatory.ok !== true && (
          <Alert tone="warning" className="mt-3" title="This listing cannot go on sale yet">
            {state.mandatory.message}
          </Alert>
        )}
      </Panel>

      <div>
        <Tabs tabs={tabs} active={tab} onChange={setTab} />
        <div className="border border-t-0 border-nop-border bg-white p-4">
          {tab === 'info' && form && (
            <>
              <Field label="Product name" required>
                <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </Field>
              <Field label="Short description">
                <Input
                  value={form.shortDescription}
                  onChange={(e) => setForm({ ...form, shortDescription: e.target.value })}
                />
              </Field>
              <Field label="Full description" required hint="A listing cannot go on sale without it.">
                <Textarea
                  rows={4}
                  value={form.fullDescription}
                  onChange={(e) => setForm({ ...form, fullDescription: e.target.value })}
                />
              </Field>
              <Field label="Product code (SKU)" hint="Left empty when the product was created, a code was made from the active pattern.">
                <Input value={form.sku} readOnly />
              </Field>
              <Field label="GTIN">
                <Input value={form.gtin} onChange={(e) => setForm({ ...form, gtin: e.target.value })} />
              </Field>
              <Checkbox
                label="On sale"
                checked={form.published}
                onChange={(e) => setForm({ ...form, published: e.target.checked })}
              />
            </>
          )}
          {tab === 'prices' && (
            <PricesTab productId={id} product={state.product} onChanged={load} />
          )}
          {tab === 'currencies' && <CurrencyPricesTab productId={id} onChanged={load} />}
          {tab === 'inventory' && form && (
            <>
              <Field label="Stock quantity">
                <Input
                  type="number"
                  value={form.stockQuantity}
                  onChange={(e) => setForm({ ...form, stockQuantity: e.target.value })}
                />
              </Field>
              <Citation>
                What a shopper may buy is the stock here, after every module that holds stock back has had its say.
              </Citation>
            </>
          )}
          {tab === 'specifications' && <SpecificationsTab productId={id} />}
          {tab === 'attributes' && <AttributesTab productId={id} />}
          {tab === 'variants' && <VariantsTab productId={id} onChanged={load} />}
          {tab === 'media' && (
            <div className="space-y-4">
              <MediaTab productId={id} />
              <Panel title="Documents" subtitle="A document a buyer may be given with the order">
                <Field label="File name" hint="A document must really be a document: the file itself is checked.">
                  <Input value={file.fileName} onChange={(e) => setFile({ ...file, fileName: e.target.value })} />
                </Field>
                <Button onClick={() => upload('document')}>Add the document</Button>
                <Citation className="mt-3">
                  The file types and sizes allowed here are the platform's upload policy, not the catalogue's: a
                  refused file is never stored.
                </Citation>
              </Panel>
            </div>
          )}
          {tab === 'languages' && <LanguagesTab productId={id} />}
          {tab === 'trade' && <TradeFieldsTab productId={id} onChanged={load} />}
          {tab === 'regulatory' && <RegulatoryTab productId={id} onChanged={load} />}
          {tab === 'availability' && (
            <AvailabilityTab productId={id} product={state.product} onChanged={load} />
          )}
          {tab === 'service' && <ServiceTab productId={id} onChanged={load} />}
          {tab === 'quality' && <QualityTab productId={id} />}
          {tab === 'lifecycle' && <LifecycleTab productId={id} onChanged={load} />}
          {tab === 'versions' && <VersionsTab productId={id} onChanged={load} />}
          {tab === 'audit' && <AuditTab productId={id} />}
          {tab === 'shipping' && form && (
            <>
              <Field label="Weight">
                <Input type="number" step="0.01" value={form.weightKg} onChange={(e) => setForm({ ...form, weightKg: e.target.value })} />
              </Field>
              <div className="grid gap-3 md:grid-cols-3">
                <Field label="Length">
                  <Input type="number" step="0.01" value={form.length} onChange={(e) => setForm({ ...form, length: e.target.value })} />
                </Field>
                <Field label="Width">
                  <Input type="number" step="0.01" value={form.width} onChange={(e) => setForm({ ...form, width: e.target.value })} />
                </Field>
                <Field label="Height">
                  <Input type="number" step="0.01" value={form.height} onChange={(e) => setForm({ ...form, height: e.target.value })} />
                </Field>
              </div>
              <Citation>These are what delivery is priced and planned from.</Citation>
            </>
          )}
        </div>
      </div>
    </AdminPage>
  );
}

/** CAT-003: the patterns product codes are made from. */
export function AdminSkuPatterns() {
  const [view, setView] = useState(null);
  const [notice, setNotice] = useState(null);
  const [form, setForm] = useState({
    id: null, prefix: '', includeYear: true, sequenceDigits: 5, isActive: true,
  });

  const load = useCallback(() => {
    api.get('/catalogue/sku-patterns').then(setView).catch((err) => setView({ ok: false, message: err.message }));
  }, []);
  useEffect(load, [load]);

  const save = async () => {
    const res = await api.post('/catalogue/sku-patterns', {
      id: form.id,
      prefix: form.prefix,
      includeYear: form.includeYear,
      sequenceDigits: Number(form.sequenceDigits),
      isActive: form.isActive,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'warning', text: res.message ?? 'The pattern was not saved.' }); return; }
    setNotice({ tone: 'success', text: 'Saved. The codes already given are not changed.' });
    setForm({
      id: null, prefix: '', includeYear: true, sequenceDigits: 5, isActive: true,
    });
    load();
  };

  if (!view) {
    return (
      <AdminPage title="Product codes" breadcrumb={configurationCrumb({ label: 'Product codes' })}>
        <Spinner />
      </AdminPage>
    );
  }

  return (
    <AdminPage
      title="Product codes"
      breadcrumb={configurationCrumb({ label: 'Product codes' })}
      intro="Product codes are made from the active pattern when a product is saved without one, so no two products share a code."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      {view.lockRetries === null && (
        <Alert tone="info">
          How many times the code generator retries when two products are saved at the same moment is a client value
          with no default (cat.sku.lockretries).
        </Alert>
      )}

      <Panel title="Patterns" bodyClass={(view.patterns ?? []).length === 0 ? '' : 'p-0'}>
        {(view.patterns ?? []).length === 0
          ? <p className="text-[13px] text-nop-muted">No pattern is set, so a product keeps whatever code it is saved with.</p>
          : (
            <Grid
              columns={[
                { key: 'prefix', header: 'Prefix', render: (p) => p.prefix || '-' },
                { key: 'includeYear', header: 'Year', render: (p) => (p.includeYear ? 'yes' : 'no') },
                { key: 'sequenceDigits', header: 'Digits' },
                { key: 'sequence', header: 'Last number used', render: (p) => p.sequence ?? 0 },
                { key: 'nextSku', header: 'The next code' },
                {
                  key: 'isActive',
                  header: 'State',
                  render: (p) => <Badge tone={p.isActive ? 'green' : 'slate'}>{p.isActive ? 'active' : 'off'}</Badge>,
                },
                {
                  key: 'edit',
                  header: '',
                  align: 'right',
                  render: (p) => (
                    <Button
                      size="sm"
                      onClick={() => setForm({
                        id: p.id,
                        prefix: p.prefix ?? '',
                        includeYear: p.includeYear !== false,
                        sequenceDigits: p.sequenceDigits ?? 5,
                        isActive: p.isActive === true,
                      })}
                    >
                      Edit
                    </Button>
                  ),
                },
              ]}
              rows={view.patterns}
              rowKey={(p) => p.id}
            />
          )}
      </Panel>

      <Panel title={form.id ? 'Edit the pattern' : 'Add a pattern'}>
        <Field label="Prefix" hint="For example KTDA.">
          <Input value={form.prefix} onChange={(e) => setForm({ ...form, prefix: e.target.value })} />
        </Field>
        <div className="mb-3">
          <Checkbox
            label="Put the year in the code"
            checked={form.includeYear}
            onChange={(e) => setForm({ ...form, includeYear: e.target.checked })}
          />
        </div>
        <Field label="How many digits in the number" required>
          <Input
            type="number"
            value={form.sequenceDigits}
            onChange={(e) => setForm({ ...form, sequenceDigits: e.target.value })}
          />
        </Field>
        <div className="mb-3">
          <Checkbox
            label="This is the pattern to use"
            hint="Only one pattern is active at a time."
            checked={form.isActive}
            onChange={(e) => setForm({ ...form, isActive: e.target.checked })}
          />
        </div>
        <Button variant="brand" onClick={save}>{form.id ? 'Save' : 'Add'}</Button>
        <Citation className="mt-3">
          A number is never given twice, even when the product that had it is deleted, and two products saved at the
          same moment never share one.
        </Citation>
      </Panel>
    </AdminPage>
  );
}
