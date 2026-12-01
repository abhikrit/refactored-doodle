// nopCommerce administration - the financial-services screens of PRD-FIN section 11.1:
//   Admin: partners and partner products; consent records; referrals; invoice financing;
//          policies and claims; partner fulfilments
//   Admin: subsidy schemes and the claim report (the discount edit itself is native)
// Native admin patterns only: panel, grid, search panel, tab strip and the button bar.

import React, { useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, Field, Grid, Input, KeyValue, Panel, Select, Spinner,
  StatTile, Tabs, Checkbox,
} from '../../ui/nop/kit.jsx';

const crumb = (group, ...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: group }, ...items]} />
);

const TONE = {
  Active: 'green',
  Inactive: 'slate',
  Referred: 'slate',
  Submitted: 'blue',
  Approved: 'green',
  Declined: 'red',
  Disbursed: 'blue',
  Closed: 'slate',
  Offered: 'amber',
  Financed: 'green',
  Settled: 'green',
  Requested: 'slate',
  Issued: 'green',
  Failed: 'red',
  Cancelled: 'slate',
  UnderReview: 'blue',
  Rejected: 'red',
  Pending: 'amber',
  Fulfilled: 'green',
  Suspended: 'amber',
  Ended: 'slate',
};
const tone = (v) => TONE[v] ?? 'slate';

/* ------------------------------------------- partners, referrals, policies and claims ----- */

