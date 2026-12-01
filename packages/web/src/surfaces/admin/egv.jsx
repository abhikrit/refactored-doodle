// nopCommerce administration - the e-Government screens of PRD-EGV section 11.1:
//   Admin (agency scope): the application queue and review; agency users and roles; the workflow
//                         per service
//   Admin:                remittance lines, batches, agency reports and connector status
//   Outlet / agent:       appointment check-in and document collection hand-over
// Native admin patterns only: panel, grid, search panel, tab strip and the button bar.

import React, { useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, Field, Grid, Input, KeyValue, Panel, Select, Spinner,
  StatTile, Tabs,
} from '../../ui/nop/kit.jsx';

const crumb = (group, ...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: group }, ...items]} />
);

const TONE = {
  AwaitingFee: 'slate',
  UnderReview: 'blue',
  ResubmissionRequested: 'amber',
  Approved: 'green',
  Rejected: 'red',
  Issued: 'blue',
  Closed: 'green',
  Cancelled: 'slate',
  Uploaded: 'slate',
  Accepted: 'green',
  Replaced: 'slate',
  Due: 'amber',
  Batched: 'blue',
  Remitted: 'blue',
  Confirmed: 'green',
  Reversed: 'slate',
  Queued: 'slate',
  Acknowledged: 'green',
  Failed: 'red',
  Retrying: 'amber',
};
const tone = (value) => TONE[value] ?? 'slate';

/* --------------------------------------------- the application queue and review ----------- */

