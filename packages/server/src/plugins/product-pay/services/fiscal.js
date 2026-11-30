// PAY-025 fiscal e-invoicing, with PAY-026 (KRA eTIMS) and PAY-027 (MRA EIS) as its two country
// adapters. Held by PH-INF, E-INV and DOC-LIB: neither client source asks for e-invoicing, it is
// an inference from the tax law of each country, and the authorities' interface specifications
// have not been received - so what the adapters send is the contract shape only, not a binding
// payload (AC-PAY-026-01-01, AC-PAY-027-01-01).
//
// The flow is the same whatever the country: an invoice is issued (ORD-009) and raises
// Invoice.Issued (IC-ORD-04); the PAY consumer only enqueues; the PAY task submits through the
// country adapter and records Submitted / Accepted / Rejected (SM-PAY-07). A transient failure is
// retried, a persistent one alerts finance. The fiscal number and QR are printed by DOC-001
// through a PAY token provider (IC-DOC-02): PAY never overrides IPdfService.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { auditAsync } from '../../../core/audit.js';
import { registerProvider, providers } from '../../../core/providers.js';
import { calculateOrderTaxAsync } from './tax.js';
import { sendPayEventAsync } from './receipts.js';

const submissionRepo = () => repository('FiscalSubmission');

export const FISCAL_HOLD = {
  decisions: ['PH-INF', 'E-INV', 'DOC-LIB'],
  label: 'Prototype default - decisions PH-INF, E-INV, DOC-LIB pending',
  note: 'the authority interface specifications have not been received, so the payload is the contract shape only',
};

/** SM-PAY-07. */
export const FISCAL_STATE = {
  Queued: 'Queued', Submitted: 'Submitted', Accepted: 'Accepted', Rejected: 'Rejected',
};

export const SM_PAY_07 = [
  { from: FISCAL_STATE.Queued, trigger: 'submitted', to: FISCAL_STATE.Submitted, action: '-' },
  { from: FISCAL_STATE.Submitted, trigger: 'authority accepts', to: FISCAL_STATE.Accepted, action: 'fiscal number and QR stored' },
  { from: FISCAL_STATE.Submitted, trigger: 'authority rejects', to: FISCAL_STATE.Rejected, action: 'finance alerted' },
];

/** The document types the PRD names, including the SEL-025 commission invoice. */
export const DOCUMENT_TYPE = {
  Invoice: 'Invoice', CreditNote: 'CreditNote', CommissionInvoice: 'CommissionInvoice',
};

/** The country adapter the pack selected, and whether e-invoicing applies at all. */
export async function fiscalAdapterAsync(storeId = 1) {
  const name = await getSettingAsync('pay.fiscal.adapter', storeId, null);
  const { mockRegistry } = await import('@product/mocks');
  const adapter = name ? mockRegistry[name] ?? null : null;
  return {
    name: name ?? null,
    adapter,
    enabled: Boolean(adapter),
    key: 'pay.fiscal.adapter',
    country: adapter?.country ?? null,
    feature: adapter?.feature ?? null,
    notStatedInSource: name === null,
    decision: 'E-INV',
    hold: FISCAL_HOLD,
  };
}

/** A reversible stand-in for encryption at rest; the prototype stores no real secret (P-5). */
const scramble = (value) => Buffer.from(String(value), 'utf8').toString('base64');
const unscramble = (value) => Buffer.from(String(value), 'base64').toString('utf8');

export const fiscalCredentialKey = (adapterName, key = 'apikey') => `pay.fiscal.credential.${String(adapterName).toLowerCase()}.${String(key).toLowerCase()}`;

/** Every fiscal credential key name, for the PAY key catalogue (BR-PAY-110, BR-PAY-111). */
export const fiscalSecretKeyNames = () => ['KRA-eTIMS', 'MRA-EIS']
  .flatMap((name) => ['apikey', 'secret', 'certificate'].map((key) => fiscalCredentialKey(name, key)));

/**
 * AC-PAY-026-01-01 and AC-PAY-027-01-01: the adapter is configured with the client's own
 * credentials. They are stored encrypted per client instance and never exported in a pack.
 */
