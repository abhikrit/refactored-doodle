// nopCommerce administration - PRD-INV section 11.1:
//
//   Admin / seller portal | Stock by warehouse; stock history with INV reasons; holds | INV-001, INV-002, INV-004
//   Admin                 | Warehouses with code and coordinates                      | INV-002
//   Admin / seller portal | Low-stock report                                          | INV-003
//   Admin                 | Unpaid-order list                                         | INV-004
//   Admin / seller portal | Stock adjustments and approval queue                       | INV-005
//   Admin                 | Purchase orders and goods receipts, inspection queue       | INV-006
//   Admin                 | Transfers; cycle counts and count sheets                   | INV-007, INV-008
//   Admin                 | Lots: quality results, custody, recall list; near-expiry   | INV-009, INV-011
//   Admin                 | Serial number lookup                                      | INV-010
//   Admin                 | Synchronisation monitor                                    | INV-012
//   Admin / seller portal | Inventory analytics reports                                | INV-013
//
// The native product inventory section and the stock-history tab stay native pages; BR-INV-030
// means a stock change posted there is refused and sent through an adjustment instead.

import React, { useCallback, useEffect, useState } from 'react';
import { api, readOr } from '../../lib/api.js';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, Checkbox, Citation, Field, Grid, Input, KeyValue, Panel,
  Select, Spinner, StatTile, Tabs, Textarea, useTabs,
} from '../../ui/nop/kit.jsx';

const when = (value) => (value ? new Date(value).toLocaleString() : '-');
const crumb = (...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, ...items]} />
);
const post = (path, body) => api.post(path, body ?? {})
  .catch((err) => err.data ?? { ok: false, message: err.message });
// A read the caller's permission refuses answers with a reason, not with data; readOr returns a
// value shaped like the fallback with that reason carried on it, so the screen still renders.
const get = (path, fallback) => readOr(path, fallback);

const stateTone = (status) => {
  if (['Applied', 'Received', 'Posted', 'Released', 'InStock', 'Confirmed'].includes(status)) return 'success';
  if (['Requested', 'InTransit', 'Open', 'Submitted', 'Quarantine', 'Watching'].includes(status)) return 'default';
  return 'warning';
};

/* ============================== stock by warehouse, history and holds ================ */

