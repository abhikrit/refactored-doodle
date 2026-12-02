// nopCommerce administration - the payment screens of this wave.
//
// Payment methods and routing rules: the native payment-methods list extended with the product's
// own routing rules, and the connector panel every adapter is configured from. The coverage areas
// a rural or urban rule is matched against belong to the logistics module, not to payments.

import React, { useCallback, useEffect, useState } from 'react';
import { api, isRefused } from '../../lib/api.js';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, Checkbox, Citation, Field, Grid, Input, KeyValue, Panel,
  Select, Spinner,
} from '../../ui/nop/kit.jsx';

const salesCrumb = (...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: 'Sales' }, ...items]} />
);

const crumb = (...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: 'Configuration' }, ...items]} />
);

const EMPTY_RULE = {
  methodSystemName: '', dimension: 'locationType', operator: 'in', values: '',
};
const EMPTY_CREDENTIAL = { systemName: '', key: 'apikey', value: '' };

const OPERATOR_LABEL = {
  in: 'is one of', notIn: 'is not one of', range: 'is between',
};

export function AdminPaymentRouting() {
  const [data, setData] = useState(null);
  const [connectors, setConnectors] = useState(null);
  const [cards, setCards] = useState(null);
  const [cod, setCod] = useState(null);
  const [bank, setBank] = useState(null);
  const [lines, setLines] = useState([]);
  const [statement, setStatement] = useState({ reference: '', amount: '' });
  const [rule, setRule] = useState(EMPTY_RULE);
  const [credential, setCredential] = useState(EMPTY_CREDENTIAL);
  const [notice, setNotice] = useState(null);
  const [denied, setDenied] = useState(null);

  const load = useCallback(() => {
    api.get('/payments/admin/methods')
      .then((d) => { setData(d); setDenied(null); })
      .catch((err) => setDenied(err.message ?? 'Access denied'));
    api.get('/payments/admin/connectors').then(setConnectors).catch(() => {});
    api.get('/payments/admin/cards').then(setCards).catch(() => {});
    api.get('/payments/admin/cod-rules').then(setCod).catch(() => {});
    api.get('/payments/admin/bank/accounts').then(setBank).catch(() => {});
    api.get('/payments/admin/reconciliation-lines').then(setLines).catch(() => setLines([]));
  }, []);
  useEffect(load, [load]);

  const recordStatementLine = async () => {
    const res = await api.post('/payments/admin/bank/statement', {
      lines: [{ reference: statement.reference, amount: Number(statement.amount) }],
      source: 'upload',
    });
    if (res.ok !== true) { setNotice({ tone: 'error', text: res.message ?? 'The line was not recorded.' }); return; }
    const outcome = res.results?.[0] ?? {};
    setNotice(outcome.matched
      ? { tone: 'success', text: 'The payment matched its order, which is now paid.' }
      : {
        tone: 'warning',
        text: outcome.class === 'amount-differs'
          ? 'The reference exists but the amount differs, so the line went to the reconciliation exceptions and no order was marked paid.'
          : 'No order carries that reference, so the line went to the reconciliation exceptions.',
      });
    setStatement({ reference: '', amount: '' });
    load();
  };

  const fetchStatement = async () => {
    const res = await api.post('/payments/admin/bank/fetch-statement', {});
    setNotice(res.ok === true
      ? { tone: 'success', text: `${res.fetched ?? 0} line(s) came back from the bank feed; ${res.matched ?? 0} matched.` }
      : { tone: 'warning', text: res.message ?? 'The bank feed answered nothing.' });
    load();
  };

  const toggleMethod = async (method) => {
    const res = await api.post(`/payments/admin/methods/${method.systemName}/active`, { active: !method.active });
    if (res.ok !== true) { setNotice({ tone: 'error', text: res.message ?? 'The method was not changed.' }); return; }
    setNotice({
      tone: 'success',
      text: method.active
        ? `${method.name} is no longer offered at checkout. ${res.existingOrdersKept} order(s) already paid with it keep their records.`
        : `${method.name} is offered at checkout.`,
    });
    load();
  };

  const saveRule = async () => {
    const values = rule.operator === 'range'
      ? rule.values.split(',').map((v) => (v.trim() === '' ? null : Number(v.trim())))
      : rule.values.split(',').map((v) => v.trim()).filter(Boolean);
    const res = await api.post('/payments/admin/routing-rules', { ...rule, values });
    if (res.ok !== true) { setNotice({ tone: 'error', text: res.message ?? 'The rule was not saved.' }); return; }
    setNotice({ tone: 'success', text: 'The routing rule was saved. A method is offered only if every rule that applies to it allows it.' });
    setRule(EMPTY_RULE);
    load();
  };

  const toggleRule = async (row) => {
    await api.post(`/payments/admin/routing-rules/${row.id}/active`, { isActive: !row.isActive });
    load();
  };

  const saveCredential = async () => {
    const res = await api.post('/payments/admin/credentials', credential);
    if (res.ok !== true) { setNotice({ tone: 'error', text: res.message ?? 'The credential was not saved.' }); return; }
    setNotice({
      tone: 'success',
      text: 'The credential is held encrypted for this instance only. It is never written to a configuration pack or an export.',
    });
    setCredential({ ...EMPTY_CREDENTIAL, systemName: credential.systemName });
    load();
  };

  if (denied) {
    return (
      <AdminPage title="Payment methods and routing rules" breadcrumb={crumb({ label: 'Payment methods and routing rules' })}>
        <Alert tone="error" title="Access denied">{denied}</Alert>
      </AdminPage>
    );
  }

  const rules = (data?.methods ?? []).flatMap((m) => m.rules.map((r) => ({ ...r, methodName: m.name })));

  return (
    <AdminPage
      title="Payment methods and routing rules"
      breadcrumb={crumb({ label: 'Payment methods and routing rules' })}
      intro="Which payment methods this store offers, and where each one is offered: by shop, country, customer type, rural or urban location, pickup or delivery, type of service, order value, seller or item."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="Payment methods" bodyClass="p-0">
        {!data ? <Spinner /> : (
          <Grid
            columns={[
              { key: 'name', header: 'Payment method' },
              {
                key: 'systemName',
                header: 'System name',
                render: (m) => <span className="font-mono text-[12px]">{m.systemName}</span>,
              },
              { key: 'methodType', header: 'Type' },
              {
                key: 'recurringPaymentType',
                header: 'Recurring',
                render: (m) => (m.recurringPaymentType === 'NotSupported'
                  ? <span className="text-nop-muted">not supported</span>
                  : m.recurringPaymentType),
              },
              {
                key: 'supportsGroupPayment',
                header: 'One payment for several sellers',
                render: (m) => <Badge tone={m.supportsGroupPayment ? 'green' : 'slate'}>{m.supportsGroupPayment ? 'Yes' : 'No'}</Badge>,
              },
              {
                key: 'rules',
                header: 'Rules',
                align: 'right',
                render: (m) => (m.rules.length ? `${m.rules.length}` : '-'),
              },
              {
                key: 'active',
                header: 'Active',
                render: (m) => <Badge tone={m.active ? 'green' : 'slate'}>{m.active ? 'Active' : 'Not active'}</Badge>,
              },
              {
                key: 'actions',
                header: '',
                render: (m) => (
                  <Button variant={m.active ? 'default' : 'primary'} onClick={() => toggleMethod(m)}>
                    {m.active ? 'Deactivate' : 'Activate'}
                  </Button>
                ),
              },
            ]}
            rows={data.methods}
            rowKey={(m) => m.systemName}
          />
        )}
      </Panel>

      <Panel title="Routing rules" bodyClass="p-0">
        {!data ? <Spinner /> : (
          <Grid
            columns={[
              { key: 'methodName', header: 'Payment method' },
              { key: 'dimensionLabel', header: 'Applies to' },
              { key: 'operator', header: 'Test', render: (r) => OPERATOR_LABEL[r.operator] ?? r.operator },
              { key: 'values', header: 'Values', render: (r) => (r.values ?? []).join(', ') },
              {
                key: 'isActive',
                header: 'Active',
                render: (r) => <Badge tone={r.isActive ? 'green' : 'slate'}>{r.isActive ? 'Active' : 'Off'}</Badge>,
              },
              {
                key: 'actions',
                header: '',
                render: (r) => <Button onClick={() => toggleRule(r)}>{r.isActive ? 'Switch off' : 'Switch on'}</Button>,
              },
            ]}
            rows={rules}
            rowKey={(r) => r.id}
            empty="No routing rule yet. Without a rule, an active method is offered everywhere."
          />
        )}
      </Panel>

      <Panel title="Add a routing rule">
        {!data ? <Spinner /> : (
          <div className="grid gap-3 md:grid-cols-4">
            <Field label="Payment method" required>
              <Select value={rule.methodSystemName} onChange={(e) => setRule({ ...rule, methodSystemName: e.target.value })}>
                <option value="">Choose a method</option>
                {data.methods.map((m) => <option key={m.systemName} value={m.systemName}>{m.name}</option>)}
              </Select>
            </Field>
            <Field label="Applies to" required>
              <Select value={rule.dimension} onChange={(e) => setRule({ ...rule, dimension: e.target.value })}>
                {data.dimensions.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
              </Select>
            </Field>
            <Field label="Test" required>
              <Select value={rule.operator} onChange={(e) => setRule({ ...rule, operator: e.target.value })}>
                {data.operators.map((o) => <option key={o} value={o}>{OPERATOR_LABEL[o] ?? o}</option>)}
              </Select>
            </Field>
            <Field
              label="Values"
              required
              hint={rule.operator === 'range' ? 'the lowest and highest value, separated by a comma' : 'separated by commas'}
            >
              <Input
                value={rule.values}
                onChange={(e) => setRule({ ...rule, values: e.target.value })}
                placeholder={rule.dimension === 'locationType' ? 'rural' : rule.operator === 'range' ? '5000, 200000' : 'pickup'}
              />
            </Field>
            <div className="md:col-span-4">
              <Button
                variant="primary"
                disabled={!rule.methodSystemName || !rule.values}
                onClick={saveRule}
              >
                Save rule
              </Button>
              <Citation className="mt-2">
                A method is shown only if it is active, allowed for the shop and the customer type, and every rule
                that applies to it allows it. The rural or urban value of an address is read from the coverage areas
                of the logistics module ({data.coverageAreaSource}); payments keeps none of its own, so an address in
                no coverage area matches neither a rural nor an urban rule.
              </Citation>
            </div>
          </div>
        )}
      </Panel>

      <Panel title="Card gateways" bodyClass="p-0">
        {!cards ? <Spinner /> : (
          <Grid
            dense
            columns={[
              { key: 'name', header: 'Gateway' },
              { key: 'methodType', header: 'Type' },
              { key: 'country', header: 'Country', render: (g) => g.country ?? '-' },
              {
                key: 'threeDSecure',
                header: '3-D Secure',
                render: (g) => <Badge tone={g.threeDSecure ? 'green' : 'slate'}>{g.threeDSecure ? 'Yes' : 'No'}</Badge>,
              },
              {
                key: 'tokenisation',
                header: 'Tokenisation',
                render: (g) => <Badge tone={g.tokenisation ? 'green' : 'slate'}>{g.tokenisation ? 'Yes' : 'No'}</Badge>,
              },
              {
                key: 'capture',
                header: 'Capture',
                render: (g) => (g.capture?.captureMode
                  ? g.capture.captureMode
                  : <span className="text-nop-muted">not set by the client</span>),
              },
              {
                key: 'hold',
                header: 'Decision',
                render: (g) => (g.hold ? <Badge tone="amber" title={g.hold.note}>{g.hold.label}</Badge> : '-'),
              },
            ]}
            rows={cards.gateways}
            rowKey={(g) => g.systemName}
          />
        )}
        {cards?.storage && (
          <Citation className="m-3">
            The shop never receives a card number, expiry or security code: the card is entered on the
            gateway's own page, and what is kept is {cards.storage.whatIsKept.join(', ')}. A scan of the
            orders, transactions, logs and messages holds
            {cards.storage.clean ? ' nothing card-shaped.' : ` ${cards.storage.scanFindings.length} finding(s).`}
          </Citation>
        )}
      </Panel>

      <Panel title="Cash on delivery">
        {!cod ? <Spinner /> : (
          <>
            <KeyValue rows={[
              ['Areas it is offered in', Array.isArray(cod.allowedAreas) ? cod.allowedAreas.join(', ') : 'every area the shop delivers to'],
              ['Areas it is not offered in', Array.isArray(cod.excludedAreas) ? cod.excludedAreas.join(', ') : 'none'],
              ['Item flag', cod.itemFlag],
              ['Seller flag', cod.sellerFlag],
            ]}
            />
            <Citation className="mt-2">
              Cash on delivery is offered only where every item and every seller in the cart allow it and
              the delivery area is allowed. {cod.note}
            </Citation>
          </>
        )}
      </Panel>

      <Panel title="Bank transfer">
        {!bank ? <Spinner /> : (
          <>
            {bank.account
              ? <KeyValue rows={Object.entries(bank.account).map(([k, v]) => [k, String(v)])} />
              : (
                <Alert tone="info">
                  No bank account is set for this shop yet, so a shopper paying by transfer is asked to get
                  in touch. The account is a client value that the configuration pack carries, one per shop.
                </Alert>
              )}
            <div className="mt-3 grid gap-3 md:grid-cols-3">
              <Field label="Payment reference" required hint="as it appears on the statement line">
                <Input value={statement.reference} onChange={(e) => setStatement({ ...statement, reference: e.target.value })} placeholder="BT-XXXXXXXXXX" />
              </Field>
              <Field label="Amount" required>
                <Input value={statement.amount} onChange={(e) => setStatement({ ...statement, amount: e.target.value })} placeholder="0.00" />
              </Field>
              <div className="flex items-end gap-2">
                <Button
                  variant="primary"
                  disabled={!statement.reference || !statement.amount}
                  onClick={recordStatementLine}
                >
                  Record the payment
                </Button>
                <Button onClick={fetchStatement}>Fetch from the bank</Button>
              </div>
            </div>
            <Citation className="mt-2">
              A bank payment is matched only when the reference and the amount both match; anything else
              goes to the reconciliation exceptions, and the order is not marked paid. The reconciliation
              console itself - runs, exceptions and the daily file - comes with its own feature.
            </Citation>
            {lines.length > 0 && (
              <div className="mt-3">
                <Grid
                  dense
                  columns={[
                    { key: 'providerReference', header: 'Reference', render: (l) => <span className="font-mono text-[12px]">{l.providerReference ?? '-'}</span> },
                    { key: 'amount', header: 'Amount', align: 'right' },
                    { key: 'orderNumber', header: 'Order', render: (l) => l.orderNumber ?? '-' },
                    {
                      key: 'class',
                      header: 'Result',
                      render: (l) => <Badge tone={l.class === 'matched' ? 'green' : 'amber'}>{l.class}</Badge>,
                    },
                  ]}
                  rows={lines}
                  rowKey={(l) => l.id}
                />
              </div>
            )}
          </>
        )}
      </Panel>

      <Panel title="Provider connectors">
        {!connectors ? <Spinner /> : (
          <>
            <Grid
              dense
              columns={[
                { key: 'name', header: 'Adapter' },
                {
                  key: 'implementsPaymentMethod',
                  header: 'Where it appears',
                  render: (c) => (c.implementsPaymentMethod ? 'Checkout' : 'Payout registry only'),
                },
                ...connectors.operations.map((operation) => ({
                  key: operation,
                  header: operation,
                  render: (c) => (c.capabilities[operation]
                    ? <Badge tone="green">Yes</Badge>
                    : <Badge tone="slate" title="The console offers the manual path instead">No</Badge>),
                })),
              ]}
              rows={connectors.connectors}
              rowKey={(c) => c.systemName}
            />
            <Citation className="mt-2">
              A provider is added by building one adapter against this contract. An operation an adapter cannot do
              answers Not supported, and staff do that step by hand in the provider portal instead.
            </Citation>
          </>
        )}
      </Panel>

      <Panel title="Provider credentials">
        <div className="grid gap-3 md:grid-cols-3">
          <Field label="Adapter" required>
            <Select value={credential.systemName} onChange={(e) => setCredential({ ...credential, systemName: e.target.value })}>
              <option value="">Choose an adapter</option>
              {(connectors?.connectors ?? []).map((c) => <option key={c.systemName} value={c.systemName}>{c.name}</option>)}
            </Select>
          </Field>
          <Field label="Credential" required hint="the key, token or signing secret the provider issued">
            <Select value={credential.key} onChange={(e) => setCredential({ ...credential, key: e.target.value })}>
              <option value="apikey">API key</option>
              <option value="callbacksecret">Callback signing secret</option>
              <option value="callbacktoken">Callback token</option>
            </Select>
          </Field>
          <Field label="Value" required>
            <Input
              type="password"
              value={credential.value}
              onChange={(e) => setCredential({ ...credential, value: e.target.value })}
              placeholder="entered once, on this instance"
            />
          </Field>
        </div>
        <div className="mt-3">
          <Button variant="primary" disabled={!credential.systemName || !credential.value} onClick={saveCredential}>
            Save credential
          </Button>
          <Citation className="mt-2">
            Credentials are entered per instance, held encrypted and never carried in a configuration pack or an
            export: a key like this is refused by the pack loader wherever it appears.
          </Citation>
        </div>
      </Panel>
    </AdminPage>
  );
}

/* ======================================== PRD-PAY-008 the counter, PRD-PAY-034 the shift */

/**
 * The outlet screen: the references waiting to be paid at this counter, the cash a member of
 * staff takes against one, the receipt that comes out of it, and the shift the money is added
 * to. The cash-up itself - counting the drawer, the difference and the review - belongs to the
 * outlet payments feature and comes with it.
 */
export function AdminOutletPayments() {
  const [awaiting, setAwaiting] = useState(null);
  const [shifts, setShifts] = useState([]);
  const [receipts, setReceipts] = useState([]);
  const [form, setForm] = useState({ reference: '', outletId: '', amount: '' });
  const [outlets, setOutlets] = useState([]);
  const [counted, setCounted] = useState({});
  const [notice, setNotice] = useState(null);
  const [denied, setDenied] = useState(null);

  const load = useCallback(() => {
    api.get('/payments/outlet/awaiting')
      .then((rows) => { setAwaiting(rows); setDenied(null); })
      .catch((err) => setDenied(err.message ?? 'Access denied'));
    api.get('/payments/outlet/shifts').then(setShifts).catch(() => setShifts([]));
    api.get('/payments/outlet/receipts').then(setReceipts).catch(() => setReceipts([]));
    api.get('/logistics/pickup-points').then(setOutlets).catch(() => setOutlets([]));
  }, []);
  useEffect(load, [load]);

  const takeCash = async () => {
    const res = await api.post('/payments/outlet/take-cash', {
      reference: form.reference,
      outletId: Number(form.outletId),
      amount: form.amount === '' ? null : Number(form.amount),
    });
    if (res.ok !== true) {
      setNotice({ tone: 'error', text: res.message ?? res.reason ?? 'The payment was not recorded.' });
      return;
    }
    setNotice({
      tone: 'success',
      text: res.noOpenShift
        ? `Order ${res.orderNumber} is paid and the receipt is printed, but no open shift was found to add the cash to.`
        : `Order ${res.orderNumber} is paid, the receipt is printed and ${res.amount} is on the open shift.`,
    });
    setForm({ ...form, reference: '', amount: '' });
    load();
  };

  const openShift = async () => {
    if (!form.outletId) { setNotice({ tone: 'warning', text: 'Choose the outlet first.' }); return; }
    const res = await api.post('/payments/outlet/shifts', { outletId: Number(form.outletId) });
    setNotice(res.ok === true
      ? { tone: 'success', text: res.alreadyOpen ? 'That shift was already open.' : 'A shift is open at this outlet.' }
      : { tone: 'error', text: res.message ?? 'The shift was not opened.' });
    load();
  };

  const closeShift = async (shift) => {
    const value = counted[shift.id];
    const res = await api.post(`/payments/outlet/shifts/${shift.id}/close`, {
      countedCash: value === undefined || value === '' ? Number(shift.expectedCash ?? 0) : Number(value),
    });
    setNotice(res.ok === true
      ? {
        tone: Number(res.difference) === 0 ? 'success' : 'warning',
        text: Number(res.difference) === 0
          ? 'The shift is closed and the drawer matches.'
          : `The shift is closed with a difference of ${res.difference}.`,
      }
      : { tone: 'error', text: res.message ?? 'The shift was not closed.' });
    load();
  };

  if (denied) {
    return (
      <AdminPage title="Outlet payments" breadcrumb={salesCrumb({ label: 'Outlet payments' })}>
        <Alert tone="error" title="Access denied">{denied}</Alert>
      </AdminPage>
    );
  }

  return (
    <AdminPage
      title="Outlet payments"
      breadcrumb={salesCrumb({ label: 'Outlet payments' })}
      intro="Cash taken at a counter against the payment reference on an order, the receipt it produces, and the shift the money is added to."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="Take a payment">
        <div className="grid gap-3 md:grid-cols-4">
          <Field label="Outlet" required>
            <Select value={form.outletId} onChange={(e) => setForm({ ...form, outletId: e.target.value })}>
              <option value="">Choose the outlet</option>
              {outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </Select>
          </Field>
          <Field label="Payment reference" required hint="as printed on the shopper's order">
            <Input value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value.toUpperCase() })} placeholder="OC-XXXXXXXXXX" />
          </Field>
          <Field label="Cash taken" hint="leave empty to take the exact amount due">
            <Input value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} placeholder="0.00" />
          </Field>
          <div className="flex items-end gap-2">
            <Button variant="primary" disabled={!form.reference || !form.outletId} onClick={takeCash}>Take the cash</Button>
            <Button onClick={openShift}>Open a shift</Button>
          </div>
          <Field label="Print a receipt for an order" hint="the 80 mm counter receipt">
            <span className="flex items-center gap-2">
              <Input
                value={form.receiptOrder ?? ''}
                onChange={(e) => setForm({ ...form, receiptOrder: e.target.value })}
                placeholder="MP-2026-000001"
              />
              <Button disabled={!form.receiptOrder} onClick={() => printReceipt(form.receiptOrder)}>Print</Button>
            </span>
          </Field>
        </div>
        <Citation className="mt-2">
          A reference is for one payment only and carries a check character, so a mistyped one is refused
          before anything is looked up. The order is marked paid through the order-processing service, never
          by this screen.
        </Citation>
      </Panel>

      <Panel title="Waiting to be paid" bodyClass="p-0">
        {!awaiting ? <Spinner /> : (
          <Grid
            columns={[
              { key: 'reference', header: 'Reference', render: (r) => <span className="font-mono text-[12px]">{r.reference ?? 'not issued yet'}</span> },
              { key: 'orderNumber', header: 'Order', render: (r) => r.orderNumber ?? '-' },
              { key: 'customerName', header: 'Customer', render: (r) => r.customerName ?? '-' },
              { key: 'method', header: 'Method' },
              { key: 'amount', header: 'Amount', align: 'right', render: (r) => `${r.amount} ${r.currency ?? ''}` },
            ]}
            rows={awaiting}
            rowKey={(r) => r.transactionId}
            empty="No order is waiting for a cash payment."
          />
        )}
      </Panel>

      <Panel title="Shifts" bodyClass="p-0">
        <Grid
          dense
          columns={[
            { key: 'staffName', header: 'Staff', render: (sh) => sh.staffName ?? sh.staffId },
            { key: 'outletId', header: 'Outlet', render: (sh) => outlets.find((o) => Number(o.id) === Number(sh.outletId))?.name ?? sh.outletId },
            { key: 'openedOnUtc', header: 'Opened', render: (sh) => (sh.openedOnUtc ? new Date(sh.openedOnUtc).toLocaleString('en-GB') : '-') },
            { key: 'expectedCash', header: 'Expected', align: 'right' },
            { key: 'countedCash', header: 'Counted', align: 'right', render: (sh) => (sh.countedCash === null ? '-' : sh.countedCash) },
            {
              key: 'difference',
              header: 'Difference',
              align: 'right',
              render: (sh) => (sh.difference === null
                ? '-'
                : <Badge tone={Number(sh.difference) === 0 ? 'green' : 'amber'}>{sh.difference}</Badge>),
            },
            {
              key: 'status',
              header: 'Status',
              render: (sh) => <Badge tone={sh.status === 'Open' ? 'blue' : 'slate'}>{sh.status}</Badge>,
            },
            {
              key: 'actions',
              header: '',
              render: (sh) => (sh.status === 'Open' ? (
                <span className="flex items-center gap-2">
                  <Input
                    className="!w-24"
                    value={counted[sh.id] ?? ''}
                    onChange={(e) => setCounted({ ...counted, [sh.id]: e.target.value })}
                    placeholder="counted"
                  />
                  <Button onClick={() => closeShift(sh)}>Close</Button>
                </span>
              ) : null),
            },
          ]}
          rows={shifts}
          rowKey={(sh) => sh.id}
          empty="No shift has been opened yet."
        />
      </Panel>

      <Panel title="Receipts" bodyClass="p-0">
        <Grid
          dense
          columns={[
            { key: 'reference', header: 'Reference', render: (r) => <span className="font-mono text-[12px]">{r.reference}</span> },
            { key: 'orderNumber', header: 'Order' },
            { key: 'amount', header: 'Amount', align: 'right', render: (r) => `${r.amount} ${r.currency ?? ''}` },
            { key: 'staffName', header: 'Taken by', render: (r) => r.staffName ?? r.staffId },
            { key: 'printedOnUtc', header: 'Printed', render: (r) => (r.printedOnUtc ? new Date(r.printedOnUtc).toLocaleString('en-GB') : '-') },
          ]}
          rows={receipts}
          rowKey={(r) => r.id}
          empty="No receipt yet."
        />
      </Panel>
    </AdminPage>
  );
}

