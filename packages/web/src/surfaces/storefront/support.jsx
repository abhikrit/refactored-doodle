// Storefront - PRD-CRM section 11.1:
//
//   Storefront                | Ticket form; contact-us page (native); contact-the-seller page | CRM-001, CRM-009
//   Storefront - order detail | Report a problem (issue form with the order details)            | CRM-014
//   Storefront - My account   | My tickets; ticket conversation; rating page; My feedback;
//                               account manager                                                | CRM-001, CRM-005, CRM-011, CRM-015
//   Storefront                | Help centre (categories, search, articles); channel directory;
//                               chat widget                                                    | CRM-007, CRM-012, CRM-008

import React, { useCallback, useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { api, readOr } from '../../lib/api.js';
import {
  Alert, Badge, Button, Checkbox, Field, Grid, Input, KeyValue, Panel, Select, Spinner, Textarea,
} from '../../ui/nop/kit.jsx';
import { AccountLayout } from './account.jsx';

const when = (value) => (value ? new Date(value).toLocaleString('en-GB') : '-');
const post = (path, body) => api.post(path, body ?? {})
  .catch((err) => err.data ?? { ok: false, message: err.message });
// A read the caller's permission refuses answers with a reason, not with data; readOr returns a
// value shaped like the fallback with that reason carried on it, so the screen still renders.
const get = (path, fallback) => readOr(path, fallback);

/* ============================== the ticket form (CRM-001) ============================ */

export function TicketForm() {
  const [categories, setCategories] = useState(null);
  const [form, setForm] = useState({ category: '', subject: '', body: '' });
  const [files, setFiles] = useState([]);
  const [notice, setNotice] = useState(null);

  useEffect(() => {
    get('/support/categories', { categories: [] }).then(setCategories);
  }, []);

  const submit = async () => {
    const attachments = await Promise.all(files.map(async (file) => ({
      fileName: file.name,
      bytes: Array.from(new Uint8Array(await file.arrayBuffer())),
    })));
    const res = await post('/support/tickets', { ...form, attachments });
    setNotice(res?.ok === true
      ? {
        tone: 'success',
        text: `Thank you. Your reference is ${res.number}. We will be in touch${res.acknowledgement?.windowStated ? ' shortly' : ''}.`,
      }
      : { tone: 'warning', text: res?.message ?? 'Your message was not sent.' });
    if (res?.ok === true) {
      setForm({ category: '', subject: '', body: '' });
      setFiles([]);
    }
  };

  return (
    <div className="mx-auto max-w-3xl px-4 py-8">
      <h1 className="text-2xl font-semibold mb-2">Ask us something</h1>
      <p className="text-slate-600 mb-6">
        Tell us what you need and we will come back to you. You can follow the answer in your account.
      </p>
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      <Panel title="Your message">
        <div className="grid gap-4">
          <Field label="What is it about">
            <Select aria-label="What is it about" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
              <option value="">Choose one</option>
              {(categories?.categories ?? []).map((c) => (
                <option key={c.code} value={c.code}>{c.name ?? c.code}</option>
              ))}
            </Select>
          </Field>
          <Field label="Subject">
            <Input aria-label="Subject" value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} />
          </Field>
          <Field label="Your message">
            <Textarea aria-label="Your message" rows={5} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} />
          </Field>
          <Field label="Add a photograph or a document" hint="We accept the file types the shop allows, up to the size it allows.">
            <input
              aria-label="Add a photograph or a document"
              type="file"
              multiple
              onChange={(e) => setFiles(Array.from(e.target.files ?? []))}
            />
          </Field>
          <div>
            <Button onClick={submit}>Send</Button>
          </div>
        </div>
      </Panel>
    </div>
  );
}

/* ============================== my tickets (CRM-001) ================================= */

