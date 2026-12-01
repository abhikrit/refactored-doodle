// nopCommerce administration - batch F of PRD-SRC section 11.1:
//
//   Synonyms and boosting rules with history      SRC-014   New
//   Taxonomy proposals and approval queue         SRC-016   New
//   Seller badges                                 SRC-017   New

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, Citation, Field, Grid, Input, Panel, Select, Spinner, Textarea,
} from '../../ui/nop/kit.jsx';

const crumb = (group, ...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: group }, ...items]} />
);
const when = (value) => (value ? new Date(value).toLocaleString() : '-');
const day = (value) => (value ? String(value).slice(0, 10) : '-');
const shape = (value) => {
  if (value === null || value === undefined) return '-';
  return Object.entries(value)
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : String(v)}`)
    .join(' · ');
};

/* ================================================== SRC-014 synonyms and boosts === */

export function AdminSearchRelevance() {
  const [data, setData] = useState(null);
  const [notice, setNotice] = useState(null);
  const [categories, setCategories] = useState([]);
  const [terms, setTerms] = useState('');
  const [language, setLanguage] = useState('');
  const [languages, setLanguages] = useState([]);
  const [dimension, setDimension] = useState('category');
  const [weight, setWeight] = useState('');
  const [boostCategory, setBoostCategory] = useState('');
  const [district, setDistrict] = useState('');

  const load = useCallback(() => {
    api.get('/search/relevance')
      .then(setData)
      .catch((err) => setData({ denied: err.status === 403, message: err.message }));
  }, []);
  useEffect(load, [load]);
  useEffect(() => {
    api.get('/catalogue/categories').then((d) => setCategories(d.categories ?? d ?? [])).catch(() => setCategories([]));
    api.get('/platform/languages').then((d) => setLanguages(d.languages ?? d ?? [])).catch(() => setLanguages([]));
  }, []);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  const addSynonyms = async () => {
    const res = await api.post('/search/relevance/synonyms', {
      terms: terms.split(',').map((t) => t.trim()).filter(Boolean),
      languageId: language === '' ? null : Number(language),
    }).catch((err) => ({ ok: false, message: err.body?.message ?? err.message }));
    if (res?.ok === true) setTerms('');
    say(res, `Saved as version ${res?.version ?? 1}. A search for any term in the group now finds the others.`);
  };

  const addBoost = async () => {
    const res = await api.post('/search/relevance/boosting-rules', {
      dimension,
      weight: weight === '' ? null : Number(weight),
      categoryId: boostCategory === '' ? null : Number(boostCategory),
      district: district === '' ? null : district,
    }).catch((err) => ({ ok: false, message: err.body?.message ?? err.message }));
    if (res?.ok === true) { setWeight(''); setDistrict(''); }
    say(res, `Saved as version ${res?.version ?? 1}. The rule changes the order of the results, not who is listed.`);
  };

  const flip = async (entity, row) => {
    const res = await api.post('/search/relevance/active', {
      entity, id: row.id, isActive: row.isActive === false,
    }).catch((err) => ({ ok: false, message: err.body?.message ?? err.message }));
    say(res, row.isActive === false ? 'The rule is in use again.' : 'The rule is switched off.');
  };

  return (
    <AdminPage title="Synonyms and boosting rules">
      {crumb('Configuration', { label: 'Synonyms and boosting rules' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {data === null ? <Spinner /> : null}
      {data?.denied === true ? (
        <Alert tone="warning">This page is for the people who look after how search ranks results.</Alert>
      ) : null}

      {data?.synonyms ? (
        <>
          <Panel title={`Synonym groups (${data.synonyms.length})`}>
            <Grid
              columns={[
                { header: 'Terms', render: (row) => (row.terms ?? []).join(', ') },
                {
                  header: 'Language',
                  render: (row) => (row.languageId === null || row.languageId === undefined
                    ? 'All languages'
                    : (languages.find((l) => Number(l.id) === Number(row.languageId))?.name ?? `#${row.languageId}`)),
                },
                {
                  header: 'In use',
                  render: (row) => (row.isActive === false
                    ? <Badge tone="default">no</Badge>
                    : <Badge tone="success">yes</Badge>),
                },
                {
                  header: '',
                  render: (row) => (
                    <Button variant="secondary" onClick={() => flip('SynonymGroup', row)}>
                      {row.isActive === false ? 'Switch on' : 'Switch off'}
                    </Button>
                  ),
                },
              ]}
              rows={data.synonyms}
              empty="No synonym group is set up."
            />
            <div className="grid gap-4 md:grid-cols-[2fr_1fr_auto] items-end mt-4">
              <Field label="Terms, separated by a comma" hint="A search for any one of them finds the others.">
                <Input
                  aria-label="Terms, separated by a comma"
                  value={terms}
                  onChange={(e) => setTerms(e.target.value)}
                  placeholder="maize, corn"
                />
              </Field>
              <Field label="Language">
                <Select aria-label="Synonym language" value={language} onChange={(e) => setLanguage(e.target.value)}>
                  <option value="">All languages</option>
                  {languages.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                </Select>
              </Field>
              <Button onClick={addSynonyms}>Add synonym group</Button>
            </div>
          </Panel>

          <Panel title={`Boosting rules (${data.boostingRules.length})`}>
            <Grid
              columns={[
                { header: 'Boost by', render: (row) => row.dimension },
                { header: 'Weight', render: (row) => row.weight },
                {
                  header: 'Applies to',
                  render: (row) => (row.categoryId
                    ? (categories.find((c) => Number(c.id) === Number(row.categoryId))?.name ?? `category #${row.categoryId}`)
                    : (row.district ?? 'every result')),
                },
                {
                  header: 'In use',
                  render: (row) => (row.isActive === false
                    ? <Badge tone="default">no</Badge>
                    : <Badge tone="success">yes</Badge>),
                },
                {
                  header: '',
                  render: (row) => (
                    <Button variant="secondary" onClick={() => flip('BoostingRule', row)}>
                      {row.isActive === false ? 'Switch on' : 'Switch off'}
                    </Button>
                  ),
                },
              ]}
              rows={data.boostingRules}
              empty="No boosting rule is set up."
            />
            <div className="grid gap-4 md:grid-cols-4 items-end mt-4">
              <Field label="Boost by">
                <Select aria-label="Boost by" value={dimension} onChange={(e) => setDimension(e.target.value)}>
                  <option value="category">Category</option>
                  <option value="featured">Featured product</option>
                  <option value="location">Location</option>
                </Select>
              </Field>
              <Field label="Weight" hint="No weight is stated in the specification, so it is set here.">
                <Input
                  aria-label="Weight"
                  type="number"
                  value={weight}
                  onChange={(e) => setWeight(e.target.value)}
                />
              </Field>
              {dimension === 'category' ? (
                <Field label="Category">
                  <Select aria-label="Boosted category" value={boostCategory} onChange={(e) => setBoostCategory(e.target.value)}>
                    <option value="">Choose a category</option>
                    {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </Select>
                </Field>
              ) : null}
              {dimension === 'location' ? (
                <Field label="District">
                  <Input aria-label="District" value={district} onChange={(e) => setDistrict(e.target.value)} />
                </Field>
              ) : null}
              <Button onClick={addBoost}>Add boosting rule</Button>
            </div>
          </Panel>

          <Panel title="History">
            {data.historyDenied === true ? (
              <Alert tone="info">
                Reading the history needs the permission to view relevance rules.
              </Alert>
            ) : (
              <Grid
                columns={[
                  { header: 'When', render: (row) => when(row.atUtc) },
                  { header: 'Who', render: (row) => row.actor },
                  { header: 'What', render: (row) => `${row.entity} #${row.entityId}` },
                  { header: 'Version', render: (row) => row.version },
                  { header: 'Change', render: (row) => row.action },
                  { header: 'Was', render: (row) => shape(row.before) },
                  { header: 'Is now', render: (row) => shape(row.after) },
                ]}
                rows={[...(data.history ?? [])].reverse()}
                empty="Nothing has been changed yet."
              />
            )}
            <Citation>
              Every change is kept as a version with the user, the time, the old value and the new one.
            </Citation>
          </Panel>
        </>
      ) : null}
    </AdminPage>
  );
}

