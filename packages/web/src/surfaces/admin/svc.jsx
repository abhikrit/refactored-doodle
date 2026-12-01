// nopCommerce administration - the services screens of PRD-SVC section 11.1:
//   Admin: service policies and service-level targets; disputed completions; escalations; reports
// Native admin patterns only: panel, grid, search panel, tab strip and the button bar.

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, Field, Grid, Input, KeyValue, Panel, Select, Spinner,
  StatTile, Tabs, Checkbox,
} from '../../ui/nop/kit.jsx';

const crumb = (group, ...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: group }, ...items]} />
);

const day = (v) => (v ? new Date(v).toLocaleString('en-GB') : '-');
const amount = (v) => Number(v ?? 0).toFixed(2);
const TONE = {
  Requested: 'slate', Confirmed: 'blue', Scheduled: 'blue', InProgress: 'amber',
  Completed: 'amber', Accepted: 'green', NotDelivered: 'red', Failed: 'red', Cancelled: 'slate',
  Running: 'blue', AtRisk: 'amber', Breached: 'red', Met: 'green',
  DepositDue: 'amber', BalanceDue: 'amber', BalanceOverdue: 'red', FullyPaid: 'green',
  DepositRefunded: 'slate', DepositForfeited: 'slate', Issued: 'green', Redeemed: 'slate',
  Expired: 'slate', Held: 'amber', Converted: 'green', Released: 'slate',
};
const tone = (v) => TONE[v] ?? 'slate';

/* --------------------------------------------- policies and service-level targets -------- */

