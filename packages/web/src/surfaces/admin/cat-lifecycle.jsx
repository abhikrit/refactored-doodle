// nopCommerce administration - how a listing goes on sale (batch C of PRD-CAT section 11.1):
//
//   Moderation queue and decision page              CAT-022, CAT-043
//   Moderation queues, steps and assignment rules   CAT-022
//   Product edit: listing state panel, submit, versions and compare   CAT-022, CAT-023
//
// Both moderation features are held by a decision that is still open, so each screen says so.

import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../lib/api.js';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, Checkbox, Citation, Field, Grid, Input, KeyValue, Panel,
  Select, Spinner, Textarea,
} from '../../ui/nop/kit.jsx';

const crumb = (...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: 'Catalog' }, ...items]} />
);

const stateTone = (state) => ({
  Published: 'green',
  Approved: 'green',
  InReview: 'amber',
  Draft: 'slate',
  Paused: 'amber',
  Rejected: 'red',
  Withdrawn: 'red',
  Archived: 'slate',
}[state] ?? 'slate');

const HELD = 'This part of the catalogue follows a decision that is still open, so the prototype uses the option the specification proposes.';

/* ============================================================ the worklist ============== */

/** CAT-043 and CAT-022: the queue an approver works, and the decision page. */
export function AdminModerationQueue() {
  const [view, setView] = useState(null);
  const [queues, setQueues] = useState(null);
  const [notice, setNotice] = useState(null);
  const [open, setOpen] = useState(null);
  const [form, setForm] = useState({ decision: 'approve', reason: '' });
  const [queueId, setQueueId] = useState('');

  const load = useCallback(() => {
    api.get(`/catalogue/moderation/worklist${queueId ? `?queueId=${queueId}` : ''}`)
      .then(setView)
      .catch((err) => setView({ ok: false, message: err.message, denied: err.status === 403 }));
    api.get('/catalogue/moderation/queues').then(setQueues).catch(() => setQueues(null));
  }, [queueId]);
  useEffect(load, [load]);

  const decide = async () => {
    const res = await api.post(`/catalogue/products/${open.productId}/lifecycle/decide`, {
      decision: form.decision, reason: form.reason,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({ tone: 'warning', text: res.message ?? 'The decision was not recorded.' });
      return;
    }
    setNotice({
      tone: 'success',
      text: res.lastStep === false
        ? `Recorded. It now waits for ${res.currentStep.role}.`
        : `Recorded. The listing is ${res.state}.`,
    });
    setOpen(null);
    setForm({ decision: 'approve', reason: '' });
    load();
  };

  if (!view) {
    return (
      <AdminPage title="Listings to review" breadcrumb={crumb({ label: 'Listings to review' })}><Spinner /></AdminPage>
    );
  }
  if (view.ok !== true) {
    return (
      <AdminPage title="Listings to review" breadcrumb={crumb({ label: 'Listings to review' })}>
        <Alert tone="warning" title="Access denied">
          Deciding on listings is for the people the queue's steps name.
        </Alert>
      </AdminPage>
    );
  }

  return (
    <AdminPage
      title="Listings to review"
      breadcrumb={crumb({ label: 'Listings to review' })}
      intro="What sellers and staff have sent for review, oldest first, with what the quality check and the shop rules say about each."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      <Alert tone="info">{HELD}</Alert>

      <Panel title="The queue" bodyClass="p-0">
        <div className="p-3 border-b border-nop-border">
          <Field label="Which queue">
            <Select value={queueId} onChange={(e) => setQueueId(e.target.value)}>
              <option value="">every queue I work</option>
              {(queues?.queues ?? []).map((q) => <option key={q.id} value={q.id}>{q.name}</option>)}
            </Select>
          </Field>
        </div>
        <Grid
          columns={[
            {
              key: 'productName',
              header: 'Listing',
              render: (i) => (
                <Link className="underline hover:brand-text" to={`/admin/catalog/products/${i.productId}`}>
                  {i.productName}
                </Link>
              ),
            },
            { key: 'sellerName', header: 'Seller' },
            { key: 'categories', header: 'Categories', render: (i) => i.categories.join(', ') || '-' },
            { key: 'submittedOnUtc', header: 'Sent in', render: (i) => new Date(i.submittedOnUtc).toLocaleString() },
            { key: 'round', header: 'Round' },
            {
              key: 'quality',
              header: 'Quality check',
              render: (i) => (i.quality?.maySubmit
                ? <Badge tone="green">nothing missing</Badge>
                : <Badge tone="amber">{`${(i.quality?.missing ?? []).length} missing`}</Badge>),
            },
            {
              key: 'policy',
              header: 'Shop rules',
              render: (i) => (i.policy?.checked
                ? (i.policy.pass
                  ? <Badge tone="green">clean</Badge>
                  : <Badge tone="red">{`${i.policy.blocked.length} blocked`}</Badge>)
                : <span className="text-nop-muted">not checked in this wave</span>),
            },
            {
              key: 'currentStep',
              header: 'Waiting for',
              render: (i) => (i.currentStep
                ? `${i.currentStep.role} (step ${i.currentStep.order})`
                : '-'),
            },
            {
              key: 'decide',
              header: '',
              align: 'right',
              render: (i) => (
                <Button
                  size="sm"
                  variant={i.mineToDecide ? 'primary' : 'default'}
                  onClick={() => { setOpen(i); setForm({ decision: 'approve', reason: '' }); }}
                >
                  Open
                </Button>
              ),
            },
          ]}
          rows={view.items}
          rowKey={(i) => i.itemId}
          empty="Nothing is waiting to be reviewed."
        />
      </Panel>

      {open && (
        <Panel title={`Decide: ${open.productName}`} subtitle={`Sent in by ${open.submittedBy}`}>
          <KeyValue rows={[
            ['Seller', open.sellerName],
            ['Categories', open.categories.join(', ') || '-'],
            ['Queue', open.queueName],
            ['Waiting for', open.currentStep ? `${open.currentStep.role} (step ${open.currentStep.order})` : '-'],
            ['Quality check', open.quality?.maySubmit
              ? 'nothing is missing'
              : `missing: ${(open.quality?.missing ?? []).join(', ')}`],
            ['Shop rules', open.policy?.checked
              ? (open.policy.pass ? 'nothing blocked' : open.policy.blocked.map((b) => b.message).join('; '))
              : 'the prohibited rules are not installed in this wave, so nothing was checked'],
          ]}
          />
          <Field label="Decision" required>
            <Select value={form.decision} onChange={(e) => setForm({ ...form, decision: e.target.value })}>
              <option value="approve">Approve</option>
              <option value="request-changes">Ask for changes</option>
              <option value="reject">Reject</option>
            </Select>
          </Field>
          <Field
            label="Reason"
            required={form.decision !== 'approve'}
            hint="A reason is needed to reject a listing or ask for changes. The seller is told what you write."
          >
            <Textarea rows={3} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} />
          </Field>
          <div className="flex gap-2">
            <Button variant="brand" onClick={decide}>Record the decision</Button>
            <Button onClick={() => setOpen(null)}>Cancel</Button>
          </div>
          <Citation className="mt-3">
            Nobody decides a listing they sent in themselves, and a listing goes on sale only after the last step has
            agreed and the shop rules allow it.
          </Citation>
        </Panel>
      )}
    </AdminPage>
  );
}