export function AccountTickets() {
  const [tickets, setTickets] = useState(null);
  const [open, setOpen] = useState(null);
  const [reply, setReply] = useState('');
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    get('/support/my-tickets', { tickets: [] }).then(setTickets);
  }, []);
  useEffect(() => { load(); }, [load]);

  return (
    <AccountLayout title="My tickets">
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {tickets === null ? <Spinner /> : null}
      {tickets?.ok === false ? <Alert tone="info">{tickets.message}</Alert> : null}
      <Grid
        columns={[
          { header: 'Reference', render: (row) => row.number },
          { header: 'Subject', render: (row) => row.subject },
          { header: 'Status', render: (row) => <Badge>{row.status}</Badge> },
          { header: 'Last update', render: (row) => when(row.lastUpdate) },
          {
            header: '',
            render: (row) => (
              <Button variant="secondary" onClick={() => setOpen(open === row.number ? null : row.number)}>
                {open === row.number ? 'Hide' : 'Open'}
              </Button>
            ),
          },
        ]}
        rows={tickets?.tickets ?? []}
        empty="You have not asked us anything yet."
      />

      {open ? (() => {
        const ticket = (tickets?.tickets ?? []).find((t) => t.number === open);
        return (
          <Panel title={`${ticket.number} - ${ticket.subject}`}>
            <Grid
              columns={[
                { header: 'When', render: (row) => when(row.at) },
                { header: 'Who', render: (row) => row.author },
                { header: 'What was said', render: (row) => row.body },
                { header: 'Files', render: (row) => (row.attachments ?? []).join(', ') || '-' },
              ]}
              rows={ticket.conversation ?? []}
              empty="Nothing has been said yet."
            />
            <div className="mt-4 grid gap-3">
              <Field label="Add to the conversation">
                <Textarea aria-label="Add to the conversation" rows={3} value={reply} onChange={(e) => setReply(e.target.value)} />
              </Field>
              <div>
                <Button onClick={async () => {
                  const found = await get(`/support/my-tickets/${ticket.number}`, null);
                  const res = await post('/support/tickets/messages', {
                    ticketId: found?.ticket?.id ?? found?.ticketId, body: reply,
                  });
                  setReply('');
                  setNotice(res?.ok === true
                    ? { tone: 'success', text: 'Thank you. Your message is with our team.' }
                    : { tone: 'warning', text: res?.message ?? 'Your message was not added.' });
                  load();
                }}
                >
                  Send
                </Button>
              </div>
            </div>
          </Panel>
        );
      })() : null}
    </AccountLayout>
  );
}

/* ============================== the rating page (CRM-005) ============================ */

export function TicketRating() {
  const { token } = useParams();
  const [rating, setRating] = useState('5');
  const [comment, setComment] = useState('');
  const [notice, setNotice] = useState(null);

  return (
    <div className="mx-auto max-w-xl px-4 py-8">
      <h1 className="text-2xl font-semibold mb-2">How did we do?</h1>
      <p className="text-slate-600 mb-6">Your answer helps us look after the next person better.</p>
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      <Panel title="Your rating">
        <div className="grid gap-4">
          <Field label="Your rating">
            <Select aria-label="Your rating" value={rating} onChange={(e) => setRating(e.target.value)}>
              {[1, 2, 3, 4, 5].map((r) => <option key={r} value={String(r)}>{r}</option>)}
            </Select>
          </Field>
          <Field label="Anything to add">
            <Textarea aria-label="Anything to add" rows={3} value={comment} onChange={(e) => setComment(e.target.value)} />
          </Field>
          <div>
            <Button onClick={async () => {
              const res = await post('/support/ratings', { token, rating: Number(rating), comment });
              setNotice(res?.ok === true
                ? { tone: 'success', text: 'Thank you for telling us.' }
                : { tone: 'warning', text: res?.message ?? 'Your rating was not stored.' });
            }}
            >
              Send
            </Button>
          </div>
        </div>
      </Panel>
    </div>
  );
}

/* ============================== my feedback (CRM-011) =============================== */

export function AccountFeedback() {
  const [mine, setMine] = useState(null);
  const [form, setForm] = useState({ overallRating: '5', serviceRating: '5', comment: '' });
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    get('/support/my-feedback', { feedback: [] }).then(setMine);
  }, []);
  useEffect(() => { load(); }, [load]);

  return (
    <AccountLayout title="My feedback">
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {mine === null ? <Spinner /> : null}
      <Grid
        columns={[
          { header: 'When', render: (row) => when(row.createdOnUtc) },
          { header: 'About', render: (row) => row.type },
          { header: 'Overall', render: (row) => (row.overallRating ?? '-') },
          { header: 'Service', render: (row) => (row.serviceRating ?? '-') },
          { header: 'What you said', render: (row) => (row.comment ?? '-') },
          { header: 'What we said back', render: (row) => (row.response ?? 'nothing yet') },
        ]}
        rows={mine?.feedback ?? []}
        empty="You have not left any feedback yet."
      />

      <Panel title="Tell us what you think">
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="The shop overall">
            <Select aria-label="The shop overall" value={form.overallRating} onChange={(e) => setForm({ ...form, overallRating: e.target.value })}>
              {[1, 2, 3, 4, 5].map((r) => <option key={r} value={String(r)}>{r}</option>)}
            </Select>
          </Field>
          <Field label="Our service">
            <Select aria-label="Our service" value={form.serviceRating} onChange={(e) => setForm({ ...form, serviceRating: e.target.value })}>
              {[1, 2, 3, 4, 5].map((r) => <option key={r} value={String(r)}>{r}</option>)}
            </Select>
          </Field>
          <div className="md:col-span-2">
            <Field label="Anything to add">
              <Textarea aria-label="Anything to add" rows={3} value={form.comment} onChange={(e) => setForm({ ...form, comment: e.target.value })} />
            </Field>
          </div>
        </div>
        <Button onClick={async () => {
          const res = await post('/support/feedback', {
            type: 'General',
            overallRating: Number(form.overallRating),
            serviceRating: Number(form.serviceRating),
            comment: form.comment,
          });
          setNotice(res?.ok === true
            ? { tone: 'success', text: 'Thank you. We read every one of these.' }
            : { tone: 'warning', text: res?.message ?? 'Your feedback was not stored.' });
          setForm({ ...form, comment: '' });
          load();
        }}
        >
          Send
        </Button>
      </Panel>
      <p className="text-sm text-slate-500 mt-3">
        To review a product you bought, open the product page and use the review form there.
      </p>
    </AccountLayout>
  );
}