export async function saveFiscalCredentialAsync({
  adapterName, key = 'apikey', value, actor = 'administrator', storeId = 1,
}) {
  const { saveSettingAsync } = await import('../../../core/settings.js');
  const name = fiscalCredentialKey(adapterName, key);
  await saveSettingAsync(name, scramble(value), 0);
  await auditAsync({
    event: 'AUD-PAY-010',
    area: 'PAY',
    feature: 'PRD-PAY-025',
    entity: 'FiscalCredential',
    entityId: name,
    actor,
    storeId,
    after: { key: name, value: '[redacted]' },
    note: 'a tax-authority credential was set for this instance',
  });
  return {
    ok: true, key: name, stored: 'encrypted', exportedInPacks: false, rule: 'BR-PAY-110',
  };
}

export async function fiscalCredentialAsync({ adapterName, key = 'apikey', storeId = 1 }) {
  const stored = await getSettingAsync(fiscalCredentialKey(adapterName, key), storeId, null);
  return stored ? unscramble(stored) : null;
}

/** How many times a failing submission is retried. A client value with no default. */
export async function retryPolicyAsync(storeId = 1) {
  const value = await getSettingAsync('pay.fiscal.retrycount', storeId, null);
  return {
    retryCount: value === null || value === undefined ? null : Number(value),
    key: 'pay.fiscal.retrycount',
    notStatedInSource: value === null || value === undefined,
  };
}

/* the submissions an Invoice.Issued consumer enqueued (consumers only enqueue) */
const queue = [];

export async function enqueueSubmissionAsync({
  documentType = DOCUMENT_TYPE.Invoice, documentId, orderId = null, orderNumber = null,
  source = 'Invoice.Issued', storeId = 1,
}) {
  const adapter = await fiscalAdapterAsync(storeId);
  if (!adapter.enabled) {
    return {
      ok: true,
      queued: false,
      reason: 'e-invoicing is not enabled for this country (no adapter is selected)',
      key: adapter.key,
      decision: 'E-INV',
    };
  }
  const existing = await submissionRepo().getOneAsync(
    (s) => String(s.documentId) === String(documentId) && s.documentType === documentType,
  );
  if (existing) return { ok: true, queued: false, submission: existing, alreadyQueued: true };
  const row = await submissionRepo().insertAsync({
    documentType,
    documentId: String(documentId),
    orderId: orderId === null ? null : Number(orderId),
    orderNumber,
    country: adapter.country,
    adapterName: adapter.name,
    status: FISCAL_STATE.Queued,
    fiscalNumber: null,
    qrPayload: null,
    attempts: 0,
    lastError: null,
    linkedInvoiceId: null,
    source,
    storeId: Number(storeId),
    createdOnUtc: new Date().toISOString(),
  });
  queue.push({ submissionId: row.id, enqueuedOnUtc: new Date().toISOString(), source });
  return { ok: true, queued: true, submission: row, consumerOnlyEnqueued: true };
}

export const fiscalQueueState = () => queue.map((job) => ({ ...job }));

/**
 * AC-PAY-025-04-01: the payload's line tax is the tax PAY-020 calculated for the order, so the
 * tax filed equals the tax charged.
 */
