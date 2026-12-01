// Seller portal and storefront - being on the marketplace (PRD-SEL section 11.1):
//
//   Staff                      SEL-009
//   Locations and fulfilment   SEL-018
//   Vacation                   SEL-019
//   The vendor page notice     SEL-019 (widget zone vendordetails_top)
//   Appeal a blacklisting      SEL-024 (in the storefront: a suspended seller has no admin area)

import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../../lib/api.js';
import {
  Alert, Badge, Button, Field, Grid, Input, KeyValue, Panel, Select, Spinner, Textarea,
} from '../../ui/nop/kit.jsx';
import { AccountLayout } from './account.jsx';
import { SellerPortalNav } from './seller-verification.jsx';

const day = (value) => (value ? new Date(value).toLocaleDateString('en-GB') : '-');

/** SEL-009: the seller's own people. */
export function AccountSellerStaff() {
  const [page, setPage] = useState(null);
  const [notice, setNotice] = useState(null);
  const [form, setForm] = useState({ email: '', profileId: '' });

  const load = useCallback(() => {
    api.get('/sellers/my-staff').then(setPage).catch((err) => setPage({ ok: false, message: err.message }));
  }, []);
  useEffect(load, [load]);

  const invite = async () => {
    const res = await api.post('/sellers/my-staff', {
      email: form.email, profileId: Number(form.profileId),
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({ tone: 'warning', text: res.message ?? 'The invitation was not sent.' });
      return;
    }
    setNotice({ tone: 'success', text: 'Invitation sent. They join once they accept it.' });
    setForm({ email: '', profileId: '' });
    load();
  };

  const remove = async (member) => {
    const res = await api.post(`/sellers/my-staff/${member.id}/remove`, {})
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: 'Taken off. They lose access on their next request.' }
      : { tone: 'warning', text: res.message ?? 'That could not be done.' });
    load();
  };

  if (!page) return <AccountLayout title="Your people"><Spinner /></AccountLayout>;
  if (page.ok !== true) {
    return (
      <AccountLayout title="Your people">
        <SellerPortalNav here="/account/seller/staff" />
        <Alert tone="info">{page.message ?? 'This page is for sellers.'}</Alert>
      </AccountLayout>
    );
  }

  return (
    <AccountLayout title="Your people">
      <SellerPortalNav here="/account/seller/staff" />
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="Who works on your account" bodyClass={(page.members ?? []).length === 0 ? '' : 'p-0'}>
        {(page.members ?? []).length === 0
          ? <p className="text-[13px] text-nop-muted">Only you, so far.</p>
          : (
            <Grid
              columns={[
                { key: 'email', header: 'Person' },
                { key: 'profileName', header: 'What they may do', render: (m) => m.profileName ?? '-' },
                {
                  key: 'status',
                  header: 'State',
                  render: (m) => (
                    <Badge tone={m.status === 'Active' ? 'green' : m.status === 'Invited' ? 'amber' : 'slate'}>
                      {m.status}
                    </Badge>
                  ),
                },
                { key: 'invitedOnUtc', header: 'Invited', render: (m) => day(m.invitedOnUtc) },
                {
                  key: 'act',
                  header: '',
                  align: 'right',
                  render: (m) => (m.status === 'Removed' ? null : (
                    <Button size="sm" variant="danger" onClick={() => remove(m)}>Take off</Button>
                  )),
                },
              ]}
              rows={page.members}
              rowKey={(m) => m.id}
            />
          )}
      </Panel>

      <Panel title="Invite someone">
        {(page.profiles ?? []).length === 0
          ? (
            <Alert tone="info">
              Nobody can be invited yet: the shop has not set up what seller staff may do.
            </Alert>
          )
          : (
            <>
              <Field label="Their e-mail address" required>
                <Input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
              </Field>
              <Field label="What they may do" required>
                <Select value={form.profileId} onChange={(e) => setForm({ ...form, profileId: e.target.value })}>
                  <option value="">choose</option>
                  {page.profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </Select>
              </Field>
              <Button variant="brand" onClick={invite}>Send the invitation</Button>
            </>
          )}
        <p className="text-[12px] text-nop-muted mt-2">
          Your people see only your business. While your account is paused or suspended, they cannot work either.
        </p>
      </Panel>
    </AccountLayout>
  );
}