/* ======================================================= PRD-PAY-014 reconciliation ==== */

export function AdminReconciliation() {
  const [view, setView] = useState(null);
  const [files, setFiles] = useState([]);
  const [lines, setLines] = useState([{ reference: '', amount: '' }]);
  const [notes, setNotes] = useState({});
  const [filter, setFilter] = useState({ class: '', open: false });
  const [notice, setNotice] = useState(null);
  const [denied, setDenied] = useState(null);

  const load = useCallback(() => {
    const query = new URLSearchParams();
    if (filter.class) query.set('class', filter.class);
    if (filter.open) query.set('open', 'true');
    api.get(`/payments/admin/reconciliation?${query.toString()}`)
      .then((d) => { setView(d); setDenied(null); })
      .catch((err) => setDenied(err.message ?? 'Access denied'));
    api.get('/payments/admin/reconciliation/daily-files').then(setFiles).catch(() => setFiles([]));
  }, [filter]);
  useEffect(load, [load]);

  const run = async (source) => {
    const body = source === 'api'
      ? { provider: 'Bank.Statements' }
      : {
        provider: 'Bank.Statements',
        lines: lines
          .filter((l) => l.reference && l.amount)
          .map((l) => ({ reference: l.reference, amount: Number(l.amount) })),
      };
    const res = await api.post('/payments/admin/reconciliation/run', body);
    if (res.ok !== true) {
      setNotice({ tone: 'warning', text: res.message ?? 'The run did not finish.' });
      return;
    }
    setNotice({
      tone: res.exceptions > 0 ? 'warning' : 'success',
      text: `${res.lines.length} statement line(s) read, ${res.exceptions} exception(s) to work through.`,
    });
    setLines([{ reference: '', amount: '' }]);
    load();
  };

  const resolve = async (line) => {
    const note = notes[line.id] ?? '';
    const res = await api.post(`/payments/admin/reconciliation/lines/${line.id}/resolve`, { note });
    setNotice(res.ok === true
      ? { tone: 'success', text: 'The exception is resolved and the note is on the audit trail.' }
      : { tone: 'warning', text: res.message ?? 'The exception was not resolved.' });
    load();
  };

  const dailyFile = async () => {
    const res = await api.post('/payments/admin/reconciliation/daily-file', {});
    setNotice(res.ok === true
      ? {
        tone: 'success',
        text: `The daily file for ${res.statementDate} holds ${res.lines} line(s) in ${res.format}${res.formatNotStatedInSource ? ' (no format is set for this client, so csv was used)' : ''}.`,
      }
      : { tone: 'warning', text: res.message ?? 'The file was not generated.' });
    load();
  };

  if (denied) {
    return (
      <AdminPage title="Reconciliation" breadcrumb={salesCrumb({ label: 'Reconciliation' })}>
        <Alert tone="error" title="Access denied">{denied}</Alert>
      </AdminPage>
    );
  }

  return (
    <AdminPage
      title="Reconciliation"
      breadcrumb={salesCrumb({ label: 'Reconciliation' })}
      intro="The shop's payments against the provider's statement: what matched, what did not, and the daily file for the finance system."
      actions={<Button variant="primary" onClick={dailyFile}>Generate the daily file</Button>}
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="Read a statement" subtitle="From the provider's feed, or the file finance was sent.">
        <div className="space-y-2">
          {lines.map((line, index) => (
            <div key={index} className="grid gap-3 md:grid-cols-3">
              <Field label={index === 0 ? 'Payment reference' : ''}>
                <Input
                  value={line.reference}
                  onChange={(e) => setLines(lines.map((l, i) => (i === index ? { ...l, reference: e.target.value.toUpperCase() } : l)))}
                  placeholder="BT-XXXXXXXXXX"
                />
              </Field>
              <Field label={index === 0 ? 'Amount' : ''}>
                <Input
                  value={line.amount}
                  onChange={(e) => setLines(lines.map((l, i) => (i === index ? { ...l, amount: e.target.value } : l)))}
                  placeholder="0.00"
                />
              </Field>
              {index === lines.length - 1 && (
                <div className="flex items-end">
                  <Button onClick={() => setLines([...lines, { reference: '', amount: '' }])}>Another line</Button>
                </div>
              )}
            </div>
          ))}
        </div>
        <div className="mt-3 flex gap-2">
          <Button variant="primary" onClick={() => run('upload')}>Match these lines</Button>
          <Button onClick={() => run('api')}>Fetch from the provider</Button>
        </div>
        <Citation className="mt-2">
          A line is matched only when its reference and its amount both match a payment of this shop.
          Everything else is an exception, and the order is not marked paid.
        </Citation>
      </Panel>

      <Panel title="Runs" bodyClass="p-0">
        {!view ? <Spinner /> : (
          <Grid
            dense
            columns={[
              { key: 'statementDate', header: 'Statement date' },
              { key: 'provider', header: 'Provider' },
              { key: 'source', header: 'Source' },
              { key: 'lines', header: 'Lines', align: 'right' },
              { key: 'createdOnUtc', header: 'Read', render: (r) => (r.createdOnUtc ? new Date(r.createdOnUtc).toLocaleString('en-GB') : '-') },
            ]}
            rows={view.runs}
            rowKey={(r) => r.id}
            empty="No statement has been read yet."
          />
        )}
      </Panel>

      <Panel
        title="Lines"
        subtitle={view ? `${view.open} exception(s) still open` : undefined}
        bodyClass="p-0"
      >
        <div className="p-3 flex flex-wrap items-end gap-3 border-b border-nop-border">
          <Field label="Class">
            <Select value={filter.class} onChange={(e) => setFilter({ ...filter, class: e.target.value })}>
              <option value="">All</option>
              {(view?.classes ?? []).map((c) => <option key={c} value={c}>{c}</option>)}
            </Select>
          </Field>
          <Checkbox
            label="Only the exceptions still open"
            checked={filter.open}
            onChange={(e) => setFilter({ ...filter, open: e.target.checked })}
          />
        </div>
        {!view ? <Spinner /> : (
          <Grid
            columns={[
              { key: 'providerReference', header: 'Reference', render: (l) => <span className="font-mono text-[12px]">{l.providerReference ?? '-'}</span> },
              { key: 'orderNumber', header: 'Order', render: (l) => l.orderNumber ?? '-' },
              { key: 'amount', header: 'Amount', align: 'right' },
              {
                key: 'class',
                header: 'Class',
                render: (l) => <Badge tone={l.class === 'Matched' ? 'green' : l.class === 'Timing difference' ? 'blue' : 'amber'}>{l.class}</Badge>,
              },
              { key: 'reason', header: 'Why', render: (l) => l.reason ?? '-' },
              {
                key: 'resolution',
                header: 'Resolution',
                render: (l) => {
                  if (l.class === 'Matched') return <span className="text-nop-muted">-</span>;
                  if (l.resolvedBy) {
                    return (
                      <span className="text-[12px]">
                        {l.resolutionNote}
                        <span className="block text-nop-muted">{l.resolvedBy}</span>
                      </span>
                    );
                  }
                  return (
                    <span className="flex items-center gap-2">
                      <Input
                        className="!w-56"
                        value={notes[l.id] ?? ''}
                        onChange={(e) => setNotes({ ...notes, [l.id]: e.target.value })}
                        placeholder="what you found"
                      />
                      <Button onClick={() => resolve(l)}>Resolve</Button>
                    </span>
                  );
                },
              },
            ]}
            rows={view.lines}
            rowKey={(l) => l.id}
            empty="No line yet."
          />
        )}
      </Panel>

      <Panel title="Daily files" bodyClass="p-0">
        <Grid
          dense
          columns={[
            { key: 'statementDate', header: 'Date' },
            { key: 'format', header: 'Format' },
            { key: 'lines', header: 'Lines', align: 'right' },
            { key: 'sizeBytes', header: 'Size', align: 'right', render: (f) => `${f.sizeBytes} bytes` },
            { key: 'generatedBy', header: 'Generated by' },
            { key: 'downloadThrough', header: 'Download rules' },
          ]}
          rows={files}
          rowKey={(f) => f.id}
          empty="No daily file has been generated yet."
        />
      </Panel>
    </AdminPage>
  );
}