/* ============================================================ the queues and rules ====== */

/** CAT-022: the queues, their steps and the rules that choose between them. */
export function AdminModerationQueues() {
  const [view, setView] = useState(null);
  const [roles, setRoles] = useState([]);
  const [categories, setCategories] = useState([]);
  const [vendors, setVendors] = useState([]);
  const [notice, setNotice] = useState(null);
  const [queue, setQueue] = useState({
    id: null, name: '', isDefault: false, forSellers: false, steps: 'Administrators',
  });
  const [rule, setRule] = useState({
    priority: 10, queueId: '', categoryId: '', vendorId: '', sellerTier: '', isActive: true,
  });

  const load = useCallback(() => {
    api.get('/catalogue/moderation/queues').then(setView).catch((err) => setView({ ok: false, message: err.message }));
    api.get('/identity/roles').then((d) => setRoles(Array.isArray(d) ? d : (d.roles ?? []))).catch(() => setRoles([]));
    api.get('/catalogue/taxonomy/admin').then((d) => setCategories(Array.isArray(d) ? d : [])).catch(() => setCategories([]));
    api.get('/catalogue/vendors').then((d) => setVendors(Array.isArray(d) ? d : (d.vendors ?? []))).catch(() => setVendors([]));
  }, []);
  useEffect(load, [load]);

  const saveQueue = async () => {
    const steps = queue.steps.split(',').map((s) => s.trim()).filter(Boolean)
      .map((role, i) => ({ order: i + 1, role }));
    const res = await api.post('/catalogue/moderation/queues', {
      id: queue.id, name: queue.name, isDefault: queue.isDefault, forSellers: queue.forSellers, steps,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({ tone: 'warning', text: res.message ?? 'The queue was not saved.' });
      return;
    }
    setNotice({
      tone: 'success',
      text: `Saved. ${res.listingsInReviewUnchanged} listings already in review keep the queue they were given.`,
    });
    setQueue({
      id: null, name: '', isDefault: false, forSellers: false, steps: 'Administrators',
    });
    load();
  };

  const saveRule = async () => {
    const res = await api.post('/catalogue/moderation/rules', {
      priority: Number(rule.priority),
      queueId: Number(rule.queueId),
      categoryId: rule.categoryId === '' ? null : Number(rule.categoryId),
      vendorId: rule.vendorId === '' ? null : Number(rule.vendorId),
      sellerTier: rule.sellerTier === '' ? null : rule.sellerTier,
      isActive: rule.isActive,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({ tone: 'warning', text: res.message ?? 'The rule was not saved.' });
      return;
    }
    setNotice({ tone: 'success', text: `Saved. Listings that match it go to ${res.queue}.` });
    setRule({
      priority: 10, queueId: '', categoryId: '', vendorId: '', sellerTier: '', isActive: true,
    });
    load();
  };

  if (!view) {
    return (
      <AdminPage title="Review queues" breadcrumb={crumb({ label: 'Review queues' })}><Spinner /></AdminPage>
    );
  }

  return (
    <AdminPage
      title="Review queues"
      breadcrumb={crumb({ label: 'Review queues' })}
      intro="Who reviews what. A listing goes to the queue of the first active rule that matches it, and to the default queue when none does."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      <Alert tone="info">{HELD}</Alert>
      {view.engine?.stated === false && (
        <Alert tone="info" title="Which workflow runs the reviews is not settled">
          {view.engine.note}
        </Alert>
      )}

      <Panel title="Queues" bodyClass="p-0">
        <Grid
          columns={[
            { key: 'name', header: 'Queue' },
            {
              key: 'steps',
              header: 'Steps, in order',
              render: (q) => (q.steps ?? []).map((s) => `${s.order}. ${s.role}`).join('  ') || 'none yet',
            },
            {
              key: 'isDefault',
              header: 'Default',
              render: (q) => (q.isDefault ? <Badge tone="green">yes</Badge> : 'no'),
            },
            {
              key: 'forSellers',
              header: 'For seller listings',
              render: (q) => (q.forSellers ? 'yes' : 'no'),
            },
            {
              key: 'edit',
              header: '',
              align: 'right',
              render: (q) => (
                <Button
                  size="sm"
                  onClick={() => setQueue({
                    id: q.id,
                    name: q.name,
                    isDefault: q.isDefault === true,
                    forSellers: q.forSellers === true,
                    steps: (q.steps ?? []).map((s) => s.role).join(', '),
                  })}
                >
                  Edit
                </Button>
              ),
            },
          ]}
          rows={view.queues ?? []}
          rowKey={(q) => q.id}
          empty="No queue yet, so nothing can be sent for review."
        />
      </Panel>

      <Panel title={queue.id ? 'Edit the queue' : 'Add a queue'}>
        <Field label="Name" required>
          <Input value={queue.name} onChange={(e) => setQueue({ ...queue, name: e.target.value })} />
        </Field>
        <Field
          label="Steps, in order"
          required
          hint="The roles that must agree, separated by commas. The first one decides first."
        >
          <Input value={queue.steps} onChange={(e) => setQueue({ ...queue, steps: e.target.value })} />
        </Field>
        <p className="text-[11.5px] text-nop-muted mb-3">
          {`Roles in this shop: ${roles.map((r) => r.systemName ?? r.name).join(', ')}`}
        </p>
        <div className="mb-3">
          <Checkbox
            label="Use this queue when no rule matches"
            checked={queue.isDefault}
            onChange={(e) => setQueue({ ...queue, isDefault: e.target.checked })}
          />
        </div>
        <div className="mb-3">
          <Checkbox
            label="This queue is for listings sellers send in"
            checked={queue.forSellers}
            onChange={(e) => setQueue({ ...queue, forSellers: e.target.checked })}
          />
        </div>
        <Button variant="brand" onClick={saveQueue} disabled={queue.name === ''}>
          {queue.id ? 'Save' : 'Add'}
        </Button>
        <Citation className="mt-3">
          Changing a queue never moves a listing that is already being reviewed: it keeps the queue and the steps it
          was given.
        </Citation>
      </Panel>

      <Panel title="Rules" subtitle="Tried in order, lowest number first" bodyClass="p-0">
        <Grid
          columns={[
            { key: 'priority', header: 'Order' },
            {
              key: 'queueId',
              header: 'Goes to',
              render: (r) => (view.queues ?? []).find((q) => Number(q.id) === Number(r.queueId))?.name ?? r.queueId,
            },
            {
              key: 'categoryId',
              header: 'Category',
              render: (r) => (r.categoryId
                ? categories.find((c) => Number(c.id) === Number(r.categoryId))?.name ?? r.categoryId
                : 'any'),
            },
            {
              key: 'vendorId',
              header: 'Seller',
              render: (r) => (r.vendorId
                ? vendors.find((v) => Number(v.id) === Number(r.vendorId))?.name ?? r.vendorId
                : 'any'),
            },
            { key: 'sellerTier', header: 'Seller band', render: (r) => r.sellerTier ?? 'any' },
            {
              key: 'isActive',
              header: 'State',
              render: (r) => (r.isActive ? <Badge tone="green">active</Badge> : <Badge tone="slate">off</Badge>),
            },
          ]}
          rows={view.rules ?? []}
          rowKey={(r) => r.id}
          empty="No rule yet, so everything goes to the default queue."
        />
      </Panel>

      <Panel title="Add a rule">
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Order" required hint="Lower numbers are tried first.">
            <Input type="number" value={rule.priority} onChange={(e) => setRule({ ...rule, priority: e.target.value })} />
          </Field>
          <Field label="Goes to which queue" required>
            <Select value={rule.queueId} onChange={(e) => setRule({ ...rule, queueId: e.target.value })}>
              <option value="">choose one</option>
              {(view.queues ?? []).map((q) => <option key={q.id} value={q.id}>{q.name}</option>)}
            </Select>
          </Field>
          <Field label="Only this category">
            <Select value={rule.categoryId} onChange={(e) => setRule({ ...rule, categoryId: e.target.value })}>
              <option value="">any</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
          <Field label="Only this seller">
            <Select value={rule.vendorId} onChange={(e) => setRule({ ...rule, vendorId: e.target.value })}>
              <option value="">any</option>
              {vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
            </Select>
          </Field>
          <Field label="Only this seller band" hint="The band a seller is in, as seller management sets it.">
            <Input value={rule.sellerTier} onChange={(e) => setRule({ ...rule, sellerTier: e.target.value })} />
          </Field>
        </div>
        <div className="mb-3">
          <Checkbox
            label="Active"
            checked={rule.isActive}
            onChange={(e) => setRule({ ...rule, isActive: e.target.checked })}
          />
        </div>
        <Button variant="brand" onClick={saveRule} disabled={rule.queueId === ''}>Add the rule</Button>
      </Panel>
    </AdminPage>
  );
}

/* ============================================================ the editor tabs =========== */

/** CAT-022 on the product edit page: where the listing stands and what may happen next. */
export function LifecycleTab({ productId, onChanged }) {
  const [state, setState] = useState(null);
  const [decision, setDecision] = useState(null);
  const [queue, setQueue] = useState(null);
  const [notice, setNotice] = useState(null);
  const [reason, setReason] = useState('');

  const load = useCallback(() => {
    api.get(`/catalogue/products/${productId}/state`).then(setState).catch(() => setState(null));
    api.get(`/catalogue/products/${productId}/decision`).then(setDecision).catch(() => setDecision(null));
    api.get(`/catalogue/products/${productId}/queue`).then(setQueue).catch(() => setQueue(null));
  }, [productId]);
  useEffect(load, [load]);

  const act = async (operation) => {
    const res = await api.post(`/catalogue/products/${productId}/lifecycle/${operation}`, { reason })
      .catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({ tone: 'warning', text: res.message ?? 'Nothing happened.' });
      return;
    }
    setNotice({
      tone: 'success',
      text: operation === 'submit'
        ? `Sent for review. It is in ${res.queue}, waiting for ${res.currentStep.role}.`
        : `Done. The listing is ${res.state}.`,
    });
    setReason('');
    load();
    onChanged?.();
  };

  if (!state) return <Spinner />;

  return (
    <div className="space-y-4">
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="Where this listing stands">
        <KeyValue rows={[
          ['State', <Badge tone={stateTone(state.state)}>{state.state}</Badge>],
          ['On sale', state.product?.published ? 'yes' : 'no'],
          state.pauseReasons?.length > 0 ? ['Held back because', state.pauseReasons.join(', ')] : null,
          ['Would be reviewed in', queue?.queue
            ? `${queue.queue.name}${queue.byDefault ? ' (the default queue)' : ''}`
            : 'no queue is configured'],
          decision?.decision ? ['Last decision', `${decision.decision} by ${decision.decidedBy ?? 'someone'}`] : null,
          decision?.reason ? ['Reason given', decision.reason] : null,
        ]}
        />
        {state.mandatory?.ok !== true && (
          <Alert tone="warning" className="mt-3" title="This listing cannot be sent for review yet">
            {state.mandatory?.message}
          </Alert>
        )}
      </Panel>

      <Panel title="What can happen next">
        <Field label="Reason" hint="Needed to pause or withdraw a listing, and when a review asks for changes.">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button variant="brand" onClick={() => act('submit')}>Send for review</Button>
          <Button onClick={() => act('publish')}>Put on sale</Button>
          <Button onClick={() => act('pause')}>Pause</Button>
          <Button onClick={() => act('resume')}>Resume</Button>
          <Button onClick={() => act('archive')}>Archive</Button>
        </div>
        <Citation className="mt-3">
          A listing is on sale only in the on-sale state, whichever way it is saved: a tick on this form, a bulk edit,
          an import or the API all go through the same gate.
        </Citation>
      </Panel>

      {(decision?.steps ?? []).length > 0 && (
        <Panel title="The review so far" bodyClass="p-0">
          <Grid
            columns={[
              { key: 'order', header: 'Step' },
              { key: 'role', header: 'Who decides' },
              { key: 'state', header: 'Outcome', render: (s) => s.state ?? 'not reached' },
              { key: 'decidedBy', header: 'Decided by', render: (s) => s.decidedBy ?? '-' },
              { key: 'reason', header: 'Reason', render: (s) => s.reason ?? '-' },
            ]}
            rows={decision.steps}
            rowKey={(s) => s.order}
          />
        </Panel>
      )}
    </div>
  );
}

/** CAT-023 on the product edit page: every version, the comparison and the restore. */
export function VersionsTab({ productId, onChanged }) {
  const [view, setView] = useState(null);
  const [compare, setCompare] = useState({ from: '', to: '', result: null });
  const [draft, setDraft] = useState(null);
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    api.get(`/catalogue/products/${productId}/versions`).then(setView).catch(() => setView({ ok: false }));
    api.get(`/catalogue/products/${productId}/draft`).then(setDraft).catch(() => setDraft(null));
  }, [productId]);
  useEffect(load, [load]);

  const run = async () => {
    const res = await api.get(`/catalogue/products/${productId}/versions/compare?from=${compare.from}&to=${compare.to}`)
      .catch((err) => ({ ok: false, message: err.message }));
    setCompare({ ...compare, result: res });
  };

  const restore = async (version) => {
    const res = await api.post(`/catalogue/products/${productId}/versions/${version}/restore`, {})
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: `Version ${res.fromVersion} is back, kept as version ${res.newVersion}. The listing is not put on sale by a restore.` }
      : { tone: 'warning', text: res.message ?? 'Nothing was restored.' });
    load();
    onChanged?.();
  };

  const resolveDraft = async (choice) => {
    const res = await api.post(`/catalogue/products/${productId}/draft/${choice}`, {})
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: choice === 'restore' ? 'Your unsaved work is back on the form.' : 'The unsaved work was thrown away.' }
      : { tone: 'warning', text: res.message ?? 'Nothing happened.' });
    load();
    onChanged?.();
  };

  if (!view) return <Spinner />;

  return (
    <div className="space-y-4">
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      {draft?.buffer && (
        <Alert tone="info" title="You have unsaved work on this listing">
          <p>{`Saved automatically at ${new Date(draft.savedOnUtc).toLocaleString()}: ${draft.fields.join(', ')}.`}</p>
          <div className="flex gap-2 mt-2">
            <Button size="sm" variant="primary" onClick={() => resolveDraft('restore')}>Put it back</Button>
            <Button size="sm" onClick={() => resolveDraft('discard')}>Throw it away</Button>
          </div>
        </Alert>
      )}

      <Panel title="Versions" subtitle="Every save keeps one, whichever way the listing was saved" bodyClass="p-0">
        <Grid
          columns={[
            { key: 'version', header: 'Version' },
            { key: 'createdOnUtc', header: 'Saved', render: (v) => new Date(v.createdOnUtc).toLocaleString() },
            { key: 'createdBy', header: 'By' },
            { key: 'source', header: 'From' },
            { key: 'name', header: 'Name then' },
            {
              key: 'restore',
              header: '',
              align: 'right',
              render: (v) => <Button size="sm" onClick={() => restore(v.version)}>Restore</Button>,
            },
          ]}
          rows={view.versions ?? []}
          rowKey={(v) => v.id}
          empty="No version yet."
        />
      </Panel>

      <Panel title="Compare two versions">
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="From version">
            <Select value={compare.from} onChange={(e) => setCompare({ ...compare, from: e.target.value })}>
              <option value="">choose one</option>
              {(view.versions ?? []).map((v) => <option key={v.id} value={v.version}>{v.version}</option>)}
            </Select>
          </Field>
          <Field label="To version">
            <Select value={compare.to} onChange={(e) => setCompare({ ...compare, to: e.target.value })}>
              <option value="">choose one</option>
              {(view.versions ?? []).map((v) => <option key={v.id} value={v.version}>{v.version}</option>)}
            </Select>
          </Field>
        </div>
        <Button onClick={run} disabled={compare.from === '' || compare.to === ''}>Compare</Button>
        {compare.result?.ok === true && (
          <div className="mt-3">
            <Grid
              columns={[
                { key: 'field', header: 'What' },
                { key: 'before', header: 'Was', render: (c) => String(c.before ?? '-') },
                { key: 'after', header: 'Became', render: (c) => String(c.after ?? '-') },
              ]}
              rows={compare.result.changes}
              rowKey={(c) => c.field}
              empty="Nothing changed between those two."
            />
          </div>
        )}
        {compare.result?.ok === false && <Alert tone="warning" className="mt-3">{compare.result.message}</Alert>}
      </Panel>
    </div>
  );
}
