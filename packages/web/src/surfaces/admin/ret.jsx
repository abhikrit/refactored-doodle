// nopCommerce administration - PRD-RET section 11.1:
//
//   Admin | Return requests with RET status and actions | RET-001, RET-005
//   Admin | Receipt and inspection (outlet or warehouse) | RET-004
//   Admin | Cases queue and case view (log, evidence, decision, escalation, export) | RET-007, RET-008
//   Admin | Eligibility rules, shipping models, destinations, fee rules, issue types, triage rules | RET-002, RET-003, RET-006, RET-007, RET-008
//   Admin | Returns and disputes report | RET-009
//
// PRD-RET-003 is held by T-MISS (Malawi Post Table 10) and PRD-RET-007, 008 and 011 by WF-ENG, so
// the screens say so where the answer does.

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, Citation, Field, Grid, Input, Panel, Select, Spinner,
  Textarea,
} from '../../ui/nop/kit.jsx';

const when = (value) => (value ? new Date(value).toLocaleString() : '-');
const crumb = (...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, ...items]} />
);
const tone = (status) => {
  if (['Approved', 'Accepted', 'Refunded', 'Closed', 'Delivered', 'Received'].includes(status)) return 'success';
  if (['RequestRejected', 'InspectionRejected', 'Cancelled', 'Failed', 'Escalated', 'EscalatedExternal'].includes(status)) return 'warning';
  return 'default';
};
const post = (path, body) => api.post(path, body ?? {})
  .catch((err) => err.data ?? { ok: false, message: err.message });