/* ========================================================= PRD-PAY-015 fee schedules === */

const EMPTY_FEE = {
  scope: 'method', methodSystemName: '', basis: 'fixed', value: '', locationType: '', serviceLevel: '', effectiveFromUtc: '',
};

export function AdminFeeSchedules() {
  const [data, setData] = useState(null);
  const [methods, setMethods] = useState([]);
  const [form, setForm] = useState(EMPTY_FEE);
  const [notice, setNotice] = useState(null);
  const [denied, setDenied] = useState(null);

  const load = useCallback(() => {
    api.get('/payments/admin/fee-schedules')
      .then((d) => { setData(d); setDenied(null); })
      .catch((err) => setDenied(err.message ?? 'Access denied'));
    // the methods a fee can be written against: what this shop offers
    api.get('/payments/methods')
      .then((d) => setMethods([...(d.available ?? []), ...(d.excluded ?? [])]))
      .catch(() => setMethods([]));
  }, []);
  useEffect(load, [load]);

  const save = async () => {
    const res = await api.post('/payments/admin/fee-schedules', {
      ...form,
      value: Number(form.value),
      locationType: form.locationType || null,
      serviceLevel: form.serviceLevel || null,
      effectiveFromUtc: form.effectiveFromUtc || null,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'error', text: res.message ?? 'The schedule was not saved.' }); return; }
    setNotice({
      tone: 'success',
      text: `Version ${res.version} saved. An order keeps the version in force when it was placed.`,
    });
    setForm(EMPTY_FEE);
    load();
  };

  if (denied) {
    return (
      <AdminPage title="Fee schedules" breadcrumb={crumb({ label: 'Fee schedules' })}>
        <Alert tone="error" title="Access denied">{denied}</Alert>
      </AdminPage>
    );
  }

  return (
    <AdminPage
      title="Fee schedules"
      breadcrumb={crumb({ label: 'Fee schedules' })}
      intro="The fee a payment method carries, in versions with effective dates, so a past order keeps the fee that applied when it was placed."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="Versions" bodyClass="p-0">
        {!data ? <Spinner /> : (
          <Grid
            columns={[
              { key: 'scope', header: 'Scope' },
              { key: 'methodSystemName', header: 'Method', render: (r) => r.methodSystemName ?? 'every method' },
              { key: 'basis', header: 'Basis', render: (r) => (r.basis === '%' ? 'percentage' : 'fixed') },
              { key: 'value', header: 'Value', align: 'right' },
              { key: 'locationType', header: 'Location', render: (r) => r.locationType ?? 'any' },
              { key: 'serviceLevel', header: 'Service level', render: (r) => r.serviceLevel ?? 'any' },
              { key: 'version', header: 'Version', align: 'right' },
              {
                key: 'effectiveFromUtc',
                header: 'Effective from',
                render: (r) => {
                  const when = new Date(r.effectiveFromUtc);
                  const future = when.getTime() > Date.now();
                  return (
                    <span>
                      {when.toLocaleString('en-GB')}
                      {future && <Badge tone="blue" className="ml-2">not yet</Badge>}
                    </span>
                  );
                },
              },
            ]}
            rows={data.schedules}
            rowKey={(r) => r.id}
            empty="No fee schedule yet. Without one, a method carries the fee the configuration pack states."
          />
        )}
      </Panel>

      <Panel title="Add a version">
        {!data ? <Spinner /> : (
          <>
            <div className="grid gap-3 md:grid-cols-4">
              <Field label="Scope" required>
                <Select value={form.scope} onChange={(e) => setForm({ ...form, scope: e.target.value })}>
                  {data.scopes.map((s) => <option key={s} value={s}>{s}</option>)}
                </Select>
              </Field>
              <Field label="Payment method" required>
                <Select value={form.methodSystemName} onChange={(e) => setForm({ ...form, methodSystemName: e.target.value })}>
                  <option value="">Choose a method</option>
                  {methods.map((m) => <option key={m.systemName} value={m.systemName}>{m.name}</option>)}
                </Select>
              </Field>
              <Field label="Basis" required>
                <Select value={form.basis} onChange={(e) => setForm({ ...form, basis: e.target.value })}>
                  {data.bases.map((b) => <option key={b} value={b}>{b === '%' ? 'percentage of the order' : 'fixed amount'}</option>)}
                </Select>
              </Field>
              <Field label="Value" required>
                <Input value={form.value} onChange={(e) => setForm({ ...form, value: e.target.value })} placeholder="0.00" />
              </Field>
              <Field label="Location type" hint="rural or urban, from the coverage areas">
                <Select value={form.locationType} onChange={(e) => setForm({ ...form, locationType: e.target.value })}>
                  <option value="">any</option>
                  <option value="rural">rural</option>
                  <option value="urban">urban</option>
                </Select>
              </Field>
              <Field label="Service level" hint="for example express or standard">
                <Input value={form.serviceLevel} onChange={(e) => setForm({ ...form, serviceLevel: e.target.value })} placeholder="any" />
              </Field>
              <Field label="Effective from" hint="leave empty for now">
                <Input type="datetime-local" value={form.effectiveFromUtc} onChange={(e) => setForm({ ...form, effectiveFromUtc: e.target.value })} />
              </Field>
              <div className="flex items-end">
                <Button variant="primary" disabled={!form.methodSystemName || form.value === ''} onClick={save}>
                  Save version
                </Button>
              </div>
            </div>
            <Citation className="mt-2">
              The fee is shown at the payment step and added to the order total; whether it is taxed follows the
              native setting {data.taxabilityKey}, which is {data.feeTaxable ? 'on' : 'off'} for this shop. The fee
              charged is stored per order line with its version, so a partial refund can reduce it in proportion.
            </Citation>
          </>
        )}
      </Panel>
    </AdminPage>
  );
}

/* ==================================================== PRD-PAY-016 refund approvals ===== */

