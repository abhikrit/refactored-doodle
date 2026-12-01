// nopCommerce administration - Dashboard, Catalog, Sales and Customers.
// Every grid, panel, tab strip and button bar follows the native admin pattern.

import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, qs } from '../../lib/api.js';
import { useProduct, money } from '../../lib/store.jsx';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, ButtonBar, Citation, Field, Grid, Input, KeyValue, NotBuilt,
  Panel, ProductPicture, SearchPanel, Select, Spinner, StatTile, Tabs,
} from '../../ui/nop/kit.jsx';

const crumb = (...items) => <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, ...items]} />;

/* ---------------------------------------------------------------- dashboard -- */

export function Dashboard() {
  const { content, entities } = useProduct();
  const [orders, setOrders] = useState([]);
  const [products, setProducts] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [work, setWork] = useState({ approvals: 0, exceptions: 0, alerts: 0 });
  const [sellerWidget, setSellerWidget] = useState(null);

  useEffect(() => {
    api.get('/orders').then(setOrders).catch(() => {});
    api.get('/catalogue/products').then(setProducts).catch(() => {});
    api.get('/identity/customers').then(setCustomers).catch(() => {});
    Promise.all([
      api.get('/admin-console/approvals/queue').catch(() => []),
      api.get('/admin-console/exceptions').catch(() => ({ exceptions: [] })),
      api.get('/admin-console/alerts').catch(() => ({ alerts: [] })),
    ]).then(([a, e, al]) => setWork({
      approvals: Array.isArray(a) ? a.length : 0,
      exceptions: (e.exceptions ?? []).length,
      alerts: (al.alerts ?? []).filter((x) => x.status === 'Raised').length,
    }));
  }, [content?.clientName]);

  useEffect(() => {
    // SEL-008: a seller user sees its own checklist and what needs doing, in the widget zone of
    // the native vendor dashboard
    api.get('/sellers/my-dashboard-widget')
      .then((d) => setSellerWidget(d?.ok === true ? d : null))
      .catch(() => setSellerWidget(null));
  }, [content?.clientName]);

  const revenue = orders.reduce((s, o) => s + o.total, 0);
  const currency = orders[0]?.currency
    ?? (entities?.currencies ?? []).find((c) => c.primary)?.code
    ?? 'USD';

  return (
    <AdminPage title="Dashboard" intro={content?.clientName ?? ''} breadcrumb={crumb()}>
      {sellerWidget && (
        <Panel
          title={sellerWidget.complete ? 'Your seller checklist: all done' : 'Your seller checklist'}
          subtitle={sellerWidget.vacation ? 'you are away at the moment' : undefined}
        >
          {sellerWidget.complete
            ? <p className="text-[13px] text-nop-muted">Nothing is outstanding on your account.</p>
            : (
              <ul className="divide-y divide-gray-100">
                {sellerWidget.openItems.map((item) => (
                  <li key={item.key} className="flex flex-wrap items-center gap-3 py-2 text-[13px]">
                    <Badge tone="amber">to do</Badge>
                    <span className="font-medium">{item.label}</span>
                    {(item.open ?? []).length > 0 && <span className="text-nop-muted">{item.open.join(', ')}</span>}
                  </li>
                ))}
              </ul>
            )}
          {sellerWidget.requiredActions.length > 0 && (
            <Alert tone="warning" className="mt-3" title="Needs doing now">
              <ul className="space-y-1">
                {sellerWidget.requiredActions.map((a) => <li key={a.what}>{a.what}</li>)}
              </ul>
            </Alert>
          )}
          <p className="text-[12px] text-nop-muted mt-3">
            {sellerWidget.nextPayout.known
              ? `Your next payout: ${sellerWidget.nextPayout.amount}`
              : `Next payout: ${sellerWidget.nextPayout.note}`}
          </p>
        </Panel>
      )}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label="Orders" value={orders.length} tone="blue" />
        <StatTile label="Revenue" value={money(revenue, currency)} tone="green" />
        <StatTile label="Products" value={products.length} tone="amber" />
        <StatTile label="Customers" value={customers.length} tone="slate" />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Waiting for the back office">
          <div className="grid gap-2 sm:grid-cols-3">
            <StatTile label="Approvals waiting for me" value={work.approvals} tone="blue" to="/admin/operations/approvals" />
            <StatTile label="Open exceptions" value={work.exceptions} tone="amber" to="/admin/operations/exceptions" />
            <StatTile label="Alerts raised" value={work.alerts} tone="red" to="/admin/operations/alerts" />
          </div>
        </Panel>

        <Panel title="Latest orders" bodyClass="p-0">
          <Grid
            dense
            columns={[
              { key: 'orderNumber', header: 'Order', render: (o) => <span className="font-mono text-[12px]">{o.orderNumber}</span> },
              { key: 'customerName', header: 'Customer' },
              { key: 'vendorName', header: 'Seller' },
              { key: 'stage', header: 'Stage', render: (o) => <Badge tone={o.stage === 'Delivered' ? 'green' : 'slate'}>{o.stageName ?? o.stage}</Badge> },
              { key: 'total', header: 'Total', align: 'right', render: (o) => money(o.total, o.currency) },
            ]}
            rows={orders.slice(0, 8)}
            rowKey={(o) => o.orderNumber}
            empty="No orders yet."
          />
        </Panel>
      </div>
    </AdminPage>
  );
}

/* ------------------------------------------------------------------ catalog -- */

