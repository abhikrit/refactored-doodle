// nopCommerce administration - batch F of PRD-ORD section 11.1:
//
//   Admin - B2B | Requisitions, letters, group deals, schemes | ORD-015, ORD-023, ORD-024
//   Admin - configuration | Incoterms | ORD-026
//   Seller portal / Admin | Offers | ORD-014
//
// Every one of these features is held - ORD-014 by K-01, ORD-015 and ORD-024 by WF-ENG - so the
// screen says so where the answer does.

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, Citation, Field, Grid, Input, Panel, Select, Spinner,
} from '../../ui/nop/kit.jsx';

const when = (value) => (value ? new Date(value).toLocaleString() : '-');
const crumb = (...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, ...items]} />
);

export function AdminOrderProgrammes() {
  const [offers, setOffers] = useState(null);
  const [requisitions, setRequisitions] = useState(null);
  const [deals, setDeals] = useState(null);
  const [schemes, setSchemes] = useState(null);
  const [incoterms, setIncoterms] = useState(null);
  const [notice, setNotice] = useState(null);

  // the deal panel
  const [productId, setProductId] = useState('');
  const [target, setTarget] = useState('');
  const [groupPrice, setGroupPrice] = useState('');
  const [deadline, setDeadline] = useState('');

  // the decision panels
  const [reason, setReason] = useState('');
  const [publishOn, setPublishOn] = useState('');

  const load = useCallback(() => {
    api.get('/orders/offers').then(setOffers).catch(() => setOffers({ offers: [] }));
    api.get('/orders/requisitions').then(setRequisitions).catch(() => setRequisitions({ requisitions: [] }));
    api.get('/orders/group-deals').then(setDeals).catch(() => setDeals({ deals: [] }));
    api.get('/orders/schemes').then(setSchemes).catch(() => setSchemes({ schemes: [], applications: [] }));
    api.get('/orders/incoterms').then(setIncoterms).catch(() => setIncoterms({ incoterms: [] }));
  }, []);
  useEffect(load, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };
  const post = (path, body) => api.post(path, body ?? {})
    .catch((err) => err.data ?? { ok: false, message: err.message });

  return (
    <AdminPage
      title="Offers, requests, deals and schemes"
      intro="What sellers offer, what buyers ask for, the deals buyers join together and the schemes people apply to."
    >
      {crumb({ label: 'Sales' }, { label: 'Offers, requests, deals and schemes' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {offers === null ? <Spinner /> : null}

      <Panel title={`Offers (${(offers?.offers ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Offer', render: (row) => row.id },
            { header: 'What', render: (row) => (row.lot ?? `product ${row.productId}`) },
            { header: 'Quantity', render: (row) => `${row.remainingQty} of ${row.quantity} left` },
            { header: 'Smallest order', render: (row) => (row.minimumOrderQuantity ?? '-') },
            { header: 'Price', render: (row) => (row.priceOnRequest ? 'on request' : row.price) },
            { header: 'Good until', render: (row) => (row.validTo ? when(row.validTo) : '-') },
            { header: 'State', render: (row) => <Badge tone={row.status === 'Published' ? 'success' : 'default'}>{row.status}</Badge> },
            {
              header: '',
              render: (row) => (row.status === 'InReview' ? (
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="secondary"
                    onClick={async () => say(
                      await post(`/orders/offers/${row.id}/decide`, {
                        decision: 'approve',
                        publishOnUtc: publishOn ? new Date(publishOn).toISOString() : new Date().toISOString(),
                      }),
                      'The offer is approved and will appear at the time you set.',
                    )}
                  >
                    Approve
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={async () => say(
                      await post(`/orders/offers/${row.id}/decide`, { decision: 'reject', reason: reason || null }),
                      'The offer goes back to the seller as a draft.',
                    )}
                  >
                    Send back
                  </Button>
                </div>
              ) : null),
            },
          ]}
          rows={offers?.offers ?? []}
          empty="Nobody is offering anything."
        />
        <div className="grid gap-4 md:grid-cols-3 items-end mt-4">
          <Field label="Publish at">
            <Input aria-label="Publish at" type="datetime-local" value={publishOn} onChange={(e) => setPublishOn(e.target.value)} />
          </Field>
          <Field label="Why send it back">
            <Input aria-label="Why send it back" value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <Button variant="secondary" onClick={async () => say(
            await post('/orders/offer-task', {}),
            'The offers that were due have been published, and the ones that ran out are closed.',
          )}
          >
            Publish and close what is due
          </Button>
        </div>
        <Citation>
          A buyer who answers an offer starts a request for a quote. Nothing is ranked and no
          auction runs. Who may run offers at all is still being decided.
        </Citation>
      </Panel>

      <Panel title={`Requests from buyers (${(requisitions?.requisitions ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Request', render: (row) => row.id },
            { header: 'Kind', render: (row) => row.typeCode },
            { header: 'From', render: (row) => (row.customerEmail ?? '-') },
            { header: 'State', render: (row) => <Badge tone={row.status === 'Approved' ? 'success' : (row.status === 'Rejected' ? 'danger' : 'info')}>{row.status}</Badge> },
            { header: 'Asked', render: (row) => when(row.createdOnUtc) },
            { header: 'Reason', render: (row) => (row.decisionReason ?? '-') },
            {
              header: '',
              render: (row) => (['Submitted', 'InApproval'].includes(row.status) ? (
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" onClick={async () => say(
                    await post(`/orders/requisitions/${row.id}/decide`, { decision: 'approve' }),
                    'The request is approved.',
                  )}
                  >
                    Approve
                  </Button>
                  <Button variant="secondary" onClick={async () => say(
                    await post(`/orders/requisitions/${row.id}/decide`, { decision: 'reject', reason: reason || null }),
                    'The request is turned down and the buyer has been told why.',
                  )}
                  >
                    Turn down
                  </Button>
                </div>
              ) : null),
            },
          ]}
          rows={requisitions?.requisitions ?? []}
          empty="No buyer has asked for anything."
        />
        <Citation>
          The kinds of request, their forms and the people who approve them are configuration: a
          new kind needs no change to the software. The approval itself happens in the approval
          queues, and the workflow engine behind them is still being decided.
        </Citation>
      </Panel>

      <Panel title={`Deals buyers join together (${(deals?.deals ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Deal', render: (row) => row.id },
            { header: 'Product', render: (row) => row.productName },
            { header: 'Pledged', render: (row) => `${row.pledgedQuantity ?? 0} of ${row.targetQuantity}` },
            { header: 'Group price', render: (row) => row.groupPrice },
            { header: 'Closes', render: (row) => when(row.deadline) },
            { header: 'Buyers', render: (row) => (row.pledges ?? 0) },
            { header: 'State', render: (row) => <Badge tone={row.status === 'Reached' ? 'success' : (row.status === 'Closed' ? 'default' : 'info')}>{row.status}</Badge> },
          ]}
          rows={deals?.deals ?? []}
          empty="No deal is running."
        />
        <div className="grid gap-4 md:grid-cols-5 items-end mt-4">
          <Field label="Product" required>
            <Input aria-label="Deal product" value={productId} onChange={(e) => setProductId(e.target.value)} />
          </Field>
          <Field label="Target quantity" required>
            <Input aria-label="Target quantity" type="number" value={target} onChange={(e) => setTarget(e.target.value)} />
          </Field>
          <Field label="Group price" required>
            <Input aria-label="Group price" type="number" value={groupPrice} onChange={(e) => setGroupPrice(e.target.value)} />
          </Field>
          <Field label="Closes on" required>
            <Input aria-label="Closes on" type="date" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
          </Field>
          <Button onClick={async () => say(
            await post('/orders/group-deals', {
              productId: Number(productId),
              targetQuantity: Number(target),
              groupPrice: Number(groupPrice),
              deadline: deadline ? new Date(deadline).toISOString() : null,
              purchaseWindowHours: 48,
            }),
            'The deal is running and buyers can pledge.',
          )}
          >
            Start a deal
          </Button>
        </div>
        <div className="mt-3">
          <Button variant="secondary" onClick={async () => say(
            await post('/orders/group-deal-task', {}),
            'The deals that reached their target or passed their date have been settled.',
          )}
          >
            Check the deals now
          </Button>
        </div>
        <Citation>
          Nothing is paid at the pledge. When the target is reached every buyer may buy the
          quantity they pledged at the group price; if the date passes first, the deal simply
          closes and no order is made.
        </Citation>
      </Panel>

      <Panel title={`Schemes and applications (${(schemes?.applications ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Reference', render: (row) => row.reference },
            { header: 'Scheme', render: (row) => row.schemeCode },
            { header: 'From', render: (row) => (row.customerEmail ?? '-') },
            { header: 'State', render: (row) => <Badge tone={row.status === 'Approved' ? 'success' : (row.status === 'InReview' ? 'warning' : 'default')}>{row.status}</Badge> },
            { header: 'Rules failed', render: (row) => ((row.failedRules ?? []).length || '-') },
            { header: 'Registry', render: (row) => (row.registry?.eligible === true ? 'eligible' : (row.registry ? 'not eligible' : '-')) },
            { header: 'Sanction', render: (row) => (row.sanctionReference ?? '-') },
            {
              header: '',
              render: (row) => (['Submitted', 'InReview', 'Queued'].includes(row.status) ? (
                <Button variant="secondary" onClick={async () => say(
                  await post(`/orders/scheme-applications/${row.id}/approve`, {}),
                  'The application is approved and the payment instruction is ready.',
                )}
                >
                  Approve
                </Button>
              ) : null),
            },
          ]}
          rows={schemes?.applications ?? []}
          empty="Nobody has applied."
        />
        <Grid
          className="mt-4"
          columns={[
            { header: 'Scheme', render: (row) => row.name },
            { header: 'Budget', render: (row) => (row.budget ?? 'not set') },
            { header: 'Committed', render: (row) => (row.committed ?? 0) },
            { header: 'Rules', render: (row) => (row.eligibilityRules ?? []).length },
            { header: 'Linked subsidy scheme', render: (row) => (row.finSchemeCode ?? '-') },
          ]}
          rows={schemes?.schemes ?? []}
          empty="No scheme is configured."
        />
        <Citation>
          An application that fails a rule, or that the registry does not recognise, waits here
          with its documents. Approval needs room in the budget and creates the payment
          instruction; with no room the application waits for the next allocation.
        </Citation>
      </Panel>

      <Panel title={`Trade terms (${(incoterms?.incoterms ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Term', render: (row) => row.code },
            { header: 'Name', render: (row) => row.name },
            { header: 'We arrange the carriage', render: (row) => (row.sellerArrangesCarriage ? 'yes' : 'no') },
            { header: 'Named place needed', render: (row) => (row.namedPlaceRequired ? 'yes' : 'no') },
          ]}
          rows={incoterms?.incoterms ?? []}
          empty="No trade term is configured."
        />
        <Citation>
          Under a term where we do not arrange the carriage no delivery is charged and the buyer
          collects. Which edition of the rules applies is not stated in the source.
        </Citation>
      </Panel>
    </AdminPage>
  );
}

export default AdminOrderProgrammes;
