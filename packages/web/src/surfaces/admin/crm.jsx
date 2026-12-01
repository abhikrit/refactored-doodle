// nopCommerce administration - PRD-CRM section 11.1:
//
//   Admin | Ticket queues and ticket view (notes, history, links, merge, escalate, call log,
//           ready-made answers) | CRM-001, CRM-002, CRM-006, CRM-014
//   Admin | Agent 360-degree view | CRM-003
//   Admin | Complaints queue and escalation matrix | CRM-004
//   Admin | Support dashboard, complaint trends, early-warning rules | CRM-005
//   Admin | Ready-made answers and approval; knowledge-base categories | CRM-007
//   Admin | Fraud referrals | CRM-010
//   Admin | Experience feedback | CRM-011
//   Admin | Categories, issue types, routing rules, SLA policies, mailboxes, channel directory
//           | CRM-002, CRM-012, CRM-014
//   Admin | Account manager assignment | CRM-015
//
// The help desk itself is a licensed plugin (P-2): these pages are the in-house equivalent behind
// the same adapter (IC-CRM-01), so the screens follow the native admin grid and panel patterns.

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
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
const get = (path, fallback) => api.get(path).catch(() => fallback);

const ticketTone = (status) => {
  if (['Resolved', 'Closed'].includes(status)) return 'success';
  if (['Escalated', 'AwaitingCustomer'].includes(status)) return 'warning';
  return 'default';
};

/* ============================== the ticket queue and the ticket view ================== */