export function AdminProducts() {
  const [products, setProducts] = useState(null);
  const [vendors, setVendors] = useState([]);
  const [filter, setFilter] = useState({ name: '', vendorId: '', sku: '' });
  const { content } = useProduct();

  useEffect(() => {
    api.get('/catalogue/products').then(setProducts).catch(() => {});
    api.get('/catalogue/vendors').then(setVendors).catch(() => {});
  }, [content?.clientName]);

  const rows = (products ?? []).filter((p) => (
    (!filter.name || p.name.toLowerCase().includes(filter.name.toLowerCase()))
    && (!filter.sku || (p.sku ?? '').toLowerCase().includes(filter.sku.toLowerCase()))
    && (!filter.vendorId || String(p.vendorId) === filter.vendorId)
  ));

  return (
    <AdminPage
      title="Products"
      breadcrumb={crumb({ label: 'Catalog' }, { label: 'Products' })}
      intro="The products of this store. Search the list, open a product and edit it on its tabs."
      actions={<Button variant="primary" to="/admin/catalog/product-editor/new">Add new</Button>}
    >
      <SearchPanel onClear={() => setFilter({ name: '', vendorId: '', sku: '' })}>
        <Field label="Product name"><Input value={filter.name} onChange={(e) => setFilter({ ...filter, name: e.target.value })} /></Field>
        <Field label="SKU"><Input value={filter.sku} onChange={(e) => setFilter({ ...filter, sku: e.target.value })} /></Field>
        <Field label="Seller">
          <Select value={filter.vendorId} onChange={(e) => setFilter({ ...filter, vendorId: e.target.value })}>
            <option value="">All</option>
            {vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
          </Select>
        </Field>
      </SearchPanel>

      <Panel bodyClass="p-0">
        {!products ? <Spinner /> : (
          <Grid
            columns={[
              { key: 'picture', header: 'Picture', width: 70, render: (p) => <div className="w-12"><ProductPicture picture={p.picture} name={p.name} size="sm" /></div> },
              { key: 'name', header: 'Product name', render: (p) => <Link to={`/admin/catalog/products/${p.id}`} className="text-nop-blue hover:underline">{p.name}</Link> },
              { key: 'sku', header: 'SKU', render: (p) => <span className="font-mono text-[12px]">{p.sku}</span> },
              { key: 'vendor', header: 'Seller', render: (p) => p.vendor?.name ?? '-' },
              { key: 'price', header: 'Price', align: 'right', render: (p) => (p.callForPrice ? <Badge tone="amber">Call for price</Badge> : money(p.finalPrice, p.currency)) },
              { key: 'stockQuantity', header: 'Stock', align: 'right' },
              { key: 'published', header: 'Published', render: (p) => <Badge tone={p.published ? 'green' : 'red'}>{p.published ? 'Yes' : 'No'}</Badge> },
              { key: 'edit', header: '', align: 'right', render: (p) => <Button size="sm" as="link" to={`/admin/catalog/products/${p.id}`}>Edit</Button> },
            ]}
            rows={rows}
            rowKey={(p) => p.id}
          />
        )}
      </Panel>
    </AdminPage>
  );
}

export function AdminProductEdit() {
  const { id } = useParams();
  const [product, setProduct] = useState(null);
  const [tab, setTab] = useState('info');

  useEffect(() => { api.get(`/catalogue/products/${id}`).then(setProduct).catch(() => {}); }, [id]);
  if (!product) return <AdminPage title="Edit product" breadcrumb={crumb({ label: 'Catalog' }, { label: 'Products', to: '/admin/catalog/products' })}><Spinner /></AdminPage>;

  const tabs = [
    { id: 'info', label: 'Product info' },
    { id: 'prices', label: 'Prices' },
    { id: 'inventory', label: 'Inventory' },
    { id: 'pictures', label: 'Pictures' },
    { id: 'attributes', label: 'Specification attributes', count: Object.keys(product.specifications ?? {}).length },
    { id: 'seo', label: 'SEO' },
  ];

  return (
    <AdminPage
      title={`Edit product details - ${product.name}`}
      breadcrumb={crumb({ label: 'Catalog' }, { label: 'Products', to: '/admin/catalog/products' }, { label: product.name })}
      actions={<ButtonBar backTo="/admin/catalog/products" />}
    >
      <Alert tone="info">
        This page shows the product as the shop holds it. To change it, open the catalogue editor, where the listing
        state, the attributes, the media, the languages and the history are kept together.
      </Alert>
      <div>
        <Tabs tabs={tabs} active={tab} onChange={setTab} />
        <div className="border border-t-0 border-nop-border bg-white p-4">
          {tab === 'info' && (
            <KeyValue rows={[
              ['Product name', product.name],
              ['Short description', product.shortDescription],
              ['Full description', product.fullDescription || '-'],
              ['SKU', <span className="font-mono">{product.sku}</span>],
              ['Seller', product.vendor?.name],
              ['Categories', product.categories.map((c) => c.name).join(', ')],
              ['Published', product.published ? 'Yes' : 'No'],
              ['Unit of measure', `${product.unit}${product.packSize ? ` (${product.packSize})` : ''}`],
            ]}
            />
          )}
          {tab === 'prices' && (
            <div className="space-y-3">
              <KeyValue rows={[
                ['Price', product.callForPrice ? 'Call for price' : money(product.price, product.currency)],
                ['Old price', product.oldPrice ? money(product.oldPrice, product.currency) : '-'],
                ['Applied price', product.callForPrice ? '-' : `${money(product.finalPrice, product.currency)} (${product.priceParts.applied})`],
              ]}
              />
              {(product.tierPrices ?? []).length > 0 && (
                <Grid
                  dense
                  columns={[{ key: 'quantity', header: 'Quantity' }, { key: 'price', header: 'Unit price', align: 'right', render: (t) => money(t.price, product.currency) }]}
                  rows={product.tierPrices}
                  rowKey={(t) => t.quantity}
                />
              )}
            </div>
          )}
          {tab === 'inventory' && (
            <KeyValue rows={[
              ['Inventory method', product.manageInventoryMethod],
              ['Stock quantity', String(product.stockQuantity)],
              ['Minimum cart quantity', String(product.orderMinimumQuantity)],
              ['Maximum cart quantity', String(product.orderMaximumQuantity)],
              ['Ship enabled', product.isShipEnabled ? 'Yes' : 'No'],
              ['Weight', `${product.weightKg} kg`],
            ]}
            />
          )}
          {tab === 'pictures' && (
            <div className="flex items-start gap-4">
              <div className="w-40"><ProductPicture picture={product.picture} name={product.name} /></div>
            </div>
          )}
          {tab === 'attributes' && (
            Object.keys(product.specifications ?? {}).length
              ? <KeyValue rows={Object.entries(product.specifications)} />
              : <p className="text-[13px] text-nop-muted">No specification attributes.</p>
          )}
          {tab === 'seo' && <NotBuilt wave={5} waveName="Engage and run" note="Search engine friendly page name, meta title, keywords and description." />}
        </div>
      </div>
    </AdminPage>
  );
}

export function AdminCategories() {
  const [tree, setTree] = useState(null);
  const { content } = useProduct();
  useEffect(() => { api.get('/catalogue/categories/tree').then(setTree).catch(() => {}); }, [content?.clientName]);
  return (
    <AdminPage title="Categories" breadcrumb={crumb({ label: 'Catalog' }, { label: 'Categories' })} intro="The category tree of this store.">
      <Panel bodyClass="p-0">
        {!tree ? <Spinner /> : (
          <Grid
            columns={[
              { key: 'name', header: 'Name', render: (c) => <span className="font-medium">{c.name}</span> },
              { key: 'children', header: 'Children', render: (c) => (c.children.length ? c.children.map((x) => x.name).join(', ') : '-') },
              { key: 'displayOrder', header: 'Display order', align: 'right' },
              { key: 'published', header: 'Published', render: (c) => <Badge tone="green">Yes</Badge> },
            ]}
            rows={tree}
            rowKey={(c) => c.id}
          />
        )}
      </Panel>
    </AdminPage>
  );
}

/* -------------------------------------------------------------------- sales -- */

export function AdminOrders() {
  const [orders, setOrders] = useState(null);
  const [stages, setStages] = useState([]);
  const [filter, setFilter] = useState({
    stage: '', orderNumber: '', orderStatus: '', paymentStatus: '', billingEmail: '', createdFrom: '',
  });
  const [exported, setExported] = useState(null);
  const { content } = useProduct();

  const load = () => api.get(`/orders/console/list${qs(filter)}`)
    .then((d) => setOrders(d.orders ?? []))
    .catch(() => api.get('/orders').then(setOrders).catch(() => setOrders([])));
  useEffect(() => {
    load();
    api.get('/orders/stages').then((d) => setStages(d.stages ?? [])).catch(() => {});
  }, [content?.clientName, filter.stage, filter.orderNumber, filter.orderStatus,
    filter.paymentStatus, filter.billingEmail, filter.createdFrom]);

  const rows = orders ?? [];
  const exportOrders = async (format) => {
    const res = await api.get(`/orders/console/export${qs({ ...filter, format })}`)
      .catch((err) => ({ ok: false, message: err.data?.message ?? err.message }));
    setExported(res?.ok === true
      ? `The file ${res.fileName} holds ${res.rows} order(s): exactly the ones listed.`
      : (res?.message ?? 'The export was refused.'));
  };

  return (
    <AdminPage
      title="Orders"
      breadcrumb={crumb({ label: 'Sales' }, { label: 'Orders' })}
      intro="The orders of this store. Orders placed in one checkout share a checkout reference."
    >
      <SearchPanel onClear={() => setFilter({
        stage: '', orderNumber: '', orderStatus: '', paymentStatus: '', billingEmail: '', createdFrom: '',
      })}
      >
        <Field label="Order number"><Input aria-label="Order number" value={filter.orderNumber} onChange={(e) => setFilter({ ...filter, orderNumber: e.target.value })} /></Field>
        <Field label="Stage">
          <Select aria-label="Stage" value={filter.stage} onChange={(e) => setFilter({ ...filter, stage: e.target.value })}>
            <option value="">All</option>
            {stages.map((s) => <option key={s.code ?? s.stage} value={s.code ?? s.stage}>{s.name ?? s.stage}</option>)}
          </Select>
        </Field>
        <Field label="Order status">
          <Select aria-label="Order status" value={filter.orderStatus} onChange={(e) => setFilter({ ...filter, orderStatus: e.target.value })}>
            <option value="">All</option>
            {['Pending', 'Processing', 'Complete', 'Cancelled'].map((v) => <option key={v} value={v}>{v}</option>)}
          </Select>
        </Field>
        <Field label="Payment status">
          <Select aria-label="Payment status" value={filter.paymentStatus} onChange={(e) => setFilter({ ...filter, paymentStatus: e.target.value })}>
            <option value="">All</option>
            {['Pending', 'Authorized', 'Paid', 'Refunded', 'Voided'].map((v) => <option key={v} value={v}>{v}</option>)}
          </Select>
        </Field>
        <Field label="Customer e-mail"><Input aria-label="Customer e-mail" value={filter.billingEmail} onChange={(e) => setFilter({ ...filter, billingEmail: e.target.value })} /></Field>
        <Field label="Placed on or after"><Input aria-label="Placed on or after" type="date" value={filter.createdFrom} onChange={(e) => setFilter({ ...filter, createdFrom: e.target.value })} /></Field>
      </SearchPanel>
      {exported && <Alert tone="info">{exported}</Alert>}
      <div className="flex flex-wrap gap-2 mb-3">
        <Button size="sm" onClick={() => exportOrders('excel')}>Export the list to Excel</Button>
        <Button size="sm" onClick={() => exportOrders('xml')}>Export the list to XML</Button>
        <Link to="/admin/sales/current-carts" className="text-[12.5px] brand-text hover:underline self-center">
          Current shopping carts and wish lists
        </Link>
      </div>
      <Panel bodyClass="p-0">
        {!orders ? <Spinner /> : (
          <Grid
            columns={[
              { key: 'orderNumber', header: 'Order', render: (o) => <Link to={`/admin/sales/orders/${o.orderNumber}`} className="font-mono text-nop-blue hover:underline">{o.orderNumber}</Link> },
              { key: 'checkoutReference', header: 'Checkout ref', render: (o) => <span className="font-mono text-[12px] text-nop-muted">{o.checkoutReference}</span> },
              { key: 'customerName', header: 'Customer' },
              { key: 'vendorName', header: 'Seller' },
              { key: 'fulfilment', header: 'Fulfilment', render: (o) => <Badge tone={o.fulfilment === 'pickup' ? 'amber' : 'blue'}>{o.fulfilment}</Badge> },
              { key: 'paymentStatus', header: 'Payment', render: (o) => <Badge tone={o.paymentStatus === 'Paid' ? 'green' : 'amber'}>{o.paymentStatus}</Badge> },
              { key: 'stage', header: 'Stage', render: (o) => <Badge tone={o.stage === 'Delivered' ? 'green' : 'slate'}>{o.stageName ?? o.stage}</Badge> },
              {
                key: 'dueOnUtc',
                header: 'Due',
                render: (o) => (o.dueOnUtc
                  ? (
                    <span className={o.overdue ? 'text-nop-red font-semibold' : undefined}>
                      {new Date(o.dueOnUtc).toLocaleString('en-GB')}
                    </span>
                  )
                  : <span className="text-nop-muted">-</span>),
              },
              { key: 'total', header: 'Total', align: 'right', render: (o) => money(o.total, o.currency) },
            ]}
            rows={rows}
            rowKey={(o) => o.orderNumber}
            empty="No orders yet. Place one from the storefront."
          />
        )}
      </Panel>
    </AdminPage>
  );
}

/**
 * The native payment buttons of the order page. Every one of them is intercepted by the payments
 * module: a reason is required, the payments permission is checked, the action is audited, and a
 * refund is routed into the refund flow with its threshold and approval instead of running the
 * native action.
 */
function NativePaymentActions({ order, onDone }) {
  const [reason, setReason] = useState('');
  const [amount, setAmount] = useState('');
  const [result, setResult] = useState(null);

  const press = async (action) => {
    const res = await api.post('/payments/native-action', {
      action,
      reason,
      orderNumber: order.orderNumber,
      amount: amount === '' ? null : Number(amount),
    }).catch((err) => ({ ok: false, message: err.message }));
    setResult({ action, ...res });
    if (res.ok === true) { setReason(''); setAmount(''); await onDone?.(); }
  };

  return (
    <Panel
      title="Payment actions"
      subtitle="The native buttons, intercepted by the payments module"
    >
      <div className="grid gap-3 md:grid-cols-3">
        <Field label="Reason" required hint="a manual payment action is never anonymous">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="why this is being done" />
        </Field>
        <Field label="Amount" hint="for a partial refund; leave empty for the rest of the order">
          <Input value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
        </Field>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        {['MarkOrderAsPaid', 'CaptureOrder', 'VoidOrder', 'RefundOrder', 'RefundOrderOffline'].map((action) => (
          <Button key={action} size="sm" disabled={!reason} onClick={() => press(action)}>{action}</Button>
        ))}
      </div>
      {result && (
        <Alert tone={result.ok === false ? 'warning' : 'info'} className="mt-3">
          {result.ok === false
            ? (result.message ?? 'The action was refused.')
            : `${result.action} was intercepted and routed to ${result.routedTo}${result.refund?.awaitingApproval ? '; the refund is waiting for a second person to approve it.' : '.'}`}
        </Alert>
      )}
      <Citation className="mt-2">
        The native action itself never runs: the payments module checks the permission and the reason, audits the
        intervention and routes a refund into its own flow, where the threshold and the approval apply. These
        buttons stay closed to sellers.
      </Citation>
    </Panel>
  );
}

/**
 * PAY-036: the seller records a payment the buyer made to them outside the platform and uploads
 * the proof. The order is not paid on the seller's word: it waits for the buyer to confirm.
 */
function OfflineDirectPayment({ order, onDone }) {
  const [state, setState] = useState(null);
  const [form, setForm] = useState({ reference: '', note: '', fileName: '' });
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    api.get(`/payments/offline/${order.orderNumber}`).then(setState).catch(() => setState(null));
  }, [order.orderNumber]);
  useEffect(load, [load]);

  const markPaid = async () => {
    const res = await api.post('/payments/offline/mark-paid', {
      orderNumber: order.orderNumber,
      reference: form.reference || null,
      note: form.note || null,
      fileName: form.fileName || null,
      contentType: form.fileName?.endsWith('.pdf') ? 'application/pdf' : 'image/png',
      // the prototype has no file picker: the bytes stand in for the scan the seller would attach
      fileContent: form.fileName ? '%PDF-1.4 proof of payment' : null,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({
        tone: 'warning',
        text: res.refusedByUploadCheck
          ? `${res.message} Nothing was stored.`
          : res.message ?? 'The payment was not recorded.',
      });
      load();
      return;
    }
    setNotice({
      tone: 'success',
      text: 'Recorded. The order stays unpaid until the buyer confirms it.',
    });
    setForm({ reference: '', note: '', fileName: '' });
    load();
    await onDone?.();
  };

  if (!state || state.ok !== true) return null;
  return (
    <Panel
      title="Payment made outside the platform"
      subtitle="The seller records it, the buyer confirms it"
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      {state.awaitingBuyer ? (
        <Alert tone="info">
          This payment is waiting for the buyer to confirm it. The order stays unpaid until they do.
        </Alert>
      ) : (
        <div className="grid gap-3 md:grid-cols-4">
          <Field label="Reference" hint="the transfer or cheque reference">
            <Input value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} />
          </Field>
          <Field label="Note">
            <Input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
          </Field>
          <Field label="Proof" hint="a pdf or an image of the payment">
            <Input value={form.fileName} onChange={(e) => setForm({ ...form, fileName: e.target.value })} placeholder="bank-transfer.pdf" />
          </Field>
          <div className="flex items-end">
            <Button variant="primary" onClick={markPaid}>Record the payment</Button>
          </div>
        </div>
      )}
      {state.proofs.length > 0 && (
        <ul className="mt-3 text-[12.5px] space-y-1">
          {state.proofs.map((proof) => (
            <li key={proof.orderNoteId}>
              {proof.note}
              {proof.downloadId ? ' · proof attached' : ''}
            </li>
          ))}
        </ul>
      )}
      <Citation className="mt-2">
        The proof is checked by the upload rules of the administration module before anything is stored, and kept
        as an order note the buyer can open. The order is marked paid only when the buyer confirms; if they
        contest it, a dispute case is opened and the payment goes back to pending.
      </Citation>
    </Panel>
  );
}