export function AdminRefundApprovals() {
  const [queue, setQueue] = useState(null);
  const [refunds, setRefunds] = useState([]);
  const [reasons, setReasons] = useState({});
  const [notice, setNotice] = useState(null);
  const [denied, setDenied] = useState(null);

  const load = useCallback(() => {
    api.get('/payments/refunds/approval-queue')
      .then((d) => { setQueue(d); setDenied(null); })
      .catch((err) => setDenied(err.message ?? 'Access denied'));
    api.get('/payments/refunds').then(setRefunds).catch(() => setRefunds([]));
  }, []);
  useEffect(load, [load]);

  const decide = async (refund, decision) => {
    const res = await api.post(`/payments/refunds/${refund.id}/${decision}`, { reason: reasons[refund.id] ?? null });
    if (res.ok !== true) {
      setNotice({ tone: 'error', text: res.message ?? 'The refund was not decided.' });
      load();
      return;
    }
    setNotice({
      tone: 'success',
      text: decision === 'approve'
        ? `Refund ${refund.id} is approved and goes to the provider.`
        : `Refund ${refund.id} was refused.`,
    });
    load();
  };

  if (denied) {
    return (
      <AdminPage title="Refund approvals" breadcrumb={salesCrumb({ label: 'Refund approvals' })}>
        <Alert tone="error" title="Access denied">{denied}</Alert>
      </AdminPage>
    );
  }

  return (
    <AdminPage
      title="Refund approvals"
      breadcrumb={salesCrumb({ label: 'Refund approvals' })}
      intro="Refunds above the threshold wait here for a second person. Whoever asked for a refund cannot approve it."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="Waiting for approval" bodyClass="p-0">
        {!queue ? <Spinner /> : (
          <>
            <Grid
              columns={[
                { key: 'id', header: 'Refund' },
                { key: 'orderNumber', header: 'Order', render: (r) => r.orderNumber ?? r.checkoutSessionId ?? '-' },
                { key: 'amount', header: 'Amount', align: 'right', render: (r) => `${r.amount} ${r.currency ?? ''}` },
                { key: 'reason', header: 'Reason', render: (r) => r.reason ?? '-' },
                { key: 'requestedBy', header: 'Asked by' },
                { key: 'sourceType', header: 'Source', render: (r) => `${r.sourceType}${r.sourceId ? ` · ${r.sourceId}` : ''}` },
                {
                  key: 'actions',
                  header: '',
                  render: (r) => (
                    <span className="flex items-center gap-2">
                      <Input
                        className="!w-40"
                        value={reasons[r.id] ?? ''}
                        onChange={(e) => setReasons({ ...reasons, [r.id]: e.target.value })}
                        placeholder="note"
                      />
                      <Button variant="primary" onClick={() => decide(r, 'approve')}>Approve</Button>
                      <Button onClick={() => decide(r, 'reject')}>Refuse</Button>
                    </span>
                  ),
                },
              ]}
              rows={queue.queue}
              rowKey={(r) => r.id}
              empty="No refund is waiting for approval."
            />
            <Citation className="m-3">
              {queue.thresholdNotStatedInSource
                ? 'No approval threshold is set for this client, so every refund goes straight through. The threshold is a client value the configuration pack carries.'
                : `Refunds above ${queue.threshold} wait for a second person.`}
            </Citation>
          </>
        )}
      </Panel>

      <Panel title="All refunds" bodyClass="p-0">
        <Grid
          dense
          columns={[
            { key: 'id', header: 'Refund' },
            { key: 'orderNumber', header: 'Order', render: (r) => r.orderNumber ?? r.checkoutSessionId ?? '-' },
            { key: 'amount', header: 'Amount', align: 'right' },
            {
              key: 'status',
              header: 'Status',
              render: (r) => (
                <Badge tone={r.status === 'Completed' ? 'green' : r.status === 'Failed' ? 'red' : r.status === 'AwaitingApproval' ? 'amber' : 'blue'}>
                  {r.status}
                </Badge>
              ),
            },
            { key: 'providerReference', header: 'Provider reference', render: (r) => <span className="font-mono text-[12px]">{r.providerReference ?? '-'}</span> },
            { key: 'expectedCompletionDays', header: 'Expected', render: (r) => (r.expectedCompletionDays ? `${r.expectedCompletionDays} day(s)` : 'not stated') },
            { key: 'approvedBy', header: 'Approved by', render: (r) => r.approvedBy ?? '-' },
          ]}
          rows={refunds}
          rowKey={(r) => r.id}
          empty="No refund yet."
        />
      </Panel>
    </AdminPage>
  );
}

/* ========================================================== PRD-PAY-017 chargebacks ==== */

export function AdminChargebacks() {
  const [view, setView] = useState(null);
  const [notes, setNotes] = useState({});
  const [notice, setNotice] = useState(null);
  const [denied, setDenied] = useState(null);

  const load = useCallback(() => {
    api.get('/payments/admin/chargebacks')
      .then((d) => { setView(d); setDenied(null); })
      .catch((err) => setDenied(err.message ?? 'Access denied'));
  }, []);
  useEffect(load, [load]);

  const outcome = async (row, decision) => {
    const res = await api.post(`/payments/admin/chargebacks/${row.id}/outcome`, {
      outcome: decision, note: notes[row.id] ?? null,
    });
    setNotice(res.ok === true
      ? {
        tone: decision === 'lost' ? 'warning' : 'success',
        text: decision === 'lost'
          ? `Case ${row.reference} is lost: the payment is reversed and the order refunded by ${row.amount}.`
          : `Case ${row.reference} is won: no payment status changes.`,
      }
      : { tone: 'error', text: res.message ?? 'The outcome was not recorded.' });
    load();
  };

  const remind = async () => {
    const res = await api.post('/payments/admin/chargebacks/remind', {});
    setNotice({
      tone: 'info',
      text: res.leadTimeNotStatedInSource
        ? 'No lead time is set for this client, so no deadline notice goes out. The lead time is a client value the configuration pack carries.'
        : `${res.notified.length} case(s) inside the ${res.leadTimeDays}-day lead time were notified.`,
    });
    load();
  };

  if (denied) {
    return (
      <AdminPage title="Chargebacks" breadcrumb={salesCrumb({ label: 'Chargebacks' })}>
        <Alert tone="error" title="Access denied">{denied}</Alert>
      </AdminPage>
    );
  }

  return (
    <AdminPage
      title="Chargebacks"
      breadcrumb={salesCrumb({ label: 'Chargebacks' })}
      intro="Card payments a shopper disputed with their bank, with the deadline to answer and what happened in the end."
      actions={<Button onClick={remind}>Check the deadlines</Button>}
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="Cases" bodyClass="p-0">
        {!view ? <Spinner /> : (
          <Grid
            columns={[
              { key: 'reference', header: 'Case', render: (c) => <span className="font-mono text-[12px]">{c.reference}</span> },
              { key: 'orderNumber', header: 'Order', render: (c) => c.orderNumber ?? '-' },
              { key: 'methodSystemName', header: 'Method' },
              { key: 'reason', header: 'Reason the bank gave' },
              { key: 'amount', header: 'Amount', align: 'right', render: (c) => `${c.amount} ${c.currency ?? ''}` },
              {
                key: 'responseDeadlineUtc',
                header: 'Answer by',
                render: (c) => (c.responseDeadlineUtc ? new Date(c.responseDeadlineUtc).toLocaleDateString('en-GB') : '-'),
              },
              {
                key: 'status',
                header: 'Status',
                render: (c) => <Badge tone={c.status === 'Open' ? 'amber' : c.status === 'Won' ? 'green' : 'red'}>{c.status}</Badge>,
              },
              {
                key: 'actions',
                header: '',
                render: (c) => (c.status === 'Open' ? (
                  <span className="flex items-center gap-2">
                    <Input
                      className="!w-40"
                      value={notes[c.id] ?? ''}
                      onChange={(e) => setNotes({ ...notes, [c.id]: e.target.value })}
                      placeholder="what happened"
                    />
                    <Button onClick={() => outcome(c, 'won')}>Won</Button>
                    <Button onClick={() => outcome(c, 'lost')}>Lost</Button>
                  </span>
                ) : <span className="text-[12px] text-nop-muted">{c.outcomeNote ?? ''}</span>),
              },
            ]}
            rows={view.cases}
            rowKey={(c) => c.id}
            empty="No chargeback has been recorded."
          />
        )}
      </Panel>

      <Panel title="How a case ends">
        <Citation>
          A case that is lost reverses the payment and refunds the order by the chargeback amount, through the
          order-processing service. A case that is won changes no payment status: it is closed, and both outcomes
          are on the audit trail.
        </Citation>
      </Panel>
    </AdminPage>
  );
}

/* ==================================================== PRD-PAY-018 risk rules =========== */

const EMPTY_RISK = {
  name: '', type: 'velocity', action: 'Flag', threshold: '', windowMinutes: '', holdOrder: false,
};

export function AdminRiskRules() {
  const [view, setView] = useState(null);
  const [form, setForm] = useState(EMPTY_RISK);
  const [notes, setNotes] = useState({});
  const [notice, setNotice] = useState(null);
  const [denied, setDenied] = useState(null);

  const load = useCallback(() => {
    api.get('/payments/admin/risk')
      .then((d) => { setView(d); setDenied(null); })
      .catch((err) => setDenied(err.message ?? 'Access denied'));
  }, []);
  useEffect(load, [load]);

  const save = async () => {
    const res = await api.post('/payments/admin/risk/rules', {
      ...form,
      threshold: form.threshold === '' ? null : Number(form.threshold),
      windowMinutes: form.windowMinutes === '' ? null : Number(form.windowMinutes),
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'error', text: res.message ?? 'The rule was not saved.' }); return; }
    setNotice({
      tone: 'success',
      text: `${res.rule.name} is version ${res.version}${res.previousVersionKept ? '; the previous version is kept so it can be restored' : ''}.`,
    });
    setForm(EMPTY_RISK);
    load();
  };

  const toggle = async (rule) => {
    await api.post(`/payments/admin/risk/rules/${rule.id}/active`, { isActive: rule.isActive !== true });
    load();
  };

  const review = async (flag, decision) => {
    await api.post(`/payments/admin/risk/flags/${flag.id}/review`, { decision, note: notes[flag.id] ?? null });
    setNotice({ tone: 'success', text: `The flag on ${flag.subjectId} is ${decision === 'confirmed' ? 'confirmed' : 'cleared'}.` });
    load();
  };

  if (denied) {
    return (
      <AdminPage title="Risk rules and review queue" breadcrumb={crumb({ label: 'Risk rules' })}>
        <Alert tone="error" title="Access denied">{denied}</Alert>
      </AdminPage>
    );
  }

  return (
    <AdminPage
      title="Risk rules and review queue"
      breadcrumb={crumb({ label: 'Risk rules' })}
      intro="Checks that flag what looks wrong - many payments in a short time, many accounts on one device, a high fraud score - and the queue of what they flagged."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="Rules" bodyClass="p-0">
        {!view ? <Spinner /> : (
          <Grid
            columns={[
              { key: 'name', header: 'Rule' },
              { key: 'type', header: 'Type' },
              {
                key: 'action',
                header: 'Action',
                render: (r) => (
                  <span>
                    <Badge tone={r.action === 'Block' ? 'red' : 'amber'}>{r.action}</Badge>
                    {r.holdOrder && <Badge tone="blue" className="ml-2">and hold the order</Badge>}
                  </span>
                ),
              },
              { key: 'threshold', header: 'Threshold', align: 'right', render: (r) => (r.threshold ?? '-') },
              { key: 'windowMinutes', header: 'Window', render: (r) => (r.windowMinutes ? `${r.windowMinutes} min` : '-') },
              { key: 'version', header: 'Version', align: 'right' },
              {
                key: 'isActive',
                header: 'Active',
                render: (r) => <Badge tone={r.isActive ? 'green' : 'slate'}>{r.isActive ? 'Active' : 'Off'}</Badge>,
              },
              {
                key: 'actions',
                header: '',
                render: (r) => <Button onClick={() => toggle(r)}>{r.isActive ? 'Switch off' : 'Switch on'}</Button>,
              },
            ]}
            rows={view.rules}
            rowKey={(r) => r.id}
            empty="No risk rule yet."
          />
        )}
      </Panel>

      <Panel title="Add a rule">
        {!view ? <Spinner /> : (
          <>
            <div className="grid gap-3 md:grid-cols-5">
              <Field label="Name" required>
                <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="More than three attempts in ten minutes" />
              </Field>
              <Field label="Type" required>
                <Select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
                  {view.types.map((t) => <option key={t} value={t}>{t}</option>)}
                </Select>
              </Field>
              <Field label="Action" required>
                <Select value={form.action} onChange={(e) => setForm({ ...form, action: e.target.value })}>
                  {view.actions.map((a) => <option key={a} value={a}>{a}</option>)}
                </Select>
              </Field>
              <Field label="Threshold" required hint={form.type === 'model score' ? 'a score between 0 and 1' : 'how many'}>
                <Input value={form.threshold} onChange={(e) => setForm({ ...form, threshold: e.target.value })} />
              </Field>
              <Field label="Window" hint="minutes, for a velocity rule">
                <Input value={form.windowMinutes} onChange={(e) => setForm({ ...form, windowMinutes: e.target.value })} />
              </Field>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-4">
              <Checkbox
                label="Also hold the order for review"
                hint="only a rule that flags may ask for a hold"
                checked={form.holdOrder}
                disabled={form.action !== 'Flag'}
                onChange={(e) => setForm({ ...form, holdOrder: e.target.checked })}
              />
              <Button variant="primary" disabled={!form.name || form.threshold === ''} onClick={save}>Save rule</Button>
            </div>
            <Citation className="mt-2">
              A rule that blocks is evaluated before payment and stops the checkout; a rule that flags lets it
              through and leaves a flag on the order. {view.controlledConfiguration.label}: once the controlled
              configuration flow exists, a change will be approved before it applies - until then it applies when
              saved, the previous version is kept, and every change is audited. The block list itself belongs to
              {' '}{view.listOwner}. The fraud-scoring service is {view.scoringService}.
            </Citation>
          </>
        )}
      </Panel>

      <Panel title="Review queue" bodyClass="p-0">
        {!view ? <Spinner /> : (
          <Grid
            columns={[
              { key: 'ruleName', header: 'Rule' },
              { key: 'subjectType', header: 'Subject' },
              { key: 'subjectId', header: 'Which', render: (f) => <span className="font-mono text-[12px]">{f.subjectId}</span> },
              { key: 'score', header: 'Score', align: 'right', render: (f) => (f.score ?? '-') },
              { key: 'modelVersion', header: 'Model', render: (f) => f.modelVersion ?? '-' },
              { key: 'reasons', header: 'Reasons', render: (f) => ((f.reasons ?? []).length ? f.reasons.join(', ') : '-') },
              {
                key: 'status',
                header: 'Status',
                render: (f) => <Badge tone={f.status === 'Open' ? 'amber' : f.status === 'Confirmed' ? 'red' : 'green'}>{f.status}</Badge>,
              },
              {
                key: 'actions',
                header: '',
                render: (f) => (f.status === 'Open' ? (
                  <span className="flex items-center gap-2">
                    <Input
                      className="!w-40"
                      value={notes[f.id] ?? ''}
                      onChange={(e) => setNotes({ ...notes, [f.id]: e.target.value })}
                      placeholder="note"
                    />
                    <Button onClick={() => review(f, 'cleared')}>Clear</Button>
                    <Button onClick={() => review(f, 'confirmed')}>Confirm</Button>
                  </span>
                ) : <span className="text-[12px] text-nop-muted">{f.reviewNote ?? ''}</span>),
              },
            ]}
            rows={view.flags}
            rowKey={(f) => f.id}
            empty="Nothing has been flagged."
          />
        )}
      </Panel>
    </AdminPage>
  );
}