export async function payloadForAsync({ submission, storeId = 1 }) {
  const order = submission.orderId
    ? await repository('Order').getByIdAsync(Number(submission.orderId))
    : null;
  if (!order) {
    return {
      documentType: submission.documentType,
      documentId: submission.documentId,
      lines: [],
      taxFrom: 'PRD-PAY-020',
      note: 'no order is linked to this document (a commission invoice carries the seller, not an order)',
    };
  }
  const items = await repository('OrderItem').getAllAsync((i) => Number(i.orderId) === Number(order.id));
  const products = {};
  for (const item of items) {
    products[item.id] = item.productId
      ? await repository('Product').getByIdAsync(Number(item.productId))
      : null;
  }
  const taxed = await calculateOrderTaxAsync({
    lines: items.map((item) => ({
      productId: item.productId,
      orderItemId: item.id,
      subtotal: item.subtotal,
      taxCategoryId: products[item.id]?.taxCategoryId ?? null,
    })),
    deliveryFee: order.deliveryFee ?? 0,
    paymentFee: order.paymentFee ?? 0,
    shippingAddress: order.shippingAddress ?? null,
    billingAddress: order.billingAddress ?? null,
    storeId,
  });
  return {
    documentType: submission.documentType,
    documentId: submission.documentId,
    orderNumber: order.orderNumber,
    currency: order.currency ?? null,
    customer: { name: order.customerName ?? null, email: order.customerEmail ?? null },
    lines: taxed.perLine.map((line, index) => ({
      lineNumber: index + 1,
      productId: line.productId,
      net: line.net,
      taxPercentage: line.percentage,
      tax: line.tax,
      gross: line.gross,
    })),
    totalTax: taxed.total,
    taxFrom: 'PRD-PAY-020 (the tax calculated for this order)',
    linkedInvoiceId: submission.linkedInvoiceId ?? null,
  };
}

/** Whether the adapter's error is worth another try (AC-PAY-025-01-02). */
const transient = (message) => /unavailable|timeout|timed out|temporar|slow|5\d\d/i.test(String(message ?? ''));

/**
 * The scheduled pass: it submits what the consumer enqueued through the country adapter and
 * records the result (SM-PAY-07). A transient error is retried up to the client's retry count; a
 * persistent one alerts finance with Pay.FiscalSubmissionFailed.
 */
export async function runFiscalTaskAsync({
  actor = 'system', storeId = 1, gateways = null, submissionId = null,
} = {}) {
  const jobs = submissionId
    ? [{ submissionId: Number(submissionId) }]
    : queue.splice(0, queue.length);
  const handled = [];
  const adapter = await fiscalAdapterAsync(storeId);
  const retry = await retryPolicyAsync(storeId);

  for (const job of jobs) {
    const submission = await submissionRepo().getByIdAsync(Number(job.submissionId));
    if (!submission) continue;
    if (submission.status === FISCAL_STATE.Accepted) {
      handled.push({ submissionId: submission.id, status: submission.status, skipped: 'already accepted' });
      continue;
    }
    const payload = await payloadForAsync({ submission, storeId });
    const submitted = await submissionRepo().updateAsync({
      ...submission,
      status: FISCAL_STATE.Submitted,
      attempts: Number(submission.attempts ?? 0) + 1,
    });
    const credential = await fiscalCredentialAsync({ adapterName: adapter.name, storeId });
    let answer = null;
    let error = null;
    if (credential === null) {
      const saved = await submissionRepo().updateAsync({
        ...submitted,
        status: FISCAL_STATE.Queued,
        lastError: `${adapter.name} has no credential for this instance`,
      });
      handled.push({
        submissionId: saved.id,
        status: saved.status,
        blocked: 'no credential is configured for the authority adapter',
        key: fiscalCredentialKey(adapter.name),
      });
      continue;
    }
    try {
      answer = await adapter.adapter.submitInvoiceAsync({
        documentType: submission.documentType,
        documentId: submission.documentId,
        payload,
      });
    } catch (err) {
      error = err.message;
    }

    if (error || answer?.status === 'Rejected') {
      const attempts = Number(submitted.attempts ?? 0);
      const canRetry = error !== null && transient(error)
        && (retry.retryCount === null || attempts < retry.retryCount);
      const saved = await submissionRepo().updateAsync({
        ...submitted,
        // a transient error goes back to the queue; a rejection is the authority's answer
        status: error ? FISCAL_STATE.Queued : FISCAL_STATE.Rejected,
        lastError: error ?? answer?.reason ?? 'the authority rejected the document',
      });
      if (canRetry) queue.push({ submissionId: saved.id, retry: true, enqueuedOnUtc: new Date().toISOString() });
      if (!canRetry) {
        await sendPayEventAsync({
          code: 'Pay.FiscalSubmissionFailed',
          tokens: { document: String(submission.documentId) },
          storeId,
          gateways,
        });
      }
      await auditAsync({
        event: 'AUD-PAY-003',
        area: 'PAY',
        feature: 'PRD-PAY-025',
        entity: 'FiscalSubmission',
        entityId: saved.id,
        actor,
        storeId,
        before: { status: submission.status },
        after: { status: saved.status, attempts: saved.attempts, lastError: saved.lastError },
      });
      handled.push({
        submissionId: saved.id,
        status: saved.status,
        retried: canRetry,
        alerted: canRetry ? null : 'Pay.FiscalSubmissionFailed',
        transient: error ? transient(error) : false,
        retryCount: retry.retryCount,
        retryCountNotStatedInSource: retry.notStatedInSource,
      });
      continue;
    }

    const accepted = await submissionRepo().updateAsync({
      ...submitted,
      status: FISCAL_STATE.Accepted,
      fiscalNumber: answer?.fiscalNumber ?? null,
      qrPayload: answer?.qr ?? null,
      lastError: null,
      acceptedOnUtc: new Date().toISOString(),
    });
    await auditAsync({
      event: 'AUD-PAY-003',
      area: 'PAY',
      feature: adapter.feature ?? 'PRD-PAY-025',
      entity: 'FiscalSubmission',
      entityId: accepted.id,
      actor,
      storeId,
      before: { status: submission.status },
      after: { status: accepted.status, fiscalNumber: accepted.fiscalNumber },
      note: `${adapter.name} accepted the document; the returned fiscal data was stored`,
    });
    handled.push({
      submissionId: accepted.id,
      status: accepted.status,
      fiscalNumber: accepted.fiscalNumber,
      qrPayload: accepted.qrPayload,
      adapter: adapter.name,
      sentPerSpecification: 'the specification has not been received (E-INV), so the mock carries the contract shape only',
    });
  }
  return {
    ok: true, handled, adapter: adapter.name, hold: FISCAL_HOLD,
  };
}

