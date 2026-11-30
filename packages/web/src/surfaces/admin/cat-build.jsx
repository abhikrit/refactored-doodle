// nopCommerce administration - batch F of PRD-CAT section 11.1:
//
//   Bulk import with validation report   CAT-009, CAT-010
//   Bundle editor; listing templates     CAT-007, CAT-008
//   Guided listing wizard (vendors)      CAT-038
//   Product edit: variants               CAT-006

import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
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

/** CAT-009 and CAT-010: a file, its report, and the commit that is all or nothing. */
export function AdminImport() {
  const [view, setView] = useState(null);
  const [notice, setNotice] = useState(null);
  const [form, setForm] = useState({ format: 'xlsx', fileName: '', rows: '' });
  const [report, setReport] = useState(null);
  const [job, setJob] = useState(null);

  const load = useCallback(() => {
    api.get('/catalogue/imports').then(setView).catch((err) => setView({ ok: false, message: err.message }));
  }, []);
  useEffect(load, [load]);

  const parseRows = () => {
    const lines = form.rows.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) return [];
    const headers = lines[0].split(',').map((h) => h.trim());
    return lines.slice(1).map((line) => {
      const cells = line.split(',').map((c) => c.trim());
      return Object.fromEntries(headers.map((h, i) => [h, cells[i] ?? '']));
    });
  };

  const upload = async (confirmedLargeFile = false) => {
    const res = await api.post('/catalogue/imports', {
      format: form.format,
      fileName: form.fileName || `products.${form.format}`,
      rows: parseRows(),
      confirmedLargeFile,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({
        tone: res.confirmationNeeded ? 'info' : 'warning',
        text: res.confirmationNeeded
          ? `${res.message} (${res.rows} rows)`
          : res.message ?? 'The file was not accepted.',
        confirm: res.confirmationNeeded === true,
      });
      return;
    }
    setJob(res.job);
    setReport(null);
    setNotice({ tone: 'success', text: 'The file is uploaded. Check it before importing anything.' });
    load();
  };

  const validate = async () => {
    const res = await api.post(`/catalogue/imports/${job.id}/validate`, {})
      .catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({ tone: 'warning', text: res.message ?? 'The file was not checked.' });
      return;
    }
    setReport(res);
    setJob(res.job);
    setNotice(res.errorCount === 0
      ? { tone: 'success', text: `${res.checked} rows checked, nothing wrong. You can import it now.` }
      : { tone: 'warning', text: `${res.errorCount} problems in ${res.checked} rows. Nothing can be imported until they are fixed.` });
  };

  const commit = async () => {
    const res = await api.post(`/catalogue/imports/${job.id}/commit`, {})
      .catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({ tone: 'warning', text: res.message ?? 'Nothing was imported.' });
      return;
    }
    setNotice({
      tone: 'success',
      text: `Imported: ${res.created} new, ${res.updated} changed, ${res.unchanged} left alone.`,
    });
    setJob(res.job);
    load();
  };

  const exportProducts = async (format) => {
    const res = await api.get(`/catalogue/exports?format=${format}`)
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? {
        tone: 'success',
        text: `${res.count} products ready as ${format.toUpperCase()}${res.files > 1 ? ` in ${res.files} files` : ''}.`,
      }
      : { tone: 'warning', text: res.message ?? 'Nothing was exported.' });
  };

  if (!view) {
    return <AdminPage title="Import and export" breadcrumb={crumb({ label: 'Import and export' })}><Spinner /></AdminPage>;
  }

  return (
    <AdminPage
      title="Import and export"
      breadcrumb={crumb({ label: 'Import and export' })}
      intro="Products in and out of the shop by file. Nothing is imported until the whole file is clean."
      actions={(
        <span className="flex gap-2">
          <Button onClick={() => exportProducts('xlsx')}>Export to Excel</Button>
          <Button onClick={() => exportProducts('xml')}>Export to XML</Button>
          <Button onClick={() => exportProducts('pdf')}>Catalogue as PDF</Button>
        </span>
      )}
    >
      {notice && (
        <Alert tone={notice.tone}>
          {notice.text}
          {notice.confirm && (
            <div className="mt-2">
              <Button size="sm" variant="primary" onClick={() => upload(true)}>Carry on</Button>
              <Button size="sm" className="ml-2" onClick={() => setNotice(null)}>Cancel</Button>
            </div>
          )}
        </Alert>
      )}

      <Panel title="The file">
        <Field label="Format" required>
          <Select value={form.format} onChange={(e) => setForm({ ...form, format: e.target.value })}>
            {(view.formats ?? []).map((f) => <option key={f} value={f}>{f}</option>)}
          </Select>
        </Field>
        <Field label="File name">
          <Input value={form.fileName} onChange={(e) => setForm({ ...form, fileName: e.target.value })} />
        </Field>
        <Field
          label="Rows"
          hint={`The first line is the headers. Columns of the template: ${(view.columns ?? []).join(', ')}.`}
        >
          <Textarea
            rows={6}
            value={form.rows}
            onChange={(e) => setForm({ ...form, rows: e.target.value })}
            placeholder={'Name,SKU,Price,StockQuantity\nKenyan black tea,KT-001,250,40'}
          />
        </Field>
        <div className="flex gap-2">
          <Button variant="brand" onClick={() => upload(false)} disabled={form.rows.trim() === ''}>Upload</Button>
          {job && <Button onClick={validate}>Check the file</Button>}
          {job && report?.errorCount === 0 && (
            <Button variant="primary" onClick={commit}>Import it</Button>
          )}
        </div>
        <Citation className="mt-3">
          A file never puts a listing on sale, and a change to a listing that is already on sale follows the same
          review rule as a change made on the form.
        </Citation>
      </Panel>

      {report && (
        <Panel
          title="What the check found"
          subtitle={report.errorCount === 0 ? 'Nothing wrong' : `${report.errorCount} problems`}
          bodyClass={report.errorCount === 0 ? '' : 'p-0'}
        >
          {report.errorCount === 0
            ? <p className="text-[13px]">Every row can be imported.</p>
            : (
              <Grid
                columns={[
                  { key: 'rowNo', header: 'Row' },
                  { key: 'column', header: 'Column' },
                  { key: 'message', header: 'What is wrong' },
                ]}
                rows={report.errors}
                rowKey={(e, i) => `${e.rowNo}-${e.column}-${i}`}
              />
            )}
        </Panel>
      )}

      <Panel title="Files so far" bodyClass="p-0">
        <Grid
          columns={[
            { key: 'fileName', header: 'File', render: (j) => j.fileName ?? `(${j.format})` },
            { key: 'format', header: 'Format' },
            {
              key: 'status',
              header: 'State',
              render: (j) => (
                <Badge tone={j.status === 'Committed' ? 'green' : (j.status === 'Invalid' ? 'red' : 'amber')}>
                  {j.status}
                </Badge>
              ),
            },
            { key: 'rows', header: 'Rows', align: 'right' },
            { key: 'created', header: 'New', align: 'right' },
            { key: 'updated', header: 'Changed', align: 'right' },
            { key: 'unchanged', header: 'Left alone', align: 'right' },
            { key: 'uploadedBy', header: 'By' },
          ]}
          rows={view.jobs ?? []}
          rowKey={(j) => j.id}
          empty="No file has been uploaded yet."
        />
      </Panel>
    </AdminPage>
  );
}