/* ================================================= PRD-PAY-019 the operations console == */

export function AdminPaymentsConsole() {
  const [view, setView] = useState(null);
  const [exceptions, setExceptions] = useState(null);
  const [interventions, setInterventions] = useState([]);
  const [filter, setFilter] = useState({
    from: '', to: '', method: '', status: '', orderNumber: '', providerRef: '',
  });
  const [action, setAction] = useState({ action: 'requery-status', reason: '', evidence: '' });
  const [selected, setSelected] = useState(null);
  const [notice, setNotice] = useState(null);
  const [denied, setDenied] = useState(null);

  const load = useCallback(() => {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(filter)) if (value) query.set(key, value);
    api.get(`/payments/admin/console?${query.toString()}`)
      .then((d) => { setView(d); setDenied(null); })
      .catch((err) => setDenied(err.message ?? 'Access denied'));
    api.get('/payments/admin/console/exceptions').then(setExceptions).catch(() => {});
    api.get('/payments/admin/console/interventions').then(setInterventions).catch(() => setInterventions([]));
  }, [filter]);
  useEffect(load, [load]);

  const act = async () => {
    const res = await api.post('/payments/admin/console/action', {
      action: action.action,
      transactionId: selected?.id ?? null,
      orderNumber: selected?.orderNumbers?.[0] ?? null,
      reason: action.reason,
      evidence: action.evidence || null,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({
        tone: 'warning',
        text: res.reasonRequired
          ? 'A reason is needed for a manual payment action.'
          : res.evidenceRequired
            ? 'Record what the payment was evidenced by.'
            : res.message ?? 'The action was not taken.',
      });
      return;
    }
    setNotice({
      tone: 'success',
      text: `${action.action} done${res.through ? ` through ${res.through}` : ''}; the intervention is on the audit trail.`,
    });
    setAction({ ...action, reason: '', evidence: '' });
    load();
  };

  if (denied) {
    return (
      <AdminPage title="Payments console" breadcrumb={salesCrumb({ label: 'Payments console' })}>
        <Alert tone="error" title="Access denied">{denied}</Alert>
      </AdminPage>
    );
  }

  return (
    <AdminPage
      title="Payments console"
      breadcrumb={salesCrumb({ label: 'Payments console' })}
      intro="Every payment, the ones that need looking at, and the manual steps finance takes - each with a reason and on the audit trail."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="Payments" bodyClass="p-0">
        <div className="p-3 grid gap-3 md:grid-cols-6 border-b border-nop-border">
          <Field label="From"><Input type="date" value={filter.from} onChange={(e) => setFilter({ ...filter, from: e.target.value })} /></Field>
          <Field label="To"><Input type="date" value={filter.to} onChange={(e) => setFilter({ ...filter, to: e.target.value })} /></Field>
          <Field label="Method">
            <Select value={filter.method} onChange={(e) => setFilter({ ...filter, method: e.target.value })}>
              <option value="">All</option>
              {(view?.methods ?? []).map((m) => <option key={m} value={m}>{m}</option>)}
            </Select>
          </Field>
          <Field label="Status">
            <Select value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value })}>
              <option value="">All</option>
              {(view?.statuses ?? []).map((s) => <option key={s} value={s}>{s}</option>)}
            </Select>
          </Field>
          <Field label="Order"><Input value={filter.orderNumber} onChange={(e) => setFilter({ ...filter, orderNumber: e.target.value })} /></Field>
          <Field label="Provider reference"><Input value={filter.providerRef} onChange={(e) => setFilter({ ...filter, providerRef: e.target.value })} /></Field>
        </div>
        {!view ? <Spinner /> : (
          <Grid
            columns={[
              { key: 'createdOnUtc', header: 'When', render: (t) => (t.createdOnUtc ? new Date(t.createdOnUtc).toLocaleString('en-GB') : '-') },
              { key: 'methodSystemName', header: 'Method' },
              { key: 'amount', header: 'Amount', align: 'right', render: (t) => `${t.amount} ${t.currency ?? ''}` },
              {
                key: 'status',
                header: 'Status',
                render: (t) => (
                  <Badge tone={t.status === 'Successful' ? 'green' : t.status === 'Failed' ? 'red' : t.status === 'Pending' ? 'amber' : 'slate'}>
                    {t.status}
                  </Badge>
                ),
              },
              { key: 'orderNumbers', header: 'Order', render: (t) => (t.orderNumbers.length ? t.orderNumbers.join(', ') : '-') },
              { key: 'providerRef', header: 'Provider reference', render: (t) => <span className="font-mono text-[12px]">{t.providerRef ?? '-'}</span> },
              { key: 'attemptNo', header: 'Attempt', align: 'right' },
              {
                key: 'select',
                header: '',
                render: (t) => (
                  <Button onClick={() => setSelected(t)} variant={selected?.id === t.id ? 'primary' : 'default'}>
                    {selected?.id === t.id ? 'Selected' : 'Step in'}
                  </Button>
                ),
              },
            ]}
            rows={view.transactions}
            rowKey={(t) => t.id}
            empty="No payment matches those filters."
          />
        )}
      </Panel>

      {selected && (
        <Panel title={`Step in on payment ${selected.id}`} subtitle={selected.orderNumbers.join(', ') || 'no order'}>
          <div className="grid gap-3 md:grid-cols-4">
            <Field label="Action" required>
              <Select value={action.action} onChange={(e) => setAction({ ...action, action: e.target.value })}>
                {(view?.manualActions ?? []).map((a) => <option key={a.action} value={a.action}>{a.action}</option>)}
              </Select>
            </Field>
            <Field label="Reason" required hint="a manual payment action is never anonymous">
              <Input value={action.reason} onChange={(e) => setAction({ ...action, reason: e.target.value })} />
            </Field>
            <Field label="Evidence" hint="needed to mark a payment paid by hand">
              <Input value={action.evidence} onChange={(e) => setAction({ ...action, evidence: e.target.value })} placeholder="a reference, a receipt or a statement line" />
            </Field>
            <div className="flex items-end gap-2">
              <Button variant="primary" disabled={!action.reason} onClick={act}>Take the action</Button>
              <Button onClick={() => setSelected(null)}>Cancel</Button>
            </div>
          </div>
          <Citation className="mt-2">
            {(view?.manualActions ?? []).find((a) => a.action === action.action)?.note}
            {' '}
            The order&apos;s payment status is changed only by the order-processing service, never by this screen.
          </Citation>
        </Panel>
      )}

      <Panel title="Needs looking at" subtitle={exceptions ? `${exceptions.total} in all` : undefined} bodyClass="p-0">
        {!exceptions ? <Spinner /> : (
          <Grid
            dense
            columns={[
              { key: 'kind', header: 'What' },
              { key: 'reference', header: 'Reference', render: (e) => <span className="font-mono text-[12px]">{e.providerRef ?? e.reference ?? '-'}</span> },
              { key: 'orderNumber', header: 'Order', render: (e) => (e.orderNumbers ? e.orderNumbers.join(', ') : e.orderNumber ?? '-') },
              { key: 'amount', header: 'Amount', align: 'right', render: (e) => (e.amount ?? '-') },
              { key: 'detail', header: 'Detail', render: (e) => e.reason ?? e.note ?? e.message ?? e.detail ?? '-' },
            ]}
            rows={[
              ...exceptions.beyondWait,
              ...exceptions.recorded,
              ...exceptions.unlinked,
              ...exceptions.unmatched,
              ...exceptions.callbackErrors,
            ]}
            rowKey={(e, i) => `${e.kind}-${e.transactionId ?? e.lineId ?? e.logId ?? e.exceptionId ?? i}`}
            empty="Nothing needs looking at."
          />
        )}
        {exceptions && (
          <Citation className="m-3">
            {exceptions.exceptionQueueDecision.label}: {exceptions.exceptionQueueDecision.question} is not settled,
            so {exceptions.exceptionQueueDecision.untilThen}.
          </Citation>
        )}
      </Panel>

      <Panel title="Interventions" bodyClass="p-0">
        <Grid
          dense
          columns={[
            { key: 'at', header: 'When', render: (i) => (i.at ? new Date(i.at).toLocaleString('en-GB') : '-') },
            { key: 'actor', header: 'Who' },
            { key: 'action', header: 'Action', render: (i) => i.action ?? '-' },
            { key: 'entityId', header: 'On', render: (i) => `${i.entity} ${i.entityId ?? ''}` },
            { key: 'reason', header: 'Reason' },
            { key: 'evidence', header: 'Evidence', render: (i) => i.evidence ?? '-' },
            {
              key: 'outcome',
              header: 'Outcome',
              render: (i) => <Badge tone={i.outcome === 'success' ? 'green' : 'amber'}>{i.outcome}</Badge>,
            },
          ]}
          rows={interventions}
          rowKey={(i, index) => index}
          empty="No manual action has been taken."
        />
      </Panel>
    </AdminPage>
  );
}

/* ==================================================== PRD-PAY-021 tax and the report === */