export function AdminSupportTickets() {
  const [tickets, setTickets] = useState(null);
  const [open, setOpen] = useState(null);
  const [detail, setDetail] = useState(null);
  const [history, setHistory] = useState(null);
  const [answers, setAnswers] = useState(null);
  const [notice, setNotice] = useState(null);
  const [filter, setFilter] = useState({ status: '', channel: '' });
  const [reply, setReply] = useState({ body: '', internal: false });
  const [call, setCall] = useState({ caller: '', phone: '', notes: '', durationMinutes: '' });
  const [assign, setAssign] = useState({ agent: '', department: '' });
  const [merge, setMerge] = useState({ targetId: '' });
  const [escalate, setEscalate] = useState({ reason: '' });
  const TICKET_TABS = [
    { id: 'Conversation', label: 'Conversation' },
    { id: 'History', label: 'History' },
    { id: 'Links', label: 'Links' },
    { id: 'Actions', label: 'Actions' },
  ];
  const [active, setActive] = useTabs(TICKET_TABS, 'Conversation');

  const load = useCallback(() => {
    get('/support/tickets', { tickets: [] }).then(setTickets);
    get('/support/answers', { answers: [] }).then(setAnswers);
  }, []);
  useEffect(() => { load(); }, [load]);

  const openTicket = useCallback((id) => {
    setOpen(id);
    get(`/support/tickets/${id}`, null).then(setDetail);
    get(`/support/tickets/${id}/history`, null).then(setHistory);
  }, []);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
    if (open) openTicket(open);
  };

  const rows = (tickets?.tickets ?? []).filter((t) => (filter.status === '' || t.status === filter.status)
    && (filter.channel === '' || t.channel === filter.channel));

  return (
    <AdminPage
      title="Support tickets"
      intro="Everything a shopper has asked us, whichever way they asked it, and what we did about it."
    >
      {crumb({ label: 'Customers' }, { label: 'Support tickets' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {tickets === null ? <Spinner /> : null}

      <Panel title="Find a ticket">
        <div className="grid gap-4 md:grid-cols-3 items-end">
          <Field label="Status">
            <Select aria-label="Status" value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value })}>
              <option value="">All</option>
              {['New', 'Open', 'AwaitingCustomer', 'Escalated', 'Resolved', 'Closed', 'Merged']
                .map((s) => <option key={s} value={s}>{s}</option>)}
            </Select>
          </Field>
          <Field label="Channel">
            <Select aria-label="Channel" value={filter.channel} onChange={(e) => setFilter({ ...filter, channel: e.target.value })}>
              <option value="">All</option>
              {['Web form', 'E-mail', 'Phone', 'WhatsApp', 'WeChat', 'Chat', 'Outlet', 'Issue form']
                .map((s) => <option key={s} value={s}>{s}</option>)}
            </Select>
          </Field>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => setFilter({ status: '', channel: '' })}>Clear</Button>
            <Button variant="secondary" onClick={async () => say(await post('/support/auto-close-task'), 'The close task has run.')}>
              Run the close task
            </Button>
          </div>
        </div>
      </Panel>

      <Panel title={`Tickets (${rows.length})`}>
        <Grid
          columns={[
            { header: 'Number', render: (row) => row.number },
            { header: 'Subject', render: (row) => row.subject },
            { header: 'Shopper', render: (row) => (row.customerEmail ?? row.customerPhone ?? '-') },
            { header: 'Channel', render: (row) => row.channel },
            { header: 'Queue', render: (row) => (row.department ?? 'not assigned') },
            { header: 'With', render: (row) => (row.assignedAgent ?? 'nobody yet') },
            { header: 'Priority', render: (row) => (row.priority ?? '-') },
            {
              header: 'Status',
              render: (row) => (
                <div className="flex items-center gap-2">
                  <Badge tone={ticketTone(row.status)}>{row.status}</Badge>
                  {row.breached === true ? <Badge tone="warning">missed its time</Badge> : null}
                </div>
              ),
            },
            { header: 'Last update', render: (row) => when(row.lastUpdatedOnUtc) },
            {
              header: '',
              render: (row) => <Button variant="secondary" onClick={() => openTicket(row.id)}>Open</Button>,
            },
          ]}
          rows={rows}
          empty="No ticket matches."
        />
      </Panel>

      {detail?.ticket ? (
        <Panel
          title={`${detail.ticket.number} - ${detail.ticket.subject}`}
          footer={<Citation>The help desk is a licensed plugin; this is the in-house equivalent behind the same adapter.</Citation>}
        >
          <KeyValue rows={[
            ['Shopper', detail.ticket.customerEmail ?? detail.ticket.customerPhone ?? '-'],
            ['Channel', detail.ticket.channel],
            ['Category', detail.ticket.category ?? '-'],
            ['Type', detail.ticket.type ?? '-'],
            ['Queue', detail.ticket.department ?? 'not assigned'],
            ['With', detail.ticket.assignedAgent ?? 'nobody yet'],
            ['Status', detail.ticket.status],
            ['Escalation level', detail.ticket.escalationLevelName ?? 'first line'],
            ['Order', detail.ticket.orderNumber ?? '-'],
            ['Complaint reference', detail.ticket.complaintReference ?? '-'],
            ['Opened', when(detail.ticket.createdOnUtc)],
            ['Answer due', when(detail.due?.firstResponseDueUtc)],
            ['Resolution due', when(detail.due?.resolutionDueUtc)],
          ]}
          />

          <Tabs tabs={TICKET_TABS} active={active} onChange={setActive} />

          {active === 'Conversation' ? (
            <>
              <Grid
                columns={[
                  { header: 'When', render: (row) => when(row.at ?? row.createdOnUtc) },
                  { header: 'Who', render: (row) => row.author },
                  { header: 'Channel', render: (row) => (row.channel ?? '-') },
                  {
                    header: 'What they said',
                    render: (row) => (
                      <div>
                        <div>{row.body}</div>
                        {(row.attachments ?? []).length > 0 ? (
                          <div className="text-xs text-slate-500">
                            {(row.attachments ?? []).map((a) => a.fileName).join(', ')}
                          </div>
                        ) : null}
                      </div>
                    ),
                  },
                  {
                    header: '',
                    render: (row) => (row.internal === true
                      ? <Badge tone="warning">staff only</Badge>
                      : (row.delivered === false ? <Badge tone="warning">not delivered</Badge> : null)),
                  },
                ]}
                rows={detail.messages ?? []}
                empty="Nothing has been said yet."
              />
              <div className="mt-4 grid gap-4">
                <Field label="Write back" hint="A note marked staff only never reaches the shopper.">
                  <Textarea aria-label="Write back" rows={3} value={reply.body} onChange={(e) => setReply({ ...reply, body: e.target.value })} />
                </Field>
                <Checkbox
                  label="Staff only"
                  checked={reply.internal}
                  onChange={(e) => setReply({ ...reply, internal: e.target.checked })}
                />
                <div className="flex flex-wrap gap-2">
                  <Button onClick={async () => {
                    const res = await post('/support/tickets/messages', {
                      ticketId: open, body: reply.body, internal: reply.internal,
                    });
                    setReply({ body: '', internal: false });
                    say(res, reply.internal ? 'The note is on the ticket, for staff only.' : 'Your reply is on its way.');
                  }}
                  >
                    Send
                  </Button>
                  {['WhatsApp', 'WeChat', 'Chat'].includes(detail.ticket.channel) ? (
                    <Button variant="secondary" onClick={async () => {
                      const res = await post('/support/tickets/reply-on-channel', { ticketId: open, body: reply.body });
                      setReply({ body: '', internal: false });
                      say(res, 'Your reply went out on the channel the shopper wrote from.');
                    }}
                    >
                      {`Reply on ${detail.ticket.channel}`}
                    </Button>
                  ) : null}
                </div>
                <h3 className="font-semibold">Use a ready-made answer</h3>
                <Grid
                  columns={[
                    { header: 'Title', render: (row) => row.title },
                    { header: 'Language', render: (row) => (row.language ?? 'any') },
                    {
                      header: '',
                      render: (row) => (
                        <Button variant="secondary" onClick={async () => say(
                          await post('/support/answers/insert', { ticketId: open, versionId: row.versionId }),
                          'The answer is on the ticket, with the shopper and order details filled in.',
                        )}
                        >
                          Insert
                        </Button>
                      ),
                    },
                  ]}
                  rows={answers?.answers ?? []}
                  empty="No approved answer is ready yet."
                />
              </div>
            </>
          ) : null}

          {active === 'History' ? (
            <Grid
              columns={[
                { header: 'When', render: (row) => when(row.at) },
                { header: 'Who', render: (row) => row.actor },
                { header: 'Before', render: (row) => JSON.stringify(row.before ?? {}) },
                { header: 'After', render: (row) => JSON.stringify(row.after ?? {}) },
              ]}
              rows={history?.history ?? []}
              empty="Nothing has changed yet."
            />
          ) : null}

          {active === 'Links' ? (
            <Grid
              columns={[
                { header: 'What', render: (row) => row.objectType },
                { header: 'Reference', render: (row) => (row.reference ?? row.objectId) },
                { header: 'Status', render: (row) => (row.status ?? '-') },
              ]}
              rows={detail.links ?? []}
              empty="This ticket is not linked to anything."
            />
          ) : null}

          {active === 'Actions' ? (
            <div className="grid gap-6 md:grid-cols-2">
              <div className="grid gap-3">
                <h3 className="font-semibold">Give it to someone</h3>
                <Field label="Who takes it"><Input aria-label="Who takes it" value={assign.agent} onChange={(e) => setAssign({ ...assign, agent: e.target.value })} /></Field>
                <Field label="Queue"><Input aria-label="Queue" value={assign.department} onChange={(e) => setAssign({ ...assign, department: e.target.value })} /></Field>
                <Button onClick={async () => say(
                  await post('/support/tickets/assign', { ticketId: open, ...assign }),
                  'The ticket has a new owner, and they have been told.',
                )}
                >
                  Assign
                </Button>
              </div>
              <div className="grid gap-3">
                <h3 className="font-semibold">Move it on</h3>
                <div className="flex flex-wrap gap-2">
                  {['Open', 'AwaitingCustomer', 'Resolved', 'Closed'].map((to) => (
                    <Button key={to} variant="secondary" onClick={async () => say(
                      await post('/support/tickets/status', {
                        ticketId: open,
                        to,
                        resolutionNote: to === 'Resolved' ? reply.body : undefined,
                        outcome: to === 'Resolved' ? reply.body : undefined,
                      }),
                      `The ticket is ${to}.`,
                    )}
                    >
                      {to}
                    </Button>
                  ))}
                </div>
                <Field label="Why escalate it"><Input aria-label="Why escalate it" value={escalate.reason} onChange={(e) => setEscalate({ reason: e.target.value })} /></Field>
                <Button variant="secondary" onClick={async () => say(
                  await post('/support/tickets/escalate', { ticketId: open, reason: escalate.reason }),
                  'The ticket has gone up a level and the team has been told.',
                )}
                >
                  Escalate
                </Button>
              </div>
              <div className="grid gap-3">
                <h3 className="font-semibold">Log a call</h3>
                <Field label="Who rang"><Input aria-label="Who rang" value={call.caller} onChange={(e) => setCall({ ...call, caller: e.target.value })} /></Field>
                <Field label="Number"><Input aria-label="Number" value={call.phone} onChange={(e) => setCall({ ...call, phone: e.target.value })} /></Field>
                <Field label="Minutes"><Input aria-label="Minutes" value={call.durationMinutes} onChange={(e) => setCall({ ...call, durationMinutes: e.target.value })} /></Field>
                <Field label="What was said"><Textarea aria-label="What was said" rows={2} value={call.notes} onChange={(e) => setCall({ ...call, notes: e.target.value })} /></Field>
                <Button onClick={async () => say(
                  await post('/support/calls', { ticketId: open, ...call }),
                  'The call is on the ticket.',
                )}
                >
                  Log the call
                </Button>
              </div>
              <div className="grid gap-3">
                <h3 className="font-semibold">Merge or open a case</h3>
                <Field label="Into which ticket" hint="The ticket number to keep.">
                  <Input aria-label="Into which ticket" value={merge.targetId} onChange={(e) => setMerge({ targetId: e.target.value })} />
                </Field>
                <Button variant="secondary" onClick={async () => say(
                  await post('/support/tickets/merge', { sourceId: open, targetId: merge.targetId }),
                  'The two tickets are one.',
                )}
                >
                  Merge
                </Button>
                <Button variant="secondary" onClick={async () => say(
                  await post('/support/tickets/open-case', { ticketId: open }),
                  'A case is open, and the ticket and the case point at each other.',
                )}
                >
                  Open a case
                </Button>
              </div>
            </div>
          ) : null}
        </Panel>
      ) : null}
    </AdminPage>
  );
}

/* ============================== the 360-degree view (CRM-003) ======================== */

