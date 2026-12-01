// nopCommerce administration - PRD-DOC section 11.1:
//
//   Admin | Document templates (editor, preview with sample record, versions)   | DOC-001
//   Admin | Document repository: search, versions, legal holds, integrity checks | DOC-002, DOC-003
//   Admin | Document review queue (ADM-006) and compliance exports              | DOC-004
//   Admin | Document requirements per process; validation review                | DOC-005
//   Admin | Export document set for an order                                    | DOC-006
//
// PRD-DOC-001 and PRD-DOC-006 are held by decision DOC-LIB: which rendering and QR library to use
// is not stated in source. The screens say so where it matters.

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, Citation, Field, Grid, Input, Panel, Select, Spinner,
  Textarea,
} from '../../ui/nop/kit.jsx';

const when = (value) => (value ? new Date(value).toLocaleString() : '-');
const crumb = (...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, ...items]} />
);
const tone = (status) => {
  if (status === 'Active' || status === 'Final' || status === 'Ready' || status === 'Passed' || status === 'Match') return 'success';
  if (status === 'Retired' || status === 'Disposed' || status === 'Failed' || status === 'Mismatch' || status === 'Expired') return 'warning';
  return 'default';
};

const post = (path, body) => api.post(path, body ?? {})
  .catch((err) => err.data ?? { ok: false, message: err.message });

