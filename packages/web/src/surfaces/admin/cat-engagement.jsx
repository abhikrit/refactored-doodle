// nopCommerce administration - batch I of PRD-CAT section 11.1:
//
//   Questions and answers moderation              CAT-018   New
//   Compliance status and certificates list       CAT-019   New
//   Product reviews                               CAT-029   Native (Catalog > Product reviews)
//   Promoted placements and placement types       CAT-033   New
//   Feed targets and runs                         CAT-035   New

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
const day = (value) => (value ? String(value).slice(0, 10) : '-');

const stateTone = {
  Submitted: 'warning', Published: 'success', Rejected: 'danger',
  Pending: 'default', Validated: 'success', Flagged: 'warning', Escalated: 'warning', Barred: 'danger',
  Requested: 'warning', Approved: 'info', Active: 'success', Ended: 'default', Suspended: 'danger',
  Valid: 'success', ExpiringSoon: 'warning', Expired: 'danger',
  Completed: 'success', Failed: 'danger',
};

function useProductPicker() {
  const [search, setSearch] = useState('');
  const [products, setProducts] = useState([]);
  useEffect(() => {
    const timer = setTimeout(() => {
      api.get(`/catalogue/products/all${search ? `?q=${encodeURIComponent(search)}` : ''}`)
        .then((d) => setProducts(d.products ?? []))
        .catch(() => setProducts([]));
    }, 250);
    return () => clearTimeout(timer);
  }, [search]);
  return { search, setSearch, products };
}

/* ====================================================== CAT-018 the questions === */