export function AdminServicePolicies() {
  const [policies, setPolicies] = useState(null);
  const [states, setStates] = useState(null);
  const [tab, setTab] = useState('policies');
  const [message, setMessage] = useState(null);
  const [policy, setPolicy] = useState({
    productId: '', type: 'Cancellation', freeChangePeriodHours: '', feeType: 'fixed', feeValue: '', maximumReschedules: '',
  });
  const [plan, setPlan] = useState({
    productId: '', planType: 'Deposit', depositPercent: '', depositAmount: '', balanceDuePoint: 'BeforeStart', overdueAction: 'remind',
  });
  const [target, setTarget] = useState({
    productId: '', serviceLevel: '', responseHours: '', completionHours: '', responseStartPoint: 'OrderPlaced', completionStartPoint: 'OrderPlaced', atRiskPercent: '',
  });
  const [reminder, setReminder] = useState({ productId: '', leadTimeHours: '', followUpDelayHours: '' });

  const load = useCallback(() => {
    api.get('/services/policies').then(setPolicies).catch(() => setPolicies([]));
    api.get('/services/states').then(setStates).catch(() => {});
  }, []);
  useEffect(load, [load]);

  const savePolicy = async () => {
    const out = await api.post('/services/policies', {
      productId: Number(policy.productId),
      type: policy.type,
      values: {
        freeChangePeriodHours: Number(policy.freeChangePeriodHours),
        feeType: policy.feeType,
        feeValue: Number(policy.feeValue),
        maximumReschedules: policy.maximumReschedules === '' ? null : Number(policy.maximumReschedules),
      },
    });
    setMessage(out.ok ? `Saved as version ${out.version}. Bookings made before today keep the version in force when they were made.` : out.message);
    load();
  };
  const savePlan = async () => {
    const out = await api.post('/services/plans/policy', {
      productId: Number(plan.productId),
      planType: plan.planType,
      depositPercent: plan.depositPercent === '' ? null : Number(plan.depositPercent),
      depositAmount: plan.depositAmount === '' ? null : Number(plan.depositAmount),
      balanceDuePoint: plan.balanceDuePoint,
      overdueAction: plan.overdueAction,
    });
    setMessage(out.ok ? `Saved as version ${out.version}.` : out.message);
    load();
  };
  const saveTarget = async () => {
    const out = await api.post('/services/sla/targets', {
      productId: Number(target.productId),
      serviceLevel: target.serviceLevel === '' ? null : target.serviceLevel,
      responseHours: Number(target.responseHours),
      completionHours: Number(target.completionHours),
      responseStartPoint: target.responseStartPoint,
      completionStartPoint: target.completionStartPoint,
      atRiskPercent: target.atRiskPercent === '' ? null : Number(target.atRiskPercent),
      escalationLevels: [{ level: 1, afterHours: 0, recipients: ['Operations'] }],
    });
    setMessage(out.ok ? `Saved as version ${out.version}.` : out.message);
    load();
  };
  const saveReminder = async () => {
    const out = await api.post('/services/reminders/rule', {
      productId: Number(reminder.productId),
      leadTimeHours: reminder.leadTimeHours.split(',').map((h) => Number(h.trim())).filter((h) => h > 0),
      followUpDelayHours: reminder.followUpDelayHours === '' ? null : Number(reminder.followUpDelayHours),
    });
    setMessage(out.ok ? `Saved as version ${out.version}.` : out.message);
    load();
  };

  const rows = (Array.isArray(policies) ? policies : []);

  return (
    <AdminPage
      title="Service policies"
      breadcrumb={crumb('Configuration', { label: 'Service policies' })}
      intro="What happens when a booking changes, who pays what up front, how long a customer has to confirm a service, when reminders go out and what we promise on time. Every change is a new version with a date: a booking keeps the version that was in force when it was made, so a rule change never moves the goalposts on an existing booking."
    >
      {message && <Alert tone="info" title="Service policies">{message}</Alert>}
      <Tabs
        active={tab}
        onChange={setTab}
        tabs={[
          { id: 'policies', label: 'Changes and no-shows' },
          { id: 'plans', label: 'Payment plans' },
          { id: 'targets', label: 'Service-level targets' },
          { id: 'reminders', label: 'Reminders and follow-up' },
          { id: 'versions', label: 'Versions', count: rows.length },
        ]}
      />
      {tab === 'policies' && (
        <Panel title="Cancellation, reschedule and no-show">
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Service (product)"><Input aria-label="Service" value={policy.productId} onChange={(e) => setPolicy({ ...policy, productId: e.target.value })} /></Field>
            <Field label="Policy">
              <Select aria-label="Policy" value={policy.type} onChange={(e) => setPolicy({ ...policy, type: e.target.value })}>
                {(states?.policyTypes ?? ['Cancellation']).map((t) => <option key={t} value={t}>{t}</option>)}
              </Select>
            </Field>
            <Field label="Free change up to (hours before)"><Input aria-label="Free change period" value={policy.freeChangePeriodHours} onChange={(e) => setPolicy({ ...policy, freeChangePeriodHours: e.target.value })} /></Field>
            <Field label="Fee">
              <Select aria-label="Fee type" value={policy.feeType} onChange={(e) => setPolicy({ ...policy, feeType: e.target.value })}>
                <option value="fixed">a fixed amount</option>
                <option value="percentage">a percentage of what was paid</option>
              </Select>
            </Field>
            <Field label="Fee value"><Input aria-label="Fee value" value={policy.feeValue} onChange={(e) => setPolicy({ ...policy, feeValue: e.target.value })} /></Field>
            <Field label="Most reschedules allowed"><Input aria-label="Maximum reschedules" value={policy.maximumReschedules} onChange={(e) => setPolicy({ ...policy, maximumReschedules: e.target.value })} /></Field>
          </div>
          <Button variant="primary" onClick={savePolicy}>Save a new version</Button>
        </Panel>
      )}
      {tab === 'plans' && (
        <Panel title="What is paid when">
          <p className="text-[13px] text-nop-muted mb-3">
            A deposit and its balance are two separate orders linked by the booking, because an order
            is paid in one payment. The booking is fully paid when both add up to the price.
          </p>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Service (product)"><Input aria-label="Service for the plan" value={plan.productId} onChange={(e) => setPlan({ ...plan, productId: e.target.value })} /></Field>
            <Field label="Plan">
              <Select aria-label="Plan" value={plan.planType} onChange={(e) => setPlan({ ...plan, planType: e.target.value })}>
                <option value="Full">pay in full when booking</option>
                <option value="Deposit">a deposit now, the balance later</option>
                <option value="NoUpfront">nothing up front</option>
              </Select>
            </Field>
            <Field label="Deposit (per cent)"><Input aria-label="Deposit percent" value={plan.depositPercent} onChange={(e) => setPlan({ ...plan, depositPercent: e.target.value })} /></Field>
            <Field label="Deposit (fixed)"><Input aria-label="Deposit amount" value={plan.depositAmount} onChange={(e) => setPlan({ ...plan, depositAmount: e.target.value })} /></Field>
            <Field label="Balance due">
              <Select aria-label="Balance due" value={plan.balanceDuePoint} onChange={(e) => setPlan({ ...plan, balanceDuePoint: e.target.value })}>
                <option value="BeforeStart">before the service starts</option>
                <option value="AtCompletion">when the service is finished</option>
              </Select>
            </Field>
            <Field label="If the balance is late">
              <Select aria-label="If the balance is late" value={plan.overdueAction} onChange={(e) => setPlan({ ...plan, overdueAction: e.target.value })}>
                <option value="remind">remind the customer</option>
                <option value="cancel">cancel the booking and apply the cancellation policy to the deposit</option>
              </Select>
            </Field>
          </div>
          <Button variant="primary" onClick={savePlan}>Save a new version</Button>
        </Panel>
      )}
      {tab === 'targets' && (
        <Panel title="What we promise on time">
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Service (product)"><Input aria-label="Service for the target" value={target.productId} onChange={(e) => setTarget({ ...target, productId: e.target.value })} /></Field>
            <Field label="Service level (optional)"><Input aria-label="Service level" value={target.serviceLevel} onChange={(e) => setTarget({ ...target, serviceLevel: e.target.value })} /></Field>
            <Field label="Respond within (hours)"><Input aria-label="Respond within" value={target.responseHours} onChange={(e) => setTarget({ ...target, responseHours: e.target.value })} /></Field>
            <Field label="Finish within (hours)"><Input aria-label="Finish within" value={target.completionHours} onChange={(e) => setTarget({ ...target, completionHours: e.target.value })} /></Field>
            <Field label="The response clock starts">
              <Select aria-label="Response clock starts" value={target.responseStartPoint} onChange={(e) => setTarget({ ...target, responseStartPoint: e.target.value })}>
                <option value="OrderPlaced">when the order is placed</option>
                <option value="ScheduledStart">at the scheduled start</option>
              </Select>
            </Field>
            <Field label="The completion clock starts">
              <Select aria-label="Completion clock starts" value={target.completionStartPoint} onChange={(e) => setTarget({ ...target, completionStartPoint: e.target.value })}>
                <option value="OrderPlaced">when the order is placed</option>
                <option value="ScheduledStart">at the scheduled start</option>
              </Select>
            </Field>
            <Field label="Warn at (per cent of the time)"><Input aria-label="Warn at" value={target.atRiskPercent} onChange={(e) => setTarget({ ...target, atRiskPercent: e.target.value })} /></Field>
          </div>
          <Button variant="primary" onClick={saveTarget}>Save a new version</Button>
        </Panel>
      )}
      {tab === 'reminders' && (
        <Panel title="Reminders and the follow-up">
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Service (product)"><Input aria-label="Service for reminders" value={reminder.productId} onChange={(e) => setReminder({ ...reminder, productId: e.target.value })} /></Field>
            <Field label="Remind this many hours before (comma separated)"><Input aria-label="Lead times" value={reminder.leadTimeHours} onChange={(e) => setReminder({ ...reminder, leadTimeHours: e.target.value })} /></Field>
            <Field label="Ask for feedback after (hours)"><Input aria-label="Follow-up delay" value={reminder.followUpDelayHours} onChange={(e) => setReminder({ ...reminder, followUpDelayHours: e.target.value })} /></Field>
          </div>
          <Button variant="primary" onClick={saveReminder}>Save a new version</Button>
        </Panel>
      )}
      {tab === 'versions' && (
        <Panel bodyClass="p-0" subtitle="a booking keeps the version in force when it was made">
          {!policies ? <Spinner /> : (
            <Grid
              dense
              columns={[
                { key: 'productId', header: 'Service', align: 'right' },
                { key: 'type', header: 'Policy' },
                { key: 'version', header: 'Version', align: 'right' },
                { key: 'effectiveFromUtc', header: 'In force from', render: (r) => day(r.effectiveFromUtc) },
                { key: 'values', header: 'What it says', render: (r) => JSON.stringify(r.values) },
              ]}
              rows={rows}
              rowKey={(r) => r.id}
            />
          )}
        </Panel>
      )}
    </AdminPage>
  );
}