export function AdminDocumentTemplates() {
  const [templates, setTemplates] = useState(null);
  const [tokens, setTokens] = useState(null);
  const [notice, setNotice] = useState(null);
  const [draft, setDraft] = useState({
    code: '', documentType: '', language: '', body: '', requiredTokens: '', formats: 'PDF',
    watermarkText: '', qrEnabled: 'no',
  });
  const [preview, setPreview] = useState(null);

  const load = useCallback(() => {
    api.get('/documents/templates').then(setTemplates).catch(() => setTemplates({ templates: [] }));
    api.get('/documents/tokens').then(setTokens).catch(() => setTokens({ native: [], providers: [] }));
  }, []);
  useEffect(() => { load(); }, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  return (
    <AdminPage
      title="Document templates"
      intro="The letterhead and the wording of every document the shop produces: what it says, in which language, and which fields it fills in."
    >
      {crumb({ label: 'Content management' }, { label: 'Document templates' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      <Alert tone="info">
        A template may only use fields the system knows. The library that turns a template into a
        PDF has not been chosen yet, so a document is laid out and kept, and the file itself is
        produced once that choice is made.
      </Alert>
      {templates === null ? <Spinner /> : null}

      <Panel title={`Templates (${(templates?.templates ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Template', render: (row) => row.code },
            { header: 'For', render: (row) => row.documentType },
            { header: 'Kind', render: (row) => (row.transactionType ?? 'any') },
            { header: 'Language', render: (row) => (row.language ?? 'the store default') },
            { header: 'Formats', render: (row) => (row.formats ?? []).join(', ') },
            { header: 'Watermark', render: (row) => (row.watermarkText ?? '-') },
            { header: 'QR code', render: (row) => (row.qrEnabled ? 'yes' : 'no') },
            { header: 'State', render: (row) => <Badge tone={tone(row.status)}>{row.status}</Badge> },
            {
              header: '',
              render: (row) => (
                <div className="flex flex-wrap gap-2">
                  {row.status !== 'Active' ? (
                    <Button onClick={async () => say(
                      await post('/documents/templates/activate', { templateId: row.id }),
                      'The template is in use. The one it replaces has been retired.',
                    )}
                    >
                      Put in use
                    </Button>
                  ) : (
                    <Button variant="secondary" onClick={async () => say(
                      await post('/documents/templates/retire', { templateId: row.id }),
                      'The template has been retired.',
                    )}
                    >
                      Retire
                    </Button>
                  )}
                  <Button variant="secondary" onClick={async () => {
                    const res = await post('/documents/generate', {
                      documentType: row.documentType, templateCode: row.code,
                    });
                    setPreview(res);
                  }}
                  >
                    Preview
                  </Button>
                </div>
              ),
            },
          ]}
          rows={templates?.templates ?? []}
          empty="No template is configured."
        />
      </Panel>

      {preview ? (
        <Panel title="Preview with a sample record">
          {preview.ok === true ? (
            <>
              <pre className="whitespace-pre-wrap text-sm bg-gray-50 dark:bg-gray-800 p-4 rounded">
                {preview.text}
              </pre>
              <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
                {`Language: ${preview.language}. `}
                {preview.rightToLeft ? 'Laid out right to left. ' : ''}
                {preview.watermark ? `Watermark: ${preview.watermark}. ` : ''}
                {preview.qr ? 'Carries a QR code with its verification address.' : ''}
              </p>
            </>
          ) : (
            <Alert tone="warning">{preview.message ?? 'The preview could not be produced.'}</Alert>
          )}
        </Panel>
      ) : null}

      <Panel title="Add a template">
        <div className="grid gap-4 md:grid-cols-3">
          <Field label="Code">
            <Input aria-label="Code" value={draft.code} onChange={(e) => setDraft({ ...draft, code: e.target.value })} />
          </Field>
          <Field label="For which document">
            <Input aria-label="For which document" value={draft.documentType} onChange={(e) => setDraft({ ...draft, documentType: e.target.value })} />
          </Field>
          <Field label="Language" hint="Leave it empty for the store default.">
            <Input aria-label="Language" value={draft.language} onChange={(e) => setDraft({ ...draft, language: e.target.value })} />
          </Field>
          <Field label="Formats" hint="PDF is always produced.">
            <Input aria-label="Formats" value={draft.formats} onChange={(e) => setDraft({ ...draft, formats: e.target.value })} />
          </Field>
          <Field label="Fields that must have a value">
            <Input aria-label="Fields that must have a value" value={draft.requiredTokens} onChange={(e) => setDraft({ ...draft, requiredTokens: e.target.value })} />
          </Field>
          <Field label="Watermark">
            <Input aria-label="Watermark" value={draft.watermarkText} onChange={(e) => setDraft({ ...draft, watermarkText: e.target.value })} />
          </Field>
        </div>
        <Field label="What the document says" hint="Use the fields listed below, for example %Order.OrderNumber%.">
          <Textarea aria-label="What the document says" rows={5} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} />
        </Field>
        <div className="grid gap-4 md:grid-cols-3 items-end mt-4">
          <Field label="Carry a QR code">
            <Select aria-label="Carry a QR code" value={draft.qrEnabled} onChange={(e) => setDraft({ ...draft, qrEnabled: e.target.value })}>
              <option value="no">No</option>
              <option value="yes">Yes</option>
            </Select>
          </Field>
          <Button onClick={async () => say(
            await post('/documents/templates', {
              code: draft.code,
              documentType: draft.documentType,
              language: draft.language || null,
              body: draft.body,
              formats: draft.formats.split(',').map((f) => f.trim()).filter(Boolean),
              requiredTokens: draft.requiredTokens.split(',').map((t) => t.trim()).filter(Boolean),
              watermarkText: draft.watermarkText || null,
              qrEnabled: draft.qrEnabled === 'yes',
            }),
            'The template is saved as a draft. Put it in use when it is ready.',
          )}
          >
            Save the template
          </Button>
        </div>
      </Panel>

      <Panel title={`Fields a template may use (${(tokens?.all ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Field', render: (row) => row.token },
            { header: 'Supplied by', render: (row) => `${row.feature} (${row.area})` },
            { header: 'Name', render: (row) => row.name },
          ]}
          rows={tokens?.providers ?? []}
          empty="Only the standard fields are available."
        />
        <Citation>
          {`The standard fields of the shop: ${(tokens?.native ?? []).slice(0, 10).join(', ')}${(tokens?.native ?? []).length > 10 ? ' and more' : ''}.`}
        </Citation>
      </Panel>
    </AdminPage>
  );
}

export function AdminDocumentRepository() {
  const [search, setSearch] = useState({
    documentType: '', number: '', ownerEmail: '', entityType: '', entityId: '', language: '',
    dateFrom: '', dateTo: '', contentText: '',
  });
  const [found, setFound] = useState(null);
  const [holds, setHolds] = useState(null);
  const [detail, setDetail] = useState(null);
  const [notice, setNotice] = useState(null);
  const [hold, setHold] = useState({ scope: 'document', reason: '' });

  const load = useCallback(() => {
    const query = Object.entries(search)
      .filter(([, v]) => v !== '')
      .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
      .join('&');
    api.get(`/documents/documents${query ? `?${query}` : ''}`)
      .then(setFound).catch((err) => setFound(err.data ?? { documents: [], count: 0 }));
    api.get('/documents/legal-holds').then(setHolds).catch(() => setHolds({ holds: [] }));
  }, [search]);
  useEffect(() => { load(); }, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  const open = useCallback(async (id) => {
    const rows = await api.get(`/documents/documents/${id}/versions`)
      .catch(() => ({ versions: [], current: null }));
    setDetail({ id, ...rows });
  }, []);

  return (
    <AdminPage
      title="Documents"
      intro="Every document the shop has produced or received, with its versions, who may see it and whether it is still exactly as it was stored."
    >
      {crumb({ label: 'Sales' }, { label: 'Documents' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {found === null ? <Spinner /> : null}
      {found?.denied === true ? (
        <Alert tone="warning">{found.message ?? 'You cannot see documents.'}</Alert>
      ) : null}

      <Panel title="Find a document">
        <div className="grid gap-4 md:grid-cols-4">
          <Field label="Kind of document">
            <Input aria-label="Kind of document" value={search.documentType} onChange={(e) => setSearch({ ...search, documentType: e.target.value })} />
          </Field>
          <Field label="Number">
            <Input aria-label="Number" value={search.number} onChange={(e) => setSearch({ ...search, number: e.target.value })} />
          </Field>
          <Field label="Owner">
            <Input aria-label="Owner" value={search.ownerEmail} onChange={(e) => setSearch({ ...search, ownerEmail: e.target.value })} />
          </Field>
          <Field label="Language">
            <Input aria-label="Language" value={search.language} onChange={(e) => setSearch({ ...search, language: e.target.value })} />
          </Field>
          <Field label="Belongs to">
            <Input aria-label="Belongs to" value={search.entityType} onChange={(e) => setSearch({ ...search, entityType: e.target.value })} />
          </Field>
          <Field label="Its reference">
            <Input aria-label="Its reference" value={search.entityId} onChange={(e) => setSearch({ ...search, entityId: e.target.value })} />
          </Field>
          <Field label="From">
            <Input aria-label="From" type="date" value={search.dateFrom} onChange={(e) => setSearch({ ...search, dateFrom: e.target.value })} />
          </Field>
          <Field label="To">
            <Input aria-label="To" type="date" value={search.dateTo} onChange={(e) => setSearch({ ...search, dateTo: e.target.value })} />
          </Field>
          <Field label="A word inside the document">
            <Input aria-label="A word inside the document" value={search.contentText} onChange={(e) => setSearch({ ...search, contentText: e.target.value })} />
          </Field>
        </div>
        {found?.content?.notSearchable?.length > 0 ? (
          <Citation>
            Scanned images can only be searched once they have been read, which the reading
            service does.
          </Citation>
        ) : null}
      </Panel>

      <Panel title={`Documents (${found?.count ?? 0})`}>
        <Grid
          columns={[
            { header: 'Document', render: (row) => row.id },
            { header: 'Kind', render: (row) => row.documentType },
            { header: 'Number', render: (row) => (row.number ?? '-') },
            { header: 'Belongs to', render: (row) => (row.entityType ? `${row.entityType} ${row.entityId ?? ''}` : '-') },
            { header: 'Language', render: (row) => (row.language ?? '-') },
            { header: 'Version', render: (row) => (row.currentVersion?.number ?? '-') },
            { header: 'State', render: (row) => <Badge tone={tone(row.status)}>{row.status}</Badge> },
            {
              header: '',
              render: (row) => (
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" onClick={() => open(row.id)}>Open</Button>
                  <Button variant="secondary" onClick={async () => say(
                    await post('/documents/documents/delete', { documentRecordId: row.id }),
                    'The document has been removed.',
                  )}
                  >
                    Delete
                  </Button>
                </div>
              ),
            },
          ]}
          rows={found?.documents ?? []}
          empty="No document matches."
        />
      </Panel>

      {detail ? (
        <Panel title={`Document ${detail.id}`}>
          <Grid
            columns={[
              { header: 'Version', render: (row) => row.number },
              { header: 'Format', render: (row) => row.format },
              { header: 'Fingerprint', render: (row) => String(row.hash ?? '').slice(0, 16) },
              { header: 'Last check', render: (row) => (row.lastIntegrityResult ? <Badge tone={tone(row.lastIntegrityResult)}>{row.lastIntegrityResult}</Badge> : 'not checked') },
              { header: 'Signed', render: (row) => (row.signed ? (row.signer ?? 'yes') : 'no') },
              { header: 'Stored', render: (row) => when(row.createdOnUtc) },
              {
                header: '',
                render: (row) => (
                  <div className="flex flex-wrap gap-2">
                    <Button variant="secondary" onClick={async () => say(
                      await post('/documents/verify-version', { versionId: row.id }),
                      'The document has been checked against its fingerprint.',
                    )}
                    >
                      Check
                    </Button>
                    <Button variant="secondary" onClick={async () => say(
                      await post('/documents/download', { versionId: row.id }),
                      'The file has been prepared, with its watermark if one applies.',
                    )}
                    >
                      Download
                    </Button>
                  </div>
                ),
              },
            ]}
            rows={detail.versions ?? []}
            empty="No version."
          />
          <div className="grid gap-4 md:grid-cols-3 items-end mt-4">
            <Field label="Why hold it">
              <Input aria-label="Why hold it" value={hold.reason} onChange={(e) => setHold({ ...hold, reason: e.target.value })} />
            </Field>
            <Button variant="secondary" onClick={async () => say(
              await post('/documents/legal-holds', {
                scope: 'document', documentRecordId: detail.id, reason: hold.reason,
              }),
              'The document is held and cannot be deleted until the hold is lifted.',
            )}
            >
              Hold this document
            </Button>
            <Button variant="secondary" onClick={async () => say(
              await post('/documents/sign', { documentRecordId: detail.id }),
              'The document has been signed and the signed copy is now the current version.',
            )}
            >
              Sign it
            </Button>
          </div>
        </Panel>
      ) : null}

      <Panel title={`Holds (${(holds?.holds ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Hold', render: (row) => row.id },
            { header: 'Covers', render: (row) => row.scope },
            { header: 'What', render: (row) => (row.documentRecordId ?? row.documentType ?? `${row.entityType} ${row.entityId ?? ''}`) },
            { header: 'Why', render: (row) => row.reason },
            { header: 'Placed', render: (row) => when(row.placedOnUtc) },
            { header: 'State', render: (row) => <Badge tone={row.status === 'Active' ? 'warning' : 'default'}>{row.status}</Badge> },
            {
              header: '',
              render: (row) => (row.status === 'Active' ? (
                <Button variant="secondary" onClick={async () => say(
                  await post('/documents/legal-holds/release', { holdId: row.id }),
                  'The hold is lifted and the normal retention applies again.',
                )}
                >
                  Lift
                </Button>
              ) : null),
            },
          ]}
          rows={holds?.holds ?? []}
          empty="Nothing is held."
        />
      </Panel>

      <Button variant="secondary" onClick={async () => say(
        await post('/documents/integrity-task', {}),
        'Every current document has been checked against its fingerprint.',
      )}
      >
        Check every document now
      </Button>
    </AdminPage>
  );
}

export function AdminDocumentReview() {
  const [queue, setQueue] = useState(null);
  const [exports, setExports] = useState(null);
  const [notice, setNotice] = useState(null);
  const [filter, setFilter] = useState({ documentType: '', dateFrom: '', dateTo: '' });

  const load = useCallback(() => {
    api.get('/documents/review-queue').then(setQueue).catch(() => setQueue({ documents: [] }));
    api.get('/documents/exports').then(setExports).catch(() => setExports({ exports: [] }));
  }, []);
  useEffect(() => { load(); }, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  return (
    <AdminPage
      title="Document review and compliance exports"
      intro="The documents waiting for someone to read and approve them, and the packages you hand to an auditor."
    >
      {crumb({ label: 'System' }, { label: 'Document review and exports' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {queue === null ? <Spinner /> : null}

      <Panel title={`Waiting for review (${(queue?.documents ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Document', render: (row) => row.id },
            { header: 'Kind', render: (row) => row.documentType },
            { header: 'Number', render: (row) => (row.number ?? '-') },
            { header: 'Written by', render: (row) => (row.createdBy ?? '-') },
            { header: 'By the assistant', render: (row) => (row.aiGenerated ? 'yes' : 'no') },
            { header: 'State', render: (row) => <Badge tone={tone(row.status)}>{row.status}</Badge> },
          ]}
          rows={queue?.documents ?? []}
          empty="Nothing is waiting for review."
        />
        <Citation>
          A reviewer approves or returns a document from the approvals queue, where every approval
          in the shop is handled. A returned document goes back to its author with the reason.
        </Citation>
      </Panel>

      <Panel title={`Compliance exports (${(exports?.exports ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Export', render: (row) => row.id },
            { header: 'Asked for', render: (row) => when(row.requestedOnUtc) },
            { header: 'By', render: (row) => (row.requestedBy ?? '-') },
            { header: 'Documents', render: (row) => (row.documents ?? 0) },
            { header: 'Package fingerprint', render: (row) => String(row.packageHash ?? '').slice(0, 16) },
            { header: 'Available until', render: (row) => (row.expiresOnUtc ? when(row.expiresOnUtc) : 'no period set') },
            { header: 'State', render: (row) => <Badge tone={tone(row.status)}>{row.status}</Badge> },
            {
              header: '',
              render: (row) => (row.status === 'Ready' ? (
                <Button variant="secondary" onClick={async () => say(
                  await post('/documents/exports/download', { exportId: row.id }),
                  'The package is ready for you to take.',
                )}
                >
                  Download
                </Button>
              ) : null),
            },
          ]}
          rows={exports?.exports ?? []}
          empty="No export has been run."
        />
        <div className="grid gap-4 md:grid-cols-4 items-end mt-4">
          <Field label="Kind of document">
            <Input aria-label="Kind of document" value={filter.documentType} onChange={(e) => setFilter({ ...filter, documentType: e.target.value })} />
          </Field>
          <Field label="From">
            <Input aria-label="From" type="date" value={filter.dateFrom} onChange={(e) => setFilter({ ...filter, dateFrom: e.target.value })} />
          </Field>
          <Field label="To">
            <Input aria-label="To" type="date" value={filter.dateTo} onChange={(e) => setFilter({ ...filter, dateTo: e.target.value })} />
          </Field>
          <Button onClick={async () => say(
            await post('/documents/exports', {
              documentType: filter.documentType || null,
              dateFrom: filter.dateFrom || null,
              dateTo: filter.dateTo || null,
            }),
            'The package is being built. It holds each document, a list of what is in it, a fingerprint per file and who touched each one.',
          )}
          >
            Run an export
          </Button>
        </div>
        <Button variant="secondary" className="mt-4" onClick={async () => say(
          await post('/documents/exports/expiry-task', {}),
          'Packages past their availability date have been deleted.',
        )}
        >
          Clear the old packages
        </Button>
      </Panel>
    </AdminPage>
  );
}

export function AdminDocumentRequirements() {
  const [requirements, setRequirements] = useState(null);
  const [validations, setValidations] = useState(null);
  const [notice, setNotice] = useState(null);
  const [draft, setDraft] = useState({
    processCode: '', documentType: '', mandatory: 'yes', allowedFormats: 'pdf', maxSizeKb: '4096',
    expiryRequired: 'no',
  });

  const load = useCallback(() => {
    api.get('/documents/requirements').then(setRequirements).catch(() => setRequirements({ requirements: [] }));
    api.get('/documents/validations').then(setValidations).catch(() => setValidations({ validations: [] }));
  }, []);
  useEffect(() => { load(); }, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  return (
    <AdminPage
      title="Document requirements"
      intro="Which papers each process asks for, and what happened when someone sent one in."
    >
      {crumb({ label: 'Configuration' }, { label: 'Document requirements' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {requirements === null ? <Spinner /> : null}

      <Panel title={`Requirements (${(requirements?.requirements ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Process', render: (row) => row.processCode },
            { header: 'Document', render: (row) => row.documentType },
            { header: 'Needed', render: (row) => (row.mandatory ? 'must have' : 'optional') },
            { header: 'Formats', render: (row) => (row.allowedFormats ?? []).join(', ') },
            { header: 'Largest file', render: (row) => `${row.maxSizeKb} KB` },
            { header: 'Valid date needed', render: (row) => (row.expiryRequired ? 'yes' : 'no') },
          ]}
          rows={requirements?.requirements ?? []}
          empty="No requirement is configured."
        />
        <div className="grid gap-4 md:grid-cols-3 mt-4">
          <Field label="Process">
            <Input aria-label="Process" value={draft.processCode} onChange={(e) => setDraft({ ...draft, processCode: e.target.value })} />
          </Field>
          <Field label="Document">
            <Input aria-label="Document" value={draft.documentType} onChange={(e) => setDraft({ ...draft, documentType: e.target.value })} />
          </Field>
          <Field label="Needed">
            <Select aria-label="Needed" value={draft.mandatory} onChange={(e) => setDraft({ ...draft, mandatory: e.target.value })}>
              <option value="yes">Must have</option>
              <option value="no">Optional</option>
            </Select>
          </Field>
          <Field label="Formats">
            <Input aria-label="Formats" value={draft.allowedFormats} onChange={(e) => setDraft({ ...draft, allowedFormats: e.target.value })} />
          </Field>
          <Field label="Largest file in KB">
            <Input aria-label="Largest file in KB" value={draft.maxSizeKb} onChange={(e) => setDraft({ ...draft, maxSizeKb: e.target.value })} />
          </Field>
          <Field label="Valid date needed">
            <Select aria-label="Valid date needed" value={draft.expiryRequired} onChange={(e) => setDraft({ ...draft, expiryRequired: e.target.value })}>
              <option value="no">No</option>
              <option value="yes">Yes</option>
            </Select>
          </Field>
        </div>
        <Button className="mt-4" onClick={async () => say(
          await post('/documents/requirements', {
            processCode: draft.processCode,
            documentType: draft.documentType,
            mandatory: draft.mandatory === 'yes',
            allowedFormats: draft.allowedFormats.split(',').map((f) => f.trim()).filter(Boolean),
            maxSizeKb: Number(draft.maxSizeKb || 0),
            expiryRequired: draft.expiryRequired === 'yes',
          }),
          'The requirement is saved. The file rules are applied by the upload policy.',
        )}
        >
          Save the requirement
        </Button>
        <Citation>
          Which file types and sizes are allowed, and the virus scan, are decided by the upload
          policy of the shop, not here.
        </Citation>
      </Panel>

      <Panel title={`Documents sent in (${(validations?.validations ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Process', render: (row) => row.processCode },
            { header: 'Document', render: (row) => row.documentType },
            { header: 'From the vault', render: (row) => (row.fromVault ? 'yes' : 'no') },
            { header: 'Read fields', render: (row) => (row.extractedFields ? Object.keys(row.extractedFields).join(', ') : 'not read') },
            {
              header: 'Checks',
              render: (row) => ((row.comparison ?? []).length === 0
                ? '-'
                : (row.comparison ?? []).map((c) => `${c.field}: ${c.result}`).join(', ')),
            },
            { header: 'Why a person looks at it', render: (row) => (row.reasons ?? []).join('; ') },
            { header: 'State', render: (row) => <Badge tone={tone(row.status)}>{row.status}</Badge> },
          ]}
          rows={validations?.validations ?? []}
          empty="Nothing has been sent in yet."
        />
        <Citation>
          A field the reading service could not read, or that does not match, never rejects a
          document on its own: a person decides.
        </Citation>
      </Panel>
    </AdminPage>
  );
}

export function AdminExportDocumentSet() {
  const [orderId, setOrderId] = useState('');
  const [set, setSet] = useState(null);
  const [notice, setNotice] = useState(null);
  const [authority, setAuthority] = useState({
    reference: '', issuingBody: '', issueDate: '',
  });

  const load = useCallback(async () => {
    if (!orderId) { setSet(null); return; }
    const out = await api.get(`/documents/export-set/${orderId}`)
      .catch((err) => err.data ?? { ok: false });
    setSet(out);
  }, [orderId]);
  useEffect(() => { load(); }, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  return (
    <AdminPage
      title="Export papers"
      intro="The four papers an export shipment needs, and which of them are still missing."
    >
      {crumb({ label: 'Sales' }, { label: 'Export papers' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}

      <Panel title="Choose an order">
        <div className="grid gap-4 md:grid-cols-3 items-end">
          <Field label="Order">
            <Input aria-label="Order" value={orderId} onChange={(e) => setOrderId(e.target.value)} />
          </Field>
        </div>
      </Panel>

      {set?.ok === true ? (
        <>
          <Panel title="The set">
            <Grid
              columns={[
                { header: 'Paper', render: (row) => row.name },
                { header: 'There', render: (row) => (row.present ? <Badge tone="success">yes</Badge> : <Badge tone="warning">missing</Badge>) },
                {
                  header: 'Details',
                  render: (row) => (row.detail
                    ? Object.entries(row.detail).filter(([, v]) => v !== null)
                      .map(([k, v]) => `${k}: ${v}`).join(', ')
                    : '-'),
                },
              ]}
              rows={set.documents ?? []}
              empty="-"
            />
            {set.complete === false ? (
              <Alert tone="warning">{set.message}</Alert>
            ) : <Alert tone="success">The set is complete.</Alert>}
            <Citation>Prototype default - decision DOC-LIB pending</Citation>
          </Panel>

          <Panel title="Produce or record a paper">
            <div className="flex flex-wrap gap-2">
              <Button onClick={async () => say(
                await post('/documents/export-set/commercial-invoice', { orderId: Number(orderId) }),
                'The commercial invoice has been produced, with the delivery term, the tariff codes and the countries of origin.',
              )}
              >
                Commercial invoice
              </Button>
              <Button onClick={async () => say(
                await post('/documents/export-set/packing-list', { orderId: Number(orderId) }),
                'The packing list has been produced from the shipment.',
              )}
              >
                Packing list
              </Button>
              <Button variant="secondary" onClick={async () => say(
                await post('/documents/export-set/certificate-of-origin', { orderId: Number(orderId) }),
                'The certificate of origin has been produced from your own template.',
              )}
              >
                Certificate of origin
              </Button>
            </div>
            <div className="grid gap-4 md:grid-cols-4 items-end mt-6">
              <Field label="Reference number">
                <Input aria-label="Reference number" value={authority.reference} onChange={(e) => setAuthority({ ...authority, reference: e.target.value })} />
              </Field>
              <Field label="Issued by">
                <Input aria-label="Issued by" value={authority.issuingBody} onChange={(e) => setAuthority({ ...authority, issuingBody: e.target.value })} />
              </Field>
              <Field label="Issued on">
                <Input aria-label="Issued on" type="date" value={authority.issueDate} onChange={(e) => setAuthority({ ...authority, issueDate: e.target.value })} />
              </Field>
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" onClick={async () => say(
                  await post('/documents/export-set/certificate-of-origin', {
                    orderId: Number(orderId),
                    issuedByAuthority: true,
                    reference: authority.reference,
                    issuingBody: authority.issuingBody,
                    issueDate: authority.issueDate || null,
                  }),
                  'The authority certificate has been recorded.',
                )}
                >
                  Record a certificate of origin
                </Button>
                <Button variant="secondary" onClick={async () => say(
                  await post('/documents/export-set/phytosanitary', {
                    orderId: Number(orderId),
                    reference: authority.reference,
                    issuingAuthority: authority.issuingBody,
                    issueDate: authority.issueDate || null,
                  }),
                  'The plant health certificate has been recorded. We do not issue it ourselves.',
                )}
                >
                  Record a plant health certificate
                </Button>
              </div>
            </div>
          </Panel>
        </>
      ) : null}
    </AdminPage>
  );
}