/** SEL-018: where the seller works from, and who delivers for them. */
export function AccountSellerLocations() {
  const [page, setPage] = useState(null);
  const [notice, setNotice] = useState(null);
  const [form, setForm] = useState({
    name: '', addressLine1: '', city: '', stateProvince: '', country: '', type: 'business', preference: 'neither',
  });

  const load = useCallback(() => {
    api.get('/sellers/my-locations').then(setPage).catch((err) => setPage({ ok: false, message: err.message }));
  }, []);
  useEffect(load, [load]);

  const add = async () => {
    const res = await api.post('/sellers/my-locations', {
      name: form.name || null,
      type: form.type,
      preference: form.preference,
      address: {
        addressLine1: form.addressLine1 || null,
        city: form.city,
        stateProvince: form.stateProvince || null,
        country: form.country,
      },
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'warning', text: res.message ?? 'The location was not saved.' }); return; }
    setNotice({ tone: 'success', text: 'Saved.' });
    setForm({
      name: '', addressLine1: '', city: '', stateProvince: '', country: '', type: 'business', preference: 'neither',
    });
    load();
  };

  const deactivate = async (location) => {
    const res = await api.post(`/sellers/my-locations/${location.id}/deactivate`, {})
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: 'Switched off.' }
      : {
        tone: 'warning',
        text: res.openShipments
          ? `${res.message} There ${res.openShipments === 1 ? 'is' : 'are'} ${res.openShipments} open shipment(s) from it.`
          : res.message ?? 'That could not be done.',
      });
    load();
  };

  const optIn = async (serviceCode) => {
    const res = await api.post('/sellers/my-fulfilment-opt-in', { serviceCode })
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: 'You have opted in. We will collect and deliver for you.' }
      : { tone: 'warning', text: res.message ?? 'That could not be done.' });
    load();
  };

  if (!page) return <AccountLayout title="Your locations"><Spinner /></AccountLayout>;
  if (page.ok !== true) {
    return (
      <AccountLayout title="Your locations">
        <SellerPortalNav here="/account/seller/locations" />
        <Alert tone="info">{page.message ?? 'This page is for sellers.'}</Alert>
      </AccountLayout>
    );
  }

  return (
    <AccountLayout title="Your locations">
      <SellerPortalNav here="/account/seller/locations" />
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="Where you work from" bodyClass={(page.locations ?? []).length === 0 ? '' : 'p-0'}>
        {(page.locations ?? []).length === 0
          ? <p className="text-[13px] text-nop-muted">You have not told us where you are yet.</p>
          : (
            <Grid
              columns={[
                { key: 'name', header: 'Location' },
                {
                  key: 'address',
                  header: 'Address',
                  render: (l) => [l.address?.addressLine1, l.address?.city, l.address?.country]
                    .filter(Boolean).join(', '),
                },
                { key: 'type', header: 'Kind' },
                { key: 'preference', header: 'Collection' },
                {
                  key: 'isActive',
                  header: 'State',
                  render: (l) => <Badge tone={l.isActive ? 'green' : 'slate'}>{l.isActive ? 'in use' : 'off'}</Badge>,
                },
                {
                  key: 'act',
                  header: '',
                  align: 'right',
                  render: (l) => (l.isActive
                    ? <Button size="sm" onClick={() => deactivate(l)}>Switch off</Button>
                    : null),
                },
              ]}
              rows={page.locations}
              rowKey={(l) => l.id}
            />
          )}
      </Panel>

      <Panel title="Who delivers for you">
        {page.fulfilmentAvailable !== true
          ? <Alert tone="info">{page.message ?? 'No fulfilment service is available for your locations yet.'}</Alert>
          : (
            <>
              <p className="text-[13px] mb-3">
                These services cover your areas
                {page.areas.length > 0 ? ` (${page.areas.join(', ')})` : ''}
                . Opting in lets us collect and deliver your orders.
              </p>
              <ul className="divide-y divide-gray-100">
                {page.services.map((s) => {
                  const active = (page.optIns ?? [])
                    .some((o) => o.serviceCode === s.serviceCode && o.status === 'Active');
                  return (
                    <li key={s.serviceCode} className="flex flex-wrap items-center gap-3 py-2 text-[13px]">
                      <span className="font-medium">{s.name}</span>
                      <span className="text-nop-muted">{(s.areas ?? []).join(', ')}</span>
                      {active
                        ? <Badge tone="green">you have opted in</Badge>
                        : <Button size="sm" onClick={() => optIn(s.serviceCode)}>Opt in</Button>}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
      </Panel>

      <Panel title="Add a location">
        <Field label="Name">
          <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </Field>
        <Field label="Street">
          <Input value={form.addressLine1} onChange={(e) => setForm({ ...form, addressLine1: e.target.value })} />
        </Field>
        <Field label="City" required>
          <Input value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} />
        </Field>
        <Field label="Region">
          <Input value={form.stateProvince} onChange={(e) => setForm({ ...form, stateProvince: e.target.value })} />
        </Field>
        <Field label="Country" required>
          <Input value={form.country} onChange={(e) => setForm({ ...form, country: e.target.value })} />
        </Field>
        <Field label="Kind" required>
          <Select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
            {(page.types ?? []).map((t) => <option key={t} value={t}>{t}</option>)}
          </Select>
        </Field>
        <Field label="Collection" hint="Whether orders are collected from here or dropped off.">
          <Select value={form.preference} onChange={(e) => setForm({ ...form, preference: e.target.value })}>
            {(page.preferences ?? []).map((p) => <option key={p} value={p}>{p}</option>)}
          </Select>
        </Field>
        <Button variant="brand" onClick={add}>Add it</Button>
      </Panel>
    </AccountLayout>
  );
}

/** SEL-019: the seller goes away for a while. */
export function AccountSellerVacation() {
  const [page, setPage] = useState(null);
  const [notice, setNotice] = useState(null);
  const [form, setForm] = useState({ startsOnUtc: '', endsOnUtc: '', message: '' });

  const load = useCallback(() => {
    api.get('/sellers/my-vacation').then(setPage).catch((err) => setPage({ ok: false, message: err.message }));
  }, []);
  useEffect(load, [load]);

  const schedule = async () => {
    const res = await api.post('/sellers/my-vacation', {
      startsOnUtc: form.startsOnUtc ? new Date(form.startsOnUtc).toISOString() : null,
      endsOnUtc: form.endsOnUtc ? new Date(form.endsOnUtc).toISOString() : null,
      message: { 1: form.message },
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'warning', text: res.message ?? 'That could not be saved.' }); return; }
    setNotice({
      tone: 'success',
      text: 'Saved. Your listings pause when it starts; your account stays open the whole time.',
    });
    setForm({ startsOnUtc: '', endsOnUtc: '', message: '' });
    load();
  };

  const end = async () => {
    const res = await api.post('/sellers/my-vacation/end', {}).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) { setNotice({ tone: 'warning', text: res.message ?? 'That could not be done.' }); return; }
    setNotice({
      tone: res.stillPaused ? 'warning' : 'success',
      text: res.stillPaused
        ? `Your time away is over, but your listings are still paused for another reason${res.reasonsInForce ? ` (${res.reasonsInForce.join(', ')})` : ''}. Please look at your checklist.`
        : `Welcome back: ${res.listingsResumed} listing(s) are on sale again.`,
    });
    load();
  };

  if (!page) return <AccountLayout title="Time away"><Spinner /></AccountLayout>;
  if (page.ok !== true) {
    return (
      <AccountLayout title="Time away">
        <SellerPortalNav here="/account/seller/vacation" />
        <Alert tone="info">{page.message ?? 'This page is for sellers.'}</Alert>
      </AccountLayout>
    );
  }

  return (
    <AccountLayout title="Time away">
      <SellerPortalNav here="/account/seller/vacation" />
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      {page.vacation
        ? (
          <Panel title={page.vacation.status === 'Active' ? 'You are away' : 'Your time away is booked'}>
            <KeyValue rows={[
              ['State', <Badge tone={page.vacation.status === 'Active' ? 'amber' : 'slate'}>{page.vacation.status}</Badge>],
              ['From', day(page.vacation.startsOnUtc)],
              ['Until', day(page.vacation.endsOnUtc)],
              ['What customers are told', Object.values(page.vacation.message ?? {})[0] ?? ''],
            ]}
            />
            {page.notice?.show && (
              <Alert tone="info" className="mt-3" title="What shoppers see on your page">
                {page.notice.notice.text}
              </Alert>
            )}
            <div className="mt-3">
              <Button onClick={end}>I am back</Button>
            </div>
            <p className="text-[12px] text-nop-muted mt-2">{page.note}</p>
          </Panel>
        )
        : (
          <Panel title="Book time away">
            <p className="text-[13px] mb-3">
              Your listings are paused while you are away, so you do not get orders you cannot send. Your account stays
              open and you can still see your orders.
            </p>
            <Field label="From" required>
              <Input
                type="datetime-local"
                value={form.startsOnUtc}
                onChange={(e) => setForm({ ...form, startsOnUtc: e.target.value })}
              />
            </Field>
            <Field label="Until" required>
              <Input
                type="datetime-local"
                value={form.endsOnUtc}
                onChange={(e) => setForm({ ...form, endsOnUtc: e.target.value })}
              />
            </Field>
            <Field label="What shoppers are told" required>
              <Textarea rows={3} value={form.message} onChange={(e) => setForm({ ...form, message: e.target.value })} />
            </Field>
            <Button variant="brand" onClick={schedule}>Book it</Button>
          </Panel>
        )}

      {(page.past ?? []).length > 0 && (
        <Panel title="Before" bodyClass="p-0">
          <Grid
            columns={[
              { key: 'startsOnUtc', header: 'From', render: (v) => day(v.startsOnUtc) },
              { key: 'endsOnUtc', header: 'Until', render: (v) => day(v.endsOnUtc) },
              { key: 'endedEarly', header: 'Ended early', render: (v) => (v.endedEarly ? 'yes' : 'no') },
            ]}
            rows={page.past}
            rowKey={(v) => v.id}
          />
        </Panel>
      )}
    </AccountLayout>
  );
}

/** SEL-024: a blacklisted seller appeals here, because its admin access is gone. */
export function AccountSellerAppeal() {
  const [state, setState] = useState(null);
  const [statement, setStatement] = useState('');
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    api.get('/sellers/my-application').then(setState).catch(() => setState({ ok: false }));
  }, []);
  useEffect(load, [load]);

  const appeal = async () => {
    const res = await api.post('/sellers/blacklist-appeals', { statement })
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? {
        tone: 'success',
        text: res.alreadyOpen
          ? 'Your appeal is already with us; we will write to you when it is decided.'
          : 'Your appeal is with us. Someone other than the person who made the decision will look at it.',
      }
      : { tone: 'warning', text: res.message ?? 'That could not be sent.' });
    setStatement('');
  };

  return (
    <AccountLayout title="Appeal a decision">
      <SellerPortalNav here="/account/seller/appeal" />
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      <Panel title="Appeal">
        <p className="text-[13px] mb-3">
          If your selling account has been stopped and you believe that is wrong, tell us why here. We look at it
          afresh: the person who made the decision does not decide the appeal.
        </p>
        {state?.status && (
          <KeyValue rows={[['Your application', <Badge tone={state.status === 'Approved' ? 'green' : 'red'}>{state.status}</Badge>]]} />
        )}
        <Field label="What you would like us to know" required>
          <Textarea rows={4} value={statement} onChange={(e) => setStatement(e.target.value)} />
        </Field>
        <Button variant="brand" onClick={appeal}>Send the appeal</Button>
      </Panel>
    </AccountLayout>
  );
}