/* --------------------------------------------- disputed completions and escalations ------ */

export function AdminServiceOrders() {
  const [stages, setStages] = useState(null);
  const [clocks, setClocks] = useState(null);
  const [tab, setTab] = useState('disputed');
  const [message, setMessage] = useState(null);
  const [reason, setReason] = useState('');
  const [slot, setSlot] = useState('');

  const load = useCallback(() => {
    api.get('/services/stages').then((r) => setStages(Array.isArray(r) ? r : [])).catch(() => setStages([]));
    api.get('/services/sla/clocks').then((r) => setClocks(Array.isArray(r) ? r : [])).catch(() => setClocks([]));
  }, []);
  useEffect(load, [load]);

  const decide = async (orderItemId, path) => {
    const out = await api.post(`/services/stages/${path}`, {
      orderItemId, reason, toSlotId: slot === '' ? null : Number(slot),
    });
    setMessage(out.ok
      ? (path === 'failed'
        ? 'Recorded as failed. A refund request has gone to the returns and refunds team; nothing is taken from the provider without it.'
        : 'Sent back to be done again, and the booking has moved to the new slot.')
      : out.message);
    load();
  };
  const runTask = async (path, label) => {
    const out = await api.post(path, {});
    setMessage(`${label}: ${JSON.stringify(out).slice(0, 180)}`);
    load();
  };

  const disputed = (stages ?? []).filter((s) => s.stage === 'NotDelivered');
  const late = (clocks ?? []).filter((c) => ['AtRisk', 'Breached'].includes(c.status));

  return (
    <AdminPage
      title="Service orders"
      breadcrumb={crumb('Sales', { label: 'Service orders' })}
      intro="Where a service stands, the ones a customer says were not delivered, and the ones running late. A service order's progress is its own stage, not the order status: an order with nothing to ship is marked complete as soon as it is paid."
    >
      {message && <Alert tone="info" title="Service orders">{message}</Alert>}
      <div className="grid gap-3 sm:grid-cols-3">
        <StatTile label="Service lines" value={(stages ?? []).length} />
        <StatTile label="Disputed" value={disputed.length} tone={disputed.length > 0 ? 'amber' : 'blue'} />
        <StatTile label="Late or at risk" value={late.length} tone={late.length > 0 ? 'red' : 'green'} />
      </div>
      <Tabs
        active={tab}
        onChange={setTab}
        tabs={[
          { id: 'disputed', label: 'Disputed completions', count: disputed.length },
          { id: 'escalations', label: 'Escalations', count: late.length },
          { id: 'all', label: 'Every service line', count: (stages ?? []).length },
        ]}
      />
      {tab === 'disputed' && (
        <>
          <Panel title="Your decision records a reason">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Reason"><Input aria-label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
              <Field label="New slot, if it is to be done again"><Input aria-label="New slot" value={slot} onChange={(e) => setSlot(e.target.value)} /></Field>
            </div>
          </Panel>
          <Panel bodyClass="p-0">
            {!stages ? <Spinner /> : (
              <Grid
                dense
                columns={[
                  { key: 'orderId', header: 'Order', align: 'right' },
                  { key: 'orderItemId', header: 'Line', align: 'right' },
                  { key: 'productId', header: 'Service', align: 'right' },
                  { key: 'disputeReason', header: 'What the customer says', render: (r) => r.disputeReason ?? '-' },
                  { key: 'payoutEligible', header: 'Payout', render: (r) => (r.payoutEligible ? 'due' : 'held back') },
                  {
                    key: 'actions',
                    header: '',
                    render: (r) => (
                      <span className="flex gap-1">
                        <Button size="sm" onClick={() => decide(r.orderItemId, 'failed')}>Failed</Button>
                        <Button size="sm" variant="secondary" onClick={() => decide(r.orderItemId, 'rework')}>Do it again</Button>
                      </span>
                    ),
                  },
                ]}
                rows={disputed}
                rowKey={(r) => r.id}
                empty="Nothing is disputed."
              />
            )}
          </Panel>
        </>
      )}
      {tab === 'escalations' && (
        <Panel bodyClass="p-0">
          <div className="p-3 border-b border-nop-border">
            <Button onClick={() => runTask('/services/tasks/sla', 'The service-level check ran')}>
              Check the clocks now
            </Button>
          </div>
          {!clocks ? <Spinner /> : (
            <Grid
              dense
              columns={[
                { key: 'orderItemId', header: 'Line', align: 'right' },
                { key: 'type', header: 'Clock' },
                { key: 'startUtc', header: 'Started', render: (r) => day(r.startUtc) },
                { key: 'dueUtc', header: 'Due', render: (r) => day(r.dueUtc) },
                { key: 'status', header: 'Status', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
                { key: 'actualHours', header: 'Took (hours)', align: 'right', render: (r) => (r.actualHours ?? '-') },
              ]}
              rows={late}
              rowKey={(r) => r.id}
              empty="Nothing is late."
            />
          )}
        </Panel>
      )}
      {tab === 'all' && (
        <Panel bodyClass="p-0">
          {!stages ? <Spinner /> : (
            <Grid
              dense
              columns={[
                { key: 'orderId', header: 'Order', align: 'right' },
                { key: 'orderItemId', header: 'Line', align: 'right' },
                { key: 'productId', header: 'Service', align: 'right' },
                { key: 'stage', header: 'Where it is', render: (r) => <Badge tone={tone(r.stage)}>{r.stage}</Badge> },
                { key: 'acceptedBy', header: 'Signed off by', render: (r) => r.acceptedBy ?? '-' },
                { key: 'payoutEligible', header: 'Payout', render: (r) => (r.payoutEligible ? 'due' : '-') },
              ]}
              rows={stages}
              rowKey={(r) => r.id}
            />
          )}
        </Panel>
      )}
    </AdminPage>
  );
}

/* --------------------------------------------- the reports ------------------------------- */

export function AdminServiceReports() {
  const [which, setWhich] = useState('bookings');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [report, setReport] = useState(null);
  const [message, setMessage] = useState(null);

  const run = async () => {
    const query = [from ? `from=${from}` : null, to ? `to=${to}` : null].filter(Boolean).join('&');
    const out = await api.get(`/services/reports/${which}${query ? `?${query}` : ''}`);
    if (out.ok !== true) { setMessage(out.message ?? 'That report could not be run.'); setReport(null); return; }
    setMessage(null);
    setReport(out);
  };

  const COLUMNS = {
    bookings: [
      { key: 'service', header: 'Service' },
      { key: 'provider', header: 'Provider' },
      { key: 'status', header: 'Status', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
      { key: 'count', header: 'Bookings', align: 'right' },
    ],
    utilisation: [
      { key: 'resource', header: 'Resource' },
      { key: 'type', header: 'Kind' },
      { key: 'availableUnits', header: 'Available', align: 'right' },
      { key: 'bookedUnits', header: 'Booked', align: 'right' },
      { key: 'utilisation', header: 'How busy', align: 'right', render: (r) => (r.utilisation === null ? '-' : `${Math.round(r.utilisation * 100)}%`) },
    ],
    completion: [
      { key: 'service', header: 'Service' },
      { key: 'provider', header: 'Provider' },
      { key: 'stage', header: 'Outcome', render: (r) => <Badge tone={tone(r.stage)}>{r.stage}</Badge> },
      { key: 'count', header: 'Lines', align: 'right' },
    ],
    sla: [
      { key: 'service', header: 'Service' },
      { key: 'target', header: 'Clock' },
      { key: 'met', header: 'Met', align: 'right' },
      { key: 'breached', header: 'Missed', align: 'right' },
      { key: 'shareMet', header: 'Share met', align: 'right', render: (r) => (r.shareMet === null ? '-' : `${Math.round(r.shareMet * 100)}%`) },
      { key: 'averageHours', header: 'Average (hours)', align: 'right', render: (r) => (r.averageHours ?? '-') },
    ],
    'no-shows': [
      { key: 'service', header: 'Service' },
      { key: 'provider', header: 'Provider' },
      { key: 'status', header: 'Kind', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
      { key: 'count', header: 'Count', align: 'right' },
    ],
  };

  return (
    <AdminPage
      title="Service reports"
      breadcrumb={crumb('Reports', { label: 'Service reports' })}
      intro="Demand for services and where delivery needs to improve. A seller sees only their own services and resources."
    >
      {message && <Alert tone="warning">{message}</Alert>}
      <Panel title="Run a report">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Report">
            <Select aria-label="Report" value={which} onChange={(e) => setWhich(e.target.value)}>
              <option value="bookings">Bookings by service, provider and status</option>
              <option value="utilisation">Provider and resource utilisation</option>
              <option value="completion">Completed, not delivered, failed and cancelled</option>
              <option value="sla">Service-level performance</option>
              <option value="no-shows">No-shows</option>
            </Select>
          </Field>
          <Field label="From"><Input aria-label="From" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="To"><Input aria-label="To" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        </div>
        <Button variant="primary" onClick={run}>Run</Button>
      </Panel>
      {report && (
        <Panel
          title={report.report}
          subtitle={report.vendorScoped ? 'your own services and resources only' : 'every seller'}
          bodyClass="p-0"
          actions={report.file ? <span className="text-xs text-nop-muted">{report.file.name}</span> : null}
        >
          <Grid
            dense
            columns={COLUMNS[which]}
            rows={report.rows}
            rowKey={(r, i) => i}
            empty="Nothing in that period."
          />
        </Panel>
      )}
    </AdminPage>
  );
}