/** CAT-007 and CAT-008: the bundle editor and the listing templates. */
export function AdminBundles() {
  const navigate = useNavigate();
  const [products, setProducts] = useState([]);
  const [templates, setTemplates] = useState(null);
  const [notice, setNotice] = useState(null);
  const [bundle, setBundle] = useState({ name: '', price: '', components: '' });
  const [fromTemplate, setFromTemplate] = useState({ templateId: '', name: '' });

  const load = useCallback(() => {
    api.get('/catalogue/products/all').then((d) => setProducts(d.products ?? [])).catch(() => setProducts([]));
    api.get('/catalogue/listing-templates').then(setTemplates).catch(() => setTemplates({ templates: [] }));
  }, []);
  useEffect(load, [load]);

  const save = async () => {
    const components = bundle.components.split('\n').map((l) => l.trim()).filter(Boolean)
      .map((line) => {
        const [sku, quantity] = line.split('|').map((p) => p.trim());
        const product = products.find((p) => String(p.sku) === sku || String(p.id) === sku);
        return { productId: product?.id ?? Number(sku), quantity: Number(quantity ?? 1) };
      })
      .filter((c) => Number.isFinite(c.productId));
    const res = await api.post('/catalogue/bundles', {
      name: bundle.name, price: Number(bundle.price), components,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({ tone: 'warning', text: res.message ?? 'The bundle was not created.' });
      return;
    }
    setNotice({
      tone: 'success',
      text: `Created as a draft with ${res.components.length} items. Open it to add pictures and send it for review.`,
    });
    setBundle({ name: '', price: '', components: '' });
    navigate(`/admin/catalog/products/${res.bundle.id}`);
  };

  const create = async () => {
    const res = await api.post(`/catalogue/listing-templates/${fromTemplate.templateId}/create`, {
      name: fromTemplate.name,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({ tone: 'warning', text: res.message ?? 'Nothing was created.' });
      return;
    }
    navigate(`/admin/catalog/products/${res.product.id}`);
  };

  return (
    <AdminPage
      title="Bundles and templates"
      breadcrumb={crumb({ label: 'Bundles and templates' })}
      intro="A bundle is sold as one product and takes its items out of stock together. A template is a listing's field set, kept to start the next one from."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="New bundle">
        <Field label="Name" required>
          <Input value={bundle.name} onChange={(e) => setBundle({ ...bundle, name: e.target.value })} />
        </Field>
        <Field label="Bundle price" required hint="What the shopper pays for the whole bundle.">
          <Input type="number" step="0.01" value={bundle.price} onChange={(e) => setBundle({ ...bundle, price: e.target.value })} />
        </Field>
        <Field
          label="What is in it"
          required
          hint="One a line: the product code, then after a bar how many of it are in the bundle."
        >
          <Textarea
            rows={4}
            value={bundle.components}
            onChange={(e) => setBundle({ ...bundle, components: e.target.value })}
            placeholder={'KT-001 | 2\nPOT-01 | 1'}
          />
        </Field>
        <Button variant="brand" onClick={save} disabled={bundle.name === '' || bundle.components.trim() === ''}>
          Create the bundle
        </Button>
        <Citation className="mt-3">
          A seller may bundle only its own products. When a bundle sells, each item comes out of stock by its own
          quantity, and a bundle whose item is unavailable cannot be bought.
        </Citation>
      </Panel>

      <Panel title="Templates" bodyClass={(templates?.templates ?? []).length === 0 ? '' : 'p-0'}>
        {(templates?.templates ?? []).length === 0
          ? <p className="text-[13px] text-nop-muted">No template yet. Save one from a product&apos;s page.</p>
          : (
            <Grid
              columns={[
                { key: 'name', header: 'Template' },
                { key: 'createdBy', header: 'Saved by' },
                {
                  key: 'vendorId',
                  header: 'Who sees it',
                  render: (t) => (t.vendorId ? 'its seller' : 'all staff'),
                },
                {
                  key: 'use',
                  header: '',
                  align: 'right',
                  render: (t) => (
                    <Button
                      size="sm"
                      onClick={() => setFromTemplate({ templateId: String(t.id), name: `${t.name} listing` })}
                    >
                      Start a listing
                    </Button>
                  ),
                },
              ]}
              rows={templates.templates}
              rowKey={(t) => t.id}
            />
          )}
        {(templates?.fields ?? []).length > 0 && (
          <p className="px-3 py-2 text-[12px] text-nop-muted">
            {`A template keeps: ${templates.fields.join(', ')}. It never keeps the product code, the stock or the pictures.`}
          </p>
        )}
      </Panel>

      {fromTemplate.templateId !== '' && (
        <Panel title="Start a listing from the template">
          <Field label="Name" required>
            <Input value={fromTemplate.name} onChange={(e) => setFromTemplate({ ...fromTemplate, name: e.target.value })} />
          </Field>
          <Button variant="brand" onClick={create} disabled={fromTemplate.name === ''}>Create the draft</Button>
        </Panel>
      )}
    </AdminPage>
  );
}

/** CAT-006 on the product edit page: the combinations and what each one costs and holds. */
export function VariantsTab({ productId, onChanged }) {
  const [rows, setRows] = useState(null);
  const [attributes, setAttributes] = useState([]);
  const [notice, setNotice] = useState(null);
  const [form, setForm] = useState({
    valueIds: [], sku: '', gtin: '', overriddenPrice: '', stockQuantity: '', allowOutOfStockOrders: false,
  });

  const load = useCallback(() => {
    api.get(`/catalogue/products/${productId}/combinations`).then(setRows).catch(() => setRows({ combinations: [] }));
    api.get(`/catalogue/product-attributes/${productId}`).then((d) => setAttributes(d.attributes ?? [])).catch(() => setAttributes([]));
  }, [productId]);
  useEffect(load, [load]);

  const generate = async () => {
    const res = await api.post(`/catalogue/products/${productId}/combinations/generate`, {})
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: `${res.generated} combinations are ready. Give each one its code, price and stock.` }
      : { tone: 'warning', text: res.message ?? 'Nothing was generated.' });
    load();
    onChanged?.();
  };

  const save = async () => {
    const res = await api.post(`/catalogue/products/${productId}/combinations`, {
      valueIds: form.valueIds.map(Number),
      sku: form.sku || null,
      gtin: form.gtin || null,
      overriddenPrice: form.overriddenPrice === '' ? null : Number(form.overriddenPrice),
      stockQuantity: form.stockQuantity === '' ? 0 : Number(form.stockQuantity),
      allowOutOfStockOrders: form.allowOutOfStockOrders,
    }).catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: 'Saved.' }
      : { tone: 'warning', text: res.message ?? 'The combination was not saved.' });
    if (res.ok === true) {
      setForm({
        valueIds: [], sku: '', gtin: '', overriddenPrice: '', stockQuantity: '', allowOutOfStockOrders: false,
      });
    }
    load();
    onChanged?.();
  };

  if (!rows) return <Spinner />;
  const valueName = (valueId) => {
    for (const attribute of attributes) {
      const value = attribute.values.find((v) => Number(v.valueId) === Number(valueId));
      if (value) return `${attribute.name}: ${value.name}`;
    }
    return String(valueId);
  };

  return (
    <div className="space-y-4">
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      {attributes.length === 0 && (
        <Alert tone="info">
          Add an option on the Attributes tab first: a combination is one choice from each option.
        </Alert>
      )}

      <Panel
        title="Combinations"
        subtitle="Each one may carry its own code, price, stock and picture"
        bodyClass={(rows.combinations ?? []).length === 0 ? '' : 'p-0'}
      >
        {(rows.combinations ?? []).length === 0
          ? <p className="text-[13px] text-nop-muted">No combination yet.</p>
          : (
            <Grid
              columns={[
                { key: 'valueIds', header: 'Choice', render: (c) => (c.valueIds ?? []).map(valueName).join(', ') },
                { key: 'sku', header: 'Code', render: (c) => c.sku ?? 'the product code' },
                {
                  key: 'overriddenPrice',
                  header: 'Price',
                  align: 'right',
                  render: (c) => (c.overriddenPrice === null ? 'the product price' : amount(c.overriddenPrice)),
                },
                { key: 'stockQuantity', header: 'Stock', align: 'right' },
                {
                  key: 'allowOutOfStockOrders',
                  header: 'Sell with no stock',
                  render: (c) => (c.allowOutOfStockOrders ? 'yes' : 'no'),
                },
              ]}
              rows={rows.combinations}
              rowKey={(c) => c.id}
            />
          )}
        {attributes.length > 0 && (
          <div className="p-3">
            <Button onClick={generate}>Generate every combination</Button>
          </div>
        )}
      </Panel>

      {attributes.length > 0 && (
        <Panel title="Set a combination">
          {attributes.map((a) => (
            <Field key={a.mappingId} label={a.name}>
              <Select
                value={form.valueIds.find((id) => a.values.some((v) => String(v.valueId) === String(id))) ?? ''}
                onChange={(e) => {
                  const others = form.valueIds.filter((id) => !a.values.some((v) => String(v.valueId) === String(id)));
                  setForm({ ...form, valueIds: e.target.value === '' ? others : [...others, e.target.value] });
                }}
              >
                <option value="">none</option>
                {a.values.map((v) => <option key={v.valueId} value={v.valueId}>{v.name}</option>)}
              </Select>
            </Field>
          ))}
          <div className="grid gap-3 md:grid-cols-2">
            <Field label="Code for this combination">
              <Input value={form.sku} onChange={(e) => setForm({ ...form, sku: e.target.value })} />
            </Field>
            <Field label="GTIN">
              <Input value={form.gtin} onChange={(e) => setForm({ ...form, gtin: e.target.value })} />
            </Field>
            <Field label="Price for this combination" hint="Leave empty to charge the product price.">
              <Input
                type="number"
                step="0.01"
                value={form.overriddenPrice}
                onChange={(e) => setForm({ ...form, overriddenPrice: e.target.value })}
              />
            </Field>
            <Field label="Stock">
              <Input
                type="number"
                value={form.stockQuantity}
                onChange={(e) => setForm({ ...form, stockQuantity: e.target.value })}
              />
            </Field>
          </div>
          <div className="mb-3">
            <Checkbox
              label="Sell it even with no stock"
              checked={form.allowOutOfStockOrders}
              onChange={(e) => setForm({ ...form, allowOutOfStockOrders: e.target.checked })}
            />
          </div>
          <Button variant="brand" onClick={save} disabled={form.valueIds.length === 0}>Save the combination</Button>
          <Citation className="mt-3">
            A code already used anywhere in the shop is refused. A combination with no stock, where selling without
            stock is off, cannot be bought.
          </Citation>
        </Panel>
      )}
    </div>
  );
}