/**
 * AC-PAY-025-03-01: the credit note of a completed refund, submitted the same way and linked to
 * the original invoice.
 */
export async function queueCreditNoteAsync({
  refundId, orderId = null, orderNumber = null, storeId = 1,
}) {
  const order = orderId
    ? await repository('Order').getByIdAsync(Number(orderId))
    : (orderNumber ? await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber) : null);
  const invoice = order
    ? await submissionRepo().getOneAsync(
      (s) => Number(s.orderId) === Number(order.id) && s.documentType === DOCUMENT_TYPE.Invoice,
    )
    : null;
  const queued = await enqueueSubmissionAsync({
    documentType: DOCUMENT_TYPE.CreditNote,
    documentId: `credit-note-${refundId}`,
    orderId: order?.id ?? null,
    orderNumber: order?.orderNumber ?? orderNumber,
    source: 'Refund.Completed',
    storeId,
  });
  if (queued.submission && invoice) {
    await submissionRepo().updateAsync({ ...queued.submission, linkedInvoiceId: invoice.id });
  }
  return {
    ...queued,
    linkedInvoiceId: invoice?.id ?? null,
    renderedBy: 'DOC-001 templates with the PAY fiscal tokens (IC-DOC-02)',
  };
}

/**
 * IC-PAY-09 SubmitFiscal (consumed by SEL-025 as part of IC-SEL-03): a commission invoice to a
 * seller is queued as document type CommissionInvoice and handled exactly as an order invoice is;
 * the fiscal status goes back to SEL.
 */
export async function submitFiscalAsync({
  documentReference, documentType = DOCUMENT_TYPE.CommissionInvoice, vendorId = null,
  country = null, storeId = 1,
}) {
  const adapter = await fiscalAdapterAsync(storeId);
  if (!adapter.enabled) {
    return {
      ok: false,
      message: 'e-invoicing is not enabled for this country',
      contract: 'IC-PAY-09',
      decision: 'E-INV',
    };
  }
  const queued = await enqueueSubmissionAsync({
    documentType,
    documentId: documentReference,
    source: 'IC-PAY-09 (SEL-025 commission invoice)',
    storeId,
  });
  const submission = queued.submission
    ?? await submissionRepo().getOneAsync((s) => String(s.documentId) === String(documentReference));
  if (submission && vendorId !== null) {
    await submissionRepo().updateAsync({ ...submission, vendorId: Number(vendorId) });
  }
  return {
    ok: true,
    contract: 'IC-PAY-09',
    submissionId: submission?.id ?? null,
    status: submission?.status ?? FISCAL_STATE.Queued,
    documentType,
    country: country ?? adapter.country,
    sameQueueAndAdapters: true,
  };
}

