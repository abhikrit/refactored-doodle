// nopCommerce administration - batch G of PRD-ORD section 11.1:
//
//   Admin - New | Requisitions, contracts and versions, repository, letters, securities,
//                 call-offs | ORD-016, ORD-017, ORD-018, ORD-019, ORD-020, ORD-021, ORD-022
//   Admin - New configuration pages | invoice fields | ORD-009
//
// Every document on this screen is rendered by PRD-DOC-001, which is not built in this wave, so
// the screen says who would render it rather than pretending a file exists. The call-off path is
// held by decision CALLOFF-PLACE and labelled.

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, Citation, Field, Grid, Input, Panel, Select, Spinner,
} from '../../ui/nop/kit.jsx';

const when = (value) => (value ? new Date(value).toLocaleString() : '-');
const day = (value) => (value ? new Date(value).toLocaleDateString() : '-');
const crumb = (...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, ...items]} />
);
const stateTone = (status) => {
  if (status === 'Signed' || status === 'Approved' || status === 'Accepted' || status === 'Active') return 'success';
  if (status === 'Declined' || status === 'Lapsed' || status === 'Invoked' || status === 'Expired') return 'warning';
  return 'default';
};

export function AdminContracts() {
  const [search, setSearch] = useState({
    party: '', valueFrom: '', valueTo: '', dateFrom: '', dateTo: '', termsText: '', status: '', type: '',
  });
  const [found, setFound] = useState(null);
  const [queue, setQueue] = useState(null);
  const [templates, setTemplates] = useState(null);
  const [adapter, setAdapter] = useState(null);
  const [detail, setDetail] = useState(null);
  const [notice, setNotice] = useState(null);

  // the panels that act on the selected contract
  const [comments, setComments] = useState('');
  const [signingOrder, setSigningOrder] = useState('parallel');
  const [amendValue, setAmendValue] = useState('');
  const [amendScope, setAmendScope] = useState('');
  const [compare, setCompare] = useState({ from: '', to: '', result: null });
  const [schedule, setSchedule] = useState({ date: '', quantity: '', amount: '' });
  const [milestone, setMilestone] = useState({ sequence: '', name: '', amount: '' });

  const post = (path, body) => api.post(path, body ?? {})
    .catch((err) => err.data ?? { ok: false, message: err.message });

  const loadLists = useCallback(() => {
    const query = Object.entries(search)
      .filter(([, v]) => v !== '')
      .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
      .join('&');
    api.get(`/orders/contracts${query ? `?${query}` : ''}`)
      .then(setFound).catch((err) => setFound(err.data ?? { contracts: [], count: 0 }));
    api.get('/orders/contract-review-queue').then(setQueue).catch(() => setQueue({ contracts: [] }));
    api.get('/orders/contract-templates').then(setTemplates).catch(() => setTemplates({ templates: [] }));
    api.get('/orders/contracts/signing-adapter').then(setAdapter).catch(() => setAdapter({ configured: false }));
  }, [search]);
  useEffect(() => { loadLists(); }, [loadLists]);

  const open = useCallback(async (contractId) => {
    const versions = await api.get(`/orders/contracts/${contractId}/versions`)
      .catch(() => ({ versions: [], signatures: [], milestones: [], callOffLines: [] }));
    setDetail({ contractId, ...versions });
    setCompare({ from: '', to: '', result: null });
  }, []);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    loadLists();
    if (detail?.contractId) open(detail.contractId);
  };

  return (
    <AdminPage
      title="Contracts"
      intro="What has been agreed with each party: the drafts waiting for review, the contracts out for signature, their versions and amendments, and everything that belongs to them."
    >
      {crumb({ label: 'Sales' }, { label: 'Contracts' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      <Alert tone="info">
        The documents on this page - contracts, letters, invoices and proformas - are produced by
        the document library. It is not part of this prototype wave, so a contract is recorded and
        its wording is kept, but no file is produced yet.
      </Alert>
      {found === null ? <Spinner /> : null}

      <Panel title="Find a contract">
        <div className="grid gap-4 md:grid-cols-4">
          <Field label="Party">
            <Input aria-label="Party" value={search.party} onChange={(e) => setSearch({ ...search, party: e.target.value })} />
          </Field>
          <Field label="Value from">
            <Input aria-label="Value from" value={search.valueFrom} onChange={(e) => setSearch({ ...search, valueFrom: e.target.value })} />
          </Field>
          <Field label="Value to">
            <Input aria-label="Value to" value={search.valueTo} onChange={(e) => setSearch({ ...search, valueTo: e.target.value })} />
          </Field>
          <Field label="Words in the terms">
            <Input aria-label="Words in the terms" value={search.termsText} onChange={(e) => setSearch({ ...search, termsText: e.target.value })} />
          </Field>
          <Field label="Agreed from">
            <Input aria-label="Agreed from" type="date" value={search.dateFrom} onChange={(e) => setSearch({ ...search, dateFrom: e.target.value })} />
          </Field>
          <Field label="Agreed to">
            <Input aria-label="Agreed to" type="date" value={search.dateTo} onChange={(e) => setSearch({ ...search, dateTo: e.target.value })} />
          </Field>
          <Field label="State">
            <Select aria-label="State" value={search.status} onChange={(e) => setSearch({ ...search, status: e.target.value })}>
              <option value="">Any</option>
              {['Draft', 'Approved', 'AwaitingSignatures', 'Signed', 'Declined', 'Completed']
                .map((s) => <option key={s} value={s}>{s}</option>)}
            </Select>
          </Field>
          <Field label="Kind">
            <Input aria-label="Kind" value={search.type} onChange={(e) => setSearch({ ...search, type: e.target.value })} />
          </Field>
        </div>
        {found?.denied === true ? (
          <Alert tone="warning">{found.message ?? 'You do not have the permission for this.'}</Alert>
        ) : null}
      </Panel>

      <Panel title={`Contracts (${found?.count ?? 0})`}>
        <Grid
          columns={[
            { header: 'Contract', render: (row) => row.id },
            { header: 'Kind', render: (row) => row.type },
            { header: 'Business model', render: (row) => (row.businessModel ?? '-') },
            { header: 'Value', render: (row) => (row.value ?? '-') },
            { header: 'What it covers', render: (row) => (row.scope ?? '-') },
            { header: 'State', render: (row) => <Badge tone={stateTone(row.status)}>{row.status}</Badge> },
            { header: 'Started', render: (row) => when(row.createdOnUtc) },
            {
              header: '',
              render: (row) => (
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" onClick={() => open(row.id)}>Open</Button>
                  <Button
                    variant="secondary"
                    onClick={async () => {
                      const res = await api.get(`/orders/contracts/${row.id}/export`)
                        .catch((err) => err.data ?? { ok: false, message: err.message });
                      say(res, res?.ok === true
                        ? `A folder named ${res.archive.fileName} is prepared with the signed contract, who signed it and when, the supporting documents and the amendments.`
                        : 'Nothing was changed.');
                    }}
                  >
                    Export
                  </Button>
                </div>
              ),
            },
          ]}
          rows={found?.contracts ?? []}
          empty="No contract matches."
        />
      </Panel>

      <Panel title={`Waiting for review (${(queue?.contracts ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Contract', render: (row) => row.id },
            { header: 'Kind', render: (row) => row.type },
            { header: 'Value', render: (row) => (row.value ?? '-') },
            { header: 'Sent', render: (row) => when(row.sentForReviewOnUtc) },
            {
              header: '',
              render: (row) => (
                <div className="flex flex-wrap gap-2">
                  <Button
                    onClick={async () => say(
                      await post('/orders/contracts/review', { contractId: row.id, decision: 'approve' }),
                      'The contract is approved. It can now be sent for signature.',
                    )}
                  >
                    Approve
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={async () => say(
                      await post('/orders/contracts/review', { contractId: row.id, decision: 'return', comments }),
                      'The contract goes back to the drafter with your comments.',
                    )}
                  >
                    Send back
                  </Button>
                </div>
              ),
            },
          ]}
          rows={queue?.contracts ?? []}
          empty="Nothing is waiting for review."
        />
        <div className="mt-4 max-w-xl">
          <Field label="Comments to send back with it" hint="A contract can only go back with a reason.">
            <Input aria-label="Comments to send back with it" value={comments} onChange={(e) => setComments(e.target.value)} />
          </Field>
        </div>
      </Panel>

      {detail ? (
        <Panel title={`Contract ${detail.contractId}`}>
          <Grid
            columns={[
              { header: 'Version', render: (row) => row.number },
              { header: 'Signed file', render: (row) => (row.signedFile ?? '-') },
              { header: 'Comments', render: (row) => (row.comments ?? '-') },
              { header: 'Made', render: (row) => when(row.createdOnUtc) },
            ]}
            rows={detail.versions ?? []}
            empty="No version yet."
          />
          <div className="grid gap-4 md:grid-cols-3 items-end mt-4">
            <Field label="Signing order">
              <Select aria-label="Signing order" value={signingOrder} onChange={(e) => setSigningOrder(e.target.value)}>
                <option value="parallel">Everyone at once</option>
                <option value="sequential">One after another</option>
              </Select>
            </Field>
            <Button onClick={async () => say(
              await post('/orders/contracts/signing', { contractId: detail.contractId, order: signingOrder }),
              'Each signer has been asked to sign.',
            )}
            >
              Send for signature
            </Button>
            <Button variant="secondary" onClick={async () => say(
              await post('/orders/contracts/complete', { contractId: detail.contractId }),
              'The contract is marked finished, so any guarantee can be released.',
            )}
            >
              Mark finished
            </Button>
          </div>
          <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
            {adapter?.configured === true
              ? `The signing service is configured (${(adapter.keys ?? []).length} credentials, never shown).`
              : 'No signing service is configured yet, so a request is recorded but nobody is asked to sign.'}
          </p>

          <h3 className="mt-6 font-semibold">Who has signed</h3>
          <Grid
            columns={[
              { header: 'Party', render: (row) => row.party },
              { header: 'Signer', render: (row) => row.signer },
              { header: 'When', render: (row) => when(row.signedOnUtc) },
              { header: 'From', render: (row) => (row.ipAddress ?? '-') },
              { header: 'Certificate', render: (row) => (row.certificateResult ?? '-') },
            ]}
            rows={detail.signatures ?? []}
            empty="Nobody has signed yet."
          />

          <h3 className="mt-6 font-semibold">Propose a change</h3>
          <div className="grid gap-4 md:grid-cols-3 items-end">
            <Field label="New value">
              <Input aria-label="New value" value={amendValue} onChange={(e) => setAmendValue(e.target.value)} />
            </Field>
            <Field label="New scope">
              <Input aria-label="New scope" value={amendScope} onChange={(e) => setAmendScope(e.target.value)} />
            </Field>
            <Button variant="secondary" onClick={async () => {
              const changes = {};
              if (amendValue !== '') changes.value = Number(amendValue);
              if (amendScope !== '') changes.scope = amendScope;
              const res = await post('/orders/contracts/amendments', {
                contractId: detail.contractId, changes,
              });
              say(res, res?.significant === true
                ? 'The change is bigger than the limits allow, so it goes for approval before the other party is asked.'
                : 'The change has been proposed. The other party can accept or reject it.');
            }}
            >
              Propose
            </Button>
          </div>

          <h3 className="mt-6 font-semibold">Compare two versions</h3>
          <div className="grid gap-4 md:grid-cols-3 items-end">
            <Field label="From version">
              <Input aria-label="From version" value={compare.from} onChange={(e) => setCompare({ ...compare, from: e.target.value })} />
            </Field>
            <Field label="To version">
              <Input aria-label="To version" value={compare.to} onChange={(e) => setCompare({ ...compare, to: e.target.value })} />
            </Field>
            <Button variant="secondary" onClick={async () => {
              const res = await api
                .get(`/orders/contracts/${detail.contractId}/compare?from=${compare.from}&to=${compare.to}`)
                .catch((err) => err.data ?? { ok: false, message: err.message });
              setCompare({ ...compare, result: res });
            }}
            >
              Compare
            </Button>
          </div>
          {compare.result?.ok === true ? (
            <Grid
              columns={[
                { header: 'Field', render: (row) => row.field },
                { header: `Version ${compare.result.from}`, render: (row) => JSON.stringify(row.left) },
                { header: `Version ${compare.result.to}`, render: (row) => JSON.stringify(row.right) },
                {
                  header: '',
                  render: (row) => {
                    if (compare.result.added.some((a) => a.field === row.field)) return <Badge tone="success">added</Badge>;
                    if (compare.result.deleted.some((d) => d.field === row.field)) return <Badge tone="warning">deleted</Badge>;
                    if (compare.result.changed.some((c) => c.field === row.field)) return <Badge>changed</Badge>;
                    return null;
                  },
                },
              ]}
              rows={compare.result.sideBySide ?? []}
              empty="Nothing to compare."
            />
          ) : null}

          <h3 className="mt-6 font-semibold">Delivery schedule and milestones</h3>
          <Grid
            columns={[
              { header: 'Line', render: (row) => row.id },
              { header: 'Date', render: (row) => day(row.date) },
              { header: 'Quantity', render: (row) => (row.quantity ?? '-') },
              { header: 'Amount', render: (row) => (row.amount ?? '-') },
              { header: 'Order', render: (row) => (row.orderId ? `order ${row.orderId}` : 'not called off yet') },
            ]}
            rows={detail.callOffLines ?? []}
            empty="No schedule line."
          />
          <div className="grid gap-4 md:grid-cols-4 items-end mt-4">
            <Field label="Date">
              <Input aria-label="Date" type="date" value={schedule.date} onChange={(e) => setSchedule({ ...schedule, date: e.target.value })} />
            </Field>
            <Field label="Quantity">
              <Input aria-label="Quantity" value={schedule.quantity} onChange={(e) => setSchedule({ ...schedule, quantity: e.target.value })} />
            </Field>
            <Field label="Amount">
              <Input aria-label="Amount" value={schedule.amount} onChange={(e) => setSchedule({ ...schedule, amount: e.target.value })} />
            </Field>
            <Button variant="secondary" onClick={async () => say(
              await post('/orders/contracts/schedule', {
                contractId: detail.contractId,
                date: schedule.date ? new Date(schedule.date).toISOString() : null,
                quantity: schedule.quantity === '' ? null : Number(schedule.quantity),
                amount: schedule.amount === '' ? null : Number(schedule.amount),
              }),
              'The schedule line is saved. An order will be raised on that date.',
            )}
            >
              Add a schedule line
            </Button>
          </div>
          <Grid
            columns={[
              { header: 'Order', render: (row) => row.sequence },
              { header: 'Milestone', render: (row) => row.name },
              { header: 'Amount', render: (row) => (row.amount ?? '-') },
              { header: 'State', render: (row) => <Badge tone={stateTone(row.status)}>{row.status}</Badge> },
              {
                header: '',
                render: (row) => (row.status === 'Complete' ? null : (
                  <Button variant="secondary" onClick={async () => say(
                    await post('/orders/contracts/milestones/complete', { milestoneId: row.id }),
                    'The milestone is marked finished and the next phase is now an order we can follow.',
                  )}
                  >
                    Mark finished
                  </Button>
                )),
              },
            ]}
            rows={detail.milestones ?? []}
            empty="No milestone."
          />
          <div className="grid gap-4 md:grid-cols-4 items-end mt-4">
            <Field label="Order in the plan">
              <Input aria-label="Order in the plan" value={milestone.sequence} onChange={(e) => setMilestone({ ...milestone, sequence: e.target.value })} />
            </Field>
            <Field label="Milestone">
              <Input aria-label="Milestone" value={milestone.name} onChange={(e) => setMilestone({ ...milestone, name: e.target.value })} />
            </Field>
            <Field label="Amount">
              <Input aria-label="Amount" value={milestone.amount} onChange={(e) => setMilestone({ ...milestone, amount: e.target.value })} />
            </Field>
            <Button variant="secondary" onClick={async () => say(
              await post('/orders/contracts/milestones', {
                contractId: detail.contractId,
                sequence: milestone.sequence === '' ? 1 : Number(milestone.sequence),
                name: milestone.name,
                amount: milestone.amount === '' ? null : Number(milestone.amount),
              }),
              'The milestone is saved.',
            )}
            >
              Add a milestone
            </Button>
          </div>
          <Citation>Prototype default - decision CALLOFF-PLACE pending</Citation>
        </Panel>
      ) : null}

      <Panel title={`Document templates (${(templates?.templates ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Template', render: (row) => row.code },
            { header: 'For', render: (row) => row.documentType },
            { header: 'Kind', render: (row) => (row.transactionType ?? 'any') },
            { header: 'Business model', render: (row) => (row.businessModel ?? 'any') },
            { header: 'Language', render: (row) => (row.language ?? 'any') },
            { header: 'Vertical', render: (row) => (row.vertical ?? 'any') },
          ]}
          rows={templates?.templates ?? []}
          empty="No template is configured."
        />
        <Citation>
          The templates belong to the document library and arrive with the configuration pack; the
          wording itself has not been supplied by the client yet.
        </Citation>
      </Panel>
    </AdminPage>
  );
}

export function AdminLettersAndSecurities() {
  const [letters, setLetters] = useState(null);
  const [securities, setSecurities] = useState(null);
  const [notice, setNotice] = useState(null);
  const [letter, setLetter] = useState({
    type: 'award', recipientEmail: '', contractId: '', language: '',
  });
  const [security, setSecurity] = useState({
    contractId: '', bank: '', number: '', amount: '', currency: '', expiryDate: '',
  });
  const [invocation, setInvocation] = useState({ documents: '', approvedBy: '' });

  const load = useCallback(() => {
    api.get('/orders/letters').then(setLetters).catch(() => setLetters({ letters: [] }));
    api.get('/orders/securities').then(setSecurities).catch(() => setSecurities({ securities: [] }));
  }, []);
  useEffect(() => { load(); }, [load]);

  const post = (path, body) => api.post(path, body ?? {})
    .catch((err) => err.data ?? { ok: false, message: err.message });
  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  return (
    <AdminPage
      title="Letters and guarantees"
      intro="The letters that tell a party they have been awarded the work, and the bank guarantees that stand behind a contract."
    >
      {crumb({ label: 'Sales' }, { label: 'Letters and guarantees' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {letters === null ? <Spinner /> : null}

      <Panel title={`Letters (${(letters?.letters ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Letter', render: (row) => row.id },
            { header: 'Kind', render: (row) => row.type },
            { header: 'To', render: (row) => (row.recipientEmail ?? '-') },
            { header: 'Template', render: (row) => (row.templateCode ?? 'none configured') },
            { header: 'Reply by', render: (row) => (row.deadlineUtc ? when(row.deadlineUtc) : 'no deadline set') },
            { header: 'State', render: (row) => <Badge tone={stateTone(row.status)}>{row.status}</Badge> },
            {
              header: '',
              render: (row) => (row.status === 'Sent' ? (
                <Button variant="secondary" onClick={async () => say(
                  await post('/orders/letters/accept', { letterId: row.id }),
                  'The letter is marked accepted, with the time.',
                )}
                >
                  Record acceptance
                </Button>
              ) : null),
            },
          ]}
          rows={letters?.letters ?? []}
          empty="No letter has been sent."
        />
        <div className="grid gap-4 md:grid-cols-5 items-end mt-4">
          <Field label="Kind">
            <Select aria-label="Kind" value={letter.type} onChange={(e) => setLetter({ ...letter, type: e.target.value })}>
              <option value="award">Award</option>
              <option value="acceptance">Acceptance</option>
              <option value="bank-notification">Bank notification</option>
            </Select>
          </Field>
          <Field label="To">
            <Input aria-label="To" value={letter.recipientEmail} onChange={(e) => setLetter({ ...letter, recipientEmail: e.target.value })} />
          </Field>
          <Field label="Contract">
            <Input aria-label="Contract" value={letter.contractId} onChange={(e) => setLetter({ ...letter, contractId: e.target.value })} />
          </Field>
          <Field label="Language">
            <Input aria-label="Language" value={letter.language} onChange={(e) => setLetter({ ...letter, language: e.target.value })} />
          </Field>
          <Button onClick={async () => say(
            await post('/orders/letters', {
              type: letter.type,
              recipientEmail: letter.recipientEmail || null,
              contractId: letter.contractId === '' ? null : Number(letter.contractId),
              language: letter.language || null,
            }),
            'The letter has been sent and we are keeping its deadline.',
          )}
          >
            Send a letter
          </Button>
        </div>
        <Button variant="secondary" className="mt-4" onClick={async () => say(
          await post('/orders/letters/run-task', {}),
          'Letters past their reply date are now marked as lapsed and staff have been told.',
        )}
        >
          Check the deadlines now
        </Button>
      </Panel>

      <Panel title={`Guarantees (${(securities?.securities ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Guarantee', render: (row) => row.number },
            { header: 'Bank', render: (row) => row.bank },
            { header: 'Contract', render: (row) => row.contractId },
            { header: 'Amount', render: (row) => `${row.amount} ${row.currency}` },
            { header: 'Expires', render: (row) => day(row.expiryDate) },
            { header: 'State', render: (row) => <Badge tone={stateTone(row.status)}>{row.status}</Badge> },
            {
              header: '',
              render: (row) => (row.status === 'Active' ? (
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" onClick={async () => say(
                    await post('/orders/securities/release', { securityId: row.id }),
                    'The guarantee is released.',
                  )}
                  >
                    Release
                  </Button>
                  <Button variant="secondary" onClick={async () => {
                    const res = await post('/orders/securities/invoke', {
                      securityId: row.id,
                      documents: invocation.documents === '' ? [] : invocation.documents.split(',').map((d) => d.trim()),
                      approvedBy: invocation.approvedBy || null,
                    });
                    say(res, res?.ok === true
                      ? 'The guarantee has been called in and the bank has been written to.'
                      : 'Nothing was changed.');
                  }}
                  >
                    Call it in
                  </Button>
                </div>
              ) : null),
            },
          ]}
          rows={securities?.securities ?? []}
          empty="No guarantee is recorded."
        />
        <div className="grid gap-4 md:grid-cols-3 items-end mt-4">
          <Field label="Papers behind the claim" hint="Separate them with commas.">
            <Input aria-label="Papers behind the claim" value={invocation.documents} onChange={(e) => setInvocation({ ...invocation, documents: e.target.value })} />
          </Field>
          <Field label="Approved by" hint="A claim cannot be made without an approval.">
            <Input aria-label="Approved by" value={invocation.approvedBy} onChange={(e) => setInvocation({ ...invocation, approvedBy: e.target.value })} />
          </Field>
          <Button variant="secondary" onClick={async () => say(
            await post('/orders/securities/run-task', {}),
            'Guarantees close to their expiry date have been flagged to finance.',
          )}
          >
            Check the expiry dates now
          </Button>
        </div>
        <div className="grid gap-4 md:grid-cols-6 items-end mt-6">
          <Field label="Contract">
            <Input aria-label="Contract" value={security.contractId} onChange={(e) => setSecurity({ ...security, contractId: e.target.value })} />
          </Field>
          <Field label="Bank">
            <Input aria-label="Bank" value={security.bank} onChange={(e) => setSecurity({ ...security, bank: e.target.value })} />
          </Field>
          <Field label="Number">
            <Input aria-label="Number" value={security.number} onChange={(e) => setSecurity({ ...security, number: e.target.value })} />
          </Field>
          <Field label="Amount">
            <Input aria-label="Amount" value={security.amount} onChange={(e) => setSecurity({ ...security, amount: e.target.value })} />
          </Field>
          <Field label="Currency">
            <Input aria-label="Currency" value={security.currency} onChange={(e) => setSecurity({ ...security, currency: e.target.value })} />
          </Field>
          <Field label="Expires">
            <Input aria-label="Expires" type="date" value={security.expiryDate} onChange={(e) => setSecurity({ ...security, expiryDate: e.target.value })} />
          </Field>
        </div>
        <Button className="mt-4" onClick={async () => say(
          await post('/orders/securities', {
            contractId: security.contractId === '' ? null : Number(security.contractId),
            bank: security.bank,
            number: security.number,
            amount: security.amount === '' ? null : Number(security.amount),
            currency: security.currency,
            expiryDate: security.expiryDate || null,
          }),
          'The guarantee is recorded against the contract.',
        )}
        >
          Record a guarantee
        </Button>
      </Panel>
    </AdminPage>
  );
}

export function AdminInvoices() {
  const [fields, setFields] = useState(null);
  const [invoices, setInvoices] = useState(null);
  const [notice, setNotice] = useState(null);
  const [orderId, setOrderId] = useState('');
  const [reference, setReference] = useState('');

  const load = useCallback(() => {
    api.get('/orders/invoice-fields').then(setFields).catch(() => setFields({ missing: [], values: {} }));
    api.get('/orders/invoices').then(setInvoices).catch(() => setInvoices({ invoices: [] }));
  }, []);
  useEffect(() => { load(); }, [load]);

  const post = (path, body) => api.post(path, body ?? {})
    .catch((err) => err.data ?? { ok: false, message: err.message });
  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  return (
    <AdminPage
      title="Invoices"
      intro="The invoices and receipts the shop has issued, and the company details that must appear on them."
    >
      {crumb({ label: 'Configuration' }, { label: 'Invoices' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {fields === null ? <Spinner /> : null}

      <Panel title="Company details on an invoice">
        <Grid
          columns={[
            { header: 'Detail', render: (row) => row.label },
            { header: 'Value', render: (row) => (row.value ?? 'not filled in') },
            {
              header: '',
              render: (row) => (row.value
                ? <Badge tone="success">filled in</Badge>
                : <Badge tone="warning">needed</Badge>),
            },
          ]}
          rows={[
            { label: 'Legal name', value: fields?.values?.['ord.invoice.companylegalname'] ?? null },
            { label: 'Address', value: fields?.values?.['ord.invoice.companyaddress'] ?? null },
            { label: 'Tax registration number', value: fields?.values?.['ord.invoice.companytaxnumber'] ?? null },
          ]}
          empty="-"
        />
        {fields?.complete === false ? (
          <Alert tone="warning">
            {fields.message ?? 'Invoices cannot be issued until the company invoice details are completed.'}
            {' '}
            Issuing starts again by itself once the details are filled in; these values come from
            the configuration pack.
          </Alert>
        ) : null}
      </Panel>

      <Panel title={`Issued (${(invoices?.invoices ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Number', render: (row) => row.number },
            { header: 'Kind', render: (row) => row.type },
            { header: 'Order', render: (row) => (row.orderId ?? '-') },
            { header: 'Seller', render: (row) => (row.vendorName ?? 'the shop') },
            { header: 'Issued', render: (row) => when(row.issuedOnUtc) },
            {
              header: 'Document',
              render: (row) => (row.rendered
                ? <Badge tone="success">produced</Badge>
                : <Badge>waiting for the document library</Badge>),
            },
          ]}
          rows={invoices?.invoices ?? []}
          empty="Nothing has been issued yet."
        />
        <div className="grid gap-4 md:grid-cols-4 items-end mt-4">
          <Field label="Order">
            <Input aria-label="Order" value={orderId} onChange={(e) => setOrderId(e.target.value)} />
          </Field>
          <Button onClick={async () => say(
            await post('/orders/invoices/issue', { orderId: orderId === '' ? null : Number(orderId) }),
            'The invoice is issued.',
          )}
          >
            Issue for an order
          </Button>
          <Field label="Checkout reference">
            <Input aria-label="Checkout reference" value={reference} onChange={(e) => setReference(e.target.value)} />
          </Field>
          <Button variant="secondary" onClick={async () => say(
            await post('/orders/invoices/checkout', { checkoutReference: reference }),
            'Every part of that checkout now has its own invoice, naming its seller.',
          )}
          >
            Issue for a whole checkout
          </Button>
        </div>
        <Button variant="secondary" className="mt-4" onClick={async () => say(
          await post('/orders/invoices/run-task', {}),
          'The invoices that were waiting have been issued.',
        )}
        >
          Run the invoice job now
        </Button>
      </Panel>
    </AdminPage>
  );
}
