// Storefront - batch G of PRD-ORD section 11.1:
//
//   Storefront - B2B | contracts to sign, drawdowns, proformas | ORD-016, ORD-017, ORD-022,
//                      ORD-025
//   Storefront       | invoices and consolidated receipt       | ORD-009
//
// A buyer sees the contracts that carry their name, signs the one that is waiting for them, draws
// down against a framework contract and asks for a proforma. The documents themselves are
// produced by the document library, which is not part of this prototype wave, so the page says so
// instead of offering a file that does not exist.

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import {
  Alert, Badge, Button, Field, Grid, Input, KeyValue, Panel, Select, Spinner,
} from '../../ui/nop/kit.jsx';
import { AccountLayout } from './account.jsx';

const when = (value) => (value ? new Date(value).toLocaleString('en-GB') : '-');
const day = (value) => (value ? new Date(value).toLocaleDateString('en-GB') : '-');
const tone = (status) => {
  if (status === 'Signed' || status === 'Approved') return 'green';
  if (status === 'AwaitingSignatures') return 'amber';
  if (status === 'Declined') return 'red';
  return 'slate';
};

export function AccountContracts() {
  const [contracts, setContracts] = useState(null);
  const [detail, setDetail] = useState(null);
  const [notice, setNotice] = useState(null);
  const [signer, setSigner] = useState('');
  const [quantity, setQuantity] = useState('');

  const post = (path, body) => api.post(path, body ?? {})
    .catch((err) => err.data ?? { ok: false, message: err.message });

  const load = useCallback(() => {
    api.get('/orders/contracts')
      .then(setContracts)
      .catch((err) => setContracts(err.data ?? { contracts: [], count: 0 }));
  }, []);
  useEffect(() => { load(); }, [load]);

  const open = useCallback(async (contractId) => {
    const rows = await api.get(`/orders/contracts/${contractId}/versions`)
      .catch(() => ({ versions: [], signatures: [], callOffLines: [], milestones: [] }));
    setDetail({ contractId, ...rows });
  }, []);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
    if (detail?.contractId) open(detail.contractId);
  };

  return (
    <AccountLayout title="My contracts">
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      <Alert tone="info">
        The signed copy of a contract is produced by our document library, which is not part of
        this prototype. What you agreed is kept here in full, version by version.
      </Alert>
      {contracts === null ? <Spinner /> : null}
      {contracts?.denied === true ? (
        <Alert tone="warning">{contracts.message ?? 'You cannot see contracts.'}</Alert>
      ) : null}

      <Panel title={`Contracts (${contracts?.count ?? 0})`}>
        <Grid
          columns={[
            { header: 'Contract', render: (row) => row.id },
            { header: 'What it covers', render: (row) => (row.scope ?? '-') },
            { header: 'Value', render: (row) => (row.value ?? '-') },
            { header: 'State', render: (row) => <Badge tone={tone(row.status)}>{row.status}</Badge> },
            { header: 'Started', render: (row) => when(row.createdOnUtc) },
            {
              header: '',
              render: (row) => (
                <Button variant="secondary" onClick={() => open(row.id)}>Open</Button>
              ),
            },
          ]}
          rows={contracts?.contracts ?? []}
          empty="You have no contract with us yet."
        />
      </Panel>

      {detail ? (
        <Panel title={`Contract ${detail.contractId}`}>
          <Grid
            columns={[
              { header: 'Version', render: (row) => row.number },
              { header: 'Value', render: (row) => (row.body?.value ?? '-') },
              { header: 'What it covers', render: (row) => (row.body?.scope ?? '-') },
              { header: 'Comments', render: (row) => (row.comments ?? '-') },
              { header: 'Made', render: (row) => when(row.createdOnUtc) },
            ]}
            rows={detail.versions ?? []}
            empty="No version yet."
          />
          <h3 className="mt-6 font-semibold">Who has signed</h3>
          <Grid
            columns={[
              { header: 'Party', render: (row) => row.party },
              { header: 'Signer', render: (row) => row.signer },
              { header: 'When', render: (row) => when(row.signedOnUtc) },
            ]}
            rows={detail.signatures ?? []}
            empty="Nobody has signed yet."
          />
          <div className="mt-4 grid gap-4 md:grid-cols-3 items-end">
            <Field label="Your name" hint="We record who signed, when and from where.">
              <Input aria-label="Your name" value={signer} onChange={(e) => setSigner(e.target.value)} />
            </Field>
            <Button onClick={async () => say(
              await post('/orders/contracts/signing-callback', {
                contractId: detail.contractId,
                payload: { party: 'buyer', signer, signedOnUtc: new Date().toISOString() },
              }),
              'Thank you. Your signature has been recorded.',
            )}
            >
              Sign this contract
            </Button>
            <Button variant="secondary" onClick={async () => say(
              await post('/orders/contracts/signing-callback', {
                contractId: detail.contractId,
                payload: { party: 'buyer', signer, declined: true },
              }),
              'We have recorded that you did not sign.',
            )}
            >
              I will not sign
            </Button>
          </div>
          <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
            Signing goes through our signing service. If it has not been set up for this shop yet,
            your answer is recorded here and nothing is sent out.
          </p>

          <h3 className="mt-6 font-semibold">Order against this contract</h3>
          <Grid
            columns={[
              { header: 'Line', render: (row) => row.id },
              { header: 'Date', render: (row) => day(row.date) },
              { header: 'Quantity', render: (row) => (row.quantity ?? '-') },
              { header: 'Order', render: (row) => (row.orderId ? `order ${row.orderId}` : 'not yet raised') },
            ]}
            rows={detail.callOffLines ?? []}
            empty="Nothing has been drawn down yet."
          />
          <div className="mt-4 grid gap-4 md:grid-cols-3 items-end">
            <Field label="How much to draw down">
              <Input aria-label="How much to draw down" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
            </Field>
            <Button onClick={async () => {
              const res = await post('/orders/contracts/drawdown', {
                contractId: detail.contractId,
                quantity: quantity === '' ? 0 : Number(quantity),
              });
              say(res, res?.ok === true
                ? `An order has been raised. You have ${res.remainingAfter} left on the contract.`
                : 'Nothing was changed.');
            }}
            >
              Draw down
            </Button>
          </div>
        </Panel>
      ) : null}
    </AccountLayout>
  );
}