/**
 * PRD-ORD-003: every change staff make by hand carries a reason from the configured list, and a
 * reason that asks for a comment is refused without one.
 */
function StageReason({ value, onChange }) {
  const [codes, setCodes] = useState([]);
  useEffect(() => {
    api.get('/orders/reason-codes').then((d) => setCodes(d.codes ?? [])).catch(() => setCodes([]));
  }, []);
  const chosen = codes.find((c) => c.code === value.code) ?? null;
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Select
        aria-label="Reason for the change"
        className="w-56"
        value={value.code}
        onChange={(e) => onChange({ ...value, code: e.target.value })}
      >
        <option value="">Choose a reason</option>
        {codes.map((c) => <option key={c.code} value={c.code}>{c.text}</option>)}
      </Select>
      {chosen?.commentRequired ? (
        <Input
          aria-label="Comment for the change"
          className="w-64"
          placeholder="Say what happened"
          value={value.comment}
          onChange={(e) => onChange({ ...value, comment: e.target.value })}
        />
      ) : null}
    </span>
  );
}

export function AdminOrderDetails() {
  const { orderNumber } = useParams();
  const [order, setOrder] = useState(null);
  const [addressDetail, setAddressDetail] = useState(null);
  const [tab, setTab] = useState('info');
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);
  const [stageReason, setStageReason] = useState({ code: '', comment: '' });
  const [history, setHistory] = useState(null);

  const load = () => {
    api.get(`/orders/${orderNumber}/history`).then(setHistory).catch(() => setHistory(null));
    return api.get(`/orders/${orderNumber}`).then(setOrder).catch(() => {});
  };
  useEffect(() => { load(); }, [orderNumber]);
  useEffect(() => {
    api.get(`/checkout-area/orders/${orderNumber}/address`).then(setAddressDetail).catch(() => {});
  }, [orderNumber]);
  if (!order) return <AdminPage title="Order" breadcrumb={crumb({ label: 'Sales' }, { label: 'Orders', to: '/admin/sales/orders' })}><Spinner /></AdminPage>;

  const act = async (fn) => {
    setBusy(true);
    try {
      const res = await fn();
      setNotice(res.message ?? (res.ok === false ? 'Refused.' : 'Done.'));
      await load();
    } catch (err) {
      setNotice(err.message);
    } finally {
      setBusy(false);
    }
  };

  const tabs = [
    { id: 'info', label: 'Info' },
    { id: 'billing', label: 'Billing and shipping' },
    { id: 'products', label: 'Products', count: order.items.length },
    { id: 'shipments', label: 'Shipments', count: order.shipments.length },
    { id: 'history', label: 'History and changes', count: (history?.history ?? []).length },
  ];

  return (
    <AdminPage
      title={`Order details - ${order.orderNumber}`}
      breadcrumb={crumb({ label: 'Sales' }, { label: 'Orders', to: '/admin/sales/orders' }, { label: order.orderNumber })}
      actions={<ButtonBar backTo="/admin/sales/orders" />}
    >
      {notice && <Alert tone="info">{notice}</Alert>}
      <Panel title="Stage" subtitle="Only the moves the stage model declares are allowed; any other is refused and logged, and every change by hand carries a reason">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={order.stage === 'Delivered' ? 'green' : 'slate'}>{order.stageName ?? order.stage}</Badge>
          <span className="text-nop-muted text-[12.5px]">→</span>
          {order.allowedTransitions.length === 0 && <span className="text-[12.5px] text-nop-muted">final stage</span>}
          <StageReason value={stageReason} onChange={setStageReason} />
          {order.allowedTransitions.map((t) => (
            <Button
              key={t}
              size="sm"
              variant="primary"
              disabled={busy}
              onClick={() => act(() => api.post(`/orders/${order.orderNumber}/change-stage`, {
                to: t, reasonCode: stageReason.code, comment: stageReason.comment || null,
              }))}
            >
              {t}
            </Button>
          ))}
          <div className="ml-auto flex gap-2">
            {order.paymentStatus !== 'Paid' && (
              <Button size="sm" variant="success" disabled={busy} onClick={() => act(() => api.post('/payments/mark-paid', { orderNumber: order.orderNumber, note: 'confirmed from the admin order page' }))}>
                Mark as paid
              </Button>
            )}
            {order.shipments.length === 0 && (
              <Button size="sm" disabled={busy} onClick={() => act(() => api.post('/logistics/shipments', { orderNumber: order.orderNumber }))}>
                Create shipment
              </Button>
            )}
          </div>
        </div>
      </Panel>

      <NativePaymentActions order={order} onDone={load} />
      <OfflineDirectPayment order={order} onDone={load} />

      <div>
        <Tabs tabs={tabs} active={tab} onChange={setTab} />
        <div className="border border-t-0 border-nop-border bg-white p-4">
          {tab === 'info' && (
            <div className="grid gap-4 md:grid-cols-2">
              <KeyValue rows={[
                ['Order number', <span className="font-mono">{order.orderNumber}</span>],
                ['Order GUID', <span className="font-mono text-[12px]">{order.orderGuid}</span>],
                ['Checkout reference', <span className="font-mono">{order.checkoutReference}</span>],
                ['Placed', new Date(order.placedOnUtc).toLocaleString('en-GB')],
                ['Store', String(order.storeId)],
                ['Customer', `${order.customerName} (${order.customerEmail})`],
                ['Seller', order.vendorName],
              ]}
              />
              <KeyValue rows={[
                ['Payment method', order.paymentMethodSystemName],
                ['Payment status', order.paymentStatus],
                ['Provider reference', <span className="font-mono text-[12px]">{order.paymentProviderRef}</span>],
                ['Sub-total', money(order.subtotal, order.currency)],
                ['Delivery fee', money(order.deliveryFee, order.currency)],
                ['Payment fee', money(order.paymentFee, order.currency)],
                ['Tax', money(order.tax, order.currency)],
                ['Total', <strong>{money(order.total, order.currency)}</strong>],
              ]}
              />
              {order.siblings.length > 0 && (
                <div className="md:col-span-2">
                  <h3 className="text-[13px] font-semibold mb-1.5">Sub-orders of this checkout</h3>
                  <Grid
                    dense
                    columns={[
                      { key: 'orderNumber', header: 'Order', render: (s) => <Link to={`/admin/sales/orders/${s.orderNumber}`} className="font-mono text-nop-blue hover:underline">{s.orderNumber}</Link> },
                      { key: 'vendorName', header: 'Seller' },
                      { key: 'stage', header: 'Stage' },
                      { key: 'total', header: 'Total', align: 'right', render: (s) => money(s.total, order.currency) },
                    ]}
                    rows={order.siblings}
                    rowKey={(s) => s.orderNumber}
                  />
                </div>
              )}
            </div>
          )}
          {tab === 'history' && (
            <div className="space-y-4 text-[13px]">
              <div>
                <h3 className="font-semibold mb-1.5">Stages</h3>
                <Grid
                  dense
                  columns={[
                    { key: 'stage', header: 'Stage' },
                    { key: 'from', header: 'From', render: (h) => (h.from ?? '-') },
                    { key: 'changedBy', header: 'By' },
                    { key: 'how', header: 'How', render: (h) => (h.how ?? '-') },
                    { key: 'changedOnUtc', header: 'When', render: (h) => new Date(h.changedOnUtc).toLocaleString('en-GB') },
                  ]}
                  rows={history?.history ?? []}
                  rowKey={(h) => h.id}
                />
              </div>
              <div>
                <h3 className="font-semibold mb-1.5">Changes by hand</h3>
                <Grid
                  dense
                  columns={[
                    { key: 'action', header: 'Change' },
                    { key: 'reasonCode', header: 'Reason' },
                    { key: 'comment', header: 'Comment', render: (i) => (i.comment ?? '-') },
                    { key: 'status', header: 'State' },
                    { key: 'requestedBy', header: 'Asked by' },
                    { key: 'approvedBy', header: 'Approved by', render: (i) => (i.approvedBy ?? '-') },
                  ]}
                  rows={history?.interventions ?? []}
                  rowKey={(i) => i.id}
                  empty="No change by hand."
                />
              </div>
              <div>
                <h3 className="font-semibold mb-1.5">Audit</h3>
                <Grid
                  dense
                  columns={[
                    { key: 'event', header: 'Entry' },
                    { key: 'actor', header: 'Who' },
                    { key: 'outcome', header: 'Outcome', render: (a) => (a.outcome ?? 'applied') },
                    { key: 'atUtc', header: 'When', render: (a) => new Date(a.atUtc ?? a.createdOnUtc).toLocaleString('en-GB') },
                  ]}
                  rows={history?.audit?.entries ?? []}
                  rowKey={(a) => a.id}
                />
                <p className="mt-2 text-[11.5px] text-nop-muted">
                  Audit entries cannot be changed or removed by anyone.
                </p>
              </div>
              <div>
                <h3 className="font-semibold mb-1.5">Copies kept</h3>
                <Grid
                  dense
                  columns={[
                    { key: 'stage', header: 'At stage' },
                    { key: 'createdOnUtc', header: 'Taken', render: (s2) => new Date(s2.createdOnUtc).toLocaleString('en-GB') },
                    { key: 'readOnly', header: 'Read only', render: () => 'yes' },
                  ]}
                  rows={history?.snapshots ?? []}
                  rowKey={(s2) => s2.id}
                  empty="No copy has been kept yet."
                />
              </div>
            </div>
          )}
          {tab === 'billing' && (
            <div className="grid gap-4 md:grid-cols-2 text-[13px]">
              <div>
                <h3 className="font-semibold mb-1.5">Billing address</h3>
                {order.billingAddress ? <KeyValue rows={Object.entries(order.billingAddress).filter(([, v]) => v && typeof v !== 'object')} /> : <p className="text-nop-muted">-</p>}
              </div>
              <div>
                <h3 className="font-semibold mb-1.5">{order.fulfilment === 'pickup' ? 'Collection' : 'Shipping address'}</h3>
                {order.fulfilment === 'pickup'
                  ? <KeyValue rows={[['Outlet', order.pickupPoint?.name], ['City', order.pickupPoint?.city], ['Opening hours', order.pickupPoint?.openingHours], ['Pickup code', order.hasPickupCode ? (order.pickupCodeUsed ? 'used' : 'issued (stored as a hash)') : '-']]} />
                  : (order.shippingAddress ? <KeyValue rows={Object.entries(order.shippingAddress).filter(([, v]) => v && typeof v !== 'object')} /> : <p className="text-nop-muted">-</p>)}
              </div>
              {/* what the courier needs: the landmark beside the address, the pin and the
                  instructions the shopper wrote at checkout */}
              {(addressDetail?.landmark || addressDetail?.pin || addressDetail?.poBox
                || addressDetail?.addressName || order.deliveryInstructions) && (
                <div className="md:col-span-2 border border-nop-border rounded-sm p-3">
                  <h3 className="font-semibold mb-1.5">Finding the customer</h3>
                  <KeyValue rows={[
                    ['Landmark', addressDetail?.landmark ?? '-'],
                    ['Name for the address', addressDetail?.addressName ?? '-'],
                    ['PO box', addressDetail?.poBox ?? '-'],
                    ['Delivery instructions', order.deliveryInstructions ?? '-'],
                    ['Map pin', addressDetail?.pin
                      ? (
                        <a href={addressDetail.pin.mapUrl} target="_blank" rel="noreferrer" className="text-nop-blue hover:underline">
                          {addressDetail.pin.latitude}, {addressDetail.pin.longitude}
                        </a>
                      )
                      : '-'],
                  ]}
                  />
                </div>
              )}
              {(order.desiredDeliveryDateUtc || order.estimatedDelivery) && (
                <div className="md:col-span-2">
                  <h3 className="font-semibold mb-1.5">Delivery dates</h3>
                  <KeyValue rows={[
                    ['Preferred date the customer chose', order.desiredDeliveryDateUtc ?? '-'],
                    ['Expected delivery', order.estimatedDelivery?.message
                      ?? (order.estimatedDelivery?.collectFrom ? `Ready to collect from ${order.estimatedDelivery.collectFrom}` : '-')],
                  ]}
                  />
                </div>
              )}
            </div>
          )}
          {tab === 'products' && (
            <Grid
              columns={[
                { key: 'productName', header: 'Product' },
                { key: 'sku', header: 'SKU', render: (i) => <span className="font-mono text-[12px]">{i.sku}</span> },
                { key: 'quantity', header: 'Qty', align: 'right' },
                { key: 'unitPrice', header: 'Unit price', align: 'right', render: (i) => money(i.unitPrice, order.currency) },
                { key: 'subtotal', header: 'Total', align: 'right', render: (i) => money(i.subtotal, order.currency) },
              ]}
              rows={order.items}
              rowKey={(i) => i.id}
            />
          )}
          {tab === 'shipments' && (
            order.shipments.length === 0
              ? <p className="text-[13px] text-nop-muted">No shipment yet. Use Create shipment above.</p>
              : (
                <Grid
                  columns={[
                    { key: 'trackingNumber', header: 'Tracking number', render: (s) => <Link to={`/track/${s.trackingNumber}`} className="font-mono text-nop-blue hover:underline">{s.trackingNumber}</Link> },
                    { key: 'carrier', header: 'Carrier' },
                    { key: 'shippedOnUtc', header: 'Shipped', render: (s) => (s.shippedOnUtc ? new Date(s.shippedOnUtc).toLocaleString('en-GB') : '-') },
                    { key: 'deliveredOnUtc', header: 'Delivered', render: (s) => (s.deliveredOnUtc ? new Date(s.deliveredOnUtc).toLocaleString('en-GB') : '-') },
                    {
                      key: 'actions',
                      header: '',
                      align: 'right',
                      render: (s) => (!s.shippedOnUtc ? (
                        <Button size="sm" disabled={busy} onClick={() => act(() => api.post(`/logistics/shipments/${s.trackingNumber}/dispatch`))}>Set as dispatched</Button>
                      ) : null),
                    },
                  ]}
                  rows={order.shipments}
                  rowKey={(s) => s.id}
                />
              )
          )}
        </div>
      </div>
    </AdminPage>
  );
}