export function AdminStock() {
  const [productId, setProductId] = useState('');
  const [products, setProducts] = useState(null);
  const [byWarehouse, setByWarehouse] = useState(null);
  const [history, setHistory] = useState(null);
  const [holds, setHolds] = useState(null);
  const [notice, setNotice] = useState(null);
  const TABS = ['By warehouse', 'History', 'Holds'].map((id) => ({ id, label: id }));
  const [active, setActive] = useTabs(TABS, 'By warehouse');

  useEffect(() => {
    get('/catalogue/products?pageSize=50', { products: [] }).then(setProducts);
  }, []);

  const load = useCallback((id) => {
    if (!id) return;
    get(`/inventory/stock/${id}/warehouses`, null).then(setByWarehouse);
    get(`/inventory/stock/${id}/history`, null).then(setHistory);
    get(`/inventory/holds?productId=${id}`, null).then(setHolds);
  }, []);

  return (
    <AdminPage title="Stock" intro="How much of each item we have, where it is, and every change anyone made to it.">
      {crumb({ label: 'Catalog' }, { label: 'Stock' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}

      <Panel title="Choose an item">
        <div className="grid gap-4 md:grid-cols-3 items-end">
          <Field label="Item">
            <Select aria-label="Item" value={productId} onChange={(e) => { setProductId(e.target.value); load(e.target.value); }}>
              <option value="">Choose one</option>
              {(products?.products ?? products ?? []).map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </Select>
          </Field>
          <Button variant="secondary" onClick={() => load(productId)}>Refresh</Button>
        </div>
      </Panel>

      {productId ? (
        <Panel title="What we hold" footer={<Citation>Stock changes only through the inventory service, so every figure here has a history entry behind it.</Citation>}>
          <Tabs tabs={TABS} active={active} onChange={setActive} />
          {active === 'By warehouse' ? (
            <>
              <Grid
                columns={[
                  { header: 'Warehouse', render: (row) => row.warehouse },
                  { header: 'Code', render: (row) => (row.code ?? '-') },
                  { header: 'On hand', render: (row) => row.stockQuantity },
                  { header: 'Set aside', render: (row) => row.reservedQuantity },
                  { header: 'Free', render: (row) => row.available },
                  { header: 'On its way', render: (row) => row.inTransit },
                ]}
                rows={byWarehouse?.warehouses ?? []}
                empty="This item is not held in any warehouse."
              />
              <KeyValue rows={[
                ['Sellable in total', String(byWarehouse?.total ?? '-')],
                ['Before the lot rules', String(byWarehouse?.nativeTotal ?? '-')],
                ['In transit comes from', byWarehouse?.inTransitFrom ?? '-'],
              ]}
              />
            </>
          ) : null}
          {active === 'History' ? (
            <Grid
              columns={[
                { header: 'When', render: (row) => when(row.at) },
                { header: 'Change', render: (row) => row.quantityAdjustment },
                { header: 'New figure', render: (row) => row.stockQuantity },
                { header: 'Warehouse', render: (row) => (row.warehouse ?? '-') },
                { header: 'Why', render: (row) => row.message },
                { header: 'Who', render: (row) => (row.actor ?? '-') },
              ]}
              rows={history?.history ?? []}
              empty="Nothing has changed yet."
            />
          ) : null}
          {active === 'Holds' ? (
            <>
              <Grid
                columns={[
                  { header: 'Shopper', render: (row) => row.customer },
                  { header: 'How many', render: (row) => row.quantity },
                  { header: 'From', render: (row) => row.source },
                  { header: 'Until', render: (row) => when(row.expiresOnUtc) },
                ]}
                rows={holds?.holds ?? []}
                empty="Nobody is holding this item."
              />
              <Button variant="secondary" className="mt-3" onClick={async () => {
                const res = await post('/inventory/holds/release-task');
                setNotice({ tone: 'success', text: `${res.released ?? 0} holds were let go.` });
                load(productId);
              }}
              >
                Let go of anything expired
              </Button>
            </>
          ) : null}
        </Panel>
      ) : null}
    </AdminPage>
  );
}

/* ============================== warehouses (INV-002) ================================ */

export function AdminWarehouses() {
  const [warehouses, setWarehouses] = useState(null);
  const [notice, setNotice] = useState(null);
  const [form, setForm] = useState({
    name: '', code: '', latitude: '', longitude: '', facilityType: 'Warehouse',
  });

  const load = useCallback(() => {
    get('/inventory/warehouses', { warehouses: [] }).then(setWarehouses);
  }, []);
  useEffect(() => { load(); }, [load]);

  return (
    <AdminPage title="Warehouses" intro="Where our stock is kept, with the code and the position other parts of the shop need.">
      {crumb({ label: 'Configuration' }, { label: 'Warehouses' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {warehouses === null ? <Spinner /> : null}

      <Panel title={`Warehouses (${(warehouses?.warehouses ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Name', render: (row) => row.name },
            { header: 'Code', render: (row) => (row.code ?? '-') },
            { header: 'Kind', render: (row) => (row.facilityType ?? '-') },
            { header: 'District', render: (row) => (row.district ?? '-') },
            {
              header: 'Position',
              render: (row) => (row.hasCoordinates
                ? `${row.latitude}, ${row.longitude}`
                : 'not recorded'),
            },
            {
              header: '',
              render: (row) => (
                <Button variant="secondary" onClick={() => setForm({
                  id: row.id,
                  name: row.name,
                  code: row.code ?? '',
                  latitude: row.latitude ?? '',
                  longitude: row.longitude ?? '',
                  facilityType: row.facilityType ?? 'Warehouse',
                })}
                >
                  Edit
                </Button>
              ),
            },
          ]}
          rows={warehouses?.warehouses ?? []}
          empty="No warehouses yet."
        />
      </Panel>

      <Panel
        title={form.id ? `Edit ${form.name}` : 'Add a warehouse'}
        footer={<Citation>The code and the position are kept beside the warehouse, and delivery and search read them from there.</Citation>}
      >
        <div className="grid gap-4 md:grid-cols-3">
          <Field label="Name"><Input aria-label="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Code" hint="Unique in the installation."><Input aria-label="Code" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} /></Field>
          <Field label="Kind">
            <Select aria-label="Kind" value={form.facilityType} onChange={(e) => setForm({ ...form, facilityType: e.target.value })}>
              {['Warehouse', 'Outlet', 'Hub', 'Store'].map((k) => <option key={k} value={k}>{k}</option>)}
            </Select>
          </Field>
          <Field label="Latitude"><Input aria-label="Latitude" value={form.latitude} onChange={(e) => setForm({ ...form, latitude: e.target.value })} /></Field>
          <Field label="Longitude"><Input aria-label="Longitude" value={form.longitude} onChange={(e) => setForm({ ...form, longitude: e.target.value })} /></Field>
        </div>
        <Button onClick={async () => {
          const res = await post('/inventory/warehouses', {
            ...form,
            latitude: form.latitude === '' ? null : Number(form.latitude),
            longitude: form.longitude === '' ? null : Number(form.longitude),
          });
          setNotice(res?.ok === true
            ? { tone: 'success', text: 'The warehouse is saved.' }
            : { tone: 'warning', text: res?.message ?? 'Nothing was saved.' });
          if (res?.ok === true) {
            setForm({
              name: '', code: '', latitude: '', longitude: '', facilityType: 'Warehouse',
            });
          }
          load();
        }}
        >
          Save
        </Button>
      </Panel>
    </AdminPage>
  );
}

/* ============================== adjustments and the approval queue (INV-005) ======== */

export function AdminStockAdjustments() {
  const [adjustments, setAdjustments] = useState(null);
  const [reasons, setReasons] = useState(null);
  const [products, setProducts] = useState(null);
  const [warehouses, setWarehouses] = useState(null);
  const [notice, setNotice] = useState(null);
  const [form, setForm] = useState({
    productId: '', warehouseId: '', quantityChange: '', reasonCode: '', note: '',
  });
  const [reason, setReason] = useState('');

  const load = useCallback(() => {
    get('/inventory/adjustments', { adjustments: [] }).then(setAdjustments);
    get('/inventory/reasons', { reasons: [] }).then(setReasons);
    get('/catalogue/products?pageSize=50', { products: [] }).then(setProducts);
    get('/inventory/warehouses', { warehouses: [] }).then(setWarehouses);
  }, []);
  useEffect(() => { load(); }, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };
  const rows = adjustments?.adjustments ?? [];
  const waiting = rows.filter((a) => a.status === 'Requested');

  return (
    <AdminPage title="Stock adjustments" intro="Every correction anyone made to a stock figure, why they made it, and who agreed to it.">
      {crumb({ label: 'Catalog' }, { label: 'Stock adjustments' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {adjustments === null ? <Spinner /> : null}

      <div className="grid gap-4 md:grid-cols-3">
        <StatTile label="Waiting for approval" value={waiting.length} tone="amber" />
        <StatTile label="Applied" value={rows.filter((a) => a.status === 'Applied').length} tone="green" />
        <StatTile label="Refused" value={rows.filter((a) => a.status === 'Rejected').length} tone="slate" />
      </div>

      <Panel title="Post an adjustment">
        <div className="grid gap-4 md:grid-cols-5 items-end">
          <Field label="Item">
            <Select aria-label="Item" value={form.productId} onChange={(e) => setForm({ ...form, productId: e.target.value })}>
              <option value="">Choose one</option>
              {(products?.products ?? products ?? []).map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Warehouse">
            <Select aria-label="Warehouse" value={form.warehouseId} onChange={(e) => setForm({ ...form, warehouseId: e.target.value })}>
              <option value="">The item as a whole</option>
              {(warehouses?.warehouses ?? []).map((w) => (
                <option key={w.id} value={w.id}>{w.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Change" hint="Negative takes stock away.">
            <Input aria-label="Change" value={form.quantityChange} onChange={(e) => setForm({ ...form, quantityChange: e.target.value })} />
          </Field>
          <Field label="Why">
            <Select aria-label="Why" value={form.reasonCode} onChange={(e) => setForm({ ...form, reasonCode: e.target.value })}>
              <option value="">Choose a reason</option>
              {(reasons?.reasons ?? []).map((r) => (
                <option key={r.code} value={r.code}>{r.name ?? r.code}</option>
              ))}
            </Select>
          </Field>
          <Button onClick={async () => {
            const res = await post('/inventory/adjustments', {
              ...form,
              warehouseId: form.warehouseId === '' ? null : Number(form.warehouseId),
              quantityChange: Number(form.quantityChange),
            });
            say(res, res.status === 'Requested'
              ? 'The adjustment is waiting for someone else to agree to it.'
              : 'The stock is corrected.');
            if (res?.ok === true) setForm({ ...form, quantityChange: '', note: '' });
          }}
          >
            Post
          </Button>
        </div>
        <div className="mt-3 max-w-xl">
          <Field label="A note"><Textarea aria-label="A note" rows={2} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
        </div>
      </Panel>

      <Panel title={`Adjustments (${rows.length})`}>
        <Grid
          columns={[
            { header: 'Reference', render: (row) => row.reference },
            { header: 'Item', render: (row) => row.productId },
            { header: 'Change', render: (row) => row.quantityChange },
            { header: 'Why', render: (row) => row.reasonCode },
            { header: 'Document', render: (row) => `${row.documentType} ${row.documentReference ?? ''}` },
            { header: 'Asked by', render: (row) => (row.requestedBy ?? '-') },
            { header: 'Status', render: (row) => <Badge tone={stateTone(row.status)}>{row.status}</Badge> },
            {
              header: '',
              render: (row) => (row.status === 'Requested' ? (
                <div className="flex flex-wrap gap-2">
                  <Button onClick={async () => say(
                    await post('/inventory/adjustments/decide', {
                      adjustmentId: row.id, decision: 'approve',
                    }),
                    'The adjustment is applied.',
                  )}
                  >
                    Agree
                  </Button>
                  <Button variant="secondary" onClick={async () => say(
                    await post('/inventory/adjustments/decide', {
                      adjustmentId: row.id, decision: 'reject', reason,
                    }),
                    'The adjustment is refused.',
                  )}
                  >
                    Refuse
                  </Button>
                </div>
              ) : null),
            },
          ]}
          rows={rows}
          empty="No adjustments yet."
        />
        <div className="mt-4 max-w-xl">
          <Field label="Why refuse it" hint="A refusal always carries a reason.">
            <Input aria-label="Why refuse it" value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
        </div>
      </Panel>
    </AdminPage>
  );
}

/* ============================== the unpaid-order list (INV-004) ===================== */

export function AdminUnpaidOrders() {
  const [orders, setOrders] = useState(null);
  const [watches, setWatches] = useState(null);
  const [notice, setNotice] = useState(null);
  const [reason, setReason] = useState('');

  const load = useCallback(() => {
    get('/inventory/unpaid-orders', { orders: [] }).then(setOrders);
    get('/inventory/unpaid-orders/watches', { watches: [] }).then(setWatches);
  }, []);
  useEffect(() => { load(); }, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  return (
    <AdminPage title="Orders waiting for payment" intro="Orders nobody has paid for yet, what we have done about them, and what is left to decide.">
      {crumb({ label: 'Sales' }, { label: 'Waiting for payment' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {orders === null ? <Spinner /> : null}
      {orders?.ok === false ? <Alert tone="warning">{orders.message}</Alert> : null}

      <Panel title={`Flagged for someone to look at (${(orders?.orders ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Order', render: (row) => row.orderNumber },
            { header: 'Paid how', render: (row) => row.paymentMethod },
            { header: 'Amount', render: (row) => row.amount },
            { header: 'Waiting (hours)', render: (row) => row.ageHours },
            { header: 'Reminders sent', render: (row) => row.remindersSent },
            { header: 'Why flagged', render: (row) => (row.reason ?? '-') },
            {
              header: '',
              render: (row) => (
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" onClick={async () => say(
                    await post('/inventory/unpaid-orders/decide', {
                      watchId: row.watchId, decision: 'release',
                    }),
                    'The order is cancelled and the stock is back.',
                  )}
                  >
                    Cancel the order
                  </Button>
                  <Button variant="secondary" onClick={async () => say(
                    await post('/inventory/unpaid-orders/decide', {
                      watchId: row.watchId, decision: 'dismiss', reason,
                    }),
                    'The flag is cleared.',
                  )}
                  >
                    Leave it
                  </Button>
                </div>
              ),
            },
          ]}
          rows={orders?.orders ?? []}
          empty="Nothing is waiting."
        />
        <div className="mt-4 max-w-xl">
          <Field label="Why leave it" hint="A dismissal always carries a reason.">
            <Input aria-label="Why leave it" value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
        </div>
        <Button variant="secondary" className="mt-3" onClick={async () => say(
          await post('/inventory/unpaid-orders/task'),
          'The check has run.',
        )}
        >
          Run the check now
        </Button>
      </Panel>

      <Panel title="Everything we are watching" footer={<Citation>The reminders and the cancellation here replace the ones the shop software sends on its own, so a shopper never gets two.</Citation>}>
        <Grid
          columns={[
            { header: 'Order', render: (row) => row.orderNumber },
            { header: 'Paid how', render: (row) => row.paymentMethodSystemName },
            { header: 'Window (minutes)', render: (row) => row.windowMinutes },
            { header: 'Reminders', render: (row) => `${row.remindersSent ?? 0} of ${row.reminderCount ?? 0}` },
            { header: 'At the end', render: (row) => row.expiryAction },
            { header: 'Status', render: (row) => <Badge tone={stateTone(row.status)}>{row.status}</Badge> },
            { header: 'Pay by', render: (row) => when(row.expiresOnUtc) },
          ]}
          rows={watches?.watches ?? []}
          empty="Nothing is being watched."
        />
      </Panel>
    </AdminPage>
  );
}

/* ============================== receiving, transfers and counts (INV-006/7/8) ======= */

export function AdminReceiving() {
  const [orders, setOrders] = useState(null);
  const [receipts, setReceipts] = useState(null);
  const [lines, setLines] = useState(null);
  const [products, setProducts] = useState(null);
  const [warehouses, setWarehouses] = useState(null);
  const [notice, setNotice] = useState(null);
  const [po, setPo] = useState({
    warehouseId: '', supplier: '', productId: '', quantity: '',
  });
  const [receipt, setReceipt] = useState({
    purchaseOrderId: '', productId: '', acceptedQuantity: '', damagedQuantity: '', bin: '',
  });

  const load = useCallback(() => {
    get('/inventory/purchase-orders', { purchaseOrders: [] }).then(setOrders);
    get('/inventory/receipts', { receipts: [] }).then(setReceipts);
    get('/catalogue/products?pageSize=50', { products: [] }).then(setProducts);
    get('/inventory/warehouses', { warehouses: [] }).then(setWarehouses);
  }, []);
  useEffect(() => { load(); }, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  return (
    <AdminPage title="Goods in" intro="What we have ordered from suppliers, what arrived, and what was wrong with it.">
      {crumb({ label: 'Catalog' }, { label: 'Goods in' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {orders === null ? <Spinner /> : null}

      <Panel title="Order from a supplier">
        <div className="grid gap-4 md:grid-cols-5 items-end">
          <Field label="Warehouse">
            <Select aria-label="Warehouse" value={po.warehouseId} onChange={(e) => setPo({ ...po, warehouseId: e.target.value })}>
              <option value="">Choose one</option>
              {(warehouses?.warehouses ?? []).map((w) => (
                <option key={w.id} value={w.id}>{w.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Supplier"><Input aria-label="Supplier" value={po.supplier} onChange={(e) => setPo({ ...po, supplier: e.target.value })} /></Field>
          <Field label="Item">
            <Select aria-label="Item" value={po.productId} onChange={(e) => setPo({ ...po, productId: e.target.value })}>
              <option value="">Choose one</option>
              {(products?.products ?? products ?? []).map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="How many"><Input aria-label="How many" value={po.quantity} onChange={(e) => setPo({ ...po, quantity: e.target.value })} /></Field>
          <Button onClick={async () => say(
            await post('/inventory/purchase-orders', {
              warehouseId: Number(po.warehouseId),
              supplier: po.supplier,
              lines: [{ productId: Number(po.productId), quantity: Number(po.quantity) }],
            }),
            'The order is open.',
          )}
          >
            Save
          </Button>
        </div>
      </Panel>

      <Panel title={`Supplier orders (${(orders?.purchaseOrders ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Reference', render: (row) => row.reference },
            { header: 'Supplier', render: (row) => (row.supplier ?? '-') },
            { header: 'Warehouse', render: (row) => row.warehouseId },
            { header: 'Status', render: (row) => <Badge tone={stateTone(row.status)}>{row.status}</Badge> },
            {
              header: '',
              render: (row) => (
                <div className="flex gap-2">
                  <Button variant="secondary" onClick={async () => setLines(await get(`/inventory/purchase-orders/${row.id}/lines`, null))}>Lines</Button>
                  <Button variant="secondary" onClick={() => setReceipt({ ...receipt, purchaseOrderId: String(row.id) })}>Receive</Button>
                </div>
              ),
            },
          ]}
          rows={orders?.purchaseOrders ?? []}
          empty="No supplier orders."
        />
        {lines ? (
          <Grid
            columns={[
              { header: 'Item', render: (row) => row.productId },
              { header: 'Ordered', render: (row) => row.orderedQuantity },
              { header: 'Received', render: (row) => row.receivedQuantity },
              { header: 'Status', render: (row) => row.status },
            ]}
            rows={lines.lines ?? []}
            empty="-"
          />
        ) : null}
      </Panel>

      <Panel title="Record what arrived">
        <div className="grid gap-4 md:grid-cols-6 items-end">
          <Field label="Supplier order"><Input aria-label="Supplier order" value={receipt.purchaseOrderId} onChange={(e) => setReceipt({ ...receipt, purchaseOrderId: e.target.value })} /></Field>
          <Field label="Item">
            <Select aria-label="Item" value={receipt.productId} onChange={(e) => setReceipt({ ...receipt, productId: e.target.value })}>
              <option value="">Choose one</option>
              {(products?.products ?? products ?? []).map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Good"><Input aria-label="Good" value={receipt.acceptedQuantity} onChange={(e) => setReceipt({ ...receipt, acceptedQuantity: e.target.value })} /></Field>
          <Field label="Damaged"><Input aria-label="Damaged" value={receipt.damagedQuantity} onChange={(e) => setReceipt({ ...receipt, damagedQuantity: e.target.value })} /></Field>
          <Field label="Shelf" hint="Zone-aisle-rack-shelf-bin."><Input aria-label="Shelf" value={receipt.bin} onChange={(e) => setReceipt({ ...receipt, bin: e.target.value })} /></Field>
          <Button onClick={async () => {
            const parts = receipt.bin.split('-');
            const res = await post('/inventory/receipts', {
              purchaseOrderId: receipt.purchaseOrderId === '' ? null : Number(receipt.purchaseOrderId),
              lines: [{
                productId: Number(receipt.productId),
                acceptedQuantity: Number(receipt.acceptedQuantity || 0),
                damagedQuantity: Number(receipt.damagedQuantity || 0),
                binLocation: receipt.bin === '' ? null : {
                  zone: parts[0] ?? null,
                  aisle: parts[1] ?? null,
                  rack: parts[2] ?? null,
                  shelf: parts[3] ?? null,
                  bin: parts[4] ?? null,
                },
              }],
            });
            say(res, res.discrepancies?.length > 0
              ? 'What arrived is recorded, with the differences noted.'
              : 'What arrived is in stock.');
          }}
          >
            Post
          </Button>
        </div>
      </Panel>

      <Panel title={`Goods received (${(receipts?.receipts ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Reference', render: (row) => row.reference },
            { header: 'Supplier order', render: (row) => (row.purchaseOrderId ?? 'none') },
            { header: 'Warehouse', render: (row) => row.warehouseId },
            { header: 'Posted', render: (row) => when(row.postedOnUtc) },
            { header: 'By', render: (row) => (row.postedBy ?? '-') },
          ]}
          rows={receipts?.receipts ?? []}
          empty="Nothing has arrived yet."
        />
      </Panel>
    </AdminPage>
  );
}

export function AdminTransfersAndCounts() {
  const [transfers, setTransfers] = useState(null);
  const [counts, setCounts] = useState(null);
  const [plans, setPlans] = useState(null);
  const [sheet, setSheet] = useState(null);
  const [warehouses, setWarehouses] = useState(null);
  const [products, setProducts] = useState(null);
  const [notice, setNotice] = useState(null);
  const [transfer, setTransfer] = useState({
    sourceWarehouseId: '', destinationWarehouseId: '', productId: '', quantity: '',
  });
  const [plan, setPlan] = useState({
    name: '', warehouseId: '', productId: '', frequencyDays: '30',
  });
  const [counted, setCounted] = useState({});

  const load = useCallback(() => {
    get('/inventory/transfers', { transfers: [] }).then(setTransfers);
    get('/inventory/counts', { counts: [] }).then(setCounts);
    get('/inventory/count-plans', { plans: [] }).then(setPlans);
    get('/inventory/warehouses', { warehouses: [] }).then(setWarehouses);
    get('/catalogue/products?pageSize=50', { products: [] }).then(setProducts);
  }, []);
  useEffect(() => { load(); }, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  return (
    <AdminPage title="Moves and counts" intro="Stock moving between warehouses, and the counts we do to check the figures are right.">
      {crumb({ label: 'Catalog' }, { label: 'Moves and counts' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}

      <Panel title="Move stock between warehouses">
        <div className="grid gap-4 md:grid-cols-5 items-end">
          <Field label="From">
            <Select aria-label="From" value={transfer.sourceWarehouseId} onChange={(e) => setTransfer({ ...transfer, sourceWarehouseId: e.target.value })}>
              <option value="">Choose one</option>
              {(warehouses?.warehouses ?? []).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </Select>
          </Field>
          <Field label="To">
            <Select aria-label="To" value={transfer.destinationWarehouseId} onChange={(e) => setTransfer({ ...transfer, destinationWarehouseId: e.target.value })}>
              <option value="">Choose one</option>
              {(warehouses?.warehouses ?? []).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </Select>
          </Field>
          <Field label="Item">
            <Select aria-label="Item" value={transfer.productId} onChange={(e) => setTransfer({ ...transfer, productId: e.target.value })}>
              <option value="">Choose one</option>
              {(products?.products ?? products ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Field>
          <Field label="How many"><Input aria-label="How many" value={transfer.quantity} onChange={(e) => setTransfer({ ...transfer, quantity: e.target.value })} /></Field>
          <Button onClick={async () => say(
            await post('/inventory/transfers', {
              sourceWarehouseId: Number(transfer.sourceWarehouseId),
              destinationWarehouseId: Number(transfer.destinationWarehouseId),
              lines: [{ productId: Number(transfer.productId), quantity: Number(transfer.quantity) }],
            }),
            'The move is drafted.',
          )}
          >
            Draft
          </Button>
        </div>
      </Panel>

      <Panel title={`Moves (${(transfers?.transfers ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Reference', render: (row) => row.reference },
            { header: 'From', render: (row) => row.sourceWarehouseId },
            { header: 'To', render: (row) => row.destinationWarehouseId },
            { header: 'Status', render: (row) => <Badge tone={stateTone(row.status)}>{row.status}</Badge> },
            {
              header: '',
              render: (row) => (
                <div className="flex flex-wrap gap-2">
                  {row.status === 'Draft' ? (
                    <>
                      <Button onClick={async () => say(
                        await post('/inventory/transfers/dispatch', { transferId: row.id }),
                        'The stock has left the first warehouse.',
                      )}
                      >
                        Send
                      </Button>
                      <Button variant="secondary" onClick={async () => say(
                        await post('/inventory/transfers/cancel', { transferId: row.id }),
                        'The move is cancelled.',
                      )}
                      >
                        Cancel
                      </Button>
                    </>
                  ) : null}
                  {row.status === 'InTransit' ? (
                    <Button onClick={async () => say(
                      await post('/inventory/transfers/receive', { transferId: row.id }),
                      'The stock has arrived.',
                    )}
                    >
                      Receive
                    </Button>
                  ) : null}
                </div>
              ),
            },
          ]}
          rows={transfers?.transfers ?? []}
          empty="No moves."
        />
      </Panel>

      <Panel title="Plan a count">
        <div className="grid gap-4 md:grid-cols-5 items-end">
          <Field label="Name"><Input aria-label="Name" value={plan.name} onChange={(e) => setPlan({ ...plan, name: e.target.value })} /></Field>
          <Field label="Warehouse">
            <Select aria-label="Warehouse" value={plan.warehouseId} onChange={(e) => setPlan({ ...plan, warehouseId: e.target.value })}>
              <option value="">Every warehouse</option>
              {(warehouses?.warehouses ?? []).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </Select>
          </Field>
          <Field label="Item">
            <Select aria-label="Item" value={plan.productId} onChange={(e) => setPlan({ ...plan, productId: e.target.value })}>
              <option value="">Choose one</option>
              {(products?.products ?? products ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Field>
          <Field label="Every (days)"><Input aria-label="Every (days)" value={plan.frequencyDays} onChange={(e) => setPlan({ ...plan, frequencyDays: e.target.value })} /></Field>
          <div className="flex gap-2">
            <Button onClick={async () => say(
              await post('/inventory/count-plans', {
                name: plan.name,
                warehouseId: plan.warehouseId === '' ? null : Number(plan.warehouseId),
                productIds: plan.productId === '' ? [] : [Number(plan.productId)],
                frequencyDays: Number(plan.frequencyDays),
              }),
              'The plan is saved.',
            )}
            >
              Save
            </Button>
            <Button variant="secondary" onClick={async () => say(
              await post('/inventory/count-plans/task'),
              'The count sheets are ready.',
            )}
            >
              Open the counts due
            </Button>
          </div>
        </div>
        <Grid
          columns={[
            { header: 'Name', render: (row) => row.name },
            { header: 'Kind', render: (row) => row.type },
            { header: 'Warehouse', render: (row) => (row.warehouseId ?? 'every') },
            { header: 'Every (days)', render: (row) => (row.frequencyDays ?? '-') },
            { header: 'Last run', render: (row) => when(row.lastRunOnUtc) },
          ]}
          rows={plans?.plans ?? []}
          empty="No plans."
        />
      </Panel>

      <Panel title={`Counts (${(counts?.counts ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Reference', render: (row) => row.reference },
            { header: 'Kind', render: (row) => row.type },
            { header: 'Status', render: (row) => <Badge tone={stateTone(row.status)}>{row.status}</Badge> },
            {
              header: '',
              render: (row) => (
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" onClick={async () => setSheet(await get(`/inventory/counts/${row.id}`, null))}>Open the sheet</Button>
                  {row.status === 'Submitted' ? (
                    <Button onClick={async () => say(
                      await post('/inventory/counts/post', { countId: row.id }),
                      'The count is posted and the differences are adjustments.',
                    )}
                    >
                      Post
                    </Button>
                  ) : null}
                </div>
              ),
            },
          ]}
          rows={counts?.counts ?? []}
          empty="No counts."
        />
        {sheet?.lines ? (
          <>
            <Grid
              columns={[
                { header: 'Item', render: (row) => (row.product ?? row.productId) },
                { header: 'Warehouse', render: (row) => row.warehouseId },
                {
                  header: 'What we think',
                  render: (row) => (row.systemQuantity === null ? 'not shown' : row.systemQuantity),
                },
                {
                  header: 'What you counted',
                  render: (row) => (
                    <Input
                      aria-label={`Counted ${row.lineId}`}
                      value={counted[row.lineId] ?? (row.countedQuantity ?? '')}
                      onChange={(e) => setCounted({ ...counted, [row.lineId]: e.target.value })}
                    />
                  ),
                },
                { header: 'Difference', render: (row) => (row.variance ?? '-') },
                { header: 'Count again', render: (row) => (row.recount ? 'yes' : 'no') },
              ]}
              rows={sheet.lines}
              empty="-"
            />
            {sheet.blindCounting
              ? <Citation>The figures we hold are hidden on this sheet, so the count is honest.</Citation>
              : null}
            <Button className="mt-3" onClick={async () => say(
              await post('/inventory/counts/submit', {
                countId: sheet.count.id,
                lines: sheet.lines.map((l) => ({
                  lineId: l.lineId,
                  countedQuantity: Number(counted[l.lineId] ?? l.countedQuantity ?? 0),
                })),
              }),
              'The count is submitted.',
            )}
            >
              Submit the count
            </Button>
          </>
        ) : null}
      </Panel>
    </AdminPage>
  );
}

/* ============================== lots, serials and expiry (INV-009/10/11) =========== */

export function AdminLots() {
  const [lots, setLots] = useState(null);
  const [nearExpiry, setNearExpiry] = useState(null);
  const [custody, setCustody] = useState(null);
  const [recipients, setRecipients] = useState(null);
  const [exceptions, setExceptions] = useState(null);
  const [serial, setSerial] = useState('');
  const [found, setFound] = useState(null);
  const [notice, setNotice] = useState(null);
  const [custodyForm, setCustodyForm] = useState({
    lotId: '', holder: '', from: '', to: '', note: '',
  });

  const load = useCallback(() => {
    get('/inventory/lots', { lots: [] }).then(setLots);
    get('/inventory/near-expiry', { lots: [] }).then(setNearExpiry);
    get('/inventory/captures/exceptions', { exceptions: [] }).then(setExceptions);
  }, []);
  useEffect(() => { load(); }, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  return (
    <AdminPage title="Batches and serial numbers" intro="Which batch each item came from, whether it may be sold, and where every tracked unit went.">
      {crumb({ label: 'Catalog' }, { label: 'Batches and serial numbers' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {lots === null ? <Spinner /> : null}

      <Panel title={`Batches (${(lots?.lots ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Batch', render: (row) => row.lotNumber },
            { header: 'Item', render: (row) => row.productId },
            { header: 'Warehouse', render: (row) => row.warehouseId },
            { header: 'How many', render: (row) => row.quantity },
            { header: 'Made', render: (row) => when(row.manufactureDateUtc) },
            { header: 'Use by', render: (row) => when(row.expiryDateUtc) },
            {
              header: 'Status',
              render: (row) => (
                <div className="flex items-center gap-2">
                  <Badge tone={stateTone(row.status)}>{row.status}</Badge>
                  {(lots?.unsellable ?? []).includes(row.status)
                    ? <Badge tone="warning">cannot be sold</Badge> : null}
                </div>
              ),
            },
            {
              header: '',
              render: (row) => (
                <div className="flex flex-wrap gap-2">
                  {row.status === 'Quarantine' ? (
                    <Button onClick={async () => say(
                      await post('/inventory/lots/status', {
                        lotId: row.id, to: 'Released', qualityResult: 'Passed',
                      }),
                      'The batch may be sold.',
                    )}
                    >
                      Passed
                    </Button>
                  ) : null}
                  {['Quarantine', 'Released'].includes(row.status) ? (
                    <Button variant="secondary" onClick={async () => say(
                      await post('/inventory/lots/status', {
                        lotId: row.id, to: 'Blocked', qualityResult: 'Failed',
                      }),
                      'The batch is blocked.',
                    )}
                    >
                      Failed
                    </Button>
                  ) : null}
                  {row.status !== 'Recalled' ? (
                    <Button variant="secondary" onClick={async () => {
                      const res = await post('/inventory/lots/status', {
                        lotId: row.id, to: 'Recalled', reason: 'a safety recall',
                      });
                      setRecipients(res.recipients ?? []);
                      say(res, 'The batch is recalled and the list of who has it is ready.');
                    }}
                    >
                      Recall
                    </Button>
                  ) : null}
                  <Button variant="secondary" onClick={async () => setCustody(await get(`/inventory/lots/${row.id}/custody`, null))}>Custody</Button>
                  {row.status === 'Expired' ? (
                    <Button variant="secondary" onClick={async () => say(
                      await post('/inventory/lots/dispose', { lotId: row.id }),
                      'The batch is written off.',
                    )}
                    >
                      Dispose
                    </Button>
                  ) : null}
                </div>
              ),
            },
          ]}
          rows={lots?.lots ?? []}
          empty="No batches yet."
        />
        <div className="flex flex-wrap gap-2 mt-3">
          <Button variant="secondary" onClick={async () => say(await post('/inventory/expiry-task'), 'The use-by dates have been checked.')}>Check use-by dates</Button>
          <Button variant="secondary" onClick={async () => say(await post('/inventory/near-expiry-task'), 'The near-expiry list is up to date.')}>Find what is close to its date</Button>
          <Button variant="secondary" onClick={async () => say(await post('/inventory/reconciliation-task'), 'The figures have been compared.')}>Compare batches with stock</Button>
        </div>
      </Panel>

      {recipients ? (
        <Panel title="Who has the recalled batch">
          <Grid
            columns={[
              { header: 'Order', render: (row) => (row.orderNumber ?? '-') },
              { header: 'Shopper', render: (row) => (row.customer ?? '-') },
              { header: 'How many', render: (row) => row.quantity },
              { header: 'Sent', render: (row) => when(row.shippedOnUtc) },
            ]}
            rows={recipients}
            empty="Nobody has received any of it."
          />
        </Panel>
      ) : null}

      {custody ? (
        <Panel title="Who has held the batch">
          <Grid
            columns={[
              { header: 'When', render: (row) => when(row.createdOnUtc) },
              { header: 'Holder', render: (row) => row.holder },
              { header: 'From', render: (row) => (row.from ?? '-') },
              { header: 'To', render: (row) => (row.to ?? '-') },
              { header: 'Note', render: (row) => (row.note ?? '-') },
            ]}
            rows={custody.chain ?? []}
            empty="No custody events."
          />
          <Citation>A custody event is never changed or removed; the next one is recorded instead.</Citation>
          <div className="mt-4 grid gap-4 md:grid-cols-5 items-end">
            <Field label="Batch"><Input aria-label="Batch" value={custodyForm.lotId} onChange={(e) => setCustodyForm({ ...custodyForm, lotId: e.target.value })} /></Field>
            <Field label="Holder"><Input aria-label="Holder" value={custodyForm.holder} onChange={(e) => setCustodyForm({ ...custodyForm, holder: e.target.value })} /></Field>
            <Field label="From"><Input aria-label="From" value={custodyForm.from} onChange={(e) => setCustodyForm({ ...custodyForm, from: e.target.value })} /></Field>
            <Field label="To"><Input aria-label="To" value={custodyForm.to} onChange={(e) => setCustodyForm({ ...custodyForm, to: e.target.value })} /></Field>
            <Button onClick={async () => say(
              await post('/inventory/lots/custody', custodyForm),
              'The custody event is recorded.',
            )}
            >
              Record
            </Button>
          </div>
        </Panel>
      ) : null}

      <Panel title={`Close to their use-by date (${(nearExpiry?.lots ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Batch', render: (row) => row.lotNumber },
            { header: 'Item', render: (row) => row.productId },
            { header: 'How many', render: (row) => row.quantity },
            { header: 'Use by', render: (row) => when(row.expiryDateUtc) },
          ]}
          rows={nearExpiry?.lots ?? []}
          empty="Nothing is close to its date."
        />
      </Panel>

      <Panel title="Find a serial number">
        <div className="grid gap-4 md:grid-cols-3 items-end">
          <Field label="Serial number"><Input aria-label="Serial number" value={serial} onChange={(e) => setSerial(e.target.value)} /></Field>
          <Button onClick={async () => setFound(await get(`/inventory/serials/find?serialNumber=${encodeURIComponent(serial)}`, null))}>Search</Button>
        </div>
        {found?.ok ? (
          <>
            <KeyValue rows={[
              ['Item', found.product ?? '-'],
              ['Status', found.status],
              ['Order', found.orderNumber ?? '-'],
              ['Shopper', found.customer ?? '-'],
              ['Sent', when(found.shippedOnUtc)],
            ]}
            />
            <Grid
              columns={[
                { header: 'When', render: (row) => when(row.at) },
                { header: 'What happened', render: (row) => row.event },
                { header: 'Who', render: (row) => (row.actor ?? '-') },
              ]}
              rows={found.history ?? []}
              empty="-"
            />
          </>
        ) : null}
        {found?.ok === false ? <Alert tone="warning">{found.message}</Alert> : null}
      </Panel>

      <Panel title={`Shipments without a recorded batch (${(exceptions?.exceptions ?? []).length})`}>
        <Grid
          columns={[
            { header: 'What', render: (row) => row.kind },
            { header: 'Shipment item', render: (row) => (row.shipmentItemId ?? '-') },
            { header: 'Capture', render: (row) => (row.captureReference ?? '-') },
            { header: 'Status', render: (row) => row.status },
            {
              header: '',
              render: (row) => (row.status === 'Open' ? (
                <Button variant="secondary" onClick={async () => say(
                  await post('/inventory/captures/exceptions/resolve', { exceptionId: row.id }),
                  'The exception is cleared.',
                )}
                >
                  Clear
                </Button>
              ) : null),
            },
          ]}
          rows={exceptions?.exceptions ?? []}
          empty="Nothing to look at."
        />
        <div className="flex gap-2 mt-3">
          <Button variant="secondary" onClick={async () => say(await post('/inventory/captures/check-task'), 'The shipments have been checked.')}>Check shipments</Button>
          <Button variant="secondary" onClick={async () => say(await post('/inventory/captures/expiry-task'), 'The open captures have been checked.')}>Check open captures</Button>
        </div>
      </Panel>
    </AdminPage>
  );
}

/* ============================== the sync monitor (INV-012) ========================== */

export function AdminStockSync() {
  const [config, setConfig] = useState(null);
  const [records, setRecords] = useState(null);
  const [conflicts, setConflicts] = useState(null);
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    get('/inventory/sync', null).then(setConfig);
    get('/inventory/sync/records', { records: [] }).then(setRecords);
    get('/inventory/sync/conflicts', { conflicts: [] }).then(setConflicts);
  }, []);
  useEffect(() => { load(); }, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  return (
    <AdminPage title="Stock in step with the ERP" intro="What the other system told us, what we told it, and anything the two disagree about.">
      {crumb({ label: 'System' }, { label: 'Stock sync' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {config === null ? <Spinner /> : null}

      {config ? (
        <Panel title="How it is set up" footer={<Citation>Messages travel on the one integration framework, and the outbound ones are in its message log.</Citation>}>
          <KeyValue rows={[
            ['Direction', config.direction ?? 'not set'],
            ['Who wins, per kind', Object.entries(config.masterOfRecord ?? {}).map(([k, v]) => `${k}: ${v}`).join('; ') || 'not set'],
            ['Valuation', config.valuationEnabled ? config.valuationMethod : 'off'],
            ['Buying triggers', config.purchaseTriggersEnabled ? 'on' : 'off'],
            ['Framework', config.framework],
          ]}
          />
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={async () => say(await post('/inventory/sync/valuation'), 'The valuation has gone.')}>Send the valuation</Button>
            <Button variant="secondary" onClick={async () => say(await post('/inventory/sync/purchase-triggers'), 'The buying triggers have gone.')}>Send buying triggers</Button>
            <Button variant="secondary" onClick={async () => say(await post('/inventory/analytics/snapshot-task'), 'Today figures are recorded.')}>Record today figures</Button>
          </div>
        </Panel>
      ) : null}

      <Panel title={`What the ERP told us (${(records?.records ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Message', render: (row) => row.externalMessageId },
            { header: 'Item code', render: (row) => row.sku },
            { header: 'Warehouse', render: (row) => (row.warehouseCode ?? '-') },
            { header: 'Their figure', render: (row) => row.externalQuantity },
            { header: 'Ours', render: (row) => row.platformQuantity },
            { header: 'When', render: (row) => when(row.createdOnUtc) },
          ]}
          rows={records?.records ?? []}
          empty="Nothing has come in."
        />
      </Panel>

      <Panel title={`Disagreements (${(conflicts?.conflicts ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Item code', render: (row) => row.sku },
            { header: 'Kind', render: (row) => row.dataType },
            { header: 'Theirs', render: (row) => row.externalValue },
            { header: 'Ours', render: (row) => row.platformValue },
            { header: 'Who wins', render: (row) => (row.masterOfRecord ?? 'not set') },
            { header: 'Status', render: (row) => row.status },
            {
              header: '',
              render: (row) => (row.status === 'Open' ? (
                <div className="flex gap-2">
                  <Button variant="secondary" onClick={async () => say(
                    await post('/inventory/sync/conflicts/resolve', { conflictId: row.id, keep: 'external' }),
                    'Their figure stands.',
                  )}
                  >
                    Keep theirs
                  </Button>
                  <Button variant="secondary" onClick={async () => say(
                    await post('/inventory/sync/conflicts/resolve', { conflictId: row.id, keep: 'platform' }),
                    'Our figure stands.',
                  )}
                  >
                    Keep ours
                  </Button>
                </div>
              ) : null),
            },
          ]}
          rows={conflicts?.conflicts ?? []}
          empty="The two systems agree."
        />
      </Panel>
    </AdminPage>
  );
}

/* ============================== the analytics (INV-013) and the low-stock report ==== */

export function AdminInventoryReports() {
  const [sellRate, setSellRate] = useState(null);
  const [stockOut, setStockOut] = useState(null);
  const [deadStock, setDeadStock] = useState(null);
  const [abc, setAbc] = useState(null);
  const [lowStock, setLowStock] = useState(null);
  const TABS = ['Sell rate', 'Stock-outs', 'Dead stock', 'ABC', 'Low stock']
    .map((id) => ({ id, label: id }));
  const [active, setActive] = useTabs(TABS, 'Sell rate');

  useEffect(() => {
    get('/inventory/analytics/sell-rate', null).then(setSellRate);
    get('/inventory/analytics/stock-out', null).then(setStockOut);
    get('/inventory/analytics/dead-stock', null).then(setDeadStock);
    get('/inventory/analytics/abc', null).then(setAbc);
    get('/inventory/low-stock', null).then(setLowStock);
  }, []);

  return (
    <AdminPage title="Inventory reports" intro="How fast stock moves, what runs out, what never sells, and what matters most.">
      {crumb({ label: 'Reports' }, { label: 'Inventory' })}
      <Tabs tabs={TABS} active={active} onChange={setActive} />

      {active === 'Sell rate' ? (
        <Panel title="How fast things sell" footer={<Citation>Days of cover is the sellable stock divided by the average sold per day; it is blank where nothing sold.</Citation>}>
          {sellRate?.ok === false ? <Alert tone="warning">{sellRate.message}</Alert> : null}
          <Grid
            columns={[
              { header: 'Item', render: (row) => row.name },
              { header: 'Code', render: (row) => (row.sku ?? '-') },
              { header: 'Sold', render: (row) => row.unitsSold },
              { header: 'A day', render: (row) => row.averagePerDay },
              { header: 'Sellable now', render: (row) => row.sellableStock },
              { header: 'Days of cover', render: (row) => (row.daysOfCover ?? '-') },
            ]}
            rows={sellRate?.lines ?? []}
            empty="Nothing to show."
          />
        </Panel>
      ) : null}

      {active === 'Stock-outs' ? (
        <Panel title="Days without stock">
          <Grid
            columns={[
              { header: 'Item', render: (row) => (row.name ?? row.productId) },
              { header: 'Days without stock', render: (row) => row.daysWithoutStock },
              { header: 'Days measured', render: (row) => row.daysMeasured },
            ]}
            rows={stockOut?.lines ?? []}
            empty="Nothing ran out."
          />
        </Panel>
      ) : null}

      {active === 'Dead stock' ? (
        <Panel title="Stock that is not selling">
          {deadStock?.windowStated === false
            ? <Alert tone="info">{deadStock.note}</Alert>
            : null}
          <Grid
            columns={[
              { header: 'Item', render: (row) => row.name },
              { header: 'Code', render: (row) => (row.sku ?? '-') },
              { header: 'On hand', render: (row) => row.stock },
              { header: 'Worth', render: (row) => row.stockValue },
            ]}
            rows={deadStock?.lines ?? []}
            empty="Everything is moving."
          />
        </Panel>
      ) : null}

      {active === 'ABC' ? (
        <Panel title="What matters most">
          {abc?.cutOffsStated === false ? <Alert tone="info">{abc.note}</Alert> : null}
          <Grid
            columns={[
              { header: 'Item', render: (row) => row.name },
              { header: 'Sales value', render: (row) => row.salesValue },
              { header: 'Running share', render: (row) => `${row.cumulativeShare}%` },
              { header: 'Class', render: (row) => <Badge tone={row.abcClass === 'A' ? 'success' : 'default'}>{row.abcClass}</Badge> },
            ]}
            rows={abc?.lines ?? []}
            empty="Nothing sold in this period."
          />
        </Panel>
      ) : null}

      {active === 'Low stock' ? (
        <Panel title="Running low" footer={<Citation>This is the shop's own low-stock report; a seller sees only their own items.</Citation>}>
          <Grid
            columns={[
              { header: 'Item', render: (row) => row.name },
              { header: 'Code', render: (row) => (row.sku ?? '-') },
              { header: 'Free', render: (row) => row.available },
              { header: 'Our minimum', render: (row) => row.minStockQuantity },
            ]}
            rows={lowStock?.lines ?? []}
            empty="Nothing is running low."
          />
        </Panel>
      ) : null}
    </AdminPage>
  );
}