export function AccountProformas() {
  const [proformas, setProformas] = useState(null);
  const [notice, setNotice] = useState(null);
  const [incoterm, setIncoterm] = useState('');
  const [namedPlace, setNamedPlace] = useState('');
  const [quoteId, setQuoteId] = useState('');

  const post = (path, body) => api.post(path, body ?? {})
    .catch((err) => err.data ?? { ok: false, message: err.message });
  const load = useCallback(() => {
    api.get('/orders/invoices').then(setProformas).catch(() => setProformas({ invoices: [] }));
  }, []);
  useEffect(() => { load(); }, [load]);
  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  const rows = (proformas?.invoices ?? []).filter((d) => d.type === 'Proforma');
  const receipts = (proformas?.invoices ?? []).filter((d) => d.type !== 'Proforma');

  return (
    <AccountLayout title="Proformas, invoices and receipts">
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {proformas === null ? <Spinner /> : null}

      <Panel title="Ask for a proforma">
        <KeyValue
          rows={[
            ['What it is', 'A priced quotation on our letterhead, with the delivery terms and how to pay. Your bank usually asks for it before a letter of credit.'],
            ['What it is not', 'It is not an order. Nothing is reserved and nothing is charged.'],
          ]}
        />
        <div className="grid gap-4 md:grid-cols-4 items-end mt-4">
          <Field label="Delivery term" hint="For example CIF or FOB.">
            <Input aria-label="Delivery term" value={incoterm} onChange={(e) => setIncoterm(e.target.value)} />
          </Field>
          <Field label="Place">
            <Input aria-label="Place" value={namedPlace} onChange={(e) => setNamedPlace(e.target.value)} />
          </Field>
          <Field label="From an accepted quote" hint="Leave this empty to use what is in your basket.">
            <Input aria-label="From an accepted quote" value={quoteId} onChange={(e) => setQuoteId(e.target.value)} />
          </Field>
          <Button onClick={async () => say(
            await post('/orders/proformas', {
              quoteId: quoteId === '' ? null : Number(quoteId),
              incoterm: incoterm || null,
              namedPlace: namedPlace || null,
            }),
            'Your proforma has been prepared. It is valid until the date shown.',
          )}
          >
            Ask for a proforma
          </Button>
        </div>
      </Panel>

      <Panel title={`Your proformas (${rows.length})`}>
        <Grid
          columns={[
            { header: 'Number', render: (row) => row.number },
            { header: 'Issued', render: (row) => when(row.issuedOnUtc) },
            { header: 'Valid until', render: (row) => (row.validUntilUtc ? day(row.validUntilUtc) : 'no date set') },
            { header: 'Delivery term', render: (row) => (row.incoterm ?? '-') },
            {
              header: '',
              render: (row) => (
                <Button variant="secondary" onClick={async () => {
                  const res = await post('/orders/proformas/use', { proformaId: row.id });
                  say(res, res?.ok === true
                    ? 'These prices still apply.'
                    : 'Nothing was changed.');
                }}
                >
                  Use for an order
                </Button>
              ),
            },
          ]}
          rows={rows}
          empty="You have no proforma."
        />
      </Panel>

      <Panel title={`Invoices and receipts (${receipts.length})`}>
        <Grid
          columns={[
            { header: 'Number', render: (row) => row.number },
            { header: 'Kind', render: (row) => (row.type === 'ConsolidatedReceipt' ? 'receipt for the whole order' : 'invoice') },
            { header: 'Seller', render: (row) => (row.vendorName ?? 'the shop') },
            { header: 'Issued', render: (row) => when(row.issuedOnUtc) },
            {
              header: 'Document',
              render: (row) => (row.rendered
                ? <Badge tone="green">ready</Badge>
                : <Badge tone="slate">being prepared</Badge>),
            },
          ]}
          rows={receipts}
          empty="Nothing has been issued to you yet."
        />
      </Panel>
    </AccountLayout>
  );
}
