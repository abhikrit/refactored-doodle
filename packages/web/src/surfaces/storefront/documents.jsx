// Storefront and public pages - PRD-DOC section 11.1:
//
//   Storefront    | My documents (invoices, vault uploads with expiry) | DOC-001, DOC-002
//   Seller portal | Own documents and vault                            | DOC-002
//   Public        | Document verification page (from QR)               | DOC-003
//
// A buyer or a seller sees only their own documents: the rule sits on the one download filter of
// the shop, so it also holds for a direct file link.

import React, { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api } from '../../lib/api.js';
import {
  Alert, Badge, Button, Field, Grid, Input, KeyValue, Panel, Select, Spinner,
} from '../../ui/nop/kit.jsx';
import { AccountLayout } from './account.jsx';

const when = (value) => (value ? new Date(value).toLocaleString('en-GB') : '-');
const day = (value) => (value ? new Date(value).toLocaleDateString('en-GB') : '-');

export function AccountDocuments() {
  const [vault, setVault] = useState(null);
  const [notice, setNotice] = useState(null);
  const [upload, setUpload] = useState({ documentType: '', fileName: '', expiryDate: '' });

  const load = useCallback(() => {
    api.get('/documents/vault').then(setVault).catch(() => setVault({ documents: [] }));
  }, []);
  useEffect(() => { load(); }, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  const rows = vault?.documents ?? [];

  return (
    <AccountLayout title="My documents">
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {vault === null ? <Spinner /> : null}
      <Panel title="What this is for">
        <KeyValue
          rows={[
            ['Your papers', 'Keep a certificate or a licence here once, and attach it whenever we ask for it instead of sending it again.'],
            ['Who can see it', 'Only you, and the staff who need it for the process you attached it to.'],
            ['Expiry', 'If a paper has a date it runs out on, tell us: we will stop offering it after that date and ask you for a new one.'],
          ]}
        />
      </Panel>

      <Panel title={`My papers (${rows.length})`}>
        <Grid
          columns={[
            { header: 'Paper', render: (row) => row.documentType },
            { header: 'Added', render: (row) => when(row.createdOnUtc) },
            { header: 'Runs out', render: (row) => (row.expiryDate ? day(row.expiryDate) : 'no date') },
            {
              header: '',
              render: (row) => (row.expired
                ? <Badge tone="red">out of date</Badge>
                : <Badge tone="green">usable</Badge>),
            },
          ]}
          rows={rows}
          empty="You have not added any paper yet."
        />
        <div className="grid gap-4 md:grid-cols-4 items-end mt-4">
          <Field label="What it is">
            <Input aria-label="What it is" value={upload.documentType} onChange={(e) => setUpload({ ...upload, documentType: e.target.value })} />
          </Field>
          <Field label="File name" hint="A PDF or a photograph.">
            <Input aria-label="File name" value={upload.fileName} onChange={(e) => setUpload({ ...upload, fileName: e.target.value })} />
          </Field>
          <Field label="Runs out on">
            <Input aria-label="Runs out on" type="date" value={upload.expiryDate} onChange={(e) => setUpload({ ...upload, expiryDate: e.target.value })} />
          </Field>
          <Button onClick={async () => {
            const res = await api.post('/documents/vault', {
              documentType: upload.documentType,
              fileName: upload.fileName || 'document.pdf',
              content: `%PDF-1.7\n${upload.documentType}`,
              expiryDate: upload.expiryDate || null,
            }).catch((err) => err.data ?? { ok: false, message: err.message });
            say(res, 'Your paper has been added. You can attach it next time we ask for it.');
          }}
          >
            Add a paper
          </Button>
        </div>
      </Panel>
    </AccountLayout>
  );
}

export function SellerDocuments() {
  const [vault, setVault] = useState(null);
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    api.get('/documents/vault').then(setVault).catch(() => setVault({ documents: [] }));
  }, []);
  useEffect(() => { load(); }, [load]);

  return (
    <AccountLayout title="My documents (seller)">
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {vault === null ? <Spinner /> : null}
      <Panel title={`Documents of my business (${(vault?.documents ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Document', render: (row) => row.documentType },
            { header: 'Number', render: (row) => (row.number ?? '-') },
            { header: 'Added', render: (row) => when(row.createdOnUtc) },
            { header: 'Runs out', render: (row) => (row.expiryDate ? day(row.expiryDate) : 'no date') },
            {
              header: '',
              render: (row) => (row.expired
                ? <Badge tone="red">out of date</Badge>
                : <Badge tone="green">usable</Badge>),
            },
          ]}
          rows={vault?.documents ?? []}
          empty="Nothing here yet."
        />
        <Button
          variant="secondary"
          className="mt-4"
          onClick={async () => {
            const res = await api.post('/documents/vault', {
              documentType: 'BusinessLicence',
              fileName: 'business-licence.pdf',
              content: '%PDF-1.7\nbusiness licence',
            }).catch((err) => err.data ?? { ok: false, message: err.message });
            setNotice(res?.ok === true
              ? { tone: 'success', text: 'The document has been added to your own file.' }
              : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
            load();
          }}
        >
          Add my business licence
        </Button>
      </Panel>
    </AccountLayout>
  );
}

export function DocumentVerificationPage() {
  const { verificationCode } = useParams();
  const [result, setResult] = useState(null);

  useEffect(() => {
    api.get(`/documents/verify/${verificationCode}`)
      .then(setResult)
      .catch((err) => setResult(err.data ?? { ok: false, found: false }));
  }, [verificationCode]);

  return (
    <div className="mx-auto max-w-2xl px-4 py-8">
      <h1 className="text-2xl font-semibold mb-4">Check a document</h1>
      <Panel title="Is this document genuine?">
        {result === null ? <Spinner /> : null}
        {result && result.found === false ? (
          <Alert tone="warning">
            We have no document with that code. Please check the code on the document again.
          </Alert>
        ) : null}
        {result?.found === true ? (
          <>
            <KeyValue
              rows={[
                ['Kind of document', result.documentType],
                ['Number', result.number ?? '-'],
                ['Issued on', when(result.issueDate)],
                ['Version', String(result.version)],
                ['Unchanged since we issued it', result.hashMatches ? 'yes' : 'no'],
              ]}
            />
            {result.hashMatches ? (
              <Alert tone="success">
                This document is exactly as we issued it.
              </Alert>
            ) : (
              <Alert tone="warning">
                This document does not match what we issued. Please contact us before you rely
                on it.
              </Alert>
            )}
            <p className="mt-3 text-sm text-gray-600 dark:text-gray-300">
              This page shows nothing about the people named in the document.
            </p>
          </>
        ) : null}
      </Panel>
    </div>
  );
}