export function AdminShipments() {
  const [shipments, setShipments] = useState(null);
  const { content } = useProduct();
  useEffect(() => { api.get('/logistics/shipments').then(setShipments).catch(() => {}); }, [content?.clientName]);
  return (
    <AdminPage title="Shipments" breadcrumb={crumb({ label: 'Sales' }, { label: 'Shipments' })} intro="Shipments, their labels and their tracking numbers.">
      <Panel bodyClass="p-0">
        {!shipments ? <Spinner /> : (
          <Grid
            columns={[
              { key: 'trackingNumber', header: 'Tracking number', render: (s) => <Link to={`/track/${s.trackingNumber}`} className="font-mono text-nop-blue hover:underline">{s.trackingNumber}</Link> },
              { key: 'orderNumber', header: 'Order', render: (s) => <Link to={`/admin/sales/orders/${s.orderNumber}`} className="font-mono text-nop-blue hover:underline">{s.orderNumber}</Link> },
              { key: 'carrier', header: 'Carrier' },
              { key: 'totalWeight', header: 'Items', align: 'right' },
              { key: 'shippedOnUtc', header: 'Shipped', render: (s) => (s.shippedOnUtc ? new Date(s.shippedOnUtc).toLocaleString('en-GB') : '-') },
              { key: 'deliveredOnUtc', header: 'Delivered', render: (s) => (s.deliveredOnUtc ? new Date(s.deliveredOnUtc).toLocaleString('en-GB') : '-') },
            ]}
            rows={shipments}
            rowKey={(s) => s.id}
            empty="No shipment yet."
          />
        )}
      </Panel>
    </AdminPage>
  );
}