/* ================================================== SRC-016 taxonomy proposals === */

const proposalTone = {
  Submitted: 'warning', Approved: 'success', Rejected: 'danger', Withdrawn: 'default',
};

export function AdminTaxonomyProposals() {
  const [data, setData] = useState(null);
  const [status, setStatus] = useState('');
  const [notice, setNotice] = useState(null);
  const [categories, setCategories] = useState([]);
  const [kind, setKind] = useState('create');
  const [name, setName] = useState('');
  const [parent, setParent] = useState('');
  const [target, setTarget] = useState('');
  const [reason, setReason] = useState('');
  const [orphans, setOrphans] = useState([]);

  const load = useCallback(() => {
    api.get(`/search/taxonomy-proposals${status ? `?status=${encodeURIComponent(status)}` : ''}`)
      .then(setData)
      .catch((err) => setData({ denied: err.status === 403, message: err.message }));
  }, [status]);
  useEffect(load, [load]);
  useEffect(() => {
    api.get('/catalogue/categories').then((d) => setCategories(d.categories ?? d ?? [])).catch(() => setCategories([]));
  }, []);

  const propose = async () => {
    const res = await api.post('/search/taxonomy-proposals', {
      kind,
      name: kind === 'retire' ? null : name,
      parentCategoryId: parent === '' ? null : Number(parent),
      categoryId: target === '' ? null : Number(target),
      reason,
    }).catch((err) => ({ ok: false, message: err.body?.message ?? err.message }));
    if (res?.ok === true) { setName(''); setReason(''); }
    setNotice(res?.ok === true
      ? { tone: 'success', text: 'The proposal is waiting for a decision. Nothing in the category tree has changed.' }
      : { tone: 'warning', text: res?.message ?? 'Nothing was created.' });
    load();
  };

  const decide = async (row, decision) => {
    const text = decision === 'reject'
      // eslint-disable-next-line no-alert
      ? window.prompt('Why is this proposal rejected?') ?? ''
      : null;
    const res = await api.post(`/search/taxonomy-proposals/${row.id}/decide`, { decision, reason: text })
      .catch((err) => ({ ok: false, message: err.body?.message ?? err.message }));
    setOrphans(res?.needsAnotherCategory ?? []);
    setNotice(res?.ok === true
      ? {
        tone: decision === 'approve' ? 'success' : 'info',
        text: decision === 'approve'
          ? 'Approved. The category tree has been changed through the catalogue service.'
          : 'Rejected. The category tree is unchanged.',
      }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  const withdraw = async (row) => {
    const res = await api.post(`/search/taxonomy-proposals/${row.id}/withdraw`, {})
      .catch((err) => ({ ok: false, message: err.body?.message ?? err.message }));
    setNotice(res?.ok === true
      ? { tone: 'info', text: 'The proposal has been withdrawn.' }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  return (
    <AdminPage title="Category proposals">
      {crumb('Catalog', { label: 'Category proposals' })}
      <Alert tone="info">Prototype default - decision WF-ENG pending</Alert>
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {data === null ? <Spinner /> : null}

      {data?.proposals ? (
        <>
          <Panel title={`Proposals (${data.proposals.length})`}>
            <div className="mb-3 max-w-xs">
              <Field label="Show">
                <Select aria-label="Show" value={status} onChange={(e) => setStatus(e.target.value)}>
                  <option value="">All proposals</option>
                  <option value="Submitted">Waiting for a decision</option>
                  <option value="Approved">Approved</option>
                  <option value="Rejected">Rejected</option>
                  <option value="Withdrawn">Withdrawn</option>
                </Select>
              </Field>
            </div>
            <Grid
              columns={[
                { header: 'What is asked', render: (row) => row.kind },
                {
                  header: 'Category',
                  render: (row) => row.name
                    ?? (categories.find((c) => Number(c.id) === Number(row.categoryId))?.name ?? `#${row.categoryId}`),
                },
                { header: 'Why', render: (row) => row.reason },
                { header: 'Proposed by', render: (row) => row.proposedBy },
                { header: 'Proposed', render: (row) => when(row.createdOnUtc) },
                {
                  header: 'State',
                  render: (row) => <Badge tone={proposalTone[row.status] ?? 'default'}>{row.status}</Badge>,
                },
                { header: 'Decided by', render: (row) => row.decidedBy ?? '-' },
                { header: 'Decision reason', render: (row) => row.decisionReason ?? '-' },
                {
                  header: '',
                  render: (row) => (row.status === 'Submitted' ? (
                    <div className="flex gap-2">
                      <Button onClick={() => decide(row, 'approve')}>Approve</Button>
                      <Button variant="secondary" onClick={() => decide(row, 'reject')}>Reject</Button>
                      <Button variant="secondary" onClick={() => withdraw(row)}>Withdraw</Button>
                    </div>
                  ) : null),
                },
              ]}
              rows={data.proposals}
              empty="No proposal is waiting."
            />
          </Panel>

          {orphans.length > 0 ? (
            <Panel title={`Products that need another category (${orphans.length})`}>
              <Grid
                columns={[
                  { header: 'Product', render: (row) => row.name },
                  { header: 'Id', render: (row) => `#${row.id}` },
                ]}
                rows={orphans}
                empty=""
              />
            </Panel>
          ) : null}

          <Panel title="Propose a change to the category tree">
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="What is asked">
                <Select aria-label="What is asked" value={kind} onChange={(e) => setKind(e.target.value)}>
                  <option value="create">A new category</option>
                  <option value="change">A change to a category</option>
                  <option value="retire">Retire a category</option>
                </Select>
              </Field>
              {kind === 'create' ? (
                <Field label="Name" required>
                  <Input aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} />
                </Field>
              ) : null}
              {kind === 'create' ? (
                <Field label="Under">
                  <Select aria-label="Under" value={parent} onChange={(e) => setParent(e.target.value)}>
                    <option value="">Top level</option>
                    {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </Select>
                </Field>
              ) : null}
              {kind !== 'create' ? (
                <Field label="Category" required>
                  <Select aria-label="Category" value={target} onChange={(e) => setTarget(e.target.value)}>
                    <option value="">Choose a category</option>
                    {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </Select>
                </Field>
              ) : null}
              {kind === 'change' ? (
                <Field label="New name" required>
                  <Input aria-label="New name" value={name} onChange={(e) => setName(e.target.value)} />
                </Field>
              ) : null}
              <Field label="Why" required>
                <Textarea aria-label="Why" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
              </Field>
            </div>
            <div className="mt-4">
              <Button onClick={propose}>Submit the proposal</Button>
            </div>
            <Citation>
              A proposal changes nothing until it is approved, and the person who proposed it cannot
              approve it.
            </Citation>
          </Panel>
        </>
      ) : null}
    </AdminPage>
  );
}

/* ================================================== SRC-017 seller badges ======== */

export function AdminSellerBadges() {
  const [data, setData] = useState(null);
  const [sellers, setSellers] = useState([]);
  const [notice, setNotice] = useState(null);
  const [badgeName, setBadgeName] = useState('');
  const [icon, setIcon] = useState('');
  const [assignType, setAssignType] = useState('');
  const [assignSeller, setAssignSeller] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [featureSeller, setFeatureSeller] = useState('');
  const [featureStart, setFeatureStart] = useState('');
  const [featureEnd, setFeatureEnd] = useState('');

  const load = useCallback(() => {
    api.get('/search/badges')
      .then(setData)
      .catch((err) => setData({ denied: err.status === 403, message: err.message }));
  }, []);
  useEffect(load, [load]);
  useEffect(() => {
    api.get('/catalogue/vendors').then((d) => setSellers(d.vendors ?? d ?? [])).catch(() => setSellers([]));
  }, []);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  const addType = async () => {
    const res = await api.post('/search/badges/types', { name: badgeName, icon: icon || null })
      .catch((err) => ({ ok: false, message: err.body?.message ?? err.message }));
    if (res?.ok === true) { setBadgeName(''); setIcon(''); }
    say(res, 'The badge has been saved.');
  };

  const assign = async () => {
    const res = await api.post('/search/badges/assign', {
      badgeTypeId: assignType === '' ? null : Number(assignType),
      vendorId: assignSeller === '' ? null : Number(assignSeller),
      startUtc: start === '' ? null : new Date(start).toISOString(),
      endUtc: end === '' ? null : new Date(end).toISOString(),
    }).catch((err) => ({ ok: false, message: err.body?.message ?? err.message }));
    say(res, 'The badge now shows on the seller page, on the seller’s product pages and on their cards.');
  };

  const feature = async () => {
    const res = await api.post('/search/featured-sellers', {
      vendorId: featureSeller === '' ? null : Number(featureSeller),
      startUtc: featureStart === '' ? null : new Date(featureStart).toISOString(),
      endUtc: featureEnd === '' ? null : new Date(featureEnd).toISOString(),
    }).catch((err) => ({ ok: false, message: err.body?.message ?? err.message }));
    say(res, 'The seller is in the featured block for the dates given.');
  };

  const featured = data?.featured ?? null;

  return (
    <AdminPage title="Seller badges">
      {crumb('Promotions', { label: 'Seller badges' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {data === null ? <Spinner /> : null}
      {data?.denied === true ? (
        <Alert tone="warning">This page is for the people who look after seller badges.</Alert>
      ) : null}

      {data?.types ? (
        <>
          <Panel title={`Badges (${data.types.length})`}>
            <Grid
              columns={[
                { header: 'Badge', render: (row) => row.name },
                { header: 'Icon', render: (row) => row.icon ?? '-' },
              ]}
              rows={data.types}
              empty="No badge is set up."
            />
            <div className="grid gap-4 md:grid-cols-[2fr_1fr_auto] items-end mt-4">
              <Field label="Badge name" required>
                <Input aria-label="Badge name" value={badgeName} onChange={(e) => setBadgeName(e.target.value)} />
              </Field>
              <Field label="Icon" hint="No icon set is stated in the specification.">
                <Input aria-label="Icon" value={icon} onChange={(e) => setIcon(e.target.value)} />
              </Field>
              <Button onClick={addType}>Add badge</Button>
            </div>
          </Panel>

          <Panel title={`Badges given out (${(data.assignments ?? []).length})`}>
            <Grid
              columns={[
                { header: 'Seller', render: (row) => row.seller },
                { header: 'Badge', render: (row) => row.badge },
                { header: 'From', render: (row) => day(row.startUtc) },
                { header: 'Until', render: (row) => day(row.endUtc) },
                {
                  header: 'Showing now',
                  render: (row) => (row.showing
                    ? <Badge tone="success">yes</Badge>
                    : (
                      <Badge tone="default" title={row.sellerActive ? 'outside its dates' : 'the seller is not active'}>
                        no
                      </Badge>
                    )),
                },
              ]}
              rows={data.assignments ?? []}
              empty="No badge has been given out."
            />
            <div className="grid gap-4 md:grid-cols-5 items-end mt-4">
              <Field label="Seller" required>
                <Select aria-label="Seller" value={assignSeller} onChange={(e) => setAssignSeller(e.target.value)}>
                  <option value="">Choose a seller</option>
                  {sellers.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
                </Select>
              </Field>
              <Field label="Badge" required>
                <Select aria-label="Badge" value={assignType} onChange={(e) => setAssignType(e.target.value)}>
                  <option value="">Choose a badge</option>
                  {data.types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </Select>
              </Field>
              <Field label="From" hint="Leave both empty for a badge with no end.">
                <Input aria-label="Badge from" type="date" value={start} onChange={(e) => setStart(e.target.value)} />
              </Field>
              <Field label="Until">
                <Input aria-label="Badge until" type="date" value={end} onChange={(e) => setEnd(e.target.value)} />
              </Field>
              <Button onClick={assign}>Give the badge</Button>
            </div>
          </Panel>

          <Panel title="Featured sellers">
            <Grid
              columns={[
                { header: 'Seller', render: (row) => row.name },
                { header: 'From', render: (row) => day(row.startUtc) },
                { header: 'Until', render: (row) => day(row.endUtc) },
                { header: 'In the block', render: (row) => <Badge tone={row.state === 'showing' ? 'success' : 'default'}>{row.state === 'showing' ? 'yes' : (row.state === 'waiting' ? 'not yet' : 'no')}</Badge> },
              ]}
              rows={[
                ...(featured?.showing ?? []).map((r) => ({ ...r, state: 'showing' })),
                ...(featured?.waiting ?? []).map((r) => ({ ...r, state: 'waiting' })),
                ...(featured?.over ?? []).map((r) => ({ ...r, state: 'over' })),
              ]}
              empty="No seller is featured."
            />
            <div className="grid gap-4 md:grid-cols-4 items-end mt-4">
              <Field label="Seller" required>
                <Select aria-label="Featured seller" value={featureSeller} onChange={(e) => setFeatureSeller(e.target.value)}>
                  <option value="">Choose a seller</option>
                  {sellers.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
                </Select>
              </Field>
              <Field label="From">
                <Input aria-label="Featured from" type="date" value={featureStart} onChange={(e) => setFeatureStart(e.target.value)} />
              </Field>
              <Field label="Until">
                <Input aria-label="Featured until" type="date" value={featureEnd} onChange={(e) => setFeatureEnd(e.target.value)} />
              </Field>
              <Button onClick={feature}>Feature the seller</Button>
            </div>
            <Citation>
              A badge and a featured placement are shown only inside their dates, and neither is
              shown at all while the seller is not active.
            </Citation>
          </Panel>
        </>
      ) : null}
    </AdminPage>
  );
}