export function AdminCustomer360() {
  const [term, setTerm] = useState('');
  const [found, setFound] = useState(null);
  const [view, setView] = useState(null);
  const [consent, setConsent] = useState(null);
  const [notice, setNotice] = useState(null);
  const VIEW_TABS = ['Orders', 'Payments', 'Notifications', 'Tickets', 'Returns', 'Consent']
    .map((id) => ({ id, label: id }));
  const [active, setActive] = useTabs(VIEW_TABS, 'Orders');

  const openOne = async (id) => {
    setView(await get(`/support/customers/${id}`, null));
    setConsent(await get(`/support/customers/${id}/consent`, null));
  };

  return (
    <AdminPage
      title="Customer at a glance"
      intro="One page with everything we know about a shopper, so nobody has to ask them twice."
    >
      {crumb({ label: 'Customers' }, { label: 'Customer at a glance' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}

      <Panel title="Find the shopper">
        <div className="grid gap-4 md:grid-cols-3 items-end">
          <Field label="Name, e-mail, phone, order or ticket number">
            <Input aria-label="Name, e-mail, phone, order or ticket number" value={term} onChange={(e) => setTerm(e.target.value)} />
          </Field>
          <Button onClick={async () => {
            const res = await get(`/support/customers?term=${encodeURIComponent(term)}`, null);
            setFound(res);
            if (res?.ok === false) setNotice({ tone: 'warning', text: res.message ?? 'You may not open this page.' });
          }}
          >
            Search
          </Button>
        </div>
        <Grid
          columns={[
            { header: 'Shopper', render: (row) => (row.name ?? row.email) },
            { header: 'E-mail', render: (row) => row.email },
            { header: 'Phone', render: (row) => (row.phone ?? '-') },
            { header: '', render: (row) => <Button variant="secondary" onClick={() => openOne(row.id)}>Open</Button> },
          ]}
          rows={found?.customers ?? []}
          empty="Search for a shopper."
        />
      </Panel>

      {view?.ok ? (
        <Panel
          title={view.profile.name ?? view.profile.email}
          footer={<Citation>{view.masking}</Citation>}
        >
          {view.sensitiveFieldsMasked
            ? <Alert tone="info">Some details are hidden. Ask a support manager to show them.</Alert>
            : null}
          <KeyValue rows={[
            ['Name', view.profile.name ?? '-'],
            ['E-mail', view.profile.email ?? '-'],
            ['Phone', view.profile.phone ?? '-'],
            ['Roles', (view.profile.roles ?? []).join(', ') || '-'],
            ['Registered', when(view.profile.registeredOnUtc)],
            ['Active', view.profile.active ? 'yes' : 'no'],
            ['Account manager', view.accountManager?.email ?? 'none'],
          ]}
          />
          <div className="flex flex-wrap gap-2 my-4">
            {(view.sensitiveFields ?? []).map((field) => (
              <Button key={field} variant="secondary" onClick={async () => {
                const res = await post('/support/customers/reveal', { customerId: view.profile.id ?? found?.customers?.[0]?.id, field });
                setNotice(res?.ok === true
                  ? { tone: 'success', text: `${field}: ${res.value}. Showing it has been recorded.` }
                  : { tone: 'warning', text: res?.message ?? 'You may not see that.' });
              }}
              >
                {`Show ${field}`}
              </Button>
            ))}
            <Button variant="secondary" href={view.links?.refund}>Refund</Button>
            <Button variant="secondary" href={view.links?.cancel}>Cancel an order</Button>
            <Button variant="secondary" href={view.links?.edit}>Edit the shopper</Button>
          </div>

          <Tabs tabs={VIEW_TABS} active={active} onChange={setActive} />
          {active === 'Orders' ? (
            <Grid
              columns={[
                { header: 'Order', render: (row) => row.orderNumber },
                { header: 'Order status', render: (row) => row.orderStatus },
                { header: 'Payment', render: (row) => row.paymentStatus },
                { header: 'Delivery', render: (row) => (row.shippingStatus ?? '-') },
                { header: 'Last payment', render: (row) => (row.latestPaymentTransactionStatus ?? '-') },
                { header: 'Last tracking', render: (row) => (row.latestTrackingEvent ?? '-') },
              ]}
              rows={view.orders ?? []}
              empty="No orders."
            />
          ) : null}
          {active === 'Payments' ? (
            <Grid
              columns={[
                { header: 'Refund', render: (row) => row.refundId },
                { header: 'Order', render: (row) => (row.orderNumber ?? '-') },
                { header: 'Amount', render: (row) => row.amount },
                { header: 'Status', render: (row) => row.status },
              ]}
              rows={view.payments ?? []}
              empty="No refunds."
            />
          ) : null}
          {active === 'Notifications' ? (
            <Grid
              columns={[
                { header: 'When', render: (row) => when(row.at) },
                { header: 'What', render: (row) => row.event },
                { header: 'How', render: (row) => row.channel },
                { header: 'Status', render: (row) => row.status },
              ]}
              rows={view.notificationLog ?? []}
              empty="Nothing has been sent."
            />
          ) : null}
          {active === 'Tickets' ? (
            <Grid
              columns={[
                { header: 'Number', render: (row) => row.number },
                { header: 'Subject', render: (row) => row.subject },
                { header: 'Status', render: (row) => row.status },
              ]}
              rows={view.tickets ?? []}
              empty="No tickets."
            />
          ) : null}
          {active === 'Returns' ? (
            <Grid
              columns={[
                { header: 'Number', render: (row) => (row.number ?? '-') },
                { header: 'Status', render: (row) => row.status },
              ]}
              rows={[...(view.returns ?? []), ...(view.cases ?? [])]}
              empty="Nothing has been sent back."
            />
          ) : null}
          {active === 'Consent' ? (
            <>
              <Grid
                columns={[
                  { header: 'When', render: (row) => when(row.at) },
                  { header: 'What', render: (row) => (row.kind ?? '-') },
                  { header: 'Policy', render: (row) => (row.policySystemName ?? row.consent ?? '-') },
                  { header: 'Version', render: (row) => (row.versionNo ?? '-') },
                  { header: 'Decision', render: (row) => (row.decision ?? '-') },
                ]}
                rows={consent?.entries ?? []}
                empty="No consent record."
              />
              <Citation>These records belong to the identity module; this page only reads them.</Citation>
            </>
          ) : null}
        </Panel>
      ) : null}
    </AdminPage>
  );
}

/* ============================== complaints and the matrix (CRM-004) ================== */

export function AdminComplaints() {
  const [tickets, setTickets] = useState(null);
  const [matrix, setMatrix] = useState(null);
  const [notice, setNotice] = useState(null);
  const [level, setLevel] = useState({
    category: '', level: '1', name: '', targetTeam: '', externalBody: '', triggerOnBreach: false,
  });
  const [regulator, setRegulator] = useState({ ticketId: '', body: '', approvedBy: '' });

  const load = useCallback(() => {
    get('/support/tickets', { tickets: [] }).then(setTickets);
    get('/support/escalation-matrix', { levels: [] }).then(setMatrix);
  }, []);
  useEffect(() => { load(); }, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };
  const complaints = (tickets?.tickets ?? []).filter((t) => t.type === 'Complaint');

  return (
    <AdminPage
      title="Complaints"
      intro="Formal complaints, what we decided, and how far up they have gone."
    >
      {crumb({ label: 'Customers' }, { label: 'Complaints' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {tickets === null ? <Spinner /> : null}
      <Alert tone="info">
        The Malawi Post complaint steps follow its own policy, which has not been supplied yet.
        Prototype default - decision T-MISS pending.
      </Alert>

      <Panel title={`Complaints (${complaints.length})`}>
        <Grid
          columns={[
            { header: 'Reference', render: (row) => (row.complaintReference ?? row.number) },
            { header: 'Subject', render: (row) => row.subject },
            { header: 'Category', render: (row) => (row.category ?? '-') },
            { header: 'Shopper', render: (row) => (row.customerEmail ?? '-') },
            { header: 'Seller', render: (row) => (row.vendorId ?? '-') },
            { header: 'Level', render: (row) => (row.escalationLevelName ?? 'first line') },
            { header: 'Status', render: (row) => <Badge tone={ticketTone(row.status)}>{row.status}</Badge> },
            { header: 'Outcome', render: (row) => (row.outcome ?? 'not recorded') },
            { header: 'Regulator', render: (row) => (row.externalReference ?? '-') },
            {
              header: '',
              render: (row) => (
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" onClick={async () => say(
                    await post('/support/tickets/escalate', { ticketId: row.id, reason: 'the complaint goes up a level' }),
                    'The complaint has gone up a level.',
                  )}
                  >
                    Escalate
                  </Button>
                  <Button variant="secondary" onClick={() => setRegulator({ ...regulator, ticketId: String(row.id) })}>
                    To the regulator
                  </Button>
                  <Button variant="secondary" onClick={async () => say(
                    await post('/support/complaints/open-case', { ticketId: row.id }),
                    'A case is open and linked to the complaint.',
                  )}
                  >
                    Open a case
                  </Button>
                </div>
              ),
            },
          ]}
          rows={complaints}
          empty="No complaints."
        />
      </Panel>

      <Panel title="Send a complaint to an outside body">
        <div className="grid gap-4 md:grid-cols-4 items-end">
          <Field label="Complaint"><Input aria-label="Complaint" value={regulator.ticketId} onChange={(e) => setRegulator({ ...regulator, ticketId: e.target.value })} /></Field>
          <Field label="Which body"><Input aria-label="Which body" value={regulator.body} onChange={(e) => setRegulator({ ...regulator, body: e.target.value })} /></Field>
          <Field label="Approved by" hint="Someone other than you must approve it.">
            <Input aria-label="Approved by" value={regulator.approvedBy} onChange={(e) => setRegulator({ ...regulator, approvedBy: e.target.value })} />
          </Field>
          <Button onClick={async () => say(
            await post('/support/complaints/regulator', regulator),
            'The submission has gone, and its reference is on the complaint.',
          )}
          >
            Send
          </Button>
        </div>
      </Panel>

      <Panel title="How far complaints can go">
        <Grid
          columns={[
            { header: 'Category', render: (row) => (row.category ?? 'any') },
            { header: 'Level', render: (row) => row.level },
            { header: 'Name', render: (row) => row.name },
            { header: 'Team', render: (row) => (row.targetTeam ?? '-') },
            { header: 'Outside body', render: (row) => (row.externalBody ?? '-') },
            { header: 'On a missed time', render: (row) => (row.triggerOnBreach ? 'goes up on its own' : 'by hand') },
          ]}
          rows={matrix?.levels ?? matrix ?? []}
          empty="No levels are set."
        />
        <div className="mt-4 grid gap-4 md:grid-cols-6 items-end">
          <Field label="Category"><Input aria-label="Category" value={level.category} onChange={(e) => setLevel({ ...level, category: e.target.value })} /></Field>
          <Field label="Level"><Input aria-label="Level" value={level.level} onChange={(e) => setLevel({ ...level, level: e.target.value })} /></Field>
          <Field label="Name"><Input aria-label="Name" value={level.name} onChange={(e) => setLevel({ ...level, name: e.target.value })} /></Field>
          <Field label="Team"><Input aria-label="Team" value={level.targetTeam} onChange={(e) => setLevel({ ...level, targetTeam: e.target.value })} /></Field>
          <Field label="Outside body"><Input aria-label="Outside body" value={level.externalBody} onChange={(e) => setLevel({ ...level, externalBody: e.target.value })} /></Field>
          <Button onClick={async () => say(
            await post('/support/escalation-matrix', { ...level, category: level.category || null }),
            'The level is saved, and who changed it is recorded.',
          )}
          >
            Save
          </Button>
        </div>
      </Panel>
    </AdminPage>
  );
}

/* ============================== the support dashboard (CRM-005) ====================== */

export function AdminSupportDashboard() {
  const [dashboard, setDashboard] = useState(null);
  const [trend, setTrend] = useState(null);
  const [notice, setNotice] = useState(null);
  const [rule, setRule] = useState({ category: '', periodDays: '7', threshold: '5' });
  const [filter, setFilter] = useState({ channel: '', category: '' });

  const load = useCallback((f = { channel: '', category: '' }) => {
    const query = new URLSearchParams();
    if (f.channel) query.set('channel', f.channel);
    if (f.category) query.set('category', f.category);
    get(`/support/dashboard?${query.toString()}`, null).then(setDashboard);
    get('/support/complaint-trend', null).then(setTrend);
  }, []);
  useEffect(() => { load(); }, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
  };

  return (
    <AdminPage title="Support dashboard" intro="How quickly we answer, how often we miss our own standards, and what shoppers think of it.">
      {crumb({ label: 'Reports' }, { label: 'Support' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {dashboard === null ? <Spinner /> : null}
      {dashboard?.ok === false ? <Alert tone="warning">{dashboard.message}</Alert> : null}

      {dashboard?.ok ? (
        <>
          <div className="grid gap-4 md:grid-cols-3 lg:grid-cols-6">
            <StatTile label="Opened" value={dashboard.created} />
            <StatTile label="Answered" value={dashboard.resolved} />
            <StatTile label="First reply (hours)" value={dashboard.firstResponseHours ?? '-'} />
            <StatTile label="Time to resolve (hours)" value={dashboard.resolutionHours ?? '-'} />
            <StatTile label="Missed our time" value={`${dashboard.breaches} (${dashboard.breachShare}%)`} />
            <StatTile label="How shoppers rate us" value={dashboard.averageRating ?? 'nobody has rated us yet'} />
          </div>

          <Panel title="Narrow it down">
            <div className="grid gap-4 md:grid-cols-4 items-end">
              <Field label="Channel"><Input aria-label="Channel" value={filter.channel} onChange={(e) => setFilter({ ...filter, channel: e.target.value })} /></Field>
              <Field label="Category"><Input aria-label="Category" value={filter.category} onChange={(e) => setFilter({ ...filter, category: e.target.value })} /></Field>
              <Button onClick={() => load(filter)}>Apply</Button>
              <Button
                variant="secondary"
                onClick={() => {
                  const blob = new Blob([dashboard.excel], { type: 'text/csv' });
                  const url = URL.createObjectURL(blob);
                  const link = document.createElement('a');
                  link.href = url;
                  link.download = 'support-dashboard.csv';
                  link.click();
                  URL.revokeObjectURL(url);
                }}
              >
                Download for Excel
              </Button>
            </div>
          </Panel>

          <Panel title="By queue">
            <Grid
              columns={[
                { header: 'Queue', render: (row) => row.name },
                { header: 'Tickets', render: (row) => row.count },
              ]}
              rows={Object.entries(dashboard.byQueue ?? {}).map(([name, count]) => ({ name, count }))}
              empty="No tickets."
            />
          </Panel>
          <Panel title="By person">
            <Grid
              columns={[
                { header: 'Who', render: (row) => row.name },
                { header: 'Tickets', render: (row) => row.count },
              ]}
              rows={Object.entries(dashboard.byAgent ?? {}).map(([name, count]) => ({ name, count }))}
              empty="No tickets."
            />
          </Panel>
        </>
      ) : null}

      <Panel title="Complaints over time">
        <Grid
          columns={[
            { header: 'Category', render: (row) => row.category },
            { header: 'Complaints', render: (row) => row.total },
            {
              header: 'Month by month',
              render: (row) => (row.points ?? []).map((p) => `${p.month}: ${p.count}`).join('  '),
            },
          ]}
          rows={trend?.series ?? []}
          empty="No complaints in this period."
        />
      </Panel>

      <Panel title="Tell us early">
        <div className="grid gap-4 md:grid-cols-4 items-end">
          <Field label="Category"><Input aria-label="Category" value={rule.category} onChange={(e) => setRule({ ...rule, category: e.target.value })} /></Field>
          <Field label="Days"><Input aria-label="Days" value={rule.periodDays} onChange={(e) => setRule({ ...rule, periodDays: e.target.value })} /></Field>
          <Field label="More than"><Input aria-label="More than" value={rule.threshold} onChange={(e) => setRule({ ...rule, threshold: e.target.value })} /></Field>
          <div className="flex gap-2">
            <Button onClick={async () => say(await post('/support/early-warning-rules', rule), 'The rule is saved.')}>Save</Button>
            <Button variant="secondary" onClick={async () => say(await post('/support/early-warning-task'), 'The check has run.')}>Check now</Button>
          </div>
        </div>
      </Panel>
    </AdminPage>
  );
}

/* ============================== ready-made answers (CRM-007) ========================= */

export function AdminReadyAnswers() {
  const [answers, setAnswers] = useState(null);
  const [history, setHistory] = useState(null);
  const [notice, setNotice] = useState(null);
  const [draft, setDraft] = useState({
    code: '', title: '', body: '', language: '', category: '',
  });
  const [article, setArticle] = useState({
    systemName: '', title: '', body: '', category: 'General',
  });

  const load = useCallback(() => {
    get('/support/answers?includeDrafts=true', { answers: [] }).then(setAnswers);
  }, []);
  useEffect(() => { load(); }, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  return (
    <AdminPage title="Ready-made answers" intro="Answers our team can use again, and the help-centre articles behind them.">
      {crumb({ label: 'Content management' }, { label: 'Ready-made answers' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {answers === null ? <Spinner /> : null}

      <Panel title="Answers">
        <Grid
          columns={[
            { header: 'Code', render: (row) => row.code },
            { header: 'Title', render: (row) => row.title },
            { header: 'Language', render: (row) => (row.language ?? 'any') },
            { header: 'Status', render: (row) => <Badge tone={row.state === 'Approved' ? 'success' : 'default'}>{row.state ?? 'Approved'}</Badge> },
            {
              header: '',
              render: (row) => (
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" onClick={async () => setHistory(await get(`/support/answers/${row.answerId}/history`, null))}>
                    History
                  </Button>
                  {row.state === 'Draft' ? (
                    <>
                      <Button onClick={async () => say(
                        await post('/support/answers/decide', { versionId: row.versionId, decision: 'approve' }),
                        'The answer is approved and the team can use it.',
                      )}
                      >
                        Approve
                      </Button>
                      <Button variant="secondary" onClick={async () => say(
                        await post('/support/answers/decide', {
                          versionId: row.versionId, decision: 'reject', reason: 'the wording needs work',
                        }),
                        'The draft goes back to its author with your reason.',
                      )}
                      >
                        Send back
                      </Button>
                    </>
                  ) : null}
                </div>
              ),
            },
          ]}
          rows={answers?.answers ?? []}
          empty="No answers yet."
        />
      </Panel>

      {history ? (
        <Panel title="Every version">
          <Grid
            columns={[
              { header: 'Version', render: (row) => row.number },
              { header: 'Status', render: (row) => row.state },
              { header: 'Written by', render: (row) => row.author },
              { header: 'Approved by', render: (row) => (row.approver ?? '-') },
              { header: 'Written', render: (row) => when(row.createdOnUtc) },
              { header: 'Decided', render: (row) => when(row.decidedOnUtc) },
            ]}
            rows={history.versions ?? []}
            empty="No versions."
          />
        </Panel>
      ) : null}

      <Panel title="Write a new answer">
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Code"><Input aria-label="Code" value={draft.code} onChange={(e) => setDraft({ ...draft, code: e.target.value })} /></Field>
          <Field label="Title"><Input aria-label="Title" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></Field>
          <Field label="Language"><Input aria-label="Language" value={draft.language} onChange={(e) => setDraft({ ...draft, language: e.target.value })} /></Field>
          <Field label="Category"><Input aria-label="Category" value={draft.category} onChange={(e) => setDraft({ ...draft, category: e.target.value })} /></Field>
          <div className="md:col-span-2">
            <Field label="The answer" hint="Use %Customer.FullName% and %Order.OrderNumber% and we fill them in.">
              <Textarea aria-label="The answer" rows={4} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} />
            </Field>
          </div>
        </div>
        <Button onClick={async () => say(
          await post('/support/answers', { ...draft, language: draft.language || null, category: draft.category || null }),
          'The draft is saved. Someone else has to approve it before the team can use it.',
        )}
        >
          Save the draft
        </Button>
      </Panel>

      <Panel
        title="Help-centre article"
        footer={<Citation>Articles go through the content approval of the marketing module; support keeps no approval of its own.</Citation>}
      >
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Page name"><Input aria-label="Page name" value={article.systemName} onChange={(e) => setArticle({ ...article, systemName: e.target.value })} /></Field>
          <Field label="Title"><Input aria-label="Title" value={article.title} onChange={(e) => setArticle({ ...article, title: e.target.value })} /></Field>
          <Field label="Category"><Input aria-label="Category" value={article.category} onChange={(e) => setArticle({ ...article, category: e.target.value })} /></Field>
          <div className="md:col-span-2">
            <Field label="The article"><Textarea aria-label="The article" rows={4} value={article.body} onChange={(e) => setArticle({ ...article, body: e.target.value })} /></Field>
          </div>
        </div>
        <Button onClick={async () => say(
          await post('/support/articles', article),
          'The article is waiting for approval, and shoppers will not see it until then.',
        )}
        >
          Submit for approval
        </Button>
      </Panel>
    </AdminPage>
  );
}

/* ============================== fraud referrals (CRM-010) ============================ */

export function AdminFraudReferrals() {
  const [referrals, setReferrals] = useState(null);
  const [notice, setNotice] = useState(null);
  const [rule, setRule] = useState({ complaints: '3', periodDays: '30' });
  const [review, setReview] = useState({ notes: '', actions: '' });

  const load = useCallback(() => {
    get('/support/referrals', { referrals: [] }).then(setReferrals);
  }, []);
  useEffect(() => { load(); }, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  return (
    <AdminPage title="Fraud referrals" intro="Accounts and sellers somebody asked the risk team to look at.">
      {crumb({ label: 'Customers' }, { label: 'Fraud referrals' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {referrals === null ? <Spinner /> : null}

      <Panel title={`Referrals (${(referrals?.referrals ?? []).length})`}>
        <Grid
          columns={[
            { header: 'What', render: (row) => `${row.subjectType} ${row.subjectId}` },
            { header: 'Why', render: (row) => row.reason },
            { header: 'Where it came from', render: (row) => (row.source ?? '-') },
            { header: 'Tickets', render: (row) => (row.ticketIds ?? []).length },
            { header: 'Status', render: (row) => <Badge tone={row.status === 'Confirmed' ? 'warning' : 'default'}>{row.status}</Badge> },
            { header: 'Outcome', render: (row) => (row.notes ?? '-') },
            {
              header: '',
              render: (row) => (
                <div className="flex flex-wrap gap-2">
                  {row.status === 'Open' ? (
                    <Button variant="secondary" onClick={async () => say(
                      await post('/support/referrals/review', { referralId: row.id }),
                      'You have taken it up.',
                    )}
                    >
                      Take it up
                    </Button>
                  ) : null}
                  {row.status === 'UnderReview' ? (
                    <>
                      <Button onClick={async () => say(
                        await post('/support/referrals/review', {
                          referralId: row.id, outcome: 'Confirmed', ...review,
                        }),
                        'Recorded as confirmed. Blocking happens on the seller or identity pages.',
                      )}
                      >
                        Confirmed
                      </Button>
                      <Button variant="secondary" onClick={async () => say(
                        await post('/support/referrals/review', {
                          referralId: row.id, outcome: 'Unfounded', ...review,
                        }),
                        'Recorded as unfounded.',
                      )}
                      >
                        Unfounded
                      </Button>
                    </>
                  ) : null}
                  {['Confirmed', 'Unfounded'].includes(row.status) ? (
                    <Button variant="secondary" onClick={async () => say(
                      await post('/support/referrals/close', { referralId: row.id }),
                      'The referral is closed.',
                    )}
                    >
                      Close
                    </Button>
                  ) : null}
                </div>
              ),
            },
          ]}
          rows={referrals?.referrals ?? []}
          empty="Nothing has been referred."
        />
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <Field label="What you found"><Textarea aria-label="What you found" rows={2} value={review.notes} onChange={(e) => setReview({ ...review, notes: e.target.value })} /></Field>
          <Field label="What you did"><Textarea aria-label="What you did" rows={2} value={review.actions} onChange={(e) => setReview({ ...review, actions: e.target.value })} /></Field>
        </div>
      </Panel>

      <Panel title="When to refer a seller on its own">
        <div className="grid gap-4 md:grid-cols-4 items-end">
          <Field label="Complaints"><Input aria-label="Complaints" value={rule.complaints} onChange={(e) => setRule({ ...rule, complaints: e.target.value })} /></Field>
          <Field label="Within days"><Input aria-label="Within days" value={rule.periodDays} onChange={(e) => setRule({ ...rule, periodDays: e.target.value })} /></Field>
          <Button onClick={async () => say(await post('/support/indicator-rules', rule), 'The rule is saved.')}>Save</Button>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={async () => say(await post('/support/fraud-indicator-task'), 'The check has run.')}>Check sellers</Button>
            <Button variant="secondary" onClick={async () => say(await post('/support/risk-flag-task'), 'The risk flags have been turned into referrals.')}>Risk flags</Button>
          </div>
        </div>
      </Panel>
    </AdminPage>
  );
}

/* ============================== experience feedback (CRM-011) ======================== */

export function AdminFeedback() {
  const [feedback, setFeedback] = useState(null);
  const [notice, setNotice] = useState(null);
  const [filter, setFilter] = useState({ type: '', rating: '' });
  const [action, setAction] = useState({ actionNote: '', to: 'InReview' });

  const load = useCallback((f = { type: '', rating: '' }) => {
    const query = new URLSearchParams();
    if (f.type) query.set('type', f.type);
    if (f.rating) query.set('rating', f.rating);
    get(`/support/feedback?${query.toString()}`, { feedback: [] }).then(setFeedback);
  }, []);
  useEffect(() => { load(); }, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load(filter);
  };

  return (
    <AdminPage title="What shoppers think" intro="The ratings and comments shoppers left about the shop and our service.">
      {crumb({ label: 'Customers' }, { label: 'Feedback' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {feedback === null ? <Spinner /> : null}
      {feedback?.ok === false ? <Alert tone="warning">{feedback.message}</Alert> : null}

      <Panel title="Narrow it down">
        <div className="grid gap-4 md:grid-cols-4 items-end">
          <Field label="Type">
            <Select aria-label="Type" value={filter.type} onChange={(e) => setFilter({ ...filter, type: e.target.value })}>
              <option value="">All</option>
              <option value="Order">Order</option>
              <option value="General">General</option>
            </Select>
          </Field>
          <Field label="Rating"><Input aria-label="Rating" value={filter.rating} onChange={(e) => setFilter({ ...filter, rating: e.target.value })} /></Field>
          <Button onClick={() => load(filter)}>Apply</Button>
        </div>
      </Panel>

      <Panel title={`Feedback (${(feedback?.feedback ?? []).length})`}>
        <Grid
          columns={[
            { header: 'When', render: (row) => when(row.createdOnUtc) },
            { header: 'Type', render: (row) => row.type },
            { header: 'Overall', render: (row) => (row.overallRating ?? '-') },
            { header: 'Service', render: (row) => (row.serviceRating ?? '-') },
            { header: 'What they said', render: (row) => (row.comment ?? '-') },
            { header: 'Status', render: (row) => <Badge tone={row.status === 'Closed' ? 'success' : 'default'}>{row.status}</Badge> },
            { header: 'What we did', render: (row) => (row.actionNote ?? '-') },
            {
              header: '',
              render: (row) => (
                <Button variant="secondary" onClick={async () => say(
                  await post('/support/feedback/action', { feedbackId: row.id, ...action }),
                  'Your note is on the feedback.',
                )}
                >
                  Record
                </Button>
              ),
            },
          ]}
          rows={feedback?.feedback ?? []}
          empty="No feedback yet."
        />
        <div className="mt-4 grid gap-4 md:grid-cols-3 items-end">
          <Field label="What we did"><Input aria-label="What we did" value={action.actionNote} onChange={(e) => setAction({ ...action, actionNote: e.target.value })} /></Field>
          <Field label="Move to">
            <Select aria-label="Move to" value={action.to} onChange={(e) => setAction({ ...action, to: e.target.value })}>
              {['InReview', 'Actioned', 'Closed'].map((s) => <option key={s} value={s}>{s}</option>)}
            </Select>
          </Field>
        </div>
      </Panel>
    </AdminPage>
  );
}

/* ============================== the support settings (CRM-002, 012, 014) ============= */

export function AdminSupportSettings() {
  const [categories, setCategories] = useState(null);
  const [rules, setRules] = useState(null);
  const [policies, setPolicies] = useState(null);
  const [channels, setChannels] = useState(null);
  const [mailbox, setMailbox] = useState(null);
  const [checklist, setChecklist] = useState(null);
  const [notice, setNotice] = useState(null);
  const [category, setCategory] = useState({
    code: '', name: '', issueType: false, needsItemRemedy: false, defaultDepartment: '',
  });
  const [rule, setRule] = useState({
    category: '', serviceType: '', orderStatus: '', region: '', department: '', order: '1',
  });
  const [policy, setPolicy] = useState({
    subjectType: 'Ticket', metric: 'resolution', category: '', hours: '24', calendar: 'round the clock', escalationAction: 'notify',
  });
  const [channel, setChannel] = useState({
    code: '', kind: 'Phone', name: '', value: '', days: '1,2,3,4,5', from: '8', to: '17',
  });
  const [credential, setCredential] = useState({ key: 'crm.mailbox.password', value: '' });

  const load = useCallback(() => {
    get('/support/categories', { categories: [] }).then(setCategories);
    get('/support/routing-rules', { rules: [] }).then(setRules);
    get('/support/sla-policies', { policies: [] }).then(setPolicies);
    get('/support/channels', { channels: [] }).then(setChannels);
    get('/support/mailbox', null).then(setMailbox);
    get('/support/v01-checklist', null).then(setChecklist);
  }, []);
  useEffect(() => { load(); }, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  return (
    <AdminPage title="Support settings" intro="Categories, who gets what, how quickly we promise to answer, and the ways shoppers can reach us.">
      {crumb({ label: 'Configuration' }, { label: 'Support' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}

      <Panel title="Categories and issue types">
        <Grid
          columns={[
            { header: 'Code', render: (row) => row.code },
            { header: 'Name', render: (row) => (row.name ?? '-') },
            { header: 'On the order page', render: (row) => (row.issueType ? 'yes' : 'no') },
            { header: 'Needs an item put right', render: (row) => (row.needsItemRemedy ? 'yes' : 'no') },
            { header: 'Queue', render: (row) => (row.defaultDepartment ?? '-') },
          ]}
          rows={categories?.categories ?? []}
          empty="No categories are set."
        />
        <div className="mt-4 grid gap-4 md:grid-cols-5 items-end">
          <Field label="Code"><Input aria-label="Code" value={category.code} onChange={(e) => setCategory({ ...category, code: e.target.value })} /></Field>
          <Field label="Name"><Input aria-label="Name" value={category.name} onChange={(e) => setCategory({ ...category, name: e.target.value })} /></Field>
          <Checkbox label="Show on the order page" checked={category.issueType} onChange={(e) => setCategory({ ...category, issueType: e.target.checked })} />
          <Checkbox label="Needs an item put right" checked={category.needsItemRemedy} onChange={(e) => setCategory({ ...category, needsItemRemedy: e.target.checked })} />
          <Button onClick={async () => say(await post('/support/categories', category), 'The category is saved.')}>Save</Button>
        </div>
      </Panel>

      <Panel title="Who gets what">
        <Grid
          columns={[
            { header: 'Order', render: (row) => row.order },
            { header: 'Category', render: (row) => (row.category ?? 'any') },
            { header: 'Service', render: (row) => (row.serviceType ?? 'any') },
            { header: 'Order status', render: (row) => (row.orderStatus ?? 'any') },
            { header: 'Where', render: (row) => (row.region ?? 'anywhere') },
            { header: 'Queue', render: (row) => row.department },
          ]}
          rows={rules?.rules ?? rules ?? []}
          empty="No rules are set, so everything goes to the default queue."
        />
        <div className="mt-4 grid gap-4 md:grid-cols-7 items-end">
          <Field label="Order"><Input aria-label="Order" value={rule.order} onChange={(e) => setRule({ ...rule, order: e.target.value })} /></Field>
          <Field label="Category"><Input aria-label="Category" value={rule.category} onChange={(e) => setRule({ ...rule, category: e.target.value })} /></Field>
          <Field label="Service"><Input aria-label="Service" value={rule.serviceType} onChange={(e) => setRule({ ...rule, serviceType: e.target.value })} /></Field>
          <Field label="Order status"><Input aria-label="Order status" value={rule.orderStatus} onChange={(e) => setRule({ ...rule, orderStatus: e.target.value })} /></Field>
          <Field label="Where"><Input aria-label="Where" value={rule.region} onChange={(e) => setRule({ ...rule, region: e.target.value })} /></Field>
          <Field label="Queue"><Input aria-label="Queue" value={rule.department} onChange={(e) => setRule({ ...rule, department: e.target.value })} /></Field>
          <Button onClick={async () => say(
            await post('/support/routing-rules', {
              ...rule,
              category: rule.category || null,
              serviceType: rule.serviceType || null,
              orderStatus: rule.orderStatus || null,
              region: rule.region || null,
            }),
            'The rule is saved.',
          )}
          >
            Save
          </Button>
        </div>
      </Panel>

      <Panel title="How quickly we answer">
        <Grid
          columns={[
            { header: 'For', render: (row) => row.subjectType },
            { header: 'What', render: (row) => row.metric },
            { header: 'Category', render: (row) => (row.category ?? 'any') },
            { header: 'Hours', render: (row) => (row.hours ?? 'not set') },
            { header: 'Clock', render: (row) => row.calendar },
            { header: 'On a miss', render: (row) => row.escalationAction },
          ]}
          rows={policies?.policies ?? policies ?? []}
          empty="No standards are set."
        />
        <div className="mt-4 grid gap-4 md:grid-cols-6 items-end">
          <Field label="For">
            <Select aria-label="For" value={policy.subjectType} onChange={(e) => setPolicy({ ...policy, subjectType: e.target.value })}>
              {['Ticket', 'ReturnRequest', 'DisputeCase'].map((s) => <option key={s} value={s}>{s}</option>)}
            </Select>
          </Field>
          <Field label="What">
            <Select aria-label="What" value={policy.metric} onChange={(e) => setPolicy({ ...policy, metric: e.target.value })}>
              <option value="firstResponse">First reply</option>
              <option value="resolution">Resolution</option>
            </Select>
          </Field>
          <Field label="Category"><Input aria-label="Category" value={policy.category} onChange={(e) => setPolicy({ ...policy, category: e.target.value })} /></Field>
          <Field label="Hours"><Input aria-label="Hours" value={policy.hours} onChange={(e) => setPolicy({ ...policy, hours: e.target.value })} /></Field>
          <Field label="Clock">
            <Select aria-label="Clock" value={policy.calendar} onChange={(e) => setPolicy({ ...policy, calendar: e.target.value })}>
              <option value="round the clock">Round the clock</option>
              <option value="business hours">Business hours</option>
            </Select>
          </Field>
          <Button onClick={async () => say(
            await post('/support/sla-policies', { ...policy, category: policy.category || null }),
            'The standard is saved.',
          )}
          >
            Save
          </Button>
        </div>
        <Button variant="secondary" className="mt-3" onClick={async () => say(await post('/support/sla-task'), 'The service-level check has run.')}>
          Run the check
        </Button>
      </Panel>

      <Panel title="Ways to reach us">
        <Grid
          columns={[
            { header: 'Code', render: (row) => row.code },
            { header: 'Kind', render: (row) => row.kind },
            { header: 'Name', render: (row) => (row.name ?? '-') },
            { header: 'Detail', render: (row) => (row.value ?? '-') },
            { header: 'Open now', render: (row) => (row.open ? 'yes' : 'no') },
            { header: 'Opens again', render: (row) => when(row.nextOpening) },
          ]}
          rows={channels?.channels ?? []}
          empty="No channels are set."
        />
        <div className="mt-2">
          <Citation>
            {channels?.waitTimeKnown
              ? `The wait shown to shoppers is ${channels.waitTimeHours} hours - ${channels.waitTimeFormula}.`
              : 'No wait time is shown: the window to measure it over has not been set.'}
          </Citation>
        </div>
        <div className="mt-4 grid gap-4 md:grid-cols-7 items-end">
          <Field label="Code"><Input aria-label="Code" value={channel.code} onChange={(e) => setChannel({ ...channel, code: e.target.value })} /></Field>
          <Field label="Kind">
            <Select aria-label="Kind" value={channel.kind} onChange={(e) => setChannel({ ...channel, kind: e.target.value })}>
              {['Phone', 'Chat', 'E-mail', 'WhatsApp', 'Outlet'].map((s) => <option key={s} value={s}>{s}</option>)}
            </Select>
          </Field>
          <Field label="Name"><Input aria-label="Name" value={channel.name} onChange={(e) => setChannel({ ...channel, name: e.target.value })} /></Field>
          <Field label="Detail"><Input aria-label="Detail" value={channel.value} onChange={(e) => setChannel({ ...channel, value: e.target.value })} /></Field>
          <Field label="Days"><Input aria-label="Days" value={channel.days} onChange={(e) => setChannel({ ...channel, days: e.target.value })} /></Field>
          <Field label="From"><Input aria-label="From" value={channel.from} onChange={(e) => setChannel({ ...channel, from: e.target.value })} /></Field>
          <Button onClick={async () => say(
            await post('/support/channels', {
              code: channel.code,
              kind: channel.kind,
              name: channel.name,
              value: channel.value,
              openingHours: {
                days: channel.days.split(',').map((d) => Number(d.trim())).filter((d) => !Number.isNaN(d)),
                from: Number(channel.from),
                to: Number(channel.to),
              },
            }),
            'The channel is saved.',
          )}
          >
            Save
          </Button>
        </div>
      </Panel>

      <Panel
        title="The support mailbox"
        footer={<Citation>A mailbox password is held for this installation only, encrypted, and never travels in a configuration pack.</Citation>}
      >
        <KeyValue rows={[
          ['Set up', mailbox?.configured ? 'yes' : 'no'],
          ['Host', mailbox?.host ?? 'not set'],
          ['Credentials held', (mailbox?.credentials ?? []).join(', ') || 'none'],
        ]}
        />
        <div className="grid gap-4 md:grid-cols-3 items-end">
          <Field label="Which credential">
            <Select aria-label="Which credential" value={credential.key} onChange={(e) => setCredential({ ...credential, key: e.target.value })}>
              <option value="crm.mailbox.password">Mailbox password</option>
              <option value="crm.mailbox.oauthtoken">Mailbox token</option>
              <option value="crm.chat.apikey">Chat key</option>
            </Select>
          </Field>
          <Field label="Value"><Input aria-label="Value" type="password" value={credential.value} onChange={(e) => setCredential({ ...credential, value: e.target.value })} /></Field>
          <div className="flex gap-2">
            <Button onClick={async () => {
              const res = await post('/support/credentials', credential);
              setCredential({ ...credential, value: '' });
              say(res, 'The credential is stored encrypted.');
            }}
            >
              Save
            </Button>
            <Button variant="secondary" onClick={async () => say(await post('/support/mailbox-task'), 'The mailbox has been read.')}>Read the mailbox</Button>
          </div>
        </div>
      </Panel>

      {checklist?.checklist ? (
        <Panel title="Help-desk plugin checks" footer={<Citation>{checklist.note}</Citation>}>
          <Grid
            columns={[
              { header: 'What we checked', render: (row) => row.item },
              { header: 'Result', render: (row) => row.state },
            ]}
            rows={checklist.checklist}
            empty="-"
          />
        </Panel>
      ) : null}
    </AdminPage>
  );
}

/* ============================== account managers (CRM-015) =========================== */

export function AdminAccountManagers() {
  const [notice, setNotice] = useState(null);
  const [assign, setAssign] = useState({ customerId: '', managerEmail: '' });
  const [behalf, setBehalf] = useState({ customerId: '', orderId: '' });
  const [found, setFound] = useState(null);
  const [term, setTerm] = useState('');

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
  };

  return (
    <AdminPage title="Account managers" intro="Which of our people looks after each business customer.">
      {crumb({ label: 'Customers' }, { label: 'Account managers' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}

      <Panel title="Find a business customer">
        <div className="grid gap-4 md:grid-cols-3 items-end">
          <Field label="Name, e-mail or company"><Input aria-label="Name, e-mail or company" value={term} onChange={(e) => setTerm(e.target.value)} /></Field>
          <Button onClick={async () => setFound(await get(`/support/customers?term=${encodeURIComponent(term)}`, null))}>Search</Button>
        </div>
        <Grid
          columns={[
            { header: 'Shopper', render: (row) => (row.name ?? row.email) },
            { header: 'Company', render: (row) => (row.company ?? '-') },
            { header: 'Manager', render: (row) => (row.accountManager?.email ?? 'none') },
            {
              header: '',
              render: (row) => (
                <div className="flex gap-2">
                  <Button variant="secondary" onClick={() => setAssign({ ...assign, customerId: String(row.id) })}>Assign</Button>
                  <Button variant="secondary" onClick={() => setBehalf({ ...behalf, customerId: String(row.id) })}>Order for them</Button>
                </div>
              ),
            },
          ]}
          rows={found?.customers ?? []}
          empty="Search for a business customer."
        />
      </Panel>

      <Panel title="Give the customer a manager">
        <div className="grid gap-4 md:grid-cols-3 items-end">
          <Field label="Shopper"><Input aria-label="Shopper" value={assign.customerId} onChange={(e) => setAssign({ ...assign, customerId: e.target.value })} /></Field>
          <Field label="Manager e-mail"><Input aria-label="Manager e-mail" value={assign.managerEmail} onChange={(e) => setAssign({ ...assign, managerEmail: e.target.value })} /></Field>
          <Button onClick={async () => say(
            await post('/support/account-managers', assign),
            'The customer has a manager, and they can see who it is in their account.',
          )}
          >
            Assign
          </Button>
        </div>
      </Panel>

      <Panel
        title="Place an order for the customer"
        footer={<Citation>Only the assigned manager may act for a business customer; the order carries a note naming them.</Citation>}
      >
        <div className="grid gap-4 md:grid-cols-3 items-end">
          <Field label="Shopper"><Input aria-label="Shopper" value={behalf.customerId} onChange={(e) => setBehalf({ ...behalf, customerId: e.target.value })} /></Field>
          <Field label="Order"><Input aria-label="Order" value={behalf.orderId} onChange={(e) => setBehalf({ ...behalf, orderId: e.target.value })} /></Field>
          <Button onClick={async () => say(
            await post('/support/place-on-behalf', {
              customerId: behalf.customerId, orderId: behalf.orderId || null,
            }),
            'You are acting for the customer. Everything you do is recorded.',
          )}
          >
            Act for them
          </Button>
        </div>
      </Panel>
    </AdminPage>
  );
}