export function AdminPayments() {
  const [tx, setTx] = useState(null);
  const { content } = useProduct();
  useEffect(() => { api.get('/payments/transactions').then(setTx).catch(() => {}); }, [content?.clientName]);
  return (
    <AdminPage
      title="Payment transactions"
      breadcrumb={crumb({ label: 'Sales' }, { label: 'Payment transactions' })}
      intro="Payments taken, refunded and waiting, with the transaction behind each one."
    >
      <Panel bodyClass="p-0">
        {!tx ? <Spinner /> : (
          <Grid
            columns={[
              { key: 'systemName', header: 'Method' },
              { key: 'checkoutReference', header: 'Checkout ref', render: (t) => <span className="font-mono text-[12px]">{t.checkoutReference}</span> },
              { key: 'providerRef', header: 'Provider reference', render: (t) => <span className="font-mono text-[12px]">{t.providerRef}</span> },
              { key: 'amount', header: 'Amount', align: 'right', render: (t) => money(t.amount, t.currency) },
              { key: 'groupPayment', header: 'Group', render: (t) => <Badge tone={t.groupPayment ? 'blue' : 'slate'}>{t.groupPayment ? 'several sellers' : 'single'}</Badge> },
              { key: 'status', header: 'Status', render: (t) => <Badge tone={t.status === 'Paid' ? 'green' : t.status === 'Failed' ? 'red' : 'amber'}>{t.status}</Badge> },
            ]}
            rows={tx}
            rowKey={(t) => t.id}
            empty="No payment yet."
          />
        )}
      </Panel>
    </AdminPage>
  );
}

