// nopCommerce administration - being on the marketplace (PRD-SEL section 11.1):
//
//   Marketplace rules with versions            SEL-007
//   Seller staff profiles                      SEL-009
//   Fulfilment services by area                SEL-018
//   Blacklisting a seller, and its appeals     SEL-024 (on the SEL-013 Platform core lists)
//
// The prohibited list belongs to the catalogue module and the mandatory product fields to the
// product record, so this screen shows what they answer instead of keeping lists of its own.

import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../lib/api.js';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, Citation, Field, Grid, Input, KeyValue, Panel, Select,
  Spinner, Textarea,
} from '../../ui/nop/kit.jsx';

const configurationCrumb = (...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: 'Configuration' }, ...items]} />
);
const customersCrumb = (...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: 'Customers' }, ...items]} />
);

const moment = (value) => (value ? new Date(value).toLocaleString('en-GB') : '-');

const RULE_LABEL = {
  MinimumPictures: 'how many pictures a listing must have',
  SellerTypeAllowedPerCategory: 'which seller types may list in which categories',
  TierListingLimit: 'how many active listings a tier allows',
};

/** SEL-007: the rules sellers must meet, and the version they are published as. */
export function AdminMarketplaceRules() {
  const [rules, setRules] = useState(null);
  const [summary, setSummary] = useState(null);
  const [violations, setViolations] = useState(null);
  const [categories, setCategories] = useState([]);
  const [types, setTypes] = useState([]);
  const [denied, setDenied] = useState(null);
  const [notice, setNotice] = useState(null);
  const [form, setForm] = useState({
    type: 'MinimumPictures', minimum: '', maxActiveListings: '', categoryIds: [], sellerTypeIds: [],
  });

  const load = useCallback(() => {
    api.get('/sellers/admin/rules')
      .then((d) => { setRules(d); setDenied(null); })
      .catch((err) => setDenied(err.message ?? 'Access denied'));
    api.get('/sellers/rules').then(setSummary).catch(() => {});
    api.get('/sellers/admin/rules/violations').then(setViolations).catch(() => {});
    api.get('/catalogue/categories').then(setCategories).catch(() => setCategories([]));
    api.get('/sellers/admin/seller-types').then(setTypes).catch(() => setTypes([]));
  }, []);
  useEffect(load, [load]);

  const save = async () => {
    const parameters = {};
    if (form.type === 'MinimumPictures') parameters.minimum = Number(form.minimum || 0);
    if (form.type === 'TierListingLimit') parameters.maxActiveListings = Number(form.maxActiveListings || 0);
    if (form.type === 'SellerTypeAllowedPerCategory') parameters.sellerTypeIds = form.sellerTypeIds.map(Number);
    const res = await api.post('/sellers/admin/rules', {
      type: form.type,
      parameters,
      scope: { categoryIds: form.categoryIds.map(Number), sellerTypeIds: [] },
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'warning', text: res.message ?? 'The rule was not saved.' }); return; }
    setNotice({ tone: 'success', text: res.note });
    setForm({
      type: 'MinimumPictures', minimum: '', maxActiveListings: '', categoryIds: [], sellerTypeIds: [],
    });
    load();
  };

  const toggle = async (rule) => {
    await api.post('/sellers/admin/rules', {
      id: rule.id,
      type: rule.type,
      parameters: rule.parameters,
      scope: rule.scope,
      isActive: rule.isActive !== true,
    }).catch(() => {});
    load();
  };

  const publish = async () => {
    const res = await api.post('/sellers/admin/rules/publish', {}).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'warning', text: res.message ?? 'Nothing was published.' }); return; }
    setNotice({
      tone: 'success',
      text: `Published as version ${res.version.version}. ${res.violations.length} listing(s) now break a rule; none was taken off sale.`,
    });
    load();
  };

  if (denied) {
    return (
      <AdminPage title="Marketplace rules" breadcrumb={configurationCrumb({ label: 'Marketplace rules' })}>
        <Alert tone="error" title="Access denied">{denied}</Alert>
      </AdminPage>
    );
  }
  if (!rules) {
    return (
      <AdminPage title="Marketplace rules" breadcrumb={configurationCrumb({ label: 'Marketplace rules' })}>
        <Spinner />
      </AdminPage>
    );
  }

  return (
    <AdminPage
      title="Marketplace rules"
      breadcrumb={configurationCrumb({ label: 'Marketplace rules' })}
      intro="What may be sold here and by whom. A rule applies once the rules are published, and every publish is a version sellers can read."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel
        title="The published rules"
        subtitle={summary?.publishedVersion
          ? `version ${summary.publishedVersion}, published ${moment(summary.publishedOnUtc)}`
          : 'nothing is published yet'}
      >
        <KeyValue rows={[
          ['Version sellers see', summary?.publishedVersion ? String(summary.publishedVersion) : 'none'],
          ['Changes not yet published', String(summary?.unpublishedChanges ?? 0)],
          ['Prohibited categories, items and terms', summary?.prohibited?.hostInstalled
            ? `${summary.prohibited.items.length} from ${summary.prohibited.owner}`
            : summary?.prohibited?.note ?? ''],
          ['Fields every listing must carry', (summary?.mandatoryFields?.fields ?? []).map((f) => f.name).join(', ')
            + (summary?.mandatoryFields?.note ? ` (${summary.mandatoryFields.note})` : '')],
          ['Delivery service levels', summary?.serviceLevels?.hostInstalled
            ? summary.serviceLevels.levels.join(', ')
            : summary?.serviceLevels?.note ?? ''],
        ]}
        />
        <div className="mt-3">
          <Button variant="brand" onClick={publish}>Publish the rules</Button>
        </div>
      </Panel>

      <Panel title="Rules" bodyClass="p-0">
        {rules.length === 0
          ? <p className="p-4 text-[13px] text-nop-muted">No rule is written yet.</p>
          : (
            <Grid
              columns={[
                { key: 'type', header: 'Rule', render: (r) => RULE_LABEL[r.type] ?? r.type },
                {
                  key: 'parameters',
                  header: 'Set to',
                  render: (r) => Object.entries(r.parameters ?? {})
                    .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`).join(', ') || '-',
                },
                {
                  key: 'scope',
                  header: 'Where it applies',
                  render: (r) => ((r.scope?.categoryIds ?? []).length === 0
                    ? 'every category'
                    : r.scope.categoryIds
                      .map((id) => categories.find((c) => Number(c.id) === Number(id))?.name ?? `category ${id}`)
                      .join(', ')),
                },
                {
                  key: 'isActive',
                  header: 'State',
                  render: (r) => (r.isActive
                    ? <Badge tone="green">in force once published</Badge>
                    : <Badge tone="slate">off</Badge>),
                },
                {
                  key: 'act',
                  header: '',
                  align: 'right',
                  render: (r) => (
                    <Button size="sm" onClick={() => toggle(r)}>{r.isActive ? 'Switch off' : 'Switch on'}</Button>
                  ),
                },
              ]}
              rows={rules}
              rowKey={(r) => r.id}
            />
          )}
      </Panel>

      <Panel title="Write a rule">
        <Field label="Rule">
          <Select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
            {Object.entries(RULE_LABEL).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </Select>
        </Field>
        {form.type === 'MinimumPictures' && (
          <Field label="Pictures at least" required>
            <Input type="number" value={form.minimum} onChange={(e) => setForm({ ...form, minimum: e.target.value })} />
          </Field>
        )}
        {form.type === 'TierListingLimit' && (
          <Field label="Active listings at most" required>
            <Input
              type="number"
              value={form.maxActiveListings}
              onChange={(e) => setForm({ ...form, maxActiveListings: e.target.value })}
            />
          </Field>
        )}
        {form.type === 'SellerTypeAllowedPerCategory' && (
          <Field label="Seller types that may list" required>
            <Select
              multiple
              value={form.sellerTypeIds}
              onChange={(e) => setForm({ ...form, sellerTypeIds: [...e.target.selectedOptions].map((o) => o.value) })}
            >
              {types.map((t) => <option key={t.id} value={String(t.id)}>{t.name}</option>)}
            </Select>
          </Field>
        )}
        <Field label="Categories" hint="Left empty, the rule applies everywhere.">
          <Select
            multiple
            value={form.categoryIds}
            onChange={(e) => setForm({ ...form, categoryIds: [...e.target.selectedOptions].map((o) => o.value) })}
          >
            {categories.map((c) => <option key={c.id} value={String(c.id)}>{c.name}</option>)}
          </Select>
        </Field>
        <Button variant="brand" onClick={save}>Save the rule</Button>
        <Citation className="mt-3">
          A listing is checked against the published rules when it is submitted and again when it would go on sale. The
          catalogue module is what publishes or holds back a product; this module only answers whether its rules pass.
        </Citation>
      </Panel>

      <Panel title="Listings that break a rule" bodyClass={(violations?.violations ?? []).length === 0 ? '' : 'p-0'}>
        {(violations?.violations ?? []).length === 0
          ? <p className="text-[13px] text-nop-muted">Nothing on sale breaks a rule.</p>
          : (
            <Grid
              columns={[
                { key: 'name', header: 'Listing' },
                { key: 'vendorId', header: 'Seller', render: (v) => `seller ${v.vendorId}` },
                { key: 'published', header: 'On sale', render: (v) => (v.published ? 'yes' : 'no') },
                {
                  key: 'failed',
                  header: 'What it breaks',
                  render: (v) => (v.failed ?? []).map((f) => f.text).join('; '),
                },
              ]}
              rows={violations.violations}
              rowKey={(v) => v.productId}
            />
          )}
        <Citation className="mt-3">
          A rule change never takes a listing off sale by itself: the listings that now break a rule are listed here for
          someone to look at.
        </Citation>
      </Panel>
    </AdminPage>
  );
}

/** SEL-009: the staff profiles a seller may choose from, and SEL-018 the fulfilment services. */
export function AdminSellerStaffProfiles() {
  const [profiles, setProfiles] = useState(null);
  const [actions, setActions] = useState([]);
  const [services, setServices] = useState([]);
  const [denied, setDenied] = useState(null);
  const [notice, setNotice] = useState(null);
  const [profile, setProfile] = useState({ id: null, name: '', allowedActions: [] });
  const [service, setService] = useState({
    id: null, serviceCode: '', name: '', areas: '',
  });

  const load = useCallback(() => {
    api.get('/sellers/admin/staff-profiles')
      .then((d) => { setProfiles(d); setDenied(null); })
      .catch((err) => setDenied(err.message ?? 'Access denied'));
    api.get('/sellers/admin/staff-actions').then((d) => setActions(d.actions ?? [])).catch(() => {});
    api.get('/sellers/admin/fulfilment-services').then(setServices).catch(() => setServices([]));
  }, []);
  useEffect(load, [load]);

  const saveProfile = async () => {
    const res = await api.post('/sellers/admin/staff-profiles', {
      id: profile.id, name: profile.name, allowedActions: profile.allowedActions,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'warning', text: res.message ?? 'The profile was not saved.' }); return; }
    setNotice({ tone: 'success', text: 'Saved.' });
    setProfile({ id: null, name: '', allowedActions: [] });
    load();
  };

  const saveService = async () => {
    const res = await api.post('/sellers/admin/fulfilment-services', {
      id: service.id,
      serviceCode: service.serviceCode,
      name: service.name,
      areas: service.areas.split(',').map((a) => a.trim()).filter(Boolean),
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'warning', text: res.message ?? 'The service was not saved.' }); return; }
    setNotice({ tone: 'success', text: 'Saved.' });
    setService({
      id: null, serviceCode: '', name: '', areas: '',
    });
    load();
  };

  if (denied) {
    return (
      <AdminPage title="Seller staff and fulfilment" breadcrumb={configurationCrumb({ label: 'Seller staff and fulfilment' })}>
        <Alert tone="error" title="Access denied">{denied}</Alert>
      </AdminPage>
    );
  }
  if (!profiles) {
    return (
      <AdminPage title="Seller staff and fulfilment" breadcrumb={configurationCrumb({ label: 'Seller staff and fulfilment' })}>
        <Spinner />
      </AdminPage>
    );
  }

  return (
    <AdminPage
      title="Seller staff and fulfilment"
      breadcrumb={configurationCrumb({ label: 'Seller staff and fulfilment' })}
      intro="The staff profiles a seller may give its own people, and the fulfilment services the client offers by area."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="Staff profiles" bodyClass="p-0">
        {profiles.length === 0
          ? <p className="p-4 text-[13px] text-nop-muted">No staff profile is defined, so a seller cannot add staff yet.</p>
          : (
            <Grid
              columns={[
                { key: 'name', header: 'Profile' },
                {
                  key: 'allowedActions',
                  header: 'What it allows',
                  render: (p) => ((p.allowedActions ?? []).length === 0 ? 'nothing' : p.allowedActions.join(', ')),
                },
                {
                  key: 'edit',
                  header: '',
                  align: 'right',
                  render: (p) => (
                    <Button
                      size="sm"
                      onClick={() => setProfile({
                        id: p.id, name: p.name, allowedActions: p.allowedActions ?? [],
                      })}
                    >
                      Edit
                    </Button>
                  ),
                },
              ]}
              rows={profiles}
              rowKey={(p) => p.id}
            />
          )}
      </Panel>

      <Panel title={profile.id ? `Edit profile: ${profile.name}` : 'Add a staff profile'}>
        <Field label="Name" required>
          <Input value={profile.name} onChange={(e) => setProfile({ ...profile, name: e.target.value })} />
        </Field>
        <Field label="What it allows" hint="Each one is a part of what a seller may do; anything else is refused.">
          <Select
            multiple
            value={profile.allowedActions}
            onChange={(e) => setProfile({
              ...profile, allowedActions: [...e.target.selectedOptions].map((o) => o.value),
            })}
          >
            {actions.map((a) => <option key={a} value={a}>{a}</option>)}
          </Select>
        </Field>
        <Button variant="brand" onClick={saveProfile}>{profile.id ? 'Save' : 'Add'}</Button>
        <Citation className="mt-3">
          A staff user is linked to the seller and joins the sellers role, so the shop challenges them whenever the
          seller itself is not selling. What they may do inside that comes from this profile.
        </Citation>
      </Panel>

      <Panel title="Fulfilment services by area" bodyClass={services.length === 0 ? '' : 'p-0'}>
        {services.length === 0
          ? <p className="text-[13px] text-nop-muted">No service is marked available, so no seller is offered one.</p>
          : (
            <Grid
              columns={[
                { key: 'serviceCode', header: 'Code' },
                { key: 'name', header: 'Service' },
                { key: 'areas', header: 'Areas', render: (s) => (s.areas ?? []).join(', ') },
                {
                  key: 'edit',
                  header: '',
                  align: 'right',
                  render: (s) => (
                    <Button
                      size="sm"
                      onClick={() => setService({
                        id: s.id, serviceCode: s.serviceCode, name: s.name, areas: (s.areas ?? []).join(', '),
                      })}
                    >
                      Edit
                    </Button>
                  ),
                },
              ]}
              rows={services}
              rowKey={(s) => s.id}
            />
          )}
      </Panel>

      <Panel title={service.id ? `Edit service: ${service.name}` : 'Mark a service available'}>
        <Field label="Code" required>
          <Input value={service.serviceCode} onChange={(e) => setService({ ...service, serviceCode: e.target.value })} />
        </Field>
        <Field label="Service name" required>
          <Input value={service.name} onChange={(e) => setService({ ...service, name: e.target.value })} />
        </Field>
        <Field label="Areas" required hint="The city, region or country names as they appear in addresses, separated by commas.">
          <Input value={service.areas} onChange={(e) => setService({ ...service, areas: e.target.value })} />
        </Field>
        <Button variant="brand" onClick={saveService}>{service.id ? 'Save' : 'Add'}</Button>
      </Panel>
    </AdminPage>
  );
}

/** SEL-024: taking a seller off the marketplace, and the appeals against it. */
export function AdminSellerBlacklist() {
  const [sellers, setSellers] = useState([]);
  const [lists, setLists] = useState(null);
  const [denied, setDenied] = useState(null);
  const [notice, setNotice] = useState(null);
  const [form, setForm] = useState({ vendorId: '', reason: '', endsOnUtc: '' });
  const [state, setState] = useState(null);
  const [reasons, setReasons] = useState({});

  const load = useCallback(() => {
    api.get('/sellers/admin/lists')
      .then((d) => { setLists(d); setDenied(null); })
      .catch((err) => setDenied(err.message ?? 'Access denied'));
    api.get('/sellers').then(setSellers).catch(() => setSellers([]));
  }, []);
  useEffect(load, [load]);

  const blacklist = async () => {
    const res = await api.post('/sellers/admin/blacklist', {
      vendorId: Number(form.vendorId),
      reason: form.reason,
      endsOnUtc: form.endsOnUtc ? new Date(form.endsOnUtc).toISOString() : null,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'warning', text: res.message ?? 'Nothing was recorded.' }); return; }
    setNotice({
      tone: 'success',
      text: `Blacklisted: the seller is suspended, ${res.listingsPaused} listing(s) were paused and ${res.linkedEntries.length} identifier(s) followed.`,
    });
    const after = await api.get(`/sellers/admin/blacklist/${form.vendorId}`).catch(() => null);
    setState(after);
    setForm({ vendorId: '', reason: '', endsOnUtc: '' });
    load();
  };

  const decide = async (appeal, decision) => {
    const res = await api.post(`/sellers/admin/blacklist-appeals/${appeal.id}/decide`, {
      decision, reason: reasons[appeal.id] ?? null,
    }).catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? {
        tone: 'success',
        text: res.decision === 'Upheld'
          ? 'Upheld: the entry is revoked and the seller is selling again.'
          : 'Dismissed: the entry stands and the seller has been told.',
      }
      : { tone: 'warning', text: res.reason ?? res.message ?? 'That could not be recorded.' });
    load();
  };

  if (denied) {
    return (
      <AdminPage title="Seller blacklist" breadcrumb={customersCrumb({ label: 'Seller blacklist' })}>
        <Alert tone="error" title="Access denied">{denied}</Alert>
      </AdminPage>
    );
  }
  if (!lists) {
    return (
      <AdminPage title="Seller blacklist" breadcrumb={customersCrumb({ label: 'Seller blacklist' })}>
        <Spinner />
      </AdminPage>
    );
  }

  const sellerEntries = (lists.entries ?? []).filter((e) => e.subjectType === 'vendor');
  const appeals = (lists.appeals ?? []).filter((a) => sellerEntries
    .some((e) => Number(e.id) === Number(a.entryId)));

  return (
    <AdminPage
      title="Seller blacklist"
      breadcrumb={customersCrumb({ label: 'Seller blacklist' })}
      intro="Sellers kept off the marketplace, the identifiers that follow them, and the appeals against those decisions."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="Take a seller off the marketplace">
        <Field label="Which seller" required>
          <Select value={form.vendorId} onChange={(e) => setForm({ ...form, vendorId: e.target.value })}>
            <option value="">choose a seller</option>
            {sellers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
        </Field>
        <Field label="Reason" required hint="Kept with the decision; shoppers and the seller are never shown it.">
          <Textarea rows={2} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} />
        </Field>
        <Field label="Until" hint="Left empty, the entry has no end.">
          <Input type="date" value={form.endsOnUtc} onChange={(e) => setForm({ ...form, endsOnUtc: e.target.value })} />
        </Field>
        <Button variant="danger" onClick={blacklist}>Blacklist this seller</Button>
        <Citation className="mt-3">
          Blacklisting suspends the seller, pauses its listings and follows its identifiers - the owner and staff
          e-mail addresses and phone numbers, the registration number and the payout accounts - so the same business
          cannot apply again under another name. Account numbers are never shown whole.
        </Citation>
      </Panel>

      {state?.ok && (
        <Panel title="What that did">
          <KeyValue rows={[
            ['Blacklisted', state.blacklisted ? 'yes' : 'no'],
            ['Application', state.applicationStatus ?? '-'],
            ['Identifiers that follow it', String((state.linkedEntries ?? []).length)],
          ]}
          />
        </Panel>
      )}

      <Panel title="Sellers on the list" bodyClass={sellerEntries.length === 0 ? '' : 'p-0'}>
        {sellerEntries.length === 0
          ? <p className="text-[13px] text-nop-muted">No seller is on the list.</p>
          : (
            <Grid
              columns={[
                {
                  key: 'value',
                  header: 'Seller',
                  render: (e) => sellers.find((s) => String(s.id) === String(e.value))?.name ?? `seller ${e.value}`,
                },
                { key: 'listType', header: 'List' },
                {
                  key: 'status',
                  header: 'State',
                  render: (e) => (
                    <Badge tone={e.status === 'Active' ? 'red' : e.status === 'Revoked' ? 'green' : 'slate'}>
                      {e.status}
                    </Badge>
                  ),
                },
                { key: 'reason', header: 'Reason' },
                { key: 'endsOnUtc', header: 'Until', render: (e) => (e.endsOnUtc ? e.endsOnUtc.slice(0, 10) : 'no end') },
                { key: 'createdBy', header: 'By' },
              ]}
              rows={sellerEntries}
              rowKey={(e) => e.id}
            />
          )}
      </Panel>

      <Panel title="Appeals" bodyClass={appeals.length === 0 ? '' : 'p-0'}>
        {appeals.length === 0
          ? <p className="text-[13px] text-nop-muted">No seller has appealed.</p>
          : (
            <Grid
              columns={[
                { key: 'entryId', header: 'Entry' },
                { key: 'statement', header: 'What the seller says' },
                {
                  key: 'status',
                  header: 'State',
                  render: (a) => (
                    <Badge tone={a.status === 'Upheld' ? 'green' : a.status === 'Dismissed' ? 'red' : 'amber'}>
                      {a.status}
                    </Badge>
                  ),
                },
                { key: 'decidedBy', header: 'Decided by', render: (a) => a.decidedBy ?? '-' },
                {
                  key: 'act',
                  header: '',
                  align: 'right',
                  render: (a) => (a.status !== 'Open' ? (a.reason ?? '') : (
                    <div className="flex flex-wrap gap-1.5 justify-end">
                      <Input
                        className="w-40"
                        placeholder="reason"
                        value={reasons[a.id] ?? ''}
                        onChange={(e) => setReasons({ ...reasons, [a.id]: e.target.value })}
                      />
                      <Button size="sm" onClick={() => decide(a, 'uphold')}>Uphold</Button>
                      <Button size="sm" variant="danger" onClick={() => decide(a, 'dismiss')}>Dismiss</Button>
                    </div>
                  )),
                },
              ]}
              rows={appeals}
              rowKey={(a) => a.id}
            />
          )}
        <Citation className="mt-3">
          An appeal is not decided by the person who created the entry. Upholding it revokes the entry, and the
          identifiers that followed it, and the seller is selling again.
        </Citation>
      </Panel>

      <p className="text-[12.5px] text-nop-muted">
        The whole of the block, watch and allow lists is on the
        {' '}
        <Link to="/admin/customers/platform-lists" className="underline">lists screen</Link>
        .
      </p>
    </AdminPage>
  );
}