export function AdminFinancePartners() {
  const [partners, setPartners] = useState(null);
  const [products, setProducts] = useState(null);
  const [referrals, setReferrals] = useState(null);
  const [financings, setFinancings] = useState(null);
  const [policies, setPolicies] = useState(null);
  const [claims, setClaims] = useState(null);
  const [fulfilments, setFulfilments] = useState(null);
  const [repayments, setRepayments] = useState(null);
  const [categories, setCategories] = useState(null);
  const [tab, setTab] = useState('partners');
  const [message, setMessage] = useState(null);
  const [form, setForm] = useState({
    name: '', kind: 'lender', connectorSystemName: '', credentials: '', dataCategories: [],
  });
  const [reason, setReason] = useState('');

  const load = () => {
    api.get('/finance/partners').then(setPartners).catch(() => {});
    api.get('/finance/partners/products').then(setProducts).catch(() => {});
    api.get('/finance/referrals').then(setReferrals).catch(() => {});
    api.get('/finance/invoices/financings').then(setFinancings).catch(() => {});
    api.get('/finance/insurance/policies').then(setPolicies).catch(() => {});
    api.get('/finance/insurance/claims').then(setClaims).catch(() => {});
    api.get('/finance/services/fulfilments/all').then(setFulfilments).catch(() => {});
    api.get('/finance/repayments').then(setRepayments).catch(() => {});
    api.get('/finance/partners/data-categories').then(setCategories).catch(() => {});
  };
  useEffect(load, []);

  const savePartner = async () => {
    const out = await api.post('/finance/partners', form);
    setMessage(out.ok ? `${form.name} was saved. Activate it once it has a product.` : out.message);
    load();
  };
  const activate = async (partnerId, active) => {
    const out = await api.post('/finance/partners/activate', { partnerId, active });
    setMessage(out.ok ? `The partner is now ${out.partner.status}.` : out.message);
    load();
  };
  const setRepaymentState = async (instructionId, status) => {
    const out = await api.post('/finance/repayments/state', { instructionId, status, reason });
    setMessage(out.ok ? `The repayment instruction is ${status}.` : out.message);
    load();
  };
  const runTask = async (path, label) => {
    const out = await api.post(path, {});
    setMessage(`${label}: ${JSON.stringify(out).slice(0, 160)}`);
    load();
  };

  const toggleCategory = (category) => setForm({
    ...form,
    dataCategories: form.dataCategories.includes(category)
      ? form.dataCategories.filter((c) => c !== category)
      : [...form.dataCategories, category],
  });

  return (
    <AdminPage
      title="Financial partners"
      breadcrumb={crumb('Configuration', { label: 'Financial partners' })}
      intro="The lenders, insurers, service providers and registries this shop works with. The platform shows what each partner supplies and makes no credit decision of its own; nothing is sent to a partner without a recorded consent."
    >
      {message && <Alert tone="info" title="Financial services">{message}</Alert>}
      <Tabs
        active={tab}
        onChange={setTab}
        tabs={[
          { id: 'partners', label: 'Partners and products' },
          { id: 'referrals', label: 'Referrals' },
          { id: 'financing', label: 'Invoice financing' },
          { id: 'repayments', label: 'Repayments' },
          { id: 'insurance', label: 'Policies and claims' },
          { id: 'fulfilments', label: 'Partner fulfilments' },
        ]}
      />
      {tab === 'partners' && (
        <>
          <Panel bodyClass="p-0" subtitle={partners?.note}>
            {!partners ? <Spinner /> : (
              <Grid
                dense
                columns={[
                  { key: 'name', header: 'Partner' },
                  { key: 'kind', header: 'Kind' },
                  { key: 'status', header: 'Status', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
                  { key: 'dataCategories', header: 'May receive', render: (r) => (r.dataCategories ?? []).join(', ') },
                  { key: 'credentialsStored', header: 'Credential', render: (r) => (r.credentialsStored ? 'stored, encrypted' : 'not entered') },
                  {
                    key: 'actions',
                    header: '',
                    render: (r) => (
                      <Button size="sm" onClick={() => activate(r.id, r.status !== 'Active')}>
                        {r.status === 'Active' ? 'Deactivate' : 'Activate'}
                      </Button>
                    ),
                  },
                ]}
                rows={partners.partners ?? []}
                rowKey={(r) => r.id}
              />
            )}
          </Panel>
          <Panel title="Add a partner">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Name"><Input aria-label="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
              <Field label="Kind">
                <Select aria-label="Kind" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
                  {(categories?.partnerKinds ?? ['lender']).map((k) => <option key={k} value={k}>{k}</option>)}
                </Select>
              </Field>
              <Field label="Connector"><Input aria-label="Connector" value={form.connectorSystemName} onChange={(e) => setForm({ ...form, connectorSystemName: e.target.value })} /></Field>
              <Field label="Credential (kept encrypted in this instance)">
                <Input aria-label="Credential" type="password" value={form.credentials} onChange={(e) => setForm({ ...form, credentials: e.target.value })} />
              </Field>
            </div>
            <Field label="Data categories this partner may receive">
              <div className="flex flex-wrap gap-3">
                {(categories?.dataCategories ?? []).map((c) => (
                  <Checkbox
                    key={c}
                    label={c}
                    checked={form.dataCategories.includes(c)}
                    onChange={() => toggleCategory(c)}
                  />
                ))}
              </div>
            </Field>
            <Button onClick={savePartner}>Save</Button>
          </Panel>
          <Panel title="Partner products" bodyClass="p-0">
            {!products ? <Spinner /> : (
              <Grid
                dense
                columns={[
                  { key: 'name', header: 'Product' },
                  { key: 'partnerId', header: 'Partner', align: 'right' },
                  { key: 'audience', header: 'For' },
                  { key: 'kind', header: 'Kind' },
                  { key: 'dataCategories', header: 'Data categories', render: (r) => (r.dataCategories ?? []).join(', ') },
                  { key: 'active', header: 'Active', render: (r) => (r.active ? 'yes' : 'no') },
                ]}
                rows={products}
                rowKey={(r) => r.id}
              />
            )}
          </Panel>
        </>
      )}
      {tab === 'referrals' && (
        <Panel bodyClass="p-0" subtitle="the decision is the partner's; the platform records it">
          {!referrals ? <Spinner /> : (
            <Grid
              dense
              columns={[
                { key: 'id', header: 'Referral', align: 'right' },
                { key: 'partnerId', header: 'Partner', align: 'right' },
                { key: 'customerId', header: 'Customer', align: 'right' },
                { key: 'status', header: 'Status', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
                { key: 'partnerReference', header: 'Partner reference', render: (r) => r.partnerReference ?? '-' },
                { key: 'lenderReference', header: 'Lender reference', render: (r) => r.lenderReference ?? '-' },
                { key: 'acceptanceId', header: 'Consent', align: 'right', render: (r) => r.acceptanceId ?? '-' },
              ]}
              rows={Array.isArray(referrals) ? referrals : []}
              rowKey={(r) => r.id}
            />
          )}
        </Panel>
      )}
      {tab === 'financing' && (
        <Panel bodyClass="p-0">
          {!financings ? <Spinner /> : (
            <Grid
              dense
              columns={[
                { key: 'id', header: 'Record', align: 'right' },
                { key: 'receivableId', header: 'Receivable', align: 'right' },
                { key: 'vendorId', header: 'Seller', align: 'right' },
                { key: 'amount', header: 'Invoice', align: 'right' },
                { key: 'advanceAmount', header: 'Advance', align: 'right', render: (r) => r.advanceAmount ?? '-' },
                { key: 'status', header: 'Status', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
                { key: 'lenderReference', header: 'Lender reference', render: (r) => r.lenderReference ?? '-' },
              ]}
              rows={Array.isArray(financings) ? financings : []}
              rowKey={(r) => r.id}
            />
          )}
        </Panel>
      )}
      {tab === 'repayments' && (
        <>
          <Panel title="A change records a reason">
            <Field label="Reason"><Input aria-label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
            <Button onClick={() => runTask('/finance/repayments/report/run', 'The repayment reports ran')}>
              Report the deductions to the lenders
            </Button>
          </Panel>
          <Panel bodyClass="p-0">
            {!repayments ? <Spinner /> : (
              <Grid
                dense
                columns={[
                  { key: 'id', header: 'Instruction', align: 'right' },
                  { key: 'vendorId', header: 'Seller', align: 'right' },
                  { key: 'lenderReference', header: 'Loan' },
                  { key: 'fixedAmount', header: 'Per settlement', align: 'right', render: (r) => r.fixedAmount ?? (r.sharePerSettlement ? `${r.sharePerSettlement * 100}%` : '-') },
                  { key: 'outstandingBalance', header: 'Outstanding', align: 'right' },
                  { key: 'status', header: 'Status', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
                  {
                    key: 'actions',
                    header: '',
                    render: (r) => (r.status === 'Active'
                      ? <Button size="sm" onClick={() => setRepaymentState(r.id, 'Suspended')}>Suspend</Button>
                      : (r.status === 'Suspended'
                        ? <Button size="sm" onClick={() => setRepaymentState(r.id, 'Active')}>Resume</Button>
                        : null)),
                  },
                ]}
                rows={Array.isArray(repayments) ? repayments : []}
                rowKey={(r) => r.id}
              />
            )}
          </Panel>
        </>
      )}
      {tab === 'insurance' && (
        <>
          <Panel title="Policies" bodyClass="p-0">
            <div className="p-3 border-b border-nop-border">
              <Button onClick={() => runTask('/finance/insurance/issue/run', 'The policy issue ran')}>
                Issue the requested policies
              </Button>
            </div>
            {!policies ? <Spinner /> : (
              <Grid
                dense
                columns={[
                  { key: 'id', header: 'Policy', align: 'right' },
                  { key: 'orderId', header: 'Order', align: 'right' },
                  { key: 'optionName', header: 'Cover' },
                  { key: 'premium', header: 'Premium', align: 'right' },
                  { key: 'status', header: 'Status', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
                  { key: 'policyNumber', header: 'Policy number', render: (r) => r.policyNumber ?? '-' },
                  { key: 'attempts', header: 'Attempts', align: 'right' },
                ]}
                rows={Array.isArray(policies) ? policies : []}
                rowKey={(r) => r.id}
              />
            )}
          </Panel>
          <Panel title="Claims" bodyClass="p-0">
            {!claims ? <Spinner /> : (
              <Grid
                dense
                columns={[
                  { key: 'id', header: 'Claim', align: 'right' },
                  { key: 'policyId', header: 'Policy', align: 'right' },
                  { key: 'description', header: 'What happened' },
                  { key: 'status', header: 'Status', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
                  { key: 'approvedAmount', header: 'Approved', align: 'right', render: (r) => r.approvedAmount ?? '-' },
                  { key: 'claimReference', header: 'Insurer reference', render: (r) => r.claimReference ?? '-' },
                ]}
                rows={Array.isArray(claims) ? claims : []}
                rowKey={(r) => r.id}
              />
            )}
          </Panel>
        </>
      )}
      {tab === 'fulfilments' && (
        <Panel bodyClass="p-0">
          <div className="p-3 border-b border-nop-border">
            <Button onClick={() => runTask('/finance/services/fulfilment/run', 'The partner fulfilment ran')}>
              Fulfil the paid partner services
            </Button>
          </div>
          {!fulfilments ? <Spinner /> : (
            <Grid
              dense
              columns={[
                { key: 'id', header: 'Fulfilment', align: 'right' },
                { key: 'orderId', header: 'Order', align: 'right' },
                { key: 'productId', header: 'Service', align: 'right' },
                { key: 'accountReference', header: 'Account' },
                { key: 'amount', header: 'Amount', align: 'right' },
                { key: 'status', header: 'Status', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
                { key: 'receiptReference', header: 'Receipt', render: (r) => r.receiptReference ?? '-' },
              ]}
              rows={Array.isArray(fulfilments) ? fulfilments : []}
              rowKey={(r) => r.id}
            />
          )}
        </Panel>
      )}
    </AdminPage>
  );
}

/* ------------------------------------------- subsidy schemes and the claim report --------- */

export function AdminSubsidySchemes() {
  const [schemes, setSchemes] = useState(null);
  const [report, setReport] = useState(null);
  const [eligibility, setEligibility] = useState(null);
  const [selected, setSelected] = useState('');
  const [message, setMessage] = useState(null);
  const [form, setForm] = useState({
    name: '', eligibleRole: '', kind: 'fixed', value: '', budget: '', startsOnUtc: '', endsOnUtc: '', registrySystemName: '', eligibilityExpiryDays: '',
  });

  const load = () => {
    api.get('/finance/subsidies/schemes').then(setSchemes).catch(() => {});
    api.get('/finance/subsidies/eligibility').then(setEligibility).catch(() => {});
  };
  useEffect(load, []);

  const save = async () => {
    const out = await api.post('/finance/subsidies/schemes', {
      ...form,
      value: Number(form.value),
      budget: Number(form.budget),
      eligibilityExpiryDays: form.eligibilityExpiryDays ? Number(form.eligibilityExpiryDays) : null,
    });
    setMessage(out.ok ? `${form.name} was saved as a discount with the subsidy rule.` : out.message);
    load();
  };
  const runReport = async () => {
    const out = await api.get(`/finance/subsidies/claim-report${selected ? `?schemeId=${selected}` : ''}`);
    setReport(out.ok ? out : null);
    if (out.ok !== true) setMessage(out.message);
  };
  const expire = async () => {
    const out = await api.post('/finance/subsidies/eligibility/expire', {});
    setMessage(`${(out.expired ?? []).length} eligibilities expired.`);
    load();
  };

  const set = (field) => (e) => setForm({ ...form, [field]: e.target.value });

  return (
    <AdminPage
      title="Subsidy schemes"
      breadcrumb={crumb('Promotions', { label: 'Subsidy schemes' })}
      intro="A scheme is a discount with the subsidy rule: the eligible role, the dates and the remaining budget decide whether it applies. The budget is reserved when the order is placed, so two buyers cannot spend the same money."
    >
      {message && <Alert tone="info" title="Subsidies">{message}</Alert>}
      <Panel bodyClass="p-0">
        {!schemes ? <Spinner /> : (
          <Grid
            dense
            columns={[
              { key: 'name', header: 'Scheme' },
              { key: 'eligibleRole', header: 'Eligible role' },
              { key: 'kind', header: 'Subsidy', render: (r) => (r.kind === 'percentage' ? `${r.value}%` : r.value) },
              { key: 'budget', header: 'Budget', align: 'right' },
              { key: 'spent', header: 'Spent', align: 'right' },
              { key: 'reserved', header: 'Reserved', align: 'right' },
              { key: 'remainingBudget', header: 'Remaining', align: 'right' },
              { key: 'endsOnUtc', header: 'Ends', render: (r) => r.endsOnUtc ?? '-' },
            ]}
            rows={schemes.schemes ?? []}
            rowKey={(r) => r.id}
          />
        )}
      </Panel>
      <Panel title="Add a scheme">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name"><Input aria-label="Name" value={form.name} onChange={set('name')} /></Field>
          <Field label="Eligible customer role"><Input aria-label="Eligible customer role" value={form.eligibleRole} onChange={set('eligibleRole')} /></Field>
          <Field label="Subsidy kind">
            <Select aria-label="Subsidy kind" value={form.kind} onChange={set('kind')}>
              <option value="fixed">fixed</option>
              <option value="percentage">percentage</option>
            </Select>
          </Field>
          <Field label="Value"><Input aria-label="Value" value={form.value} onChange={set('value')} /></Field>
          <Field label="Budget"><Input aria-label="Budget" value={form.budget} onChange={set('budget')} /></Field>
          <Field label="Starts"><Input aria-label="Starts" value={form.startsOnUtc} onChange={set('startsOnUtc')} /></Field>
          <Field label="Ends"><Input aria-label="Ends" value={form.endsOnUtc} onChange={set('endsOnUtc')} /></Field>
          <Field label="Registry connector"><Input aria-label="Registry connector" value={form.registrySystemName} onChange={set('registrySystemName')} /></Field>
          <Field label="Eligibility expires after (days)"><Input aria-label="Eligibility expires after" value={form.eligibilityExpiryDays} onChange={set('eligibilityExpiryDays')} /></Field>
        </div>
        <Button onClick={save}>Save</Button>
      </Panel>
      <Panel title="Claim report">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Scheme">
            <Select aria-label="Scheme" value={selected} onChange={(e) => setSelected(e.target.value)}>
              <option value="">Every scheme</option>
              {(schemes?.schemes ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </Field>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={runReport}>Run the report</Button>
          <Button onClick={expire}>Expire the eligibilities that are due</Button>
        </div>
      </Panel>
      {report && (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <StatTile label="Subsidised lines" value={report.rows.length} />
            <StatTile label="Reversals" value={report.reversals} />
            <StatTile label="Total claimed" value={report.total} />
          </div>
          <Panel bodyClass="p-0" subtitle={report.file?.name}>
            <Grid
              dense
              columns={[
                { key: 'orderNumber', header: 'Order' },
                { key: 'customer', header: 'Customer' },
                { key: 'product', header: 'Product' },
                { key: 'schemeName', header: 'Scheme' },
                { key: 'subsidyAmount', header: 'Subsidy', align: 'right' },
                { key: 'orderStatus', header: 'Order status' },
                { key: 'reversal', header: 'Reversal', render: (r) => (r.reversal ? <Badge tone="amber">reversed</Badge> : 'no') },
              ]}
              rows={report.rows}
              rowKey={(r, i) => `${r.orderId}-${i}`}
            />
          </Panel>
        </>
      )}
      <Panel title="Eligibility" bodyClass="p-0">
        {!eligibility ? <Spinner /> : (
          <Grid
            dense
            columns={[
              { key: 'customerId', header: 'Customer', align: 'right' },
              { key: 'role', header: 'Role' },
              { key: 'expiresOnUtc', header: 'Expires', render: (r) => r.expiresOnUtc ?? 'no expiry configured' },
              { key: 'status', header: 'Status', render: (r) => <Badge tone={r.status === 'Active' ? 'green' : 'slate'}>{r.status}</Badge> },
              { key: 'registryReference', header: 'Registry reference', render: (r) => r.registryReference ?? '-' },
            ]}
            rows={Array.isArray(eligibility) ? eligibility : []}
            rowKey={(r) => r.id}
          />
        )}
      </Panel>
    </AdminPage>
  );
}
