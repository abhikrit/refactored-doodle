// nopCommerce administration - the payment screens of this wave.
//
// Payment methods and routing rules: the native payment-methods list extended with the product's
// own routing rules, and the connector panel every adapter is configured from. The coverage areas
// a rural or urban rule is matched against belong to the logistics module, not to payments.

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, Citation, Field, Grid, Input, KeyValue, Panel, Select, Spinner,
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