export function AdminCheckoutExceptions() {
  const [rows, setRows] = useState(null);
  const [refunds, setRefunds] = useState([]);
  const [form, setForm] = useState({});
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    api.get('/checkout-area/checkout/exceptions').then(setRows).catch(() => setRows([]));
  }, []);
  useEffect(load, [load]);

  const raiseRefund = async (reference) => {
    const body = form[reference] ?? {};
    const res = await api.post(`/checkout-area/checkout/exceptions/${reference}/refund`, {
      amount: Number(body.amount ?? 0), reason: body.reason ?? null,
    });
    if (res.ok !== true) { setNotice({ tone: 'error', text: res.message ?? 'The refund was not raised.' }); return; }
    setNotice({
      tone: 'success',
      text: `A refund of ${res.trigger.amount} was requested for ${reference}. Returns and refunds will handle it.`,
    });
    setRefunds((current) => [...current, res.trigger]);
    setForm({ ...form, [reference]: {} });
  };

  const splitFailures = (rows ?? []).filter((r) => r.kind === 'split-placement');

  return (
    <AdminPage
      title="Checkout exceptions"
      breadcrumb={crumb({ label: 'Sales' }, { label: 'Checkout exceptions' })}
      intro="Checkouts that did not finish cleanly: failed placements, confirmations that were not sent and reservations still held."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="All exceptions" bodyClass="p-0">
        {!rows ? <Spinner /> : (
          <Grid
            columns={[
              { key: 'kind', header: 'Kind' },
              { key: 'checkoutReference', header: 'Checkout ref', render: (r) => <span className="font-mono text-[12px]">{r.checkoutReference}</span> },
              { key: 'orderNumber', header: 'Order', render: (r) => r.orderNumber ?? '-' },
              { key: 'feature', header: 'Raised by' },
              { key: 'message', header: 'Message' },
              { key: 'createdOnUtc', header: 'When', render: (r) => (r.createdOnUtc ? new Date(r.createdOnUtc).toLocaleString('en-GB') : '-') },
            ]}
            rows={rows}
            rowKey={(r) => r.id}
            empty="No checkout exception has been recorded. Set a payment mock to failing in the Mocks console and try a checkout to see one."
          />
        )}
      </Panel>

      {splitFailures.map((row) => (
        <Panel
          key={row.id}
          title={`Split placement ${row.checkoutReference}`}
          subtitle="The payment went through and one of the orders could not be saved."
        >
          <KeyValue rows={[
            ['Orders saved', (row.ordersSaved ?? []).join(', ') || 'none'],
            ['Seller whose order failed', row.vendorId ?? '-'],
            ['Payment reference', <span className="font-mono text-[12px]">{row.paymentProviderRef ?? '-'}</span>],
            ['What went wrong', row.message],
          ]}
          />
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <Field label="Amount to refund" hint="The share of the order that was never saved">
              <Input
                type="number"
                min="0"
                step="0.01"
                value={form[row.checkoutReference]?.amount ?? ''}
                onChange={(e) => setForm({
                  ...form,
                  [row.checkoutReference]: { ...(form[row.checkoutReference] ?? {}), amount: e.target.value },
                })}
              />
            </Field>
            <Field label="Reason">
              <Input
                value={form[row.checkoutReference]?.reason ?? ''}
                onChange={(e) => setForm({
                  ...form,
                  [row.checkoutReference]: { ...(form[row.checkoutReference] ?? {}), reason: e.target.value },
                })}
              />
            </Field>
            <div className="self-end">
              <Button variant="primary" onClick={() => raiseRefund(row.checkoutReference)}>Raise the refund</Button>
            </div>
          </div>
          <p className="mt-2 text-[11.5px] text-nop-muted">
            The refund is handled by returns and refunds, which keeps the record and talks to the payment provider.
          </p>
        </Panel>
      ))}

      {refunds.length > 0 && (
        <Panel title="Refunds raised in this session" bodyClass="p-0">
          <Grid
            dense
            columns={[
              { key: 'checkoutReference', header: 'Checkout ref' },
              { key: 'amount', header: 'Amount', align: 'right' },
              { key: 'reason', header: 'Reason', render: (r) => r.reason ?? '-' },
              { key: 'state', header: 'State', render: (r) => <Badge tone="blue">{r.state}</Badge> },
            ]}
            rows={refunds}
            rowKey={(r) => r.id}
          />
        </Panel>
      )}
    </AdminPage>
  );
}