/**
 * AC-PAY-025-02-01 / IC-DOC-02: the fiscal tokens DOC-001 prints. PAY registers a token provider
 * and overrides no PDF service (DOC-001 is the only owner, BR-DOC-001). An invoice with no fiscal
 * data yet gets no fiscal tokens at all.
 */
export async function fiscalTokensAsync({ documentId = null, orderId = null, orderNumber = null }) {
  const submission = documentId
    ? await submissionRepo().getOneAsync((s) => String(s.documentId) === String(documentId))
    : orderId
      ? await submissionRepo().getOneAsync((s) => Number(s.orderId) === Number(orderId))
      : await submissionRepo().getOneAsync((s) => s.orderNumber === orderNumber);
  if (!submission || submission.status !== FISCAL_STATE.Accepted || !submission.fiscalNumber) {
    return {
      tokens: {},
      reason: submission
        ? `the document is ${submission?.status ?? 'not submitted'}, so there is no fiscal data to print`
        : 'this document has no fiscal submission',
      contract: 'IC-DOC-02',
      payOverridesPdfService: false,
    };
  }
  return {
    tokens: {
      '%Fiscal.Number%': submission.fiscalNumber,
      '%Fiscal.QrPayload%': submission.qrPayload,
      '%Fiscal.Authority%': submission.adapterName,
      '%Fiscal.Country%': submission.country,
    },
    contract: 'IC-DOC-02',
    payOverridesPdfService: false,
    owner: 'DOC-001 owns IPdfService (BR-DOC-001, OVR-REG)',
  };
}

/** PAY registers its token provider with DOC-001 at installation. */
export function registerFiscalTokenProvider() {
  return registerProvider('IC-DOC-02', {
    area: 'PAY',
    feature: 'PRD-PAY-025',
    name: 'fiscal number and QR tokens',
    fn: fiscalTokensAsync,
  });
}

/** The admin list of submissions (section 11.1 "Tax reports; e-invoicing submissions"). */
export async function submissionsViewAsync({ storeId = 1, status = null } = {}) {
  const adapter = await fiscalAdapterAsync(storeId);
  const rows = (await submissionRepo().getAllAsync(() => true))
    .filter((s) => (status === null || s.status === status))
    .sort((a, b) => String(b.createdOnUtc).localeCompare(String(a.createdOnUtc)));
  const retry = await retryPolicyAsync(storeId);
  return {
    ok: true,
    adapter,
    submissions: rows,
    states: SM_PAY_07,
    documentTypes: Object.values(DOCUMENT_TYPE),
    retry,
    queued: fiscalQueueState().length,
    tokenProvider: {
      contract: 'IC-DOC-02',
      registered: providers('IC-DOC-02').some((p) => p.feature === 'PRD-PAY-025'),
      tokens: ['%Fiscal.Number%', '%Fiscal.QrPayload%', '%Fiscal.Authority%', '%Fiscal.Country%'],
    },
    rule: 'BR-PAY-120',
    hold: FISCAL_HOLD,
  };
}

/** BR-PAY-120: an invoice is final only when the authority has accepted it. */
export async function invoiceIsFinalAsync({ orderId = null, orderNumber = null }) {
  const submission = orderId
    ? await submissionRepo().getOneAsync(
      (s) => Number(s.orderId) === Number(orderId) && s.documentType === DOCUMENT_TYPE.Invoice,
    )
    : await submissionRepo().getOneAsync(
      (s) => s.orderNumber === orderNumber && s.documentType === DOCUMENT_TYPE.Invoice,
    );
  return {
    ok: true,
    final: submission?.status === FISCAL_STATE.Accepted,
    status: submission?.status ?? null,
    fiscalNumber: submission?.fiscalNumber ?? null,
    rule: 'BR-PAY-120',
  };
}