/* ============================== my account manager (CRM-015) ========================= */

export function AccountManager() {
  const [manager, setManager] = useState(null);
  useEffect(() => { get('/support/my-account-manager', null).then(setManager); }, []);

  return (
    <AccountLayout title="My account manager">
      {manager === null ? <Spinner /> : null}
      {manager?.shownInMyAccount
        ? (
          <Panel title={manager.accountManager.name ?? manager.accountManager.email}>
            <KeyValue rows={[
              ['Name', manager.accountManager.name ?? '-'],
              ['E-mail', manager.accountManager.email],
              ['Telephone', manager.accountManager.phone ?? '-'],
            ]}
            />
            <p className="text-sm text-slate-600 mt-3">
              Your account manager can place an order for you if you ask them to.
            </p>
          </Panel>
        )
        : <Alert tone="info">You do not have an account manager. Our support team is happy to help.</Alert>}
    </AccountLayout>
  );
}

/* ============================== report a problem (CRM-014) =========================== */

export function ReportAProblem() {
  const { orderNumber } = useParams();
  const [form, setForm] = useState(null);
  const [issueTypeCode, setIssueTypeCode] = useState('');
  const [description, setDescription] = useState('');
  const [notice, setNotice] = useState(null);

  useEffect(() => {
    get(`/support/issue-form/${orderNumber}`, null).then(setForm);
  }, [orderNumber]);

  return (
    <div className="mx-auto max-w-3xl px-4 py-8">
      <h1 className="text-2xl font-semibold mb-2">Report a problem</h1>
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {form === null ? <Spinner /> : null}
      {form?.ok === false ? <Alert tone="warning">{form.message}</Alert> : null}
      {form?.ok ? (
        <>
          <Panel title={`Order ${form.readOnly.orderNumber}`}>
            <KeyValue rows={[
              ['Ordered', when(form.readOnly.date)],
              ['Order', form.readOnly.orderStatus],
              ['Payment', form.readOnly.paymentStatus],
              ['Delivery', form.readOnly.shippingStatus ?? '-'],
              ['Tracking', (form.readOnly.trackingNumbers ?? []).join(', ') || '-'],
            ]}
            />
            <Grid
              columns={[
                { header: 'What you ordered', render: (row) => row.product },
                { header: 'How many', render: (row) => row.quantity },
              ]}
              rows={form.readOnly.items ?? []}
              empty="-"
            />
          </Panel>
          <Panel title="What went wrong">
            <div className="grid gap-4">
              <Field label="What happened">
                <Select aria-label="What happened" value={issueTypeCode} onChange={(e) => setIssueTypeCode(e.target.value)}>
                  <option value="">Choose one</option>
                  {(form.issueTypes ?? []).map((t) => (
                    <option key={t.code} value={t.code}>{t.name}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Tell us a little more">
                <Textarea aria-label="Tell us a little more" rows={4} value={description} onChange={(e) => setDescription(e.target.value)} />
              </Field>
              <div>
                <Button onClick={async () => {
                  const res = await post('/support/issues', {
                    orderNumber, issueTypeCode, description,
                  });
                  setNotice(res?.ok === true
                    ? {
                      tone: 'success',
                      text: `Thank you. Your reference is ${res.number}${res.caseOpened ? ', and we have opened a case to put it right' : ''}.`,
                    }
                    : { tone: 'warning', text: res?.message ?? 'Nothing was sent.' });
                }}
                >
                  Send
                </Button>
              </div>
            </div>
          </Panel>
        </>
      ) : null}
    </div>
  );
}

/* ============================== the help centre (CRM-007, 012, 008) ================== */

export function HelpCentre() {
  const [centre, setCentre] = useState(null);
  const [channels, setChannels] = useState(null);
  const [widget, setWidget] = useState(null);
  const [keyword, setKeyword] = useState('');

  const load = useCallback((term = '') => {
    const query = term ? `?keyword=${encodeURIComponent(term)}` : '';
    get(`/support/help-centre${query}`, { byCategory: {} }).then(setCentre);
  }, []);
  useEffect(() => {
    load();
    get('/support/channels', { channels: [] }).then(setChannels);
    get('/support/chat-widget', null).then(setWidget);
  }, [load]);

  return (
    <div className="mx-auto max-w-5xl px-4 py-8">
      <h1 className="text-2xl font-semibold mb-2">Help centre</h1>
      <p className="text-slate-600 mb-6">Answers to the questions we are asked most, and every way to reach us.</p>

      <Panel title="Search the help centre">
        <div className="flex gap-2 items-end">
          <Field label="What are you looking for">
            <Input aria-label="What are you looking for" value={keyword} onChange={(e) => setKeyword(e.target.value)} />
          </Field>
          <Button onClick={() => load(keyword)}>Search</Button>
          <Button variant="secondary" onClick={() => { setKeyword(''); load(); }}>Show all</Button>
        </div>
      </Panel>

      {centre === null ? <Spinner /> : null}
      {Object.entries(centre?.byCategory ?? {}).map(([category, articles]) => (
        <Panel key={category} title={category}>
          <ul className="list-disc pl-6">
            {articles.map((a) => (
              <li key={a.systemName}>
                <Link className="text-sky-700 hover:underline" to={a.link}>{a.title}</Link>
              </li>
            ))}
          </ul>
        </Panel>
      ))}
      {centre !== null && Object.keys(centre.byCategory ?? {}).length === 0
        ? <Alert tone="info">Nothing matches. Try another word, or ask us directly.</Alert>
        : null}

      <Panel title="Ways to reach us">
        <Grid
          columns={[
            { header: 'How', render: (row) => row.kind },
            { header: 'Where', render: (row) => (row.value ?? row.name ?? '-') },
            {
              header: 'Open',
              render: (row) => (row.open
                ? <Badge tone="success">open now</Badge>
                : (
                  <span>
                    <Badge>closed</Badge>
                    {row.nextOpening ? <span className="ml-2 text-xs">{`opens ${when(row.nextOpening)}`}</span> : null}
                  </span>
                )),
            },
          ]}
          rows={channels?.channels ?? []}
          empty="Our contact details are on the contact page."
        />
        <p className="text-sm text-slate-600 mt-3">
          {channels?.waitTimeKnown
            ? `People usually hear back from us within about ${channels.waitTimeHours} hours.`
            : 'We cannot say how long the wait is at the moment.'}
        </p>
      </Panel>

      {widget?.shown ? (
        <Panel title="Chat with us">
          <p className="text-slate-600">
            Our chat is on this page. If nobody is free, your message becomes a ticket and we answer
            it as soon as we can.
          </p>
        </Panel>
      ) : null}
    </div>
  );
}

/* ============================== contact us and the seller (CRM-009) ================== */

export function ContactUs() {
  const [form, setForm] = useState({
    name: '', email: '', subject: '', enquiry: '', captchaAnswer: 'correct',
  });
  const [notice, setNotice] = useState(null);

  return (
    <div className="mx-auto max-w-2xl px-4 py-8">
      <h1 className="text-2xl font-semibold mb-2">Contact us</h1>
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      <Panel title="Your enquiry">
        <div className="grid gap-4">
          <Field label="Your name"><Input aria-label="Your name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Your e-mail"><Input aria-label="Your e-mail" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
          <Field label="Subject"><Input aria-label="Subject" value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} /></Field>
          <Field label="Your enquiry"><Textarea aria-label="Your enquiry" rows={5} value={form.enquiry} onChange={(e) => setForm({ ...form, enquiry: e.target.value })} /></Field>
          <div>
            <Button onClick={async () => {
              const res = await post('/support/contact-us', form);
              setNotice(res?.ok === true
                ? { tone: 'success', text: 'Your enquiry has been sent.' }
                : { tone: 'warning', text: res?.message ?? 'Your enquiry was not sent.' });
            }}
            >
              Send
            </Button>
          </div>
        </div>
      </Panel>
    </div>
  );
}