export function AdminTaxReports() {
  const [data, setData] = useState(null);
  const [report, setReport] = useState(null);
  const [period, setPeriod] = useState({ from: '', to: '' });
  const [category, setCategory] = useState({ name: '' });
  const [rate, setRate] = useState({
    taxCategoryId: '', countryCode: '', stateProvince: '', percentage: '',
  });
  const [rule, setRule] = useState({ scope: 'commission', percentage: '', effectiveFromUtc: '' });
  const [notice, setNotice] = useState(null);
  const [denied, setDenied] = useState(null);

  const load = useCallback(() => {
    api.get('/payments/admin/tax')
      .then((d) => { setData(d); setDenied(null); })
      .catch((err) => setDenied(err.message ?? 'Access denied'));
  }, []);
  useEffect(load, [load]);

  const run = async () => {
    const query = new URLSearchParams();
    if (period.from) query.set('from', period.from);
    if (period.to) query.set('to', period.to);
    const res = await api.get(`/payments/admin/tax/report?${query.toString()}`)
      .catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'warning', text: res.message ?? 'The report did not run.' }); return; }
    setReport(res);
    setNotice({
      tone: 'success',
      text: `${res.orders} order(s) in the period, ${res.totalTax} in tax${res.formatNotStatedInSource ? '; no filing format is set for this client, so csv was used' : ''}.`,
    });
  };

  const save = async (what) => {
    const body = what === 'category' ? category : what === 'rate' ? {
      ...rate,
      taxCategoryId: rate.taxCategoryId ? Number(rate.taxCategoryId) : null,
      countryCode: rate.countryCode || null,
      stateProvince: rate.stateProvince || null,
      percentage: Number(rate.percentage),
    } : {
      ...rule,
      percentage: Number(rule.percentage),
      effectiveFromUtc: rule.effectiveFromUtc || null,
    };
    const res = await api.post(`/payments/admin/tax/${what === 'category' ? 'categories' : what === 'rate' ? 'rates' : 'rules'}`, body)
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: `The tax ${what} was saved${res.version ? ` as version ${res.version}` : ''}.` }
      : { tone: 'error', text: res.message ?? `The tax ${what} was not saved.` });
    if (res.ok === true) {
      if (what === 'category') setCategory({ name: '' });
      if (what === 'rate') setRate({ taxCategoryId: '', countryCode: '', stateProvince: '', percentage: '' });
      if (what === 'rule') setRule({ scope: 'commission', percentage: '', effectiveFromUtc: '' });
    }
    load();
  };

  if (denied) {
    return (
      <AdminPage title="Tax" breadcrumb={salesCrumb({ label: 'Tax' })}>
        <Alert tone="error" title="Access denied">{denied}</Alert>
      </AdminPage>
    );
  }

  return (
    <AdminPage
      title="Tax and tax reports"
      breadcrumb={salesCrumb({ label: 'Tax' })}
      intro="The tax categories and rates a sale is taxed by, the tax on the client's own commission, and the report finance files from."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="Settings">
        {!data ? <Spinner /> : (
          <>
            <KeyValue rows={[
              ['Prices include tax', data.settings.pricesIncludeTax ? 'yes' : 'no'],
              ['Tax display', data.settings.taxDisplayType],
              ['Tax based on', data.settings.taxBasedOn],
              ['Delivery fee taxable', data.settings.shippingIsTaxable ? 'yes' : 'no'],
              ['Payment fee taxable', data.settings.paymentMethodAdditionalFeeIsTaxable ? 'yes' : 'no'],
              ['Default rate', data.settings.defaultRate === null || data.settings.defaultRate === undefined
                ? 'not set for this store - with no rate row, no tax is added'
                : `${(data.settings.defaultRate * 100).toFixed(2)}%`],
              ['Provider', data.provider],
            ]}
            />
            <Citation className="mt-2">
              Whether prices are shown including or excluding tax, and whether the delivery and payment fees are
              taxed, are native settings neither client has stated; the configuration pack carries them.
            </Citation>
          </>
        )}
      </Panel>

      <Panel title="Categories and rates" bodyClass="p-0">
        {!data ? <Spinner /> : (
          <>
            <Grid
              dense
              columns={[
                { key: 'taxCategoryId', header: 'Category', render: (r) => data.categories.find((c) => Number(c.id) === Number(r.taxCategoryId))?.name ?? 'any' },
                { key: 'countryCode', header: 'Country', render: (r) => r.countryCode ?? 'any' },
                { key: 'stateProvince', header: 'Region', render: (r) => r.stateProvince ?? 'any' },
                { key: 'percentage', header: 'Rate', align: 'right', render: (r) => `${r.percentage}%` },
              ]}
              rows={data.rates}
              rowKey={(r) => r.id}
              empty="No rate is configured, so the native default rate applies."
            />
            <div className="p-3 grid gap-3 md:grid-cols-5 border-t border-nop-border">
              <Field label="New category">
                <Input value={category.name} onChange={(e) => setCategory({ name: e.target.value })} placeholder="Standard goods" />
              </Field>
              <div className="flex items-end">
                <Button disabled={!category.name} onClick={() => save('category')}>Add category</Button>
              </div>
              <Field label="Rate for category">
                <Select value={rate.taxCategoryId} onChange={(e) => setRate({ ...rate, taxCategoryId: e.target.value })}>
                  <option value="">any category</option>
                  {data.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </Select>
              </Field>
              <Field label="Country / region" hint="leave empty for anywhere">
                <Input value={rate.countryCode} onChange={(e) => setRate({ ...rate, countryCode: e.target.value.toUpperCase() })} placeholder="MW" />
              </Field>
              <Field label="Percentage">
                <span className="flex items-center gap-2">
                  <Input value={rate.percentage} onChange={(e) => setRate({ ...rate, percentage: e.target.value })} placeholder="16.5" />
                  <Button disabled={rate.percentage === ''} onClick={() => save('rate')}>Add rate</Button>
                </span>
              </Field>
            </div>
          </>
        )}
      </Panel>

      <Panel title="Tax on the client's own charges" bodyClass="p-0">
        {!data ? <Spinner /> : (
          <>
            <Grid
              dense
              columns={[
                { key: 'scope', header: 'Applies to' },
                { key: 'percentage', header: 'Rate', align: 'right', render: (r) => `${r.percentage}%` },
                { key: 'countryCode', header: 'Country', render: (r) => r.countryCode ?? 'any' },
                { key: 'version', header: 'Version', align: 'right' },
                {
                  key: 'effectiveFromUtc',
                  header: 'Effective from',
                  render: (r) => {
                    const when = new Date(r.effectiveFromUtc);
                    return (
                      <span>
                        {when.toLocaleString('en-GB')}
                        {when.getTime() > Date.now() && <Badge tone="blue" className="ml-2">not yet</Badge>}
                      </span>
                    );
                  },
                },
              ]}
              rows={data.rules}
              rowKey={(r) => r.id}
              empty="No rule yet, so no tax is added to the client's own charges."
            />
            <div className="p-3 grid gap-3 md:grid-cols-4 border-t border-nop-border">
              <Field label="Applies to" required>
                <Select value={rule.scope} onChange={(e) => setRule({ ...rule, scope: e.target.value })}>
                  {data.scopes.map((s) => <option key={s} value={s}>{s}</option>)}
                </Select>
              </Field>
              <Field label="Percentage" required>
                <Input value={rule.percentage} onChange={(e) => setRule({ ...rule, percentage: e.target.value })} placeholder="16.5" />
              </Field>
              <Field label="Effective from" hint="leave empty for now">
                <Input type="datetime-local" value={rule.effectiveFromUtc} onChange={(e) => setRule({ ...rule, effectiveFromUtc: e.target.value })} />
              </Field>
              <div className="flex items-end">
                <Button variant="primary" disabled={rule.percentage === ''} onClick={() => save('rule')}>Save rule</Button>
              </div>
            </div>
          </>
        )}
      </Panel>

      <Panel title="Tax report">
        <div className="grid gap-3 md:grid-cols-4">
          <Field label="From"><Input type="date" value={period.from} onChange={(e) => setPeriod({ ...period, from: e.target.value })} /></Field>
          <Field label="To"><Input type="date" value={period.to} onChange={(e) => setPeriod({ ...period, to: e.target.value })} /></Field>
          <div className="flex items-end">
            <Button variant="primary" onClick={run}>Run the report</Button>
          </div>
        </div>
        {report && (
          <div className="mt-4 grid gap-4 md:grid-cols-3">
            <div>
              <h3 className="text-[13px] font-semibold mb-1.5">By tax category</h3>
              <KeyValue rows={Object.entries(report.byCategory).map(([name, v]) => [name, `${v.tax} on ${v.net}`])} />
            </div>
            <div>
              <h3 className="text-[13px] font-semibold mb-1.5">By rate</h3>
              <KeyValue rows={Object.entries(report.byRate).map(([percentage, v]) => [`${percentage}%`, `${v.tax} on ${v.net}`])} />
            </div>
            <div>
              <h3 className="text-[13px] font-semibold mb-1.5">By transaction type</h3>
              <KeyValue rows={Object.entries(report.byType).map(([type, v]) => [type, `${v.tax} on ${v.net} (${v.count})`])} />
            </div>
            <div className="md:col-span-3">
              <h3 className="text-[13px] font-semibold mb-1.5">The filing file ({report.format})</h3>
              <pre className="border border-nop-border rounded-sm bg-gray-50 p-3 text-[12px] overflow-x-auto">{report.file}</pre>
            </div>
          </div>
        )}
      </Panel>
    </AdminPage>
  );
}

/* ================================================== PRD-PAY-022 disbursement batches === */

export function AdminDisbursements() {
  const [view, setView] = useState(null);
  const [rows, setRows] = useState([{ recipient: '', account: '', amount: '' }]);
  const [name, setName] = useState('');
  const [notice, setNotice] = useState(null);
  const [denied, setDenied] = useState(null);

  const load = useCallback(() => {
    api.get('/payments/admin/disbursements')
      .then((d) => { setView(d); setDenied(null); })
      .catch((err) => setDenied(err.message ?? 'Access denied'));
  }, []);
  useEffect(load, [load]);

  const upload = async () => {
    const res = await api.post('/payments/admin/disbursements', {
      name: name || null,
      rows: rows.filter((r) => r.recipient || r.account || r.amount).map((r) => ({
        ...r, amount: r.amount === '' ? null : Number(r.amount),
      })),
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'error', text: res.message ?? 'The batch was not uploaded.' }); return; }
    setNotice({
      tone: res.canBeApproved ? 'success' : 'warning',
      text: res.canBeApproved
        ? `${res.batch.rows} row(s) are valid${res.unverified ? `, ${res.unverified} unverified by the bank` : ''}; the batch can be approved.`
        : `${res.invalid.length} row(s) are wrong: ${res.invalid[0].problems.join('; ')}. The batch cannot be approved until they are fixed.`,
    });
    setRows([{ recipient: '', account: '', amount: '' }]);
    setName('');
    load();
  };

  const act = async (batch, what) => {
    const res = await api.post(`/payments/admin/disbursements/${batch.id}/${what}`, {})
      .catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({
        tone: 'warning',
        text: res.segregationOfDuties
          ? 'The person who created a batch cannot approve it.'
          : res.message ?? 'That could not be done.',
      });
      load();
      return;
    }
    setNotice(what === 'approve'
      ? { tone: 'success', text: `${res.approvedLines} payout(s) are approved and ready to send.` }
      : {
        tone: res.failed ? 'warning' : 'success',
        text: `${res.succeeded} payout(s) went through${res.failed ? `, ${res.failed} failed` : ''} through ${res.adapter}.`,
      });
    load();
  };

  if (denied) {
    return (
      <AdminPage title="Disbursement batches" breadcrumb={salesCrumb({ label: 'Disbursement batches' })}>
        <Alert tone="error" title="Access denied">{denied}</Alert>
      </AdminPage>
    );
  }

  return (
    <AdminPage
      title="Disbursement batches"
      breadcrumb={salesCrumb({ label: 'Disbursement batches' })}
      intro="Paying many recipients at once: the rows are checked, a second person approves, and each payout carries its own status, reason and retries."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="Upload a batch">
        <div className="grid gap-3 md:grid-cols-4">
          <Field label="Batch name"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="farmer payout, week 48" /></Field>
        </div>
        <div className="mt-3 space-y-2">
          {rows.map((row, index) => (
            <div key={index} className="grid gap-3 md:grid-cols-4">
              <Field label={index === 0 ? 'Recipient' : ''}>
                <Input value={row.recipient} onChange={(e) => setRows(rows.map((r, i) => (i === index ? { ...r, recipient: e.target.value } : r)))} />
              </Field>
              <Field label={index === 0 ? 'Account' : ''}>
                <Input value={row.account} onChange={(e) => setRows(rows.map((r, i) => (i === index ? { ...r, account: e.target.value } : r)))} />
              </Field>
              <Field label={index === 0 ? 'Amount' : ''}>
                <Input value={row.amount} onChange={(e) => setRows(rows.map((r, i) => (i === index ? { ...r, amount: e.target.value } : r)))} />
              </Field>
              {index === rows.length - 1 && (
                <div className="flex items-end gap-2">
                  <Button onClick={() => setRows([...rows, { recipient: '', account: '', amount: '' }])}>Another row</Button>
                  <Button variant="primary" onClick={upload}>Upload</Button>
                </div>
              )}
            </div>
          ))}
        </div>
        {view && (
          <Citation className="mt-2">
            Where the recipient&apos;s bank can verify an account, the holder name is checked ({view.verificationContract});
            a bank that cannot verify leaves the row valid and records that it was not checked.
            {view.retry.notStatedInSource
              ? ' How many times a failed payout is retried is a client value the configuration pack carries.'
              : ` A payout that fails for a transient reason is retried ${view.retry.retryCount} time(s).`}
            {' '}This feature is phase {view.phase}.
          </Citation>
        )}
      </Panel>

      {!view ? <Spinner /> : view.batches.map((batch) => (
        <Panel
          key={batch.id}
          title={`${batch.name} - ${batch.status}`}
          subtitle={`${batch.rows} row(s), ${batch.total} in all${batch.approvedBy ? `, approved by ${batch.approvedBy}` : ''}`}
          bodyClass="p-0"
          actions={(
            <span className="flex gap-2">
              {batch.status === 'Validated' && <Button variant="primary" onClick={() => act(batch, 'approve')}>Approve</Button>}
              {batch.status === 'Approved' && <Button variant="primary" onClick={() => act(batch, 'send')}>Send the payouts</Button>}
              {batch.status === 'Invalid' && <Button onClick={() => act(batch, 'revalidate')}>Check again</Button>}
            </span>
          )}
        >
          <Grid
            dense
            columns={[
              { key: 'rowNumber', header: '#', align: 'right' },
              { key: 'recipient', header: 'Recipient' },
              { key: 'account', header: 'Account', render: (l) => <span className="font-mono text-[12px]">{l.account ?? '-'}</span> },
              { key: 'amount', header: 'Amount', align: 'right' },
              {
                key: 'status',
                header: 'Status',
                render: (l) => (
                  <Badge tone={l.status === 'Succeeded' ? 'green' : l.status === 'Failed' ? 'red' : l.status === 'Sent' ? 'blue' : 'slate'}>
                    {l.status}
                  </Badge>
                ),
              },
              { key: 'attempts', header: 'Tries', align: 'right', render: (l) => (l.attempts ?? 0) },
              { key: 'reason', header: 'Reason', render: (l) => l.reason ?? '-' },
              {
                key: 'verification',
                header: 'Account check',
                render: (l) => (l.verification?.checked
                  ? <Badge tone={l.verification.result === 'Match' ? 'green' : 'red'}>{l.verification.result}</Badge>
                  : <span className="text-[12px] text-nop-muted">not checked</span>),
              },
            ]}
            rows={batch.lines}
            rowKey={(l) => l.id}
          />
        </Panel>
      ))}
    </AdminPage>
  );
}

/**
 * PAY-006 and PAY-007: the instruments a business buyer pays with. Letters of credit are verified
 * here before anything ships, and an escrow order's stages are released as the goods move.
 */
