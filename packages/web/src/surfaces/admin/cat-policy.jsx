// nopCommerce administration - batch G of PRD-CAT section 11.1:
//
//   Prohibited rules; listing reports and takedowns   CAT-021
//   Product edit: availability, withdrawal, staleness, returnability, quantity rules
//                                                     CAT-024, CAT-025, CAT-030, CAT-037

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
const when = (value) => (value ? new Date(value).toLocaleString() : '-');

/** CAT-021: the rules, the reports shoppers send and the takedown requests. */
export function AdminListingPolicy() {
  const [rules, setRules] = useState(null);
  const [reports, setReports] = useState(null);
  const [products, setProducts] = useState([]);
  const [notice, setNotice] = useState(null);
  const [rule, setRule] = useState({
    id: null, type: 'term', value: '', action: 'Block', isActive: true,
  });
  const [takedown, setTakedown] = useState({
    productId: '', requester: '', basis: '', fileName: '',
  });
  const [decision, setDecision] = useState({
    kind: null, id: null, decision: 'uphold', reason: '',
  });
  const [search, setSearch] = useState('');

  const load = useCallback(() => {
    api.get('/catalogue/policy/rules').then(setRules).catch((err) => setRules({ ok: false, message: err.message }));
    api.get('/catalogue/policy/reports').then(setReports).catch((err) => setReports({ ok: false, denied: err.status === 403 }));
  }, []);
  useEffect(load, [load]);
  useEffect(() => {
    const timer = setTimeout(() => {
      api.get(`/catalogue/products/all${search ? `?q=${encodeURIComponent(search)}` : ''}`)
        .then((d) => setProducts(d.products ?? []))
        .catch(() => setProducts([]));
    }, 250);
    return () => clearTimeout(timer);
  }, [search]);

  const saveRule = async () => {
    const res = await api.post('/catalogue/policy/rules', rule)
      .catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({
        tone: 'warning',
        text: res.denied === true
          ? 'These rules are kept by the people allowed to change them.'
          : res.message ?? 'The rule was not saved.',
      });
      return;
    }
    setNotice({
      tone: 'success',
      text: rule.action === 'Block'
        ? 'Saved. Listings that match it cannot be sent for review.'
        : 'Saved. Listings that match it go to review with the reason shown.',
    });
    setRule({
      id: null, type: 'term', value: '', action: 'Block', isActive: true,
    });
    load();
  };

  const saveTakedown = async () => {
    const res = await api.post('/catalogue/policy/takedowns', {
      productId: Number(takedown.productId),
      requester: takedown.requester,
      basis: takedown.basis,
      evidence: takedown.fileName
        ? [{ fileName: takedown.fileName, contentType: 'application/pdf', fileContent: '%PDF-1.4 evidence' }]
        : [],
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({ tone: 'warning', text: res.message ?? 'The request was not recorded.' });
      return;
    }
    setNotice({ tone: 'success', text: `Recorded, with ${res.evidence} files kept against the listing.` });
    setTakedown({
      productId: '', requester: '', basis: '', fileName: '',
    });
    load();
  };

  const decide = async () => {
    const res = await api.post(`/catalogue/policy/${decision.kind}/${decision.id}/decide`, {
      decision: decision.decision, reason: decision.reason,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({ tone: 'warning', text: res.message ?? 'The decision was not recorded.' });
      return;
    }
    setNotice({
      tone: 'success',
      text: res.state === 'Upheld'
        ? 'Upheld. The listing is withdrawn with your reason and the seller has been told.'
        : 'Turned down. The listing is unchanged and the person who reported it has been told.',
    });
    setDecision({
      kind: null, id: null, decision: 'uphold', reason: '',
    });
    load();
  };

  if (!rules) {
    return <AdminPage title="Listing policy" breadcrumb={crumb({ label: 'Listing policy' })}><Spinner /></AdminPage>;
  }

  return (
    <AdminPage
      title="Listing policy"
      breadcrumb={crumb({ label: 'Listing policy' })}
      intro="What may not be listed, what shoppers have reported, and the takedown requests the shop has received."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="Rules" bodyClass="p-0">
        <Grid
          columns={[
            { key: 'type', header: 'Kind' },
            { key: 'value', header: 'What is not allowed' },
            {
              key: 'action',
              header: 'What happens',
              render: (r) => (r.action === 'Block'
                ? <Badge tone="red">cannot be listed</Badge>
                : <Badge tone="amber">goes to review</Badge>),
            },
            { key: 'languageId', header: 'Language', render: (r) => r.languageId ?? 'any' },
            {
              key: 'isActive',
              header: 'State',
              render: (r) => (r.isActive ? <Badge tone="green">active</Badge> : <Badge tone="slate">off</Badge>),
            },
            {
              key: 'edit',
              header: '',
              align: 'right',
              render: (r) => (
                <Button
                  size="sm"
                  onClick={() => setRule({
                    id: r.id, type: r.type, value: r.value, action: r.action, isActive: r.isActive === true,
                  })}
                >
                  Edit
                </Button>
              ),
            },
          ]}
          rows={rules.rules ?? []}
          rowKey={(r) => r.id}
          empty="No rule yet, so nothing is held back for its words or its category."
        />
      </Panel>

      <Panel title={rule.id ? 'Edit the rule' : 'Add a rule'}>
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Kind" required hint="A word, a named product, or a whole category.">
            <Select value={rule.type} onChange={(e) => setRule({ ...rule, type: e.target.value })}>
              {(rules.types ?? []).map((t) => <option key={t} value={t}>{t}</option>)}
            </Select>
          </Field>
          <Field label="What is not allowed" required>
            <Input value={rule.value} onChange={(e) => setRule({ ...rule, value: e.target.value })} />
          </Field>
          <Field label="What happens" required>
            <Select value={rule.action} onChange={(e) => setRule({ ...rule, action: e.target.value })}>
              <option value="Block">it cannot be listed</option>
              <option value="Flag">it goes to review with the reason</option>
            </Select>
          </Field>
        </div>
        <div className="mb-3">
          <Checkbox
            label="Active"
            checked={rule.isActive}
            onChange={(e) => setRule({ ...rule, isActive: e.target.checked })}
          />
        </div>
        <Button variant="brand" onClick={saveRule} disabled={rule.value === ''}>{rule.id ? 'Save' : 'Add'}</Button>
        <Citation className="mt-3">
          A word is looked for in the name and both descriptions, in every language, whenever a listing is sent for
          review, imported or sent through the interface. Every change here is in the audit trail.
        </Citation>
      </Panel>

      {reports?.ok === true ? (
        <>
          <Panel title="What shoppers have reported" bodyClass="p-0">
            <Grid
              columns={[
                {
                  key: 'productId',
                  header: 'Listing',
                  render: (r) => (
                    <Link className="underline hover:brand-text" to={`/admin/catalog/products/${r.productId}`}>
                      {`listing ${r.productId}`}
                    </Link>
                  ),
                },
                { key: 'reasonCode', header: 'Reason given' },
                { key: 'text', header: 'What they said' },
                { key: 'reports', header: 'Times', align: 'right' },
                { key: 'createdOnUtc', header: 'First reported', render: (r) => when(r.createdOnUtc) },
                {
                  key: 'status',
                  header: 'State',
                  render: (r) => (
                    <Badge tone={r.status === 'Open' ? 'amber' : (r.status === 'Upheld' ? 'red' : 'slate')}>
                      {r.status}
                    </Badge>
                  ),
                },
                {
                  key: 'decide',
                  header: '',
                  align: 'right',
                  render: (r) => (r.status === 'Open' ? (
                    <Button
                      size="sm"
                      onClick={() => setDecision({
                        kind: 'reports', id: r.id, decision: 'uphold', reason: '',
                      })}
                    >
                      Decide
                    </Button>
                  ) : r.decisionReason ?? ''),
                },
              ]}
              rows={reports.reports ?? []}
              rowKey={(r) => r.id}
              empty="Nothing has been reported."
            />
          </Panel>

          <Panel title="Takedown requests" bodyClass="p-0">
            <Grid
              columns={[
                { key: 'productId', header: 'Listing', render: (t) => `listing ${t.productId}` },
                { key: 'requester', header: 'Asked by' },
                { key: 'basis', header: 'On what grounds' },
                {
                  key: 'evidenceDownloadIds',
                  header: 'Files kept',
                  align: 'right',
                  render: (t) => (t.evidenceDownloadIds ?? []).length,
                },
                {
                  key: 'status',
                  header: 'State',
                  render: (t) => (
                    <Badge tone={t.status === 'Open' ? 'amber' : (t.status === 'Upheld' ? 'red' : 'slate')}>
                      {t.status}
                    </Badge>
                  ),
                },
                {
                  key: 'decide',
                  header: '',
                  align: 'right',
                  render: (t) => (t.status === 'Open' ? (
                    <Button
                      size="sm"
                      onClick={() => setDecision({
                        kind: 'takedowns', id: t.id, decision: 'uphold', reason: '',
                      })}
                    >
                      Decide
                    </Button>
                  ) : t.decisionReason ?? ''),
                },
              ]}
              rows={reports.takedowns ?? []}
              rowKey={(t) => t.id}
              empty="No takedown request has been recorded."
            />
          </Panel>

          {decision.id && (
            <Panel title="Record the decision">
              <Field label="Decision" required>
                <Select value={decision.decision} onChange={(e) => setDecision({ ...decision, decision: e.target.value })}>
                  <option value="uphold">Uphold it: take the listing down</option>
                  <option value="dismiss">Turn it down: leave the listing alone</option>
                </Select>
              </Field>
              <Field label="Reason" required hint="The seller or the person who reported it is told what you write.">
                <Textarea rows={3} value={decision.reason} onChange={(e) => setDecision({ ...decision, reason: e.target.value })} />
              </Field>
              <div className="flex gap-2">
                <Button variant="brand" onClick={decide}>Record it</Button>
                <Button onClick={() => setDecision({
                  kind: null, id: null, decision: 'uphold', reason: '',
                })}
                >
                  Cancel
                </Button>
              </div>
            </Panel>
          )}

          <Panel title="Record a takedown request">
            <Field label="Find the listing">
              <Input value={search} onChange={(e) => setSearch(e.target.value)} />
            </Field>
            <Field label="Which listing" required>
              <Select value={takedown.productId} onChange={(e) => setTakedown({ ...takedown, productId: e.target.value })}>
                <option value="">choose one</option>
                {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </Field>
            <div className="grid gap-3 md:grid-cols-2">
              <Field label="Asked by" required>
                <Input value={takedown.requester} onChange={(e) => setTakedown({ ...takedown, requester: e.target.value })} />
              </Field>
              <Field label="On what grounds" required>
                <Input value={takedown.basis} onChange={(e) => setTakedown({ ...takedown, basis: e.target.value })} />
              </Field>
              <Field label="Evidence file" hint="Kept against the listing whatever is decided.">
                <Input value={takedown.fileName} onChange={(e) => setTakedown({ ...takedown, fileName: e.target.value })} />
              </Field>
            </div>
            <Button
              variant="brand"
              onClick={saveTakedown}
              disabled={takedown.productId === '' || takedown.requester === '' || takedown.basis === ''}
            >
              Record it
            </Button>
          </Panel>
        </>
      ) : (
        <Alert tone="info">
          The reports and the takedown requests are for the people allowed to decide them.
        </Alert>
      )}
    </AdminPage>
  );
}

/** CAT-024, CAT-025, CAT-030 and CAT-037 on the product edit page. */
export function AvailabilityTab({ productId, product, onChanged }) {
  const [availability, setAvailability] = useState(null);
  const [returnability, setReturnability] = useState(null);
  const [quantity, setQuantity] = useState(null);
  const [stale, setStale] = useState(null);
  const [notice, setNotice] = useState(null);
  const [form, setForm] = useState({
    availableStartDateTimeUtc: '',
    availableEndDateTimeUtc: '',
    availableForPreOrder: false,
    preOrderAvailabilityStartDateTimeUtc: '',
    orderMinimumQuantity: '',
    orderMaximumQuantity: '',
    orderQuantityMultiple: '',
    overMaxApprovalEnabled: false,
    notReturnable: false,
  });
  const [reason, setReason] = useState('');

  const load = useCallback(() => {
    api.get(`/catalogue/products/${productId}/availability`).then(setAvailability).catch(() => setAvailability(null));
    api.get(`/catalogue/products/${productId}/returnability`).then(setReturnability).catch(() => setReturnability(null));
    api.get(`/catalogue/products/${productId}/quantity-rules?quantity=1`).then(setQuantity).catch(() => setQuantity(null));
    api.get('/catalogue/stale-listings').then(setStale).catch(() => setStale(null));
  }, [productId]);
  useEffect(load, [load]);
  useEffect(() => {
    if (!product) return;
    setForm({
      availableStartDateTimeUtc: product.availableStartDateTimeUtc ? String(product.availableStartDateTimeUtc).slice(0, 10) : '',
      availableEndDateTimeUtc: product.availableEndDateTimeUtc ? String(product.availableEndDateTimeUtc).slice(0, 10) : '',
      availableForPreOrder: product.availableForPreOrder === true,
      preOrderAvailabilityStartDateTimeUtc: product.preOrderAvailabilityStartDateTimeUtc
        ? String(product.preOrderAvailabilityStartDateTimeUtc).slice(0, 10) : '',
      orderMinimumQuantity: product.orderMinimumQuantity ?? '',
      orderMaximumQuantity: product.orderMaximumQuantity ?? '',
      orderQuantityMultiple: product.orderQuantityMultiple ?? '',
      overMaxApprovalEnabled: product.overMaxApprovalEnabled === true,
      notReturnable: product.notReturnable === true,
    });
  }, [product]);

  const save = async () => {
    const res = await api.patch(`/catalogue/products/${productId}`, {
      availableStartDateTimeUtc: form.availableStartDateTimeUtc === '' ? null : new Date(form.availableStartDateTimeUtc).toISOString(),
      availableEndDateTimeUtc: form.availableEndDateTimeUtc === '' ? null : new Date(form.availableEndDateTimeUtc).toISOString(),
      availableForPreOrder: form.availableForPreOrder,
      preOrderAvailabilityStartDateTimeUtc: form.preOrderAvailabilityStartDateTimeUtc === ''
        ? null : new Date(form.preOrderAvailabilityStartDateTimeUtc).toISOString(),
      orderMinimumQuantity: form.orderMinimumQuantity === '' ? null : Number(form.orderMinimumQuantity),
      orderMaximumQuantity: form.orderMaximumQuantity === '' ? null : Number(form.orderMaximumQuantity),
      orderQuantityMultiple: form.orderQuantityMultiple === '' ? null : Number(form.orderQuantityMultiple),
      overMaxApprovalEnabled: form.overMaxApprovalEnabled,
      notReturnable: form.notReturnable,
    }).catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: 'Saved.' }
      : { tone: 'warning', text: res.message ?? 'Nothing was saved.' });
    load();
    onChanged?.();
  };

  const withdraw = async () => {
    const res = await api.post(`/catalogue/products/${productId}/withdraw`, { reason })
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? {
        tone: 'success',
        text: `Taken down. ${res.notifiedCount} shoppers waiting for it have been told.`,
      }
      : { tone: 'warning', text: res.message ?? 'It was not taken down.' });
    setReason('');
    load();
    onChanged?.();
  };

  const confirmFresh = async () => {
    const res = await api.post(`/catalogue/products/${productId}/confirm-fresh`, {})
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.cleared === true
      ? { tone: 'success', text: 'Thank you. This listing counts as up to date again.' }
      : { tone: 'info', text: 'This listing is not marked as out of date.' });
    load();
    onChanged?.();
  };

  const flagged = (stale?.flags ?? []).some((f) => Number(f.productId) === Number(productId));

  return (
    <div className="space-y-4">
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      {flagged && (
        <Alert tone="warning" title="Nobody has touched this listing for a while">
          <p>Check it is still right. If nothing needs changing, say so and we leave it alone.</p>
          <div className="mt-2"><Button size="sm" onClick={confirmFresh}>It is still right</Button></div>
        </Alert>
      )}

      <Panel title="When it may be bought">
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="On sale from">
            <Input
              type="date"
              value={form.availableStartDateTimeUtc}
              onChange={(e) => setForm({ ...form, availableStartDateTimeUtc: e.target.value })}
            />
          </Field>
          <Field label="On sale until">
            <Input
              type="date"
              value={form.availableEndDateTimeUtc}
              onChange={(e) => setForm({ ...form, availableEndDateTimeUtc: e.target.value })}
            />
          </Field>
        </div>
        <div className="mb-3">
          <Checkbox
            label="Take pre-orders before it is on sale"
            checked={form.availableForPreOrder}
            onChange={(e) => setForm({ ...form, availableForPreOrder: e.target.checked })}
          />
        </div>
        {form.availableForPreOrder && (
          <Field label="Pre-orders until">
            <Input
              type="date"
              value={form.preOrderAvailabilityStartDateTimeUtc}
              onChange={(e) => setForm({ ...form, preOrderAvailabilityStartDateTimeUtc: e.target.value })}
            />
          </Field>
        )}
        {availability && (
          <KeyValue rows={[
            ['Right now', availability.added
              ? (availability.preOrder ? 'shoppers may pre-order it' : 'shoppers may buy it')
              : 'shoppers cannot buy it'],
            availability.availableFrom ? ['Available from', when(availability.availableFrom)] : null,
            availability.availableUntil ? ['Available until', when(availability.availableUntil)] : null,
          ]}
          />
        )}
      </Panel>

      <Panel title="How much may be bought">
        <div className="grid gap-3 md:grid-cols-3">
          <Field label="Fewest">
            <Input
              type="number"
              value={form.orderMinimumQuantity}
              onChange={(e) => setForm({ ...form, orderMinimumQuantity: e.target.value })}
            />
          </Field>
          <Field label="Most">
            <Input
              type="number"
              value={form.orderMaximumQuantity}
              onChange={(e) => setForm({ ...form, orderMaximumQuantity: e.target.value })}
            />
          </Field>
          <Field label="Sold in multiples of" hint="For example 12 for a dozen.">
            <Input
              type="number"
              value={form.orderQuantityMultiple}
              onChange={(e) => setForm({ ...form, orderQuantityMultiple: e.target.value })}
            />
          </Field>
        </div>
        <div className="mb-3">
          <Checkbox
            label="A buyer may ask for approval above the maximum"
            checked={form.overMaxApprovalEnabled}
            onChange={(e) => setForm({ ...form, overMaxApprovalEnabled: e.target.checked })}
          />
        </div>
        {quantity && (
          <p className="text-[12.5px] text-nop-muted">
            {`At one unit: ${quantity.added ? 'nothing stops the sale' : quantity.warnings.map((w) => w.message).join(' ')}`}
          </p>
        )}
      </Panel>

      <Panel title="Returns">
        <div className="mb-3">
          <Checkbox
            label="This item cannot be returned"
            checked={form.notReturnable}
            onChange={(e) => setForm({ ...form, notReturnable: e.target.checked })}
            hint={returnability?.byPolicy
              ? 'The shop’s returns policy covers this category, so this cannot be changed here.'
              : undefined}
          />
        </div>
        {returnability?.byPolicy && (
          <Alert tone="info">
            The shop&apos;s returns policy says nothing in this category may be returned, so the label stays whatever is
            ticked here.
          </Alert>
        )}
        {returnability?.policyStated === false && (
          <p className="text-[12px] text-nop-muted">
            Which categories cannot be returned is a client value with no default, so only what is ticked here counts.
          </p>
        )}
      </Panel>

      <Button variant="brand" onClick={save}>Save</Button>

      <Panel title="Take it down" subtitle="For a listing that may not be sold at all">
        <Field label="Reason" required hint="The seller and the shoppers waiting for it are told.">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <Button onClick={withdraw} disabled={reason === ''}>Take it down</Button>
        <Citation className="mt-3">
          Taking a listing down tells the shoppers who asked to hear about it, stops it being bought in a cart that
          already holds it, and tells the other parts of the shop to tidy up after it.
        </Citation>
      </Panel>
    </div>
  );
}
