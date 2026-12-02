// nopCommerce administration - PRD-MKT section 11.1:
//
//   Admin | Discounts (with buy-X-get-Y, spend-band and bundle rules) | MKT-001, MKT-002 | Native page + requirement-rule plugins
//   Admin | Gift cards; reward points settings                       | MKT-003, MKT-004 | Native
//   Admin | Subscribers, subscription types, campaigns               | MKT-005 | Native
//   Admin | Pop-ups                                                  | MKT-006 | New
//   Admin | Topics, blog, news, polls, menus, Swiper widget          | MKT-007 | Native
//   Admin | Content approval queue; policy version history           | MKT-008 | New
//   Admin | SEO, sitemap, robots, widgets                            | MKT-009, MKT-010 | Native
//   Admin | Customer attributes; segment rules                       | MKT-011 | Native + new
//   Admin | Affiliates; referral and commission rules; commissions   | MKT-013 | Native + new
//   Admin | Reminders (abandoned cart)                               | MKT-012 | Native since 5.00
//
// MKT-008 is held by WF-ENG, so its pages carry the decision label the service returns.

import React, { useCallback, useEffect, useState } from 'react';
import { api, readOr } from '../../lib/api.js';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, Field, Grid, Input, KeyValue, Panel, Select, Spinner,
  StatTile, Tabs, Textarea, useTabs,
} from '../../ui/nop/kit.jsx';

const when = (value) => (value ? new Date(value).toLocaleString() : '-');
const crumb = (...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, ...items]} />
);
const post = (path, body) => api.post(path, body ?? {})
  .catch((err) => err.data ?? { ok: false, message: err.message });
// A read the caller's permission refuses answers with a reason, not with data; readOr returns a
// value shaped like the fallback with that reason carried on it, so the screen still renders.
const get = (path, fallback) => readOr(path, fallback);

const stateTone = (status) => {
  if (['Active', 'Approved', 'Effective', 'Rewarded', 'Paid', 'Payable'].includes(status)) return 'success';
  if (['Draft', 'PendingApproval', 'Scheduled', 'Registered', 'Accrued', 'Qualified'].includes(status)) return 'default';
  return 'warning';
};

/* ==================================== discounts and promotions ======================== */