export function AdminTradeFinance() {
  const [view, setView] = useState(null);
  const [denied, setDenied] = useState(null);
  const [notice, setNotice] = useState(null);
  const [form, setForm] = useState({
    orderNumber: '', issuingBank: '', lcNumber: '', expiryDate: '',
  });
  const [decisions, setDecisions] = useState({});

  const load = useCallback(() => {
    api.get('/payments/admin/trade-finance')
      .then((d) => { setView(d); setDenied(null); })
      .catch((err) => setDenied(err.message ?? 'Access denied'));
  }, []);
  useEffect(load, [load]);

  const record = async () => {
    const res = await api.post('/payments/admin/trade-finance/lc', {
      orderNumber: form.orderNumber,
      issuingBank: form.issuingBank || null,
      lcNumber: form.lcNumber || null,
      expiryDate: form.expiryDate || null,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'error', text: res.message ?? 'That was not recorded.' }); return; }
    setNotice({ tone: 'success', text: 'The letter of credit is recorded. Nothing ships until it is verified.' });
    setForm({
      orderNumber: '', issuingBank: '', lcNumber: '', expiryDate: '',
    });
    load();
  };

  const decide = async (letter, decision) => {
    const res = await api.post(`/payments/admin/trade-finance/lc/${letter.id}/decision`, {
      decision,
      note: decisions[letter.id] ?? null,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'warning', text: res.message ?? 'That could not be recorded.' }); return; }
    setNotice(decision === 'verify'
      ? { tone: 'success', text: `The instrument is verified, so order ${res.letterOfCredit.orderNumber} may now be shipped.` }
      : {
        tone: 'warning',
        text: `The instrument is ${res.letterOfCredit.status.toLowerCase()}. The buyer and export staff were told and the order stays unpaid.`,
      });
    setDecisions({ ...decisions, [letter.id]: '' });
    load();
  };

  const releaseStage = async (agreement) => {
    const res = await api.post('/payments/admin/escrow/release', { orderNumber: agreement.orderNumber })
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.state === 'Released'
      ? {
        tone: 'success',
        text: `Stage ${res.stage.sequence} (${res.stage.trigger}) was released${res.finalStage ? ' and the order is now paid in full.' : '.'}`,
      }
      : { tone: 'warning', text: res.reason ?? res.message ?? 'Nothing was released.' });
    load();
  };

  if (denied) {
    return (
      <AdminPage title="Letters of credit and escrow" breadcrumb={salesCrumb({ label: 'Letters of credit and escrow' })}>
        <Alert tone="error" title="Access denied">{denied}</Alert>
      </AdminPage>
    );
  }

  return (
    <AdminPage
      title="Letters of credit and escrow"
      breadcrumb={salesCrumb({ label: 'Letters of credit and escrow' })}
      intro="The two ways a business buyer pays when neither side will simply trust the other: a letter of credit from their bank, or money held in escrow and released as the goods move."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="Record a letter of credit" subtitle="What the buyer's bank issued, against one order">
        <div className="grid gap-3 md:grid-cols-5">
          <Field label="Order number"><Input value={form.orderNumber} onChange={(e) => setForm({ ...form, orderNumber: e.target.value })} /></Field>
          <Field label="Issuing bank"><Input value={form.issuingBank} onChange={(e) => setForm({ ...form, issuingBank: e.target.value })} /></Field>
          <Field label="Instrument number"><Input value={form.lcNumber} onChange={(e) => setForm({ ...form, lcNumber: e.target.value })} /></Field>
          <Field label="Expiry date" hint="yyyy-mm-dd"><Input value={form.expiryDate} onChange={(e) => setForm({ ...form, expiryDate: e.target.value })} /></Field>
          <div className="flex items-end"><Button variant="primary" onClick={record}>Record</Button></div>
        </div>
        {view && (
          <Citation className="mt-2">
            No shipment may be created for an order paid this way until the instrument is verified: the check is one
            guard of the order module&apos;s shipment host ({view.guard.contract}), so it holds wherever the shipment is
            created from. Who may be offered these instruments is the
            {view.bulkBuyer.role ? ` ${view.bulkBuyer.role} role the client configured.` : ' role the client configures; none is set yet.'}
            {view.bulkBuyer.notStatedInSource ? ' What makes a buyer a bulk buyer is not stated in source.' : ''}
          </Citation>
        )}
      </Panel>

      {!view ? <Spinner /> : (
        <>
          <Panel title="Letters of credit" bodyClass="p-0">
            {view.letters.length === 0
              ? <p className="p-4 text-[13px] text-nop-muted">No letter of credit has been recorded yet.</p>
              : (
                <Grid
                  columns={[
                    { key: 'orderNumber', header: 'Order', render: (l) => <span className="font-mono">{l.orderNumber}</span> },
                    { key: 'lcNumber', header: 'Instrument', render: (l) => l.lcNumber ?? '-' },
                    { key: 'issuingBank', header: 'Issuing bank', render: (l) => l.issuingBank ?? '-' },
                    { key: 'amount', header: 'Amount', align: 'right', render: (l) => `${l.currencyCode ?? ''} ${l.amount}` },
                    { key: 'expiryDate', header: 'Expires', render: (l) => l.expiryDate ?? '-' },
                    {
                      key: 'status',
                      header: 'State',
                      render: (l) => (
                        <Badge tone={l.status === 'Verified' ? 'green' : l.status === 'Received' ? 'amber' : 'red'}>
                          {l.status}
                        </Badge>
                      ),
                    },
                    { key: 'verifiedBy', header: 'Verified by', render: (l) => l.verifiedBy ?? '-' },
                    {
                      key: 'act',
                      header: '',
                      align: 'right',
                      render: (l) => (l.status === 'Received' ? (
                        <span className="flex items-center justify-end gap-2">
                          <Input
                            aria-label={`Note for ${l.orderNumber}`}
                            className="w-40"
                            placeholder="what was checked"
                            value={decisions[l.id] ?? ''}
                            onChange={(e) => setDecisions({ ...decisions, [l.id]: e.target.value })}
                          />
                          <Button size="sm" variant="success" onClick={() => decide(l, 'verify')}>Verify</Button>
                          <Button size="sm" onClick={() => decide(l, 'reject')}>Reject</Button>
                        </span>
                      ) : '-'),
                    },
                  ]}
                  rows={view.letters}
                  rowKey={(l) => l.id}
                />
              )}
          </Panel>

          <Panel title="Escrow agreements" subtitle={view.hold.label} bodyClass="p-0">
            {view.agreements.length === 0
              ? <p className="p-4 text-[13px] text-nop-muted">No order is held in escrow.</p>
              : view.agreements.map((agreement) => (
                <div key={agreement.id} className="border-b border-nop-border last:border-b-0 p-4">
                  <div className="flex flex-wrap items-center gap-3 mb-2">
                    <span className="font-mono text-[13px]">{agreement.orderNumber}</span>
                    <Badge tone={agreement.balance === 0 ? 'green' : 'amber'}>
                      {agreement.balance === 0 ? 'released in full' : `${agreement.currencyCode ?? ''} ${agreement.balance} still held`}
                    </Badge>
                    <span className="text-[12.5px] text-nop-muted">{agreement.providerReference}</span>
                    <span className="ml-auto">
                      <Button size="sm" variant="primary" onClick={() => releaseStage(agreement)}>Release the next stage</Button>
                    </span>
                  </div>
                  <Grid
                    dense
                    columns={[
                      { key: 'sequence', header: '#' },
                      { key: 'trigger', header: 'Released on' },
                      { key: 'share', header: 'Share', align: 'right', render: (s) => (s.share === null ? 'not stated' : s.share) },
                      {
                        key: 'status',
                        header: 'State',
                        render: (s) => (
                          <Badge tone={s.status === 'Released' ? 'green' : s.status === 'Releasing' ? 'amber' : 'slate'}>
                            {s.status}
                          </Badge>
                        ),
                      },
                      { key: 'attempts', header: 'Tries', align: 'right' },
                      { key: 'lastError', header: 'Last problem', render: (s) => s.lastError ?? '-' },
                    ]}
                    rows={agreement.stages}
                    rowKey={(s) => s.id}
                  />
                </div>
              ))}
            <Citation className="p-4">
              A stage is released only in order and only while no dispute is open on the order: the release asks the
              returns module and takes the order&apos;s own lock before any money moves. After the final stage the order is
              marked paid through the order-processing service.
            </Citation>
          </Panel>
        </>
      )}
    </AdminPage>
  );
}

/**
 * PAY-025 to PAY-027: what has been sent to the tax authority and what came back.
 */
export function AdminFiscalSubmissions() {
  const [view, setView] = useState(null);
  const [denied, setDenied] = useState(null);
  const [notice, setNotice] = useState(null);
  const [credential, setCredential] = useState('');

  const load = useCallback(() => {
    api.get('/payments/admin/fiscal')
      .then((d) => { setView(d); setDenied(null); })
      .catch((err) => setDenied(err.message ?? 'Access denied'));
  }, []);
  useEffect(load, [load]);

  const run = async (submissionId = null) => {
    const res = await api.post('/payments/admin/fiscal/run-task', { submissionId })
      .catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'error', text: res.message ?? 'Nothing was sent.' }); return; }
    const accepted = (res.handled ?? []).filter((h) => h.status === 'Accepted').length;
    const rejected = (res.handled ?? []).filter((h) => h.status === 'Rejected').length;
    const waiting = (res.handled ?? []).filter((h) => h.status === 'Queued').length;
    setNotice({
      tone: rejected || waiting ? 'warning' : 'success',
      text: `${accepted} accepted${rejected ? `, ${rejected} rejected` : ''}${waiting ? `, ${waiting} still waiting to go` : ''} through ${res.adapter}.`,
    });
    load();
  };

  const saveCredential = async () => {
    const res = await api.post('/payments/admin/fiscal/credential', {
      adapterName: view?.adapter?.name, value: credential,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'error', text: res.message ?? 'That was not saved.' }); return; }
    setNotice({ tone: 'success', text: 'The credential is stored for this client instance only and is never exported in a configuration pack.' });
    setCredential('');
  };

  if (denied) {
    return (
      <AdminPage title="E-invoicing submissions" breadcrumb={salesCrumb({ label: 'E-invoicing submissions' })}>
        <Alert tone="error" title="Access denied">{denied}</Alert>
      </AdminPage>
    );
  }

  return (
    <AdminPage
      title="E-invoicing submissions"
      breadcrumb={salesCrumb({ label: 'E-invoicing submissions' })}
      intro="Each invoice and credit note is sent to the tax authority, retried if it fails, and the official number and QR code it returns are printed on the document."
      actions={<Button variant="primary" onClick={() => run(null)}>Send what is waiting</Button>}
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      {!view ? <Spinner /> : (
        <>
          <Panel title="The authority for this country">
            <KeyValue rows={[
              ['Authority', view.adapter.name ?? 'none is selected for this country'],
              ['Country', view.adapter.country ?? '-'],
              ['Waiting to go', String(view.queued)],
              ['Retries on a transient failure', view.retry.notStatedInSource
                ? 'not stated in source - the configuration pack carries it'
                : String(view.retry.retryCount)],
              ['Document tokens', view.tokenProvider.tokens.join(', ')],
            ]}
            />
            <div className="grid gap-3 md:grid-cols-3 mt-3">
              <Field label="Authority credential" hint="stored for this instance only">
                <Input type="password" value={credential} onChange={(e) => setCredential(e.target.value)} />
              </Field>
              <div className="flex items-end"><Button onClick={saveCredential}>Save the credential</Button></div>
            </div>
            <Citation className="mt-2">
              {view.hold.label}: neither client source asks for electronic invoicing - it follows from the tax law of
              each country - and the authority&apos;s interface specification has not been received, so what is sent is the
              shape of the contract and not a binding payload. An invoice is final only once the authority accepts it.
            </Citation>
          </Panel>

          <Panel title="Submissions" bodyClass="p-0">
            {view.submissions.length === 0
              ? <p className="p-4 text-[13px] text-nop-muted">Nothing has been submitted yet.</p>
              : (
                <Grid
                  columns={[
                    { key: 'documentType', header: 'Document' },
                    { key: 'documentId', header: 'Reference', render: (s) => <span className="font-mono text-[12px]">{s.documentId}</span> },
                    { key: 'orderNumber', header: 'Order', render: (s) => s.orderNumber ?? '-' },
                    {
                      key: 'status',
                      header: 'State',
                      render: (s) => (
                        <Badge tone={s.status === 'Accepted' ? 'green' : s.status === 'Rejected' ? 'red' : 'amber'}>
                          {s.status}
                        </Badge>
                      ),
                    },
                    { key: 'fiscalNumber', header: 'Official number', render: (s) => s.fiscalNumber ?? '-' },
                    { key: 'attempts', header: 'Tries', align: 'right' },
                    { key: 'lastError', header: 'Last problem', render: (s) => s.lastError ?? '-' },
                    {
                      key: 'act',
                      header: '',
                      align: 'right',
                      render: (s) => (s.status === 'Accepted'
                        ? '-'
                        : <Button size="sm" onClick={() => run(s.id)}>Send</Button>),
                    },
                  ]}
                  rows={view.submissions}
                  rowKey={(s) => s.id}
                />
              )}
          </Panel>
        </>
      )}
    </AdminPage>
  );
}

/**
 * PAY-033: who owes what, how old it is, and what a lender has bought.
 */