/**
 * The native vendor page, with the vacation notice in the widget zone the chapter names
 * (vendordetails_top).
 */
export function VendorPage() {
  const { id } = useParams();
  const [vendor, setVendor] = useState(null);
  const [notice, setNotice] = useState(null);
  const [rating, setRating] = useState(null);
  const [products, setProducts] = useState([]);
  // PRD-SRC-017: the badges this seller holds, inside their dates
  const [badges, setBadges] = useState([]);

  useEffect(() => {
    api.get(`/search/sellers/${id}/badges`)
      .then((d) => setBadges(d.badges ?? []))
      .catch(() => setBadges([]));
    api.get('/catalogue/vendors')
      .then((all) => setVendor(all.find((v) => String(v.id) === String(id)) ?? null))
      .catch(() => setVendor(null));
    api.get(`/sellers/${id}/vacation-notice?surface=vendor`).then(setNotice).catch(() => {});
    api.get(`/sellers/${id}/rating-summary`).then(setRating).catch(() => {});
    api.get('/catalogue/products')
      .then((all) => setProducts(all.filter((p) => String(p.vendorId) === String(id))))
      .catch(() => setProducts([]));
  }, [id]);

  if (vendor === null) return <Spinner />;

  return (
    <div className="space-y-5">
      <div className="text-[12.5px] text-nop-muted flex items-center gap-1.5">
        <Link to="/" className="hover:brand-text">Home</Link>
        <span className="text-gray-300">/</span>
        <span className="text-gray-700">{vendor.name}</span>
      </div>
      <h1 className="text-[22px] font-semibold">{vendor.name}</h1>

      {/* PRD-SRC-017 the seller's badges */}
      {badges.length > 0 && (
        <div className="flex flex-wrap gap-1.5" data-seller-badges={vendor.id}>
          {badges.map((b) => <Badge key={b.id} tone="blue">{b.name}</Badge>)}
        </div>
      )}

      {/* widget zone vendordetails_top */}
      {notice?.show && (
        <Alert tone="info" title="This seller is away">{notice.notice.text}</Alert>
      )}

      {/* SEL-012: the seller's own rating, beside the native vendor reviews link */}
      {rating?.ok === true && (
        <div className="flex flex-wrap items-center gap-3 text-[13px]">
          {rating.count > 0
            ? (
              <>
                <Badge tone="green">
                  {`${rating.average} out of ${rating.scale ?? 5}`}
                </Badge>
                <span className="text-nop-muted">
                  {`${rating.count} ${rating.count === 1 ? 'buyer has' : 'buyers have'} rated this seller`}
                </span>
              </>
            )
            : <span className="text-nop-muted">No buyer has rated this seller yet.</span>}
          <Link to={rating.nativeVendorReviews.link} className="underline">
            {`Reviews of this seller's products (${rating.nativeVendorReviews.productReviews})`}
          </Link>
        </div>
      )}

      {vendor.description && <p className="text-[13px] text-gray-700">{vendor.description}</p>}

      <Panel title="What this seller has for sale" bodyClass={products.length === 0 ? '' : 'p-0'}>
        {products.length === 0
          ? (
            <p className="text-[13px] text-nop-muted">
              {notice?.show
                ? 'Nothing is on sale while the seller is away.'
                : 'Nothing is on sale from this seller at the moment.'}
            </p>
          )
          : (
            <ul className="divide-y divide-gray-100">
              {products.map((p) => (
                <li key={p.id} className="py-2 px-3 text-[13px]">
                  <Link to={`/product/${p.id}`} className="hover:brand-text">{p.name}</Link>
                </li>
              ))}
            </ul>
          )}
      </Panel>
    </div>
  );
}