export function AdminDiscounts() {
  const [data, setData] = useState(null);
  const [report, setReport] = useState(null);
  const [form, setForm] = useState({
    name: '', discountType: 'Assigned to order subtotal', discountPercentage: '10', couponCode: '', limitationTimes: '',
  });
  const [bogo, setBogo] = useState({ discountId: '', productIds: '', buyQuantity: '1', getQuantity: '1' });
  const [band, setBand] = useState({ discountId: '', lowerBound: '', upperBound: '' });
  const [notice, setNotice] = useState(null);
  const TABS = ['Discounts', 'Buy X get Y', 'Spend bands', 'Usage'].map((id) => ({ id, label: id }));
  const [active, setActive] = useTabs(TABS, 'Discounts');

  const load = useCallback(() => {
    get('/marketing/discounts', null).then(setData);
    get('/marketing/discounts/report', null).then(setReport);
  }, []);
  useEffect(load, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  return (
    <AdminPage title="Discounts" intro="Money off products, categories, whole orders or delivery, with codes, dates and limits.">
      {crumb({ label: 'Promotions' }, { label: 'Discounts' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {data === null ? <Spinner /> : null}

      <div className="grid gap-4 md:grid-cols-4">
        <StatTile label="Discounts" value={(data?.discounts ?? []).length} />
        <StatTile label="With a code" value={(data?.discounts ?? []).filter((d) => d.requiresCouponCode).length} />
        <StatTile label="Switched on" value={(data?.discounts ?? []).filter((d) => d.isActive).length} />
        <StatTile label="Times used" value={(report?.rows ?? []).reduce((sum, r) => sum + Number(r.used ?? 0), 0)} />
      </div>

      <Tabs tabs={TABS} active={active} onChange={setActive} />

      {active === 'Discounts' ? (
        <>
          <Panel title="Add a discount">
            <div className="grid gap-4 md:grid-cols-5 items-end">
              <Field label="Name"><Input aria-label="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
              <Field label="Applies to">
                <Select aria-label="Applies to" value={form.discountType} onChange={(e) => setForm({ ...form, discountType: e.target.value })}>
                  {(data?.types ?? []).map((t) => <option key={t} value={t}>{t}</option>)}
                </Select>
              </Field>
              <Field label="Percentage off"><Input aria-label="Percentage off" value={form.discountPercentage} onChange={(e) => setForm({ ...form, discountPercentage: e.target.value })} /></Field>
              <Field label="Code" hint="Leave empty for a discount with no code."><Input aria-label="Code" value={form.couponCode} onChange={(e) => setForm({ ...form, couponCode: e.target.value })} /></Field>
              <Field label="Times it may be used" hint="Leave empty for no limit."><Input aria-label="Times it may be used" value={form.limitationTimes} onChange={(e) => setForm({ ...form, limitationTimes: e.target.value })} /></Field>
              <Button onClick={async () => say(
                await post('/marketing/discounts', {
                  name: form.name,
                  discountType: form.discountType,
                  usePercentage: true,
                  discountPercentage: Number(form.discountPercentage),
                  requiresCouponCode: Boolean(form.couponCode),
                  couponCode: form.couponCode || null,
                  discountLimitation: form.limitationTimes ? 'N times only' : 'Unlimited',
                  limitationTimes: form.limitationTimes ? Number(form.limitationTimes) : null,
                  isActive: true,
                }),
                'The discount is saved.',
              )}
              >
                Save
              </Button>
            </div>
          </Panel>

          <Panel title={`Discounts (${(data?.discounts ?? []).length})`}>
            <Grid
              columns={[
                { header: 'Name', render: (row) => row.name },
                { header: 'Applies to', render: (row) => row.discountType },
                { header: 'Off', render: (row) => (row.usePercentage ? `${row.discountPercentage}%` : row.discountAmount) },
                { header: 'Code', render: (row) => row.couponCode ?? '-' },
                { header: 'Limit', render: (row) => (row.limitationTimes ? `${row.discountLimitation}: ${row.limitationTimes}` : 'no limit') },
                { header: 'Seller', render: (row) => row.vendorId ?? '-' },
                { header: 'On', render: (row) => <Badge tone={row.isActive ? 'success' : 'warning'}>{row.isActive ? 'yes' : 'no'}</Badge> },
              ]}
              rows={data?.discounts ?? []}
              empty="No discount is set up."
            />
          </Panel>
        </>
      ) : null}

      {active === 'Buy X get Y' ? (
        <Panel title="Buy some, get some free">
          <div className="grid gap-4 md:grid-cols-5 items-end">
            <Field label="Discount"><Input aria-label="Discount" value={bogo.discountId} onChange={(e) => setBogo({ ...bogo, discountId: e.target.value })} /></Field>
            <Field label="Items" hint="Product numbers, separated by commas."><Input aria-label="Items" value={bogo.productIds} onChange={(e) => setBogo({ ...bogo, productIds: e.target.value })} /></Field>
            <Field label="Buy"><Input aria-label="Buy" value={bogo.buyQuantity} onChange={(e) => setBogo({ ...bogo, buyQuantity: e.target.value })} /></Field>
            <Field label="Get free"><Input aria-label="Get free" value={bogo.getQuantity} onChange={(e) => setBogo({ ...bogo, getQuantity: e.target.value })} /></Field>
            <Button onClick={async () => say(
              await post('/marketing/buy-x-get-y', {
                discountId: Number(bogo.discountId),
                productIds: String(bogo.productIds).split(',').map((x) => Number(x.trim())).filter((x) => x),
                buyQuantity: Number(bogo.buyQuantity),
                getQuantity: Number(bogo.getQuantity),
              }),
              'The offer is saved.',
            )}
            >
              Save
            </Button>
          </div>
          <p className="mt-3 text-[12.5px] text-nop-muted">
            Free units are worked out as whole sets: with buy one get one free, two items give one free.
          </p>
        </Panel>
      ) : null}

      {active === 'Spend bands' ? (
        <Panel title="More off the more they spend">
          <div className="grid gap-4 md:grid-cols-4 items-end">
            <Field label="Discount"><Input aria-label="Discount" value={band.discountId} onChange={(e) => setBand({ ...band, discountId: e.target.value })} /></Field>
            <Field label="From"><Input aria-label="From" value={band.lowerBound} onChange={(e) => setBand({ ...band, lowerBound: e.target.value })} /></Field>
            <Field label="Up to" hint="Leave empty for the top band."><Input aria-label="Up to" value={band.upperBound} onChange={(e) => setBand({ ...band, upperBound: e.target.value })} /></Field>
            <Button onClick={async () => say(
              await post(`/marketing/discounts/${band.discountId}/requirements`, {
                ruleSystemName: 'DiscountRules.SpendBand',
                settings: {
                  lowerBound: Number(band.lowerBound),
                  upperBound: band.upperBound === '' ? null : Number(band.upperBound),
                },
              }),
              'The band is saved.',
            )}
            >
              Save
            </Button>
          </div>
          <p className="mt-3 text-[12.5px] text-nop-muted">
            A basket at the bottom figure of a band is in that band; one at the top figure is in the next.
          </p>
        </Panel>
      ) : null}

      {active === 'Usage' ? (
        <Panel title="How often each discount was used">
          <Grid
            columns={[
              { header: 'Discount', render: (row) => row.name },
              { header: 'Code', render: (row) => row.couponCode ?? '-' },
              { header: 'Limit', render: (row) => (row.limitationTimes ? `${row.limitation}: ${row.limitationTimes}` : 'no limit') },
              { header: 'Used', render: (row) => row.used },
              { header: 'Money off', render: (row) => row.amount },
            ]}
            rows={report?.rows ?? []}
            empty="Nothing has been used yet."
          />
        </Panel>
      ) : null}
    </AdminPage>
  );
}

/* ======================================== loyalty ==================================== */

export function AdminLoyalty() {
  const [cards, setCards] = useState(null);
  const [points, setPoints] = useState(null);
  const [report, setReport] = useState(null);
  const [form, setForm] = useState({ amount: '', giftCardCouponCode: '', recipientEmail: '' });
  const [notice, setNotice] = useState(null);
  const TABS = ['Gift cards', 'Reward points'].map((id) => ({ id, label: id }));
  const [active, setActive] = useTabs(TABS, 'Gift cards');

  const load = useCallback(() => {
    get('/marketing/gift-cards', null).then(setCards);
    get('/marketing/reward-points/settings', null).then(setPoints);
    get('/marketing/gift-cards/report', null).then(setReport);
  }, []);
  useEffect(load, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  return (
    <AdminPage title="Gift cards and reward points" intro="Vouchers customers can pay with, and the points they earn for buying.">
      {crumb({ label: 'Promotions' }, { label: 'Gift cards and reward points' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {cards === null ? <Spinner /> : null}
      <Tabs tabs={TABS} active={active} onChange={setActive} />

      {active === 'Gift cards' ? (
        <>
          <Panel title="Issue a voucher">
            <div className="grid gap-4 md:grid-cols-4 items-end">
              <Field label="Amount"><Input aria-label="Amount" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></Field>
              <Field label="Code" hint="Leave empty and one is made."><Input aria-label="Code" value={form.giftCardCouponCode} onChange={(e) => setForm({ ...form, giftCardCouponCode: e.target.value })} /></Field>
              <Field label="Send to"><Input aria-label="Send to" value={form.recipientEmail} onChange={(e) => setForm({ ...form, recipientEmail: e.target.value })} /></Field>
              <Button onClick={async () => say(
                await post('/marketing/gift-cards', {
                  amount: Number(form.amount),
                  giftCardCouponCode: form.giftCardCouponCode || null,
                  recipientEmail: form.recipientEmail || null,
                  isGiftCardActivated: true,
                }),
                'The voucher is ready to use.',
              )}
              >
                Save
              </Button>
            </div>
          </Panel>
          <Panel title={`Gift cards (${(cards?.giftCards ?? []).length})`}>
            <Grid
              columns={[
                { header: 'Code', render: (row) => row.giftCardCouponCode },
                { header: 'Kind', render: (row) => row.giftCardType },
                { header: 'Amount', render: (row) => row.amount },
                { header: 'Used', render: (row) => row.used },
                { header: 'Left', render: (row) => row.remaining },
                { header: 'Usable', render: (row) => <Badge tone={row.isGiftCardActivated ? 'success' : 'warning'}>{row.isGiftCardActivated ? 'yes' : 'not yet'}</Badge> },
                { header: 'Sent to', render: (row) => row.recipientEmail ?? '-' },
              ]}
              rows={cards?.giftCards ?? []}
              empty="No gift card has been issued."
            />
          </Panel>
          {report ? (
            <Panel title="Where each card was used">
              <Grid
                columns={[
                  { header: 'Code', render: (row) => row.code },
                  { header: 'Amount', render: (row) => row.amount },
                  { header: 'Used', render: (row) => row.used },
                  { header: 'Orders', render: (row) => (row.orders ?? []).map((o) => o.orderId).join(', ') || '-' },
                ]}
                rows={Array.isArray(report?.rows) ? report.rows : []}
                empty="Nothing to report."
              />
            </Panel>
          ) : null}
        </>
      ) : null}

      {active === 'Reward points' ? (
        <Panel title="How points are earned and spent">
          <KeyValue
            rows={[
              ['Switched on', points?.settings?.enabled === true ? 'yes' : 'no'],
              ['What a point is worth', points?.settings?.exchangerate ?? 'not set'],
              ['Spend to earn', points?.settings?.pointsforpurchases_amount ?? 'not set'],
              ['Points earned', points?.settings?.pointsforpurchases_points ?? 'not set'],
              ['Points last for (days)', points?.settings?.purchasespointsvalidity ?? 'not set'],
              ['Fewest points that can be used', points?.settings?.minimumrewardpointstouse ?? 'not set'],
              ['Most points an order can use', points?.settings?.maximumrewardpointstouseperorder ?? 'not set'],
              ['Most of an order points can pay (%)', points?.settings?.maximumredeemedrate ?? 'not set'],
            ]}
          />
          {(points?.settings?.notStatedInSource ?? []).length ? (
            <Alert tone="default">
              {`${points.settings.notStatedInSource.length} of these values are not stated in the specification, so they are set per client and have no hidden default.`}
            </Alert>
          ) : null}
        </Panel>
      ) : null}
    </AdminPage>
  );
}

/* ================================== newsletter and campaigns ========================= */

export function AdminCampaigns() {
  const [subscribers, setSubscribers] = useState(null);
  const [types, setTypes] = useState(null);
  const [campaigns, setCampaigns] = useState(null);
  const [reminders, setReminders] = useState(null);
  const [form, setForm] = useState({ name: '', subject: '', body: '' });
  const [testTo, setTestTo] = useState('');
  const [notice, setNotice] = useState(null);
  const TABS = ['Campaigns', 'Subscribers', 'Reminders'].map((id) => ({ id, label: id }));
  const [active, setActive] = useTabs(TABS, 'Campaigns');

  const load = useCallback(() => {
    get('/marketing/newsletter/subscribers', null).then(setSubscribers);
    get('/marketing/newsletter/types', null).then(setTypes);
    get('/marketing/campaigns', null).then(setCampaigns);
    get('/marketing/reminders', null).then(setReminders);
  }, []);
  useEffect(load, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  return (
    <AdminPage title="Newsletter and campaigns" intro="Who hears from us, what we send them, and the reminders for baskets left behind.">
      {crumb({ label: 'Promotions' }, { label: 'Newsletter and campaigns' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {campaigns === null ? <Spinner /> : null}
      <Tabs tabs={TABS} active={active} onChange={setActive} />

      {active === 'Campaigns' ? (
        <>
          <Panel title="Write a campaign">
            <div className="grid gap-4 md:grid-cols-4 items-end">
              <Field label="Name"><Input aria-label="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
              <Field label="Subject"><Input aria-label="Subject" value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} /></Field>
              <Field label="Message"><Textarea aria-label="Message" rows={2} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} /></Field>
              <Button onClick={async () => say(
                await post('/marketing/campaigns', form),
                'The campaign is saved.',
              )}
              >
                Save
              </Button>
            </div>
          </Panel>
          <Panel title={`Campaigns (${(campaigns?.campaigns ?? []).length})`}>
            <Field label="Test address"><Input aria-label="Test address" value={testTo} onChange={(e) => setTestTo(e.target.value)} /></Field>
            <Grid
              columns={[
                { header: 'Name', render: (row) => row.name },
                { header: 'Subject', render: (row) => row.subject },
                { header: 'Not before', render: (row) => when(row.dontSendBeforeDateUtc) },
                {
                  header: '',
                  render: (row) => (
                    <div className="flex gap-2">
                      <Button variant="secondary" onClick={async () => say(await post(`/marketing/campaigns/${row.id}/test`, { email: testTo }), 'The test was sent to that address only.')}>Send a test</Button>
                      <Button onClick={async () => say(await post(`/marketing/campaigns/${row.id}/send`), 'The campaign is queued for every matching subscriber.')}>Send</Button>
                    </div>
                  ),
                },
              ]}
              rows={campaigns?.campaigns ?? []}
              empty="No campaign is written."
            />
          </Panel>
        </>
      ) : null}

      {active === 'Subscribers' ? (
        <>
          <Panel title={`Subscribers (${(subscribers?.subscribers ?? []).length})`}>
            <Grid
              columns={[
                { header: 'Address', render: (row) => row.email },
                { header: 'Confirmed', render: (row) => <Badge tone={row.active ? 'success' : 'warning'}>{row.active ? 'yes' : 'waiting'}</Badge> },
                { header: 'Kinds', render: (row) => (row.typeIds ?? []).length },
                { header: 'Signed up', render: (row) => when(row.createdOnUtc) },
              ]}
              rows={subscribers?.subscribers ?? []}
              empty="Nobody has subscribed."
            />
          </Panel>
          <Panel title="Kinds of newsletter">
            <Grid
              columns={[
                { header: 'Name', render: (row) => row.name },
                { header: 'Ticked by default', render: (row) => (row.tickedByDefault ? 'yes' : 'no') },
              ]}
              rows={types?.types ?? []}
              empty="No kinds are set up."
            />
          </Panel>
        </>
      ) : null}

      {active === 'Reminders' ? (
        <Panel title="Baskets left behind">
          <KeyValue
            rows={[
              ['Reminders switched on', reminders?.enabled === true ? 'yes' : 'no'],
              ['Nothing older than', when(reminders?.processingStartDateUtc)],
              ['What sends them', reminders?.native ?? '-'],
            ]}
          />
          <Grid
            columns={[
              { header: 'Reminder', render: (row) => row.systemName },
              { header: 'On', render: (row) => (row.isActive ? 'yes' : 'no') },
              { header: 'Wait', render: (row) => (row.delayBeforeSend === null ? 'not set' : `${row.delayBeforeSend} ${row.delayPeriod ?? ''}`) },
            ]}
            rows={reminders?.templates ?? []}
            empty="No reminder is set up."
          />
          <div className="mt-3 flex gap-2">
            <Button onClick={async () => say(await post('/marketing/reminders', { enabled: true }), 'Reminders are on.')}>Switch on</Button>
            <Button variant="secondary" onClick={async () => say(await post('/marketing/reminders', { enabled: false }), 'Reminders are off.')}>Switch off</Button>
            <Button variant="secondary" onClick={async () => say(await post('/marketing/tasks/abandoned-cart'), 'The reminder run finished.')}>Run now</Button>
          </div>
        </Panel>
      ) : null}
    </AdminPage>
  );
}

/* ========================================= pop-ups =================================== */

export function AdminPopups() {
  const [data, setData] = useState(null);
  const [report, setReport] = useState(null);
  const [form, setForm] = useState({
    name: '', content: '', pageRules: 'every page', frequencyDays: '', hasNewsletterForm: false,
  });
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    get('/marketing/popups', null).then(setData);
    get('/marketing/popups/report', null).then(setReport);
  }, []);
  useEffect(load, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  // a read the permission refuses answers with a denial, not a list: say so rather than break
  const popupsRefused = data?.popups?.denied === true;
  const popups = Array.isArray(data?.popups) ? data.popups : [];
  const reportRows = Array.isArray(report?.rows) ? report.rows : [];

  return (
    <AdminPage title="Pop-ups" intro="Boxes that appear on the shop to point at an offer or ask for a newsletter sign-up.">
      {crumb({ label: 'Promotions' }, { label: 'Pop-ups' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {data === null ? <Spinner /> : null}
      {popupsRefused ? (
        <Alert tone="warning" title="You cannot see the pop-ups">
          This page is for the people who run marketing. Ask for the marketing role if you need it.
        </Alert>
      ) : null}

      <Panel title="Add a pop-up">
        <div className="grid gap-4 md:grid-cols-5 items-end">
          <Field label="Name"><Input aria-label="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="What it says"><Textarea aria-label="What it says" rows={2} value={form.content} onChange={(e) => setForm({ ...form, content: e.target.value })} /></Field>
          <Field label="Where">
            <Select aria-label="Where" value={form.pageRules} onChange={(e) => setForm({ ...form, pageRules: e.target.value })}>
              {(data?.pageRules ?? []).map((r) => <option key={r} value={r}>{r}</option>)}
            </Select>
          </Field>
          <Field label="Show again after (days)" hint="Leave empty to show it every visit."><Input aria-label="Show again after (days)" value={form.frequencyDays} onChange={(e) => setForm({ ...form, frequencyDays: e.target.value })} /></Field>
          <Button onClick={async () => say(
            await post('/marketing/popups', {
              name: form.name,
              content: { 1: form.content },
              pageRules: [form.pageRules],
              frequencyDays: form.frequencyDays === '' ? null : Number(form.frequencyDays),
              hasNewsletterForm: form.hasNewsletterForm,
            }),
            'The pop-up is saved as a draft.',
          )}
          >
            Save
          </Button>
        </div>
      </Panel>

      <Panel title={`Pop-ups (${(data?.popups ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Name', render: (row) => row.name },
            { header: 'Where', render: (row) => (row.pageRules ?? []).join(', ') },
            { header: 'Show again after', render: (row) => (row.frequencyDays === null ? 'every visit' : `${row.frequencyDays} days`) },
            { header: 'Status', render: (row) => <Badge tone={stateTone(row.status)}>{row.status}</Badge> },
            {
              header: '',
              render: (row) => (
                <div className="flex gap-2">
                  {row.status !== 'Active' ? (
                    <Button variant="secondary" onClick={async () => say(await post(`/marketing/popups/${row.id}/state`, { state: 'Active' }), 'It is showing now.')}>Show it</Button>
                  ) : (
                    <Button variant="secondary" onClick={async () => say(await post(`/marketing/popups/${row.id}/state`, { state: 'Inactive' }), 'It is hidden now.')}>Hide it</Button>
                  )}
                </div>
              ),
            },
          ]}
          rows={popups}
          empty="No pop-up is set up."
        />
      </Panel>

      {report ? (
        <Panel title="How the pop-ups did">
          <Grid
            columns={[
              { header: 'Pop-up', render: (row) => row.name },
              { header: 'Shown', render: (row) => row.shown },
              { header: 'Closed', render: (row) => row.closed },
              { header: 'Signed up', render: (row) => row.signedUp },
            ]}
            rows={reportRows}
            empty="Nothing to report."
          />
        </Panel>
      ) : null}
    </AdminPage>
  );
}

/* ================================ content approval and policies ====================== */

export function AdminContentApproval() {
  const [revisions, setRevisions] = useState(null);
  const [policies, setPolicies] = useState(null);
  const [history, setHistory] = useState(null);
  const [reason, setReason] = useState('');
  const [notice, setNotice] = useState(null);
  const TABS = ['Waiting for approval', 'Policy versions'].map((id) => ({ id, label: id }));
  const [active, setActive] = useTabs(TABS, 'Waiting for approval');

  const load = useCallback(() => {
    get('/marketing/content/revisions?state=PendingApproval', null).then(setRevisions);
    get('/marketing/policies', null).then(setPolicies);
    get('/marketing/policies/history', null).then(setHistory);
  }, []);
  useEffect(load, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  return (
    <AdminPage title="Content approval" intro="Changes to pages that wait for a second person, and the history of each policy page.">
      {crumb({ label: 'Content management' }, { label: 'Content approval' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {revisions?.label ? <Alert tone="default">{revisions.label}</Alert> : null}
      {revisions === null ? <Spinner /> : null}
      <Tabs tabs={TABS} active={active} onChange={setActive} />

      {active === 'Waiting for approval' ? (
        <Panel title={`Waiting (${(revisions?.revisions ?? []).length})`}>
          <Field label="Reason to send it back">
            <Input aria-label="Reason to send it back" value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <Grid
            columns={[
              { header: 'What', render: (row) => row.objectType },
              { header: 'Which', render: (row) => (row.payload?.systemName ?? row.payload?.title ?? row.objectId) },
              { header: 'Changed by', render: (row) => row.submittedBy ?? '-' },
              { header: 'When', render: (row) => when(row.createdOnUtc) },
              { header: 'Status', render: (row) => <Badge tone={stateTone(row.state)}>{row.state}</Badge> },
              {
                header: '',
                render: (row) => (
                  <div className="flex gap-2">
                    <Button onClick={async () => say(await post(`/marketing/content/revisions/${row.id}/decide`, { decision: 'approve' }), 'The change is live.')}>Approve</Button>
                    <Button variant="secondary" onClick={async () => say(await post(`/marketing/content/revisions/${row.id}/decide`, { decision: 'reject', reason }), 'It was sent back with your reason.')}>Send back</Button>
                  </div>
                ),
              },
            ]}
            rows={revisions?.revisions ?? []}
            empty="Nothing is waiting."
          />
        </Panel>
      ) : null}

      {active === 'Policy versions' ? (
        <>
          <Panel title="Pages under version control">
            <KeyValue rows={[['Policy pages', (policies?.policyTopics ?? []).join(', ') || 'none set']]} />
          </Panel>
          <Panel title="Every version">
            <Grid
              columns={[
                { header: 'Policy', render: (row) => row.policySystemName },
                { header: 'Version', render: (row) => row.versionNo },
                { header: 'In force from', render: (row) => when(row.effectiveFromUtc) },
                { header: 'Approved by', render: (row) => row.approvedBy ?? '-' },
                { header: 'Must be accepted again', render: (row) => (row.reacceptanceRequired ? 'yes' : 'no') },
                { header: 'Status', render: (row) => <Badge tone={stateTone(row.state ?? row.status)}>{row.state ?? row.status}</Badge> },
              ]}
              rows={history?.versions ?? []}
              empty="No version has been approved."
            />
          </Panel>
        </>
      ) : null}
    </AdminPage>
  );
}

/* ====================================== SEO and tags ================================= */

export function AdminSeo() {
  const [seo, setSeo] = useState(null);
  const [sitemap, setSitemap] = useState(null);
  const [tags, setTags] = useState(null);
  const [social, setSocial] = useState(null);
  const [head, setHead] = useState('');
  const [notice, setNotice] = useState(null);
  const TABS = ['Search engines', 'Sitemap', 'Measurement tags', 'Social'].map((id) => ({ id, label: id }));
  const [active, setActive] = useTabs(TABS, 'Search engines');

  const load = useCallback(() => {
    get('/marketing/seo/settings', null).then(setSeo);
    get('/marketing/seo/sitemap', null).then(setSitemap);
    get('/marketing/tags/widgets', null).then(setTags);
    get('/marketing/social', null).then(setSocial);
  }, []);
  useEffect(load, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  return (
    <AdminPage title="Search engines and tags" intro="How search engines and social media see the shop, and which measurement tools are connected.">
      {crumb({ label: 'Configuration' }, { label: 'Search engines and tags' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {seo === null ? <Spinner /> : null}
      <Tabs tabs={TABS} active={active} onChange={setActive} />

      {active === 'Search engines' ? (
        <Panel title="Page titles and addresses">
          <KeyValue
            rows={[
              ['Title separator', seo?.settings?.pagetitleseparator ?? 'not set'],
              ['Write a description when a product has none', seo?.settings?.generateproductmetadescription === true ? 'yes' : 'no'],
              ['One address per page (canonical)', seo?.settings?.canonicalurlsenabled === true ? 'yes' : 'no'],
              ['www or not', seo?.settings?.wwwrequirement ?? 'not set'],
              ['Structured product data', seo?.settings?.microdataenabled === true ? 'yes' : 'no'],
              ['Open Graph tags', seo?.settings?.opengraphmetatags === true ? 'yes' : 'no'],
              ['Twitter tags', seo?.settings?.twittermetatags === true ? 'yes' : 'no'],
            ]}
          />
        </Panel>
      ) : null}

      {active === 'Sitemap' ? (
        <Panel title="The sitemap search engines read">
          <KeyValue
            rows={[
              ['Served', sitemap?.served === true ? 'yes' : 'no'],
              ['Kinds of page included', (sitemap?.includedEntityTypes ?? []).join(', ') || '-'],
              ['Addresses listed', (sitemap?.urls ?? []).length],
            ]}
          />
          <Panel title="robots.txt" className="mt-3">
            <pre className="text-[12px] whitespace-pre-wrap">{sitemap?.robotsTxt ?? '-'}</pre>
          </Panel>
        </Panel>
      ) : null}

      {active === 'Measurement tags' ? (
        <>
          <Panel title="Tag tools">
            <Grid
              columns={[
                { header: 'Tool', render: (row) => row.systemName },
                { header: 'Switched on', render: (row) => (row.active ? 'yes' : 'no') },
                { header: 'Cookie group', render: (row) => row.cookieCategory ?? 'not set' },
                { header: 'Rendered', render: (row) => <Badge tone={row.rendered ? 'success' : 'warning'}>{row.rendered ? 'yes' : 'waits for consent'}</Badge> },
              ]}
              rows={tags?.widgets ?? []}
              empty="No tag tool is connected."
            />
            {(tags?.unmappedNonNecessary ?? []).length ? (
              <Alert tone="warning">
                {`${tags.unmappedNonNecessary.join(', ')} is switched on but has no cookie group, which is not allowed before go-live.`}
              </Alert>
            ) : null}
          </Panel>
          <Panel title="A tag in the page head">
            <p className="text-[12.5px] text-nop-muted mb-2">
              A tag put here is on every page whatever the visitor chose about cookies, so only a
              tag that needs no consent belongs here.
            </p>
            <div className="grid gap-4 md:grid-cols-3 items-end">
              <Field label="Tag"><Input aria-label="Tag" value={head} onChange={(e) => setHead(e.target.value)} /></Field>
              <Button onClick={async () => say(await post('/marketing/tags/custom-head', { tag: head }), 'The tag is in the page head.')}>Save</Button>
            </div>
          </Panel>
        </>
      ) : null}

      {active === 'Social' ? (
        <Panel title="Sharing and our pages">
          <KeyValue
            rows={[
              ['Share buttons on a product page', social?.shareButtonsShown === true ? 'yes' : 'no'],
              ...Object.entries(social?.footerLinks ?? {}).map(([k, v]) => [k.replace('link', ''), v]),
            ]}
          />
        </Panel>
      ) : null}
    </AdminPage>
  );
}

/* ======================================== segments =================================== */

export function AdminSegments() {
  const [rules, setRules] = useState(null);
  const [members, setMembers] = useState(null);
  const [form, setForm] = useState({ name: '', field: '', value: '', targetRoleSystemName: '' });
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    get('/marketing/segments', null).then(setRules);
  }, []);
  useEffect(load, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  return (
    <AdminPage title="Customer groups" intro="Rules that put customers into a group, so a campaign or a discount can be aimed at them.">
      {crumb({ label: 'Customers' }, { label: 'Customer groups' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {rules === null ? <Spinner /> : null}

      <Panel title="Add a rule">
        <div className="grid gap-4 md:grid-cols-5 items-end">
          <Field label="Name"><Input aria-label="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Field" hint="For example gender, or a customer detail."><Input aria-label="Field" value={form.field} onChange={(e) => setForm({ ...form, field: e.target.value })} /></Field>
          <Field label="Value"><Input aria-label="Value" value={form.value} onChange={(e) => setForm({ ...form, value: e.target.value })} /></Field>
          <Field label="Group name"><Input aria-label="Group name" value={form.targetRoleSystemName} onChange={(e) => setForm({ ...form, targetRoleSystemName: e.target.value })} /></Field>
          <Button onClick={async () => say(
            await post('/marketing/segments', {
              name: form.name,
              conditions: { [form.field]: form.value },
              targetRoleSystemName: form.targetRoleSystemName,
            }),
            'The rule is saved.',
          )}
          >
            Save
          </Button>
        </div>
      </Panel>

      {rules?.rules?.denied === true ? (
        <Alert tone="warning" title="You cannot see the customer groups">
          This page is for the people who run marketing. Ask for the marketing role if you need it.
        </Alert>
      ) : null}
      <Panel title={`Rules (${(Array.isArray(rules?.rules) ? rules.rules : []).length})`}>
        <Grid
          columns={[
            { header: 'Name', render: (row) => row.name },
            { header: 'Rule', render: (row) => Object.entries(row.conditions ?? {}).map(([k, v]) => `${k} = ${v}`).join(' and ') },
            { header: 'Group', render: (row) => row.targetRoleSystemName },
            { header: 'Last run', render: (row) => when(row.lastRunUtc) },
            {
              header: '',
              render: (row) => (
                <div className="flex gap-2">
                  <Button variant="secondary" onClick={async () => say(await post('/marketing/tasks/segment', { ruleId: row.id }), 'The group was brought up to date.')}>Run</Button>
                  <Button variant="secondary" onClick={async () => setMembers(await get(`/marketing/segments/members?role=${encodeURIComponent(row.targetRoleSystemName)}`, null))}>Who is in it</Button>
                </div>
              ),
            },
          ]}
          rows={Array.isArray(rules?.rules) ? rules.rules : []}
          empty="No rule is set up."
        />
      </Panel>

      {members ? (
        <Panel title={`In ${members.role}`}>
          <KeyValue
            rows={[
              ['Customers', (members.members ?? []).length],
              ['Can be used by', (members.usableBy ?? []).join('; ')],
            ]}
          />
        </Panel>
      ) : null}
    </AdminPage>
  );
}

/* ================================ affiliates and referrals =========================== */

export function AdminReferrals() {
  const [affiliates, setAffiliates] = useState(null);
  const [referrals, setReferrals] = useState(null);
  const [commissions, setCommissions] = useState(null);
  const [report, setReport] = useState(null);
  const [form, setForm] = useState({ friendlyUrlName: '', email: '' });
  const [rule, setRule] = useState({ percentage: '', holdDays: '' });
  const [paymentReference, setPaymentReference] = useState('');
  const [notice, setNotice] = useState(null);
  const TABS = ['Partners', 'Referrals', 'Commissions'].map((id) => ({ id, label: id }));
  const [active, setActive] = useTabs(TABS, 'Partners');

  const load = useCallback(() => {
    get('/marketing/affiliates', null).then(setAffiliates);
    get('/marketing/referrals', null).then(setReferrals);
    get('/marketing/commissions', null).then(setCommissions);
    get('/marketing/referrals/report', null).then(setReport);
  }, []);
  useEffect(load, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  return (
    <AdminPage title="Partners and referrals" intro="Partners who send us customers, customers who recommend us, and what each is owed.">
      {crumb({ label: 'Promotions' }, { label: 'Partners and referrals' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {affiliates === null ? <Spinner /> : null}
      <Tabs tabs={TABS} active={active} onChange={setActive} />

      {active === 'Partners' ? (
        <>
          <Panel title="Add a partner">
            <div className="grid gap-4 md:grid-cols-4 items-end">
              <Field label="Link name"><Input aria-label="Link name" value={form.friendlyUrlName} onChange={(e) => setForm({ ...form, friendlyUrlName: e.target.value })} /></Field>
              <Field label="Their address"><Input aria-label="Their address" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
              <Button onClick={async () => say(
                await post('/marketing/affiliates', { ...form, active: true }),
                'The partner can share the link now.',
              )}
              >
                Save
              </Button>
            </div>
          </Panel>
          <Panel title="What each partner earns">
            <div className="grid gap-4 md:grid-cols-4 items-end">
              <Field label="Share of the order (%)"><Input aria-label="Share of the order (%)" value={rule.percentage} onChange={(e) => setRule({ ...rule, percentage: e.target.value })} /></Field>
              <Field label="Wait before paying (days)"><Input aria-label="Wait before paying (days)" value={rule.holdDays} onChange={(e) => setRule({ ...rule, holdDays: e.target.value })} /></Field>
              <Button onClick={async () => say(
                await post('/marketing/commission-rules', {
                  percentage: Number(rule.percentage),
                  holdDays: rule.holdDays === '' ? null : Number(rule.holdDays),
                }),
                'The rule is saved.',
              )}
              >
                Save
              </Button>
            </div>
          </Panel>
          <Panel title={`Partners (${(affiliates?.affiliates ?? []).length})`}>
            <Grid
              columns={[
                { header: 'Link name', render: (row) => row.friendlyUrlName },
                { header: 'Address', render: (row) => row.email ?? '-' },
                { header: 'Active', render: (row) => <Badge tone={row.active ? 'success' : 'warning'}>{row.active ? 'yes' : 'no'}</Badge> },
              ]}
              rows={affiliates?.affiliates ?? []}
              empty="No partner is registered."
            />
          </Panel>
        </>
      ) : null}

      {active === 'Referrals' ? (
        <Panel title={`Customers who recommended us (${(referrals?.referrals ?? []).length})`}>
          <Grid
            columns={[
              { header: 'Who recommended', render: (row) => row.referrerId },
              { header: 'Who joined', render: (row) => row.referredCustomerId },
              { header: 'Status', render: (row) => <Badge tone={stateTone(row.status)}>{row.status}</Badge> },
              { header: 'Points given', render: (row) => row.pointsAwarded ?? 0 },
              { header: 'Why not', render: (row) => row.voidReason ?? '-' },
            ]}
            rows={referrals?.referrals ?? []}
            empty="Nobody has recommended us yet."
          />
        </Panel>
      ) : null}

      {active === 'Commissions' ? (
        <>
          <Panel title={`What partners are owed (${(commissions?.commissions ?? []).length})`}>
            <Field label="Payment reference">
              <Input aria-label="Payment reference" value={paymentReference} onChange={(e) => setPaymentReference(e.target.value)} />
            </Field>
            <Grid
              columns={[
                { header: 'Partner', render: (row) => row.affiliateId },
                { header: 'Order', render: (row) => row.orderId },
                { header: 'Amount', render: (row) => row.amount },
                { header: 'Status', render: (row) => <Badge tone={stateTone(row.status)}>{row.status}</Badge> },
                { header: 'Reference', render: (row) => row.paymentReference ?? '-' },
                {
                  header: '',
                  render: (row) => (row.status === 'Payable' ? (
                    <Button onClick={async () => say(await post(`/marketing/commissions/${row.id}/pay`, { paymentReference }), 'It is marked paid.')}>Mark paid</Button>
                  ) : null),
                },
              ]}
              rows={commissions?.commissions ?? []}
              empty="Nothing is owed."
            />
            <div className="mt-3">
              <Button variant="secondary" onClick={async () => say(await post('/marketing/tasks/commission-hold'), 'The waiting periods were checked.')}>Check waiting periods</Button>
            </div>
          </Panel>
          {report ? (
            <Panel title="Partners and referrals at a glance">
              <Grid
                columns={[
                  { header: 'Partner', render: (row) => row.friendlyUrlName },
                  { header: 'Commissions', render: (row) => row.commissions },
                  { header: 'Owed', render: (row) => row.payable },
                ]}
                rows={report.affiliates ?? []}
                empty="Nothing to report."
              />
              <KeyValue
                rows={Object.entries(report.referrals ?? {}).map(([k, v]) => [k, v])}
              />
            </Panel>
          ) : null}
        </>
      ) : null}
    </AdminPage>
  );
}