export function AdminReceivables() {
  const [view, setView] = useState(null);
  const [denied, setDenied] = useState(null);
  const [notice, setNotice] = useState(null);
  const [allocation, setAllocation] = useState({ invoiceId: '', amount: '', reference: '' });

  const load = useCallback(() => {
    api.get('/payments/admin/receivables')
      .then((d) => { setView(d); setDenied(null); })
      .catch((err) => setDenied(err.message ?? 'Access denied'));
  }, []);
  useEffect(load, [load]);

  const allocate = async () => {
    const res = await api.post('/payments/admin/receivables/allocate', {
      paymentReference: allocation.reference || null,
      allocations: [{ invoiceId: allocation.invoiceId, amount: Number(allocation.amount) }],
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({ tone: 'warning', text: res.refused?.[0]?.reason ?? res.message ?? 'That could not be allocated.' });
      return;
    }
    const applied = res.applied[0];
    setNotice({
      tone: 'success',
      text: `${applied.amount} was matched to invoice ${applied.invoiceId}; ${applied.openAmount} is still open${applied.assignedNotForPayout ? `. This invoice is financed, so the money is for ${applied.forwardToLender}, not the seller.` : '.'}`,
    });
    setAllocation({ invoiceId: '', amount: '', reference: '' });
    load();
  };

  if (denied) {
    return (
      <AdminPage title="Accounts receivable" breadcrumb={salesCrumb({ label: 'Accounts receivable' })}>
        <Alert tone="error" title="Access denied">{denied}</Alert>
      </AdminPage>
    );
  }

  return (
    <AdminPage
      title="Accounts receivable"
      breadcrumb={salesCrumb({ label: 'Accounts receivable' })}
      intro="What the customers who buy on credit owe: every invoice, what has been paid against it, how overdue it is, and where a lender has bought the debt."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      {!view ? <Spinner /> : (
        <>
          <Panel title="Match a payment to an invoice" subtitle="Part of an invoice may be matched; the rest stays open">
            <div className="grid gap-3 md:grid-cols-4">
              <Field label="Invoice"><Input value={allocation.invoiceId} onChange={(e) => setAllocation({ ...allocation, invoiceId: e.target.value })} /></Field>
              <Field label="Amount"><Input value={allocation.amount} onChange={(e) => setAllocation({ ...allocation, amount: e.target.value })} /></Field>
              <Field label="Payment reference"><Input value={allocation.reference} onChange={(e) => setAllocation({ ...allocation, reference: e.target.value })} /></Field>
              <div className="flex items-end"><Button variant="primary" onClick={allocate}>Match it</Button></div>
            </div>
            <Citation className="mt-2">
              {view.hold.label}: a receivables ledger is one of the paid plugins the platform only ships as a stub, so
              whether to licence one or build it is still open; this is the in-house equivalent behind the same
              interface. The due date of an invoice is its issue date plus the payment terms on the buyer&apos;s credit
              account.
            </Citation>
          </Panel>

          <Panel title="Ageing" bodyClass="p-0">
            {view.aging.bands
              ? (
                <Grid
                  columns={[
                    { key: 'band', header: 'Age' },
                    { key: 'count', header: 'Invoices', align: 'right' },
                    { key: 'total', header: 'Open amount', align: 'right' },
                  ]}
                  rows={view.aging.bands}
                  rowKey={(b) => b.band}
                />
              )
              : (
                <p className="p-4 text-[13px] text-nop-muted">
                  No age bands are configured for this client, so nothing is grouped. The bands are a configuration
                  value and are not stated in either client source.
                </p>
              )}
          </Panel>

          <Panel title="Open invoices" bodyClass="p-0">
            {view.aging.rows.length === 0
              ? <p className="p-4 text-[13px] text-nop-muted">Nothing is owed.</p>
              : (
                <Grid
                  columns={[
                    { key: 'invoiceId', header: 'Invoice', render: (r) => <span className="font-mono text-[12px]">{r.invoiceId}</span> },
                    { key: 'debtorType', header: 'Owed by' },
                    { key: 'orderNumber', header: 'Order', render: (r) => r.orderNumber ?? '-' },
                    { key: 'dueDate', header: 'Due', render: (r) => r.dueDate ?? 'no terms set' },
                    {
                      key: 'daysOverdue',
                      header: 'Days overdue',
                      align: 'right',
                      render: (r) => (r.daysOverdue === null ? '-' : r.daysOverdue),
                    },
                    { key: 'openAmount', header: 'Open', align: 'right' },
                    {
                      key: 'status',
                      header: 'State',
                      render: (r) => (
                        <Badge tone={r.status === 'Settled' ? 'green' : r.status === 'Assigned' ? 'blue' : r.status === 'Offered' ? 'amber' : 'slate'}>
                          {r.status}
                        </Badge>
                      ),
                    },
                    { key: 'payeeName', header: 'Paid to', render: (r) => r.payeeName ?? '-' },
                  ]}
                  rows={view.aging.rows}
                  rowKey={(r) => r.receivableId}
                />
              )}
          </Panel>

          {view.forwardToLender.length > 0 && (
            <Panel title="To forward to a lender" subtitle="Money received for an invoice a lender has bought: it is not the seller's">
              <Grid
                dense
                columns={[
                  { key: 'invoiceId', header: 'Invoice' },
                  { key: 'amount', header: 'Amount', align: 'right' },
                  { key: 'lender', header: 'Forward to' },
                ]}
                rows={view.forwardToLender}
                rowKey={(f) => f.allocationId}
              />
            </Panel>
          )}
        </>
      )}
    </AdminPage>
  );
}

/**
 * PAY-035 and PAY-010 for a seller: the account the buyers pay into, the orders that came through
 * it, the refunds the seller has made, and the split of an order the shop collected.
 */
export function AdminSellerPayments() {
  const [view, setView] = useState(null);
  const [notice, setNotice] = useState(null);
  const [account, setAccount] = useState({ adapterId: 'Payments.TnmMpamba', accountIdentifier: '', credential: '' });
  const [refund, setRefund] = useState({ orderNumber: '', amount: '', reference: '' });
  const [split, setSplit] = useState({ orderNumber: '', data: null });

  const load = useCallback(() => {
    api.get('/payments/seller/direct-payment')
      .then(setView)
      .catch((err) => setNotice({ tone: 'error', text: err.message ?? 'Access denied' }));
  }, []);
  useEffect(load, [load]);

  const connect = async () => {
    const res = await api.post('/payments/seller/direct-payment/account', account)
      .catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'error', text: res.message ?? 'The account was not connected.' }); return; }
    setNotice({ tone: 'success', text: 'Your payment account is connected. The buyer pays into it directly and the shop records the result.' });
    setAccount({ ...account, accountIdentifier: '', credential: '' });
    load();
  };

  const recordRefund = async () => {
    const res = await api.post('/payments/seller/direct-payment/refund', {
      orderNumber: refund.orderNumber,
      amount: refund.amount === '' ? null : Number(refund.amount),
      reference: refund.reference || null,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'warning', text: res.message ?? 'That was not recorded.' }); return; }
    setNotice({
      tone: 'success',
      text: `Recorded. The order is now ${res.orderPaymentStatus}. The shop moved no money: you refunded the buyer yourself.`,
    });
    setRefund({ orderNumber: '', amount: '', reference: '' });
    load();
  };

  const loadSplit = async () => {
    const data = await api.get(`/payments/splits/${split.orderNumber}`).catch((err) => ({ ok: false, message: err.message }));
    setSplit({ ...split, data });
  };

  return (
    <AdminPage
      title="My payments"
      breadcrumb={salesCrumb({ label: 'My payments' })}
      intro="Where the buyers' money goes: into your own account where the shop allows it, and how an order the shop collected is divided."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      {isRefused(view) && (
        <Alert tone="warning">
          This page is for a seller looking at the money owed to them. You are signed in without
          that permission, so no payment account and no division of an order is shown.
        </Alert>
      )}
      {!view || isRefused(view) ? (view ? null : <Spinner />) : (
        <>
          <Panel title="My payment account" subtitle={view.setting.enabled ? 'Buyers can pay you directly' : 'This shop collects payments itself'}>
            {view.setting.enabled ? (
              <div className="grid gap-3 md:grid-cols-4">
                <Field label="Rail">
                  <Select
                    value={account.adapterId}
                    onChange={(e) => setAccount({ ...account, adapterId: e.target.value })}
                  >
                    <option value="Payments.TnmMpamba">TNM Mpamba till</option>
                    <option value="Payments.AirtelMoney">Airtel Money till</option>
                    <option value="Payments.MPesa">M-Pesa paybill</option>
                    <option value="Payments.BankTransfer">Bank account</option>
                  </Select>
                </Field>
                <Field label="Account"><Input value={account.accountIdentifier} onChange={(e) => setAccount({ ...account, accountIdentifier: e.target.value })} /></Field>
                <Field label="Credential" hint="kept for this shop only">
                  <Input type="password" value={account.credential} onChange={(e) => setAccount({ ...account, credential: e.target.value })} />
                </Field>
                <div className="flex items-end"><Button variant="primary" onClick={connect}>Connect</Button></div>
              </div>
            ) : (
              <Alert tone="info">
                This shop has not switched on direct payment to sellers, so buyers pay the shop and you are paid in the
                settlement run.
              </Alert>
            )}
            {view.accounts.length > 0 && (
              <div className="mt-3">
                <Grid
                  dense
                  columns={[
                    { key: 'adapterId', header: 'Rail' },
                  { key: 'accountIdentifier', header: 'Account' },
                    { key: 'credentialsRef', header: 'Credential', render: (a) => (a.credentialsRef ? 'set' : 'not set') },
                    { key: 'isActive', header: 'Active', render: (a) => <Badge tone={a.isActive ? 'green' : 'slate'}>{a.isActive ? 'Yes' : 'No'}</Badge> },
                  ]}
                  rows={view.accounts}
                  rowKey={(a) => a.id}
                />
              </div>
            )}
            <Citation className="mt-2">
              {view.hold.label}: where a buyer pays you directly the shop creates no split, no escrow and no payout -
              the commission is invoiced to you instead. A basket with several sellers cannot be paid this way.
            </Citation>
          </Panel>

          <Panel title="Orders paid into my account" bodyClass="p-0">
            {view.orders.length === 0
              ? <p className="p-4 text-[13px] text-nop-muted">No order has been paid into your own account.</p>
              : (
                <Grid
                  columns={[
                    { key: 'orderNumber', header: 'Order', render: (o) => <span className="font-mono">{o.orderNumber}</span> },
                    { key: 'amount', header: 'Amount', align: 'right', render: (o) => `${o.currency ?? ''} ${o.amount}` },
                    { key: 'status', header: 'Payment', render: (o) => <Badge tone={o.status === 'Successful' ? 'green' : 'amber'}>{o.status}</Badge> },
                    { key: 'paymentStatus', header: 'Order' },
                    { key: 'providerRef', header: 'Reference', render: (o) => <span className="font-mono text-[12px]">{o.providerRef}</span> },
                  ]}
                  rows={view.orders}
                  rowKey={(o) => o.orderNumber}
                />
              )}
          </Panel>

          <Panel title="Record a refund I made" subtitle="You refunded the buyer yourself; the shop records it">
            <div className="grid gap-3 md:grid-cols-4">
              <Field label="Order number"><Input value={refund.orderNumber} onChange={(e) => setRefund({ ...refund, orderNumber: e.target.value })} /></Field>
              <Field label="Amount" hint="leave empty for the whole order"><Input value={refund.amount} onChange={(e) => setRefund({ ...refund, amount: e.target.value })} /></Field>
              <Field label="Reference"><Input value={refund.reference} onChange={(e) => setRefund({ ...refund, reference: e.target.value })} /></Field>
              <div className="flex items-end"><Button variant="primary" onClick={recordRefund}>Record the refund</Button></div>
            </div>
            {view.refunds.length > 0 && (
              <div className="mt-3">
                <Grid
                  dense
                  columns={[
                    { key: 'orderNumber', header: 'Order' },
                    { key: 'amount', header: 'Amount', align: 'right' },
                    { key: 'reference', header: 'Reference', render: (r) => r.reference ?? '-' },
                    { key: 'contestedOnUtc', header: 'Contested', render: (r) => (r.contestedOnUtc ? 'the buyer disputes it' : 'no') },
                  ]}
                  rows={view.refunds}
                  rowKey={(r) => r.id}
                />
              </div>
            )}
          </Panel>

          <Panel title="How an order was divided" subtitle="Your share, the delivery fee and the shop's commission">
            <div className="grid gap-3 md:grid-cols-3">
              <Field label="Order number"><Input value={split.orderNumber} onChange={(e) => setSplit({ ...split, orderNumber: e.target.value })} /></Field>
              <div className="flex items-end"><Button onClick={loadSplit}>Show the split</Button></div>
            </div>
            {split.data && (split.data.ok === true ? (
              <>
                <KeyValue
                  className="mt-3"
                  rows={[
                    ['My share', `${split.data.currency ?? ''} ${split.data.totals.sellerShare}`],
                    ['Delivery fee', `${split.data.currency ?? ''} ${split.data.totals.logisticsFee}`],
                    ["The shop's commission", `${split.data.currency ?? ''} ${split.data.totals.platformCommission}`],
                    ['Tax on the commission', `${split.data.currency ?? ''} ${split.data.totals.commissionTax}`],
                    ['Settled by', split.data.settlementOwner],
                  ]}
                />
                {split.data.directPayment && (
                  <Alert tone="info" className="mt-3">
                    This order was paid into your own account, so there is nothing to divide. The commission is invoiced
                    to you.
                  </Alert>
                )}
                {split.data.exceptions.length > 0 && (
                  <Alert tone="warning" className="mt-3">
                    {split.data.exceptions[0].reason} - finance has been given the exception to look at.
                  </Alert>
                )}
              </>
            ) : <Alert tone="warning" className="mt-3">{split.data.message}</Alert>)}
          </Panel>
        </>
      )}
    </AdminPage>
  );
}