export function AdminQuestions() {
  const [queue, setQueue] = useState(null);
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    api.get('/catalogue/questions/submitted')
      .then(setQueue)
      .catch((err) => setQueue({ denied: err.status === 403, message: err.message }));
  }, []);
  useEffect(load, [load]);

  const decide = async (kind, id, decision) => {
    const res = await api.post('/catalogue/questions/moderate', { kind, id, decision })
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? {
        tone: decision === 'approve' ? 'success' : 'info',
        text: decision === 'approve'
          ? `The ${kind} is published under the product.${res.sellerTold ? ' The seller has been told it is waiting for an answer.' : ''}`
          : `The ${kind} stays hidden.${res.authorTold ? ' The person who wrote it has been told.' : ''}`,
      }
      : { tone: 'warning', text: res.message ?? 'Nothing was changed.' });
    load();
  };

  return (
    <AdminPage title="Questions and answers">
      {crumb({ label: 'Questions and answers' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {queue === null ? <Spinner /> : null}
      {queue?.denied === true ? (
        <Alert tone="warning">
          This page is for the people who moderate questions and answers.
        </Alert>
      ) : null}
      {queue?.questions ? (
        <>
          <Panel title={`Questions waiting (${queue.questions.length})`}>
            <Grid
              columns={[
                { header: 'Question', render: (row) => row.text },
                { header: 'Product', render: (row) => <Link className="text-sky-700 hover:underline" to={`/admin/catalog/products/${row.productId}`}>{`#${row.productId}`}</Link> },
                { header: 'Asked by', render: (row) => row.customerEmail ?? '-' },
                { header: 'Asked', render: (row) => when(row.createdOnUtc) },
                {
                  header: '',
                  render: (row) => (
                    <div className="flex gap-2">
                      <Button onClick={() => decide('question', row.id, 'approve')}>Approve</Button>
                      <Button variant="secondary" onClick={() => decide('question', row.id, 'reject')}>Reject</Button>
                    </div>
                  ),
                },
              ]}
              rows={queue.questions}
              empty="No question is waiting."
            />
          </Panel>
          <Panel title={`Answers waiting (${queue.answers.length})`}>
            <Grid
              columns={[
                { header: 'Answer', render: (row) => row.text },
                { header: 'Product', render: (row) => `#${row.productId}` },
                { header: 'Written by', render: (row) => row.answeredBy ?? '-' },
                { header: 'Written', render: (row) => when(row.createdOnUtc) },
                {
                  header: '',
                  render: (row) => (
                    <div className="flex gap-2">
                      <Button onClick={() => decide('answer', row.id, 'approve')}>Approve</Button>
                      <Button variant="secondary" onClick={() => decide('answer', row.id, 'reject')}>Reject</Button>
                    </div>
                  ),
                },
              ]}
              rows={queue.answers}
              empty="No answer is waiting."
            />
          </Panel>
          <Citation>
            A question or an answer is shown under the product only once it is approved here. An
            approved answer tells the person who asked, where they left an address.
          </Citation>
        </>
      ) : null}
    </AdminPage>
  );
}

/* ================================================== CAT-019 the certificates === */

export function AdminCompliance() {
  const { search, setSearch, products } = useProductPicker();
  const [productId, setProductId] = useState('');
  const [detail, setDetail] = useState(null);
  const [categories, setCategories] = useState([]);
  const [field, setField] = useState({ categoryId: '', name: '', isRequired: true });
  const [values, setValues] = useState({});
  const [certificate, setCertificate] = useState({
    type: '', number: '', issuer: '', validFromUtc: '', validToUtc: '', fileName: '',
  });
  const [status, setStatus] = useState({ status: 'Validated', reason: '' });
  const [notice, setNotice] = useState(null);
  const [task, setTask] = useState(null);

  const load = useCallback(() => {
    if (!productId) { setDetail(null); return; }
    api.get(`/catalogue/products/${productId}/certificates`)
      .then(setDetail)
      .catch((err) => setDetail({ message: err.message }));
    api.get(`/catalogue/products/${productId}/regulatory`)
      .then((d) => { setValues(Object.fromEntries((d.values ?? []).map((v) => [v.name, v.value]))); })
      .catch(() => setValues({}));
  }, [productId]);
  useEffect(load, [load]);
  useEffect(() => {
    api.get('/catalogue/categories').then((d) => setCategories(d.categories ?? [])).catch(() => setCategories([]));
  }, []);

  const saveField = async () => {
    const res = await api.post('/catalogue/regulatory-fields', field)
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: 'Saved. A listing in that category now has to carry it before it can be sent for review.' }
      : { tone: 'warning', text: res.message ?? 'The field was not saved.' });
    if (res.ok === true) setField({ categoryId: '', name: '', isRequired: true });
  };

  const saveValues = async () => {
    const res = await api.post(`/catalogue/products/${productId}/regulatory`, { values })
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: `Saved ${res.stored} value${res.stored === 1 ? '' : 's'}.` }
      : { tone: 'warning', text: res.message ?? 'The values were not saved.' });
  };

  const saveCertificate = async () => {
    const body = {
      ...certificate,
      file: certificate.fileName
        ? { fileName: certificate.fileName, contentType: 'application/pdf' }
        : null,
    };
    const res = await api.post(`/catalogue/products/${productId}/certificates`, body)
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: 'The certificate is on file.' }
      : { tone: 'warning', text: res.message ?? 'The certificate was not saved.' });
    if (res.ok === true) {
      setCertificate({
        type: '', number: '', issuer: '', validFromUtc: '', validToUtc: '', fileName: '',
      });
      load();
    }
  };

  const saveStatus = async () => {
    const res = await api.post(`/catalogue/products/${productId}/compliance`, status)
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? {
        tone: res.state === 'Barred' ? 'warning' : 'success',
        text: res.state === 'Barred'
          ? 'The listing is barred and has been taken off sale. It cannot be sent for review again.'
          : `The listing is ${res.state.toLowerCase()}.`,
      }
      : { tone: 'warning', text: res.message ?? 'Nothing was changed.' });
    load();
  };

  const runTask = async () => {
    const res = await api.post('/catalogue/certificates/run-task', {})
      .catch((err) => ({ ok: false, message: err.message }));
    setTask(res);
    load();
  };

  return (
    <AdminPage title="Compliance and certificates">
      {crumb({ label: 'Compliance and certificates' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}

      <Panel title="What a regulated category asks for">
        <Field label="Category">
          <Select aria-label="Category" value={field.categoryId} onChange={(e) => setField({ ...field, categoryId: e.target.value })}>
            <option value="">Choose a category</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        <Field label="Field name" hint="For example a registration number or a licence number.">
          <Input value={field.name} onChange={(e) => setField({ ...field, name: e.target.value })} />
        </Field>
        <Checkbox
          label="A listing must carry it"
          checked={field.isRequired}
          onChange={(e) => setField({ ...field, isRequired: e.target.checked })}
        />
        <Button onClick={saveField} disabled={!field.categoryId || !field.name}>Save field</Button>
        <Citation>
          A listing in a regulated category cannot be sent for review until every field here is
          filled in and a certificate that has not expired is on file.
        </Citation>
      </Panel>

      <Panel title="The daily certificate check">
        <Button onClick={runTask}>Run the check now</Button>
        {task ? (
          <KeyValue
            rows={[
              ['Warned', task.warned?.length ?? 0],
              ['Expired', task.expired?.length ?? 0],
              ['Listings taken off sale', task.paused?.length ?? 0],
              ...(task.note ? [['Note', task.note]] : []),
            ]}
          />
        ) : null}
      </Panel>

      <Panel title="Choose a listing">
        <Field label="Find a product">
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Part of a name or a code" />
        </Field>
        <Field label="Product">
          <Select aria-label="Product" value={productId} onChange={(e) => setProductId(e.target.value)}>
            <option value="">Choose a product</option>
            {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
      </Panel>

      {productId && detail ? (
        <>
          <Panel title="Regulatory details">
            {Object.keys(values).length === 0 ? (
              <p className="text-sm text-slate-600">
                This listing is not in a regulated category, or no field has been asked for yet.
              </p>
            ) : (
              <>
                {Object.entries(values).map(([name, value]) => (
                  <Field key={name} label={name}>
                    <Input value={value} onChange={(e) => setValues({ ...values, [name]: e.target.value })} />
                  </Field>
                ))}
                <Button onClick={saveValues}>Save details</Button>
              </>
            )}
          </Panel>

          <Panel title="Certificates">
            <Grid
              columns={[
                { header: 'Type', render: (row) => row.type },
                { header: 'Number', render: (row) => row.number },
                { header: 'Issuer', render: (row) => row.issuer },
                { header: 'Valid from', render: (row) => day(row.validFromUtc) },
                { header: 'Valid to', render: (row) => day(row.validToUtc) },
                { header: 'Status', render: (row) => <Badge tone={stateTone[row.status] ?? 'default'}>{row.status}</Badge> },
                { header: 'File', render: (row) => (row.downloadId ? `Download #${row.downloadId}` : 'None') },
              ]}
              rows={detail.certificates ?? []}
              empty="No certificate is on file for this listing."
            />
          </Panel>

          <Panel title="Add a certificate">
            <Field label="Type"><Input value={certificate.type} onChange={(e) => setCertificate({ ...certificate, type: e.target.value })} /></Field>
            <Field label="Number"><Input value={certificate.number} onChange={(e) => setCertificate({ ...certificate, number: e.target.value })} /></Field>
            <Field label="Issuer"><Input value={certificate.issuer} onChange={(e) => setCertificate({ ...certificate, issuer: e.target.value })} /></Field>
            <Field label="Valid from"><Input type="date" value={certificate.validFromUtc} onChange={(e) => setCertificate({ ...certificate, validFromUtc: e.target.value })} /></Field>
            <Field label="Valid to"><Input type="date" value={certificate.validToUtc} onChange={(e) => setCertificate({ ...certificate, validToUtc: e.target.value })} /></Field>
            <Field label="File name" hint="The file itself goes through the shop's upload checks.">
              <Input value={certificate.fileName} onChange={(e) => setCertificate({ ...certificate, fileName: e.target.value })} placeholder="licence.pdf" />
            </Field>
            <Button
              onClick={saveCertificate}
              disabled={!certificate.type || !certificate.number || !certificate.issuer}
            >
              Save certificate
            </Button>
          </Panel>

          <Panel title="Compliance status">
            <KeyValue
              rows={[
                ['Now', detail.complianceStatus
                  ? <Badge tone={stateTone[detail.complianceStatus.status] ?? 'default'}>{detail.complianceStatus.status}</Badge>
                  : <Badge tone="default">Pending</Badge>],
                ['Reason', detail.complianceStatus?.reason ?? '-'],
                ['Changed by', detail.complianceStatus?.changedBy ?? '-'],
                ['Changed', when(detail.complianceStatus?.changedOnUtc)],
              ]}
            />
            <Field label="Set the status to">
              <Select aria-label="Set the status to" value={status.status} onChange={(e) => setStatus({ ...status, status: e.target.value })}>
                {['Pending', 'Validated', 'Flagged', 'Escalated', 'Barred'].map((s) => <option key={s} value={s}>{s}</option>)}
              </Select>
            </Field>
            <Field label="Reason" hint="A reason is needed to flag or bar a listing.">
              <Textarea rows={3} value={status.reason} onChange={(e) => setStatus({ ...status, reason: e.target.value })} />
            </Field>
            <Button onClick={saveStatus}>Save status</Button>
          </Panel>
        </>
      ) : null}
    </AdminPage>
  );
}

/* ====================================================== CAT-029 the reviews === */

export function AdminProductReviews() {
  const { search, setSearch, products } = useProductPicker();
  const [productId, setProductId] = useState('');
  const [reviews, setReviews] = useState([]);
  const [reply, setReply] = useState({ id: null, text: '' });
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    if (!productId) { setReviews([]); return; }
    api.get(`/catalogue/products/${productId}/reviews?all=true`)
      .then((d) => setReviews(d.reviews ?? []))
      .catch(() => setReviews([]));
  }, [productId]);
  useEffect(load, [load]);

  const approve = async (id, approved) => {
    const res = await api.post(`/catalogue/reviews/${id}/approve`, { approved })
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: approved ? 'The review is shown on the product page.' : 'The review is hidden.' }
      : { tone: 'warning', text: res.message ?? 'Nothing was changed.' });
    load();
  };

  const saveReply = async () => {
    const res = await api.post(`/catalogue/reviews/${reply.id}/reply`, { replyText: reply.text })
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? {
        tone: 'success',
        text: res.reviewerTold
          ? 'The reply is under the review and the reviewer has been told.'
          : 'The reply is under the review.',
      }
      : { tone: 'warning', text: res.message ?? 'The reply was not saved.' });
    if (res.ok === true) setReply({ id: null, text: '' });
    load();
  };

  return (
    <AdminPage title="Product reviews">
      {crumb({ label: 'Product reviews' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      <Panel title="Choose a listing">
        <Field label="Find a product">
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Part of a name or a code" />
        </Field>
        <Field label="Product">
          <Select aria-label="Product" value={productId} onChange={(e) => setProductId(e.target.value)}>
            <option value="">Choose a product</option>
            {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
      </Panel>
      {productId ? (
        <Panel title={`Reviews (${reviews.length})`}>
          <Grid
            columns={[
              { header: 'Rating', render: (row) => `${row.rating} of 5` },
              { header: 'Title', render: (row) => row.title },
              { header: 'Review', render: (row) => row.reviewText },
              { header: 'Written by', render: (row) => row.customerEmail ?? '-' },
              { header: 'Helpful', render: (row) => `${row.helpfulYesTotal ?? 0} yes / ${row.helpfulNoTotal ?? 0} no` },
              { header: 'Shown', render: (row) => (row.isApproved ? <Badge tone="success">Yes</Badge> : <Badge tone="warning">Waiting</Badge>) },
              { header: 'Reply', render: (row) => row.replyText ?? '-' },
              {
                header: '',
                render: (row) => (
                  <div className="flex gap-2">
                    {row.isApproved
                      ? <Button variant="secondary" onClick={() => approve(row.id, false)}>Hide</Button>
                      : <Button onClick={() => approve(row.id, true)}>Approve</Button>}
                    <Button variant="secondary" onClick={() => setReply({ id: row.id, text: row.replyText ?? '' })}>Reply</Button>
                  </div>
                ),
              },
            ]}
            rows={reviews}
            empty="No review has been written for this listing."
          />
          {reply.id ? (
            <div className="mt-4">
              <Field label="Reply to the review">
                <Textarea rows={3} value={reply.text} onChange={(e) => setReply({ ...reply, text: e.target.value })} />
              </Field>
              <Button onClick={saveReply} disabled={!reply.text}>Save reply</Button>
            </div>
          ) : null}
          <Citation>
            Who may write a review, how many, whether a captcha is asked for, whether a review waits
            for approval and whether a reply is sent to the reviewer are all shop settings.
          </Citation>
        </Panel>
      ) : null}
    </AdminPage>
  );
}

/* =================================================== CAT-033 the placements === */

export function AdminPlacements() {
  const { search, setSearch, products } = useProductPicker();
  const [data, setData] = useState(null);
  const [type, setType] = useState({
    name: '', feePerPeriod: '', periodDays: 7, maximumSlots: '', nativeFlag: 'ShowOnHomepage',
  });
  const [request, setRequest] = useState({
    productId: '', placementTypeId: '', fromUtc: '', toUtc: '',
  });
  const [notice, setNotice] = useState(null);
  const [task, setTask] = useState(null);

  const load = useCallback(() => {
    api.get('/catalogue/placements').then(setData).catch((err) => setData({ message: err.message }));
  }, []);
  useEffect(load, [load]);

  const saveType = async () => {
    const res = await api.post('/catalogue/placement-types', {
      ...type,
      maximumSlots: type.maximumSlots === '' ? null : Number(type.maximumSlots),
    }).catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: 'Saved.' }
      : { tone: 'warning', text: res.message ?? 'The placement type was not saved.' });
    if (res.ok === true) {
      setType({
        name: '', feePerPeriod: '', periodDays: 7, maximumSlots: '', nativeFlag: 'ShowOnHomepage',
      });
      load();
    }
  };

  const ask = async () => {
    const res = await api.post('/catalogue/placements', request)
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: `Asked for. The fee for ${res.periods} period${res.periods === 1 ? '' : 's'} is ${res.fee}.` }
      : { tone: 'warning', text: res.message ?? 'The placement was not asked for.' });
    load();
  };

  const decide = async (id, decision) => {
    const res = await api.post(`/catalogue/placements/${id}/decide`, { decision })
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? {
        tone: decision === 'approve' ? 'success' : 'info',
        text: decision === 'approve'
          ? `Approved. The fee of ${res.fee} ${res.charge?.recorded === true ? 'has been charged to the seller.' : 'is kept on the placement.'}`
          : 'Turned down. The seller has been told.',
      }
      : { tone: 'warning', text: res.message ?? 'Nothing was changed.' });
    load();
  };

  const runTask = async () => {
    const res = await api.post('/catalogue/placements/run-task', {})
      .catch((err) => ({ ok: false, message: err.message }));
    setTask(res);
    load();
  };

  return (
    <AdminPage title="Promoted placements">
      <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: 'Promotions' }, { label: 'Promoted placements' }]} />
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {data === null ? <Spinner /> : null}

      <Panel title="Placement types">
        <Grid
          columns={[
            { header: 'Name', render: (row) => row.name },
            { header: 'Where', render: (row) => (row.nativeFlag === 'ShowOnHomepage' ? 'Home page' : 'Featured in its categories') },
            { header: 'Fee per period', render: (row) => row.feePerPeriod },
            { header: 'Period', render: (row) => `${row.periodDays} days` },
            { header: 'Places at a time', render: (row) => (row.maximumSlots ?? 'No limit') },
          ]}
          rows={data?.placementTypes ?? []}
          empty="No placement type has been set up. How many places there are and what they cost are client values."
        />
      </Panel>

      <Panel title="Add a placement type">
        <Field label="Name"><Input value={type.name} onChange={(e) => setType({ ...type, name: e.target.value })} /></Field>
        <Field label="Where it shows">
          <Select aria-label="Where it shows" value={type.nativeFlag} onChange={(e) => setType({ ...type, nativeFlag: e.target.value })}>
            <option value="ShowOnHomepage">Home page</option>
            <option value="ProductCategory.IsFeaturedProduct">Featured in its categories</option>
          </Select>
        </Field>
        <Field label="Fee per period"><Input type="number" value={type.feePerPeriod} onChange={(e) => setType({ ...type, feePerPeriod: e.target.value })} /></Field>
        <Field label="Days in a period"><Input type="number" value={type.periodDays} onChange={(e) => setType({ ...type, periodDays: e.target.value })} /></Field>
        <Field label="Places at a time" hint="Leave it empty for no limit.">
          <Input type="number" value={type.maximumSlots} onChange={(e) => setType({ ...type, maximumSlots: e.target.value })} />
        </Field>
        <Button onClick={saveType} disabled={!type.name || type.feePerPeriod === ''}>Save placement type</Button>
      </Panel>

      <Panel title="Ask for a placement">
        <Field label="Find a product">
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Part of a name or a code" />
        </Field>
        <Field label="Product">
          <Select aria-label="Product" value={request.productId} onChange={(e) => setRequest({ ...request, productId: e.target.value })}>
            <option value="">Choose a product</option>
            {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
        <Field label="Placement type">
          <Select aria-label="Placement type" value={request.placementTypeId} onChange={(e) => setRequest({ ...request, placementTypeId: e.target.value })}>
            <option value="">Choose a placement type</option>
            {(data?.placementTypes ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select>
        </Field>
        <Field label="From"><Input type="date" value={request.fromUtc} onChange={(e) => setRequest({ ...request, fromUtc: e.target.value })} /></Field>
        <Field label="To"><Input type="date" value={request.toUtc} onChange={(e) => setRequest({ ...request, toUtc: e.target.value })} /></Field>
        <Button
          onClick={ask}
          disabled={!request.productId || !request.placementTypeId || !request.fromUtc || !request.toUtc}
        >
          Ask for the placement
        </Button>
      </Panel>

      <Panel title="Placements and fees">
        <Grid
          columns={[
            { header: 'Product', render: (row) => `#${row.productId}` },
            { header: 'Type', render: (row) => ((data?.placementTypes ?? []).find((t) => Number(t.id) === Number(row.placementTypeId))?.name ?? row.placementTypeId) },
            { header: 'From', render: (row) => day(row.fromUtc) },
            { header: 'To', render: (row) => day(row.toUtc) },
            { header: 'Fee', render: (row) => row.fee },
            { header: 'State', render: (row) => <Badge tone={stateTone[row.status] ?? 'default'}>{row.status}</Badge> },
            {
              header: '',
              render: (row) => (row.status === 'Requested' ? (
                <div className="flex gap-2">
                  <Button onClick={() => decide(row.id, 'approve')}>Approve</Button>
                  <Button variant="secondary" onClick={() => decide(row.id, 'reject')}>Turn down</Button>
                </div>
              ) : null),
            },
          ]}
          rows={data?.placements ?? []}
          empty="No placement has been asked for."
        />
      </Panel>

      <Panel title="The placement task">
        <Button onClick={runTask}>Run the task now</Button>
        {task ? (
          <KeyValue
            rows={[
              ['Started', task.started?.length ?? 0],
              ['Ended', task.ended?.length ?? 0],
              ['Suspended', task.suspended?.length ?? 0],
            ]}
          />
        ) : null}
        <Citation>
          A placement starts and ends on its own dates. A placement whose listing stops being on
          sale is suspended and loses its place at once.
        </Citation>
      </Panel>
    </AdminPage>
  );
}

/* ========================================================= CAT-035 the feeds === */

export function AdminFeeds() {
  const [data, setData] = useState(null);
  const [target, setTarget] = useState({
    name: '', format: 'xml', adapterId: '', scheduleCron: '', filter: {},
  });
  const [notice, setNotice] = useState(null);
  const [last, setLast] = useState(null);

  const load = useCallback(() => {
    api.get('/catalogue/feeds').then(setData).catch((err) => setData({ message: err.message }));
  }, []);
  useEffect(load, [load]);

  const save = async () => {
    const res = await api.post('/catalogue/feed-targets', target)
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: 'Saved.' }
      : { tone: 'warning', text: res.message ?? 'The feed target was not saved.' });
    if (res.ok === true) {
      setTarget({
        name: '', format: 'xml', adapterId: '', scheduleCron: '', filter: {},
      });
      load();
    }
  };

  const run = async (id) => {
    const res = await api.post(`/catalogue/feed-targets/${id}/run`, {})
      .catch((err) => ({ ok: false, message: err.message }));
    setLast(res);
    setNotice(res.ok === true
      ? {
        tone: 'success',
        text: `${res.products} listing${res.products === 1 ? '' : 's'} went into the file.${res.note ? ` ${res.note}` : ''}`,
      }
      : { tone: 'warning', text: res.error ?? res.message ?? 'The run failed.' });
    load();
  };

  return (
    <AdminPage title="Product feeds">
      <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: 'Configuration' }, { label: 'Product feeds' }]} />
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {data === null ? <Spinner /> : null}

      <Panel title="Feed targets">
        <Grid
          columns={[
            { header: 'Name', render: (row) => row.name },
            { header: 'Format', render: (row) => row.format },
            { header: 'Adapter', render: (row) => row.adapterId ?? 'None installed' },
            { header: 'Schedule', render: (row) => row.scheduleCron ?? 'By hand' },
            {
              header: '',
              render: (row) => <Button onClick={() => run(row.id)}>Run now</Button>,
            },
          ]}
          rows={data?.targets ?? []}
          empty="No feed target has been set up."
        />
        <Citation>
          A feed carries the listings that are on sale and can be bought. The sign-in details of a
          target are kept outside the configuration packs and never travel with one.
        </Citation>
      </Panel>

      <Panel title="Add a feed target">
        <Field label="Name"><Input value={target.name} onChange={(e) => setTarget({ ...target, name: e.target.value })} /></Field>
        <Field label="Format">
          <Select aria-label="Format" value={target.format} onChange={(e) => setTarget({ ...target, format: e.target.value })}>
            <option value="xml">XML</option>
            <option value="csv">CSV</option>
            <option value="json">JSON</option>
          </Select>
        </Field>
        <Field label="Adapter" hint="The system that receives the file.">
          <Input value={target.adapterId} onChange={(e) => setTarget({ ...target, adapterId: e.target.value })} />
        </Field>
        <Field label="Schedule" hint="When the task runs, in cron form.">
          <Input value={target.scheduleCron} onChange={(e) => setTarget({ ...target, scheduleCron: e.target.value })} placeholder="0 2 * * *" />
        </Field>
        <Button onClick={save} disabled={!target.name}>Save feed target</Button>
      </Panel>

      <Panel title="Runs">
        <Grid
          columns={[
            { header: 'Target', render: (row) => ((data?.targets ?? []).find((t) => Number(t.id) === Number(row.targetId))?.name ?? row.targetId) },
            { header: 'Started', render: (row) => when(row.startedUtc) },
            { header: 'Listings', render: (row) => row.itemCount ?? 0 },
            { header: 'State', render: (row) => <Badge tone={stateTone[row.status] ?? 'default'}>{row.status}</Badge> },
            { header: 'Error', render: (row) => row.error ?? '-' },
          ]}
          rows={[...(data?.runs ?? [])].reverse()}
          empty="No feed has been run yet."
        />
      </Panel>

      {last?.rows ? (
        <Panel title={`What went into the last file (${last.rows.length})`}>
          <Grid
            columns={[
              { header: 'Product', render: (row) => row.name },
              { header: 'Code', render: (row) => row.sku ?? '-' },
              { header: 'Price', render: (row) => row.price },
            ]}
            rows={last.rows}
            empty="Nothing matched the filter."
          />
        </Panel>
      ) : null}
    </AdminPage>
  );
}