export function AdminEgovApplications() {
  const [queue, setQueue] = useState(null);
  const [status, setStatus] = useState('');
  const [selected, setSelected] = useState(null);
  const [detail, setDetail] = useState(null);
  const [reason, setReason] = useState('');
  const [reference, setReference] = useState('');
  const [message, setMessage] = useState(null);

  const load = () => {
    api.get(`/egov/applications/queue${status ? `?status=${status}` : ''}`).then(setQueue).catch(() => {});
  };
  useEffect(load, [status]);
  useEffect(() => {
    if (!selected) { setDetail(null); return; }
    api.get(`/egov/applications/${selected}`).then(setDetail).catch(() => {});
  }, [selected, message]);

  const act = async (path, body = {}) => {
    const out = await api.post(`/egov/applications/${selected}${path}`, body);
    setMessage(out.ok === true
      ? `Application ${selected} is now ${out.application?.status ?? 'updated'}.`
      : (out.message ?? 'The step was refused.'));
    load();
  };
  const decide = async (documentId, decision) => {
    const out = await api.post(`/egov/documents/${documentId}/decide`, { decision, reason: reason || null });
    setMessage(out.ok === true ? `The document was ${decision.toLowerCase()}.` : out.message);
    setMessage((m) => m);
    setDetail(null);
    setSelected(selected);
    load();
  };

  return (
    <AdminPage
      title="Applications"
      breadcrumb={crumb('Sales', { label: 'e-Government applications' })}
      intro="Every application of your agency, with its documents, its decisions and its history. An application is approved only once every required document is accepted."
    >
      {message && <Alert tone="info" title="Application">{message}</Alert>}
      <Panel>
        <Field label="Status">
          <Select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All</option>
            {['AwaitingFee', 'UnderReview', 'ResubmissionRequested', 'Approved', 'Rejected', 'Issued', 'Closed', 'Cancelled']
              .map((s) => <option key={s} value={s}>{s}</option>)}
          </Select>
        </Field>
      </Panel>
      <Panel bodyClass="p-0" subtitle={queue?.scopedToAgency ? `agency ${queue.scopedToAgency}` : 'every agency'}>
        {!queue ? <Spinner /> : (
          <Grid
            dense
            columns={[
              { key: 'id', header: 'Application', align: 'right' },
              { key: 'status', header: 'Status', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
              { key: 'productId', header: 'Service', align: 'right' },
              { key: 'vendorId', header: 'Agency', align: 'right' },
              { key: 'createdOnUtc', header: 'Submitted' },
              {
                key: 'actions',
                header: '',
                render: (r) => <Button size="sm" onClick={() => setSelected(r.id)}>Review</Button>,
              },
            ]}
            rows={queue.applications ?? []}
            rowKey={(r) => r.id}
          />
        )}
      </Panel>
      {selected && detail?.ok && (
        <>
          <Panel title={`Application ${selected}`} subtitle={detail.application.statusText}>
            <KeyValue rows={[
              ['Status', detail.application.status],
              ['Fee', detail.application.feeAmount],
              ['Issued reference', detail.application.issuedReference ?? 'not issued'],
              ['Appointment', detail.appointment ? `booking ${detail.appointment.bookingId}` : 'none'],
              ['Shipment', detail.shipment ? `${detail.shipment.trackingNumber ?? 'no tracking number'} (${detail.shipment.status ?? '-'})` : 'none'],
              ['Workflow case', detail.application.workflowCaseId ?? 'none'],
            ]}
            />
            <Alert tone="warning" title="Prototype default - decision WF-ENG pending">
              The workflow engine is not decided yet, so an application runs the steps the service
              names without the engine's own screens.
            </Alert>
          </Panel>
          <Panel title="Documents" bodyClass="p-0">
            <Grid
              dense
              columns={[
                { key: 'name', header: 'Document' },
                { key: 'version', header: 'Version', align: 'right' },
                { key: 'status', header: 'Status', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
                { key: 'reason', header: 'Reason', render: (r) => r.reason ?? '-' },
                {
                  key: 'actions',
                  header: '',
                  render: (r) => (r.status === 'Uploaded' ? (
                    <span className="flex gap-1">
                      <Button size="sm" onClick={() => decide(r.id, 'Accepted')}>Accept</Button>
                      <Button size="sm" onClick={() => decide(r.id, 'Rejected')}>Reject</Button>
                    </span>
                  ) : null),
                },
              ]}
              rows={detail.documents ?? []}
              rowKey={(r) => r.id}
            />
            <div className="p-3 border-t border-nop-border grid gap-3 sm:grid-cols-2">
              <Field label="Reason (required to reject or ask for a new copy)">
                <Input aria-label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} />
              </Field>
              <Field label="Issued document reference">
                <Input aria-label="Issued document reference" value={reference} onChange={(e) => setReference(e.target.value)} />
              </Field>
            </div>
            <div className="px-3 pb-3 flex flex-wrap gap-2">
              <Button onClick={() => act('/request-resubmission', { documentId: (detail.documents ?? []).find((d) => d.status === 'Rejected')?.id, reason })}>
                Ask for a new copy
              </Button>
              <Button onClick={() => act('/approve')}>Approve</Button>
              <Button onClick={() => act('/reject', { reason })}>Reject</Button>
              <Button onClick={() => act('/issue', { issuedReference: reference })}>Record the issue</Button>
            </div>
          </Panel>
          <Panel title="History" bodyClass="p-0">
            <Grid
              dense
              columns={[
                { key: 'atUtc', header: 'When' },
                { key: 'status', header: 'Status' },
                { key: 'reason', header: 'Reason', render: (r) => r.reason ?? r.note ?? '-' },
                { key: 'by', header: 'By', render: (r) => r.by ?? '-' },
              ]}
              rows={detail.history ?? []}
              rowKey={(r, i) => `${r.atUtc}-${i}`}
            />
          </Panel>
        </>
      )}
    </AdminPage>
  );
}

/* ---------------------------------------------- agency users, roles and the workflow ------ */

export function AdminEgovAgency() {
  const [users, setUsers] = useState(null);
  const [services, setServices] = useState(null);
  const [agencies, setAgencies] = useState(null);
  const [rolePack, setRolePack] = useState(null);
  const [form, setForm] = useState({ email: '', firstName: '', lastName: '', roles: 'AgencyOfficer' });
  const [workflow, setWorkflow] = useState({ productId: '', workflowDefinitionCode: '', workflowVersion: '' });
  const [message, setMessage] = useState(null);
  const [tab, setTab] = useState('users');

  const load = () => {
    api.get('/egov/agencies/users').then(setUsers).catch(() => {});
    api.get('/egov/services/admin').then(setServices).catch(() => {});
    api.get('/egov/agencies').then(setAgencies).catch(() => {});
    api.get('/egov/agencies/role-pack').then(setRolePack).catch(() => {});
  };
  useEffect(load, []);

  const saveUser = async () => {
    const out = await api.post('/egov/agencies/users', { ...form, roles: [form.roles] });
    setMessage(out.ok ? `${form.email} was saved for agency ${out.user.vendorId}.` : out.message);
    load();
  };
  const deactivate = async (customerId) => {
    const out = await api.post('/egov/agencies/users/deactivate', { customerId });
    setMessage(out.ok ? 'The user was deactivated.' : out.message);
    load();
  };
  const assign = async () => {
    const out = await api.post(`/egov/services/${workflow.productId}/workflow`, {
      workflowDefinitionCode: workflow.workflowDefinitionCode,
      workflowVersion: workflow.workflowVersion ? Number(workflow.workflowVersion) : undefined,
    });
    setMessage(out.ok ? `New applications follow version ${out.newApplicationsUse}.` : out.message);
    load();
  };

  return (
    <AdminPage
      title="Agency"
      breadcrumb={crumb('Customers', { label: 'Agency users and services' })}
      intro="Your agency's users and the workflow each of your services follows. A user you add belongs to your agency, and only the officer and administrator roles can be given."
    >
      {message && <Alert tone="info" title="Agency">{message}</Alert>}
      <Tabs
        active={tab}
        onChange={setTab}
        tabs={[
          { id: 'users', label: 'Users and roles' },
          { id: 'workflow', label: 'Workflow per service' },
          { id: 'agencies', label: 'Agencies' },
        ]}
      />
      {tab === 'users' && (
        <>
          <Panel bodyClass="p-0" subtitle={users?.scopedToAgency ? `agency ${users.scopedToAgency}` : 'every agency'}>
            {!users ? <Spinner /> : (
              <Grid
                dense
                columns={[
                  { key: 'email', header: 'User' },
                  { key: 'roles', header: 'Roles', render: (r) => (r.roles ?? []).join(', ') },
                  { key: 'vendorId', header: 'Agency', align: 'right' },
                  { key: 'active', header: 'Active', render: (r) => <Badge tone={r.active ? 'green' : 'slate'}>{r.active ? 'yes' : 'no'}</Badge> },
                  {
                    key: 'actions',
                    header: '',
                    render: (r) => (r.active ? <Button size="sm" onClick={() => deactivate(r.id)}>Deactivate</Button> : null),
                  },
                ]}
                rows={users.users ?? []}
                rowKey={(r) => r.id}
              />
            )}
          </Panel>
          <Panel title="Add a user">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="E-mail"><Input aria-label="E-mail" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
              <Field label="First name"><Input aria-label="First name" value={form.firstName} onChange={(e) => setForm({ ...form, firstName: e.target.value })} /></Field>
              <Field label="Last name"><Input aria-label="Last name" value={form.lastName} onChange={(e) => setForm({ ...form, lastName: e.target.value })} /></Field>
              <Field label="Role">
                <Select aria-label="Role" value={form.roles} onChange={(e) => setForm({ ...form, roles: e.target.value })}>
                  {(users?.assignableRoles ?? ['AgencyOfficer', 'AgencyAdmin']).map((r) => <option key={r} value={r}>{r}</option>)}
                </Select>
              </Field>
            </div>
            <Button onClick={saveUser}>Save</Button>
          </Panel>
          {rolePack && (
            <Panel title="What the role pack grants" subtitle={rolePack.appliedBy} bodyClass="p-0">
              <Grid
                dense
                columns={[
                  { key: 'permission', header: 'Permission' },
                  { key: 'role', header: 'Role' },
                ]}
                rows={rolePack.grants ?? []}
                rowKey={(r, i) => `${r.permission}-${r.role}-${i}`}
              />
            </Panel>
          )}
        </>
      )}
      {tab === 'workflow' && (
        <>
          <Panel bodyClass="p-0">
            {!services ? <Spinner /> : (
              <Grid
                dense
                columns={[
                  { key: 'id', header: 'Service', align: 'right' },
                  { key: 'name', header: 'Name' },
                  { key: 'fee', header: 'Fee', align: 'right' },
                  { key: 'published', header: 'Published', render: (r) => (r.published ? 'yes' : 'no') },
                ]}
                rows={services.services ?? []}
                rowKey={(r) => r.id}
              />
            )}
          </Panel>
          <Panel title="Assign a workflow">
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Service">
                <Select aria-label="Service" value={workflow.productId} onChange={(e) => setWorkflow({ ...workflow, productId: e.target.value })}>
                  <option value="">Select a service</option>
                  {(services?.services ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </Select>
              </Field>
              <Field label="Definition code">
                <Input aria-label="Definition code" value={workflow.workflowDefinitionCode} onChange={(e) => setWorkflow({ ...workflow, workflowDefinitionCode: e.target.value })} />
              </Field>
              <Field label="Version">
                <Input aria-label="Version" value={workflow.workflowVersion} onChange={(e) => setWorkflow({ ...workflow, workflowVersion: e.target.value })} />
              </Field>
            </div>
            <Button onClick={assign}>Assign</Button>
            <Alert tone="warning" title="Prototype default - decision WF-ENG pending">
              A service follows the workflow version you assign here; an application already
              submitted keeps the version it started with.
            </Alert>
          </Panel>
        </>
      )}
      {tab === 'agencies' && (
        <Panel bodyClass="p-0">
          {!agencies ? <Spinner /> : (
            <Grid
              dense
              columns={[
                { key: 'id', header: 'Vendor', align: 'right' },
                { key: 'name', header: 'Agency' },
                { key: 'email', header: 'E-mail' },
                { key: 'active', header: 'Active', render: (r) => (r.active ? 'yes' : 'no') },
              ]}
              rows={agencies}
              rowKey={(r) => r.id}
            />
          )}
        </Panel>
      )}
    </AdminPage>
  );
}

/* --------------------------------------- remittance lines, batches and agency reports ----- */

export function AdminEgovRemittance() {
  const [lines, setLines] = useState(null);
  const [batches, setBatches] = useState(null);
  const [notifications, setNotifications] = useState(null);
  const [report, setReport] = useState(null);
  const [vendorId, setVendorId] = useState('');
  const [agencies, setAgencies] = useState(null);
  const [paymentReference, setPaymentReference] = useState('');
  const [message, setMessage] = useState(null);
  const [tab, setTab] = useState('lines');

  const load = () => {
    api.get(`/egov/remittance/lines${vendorId ? `?vendorId=${vendorId}` : ''}`).then(setLines).catch(() => {});
    api.get(`/egov/remittance/batches${vendorId ? `?vendorId=${vendorId}` : ''}`).then(setBatches).catch(() => {});
    api.get('/egov/remittance/notifications').then(setNotifications).catch(() => {});
    api.get('/egov/agencies').then(setAgencies).catch(() => {});
  };
  useEffect(load, [vendorId]);

  const createBatch = async () => {
    const out = await api.post('/egov/remittance/batches', { vendorId: Number(vendorId) });
    setMessage(out.ok ? `Batch ${out.batch.id} holds ${out.lines.length} lines, ${out.total} in total.` : out.message);
    load();
  };
  const remit = async (batchId) => {
    const out = await api.post(`/egov/remittance/batches/${batchId}/remit`, { paymentReference });
    setMessage(out.ok ? `Batch ${batchId} is remitted.` : out.message);
    load();
  };
  const confirm = async (batchId) => {
    const out = await api.post(`/egov/remittance/batches/${batchId}/confirm`, { source: 'manual' });
    setMessage(out.ok ? `Batch ${batchId} is confirmed by the agency.` : out.message);
    load();
  };
  const runNotifications = async () => {
    const out = await api.post('/egov/remittance/notifications/run', {});
    setMessage(`${out.sent ?? 0} fee notifications were acknowledged; ${(out.failed ?? []).length} failed.`);
    load();
  };
  const runReport = async () => {
    const out = await api.get(`/egov/remittance/report${vendorId ? `?vendorId=${vendorId}` : ''}`);
    setReport(out.ok ? out : null);
    if (out.ok !== true) setMessage(out.message);
  };

  return (
    <AdminPage
      title="Fee collection and remittance"
      breadcrumb={crumb('Reports', { label: 'e-Government fees' })}
      intro="What was collected for each agency, what has been batched and remitted, and what the agency has confirmed. A refund before batching reverses the line; a refund after remittance creates a recovery line."
    >
      {message && <Alert tone="info" title="Remittance">{message}</Alert>}
      <Panel>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Agency">
            <Select aria-label="Agency" value={vendorId} onChange={(e) => setVendorId(e.target.value)}>
              <option value="">Every agency</option>
              {(agencies ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </Select>
          </Field>
          <Field label="Payment reference">
            <Input aria-label="Payment reference" value={paymentReference} onChange={(e) => setPaymentReference(e.target.value)} />
          </Field>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={createBatch} disabled={!vendorId}>Create a batch</Button>
          <Button onClick={runNotifications}>Send the fee notifications</Button>
          <Button onClick={runReport}>Run the report</Button>
        </div>
      </Panel>
      <Tabs
        active={tab}
        onChange={setTab}
        tabs={[
          { id: 'lines', label: 'Lines' },
          { id: 'batches', label: 'Batches' },
          { id: 'connector', label: 'Connector status' },
          { id: 'report', label: 'Agency report' },
        ]}
      />
      {tab === 'lines' && (
        <Panel bodyClass="p-0">
          {!lines ? <Spinner /> : (
            <Grid
              dense
              columns={[
                { key: 'id', header: 'Line', align: 'right' },
                { key: 'vendorId', header: 'Agency', align: 'right' },
                { key: 'applicationId', header: 'Application', align: 'right' },
                { key: 'type', header: 'Type' },
                { key: 'amount', header: 'Amount', align: 'right' },
                { key: 'status', header: 'Status', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
                { key: 'batchId', header: 'Batch', align: 'right', render: (r) => r.batchId ?? '-' },
              ]}
              rows={lines}
              rowKey={(r) => r.id}
            />
          )}
        </Panel>
      )}
      {tab === 'batches' && (
        <Panel bodyClass="p-0">
          {!batches ? <Spinner /> : (
            <Grid
              dense
              columns={[
                { key: 'id', header: 'Batch', align: 'right' },
                { key: 'vendorId', header: 'Agency', align: 'right' },
                { key: 'lineCount', header: 'Lines', align: 'right' },
                { key: 'total', header: 'Total', align: 'right' },
                { key: 'paymentReference', header: 'Payment reference', render: (r) => r.paymentReference ?? '-' },
                { key: 'confirmedOnUtc', header: 'Confirmed', render: (r) => r.confirmedOnUtc ?? '-' },
                {
                  key: 'actions',
                  header: '',
                  render: (r) => (
                    <span className="flex gap-1">
                      {!r.paymentReference && <Button size="sm" onClick={() => remit(r.id)}>Remit</Button>}
                      {r.paymentReference && !r.confirmedOnUtc && <Button size="sm" onClick={() => confirm(r.id)}>Confirm</Button>}
                    </span>
                  ),
                },
              ]}
              rows={batches}
              rowKey={(r) => r.id}
            />
          )}
        </Panel>
      )}
      {tab === 'connector' && (
        <Panel bodyClass="p-0" subtitle="the fee notifications queued for each agency system">
          {!notifications ? <Spinner /> : (
            <Grid
              dense
              columns={[
                { key: 'systemName', header: 'Agency system' },
                { key: 'applicationId', header: 'Application', align: 'right' },
                { key: 'amount', header: 'Amount', align: 'right' },
                { key: 'status', header: 'Status', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
                { key: 'attempts', header: 'Attempts', align: 'right' },
                { key: 'lastError', header: 'Last error', render: (r) => r.lastError ?? '-' },
              ]}
              rows={notifications}
              rowKey={(r) => r.id}
            />
          )}
        </Panel>
      )}
      {tab === 'report' && (
        <>
          {report && (
            <div className="grid gap-3 sm:grid-cols-4">
              <StatTile label="Collected" value={report.totals.collected} />
              <StatTile label="Refunded" value={report.totals.refunded} />
              <StatTile label="Remitted" value={report.totals.remitted} />
              <StatTile label="Outstanding" value={report.totals.outstanding} />
            </div>
          )}
          <Panel bodyClass="p-0" subtitle={report?.format ? `${report.format.fileType} with ${(report.format.columns ?? []).length} columns` : 'run the report to see it'}>
            {report ? (
              <Grid
                dense
                columns={[
                  { key: 'agencyId', header: 'Agency', align: 'right' },
                  { key: 'service', header: 'Service' },
                  { key: 'applicationReference', header: 'Application', align: 'right' },
                  { key: 'amount', header: 'Amount', align: 'right' },
                  { key: 'status', header: 'Status', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
                ]}
                rows={report.rows ?? []}
                rowKey={(r, i) => `${r.applicationReference}-${i}`}
              />
            ) : null}
          </Panel>
        </>
      )}
    </AdminPage>
  );
}

/* --------------------------------------------- the outlet counter: check-in and hand-over -- */

export function AdminEgovOutlet() {
  const [applicationId, setApplicationId] = useState('');
  const [shipmentId, setShipmentId] = useState('');
  const [identityCheck, setIdentityCheck] = useState('');
  const [detail, setDetail] = useState(null);
  const [message, setMessage] = useState(null);

  const open = async () => {
    const out = await api.get(`/egov/applications/${applicationId}`);
    setDetail(out.ok ? out : null);
    if (out.ok !== true) setMessage(out.message);
  };
  const checkIn = async () => {
    const out = await api.post('/egov/appointments/check-in', { applicationId: Number(applicationId) });
    setMessage(out.ok ? `Checked in at ${out.checkedInOnUtc} by ${out.checkedInBy}.` : out.message);
    open();
  };
  const ready = async () => {
    const out = await api.post('/egov/delivery/ready-for-collection', { shipmentId: Number(shipmentId) });
    setMessage(out.ok ? 'The document is ready for collection and the customer was told.' : out.message);
  };
  const handOver = async () => {
    const out = await api.post('/egov/delivery/confirm', { shipmentId: Number(shipmentId), identityCheck });
    setMessage(out.ok ? `Handed over; application ${(out.closedApplications ?? []).join(', ')} is closed.` : out.message);
  };

  return (
    <AdminPage
      title="e-Government counter"
      breadcrumb={crumb('Sales', { label: 'e-Government counter' })}
      intro="Check in a booked appointment, mark a document ready for collection, and hand it over against the identity check the service requires."
    >
      {message && <Alert tone="info" title="Counter">{message}</Alert>}
      <Panel title="Appointment check-in">
        <Field label="Application">
          <Input aria-label="Application" value={applicationId} onChange={(e) => setApplicationId(e.target.value)} />
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button onClick={open}>Open</Button>
          <Button onClick={checkIn} disabled={!applicationId}>Check in</Button>
        </div>
        {detail && (
          <KeyValue rows={[
            ['Status', detail.application.status],
            ['Appointment', detail.appointment ? `booking ${detail.appointment.bookingId} (${detail.appointment.status})` : 'none'],
            ['Shipment', detail.shipment ? `${detail.shipment.trackingNumber ?? '-'} (${detail.shipment.status ?? '-'})` : 'none'],
          ]}
          />
        )}
      </Panel>
      <Panel title="Document collection">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Shipment">
            <Input aria-label="Shipment" value={shipmentId} onChange={(e) => setShipmentId(e.target.value)} />
          </Field>
          <Field label="Identity check">
            <Input aria-label="Identity check" value={identityCheck} onChange={(e) => setIdentityCheck(e.target.value)} />
          </Field>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={ready} disabled={!shipmentId}>Ready for collection</Button>
          <Button onClick={handOver} disabled={!shipmentId}>Hand over</Button>
        </div>
      </Panel>
    </AdminPage>
  );
}