/**
 * Seller portal - "Delivery coverage districts" (PRD-LOG-004, section 11.1). A seller says which
 * districts it delivers to; outside them the delivery step offers nothing for that seller's
 * sub-order and names the items, so the buyer knows which seller cannot reach them.
 */
export function AccountSellerCoverage() {
  const [me, setMe] = useState(null);
  const [coverage, setCoverage] = useState(null);
  const [areas, setAreas] = useState([]);
  const [districts, setDistricts] = useState('');
  const [notice, setNotice] = useState(null);

  const load = useCallback(async () => {
    const who = await api.get('/sellers/my-dashboard-widget').catch(() => null);
    const profile = await api.get('/identity/me').catch(() => null);
    const vendorId = profile?.vendorId ?? who?.vendorId ?? null;
    setMe({ vendorId });
    if (!vendorId) { setCoverage({ ok: false }); return; }
    const answer = await api.get(`/logistics/seller-coverage/${vendorId}`).catch(() => ({ coverage: null }));
    setCoverage(answer.coverage ?? { counties: [] });
    setDistricts((answer.coverage?.counties ?? []).join(', '));
    const list = await api.get('/logistics/service-areas').catch(() => ({ areas: [] }));
    setAreas(list.areas ?? []);
  }, []);
  useEffect(() => { load(); }, [load]);

  const save = async () => {
    const res = await api.post('/logistics/seller-coverage', {
      vendorId: me?.vendorId,
      counties: districts.split(',').map((d) => d.trim()).filter(Boolean),
    }).catch((err) => ({ ok: false, message: err.data?.message ?? err.message }));
    setNotice(res?.ok === true
      ? { tone: 'success', text: 'Saved. Buyers outside these districts will not be offered delivery for your items.' }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  if (coverage === null) return <AccountLayout title="Delivery coverage"><Spinner /></AccountLayout>;
  if (!me?.vendorId) {
    return (
      <AccountLayout title="Delivery coverage">
        <SellerPortalNav here="/account/seller/delivery-coverage" />
        <Alert tone="info">This page is for sellers.</Alert>
      </AccountLayout>
    );
  }
  return (
    <AccountLayout title="Delivery coverage">
      <SellerPortalNav here="/account/seller/delivery-coverage" />
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      <Panel title="The districts you deliver to">
        <p className="text-[13px] text-nop-muted mb-3">
          Leave this empty to deliver everywhere the shop delivers.
        </p>
        <label className="block">
          <span className="block text-[12.5px] font-medium text-gray-700 mb-1">Districts, separated by a comma</span>
          <input
            aria-label="Districts, separated by a comma"
            value={districts}
            onChange={(e) => setDistricts(e.target.value)}
            className="w-full border border-store-border px-2.5 py-1.5 text-[13px]"
          />
        </label>
        <div className="mt-3">
          <Button variant="brand" onClick={save}>Save</Button>
        </div>
      </Panel>
      {areas.length > 0 && (
        <Panel title="Districts the shop covers">
          <ul className="text-[13px] grid gap-1 sm:grid-cols-2">
            {areas.filter((a) => a.county).map((a) => (
              <li key={a.id} className="flex items-center gap-2">
                <span>{a.county}</span>
                {a.locationType && <Badge tone="slate">{a.locationType}</Badge>}
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </AccountLayout>
  );
}