export function AdminReturns() {
  const [returns, setReturns] = useState(null);
  const [shipments, setShipments] = useState(null);
  const [notice, setNotice] = useState(null);
  const [decision, setDecision] = useState({ reason: '' });
  const [inspection, setInspection] = useState({
    conditionGrade: 'AsNew', acceptedQuantity: '', location: '', notes: '', restock: 'no',
  });
  const [selected, setSelected] = useState(null);

  const load = useCallback(() => {
    api.get('/returns/returns').then(setReturns).catch(() => setReturns({ returns: [] }));
    api.get('/returns/shipments').then(setShipments).catch(() => setShipments({ shipments: [] }));
  }, []);
  useEffect(() => { load(); }, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  const shipmentOf = (id) => (shipments?.shipments ?? [])
    .find((s) => Number(s.returnRequestId) === Number(id)) ?? null;

  return (
    <AdminPage
      title="Returns"
      intro="What shoppers have sent back, where each item is, and what we decided about it."
    >
      {crumb({ label: 'Sales' }, { label: 'Returns' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {returns === null ? <Spinner /> : null}

      <Panel title={`Return requests (${(returns?.returns ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Number', render: (row) => (row.customNumber ?? row.id) },
            { header: 'Order', render: (row) => row.orderNumber },
            { header: 'Quantity', render: (row) => row.quantity },
            { header: 'Reason', render: (row) => (row.reasonForReturn ?? '-') },
            { header: 'Asked for', render: (row) => (row.requestedAction ?? '-') },
            { header: 'Where it is', render: (row) => (shipmentOf(row.id)?.status ?? 'not on its way yet') },
            { header: 'State', render: (row) => <Badge tone={tone(row.status)}>{row.status}</Badge> },
            { header: 'On the shop', render: (row) => (row.returnRequestStatus ?? '-') },
            {
              header: '',
              render: (row) => (
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" onClick={() => setSelected(row)}>Open</Button>
                  {row.status === 'Requested' ? (
                    <>
                      <Button onClick={async () => say(
                        await post('/returns/decide', { returnRequestId: row.id, decision: 'approve' }),
                        'The return is approved and the shopper has been told how to send it back.',
                      )}
                      >
                        Approve
                      </Button>
                      <Button variant="secondary" onClick={async () => say(
                        await post('/returns/decide', {
                          returnRequestId: row.id, decision: 'reject', reason: decision.reason,
                        }),
                        'The return is refused and the shopper has been told why.',
                      )}
                      >
                        Refuse
                      </Button>
                    </>
                  ) : null}
                </div>
              ),
            },
          ]}
          rows={returns?.returns ?? []}
          empty="Nothing has been sent back."
        />
        <div className="mt-4 max-w-xl">
          <Field label="Why refuse it" hint="A refusal always carries a reason.">
            <Input aria-label="Why refuse it" value={decision.reason} onChange={(e) => setDecision({ reason: e.target.value })} />
          </Field>
        </div>
      </Panel>

      {selected ? (
        <Panel title={`Return ${selected.customNumber ?? selected.id}`}>
          <Grid
            columns={[
              { header: 'What', render: (row) => row.label },
              { header: 'Detail', render: (row) => row.value },
            ]}
            rows={[
              { label: 'Order', value: selected.orderNumber },
              { label: 'Quantity', value: String(selected.quantity) },
              { label: 'Reason', value: selected.reasonForReturn ?? '-' },
              { label: 'Asked for', value: selected.requestedAction ?? '-' },
              { label: 'What the shopper said', value: selected.customerComments ?? '-' },
              { label: 'Where it goes', value: shipmentOf(selected.id)?.destination ?? 'not decided yet' },
              { label: 'Tracking', value: shipmentOf(selected.id)?.trackingReference ?? '-' },
              { label: 'Who pays the return', value: shipmentOf(selected.id)?.payer ?? 'not decided yet' },
            ]}
            empty="-"
          />
          <h3 className="mt-6 font-semibold">Record the inspection</h3>
          <div className="grid gap-4 md:grid-cols-5 items-end">
            <Field label="Where">
              <Input aria-label="Where" value={inspection.location} onChange={(e) => setInspection({ ...inspection, location: e.target.value })} />
            </Field>
            <Field label="Condition">
              <Select aria-label="Condition" value={inspection.conditionGrade} onChange={(e) => setInspection({ ...inspection, conditionGrade: e.target.value })}>
                {['AsNew', 'Used', 'Damaged', 'Unusable'].map((g) => <option key={g} value={g}>{g}</option>)}
              </Select>
            </Field>
            <Field label="How many we accept">
              <Input aria-label="How many we accept" value={inspection.acceptedQuantity} onChange={(e) => setInspection({ ...inspection, acceptedQuantity: e.target.value })} />
            </Field>
            <Field label="Put back into stock">
              <Select aria-label="Put back into stock" value={inspection.restock} onChange={(e) => setInspection({ ...inspection, restock: e.target.value })}>
                <option value="no">No</option>
                <option value="yes">Yes</option>
              </Select>
            </Field>
            <Button onClick={async () => say(
              await post('/returns/inspections', {
                returnRequestId: selected.id,
                location: inspection.location || null,
                conditionGrade: inspection.conditionGrade,
                acceptedQuantity: Number(inspection.acceptedQuantity || 0),
                notes: inspection.notes || null,
                restock: inspection.restock === 'yes',
              }),
              'The inspection is recorded. Where we accepted the item the refund has been asked for.',
            )}
            >
              Save the inspection
            </Button>
          </div>
          <Field label="Notes">
            <Textarea aria-label="Notes" rows={3} value={inspection.notes} onChange={(e) => setInspection({ ...inspection, notes: e.target.value })} />
          </Field>
          <Citation>
            Only a return that has arrived can be inspected, and the stock movement is posted by
            the inventory service, never from here.
          </Citation>
        </Panel>
      ) : null}

      <Panel title={`On their way back (${(shipments?.shipments ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Return', render: (row) => row.returnRequestId },
            { header: 'How', render: (row) => (row.type ?? 'not chosen yet') },
            { header: 'Model', render: (row) => (row.modelCode ?? '-') },
            { header: 'Who pays', render: (row) => (row.payer ?? '-') },
            { header: 'Where to', render: (row) => (row.destination ?? '-') },
            { header: 'Tracking', render: (row) => (row.trackingReference ?? '-') },
            { header: 'State', render: (row) => <Badge tone={tone(row.status)}>{row.status}</Badge> },
          ]}
          rows={shipments?.shipments ?? []}
          empty="Nothing is on its way back."
        />
        <Citation>Prototype default - decision T-MISS pending</Citation>
      </Panel>

      <Button variant="secondary" onClick={async () => say(
        await post('/returns/seller-response-task', {}),
        'Returns the seller did not answer in time have been dealt with as configured.',
      )}
      >
        Check the seller response times now
      </Button>
    </AdminPage>
  );
}

export function AdminCases() {
  const [cases, setCases] = useState(null);
  const [detail, setDetail] = useState(null);
  const [notice, setNotice] = useState(null);
  const [decision, setDecision] = useState({
    outcome: '', reasons: '', remedy: 'refund', amount: '',
  });
  const [external, setExternal] = useState({ body: '', outcome: '', reference: '' });

  const load = useCallback(() => {
    api.get('/returns/cases').then(setCases).catch(() => setCases({ cases: [] }));
  }, []);
  useEffect(() => { load(); }, [load]);

  const open = useCallback(async (id) => {
    const view = await api.get(`/returns/cases/${id}`).catch((err) => err.data ?? { ok: false });
    const messages = await api.get(`/returns/cases/${id}/messages`).catch(() => ({ messages: [] }));
    setDetail({ ...view, messages: messages.messages ?? [] });
  }, []);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
    if (detail?.case?.id) open(detail.case.id);
  };

  return (
    <AdminPage
      title="Cases"
      intro="Problems shoppers have raised: what happened, what we decided, and where each case stands."
    >
      {crumb({ label: 'Sales' }, { label: 'Cases' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {cases === null ? <Spinner /> : null}

      <Panel title={`The queue (${(cases?.cases ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Case', render: (row) => row.number },
            { header: 'Kind', render: (row) => row.type },
            { header: 'Order', render: (row) => (row.orderNumber ?? '-') },
            { header: 'Raised by', render: (row) => (row.raisedBy ?? '-') },
            { header: 'Priority', render: (row) => (row.priority ?? '-') },
            { header: 'Queue', render: (row) => (row.queue ?? '-') },
            { header: 'Level', render: (row) => (row.escalationLevelName ?? '-') },
            { header: 'State', render: (row) => <Badge tone={tone(row.status)}>{row.status}</Badge> },
            {
              header: '',
              render: (row) => (
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" onClick={() => open(row.id)}>Open</Button>
                  {row.status === 'Open' ? (
                    <Button onClick={async () => say(
                      await post('/returns/cases/take', { caseId: row.id }),
                      'The case is yours to work on.',
                    )}
                    >
                      Take it
                    </Button>
                  ) : null}
                </div>
              ),
            },
          ]}
          rows={cases?.cases ?? []}
          empty="No case is open."
        />
        <div className="flex flex-wrap gap-2 mt-4">
          <Button variant="secondary" onClick={async () => say(
            await post('/returns/sla-task', {}),
            'Cases past their due time have been escalated and the next level told.',
          )}
          >
            Check the due times now
          </Button>
          <Button variant="secondary" onClick={async () => say(
            await post('/returns/acceptance-task', {}),
            'Cases where the shopper has not answered are flagged for you.',
          )}
          >
            Check for silent shoppers
          </Button>
          <Button variant="secondary" onClick={async () => say(
            await post('/returns/case-job-task', {}),
            'Cases for lost or damaged deliveries have been opened.',
          )}
          >
            Open the cases waiting in the queue
          </Button>
        </div>
      </Panel>

      {detail?.ok === true ? (
        <Panel title={`Case ${detail.case.number}`}>
          <Grid
            columns={[
              { header: 'What', render: (row) => row.label },
              { header: 'Detail', render: (row) => row.value },
            ]}
            rows={[
              { label: 'Kind', value: detail.type },
              { label: 'State', value: detail.status },
              { label: 'Shopper', value: detail.parties.customer ?? '-' },
              { label: 'Seller', value: detail.parties.seller ?? '-' },
              { label: 'Working on it', value: detail.parties.staff ?? 'nobody yet' },
              { label: 'Order', value: detail.order?.orderNumber ?? '-' },
              { label: 'Answer due', value: detail.dueTimeUtc ? when(detail.dueTimeUtc) : 'no standard set' },
              { label: 'Ticket', value: detail.ticket?.number ?? '-' },
            ]}
            empty="-"
          />
          <h3 className="mt-6 font-semibold">Evidence</h3>
          <Grid
            columns={[
              { header: 'Kind', render: (row) => row.kind },
              { header: 'File', render: (row) => (row.downloadId ?? row.proofOfDeliveryId ?? '-') },
            ]}
            rows={detail.evidence ?? []}
            empty="No evidence yet."
          />
          <h3 className="mt-6 font-semibold">What has happened</h3>
          <Grid
            columns={[
              { header: 'Step', render: (row) => row.step },
              { header: 'Who', render: (row) => (row.actor ?? '-') },
              { header: 'When', render: (row) => when(row.at) },
            ]}
            rows={detail.log ?? []}
            empty="-"
          />
          <h3 className="mt-6 font-semibold">Messages</h3>
          <Grid
            columns={[
              { header: 'From', render: (row) => row.sender },
              { header: 'When', render: (row) => when(row.at) },
              { header: 'Message', render: (row) => row.body },
              {
                header: '',
                render: (row) => (row.hidden
                  ? <Badge tone="warning">hidden</Badge>
                  : (row.held ? <Badge>waiting for release</Badge> : null)),
              },
            ]}
            rows={detail.messages ?? []}
            empty="No message yet."
          />

          <h3 className="mt-6 font-semibold">Decide</h3>
          <div className="grid gap-4 md:grid-cols-4 items-end">
            <Field label="What we found">
              <Input aria-label="What we found" value={decision.outcome} onChange={(e) => setDecision({ ...decision, outcome: e.target.value })} />
            </Field>
            <Field label="What we offer">
              <Select aria-label="What we offer" value={decision.remedy} onChange={(e) => setDecision({ ...decision, remedy: e.target.value })}>
                {['refund', 'replacement', 'repair', 'none'].map((r) => <option key={r} value={r}>{r}</option>)}
              </Select>
            </Field>
            <Field label="Amount">
              <Input aria-label="Amount" value={decision.amount} onChange={(e) => setDecision({ ...decision, amount: e.target.value })} />
            </Field>
            <Button onClick={async () => say(
              await post('/returns/cases/decision', {
                caseId: detail.case.id,
                outcome: decision.outcome,
                reasons: decision.reasons || null,
                remedy: decision.remedy,
                amount: decision.amount === '' ? null : Number(decision.amount),
              }),
              'The shopper has been asked to accept or reject what we offered.',
            )}
            >
              Propose it
            </Button>
          </div>
          <Field label="Why">
            <Textarea aria-label="Why" rows={3} value={decision.reasons} onChange={(e) => setDecision({ ...decision, reasons: e.target.value })} />
          </Field>

          <h3 className="mt-6 font-semibold">Escalate</h3>
          <div className="grid gap-4 md:grid-cols-4 items-end">
            <Button variant="secondary" onClick={async () => say(
              await post('/returns/cases/escalate', { caseId: detail.case.id }),
              'The case has moved up a level.',
            )}
            >
              Up one level
            </Button>
            <Field label="Outside body">
              <Input aria-label="Outside body" value={external.body} onChange={(e) => setExternal({ ...external, body: e.target.value })} />
            </Field>
            <Button variant="secondary" onClick={async () => {
              const res = await post('/returns/cases/escalate-externally', {
                caseId: detail.case.id, body: external.body || null,
              });
              say(res, res?.ok === true
                ? `A case file (${res.caseFile.fileName}) has been prepared with everything on the case.`
                : 'Nothing was changed.');
            }}
            >
              Send it outside
            </Button>
            <Button variant="secondary" onClick={async () => say(
              await post('/returns/cases/external-outcome', {
                caseId: detail.case.id,
                outcome: external.outcome,
                reference: external.reference || null,
              }),
              'The outcome from outside has been recorded and the case is closed.',
            )}
            >
              Record their outcome
            </Button>
          </div>
          <div className="grid gap-4 md:grid-cols-2 mt-4">
            <Field label="What they decided">
              <Input aria-label="What they decided" value={external.outcome} onChange={(e) => setExternal({ ...external, outcome: e.target.value })} />
            </Field>
            <Field label="Their reference">
              <Input aria-label="Their reference" value={external.reference} onChange={(e) => setExternal({ ...external, reference: e.target.value })} />
            </Field>
          </div>
          <Citation>Prototype default - decision WF-ENG pending</Citation>
        </Panel>
      ) : null}
    </AdminPage>
  );
}

export function AdminReturnRules() {
  const [rules, setRules] = useState(null);
  const [models, setModels] = useState(null);
  const [destinations, setDestinations] = useState(null);
  const [feeRules, setFeeRules] = useState(null);
  const [issueTypes, setIssueTypes] = useState(null);
  const [sla, setSla] = useState(null);
  const [matrix, setMatrix] = useState(null);
  const [triage, setTriage] = useState(null);
  const [notice, setNotice] = useState(null);
  const [rule, setRule] = useState({
    scope: 'category', categoryId: '', returnable: 'no', windowDays: '', windowStart: 'order', conditions: '',
  });
  const [fee, setFee] = useState({ kind: 'Restocking', amount: '', percentage: '' });

  const load = useCallback(() => {
    api.get('/returns/rules').then(setRules).catch(() => setRules({ rules: [] }));
    api.get('/returns/shipping-models').then(setModels).catch(() => setModels({ models: [] }));
    api.get('/returns/destination-rules').then(setDestinations).catch(() => setDestinations({ rules: [] }));
    api.get('/returns/fee-rules').then(setFeeRules).catch(() => setFeeRules({ rules: [] }));
    api.get('/returns/issue-types').then(setIssueTypes).catch(() => setIssueTypes({ issueTypes: [] }));
    api.get('/returns/sla-policies').then(setSla).catch(() => setSla({ policies: [] }));
    api.get('/returns/escalation-matrix').then(setMatrix).catch(() => setMatrix({ levels: [] }));
    api.get('/returns/triage-rules').then(setTriage).catch(() => setTriage({ rules: [] }));
  }, []);
  useEffect(() => { load(); }, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  return (
    <AdminPage
      title="Return and case rules"
      intro="What may be returned and for how long, who pays the return, where it goes, which fees apply, and how a case is handled."
    >
      {crumb({ label: 'Configuration' }, { label: 'Return and case rules' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {rules === null ? <Spinner /> : null}

      <Panel title={`What may be returned (${(rules?.rules ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Covers', render: (row) => row.scope },
            { header: 'Which', render: (row) => (row.productId ?? row.vendorId ?? row.categoryId ?? 'everything') },
            { header: 'Returnable', render: (row) => (row.returnable ? 'yes' : 'no') },
            { header: 'For how long', render: (row) => (row.windowDays ? `${row.windowDays} days` : 'no limit') },
            { header: 'Counted from', render: (row) => row.windowStart },
            { header: 'Conditions', render: (row) => (row.conditions ?? '-') },
            {
              header: '',
              render: (row) => (
                <Button variant="secondary" onClick={async () => say(
                  await post('/returns/rules/delete', { ruleId: row.id }),
                  'The rule is gone.',
                )}
                >
                  Delete
                </Button>
              ),
            },
          ]}
          rows={rules?.rules ?? []}
          empty="No rule is configured, so the shop setting decides."
        />
        <div className="grid gap-4 md:grid-cols-6 items-end mt-4">
          <Field label="Covers">
            <Select aria-label="Covers" value={rule.scope} onChange={(e) => setRule({ ...rule, scope: e.target.value })}>
              {['product', 'seller', 'category', 'global'].map((s) => <option key={s} value={s}>{s}</option>)}
            </Select>
          </Field>
          <Field label="Which one">
            <Input aria-label="Which one" value={rule.categoryId} onChange={(e) => setRule({ ...rule, categoryId: e.target.value })} />
          </Field>
          <Field label="Returnable">
            <Select aria-label="Returnable" value={rule.returnable} onChange={(e) => setRule({ ...rule, returnable: e.target.value })}>
              <option value="yes">Yes</option>
              <option value="no">No</option>
            </Select>
          </Field>
          <Field label="For how many days">
            <Input aria-label="For how many days" value={rule.windowDays} onChange={(e) => setRule({ ...rule, windowDays: e.target.value })} />
          </Field>
          <Field label="Counted from">
            <Select aria-label="Counted from" value={rule.windowStart} onChange={(e) => setRule({ ...rule, windowStart: e.target.value })}>
              <option value="order">The order date</option>
              <option value="delivery">The delivery date</option>
            </Select>
          </Field>
          <Button onClick={async () => {
            const body = {
              scope: rule.scope,
              returnable: rule.returnable === 'yes',
              windowDays: rule.windowDays === '' ? null : Number(rule.windowDays),
              windowStart: rule.windowStart,
              conditions: rule.conditions || null,
            };
            if (rule.scope === 'category') body.categoryId = Number(rule.categoryId || 0);
            if (rule.scope === 'product') body.productId = Number(rule.categoryId || 0);
            if (rule.scope === 'seller') body.vendorId = Number(rule.categoryId || 0);
            say(await post('/returns/rules', body), 'The rule is saved.');
          }}
          >
            Save the rule
          </Button>
        </div>
        <Field label="Conditions the shopper must confirm">
          <Input aria-label="Conditions the shopper must confirm" value={rule.conditions} onChange={(e) => setRule({ ...rule, conditions: e.target.value })} />
        </Field>
        <Citation>
          A rule window may never be longer than the shop-wide return window, because that one is
          checked first.
        </Citation>
      </Panel>

      <Panel title={`Who pays the return (${(models?.models ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Model', render: (row) => row.code },
            { header: 'Name', render: (row) => (row.name ?? '-') },
            { header: 'Who pays', render: (row) => row.payer },
            { header: 'Pickup', render: (row) => (row.allowsPickup ? 'yes' : 'no') },
            { header: 'Drop-off', render: (row) => (row.allowsDropOff ? 'yes' : 'no') },
            { header: 'Label', render: (row) => (row.labelRequired ? 'yes' : 'no') },
          ]}
          rows={models?.models ?? []}
          empty="No model is configured."
        />
        <Citation>
          The Malawi Post models and the rules for choosing between them (its Table 10) have not
          been supplied, so the models here are prototype values.
        </Citation>
      </Panel>

      <Panel title={`Where a return goes (${(destinations?.rules ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Covers', render: (row) => row.scope },
            { header: 'Goes to', render: (row) => row.destinationType },
            { header: 'Which', render: (row) => (row.warehouseId ?? row.outletId ?? 'the seller') },
          ]}
          rows={destinations?.rules ?? []}
          empty="No destination rule is configured."
        />
      </Panel>

      <Panel title={`Fees (${(feeRules?.rules ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Fee', render: (row) => row.kind },
            { header: 'How much', render: (row) => (row.amount !== null && row.amount !== undefined ? row.amount : `${row.percentage}%`) },
            { header: 'For', render: (row) => (row.categoryId ?? row.vendorId ?? row.reasonId ?? 'everything') },
            { header: 'In force from', render: (row) => when(row.effectiveFromUtc) },
          ]}
          rows={feeRules?.rules ?? []}
          empty="No fee is charged on a return."
        />
        <div className="grid gap-4 md:grid-cols-4 items-end mt-4">
          <Field label="Fee">
            <Select aria-label="Fee" value={fee.kind} onChange={(e) => setFee({ ...fee, kind: e.target.value })}>
              <option value="Restocking">Restocking</option>
              <option value="ReturnDelivery">Return delivery</option>
            </Select>
          </Field>
          <Field label="Fixed amount">
            <Input aria-label="Fixed amount" value={fee.amount} onChange={(e) => setFee({ ...fee, amount: e.target.value })} />
          </Field>
          <Field label="Or a percentage">
            <Input aria-label="Or a percentage" value={fee.percentage} onChange={(e) => setFee({ ...fee, percentage: e.target.value })} />
          </Field>
          <Button onClick={async () => say(
            await post('/returns/fee-rules', {
              kind: fee.kind,
              amount: fee.amount === '' ? null : Number(fee.amount),
              percentage: fee.percentage === '' ? null : Number(fee.percentage),
            }),
            'The fee is saved, with today as the date it starts applying.',
          )}
          >
            Save the fee
          </Button>
        </div>
        <Citation>A fee never makes a refund negative: the lowest a refund goes is zero.</Citation>
      </Panel>

      <Panel title={`Kinds of problem (${(issueTypes?.issueTypes ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Code', render: (row) => row.code },
            { header: 'Name', render: (row) => row.name },
            { header: 'Case without a return', render: (row) => (row.allowsCaseWithoutReturn ? 'yes' : 'no, send a return') },
          ]}
          rows={issueTypes?.issueTypes ?? []}
          empty="No kind of problem is configured."
        />
      </Panel>

      <Panel title={`How long a case may take (${(sla?.policies ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Kind of case', render: (row) => row.caseType },
            { header: 'Category', render: (row) => (row.category ?? 'any') },
            { header: 'Measured', render: (row) => row.metric },
            { header: 'Hours', render: (row) => (row.hours ?? 'not set') },
            { header: 'Pauses for the shopper', render: (row) => (row.pauseWhenWaitingForCustomer ? 'yes' : 'no') },
            { header: 'When it is missed', render: (row) => (row.escalationAction ?? 'notify') },
          ]}
          rows={sla?.policies ?? []}
          empty="No standard is set."
        />
        <Citation>The clock itself is kept by the service-level component of the support module.</Citation>
      </Panel>

      <Panel title={`Who a case goes to next (${(matrix?.levels ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Level', render: (row) => row.level },
            { header: 'Name', render: (row) => row.name },
            { header: 'Goes to', render: (row) => (row.assigneeRole ?? (row.external ? 'an outside body' : '-')) },
            { header: 'Outside the shop', render: (row) => (row.external ? 'yes' : 'no') },
          ]}
          rows={matrix?.levels ?? []}
          empty="No level is configured."
        />
        <Citation>
          The Malawi Post levels follow its complaints policy, which has not been supplied.
        </Citation>
      </Panel>

      <Panel title={`Triage (${(triage?.rules ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Kind of problem', render: (row) => (row.issueTypeCode ?? 'any') },
            { header: 'Order above', render: (row) => (row.orderValueAbove ?? '-') },
            { header: 'Priority', render: (row) => row.priority },
            { header: 'Queue', render: (row) => row.queue },
          ]}
          rows={triage?.rules ?? []}
          empty="No triage rule is configured."
        />
      </Panel>
    </AdminPage>
  );
}

export function AdminReturnsReport() {
  const [period, setPeriod] = useState({ from: '', to: '' });
  const [report, setReport] = useState(null);
  const [notice, setNotice] = useState(null);

  const run = useCallback(async () => {
    const query = [
      period.from ? `from=${period.from}` : null,
      period.to ? `to=${period.to}` : null,
    ].filter(Boolean).join('&');
    const out = await api.get(`/returns/report${query ? `?${query}` : ''}`)
      .catch((err) => err.data ?? { ok: false });
    setReport(out);
  }, [period]);
  useEffect(() => { run(); }, [run]);

  return (
    <AdminPage
      title="Returns and disputes"
      intro="How much comes back, why, how long a case takes to settle, and how they end."
    >
      {crumb({ label: 'Reports' }, { label: 'Returns and disputes' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      <Panel title="The period">
        <div className="grid gap-4 md:grid-cols-3 items-end">
          <Field label="From">
            <Input aria-label="From" type="date" value={period.from} onChange={(e) => setPeriod({ ...period, from: e.target.value })} />
          </Field>
          <Field label="To">
            <Input aria-label="To" type="date" value={period.to} onChange={(e) => setPeriod({ ...period, to: e.target.value })} />
          </Field>
          <Button variant="secondary" onClick={async () => {
            const res = await post('/returns/report-task', {});
            setNotice(res?.generated === true
              ? { tone: 'success', text: 'The report for the configured period has been produced and stored.' }
              : { tone: 'warning', text: res?.note ?? 'No report period is configured.' });
          }}
          >
            Produce the scheduled report
          </Button>
        </div>
      </Panel>

      {report === null ? <Spinner /> : null}
      {report?.denied === true ? <Alert tone="warning">{report.message}</Alert> : null}
      {report?.ok === true ? (
        <>
          <Panel title="How much comes back">
            <Grid
              columns={[
                { header: 'Measure', render: (row) => row.label },
                { header: 'Value', render: (row) => row.value },
              ]}
              rows={[
                { label: 'Return rate', value: `${report.returnRate}%` },
                { label: 'Average time to settle a case', value: report.resolutionTimeHours === null ? 'nothing settled yet' : `${report.resolutionTimeHours} hours` },
              ]}
              empty="-"
            />
            <Citation>{report.returnRateDefinition}</Citation>
          </Panel>
          <Panel title="Why things come back">
            <Grid
              columns={[
                { header: 'Reason', render: (row) => row.reason },
                { header: 'Returns', render: (row) => row.count },
              ]}
              rows={Object.entries(report.returnsByReason ?? {}).map(([reason, count]) => ({ reason, count }))}
              empty="Nothing came back in this period."
            />
          </Panel>
          <Panel title="How cases ended">
            <Grid
              columns={[
                { header: 'Outcome', render: (row) => row.outcome },
                { header: 'Cases', render: (row) => row.count },
              ]}
              rows={Object.entries(report.outcomes ?? {}).map(([outcome, count]) => ({ outcome, count }))}
              empty="No case was opened in this period."
            />
            <pre className="mt-4 whitespace-pre-wrap text-xs bg-gray-50 dark:bg-gray-800 p-3 rounded">
              {report.excel}
            </pre>
          </Panel>
        </>
      ) : null}
    </AdminPage>
  );
}