/* ---------------------------------------------------------------- customers -- */

export function AdminRoles() {
  const [acl, setAcl] = useState(null);
  const { content } = useProduct();
  useEffect(() => { api.get('/identity/acl').then(setAcl).catch(() => {}); }, [content?.clientName]);
  return (
    <AdminPage title="Customer roles" breadcrumb={crumb({ label: 'Customers' }, { label: 'Customer roles' })} intro="Customer roles and the permissions each one carries. The roles the product needs are created when it is installed.">
      <Panel bodyClass="p-0">
        {!acl ? <Spinner /> : (
          <Grid
            columns={[
              { key: 'name', header: 'Name' },
              { key: 'systemName', header: 'System name', render: (r) => <span className="font-mono text-[12px]">{r.systemName}</span> },
              {
                key: 'permissions',
                header: 'Permissions granted',
                align: 'right',
                render: (r) => acl.permissions.filter((p) => p.granted.includes(r.systemName)).length,
              },
            ]}
            rows={acl.roles}
            rowKey={(r) => r.systemName}
          />
        )}
      </Panel>
    </AdminPage>
  );
}

export function AdminVendors() {
  const [rows, setRows] = useState(null);
  const { content } = useProduct();
  useEffect(() => { api.get('/sellers').then(setRows).catch(() => {}); }, [content?.clientName]);
  return (
    <AdminPage
      title="Vendors"
      breadcrumb={crumb({ label: 'Customers' }, { label: 'Vendors' })}
      intro="The sellers of this store, with what each is allowed to sell and who approved them."
    >
      <Panel bodyClass="p-0">
        {!rows ? <Spinner /> : (
          <Grid
            columns={[
              { key: 'name', header: 'Name', render: (v) => <Link to={`/seller/${v.id}`} className="text-nop-blue hover:underline">{v.name}</Link> },
              { key: 'sellerType', header: 'Type' },
              { key: 'district', header: 'Location', render: (v) => v.district ?? v.county ?? '-' },
              { key: 'tier', header: 'Tier', render: (v) => v.tier ?? '-' },
              { key: 'rating', header: 'Rating', align: 'right', render: (v) => (v.rating ? `${v.rating}/5` : '-') },
              { key: 'active', header: 'Active', render: (v) => <Badge tone={v.active ? 'green' : 'red'}>{v.active ? 'Yes' : 'No'}</Badge> },
            ]}
            rows={rows}
            rowKey={(v) => v.id}
          />
        )}
      </Panel>
    </AdminPage>
  );
}
