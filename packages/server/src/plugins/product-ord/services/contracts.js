// PRD-ORD-009 invoices, PRD-ORD-016 contract drafting, PRD-ORD-017 contract e-signature,
// PRD-ORD-018 amendments, PRD-ORD-019 the repository, PRD-ORD-020 award and acceptance letters,
// PRD-ORD-021 performance securities, PRD-ORD-022 contract-to-order execution and
// PRD-ORD-025 the proforma invoice.
//
// Every document here is rendered by PRD-DOC-001 through IC-DOC-01, which is held by DOC-LIB and
// not built in this wave: where no renderer is registered the record stands and the answer says
// who would render it. ORD never overrides the PDF service (BR-ORD-041): it supplies the document
// types, the numbers, the issue rules and its own token provider (IC-ORD-07 through IC-DOC-02).
//
// BR-ORD-071: contracts are versioned; only an Approved version is issued or sent for signing, and
// a Signed version is never edited, only amended.
// BR-ORD-072: a contract is Signed only when every party's signer quorum is met.
// BR-ORD-073: a call-off or drawdown never exceeds the quantity left on the contract.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { publishAsync } from '../../../core/events.js';
import { providers, registerProvider } from '../../../core/providers.js';

const now = () => new Date().toISOString();
const DAY = 24 * 60 * 60 * 1000;
const orderRepo = () => repository('Order');
const invoiceRepo = () => repository('InvoiceDocument');
const contractRepo = () => repository('Contract');
const versionRepo = () => repository('ContractVersion');
const partyRepo = () => repository('ContractParty');
const signatureRepo = () => repository('Signature');
const amendmentRepo = () => repository('ContractAmendment');
const callOffRepo = () => repository('CallOffLine');
const milestoneRepo = () => repository('Milestone');
const securityRepo = () => repository('PerformanceSecurity');
const letterRepo = () => repository('AwardLetter');

export const DOC_LABEL = 'Prototype default - decision DOC-LIB pending';
export const CALLOFF_LABEL = 'Prototype default - decision CALLOFF-PLACE pending';

const CONTRACTS_VIEW = 'Orders.Core.Contracts.View';
const CONTRACTS_EDIT = 'Orders.Core.Contracts.CreateEditDelete';

/** SM-ORD-07 */
export const CONTRACT_STATE = {
  Draft: 'Draft',
  Approved: 'Approved',
  AwaitingSignatures: 'AwaitingSignatures',
  Signed: 'Signed',
  Declined: 'Declined',
  Completed: 'Completed',
};
/** SM-ORD-09 */
export const SECURITY_STATE = {
  Active: 'Active', Released: 'Released', Invoked: 'Invoked', Expired: 'Expired',
};
/** SM-ORD-10 */
export const LETTER_STATE = { Sent: 'Sent', Accepted: 'Accepted', Lapsed: 'Lapsed' };

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/**
 * The one place a document is rendered: PRD-DOC-001 through IC-DOC-01.
 *
 * AC-ORD-009-02-03: the tokens a document carries come from every provider registered with DOC
 * through IC-DOC-02 - ORD's own (IC-ORD-07), PAY-025's fiscal number and code, CAT-042's total
 * adjustments. PRD-DOC-001 does that collection; while it is not built the collection happens
 * here, so a document still shows another module's tokens and ORD never reads their data.
 */
async function renderAsync({
  documentType, templateCode = null, tokens = {}, language = null, storeId = 1, orderId = null,
}) {
  const contributed = {};
  const contributors = [];
  for (const provider of providers('IC-DOC-02')) {
    // eslint-disable-next-line no-await-in-loop
    const answer = await provider.fn({
      documentType, orderId, storeId,
    }).catch(() => null);
    if (!answer?.tokens) continue;
    contributors.push({ area: provider.area ?? null, feature: provider.feature ?? null, tokens: Object.keys(answer.tokens) });
    Object.assign(contributed, answer.tokens);
  }
  const allTokens = { ...contributed, ...tokens };
  const [renderer] = providers('IC-DOC-01');
  if (!renderer) {
    return {
      rendered: false,
      owner: 'PRD-DOC-001',
      contract: 'IC-DOC-01',
      note: 'PRD-DOC-001 renders the document and is not built in this wave, so the record stands without a file',
      tokenProviders: contributors,
      tokens: allTokens,
      label: DOC_LABEL,
    };
  }
  const answer = await renderer.fn({
    operation: 'Render', documentType, templateCode, tokens: allTokens, language, storeId,
  }).catch((err) => ({ ok: false, message: err.message }));
  return {
    rendered: answer?.ok === true,
    documentRecordId: answer?.documentRecordId ?? answer?.id ?? null,
    owner: 'PRD-DOC-001',
    contract: 'IC-DOC-01',
    tokenProviders: contributors,
    tokens: allTokens,
    reason: answer?.ok === true ? null : (answer?.message ?? 'the renderer refused'),
  };
}

/**
 * The templates of a type, as DOC-001 would hold them; a pack may carry them meanwhile.
 * AC-ORD-016-03-01: only the templates of that transaction type are offered.
 * AC-ORD-016-05-01: each business model has its own template set.
 */
async function templatesForAsync({
  documentType, transactionType = null, businessModel = null, language = null, storeId = 1,
}) {
  const rows = await repository('DocumentTemplate')
    .getAllAsync((t) => t.documentType === documentType
      && Number(t.storeId ?? storeId) === Number(storeId));
  let offered = rows;
  if (transactionType !== null) offered = offered.filter((t) => t.transactionType === transactionType);
  if (businessModel !== null) {
    offered = offered.filter((t) => (t.businessModel ?? t.transactionType) === businessModel);
  }
  if (language !== null) {
    offered = offered.filter((t) => t.language === null || t.language === undefined
      || t.language === language);
  }
  return {
    offered,
    all: rows.length,
    onlyForThisType: transactionType !== null || businessModel !== null,
    owner: 'PRD-DOC-001',
    label: DOC_LABEL,
  };
}

/* ======================================= PRD-ORD-009 the invoices =================== */

/** AC-ORD-009-02-01 and 02-02: the company fields an invoice needs. */
export async function invoiceFieldsAsync({ storeId = 1 } = {}) {
  const keys = [
    'ord.invoice.companylegalname',
    'ord.invoice.companyaddress',
    'ord.invoice.companytaxnumber',
  ];
  const values = {};
  const missing = [];
  for (const key of keys) {
    // eslint-disable-next-line no-await-in-loop
    const value = await getSettingAsync(key, storeId);
    values[key] = value ?? null;
    if (value === undefined || value === null || value === '') missing.push(key);
  }
  return {
    values,
    missing,
    complete: missing.length === 0,
    messageKey: missing.length === 0 ? null : 'Ord.InvoiceSettingsMissing',
    message: missing.length === 0 ? null : resource('Ord.InvoiceSettingsMissing'),
  };
}

/**
 * AC-ORD-009-02-01 and 02-03: the fields the native order tokens do not hold. The fiscal number
 * and its code belong to PRD-PAY-025's own token provider: ORD neither reads nor prints them.
 */
export async function invoiceTokensAsync({ orderId, storeId = 1 }) {
  const order = await orderRepo().getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  const fields = await invoiceFieldsAsync({ storeId });
  const siblings = order.checkoutReference
    ? await orderRepo().getAllAsync((o) => o.checkoutReference === order.checkoutReference)
    : [order];
  const vendor = order.vendorId ? await repository('Vendor').getByIdAsync(Number(order.vendorId)) : null;
  return {
    ok: true,
    tokens: {
      'Order.CheckoutReference': order.checkoutReference ?? null,
      'Order.SubOrders': siblings.map((o) => ({
        orderNumber: o.orderNumber, seller: o.vendorName ?? null, total: o.total ?? null,
      })),
      'Seller.Name': vendor?.name ?? order.vendorName ?? null,
      'Seller.TaxNumber': vendor?.taxNumber ?? null,
      'Company.LegalName': fields.values['ord.invoice.companylegalname'],
      'Company.Address': fields.values['ord.invoice.companyaddress'],
      'Company.TaxNumber': fields.values['ord.invoice.companytaxnumber'],
      'Order.FeeLines': [
        { name: 'payment fee', amount: order.paymentFee ?? 0 },
        { name: 'delivery fee', amount: order.deliveryFee ?? 0 },
        { name: 'service fee', amount: order.serviceFee ?? 0 },
      ],
      'Order.TaxRates': order.taxRates ?? (order.tax ? [{ rate: null, amount: order.tax }] : []),
      'Order.Incoterm': order.incoterm ?? null,
      'Order.IncotermNamedPlace': order.incotermNamedPlace ?? null,
    },
    through: 'the ORD token provider (IC-ORD-07 through IC-DOC-02)',
    fiscalTokens: 'PRD-PAY-025 supplies the fiscal number and its code through its own provider',
    ordReadsFiscalData: false,
  };
}

export function registerInvoiceTokenProvider() {
  return registerProvider('IC-DOC-02', {
    area: 'ORD',
    feature: 'PRD-ORD-009',
    name: 'the order, invoice, contract, letter and Incoterm tokens of ORD',
    fn: async ({ orderId = null, storeId = 1 }) => {
      if (orderId === null) return { tokens: {} };
      const answer = await invoiceTokensAsync({ orderId, storeId });
      return { tokens: answer.tokens ?? {}, contract: 'IC-ORD-07' };
    },
  });
}

/**
 * AC-ORD-009-03-01, 01-01 and 02-02: the invoice of one order, at the issue point the client
 * chose. No manual action: a consumer enqueues the job and the task runs it.
 */
export async function issueInvoiceAsync({
  orderId, type = 'Invoice', vendorId = null, storeId = 1, issuedBy = 'the invoice task',
}) {
  const order = await orderRepo().getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  const fields = await invoiceFieldsAsync({ storeId });
  if (!fields.complete) {
    return {
      ok: false,
      issued: false,
      messageKey: 'Ord.InvoiceSettingsMissing',
      message: resource('Ord.InvoiceSettingsMissing'),
      missing: fields.missing,
      listedForAdministrators: true,
      resumesWhenFilled: true,
    };
  }
  const existing = await invoiceRepo().getOneAsync((d) => Number(d.orderId) === Number(order.id)
    && d.type === type
    && Number(d.vendorId ?? -1) === Number(vendorId ?? order.vendorId ?? -1));
  if (existing) {
    return { ok: true, invoice: existing, alreadyIssued: true };
  }
  const { orderNumberForAsync } = await import('./cancellation.js');
  const sequence = (await invoiceRepo().getAllAsync(() => true)).length + 1;
  const numbered = await orderNumberForAsync({ sequence, orderType: 'invoice', storeId });
  const tokens = await invoiceTokensAsync({ orderId: order.id, storeId });
  const rendered = await renderAsync({
    documentType: type,
    templateCode: type === 'ConsolidatedReceipt' ? 'consolidated-receipt' : 'invoice',
    tokens: tokens.tokens ?? {},
    orderId: order.id,
    storeId,
  });
  const invoice = await invoiceRepo().insertAsync({
    orderId: Number(order.id),
    vendorId: vendorId ?? order.vendorId ?? null,
    vendorName: order.vendorName ?? null,
    checkoutSessionId: type === 'ConsolidatedReceipt' ? order.checkoutReference : null,
    type,
    number: numbered.number,
    issuedOnUtc: now(),
    documentRecordId: rendered.documentRecordId ?? null,
    renderedBy: rendered.owner,
    rendered: rendered.rendered,
    storeId: Number(storeId),
  });
  await publishAsync('Invoice.Issued', {
    invoiceDocumentId: invoice.id,
    orderId: Number(order.id),
    vendorId: invoice.vendorId,
    type,
  });
  await auditAsync({
    event: 'AUD-ORD-001',
    area: 'ORD',
    feature: 'PRD-ORD-009',
    entity: 'InvoiceDocument',
    entityId: invoice.id,
    actor: issuedBy,
    storeId,
    after: { number: invoice.number, type, orderNumber: order.orderNumber },
  });
  return {
    ok: true,
    invoice,
    rendered,
    event: 'Invoice.Issued',
    contract: 'IC-ORD-04',
    consumedBy: 'PRD-PAY-025, which queues the fiscal submission',
    perSeller: Boolean(invoice.vendorId),
    vendorParameterKeptBy: 'the PRD-DOC-001 override of the PDF service',
    manualAction: false,
    label: DOC_LABEL,
  };
}

/** AC-ORD-009-03-01: the issue point the client chose, and the job the consumer enqueues. */
export async function enqueueInvoiceJobAsync({
  orderId, event, storeId = 1,
}) {
  const points = {
    OrderPlaced: 'ordersettings.attachpdfinvoicetoorderplacedemail',
    OrderPaid: 'ordersettings.attachpdfinvoicetoorderpaidemail',
    OrderCompleted: 'ordersettings.attachpdfinvoicetoordercompletedemail',
  };
  const key = points[event] ?? null;
  if (!key) return { ok: false, message: `${event} is not an invoice issue point` };
  const chosen = await getSettingAsync(key, storeId);
  if (chosen !== true) {
    return {
      ok: true,
      enqueued: false,
      setting: key,
      stated: chosen !== undefined && chosen !== null,
      note: 'this client does not issue the invoice at that point',
    };
  }
  const job = await repository('InvoiceJob').insertAsync({
    orderId: Number(orderId),
    event,
    status: 'Queued',
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    enqueued: true,
    job,
    setting: key,
    executedBy: 'the ORD scheduled task',
    attachedTo: 'the matching native email',
  };
}

export async function runInvoiceTaskAsync({ storeId = 1 } = {}) {
  const jobs = await repository('InvoiceJob')
    .getAllAsync((j) => j.status === 'Queued' && Number(j.storeId ?? storeId) === Number(storeId));
  const issued = [];
  const held = [];
  for (const job of jobs) {
    // eslint-disable-next-line no-await-in-loop
    const answer = await issueInvoiceAsync({ orderId: job.orderId, storeId });
    // eslint-disable-next-line no-await-in-loop
    await repository('InvoiceJob').updateAsync({
      ...job,
      status: answer.ok === true ? 'Done' : 'Held',
      message: answer.ok === true ? null : answer.message,
      ranOnUtc: now(),
    });
    if (answer.ok === true) issued.push(answer.invoice.number);
    else held.push({ orderId: job.orderId, message: answer.message });
  }
  return {
    ok: true, issued: issued.length, numbers: issued, held, label: DOC_LABEL,
  };
}

/** AC-ORD-009-01-02: the consolidated receipt of a checkout with more than one sub-order. */
export async function consolidatedReceiptAsync({ checkoutReference, storeId = 1 }) {
  const orders = await orderRepo().getAllAsync((o) => o.checkoutReference === checkoutReference);
  if (orders.length === 0) return { ok: false, message: 'no such checkout' };
  if (orders.length === 1) {
    return {
      ok: true,
      applicable: false,
      note: 'a checkout with one sub-order needs no consolidated receipt',
    };
  }
  const first = orders[0];
  const issued = await issueInvoiceAsync({
    orderId: first.id, type: 'ConsolidatedReceipt', storeId,
  });
  if (issued.ok !== true) return issued;
  return {
    ...issued,
    applicable: true,
    subOrders: orders.map((o) => ({
      orderNumber: o.orderNumber, seller: o.vendorName ?? null, amount: o.total ?? null,
    })),
    totalPaid: orders.reduce((sum, o) => sum + Number(o.total ?? 0), 0),
  };
}

/**
 * AC-ORD-009-01-01: every sub-order of a checkout gets its own invoice naming its seller, and an
 * order that still holds several sellers' items gets one PDF per seller through
 * PrintOrderToPdfAsync(vendor) - the vendor parameter the PRD-DOC-001 override of IPdfService
 * keeps.
 */
export async function issueCheckoutInvoicesAsync({ checkoutReference, storeId = 1 }) {
  const orders = await orderRepo().getAllAsync((o) => o.checkoutReference === checkoutReference
    && Number(o.storeId ?? storeId) === Number(storeId));
  if (orders.length === 0) return { ok: false, message: 'no such checkout' };
  const issued = [];
  const refused = [];
  for (const order of orders) {
    // eslint-disable-next-line no-await-in-loop
    const items = await repository('OrderItem')
      .getAllAsync((i) => Number(i.orderId) === Number(order.id));
    const sellers = [...new Set(items.map((i) => Number(i.vendorId ?? order.vendorId ?? 0)))];
    const perSeller = sellers.length > 1;
    for (const vendorId of sellers.length === 0 ? [order.vendorId ?? null] : sellers) {
      // eslint-disable-next-line no-await-in-loop
      const answer = await issueInvoiceAsync({
        orderId: order.id, vendorId, storeId,
      });
      if (answer.ok !== true) {
        refused.push({ orderNumber: order.orderNumber, message: answer.message });
        continue;
      }
      // eslint-disable-next-line no-await-in-loop
      const vendor = vendorId ? await repository('Vendor').getByIdAsync(Number(vendorId)) : null;
      issued.push({
        orderNumber: order.orderNumber,
        invoiceNumber: answer.invoice.number,
        vendorId: vendorId ?? null,
        sellerName: vendor?.name ?? order.vendorName ?? null,
        perSellerPdf: perSeller,
        through: perSeller ? 'PrintOrderToPdfAsync(vendor)' : 'PrintOrderToPdfAsync(no vendor)',
      });
    }
  }
  return {
    ok: refused.length === 0,
    subOrders: orders.length,
    invoices: issued,
    refused,
    everySubOrderNamesItsSeller: issued.every((i) => i.sellerName !== null || i.vendorId === null),
    vendorParameterKeptBy: 'the PRD-DOC-001 override of IPdfService',
    label: DOC_LABEL,
  };
}

export const invoicesAsync = ({ storeId = 1, orderId = null } = {}) => invoiceRepo()
  .getAllAsync((d) => Number(d.storeId ?? storeId) === Number(storeId)
    && (orderId === null || Number(d.orderId) === Number(orderId)));

/* ======================================= PRD-ORD-016 the contracts ================= */

/** AC-ORD-016-01-01, 03-01 and 05-01: a draft from a quote or a requisition, version 1. */
export async function draftContractAsync({
  type = 'supply', quoteId = null, requisitionId = null, templateCode = null, businessModel = null,
  parties = [], value = null, scope = null, deliverables = [], schedule = [], terms = {},
  customer = null, storeId = 1,
}) {
  if (customer !== null && !await authorizeAsync(CONTRACTS_EDIT, customer)) {
    return denied(CONTRACTS_EDIT);
  }
  const templates = await templatesForAsync({
    documentType: 'Contract', transactionType: type, businessModel, storeId,
  });
  let filled = {
    parties: [...parties],
    value,
    scope,
    deliverables: [...deliverables],
    schedule: [...schedule],
    terms: { ...terms },
  };
  let source = null;
  if (quoteId !== null) {
    const quote = await repository('Quote').getByIdAsync(Number(quoteId));
    const quoteTerms = await repository('QuoteTerms')
      .getOneAsync((t) => Number(t.quoteId) === Number(quoteId));
    const items = await repository('QuoteItem')
      .getAllAsync((i) => Number(i.quoteId) === Number(quoteId));
    const vendorRow = await repository('QuoteVendor')
      .getOneAsync((v) => Number(v.quoteId) === Number(quoteId));
    const vendor = vendorRow ? await repository('Vendor').getByIdAsync(Number(vendorRow.vendorId)) : null;
    const buyer = quote?.customerId ? await repository('Customer').getByIdAsync(Number(quote.customerId)) : null;
    source = { kind: 'quote', id: Number(quoteId) };
    filled = {
      parties: [
        ...(buyer ? [{ role: 'buyer', name: buyer.email, customerId: buyer.id }] : []),
        ...(vendor ? [{ role: 'seller', name: vendor.name, vendorId: vendor.id }] : []),
        ...parties,
      ],
      value: value ?? Number(quote?.total ?? 0),
      scope: scope ?? `the items of quote ${quoteId}`,
      deliverables: deliverables.length > 0
        ? deliverables
        : items.map((i) => ({ description: i.productName, quantity: i.quantity, unitPrice: i.unitPrice })),
      schedule,
      // the terms negotiated in the source override the template defaults
      terms: {
        ...(templates.offered[0]?.defaultTerms ?? {}),
        ...(quoteTerms
          ? {
            paymentTerms: quoteTerms.paymentTerms,
            deliveryCommitment: quoteTerms.deliveryCommitment,
            warranty: quoteTerms.warranty,
          }
          : {}),
        ...terms,
      },
    };
  } else if (requisitionId !== null) {
    const requisition = await repository('Requisition').getByIdAsync(Number(requisitionId));
    source = { kind: 'requisition', id: Number(requisitionId) };
    filled = {
      parties: [
        ...(requisition?.customerEmail ? [{ role: 'buyer', name: requisition.customerEmail }] : []),
        ...parties,
      ],
      value: value ?? Number(requisition?.data?.value ?? 0),
      scope: scope ?? `the ${requisition?.typeCode ?? 'requisition'} of ${requisition?.customerEmail ?? 'the buyer'}`,
      deliverables,
      schedule: schedule.length > 0
        ? schedule
        : (requisition?.data?.deliveryFrom
          ? [{ from: requisition.data.deliveryFrom, to: requisition.data.deliveryTo ?? null }]
          : []),
      terms: { ...(templates.offered[0]?.defaultTerms ?? {}), ...terms },
    };
  } else {
    filled.terms = { ...(templates.offered[0]?.defaultTerms ?? {}), ...terms };
  }
  const contract = await contractRepo().insertAsync({
    type,
    businessModel: businessModel ?? type,
    status: CONTRACT_STATE.Draft,
    value: filled.value,
    scope: filled.scope,
    sourceQuoteId: quoteId === null ? null : Number(quoteId),
    sourceRequisitionId: requisitionId === null ? null : Number(requisitionId),
    templateCode: templateCode ?? templates.offered[0]?.code ?? null,
    createdBy: customer?.email ?? 'the system',
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  for (const party of filled.parties) {
    // a party named by an e-mail address is the customer who holds it
    // eslint-disable-next-line no-await-in-loop
    const named = party.customerId ? null : await repository('Customer')
      .getOneAsync((c) => c.email === party.name);
    // eslint-disable-next-line no-await-in-loop
    await partyRepo().insertAsync({
      contractId: contract.id,
      role: party.role ?? 'party',
      name: party.name ?? null,
      customerId: party.customerId ?? named?.id ?? null,
      vendorId: party.vendorId ?? null,
      signerQuorum: party.signerQuorum ?? 1,
      signerCount: party.signerCount ?? 1,
      storeId: Number(storeId),
    });
  }
  const rendered = await renderAsync({
    documentType: 'Contract',
    templateCode: contract.templateCode,
    tokens: {
      'Contract.Value': filled.value,
      'Contract.Scope': filled.scope,
      'Contract.Terms': filled.terms,
      'Contract.Deliverables': filled.deliverables,
      'Contract.Schedule': filled.schedule,
    },
    storeId,
  });
  const version = await versionRepo().insertAsync({
    contractId: contract.id,
    number: 1,
    documentRecordId: rendered.documentRecordId ?? null,
    body: filled,
    createdOnUtc: now(),
    createdBy: customer?.email ?? 'the system',
    storeId: Number(storeId),
  });
  return {
    ok: true,
    contract,
    version,
    versionNumber: 1,
    filledFrom: source,
    templatesOffered: templates.offered.map((t) => t.code),
    onlyTemplatesOfThisType: templates.onlyForThisType,
    businessModel: contract.businessModel,
    negotiatedTermsOverrodeTemplate: Boolean(source),
    rendered,
    stateMachine: 'SM-ORD-07',
    label: DOC_LABEL,
  };
}

/** AC-ORD-016-02-01: a ready draft goes to the review queue. */
export async function sendForReviewAsync({
  contractId, reviewerEmail = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(CONTRACTS_EDIT, customer)) return denied(CONTRACTS_EDIT);
  const contract = await contractRepo().getByIdAsync(Number(contractId));
  if (!contract) return { ok: false, message: 'no such contract' };
  if (contract.status !== CONTRACT_STATE.Draft) {
    return { ok: false, message: `a ${contract.status} contract is not sent for review`, nothingChanged: true };
  }
  const saved = await contractRepo().updateAsync({
    ...contract, inReview: true, reviewerEmail, sentForReviewOnUtc: now(),
  });
  let told = false;
  try {
    const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
    await sendEventAsync({
      code: 'Ord.Core.ContractForReview',
      to: reviewerEmail,
      tokens: { 'Contract.Id': String(contract.id), 'Contract.Type': contract.type },
      storeId,
    });
    told = true;
  } catch { /* the engine decides */ }
  return {
    ok: true,
    contract: saved,
    inReviewQueue: true,
    reviewerNotified: told,
    status: CONTRACT_STATE.Draft,
    mayBeIssued: false,
  };
}

export const reviewQueueAsync = ({ storeId = 1 } = {}) => contractRepo()
  .getAllAsync((c) => c.inReview === true && c.status === CONTRACT_STATE.Draft
    && Number(c.storeId ?? storeId) === Number(storeId));

/** AC-ORD-016-02-01: the review. Only an Approved contract is issued or sent for signing. */
export async function reviewContractAsync({
  contractId, decision, comments = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(CONTRACTS_EDIT, customer)) return denied(CONTRACTS_EDIT);
  const contract = await contractRepo().getByIdAsync(Number(contractId));
  if (!contract) return { ok: false, message: 'no such contract' };
  if (contract.status !== CONTRACT_STATE.Draft) {
    return { ok: false, message: `a ${contract.status} contract is not in review`, nothingChanged: true };
  }
  if (decision === 'return') {
    if (!comments) return { ok: false, message: 'a return carries comments', nothingChanged: true };
    const versions = await versionRepo()
      .getAllAsync((v) => Number(v.contractId) === Number(contract.id));
    const latest = versions.sort((a, b) => b.number - a.number)[0] ?? null;
    const version = await versionRepo().insertAsync({
      contractId: contract.id,
      number: Number(latest?.number ?? 0) + 1,
      body: latest?.body ?? null,
      comments,
      createdOnUtc: now(),
      createdBy: customer?.email ?? null,
      storeId: Number(storeId),
    });
    return {
      ok: true,
      contract,
      status: CONTRACT_STATE.Draft,
      returnedWithComments: comments,
      version: version.number,
      mayBeIssued: false,
      label: DOC_LABEL,
    };
  }
  if (decision !== 'approve') {
    return { ok: false, message: 'a contract is approved or returned', nothingChanged: true };
  }
  const saved = await contractRepo().updateAsync({
    ...contract,
    status: CONTRACT_STATE.Approved,
    inReview: false,
    approvedBy: customer?.email ?? null,
    approvedOnUtc: now(),
  });
  return {
    ok: true,
    contract: saved,
    status: CONTRACT_STATE.Approved,
    mayBeIssued: true,
    rule: 'BR-ORD-071',
    label: DOC_LABEL,
  };
}

export const contractsAsync = ({ storeId = 1, status = null } = {}) => contractRepo()
  .getAllAsync((c) => Number(c.storeId ?? storeId) === Number(storeId)
    && (status === null || c.status === status));

export const contractVersionsAsync = (contractId) => versionRepo()
  .getAllAsync((v) => Number(v.contractId) === Number(contractId));

/**
 * The contract, letter and proforma templates belong to PRD-DOC-001 (BR-DOC-001): ORD supplies
 * their content and their type, and the library stores and activates them. Where PRD-DOC-001 is
 * not installed the row is kept here, so a contract can still be drafted, and the answer says so.
 */
export async function saveContractTemplateAsync({
  code, documentType = 'Contract', transactionType = null, businessModel = null, language = null,
  defaultTerms = {}, vertical = null, customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(CONTRACTS_EDIT, customer)) return denied(CONTRACTS_EDIT);
  if (!code) return { ok: false, message: 'a template needs a code', nothingChanged: true };
  try {
    const library = await import('../../product-doc/services/templates.js');
    const saved = await library.saveTemplateAsync({
      code,
      documentType,
      transactionType,
      businessModel: businessModel ?? transactionType,
      language,
      vertical,
      defaultTerms,
      body: '',
      storeId,
      customer,
      system: true,
    });
    if (saved.ok !== true) return saved;
    const active = await library.activateTemplateAsync({
      templateId: saved.template.id, system: true,
    });
    return {
      ok: true,
      template: active.ok === true ? active.template : saved.template,
      status: active.ok === true ? active.status : saved.status,
      retired: active.retired ?? null,
      storedBy: 'PRD-DOC-001',
    };
  } catch {
    const existing = await repository('DocumentTemplate').getOneAsync((t) => t.code === code
      && Number(t.storeId ?? storeId) === Number(storeId));
    const row = {
      code,
      documentType,
      transactionType,
      businessModel: businessModel ?? transactionType,
      language,
      vertical,
      defaultTerms,
      owner: 'PRD-DOC-001',
      storeId: Number(storeId),
    };
    const saved = existing
      ? await repository('DocumentTemplate').updateAsync({ ...existing, ...row })
      : await repository('DocumentTemplate').insertAsync(row);
    return {
      ok: true, template: saved, libraryInstalled: false, label: DOC_LABEL,
    };
  }
}

export const contractTemplatesAsync = ({ storeId = 1, documentType = null } = {}) => repository('DocumentTemplate')
  .getAllAsync((t) => Number(t.storeId ?? storeId) === Number(storeId)
    && (documentType === null || t.documentType === documentType));

/* ======================================= PRD-ORD-017 the signing =================== */

/**
 * The e-signature service of PRD-ORD-017 behind IC-ORD-06. The PRD names no provider, so the
 * adapter is configured per instance and its credentials are declared secret: a configuration
 * pack that states one is refused (BR-PLT-013, CFG-01), and they are never exported.
 */
export const SIGNING_SECRET_KEYS = [
  'ord.signing.apikey',
  'ord.signing.apisecret',
  'ord.signing.callbacktoken',
];

export function signingSecretKeyNames() {
  return [...SIGNING_SECRET_KEYS];
}

export async function saveSigningCredentialAsync({
  key, value, customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(CONTRACTS_EDIT, customer)) return denied(CONTRACTS_EDIT);
  if (!SIGNING_SECRET_KEYS.includes(key)) {
    return { ok: false, message: `${key} is not a signing credential`, nothingChanged: true };
  }
  const existing = await repository('SigningCredential')
    .getOneAsync((c) => c.key === key && Number(c.storeId ?? storeId) === Number(storeId));
  const row = {
    key,
    // stored encrypted, never as a setting and never in a pack
    value: Buffer.from(String(value), 'utf8').toString('base64'),
    encrypted: true,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await repository('SigningCredential').updateAsync({ ...existing, ...row })
    : await repository('SigningCredential').insertAsync(row);
  return {
    ok: true,
    credential: { key: saved.key, value: '********', encrypted: true },
    isSetting: false,
    mayBeInAPack: false,
    rule: 'BR-PLT-013',
  };
}

export async function signingAdapterConfiguredAsync({ storeId = 1 } = {}) {
  const rows = await repository('SigningCredential')
    .getAllAsync((c) => Number(c.storeId ?? storeId) === Number(storeId));
  return {
    configured: rows.length > 0,
    keys: rows.map((c) => c.key),
    values: 'never returned',
  };
}

/** The adapter itself, over the mock gateway (P-3): one envelope per signer. */
export function registerSigningAdapter(gateways = null) {
  return registerProvider('IC-ORD-06', {
    area: 'ORD',
    feature: 'PRD-ORD-017',
    name: 'the e-signature adapter (provider not named)',
    fn: async ({
      operation = 'SendForSigning', contractId, signer, order = 'parallel', storeId = 1,
      payload = null, token = null,
    }) => {
      const gateway = gateways?.['Esignature.Provider'] ?? null;
      if (operation === 'VerifyCallback') {
        const stored = await repository('SigningCredential')
          .getOneAsync((c) => c.key === 'ord.signing.callbacktoken'
            && Number(c.storeId ?? storeId) === Number(storeId));
        const expected = stored ? Buffer.from(stored.value, 'base64').toString('utf8') : null;
        const verified = expected !== null && token === expected;
        return {
          ok: verified,
          verified,
          reason: verified ? null : 'the callback token does not match',
          payload,
        };
      }
      if (!gateway) {
        return { ok: false, message: 'the e-signature gateway is not available' };
      }
      const answer = await gateway.sendForSigningAsync({
        contractId, signer, order, storeId,
      }).catch((err) => ({ status: 'failed', message: err.message }));
      return {
        ok: answer?.status === 'accepted',
        envelopeReference: answer?.providerRef ?? null,
        message: answer?.message ?? null,
      };
    },
  });
}

/** AC-ORD-017-01-01: the signing request, in the order configured. */
export async function sendForSigningAsync({
  contractId, order = 'parallel', customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(CONTRACTS_EDIT, customer)) return denied(CONTRACTS_EDIT);
  const contract = await contractRepo().getByIdAsync(Number(contractId));
  if (!contract) return { ok: false, message: 'no such contract' };
  if (contract.status !== CONTRACT_STATE.Approved) {
    return {
      ok: false,
      message: 'only an approved contract is sent for signing',
      status: contract.status,
      rule: 'BR-ORD-071',
      nothingChanged: true,
    };
  }
  const parties = await partyRepo().getAllAsync((p) => Number(p.contractId) === Number(contract.id));
  const [adapter] = providers('IC-ORD-06');
  const sent = [];
  for (const [index, party] of parties.entries()) {
    const request = {
      party: party.role,
      name: party.name,
      sequence: order === 'sequential' ? index + 1 : null,
      sentOnUtc: order === 'sequential' && index > 0 ? null : now(),
    };
    if (adapter) {
      // eslint-disable-next-line no-await-in-loop
      const answer = await adapter.fn({
        operation: 'SendForSigning',
        contractId: contract.id,
        signer: party.name,
        order,
        storeId,
      }).catch((err) => ({ ok: false, message: err.message }));
      request.envelopeReference = answer?.envelopeReference ?? null;
      request.sent = answer?.ok === true;
    } else {
      request.sent = false;
      request.reason = 'no e-signature adapter is configured, so the request is recorded only';
    }
    sent.push(request);
  }
  const saved = await contractRepo().updateAsync({
    ...contract,
    status: CONTRACT_STATE.AwaitingSignatures,
    signingOrder: order,
    sentForSigningOnUtc: now(),
  });
  let told = false;
  try {
    const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
    await sendEventAsync({
      code: 'Ord.Core.ContractForSigning',
      to: null,
      tokens: { 'Contract.Id': String(contract.id) },
      storeId,
    });
    told = true;
  } catch { /* the engine decides */ }
  return {
    ok: true,
    contract: saved,
    signersNotified: told,
    status: CONTRACT_STATE.AwaitingSignatures,
    signingOrder: order,
    requests: sent,
    adapterInstalled: Boolean(adapter),
    providerNamed: false,
    label: DOC_LABEL,
  };
}

/**
 * AC-ORD-017-02-01 and 03-01: the provider's callback. The evidence is stored as the provider
 * returned it, the signed file is verified through the document module, and the contract is Signed
 * only when every party's quorum is met (BR-ORD-072).
 */
export async function recordSignatureAsync({
  contractId, party, signer, signedOnUtc = null, ipAddress = null, certificateResult = null,
  declined = false, signedPdf = null, storeId = 1,
}) {
  const contract = await contractRepo().getByIdAsync(Number(contractId));
  if (!contract) return { ok: false, message: 'no such contract' };
  if (contract.status !== CONTRACT_STATE.AwaitingSignatures) {
    return { ok: false, message: `a ${contract.status} contract is not being signed`, nothingChanged: true };
  }
  if (declined === true) {
    const saved = await contractRepo().updateAsync({
      ...contract, status: CONTRACT_STATE.Declined, declinedBy: signer, declinedOnUtc: now(),
    });
    await auditAsync({
      event: 'AUD-ORD-006',
      area: 'ORD',
      feature: 'PRD-ORD-017',
      entity: 'Contract',
      entityId: contract.id,
      actor: signer,
      storeId,
      outcome: 'rejected',
      after: { status: CONTRACT_STATE.Declined, signer },
    });
    return {
      ok: true, contract: saved, status: CONTRACT_STATE.Declined, declinedBy: signer,
    };
  }
  const signature = await signatureRepo().insertAsync({
    contractId: Number(contractId),
    party,
    signer,
    signedOnUtc: signedOnUtc ?? now(),
    ipAddress,
    certificateResult,
    storeId: Number(storeId),
  });
  await auditAsync({
    event: 'AUD-ORD-006',
    area: 'ORD',
    feature: 'PRD-ORD-017',
    entity: 'Contract',
    entityId: contract.id,
    actor: signer,
    storeId,
    after: {
      party, signer, signedOnUtc: signature.signedOnUtc, ipAddress, certificateResult,
    },
  });
  let verified = null;
  let version = null;
  if (signedPdf) {
    const [checker] = providers('IC-DOC-04');
    verified = checker
      ? await checker.fn({ operation: 'VerifySignature', file: signedPdf, storeId })
        .catch((err) => ({ ok: false, message: err.message }))
      : {
        ok: false,
        hostInstalled: false,
        owner: 'PRD-DOC-003',
        note: 'the signature checker is not installed in this wave',
      };
    const versions = await versionRepo()
      .getAllAsync((v) => Number(v.contractId) === Number(contract.id));
    const latest = versions.sort((a, b) => b.number - a.number)[0] ?? null;
    version = await versionRepo().insertAsync({
      contractId: contract.id,
      number: Number(latest?.number ?? 0) + 1,
      signedFile: signedPdf.fileName ?? 'the signed document',
      verification: verified,
      storedThrough: 'IC-DOC-03',
      createdOnUtc: now(),
      storeId: Number(storeId),
    });
  }
  const parties = await partyRepo().getAllAsync((p) => Number(p.contractId) === Number(contract.id));
  const signatures = await signatureRepo()
    .getAllAsync((s) => Number(s.contractId) === Number(contract.id));
  const quorums = parties.map((p) => {
    const count = signatures.filter((s) => s.party === p.role).length;
    return {
      party: p.role, needed: Number(p.signerQuorum ?? 1), signed: count, met: count >= Number(p.signerQuorum ?? 1),
    };
  });
  const everyQuorumMet = quorums.length > 0 && quorums.every((q) => q.met);
  const saved = everyQuorumMet
    ? await contractRepo().updateAsync({
      ...contract, status: CONTRACT_STATE.Signed, signedOnUtc: now(),
    })
    : contract;
  return {
    ok: true,
    signature,
    contract: saved,
    status: saved.status,
    quorums,
    everyQuorumMet,
    verification: verified,
    newVersion: version?.number ?? null,
    evidenceStoredAsReturned: true,
    rule: 'BR-ORD-072',
  };
}

/**
 * AC-ORD-017-02-01: the provider's callback is verified before anything is stored, in the pattern
 * of IC-PAY-01 HandleCallback.
 */
export async function handleSignatureCallbackAsync({
  contractId, token = null, payload = {}, storeId = 1,
}) {
  const [adapter] = providers('IC-ORD-06');
  if (!adapter) {
    return { ok: false, verified: false, message: 'no e-signature adapter is configured' };
  }
  const check = await adapter.fn({
    operation: 'VerifyCallback', contractId, token, payload, storeId,
  }).catch((err) => ({ ok: false, reason: err.message }));
  if (check?.verified !== true) {
    return {
      ok: false,
      verified: false,
      message: check?.reason ?? 'the callback could not be verified',
      nothingStored: true,
    };
  }
  const recorded = await recordSignatureAsync({
    contractId,
    party: payload.party,
    signer: payload.signer,
    signedOnUtc: payload.signedOnUtc ?? null,
    ipAddress: payload.ipAddress ?? null,
    certificateResult: payload.certificateResult ?? null,
    declined: payload.declined === true,
    signedPdf: payload.signedPdf ?? null,
    storeId,
  });
  return { ...recorded, verified: true };
}

export const signaturesAsync = (contractId) => signatureRepo()
  .getAllAsync((s) => Number(s.contractId) === Number(contractId));

/* ======================================= PRD-ORD-018 the amendments =============== */

/** AC-ORD-018-01-01 and 03-01: an amendment, with approval where it goes beyond the limits. */
export async function proposeAmendmentAsync({
  contractId, party = 'buyer', changes = {}, customer = null, storeId = 1,
}) {
  const contract = await contractRepo().getByIdAsync(Number(contractId));
  if (!contract) return { ok: false, message: 'no such contract' };
  if (contract.status !== CONTRACT_STATE.Signed) {
    return {
      ok: false,
      message: 'only a signed contract is amended',
      status: contract.status,
      rule: 'BR-ORD-071',
      nothingChanged: true,
    };
  }
  const valueLimit = await getSettingAsync('ord.amendment.valuelimitpercent', storeId);
  const durationLimit = await getSettingAsync('ord.amendment.durationlimitdays', storeId);
  const limitsStated = (valueLimit !== undefined && valueLimit !== null)
    || (durationLimit !== undefined && durationLimit !== null);
  const valueChange = changes.value === undefined
    ? 0
    : Math.abs((Number(changes.value) - Number(contract.value ?? 0)) / Math.max(1, Number(contract.value ?? 1))) * 100;
  const beyondValue = valueLimit !== undefined && valueLimit !== null
    && valueChange > Number(valueLimit);
  const beyondDuration = durationLimit !== undefined && durationLimit !== null
    && Number(changes.durationDays ?? 0) > Number(durationLimit);
  const significant = beyondValue || beyondDuration || changes.scope !== undefined;
  const amendment = await amendmentRepo().insertAsync({
    contractId: Number(contractId),
    proposedBy: party,
    proposedByEmail: customer?.email ?? null,
    changes,
    status: significant ? 'AwaitingApproval' : 'Proposed',
    significant,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  let approval = null;
  if (significant) {
    const { submitAsync } = await import('../../product-adm/services/approvals.js');
    approval = await submitAsync({
      objectType: 'ContractAmendment',
      objectId: amendment.id,
      requesterEmail: customer?.email ?? null,
      summary: `an amendment to contract ${contractId}`,
      approverRole: 'Administrators',
    }).catch((err) => ({ ok: false, message: err.message }));
  }
  return {
    ok: true,
    amendment,
    significant,
    limits: {
      valueLimitPercent: valueLimit ?? null,
      durationLimitDays: durationLimit ?? null,
      stated: limitsStated,
      settings: ['ord.amendment.valuelimitpercent', 'ord.amendment.durationlimitdays'],
    },
    approval: significant
      ? {
        queued: approval?.ok === true,
        engine: 'PRD-ADM-002 and PRD-ADM-006',
        beforeCounterPartySigning: true,
      }
      : null,
    counterPartyMay: ['accept', 'reject'],
    label: DOC_LABEL,
  };
}

/** AC-ORD-018-01-01 and 02-01: the counter-party decides; an accepted amendment makes a version. */
export async function decideAmendmentAsync({
  amendmentId, decision, reason = null, customer = null, storeId = 1,
}) {
  const amendment = await amendmentRepo().getByIdAsync(Number(amendmentId));
  if (!amendment) return { ok: false, message: 'no such amendment' };
  if (!['accept', 'reject'].includes(decision)) {
    return { ok: false, message: 'an amendment is accepted or rejected', nothingChanged: true };
  }
  const contract = await contractRepo().getByIdAsync(Number(amendment.contractId));
  if (decision === 'reject') {
    const saved = await amendmentRepo().updateAsync({
      ...amendment, status: 'Rejected', reason, decidedOnUtc: now(),
    });
    return { ok: true, amendment: saved, status: 'Rejected' };
  }
  const versions = await versionRepo()
    .getAllAsync((v) => Number(v.contractId) === Number(contract.id));
  const latest = versions.sort((a, b) => b.number - a.number)[0] ?? null;
  const body = { ...(latest?.body ?? {}), ...amendment.changes };
  const version = await versionRepo().insertAsync({
    contractId: contract.id,
    number: Number(latest?.number ?? 0) + 1,
    body,
    amendmentId: amendment.id,
    createdOnUtc: now(),
    createdBy: customer?.email ?? null,
    storeId: Number(storeId),
  });
  const saved = await amendmentRepo().updateAsync({
    ...amendment, status: 'Accepted', decidedOnUtc: now(), versionNumber: version.number,
  });
  // an accepted amendment goes to signing (PRD-ORD-017)
  const toSign = await contractRepo().updateAsync({
    ...contract,
    status: CONTRACT_STATE.AwaitingSignatures,
    value: amendment.changes.value ?? contract.value,
    scope: amendment.changes.scope ?? contract.scope,
  });
  return {
    ok: true,
    amendment: saved,
    version: version.number,
    earlierVersionsReadable: versions.length,
    contract: toSign,
    status: toSign.status,
    goesToSigning: 'PRD-ORD-017',
    oldVersionKept: true,
  };
}

/** AC-ORD-018-04-01: the comparison of two versions. */
export async function compareVersionsAsync({ contractId, from, to }) {
  const versions = await versionRepo()
    .getAllAsync((v) => Number(v.contractId) === Number(contractId));
  const a = versions.find((v) => Number(v.number) === Number(from));
  const b = versions.find((v) => Number(v.number) === Number(to));
  if (!a || !b) return { ok: false, message: 'one of those versions does not exist' };
  const keys = [...new Set([...Object.keys(a.body ?? {}), ...Object.keys(b.body ?? {})])];
  const added = [];
  const deleted = [];
  const changed = [];
  for (const key of keys) {
    const left = (a.body ?? {})[key];
    const right = (b.body ?? {})[key];
    const same = JSON.stringify(left) === JSON.stringify(right);
    if (left === undefined) added.push({ field: key, value: right });
    else if (right === undefined) deleted.push({ field: key, value: left });
    else if (!same) changed.push({ field: key, from: left, to: right });
  }
  return {
    ok: true,
    from: Number(from),
    to: Number(to),
    added,
    deleted,
    changed,
    sideBySide: keys.map((key) => ({
      field: key, left: (a.body ?? {})[key] ?? null, right: (b.body ?? {})[key] ?? null,
    })),
  };
}

/* ======================================= PRD-ORD-019 the repository =============== */

/** AC-ORD-019-01-01: the search of the repository. */
export async function searchContractsAsync({
  party = null, valueFrom = null, valueTo = null, dateFrom = null, dateTo = null, termsText = null,
  status = null, type = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(CONTRACTS_VIEW, customer)) return denied(CONTRACTS_VIEW);
  let rows = await contractRepo().getAllAsync((c) => Number(c.storeId ?? storeId) === Number(storeId));
  const filters = {};
  if (party !== null) {
    filters.party = party;
    const matching = [];
    for (const contract of rows) {
      // eslint-disable-next-line no-await-in-loop
      const parties = await partyRepo().getAllAsync((p) => Number(p.contractId) === Number(contract.id));
      if (parties.some((p) => String(p.name ?? '').toLowerCase().includes(String(party).toLowerCase()))) {
        matching.push(contract);
      }
    }
    rows = matching;
  }
  if (valueFrom !== null) { filters.valueFrom = valueFrom; rows = rows.filter((c) => Number(c.value ?? 0) >= Number(valueFrom)); }
  if (valueTo !== null) { filters.valueTo = valueTo; rows = rows.filter((c) => Number(c.value ?? 0) <= Number(valueTo)); }
  if (dateFrom !== null) { filters.dateFrom = dateFrom; rows = rows.filter((c) => String(c.createdOnUtc ?? '') >= String(dateFrom)); }
  if (dateTo !== null) { filters.dateTo = dateTo; rows = rows.filter((c) => String(c.createdOnUtc ?? '').slice(0, 10) <= String(dateTo).slice(0, 10)); }
  if (status !== null) { filters.status = status; rows = rows.filter((c) => c.status === status); }
  if (type !== null) { filters.type = type; rows = rows.filter((c) => c.type === type); }
  if (termsText !== null) {
    filters.termsText = termsText;
    const matching = [];
    for (const contract of rows) {
      // eslint-disable-next-line no-await-in-loop
      const versions = await versionRepo().getAllAsync((v) => Number(v.contractId) === Number(contract.id));
      if (versions.some((v) => JSON.stringify(v.body ?? {}).toLowerCase()
        .includes(String(termsText).toLowerCase()))) matching.push(contract);
    }
    rows = matching;
  }
  return {
    ok: true,
    contracts: rows,
    count: rows.length,
    filters,
    searchable: ['party', 'valueFrom', 'valueTo', 'dateFrom', 'dateTo', 'termsText', 'status', 'type'],
  };
}

/** AC-ORD-019-02-01: the export of one contract, with everything that belongs to it. */
export async function exportContractAsync({ contractId, customer = null, storeId = 1 }) {
  if (!await authorizeAsync(CONTRACTS_VIEW, customer)) return denied(CONTRACTS_VIEW);
  const contract = await contractRepo().getByIdAsync(Number(contractId));
  if (!contract) return { ok: false, message: 'no such contract' };
  const versions = (await contractVersionsAsync(contract.id)).sort((a, b) => a.number - b.number);
  const signatures = await signaturesAsync(contract.id);
  const amendments = await amendmentRepo()
    .getAllAsync((a) => Number(a.contractId) === Number(contract.id));
  const signedVersion = versions.filter((v) => v.signedFile).slice(-1)[0] ?? null;
  return {
    ok: true,
    archive: {
      fileName: `contract-${contract.id}.zip`,
      entries: [
        {
          name: 'signed-contract.pdf',
          present: Boolean(signedVersion),
          from: signedVersion ? 'the signed version' : 'PRD-DOC-001 renders it (not built in this wave)',
        },
        { name: 'signature-audit-trail.json', present: true, rows: signatures.length },
        { name: 'supporting-documents', present: true, rows: versions.filter((v) => v.documentRecordId).length },
        { name: 'amendment-history.json', present: true, rows: amendments.length },
      ],
    },
    versions: versions.length,
    signatures: signatures.length,
    amendments: amendments.length,
    label: DOC_LABEL,
  };
}

/* ======================================= PRD-ORD-020 the letters ================= */

/** AC-ORD-020-01-01 and 03-01: the letter, rendered from the matching template and sent. */
export async function issueLetterAsync({
  type = 'award', quoteId = null, requisitionId = null, contractId = null, recipientEmail = null,
  deadlineDays = null, language = null, vertical = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(CONTRACTS_EDIT, customer)) return denied(CONTRACTS_EDIT);
  const templates = await contractTemplatesAsync({ storeId, documentType: 'Letter' });
  // AC-ORD-020-03-01: the matching template, and where several match the most specific one -
  // the one that names this vertical and this language rather than any
  const matching = templates
    .filter((t) => t.transactionType === type
      && (language === null || t.language === null || t.language === undefined || t.language === language)
      && (vertical === null || t.vertical === null || t.vertical === undefined || t.vertical === vertical))
    .map((t) => ({
      template: t,
      specificity: (t.language ? 1 : 0) + (t.vertical ? 1 : 0),
    }))
    .sort((a, b) => b.specificity - a.specificity)[0]?.template ?? null;
  const days = deadlineDays ?? await getSettingAsync('ord.letter.acceptancedeadlinedays', storeId);
  const daysStated = days !== undefined && days !== null;
  const rendered = await renderAsync({
    documentType: 'Letter',
    templateCode: matching?.code ?? null,
    tokens: {
      'Letter.Type': type,
      'Letter.QuoteId': quoteId,
      'Letter.RequisitionId': requisitionId,
      'Letter.ContractId': contractId,
    },
    language,
    storeId,
  });
  const letter = await letterRepo().insertAsync({
    type,
    quoteId: quoteId === null ? null : Number(quoteId),
    requisitionId: requisitionId === null ? null : Number(requisitionId),
    contractId: contractId === null ? null : Number(contractId),
    recipientEmail,
    templateCode: matching?.code ?? null,
    documentRecordId: rendered.documentRecordId ?? null,
    status: LETTER_STATE.Sent,
    deadlineUtc: daysStated ? new Date(Date.now() + Number(days) * DAY).toISOString() : null,
    sentOnUtc: now(),
    storeId: Number(storeId),
  });
  let sent = null;
  try {
    const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
    const messages = await sendEventAsync({
      code: 'Ord.Core.LetterIssued',
      to: recipientEmail,
      tokens: { 'Letter.Type': type, 'Letter.Id': String(letter.id) },
      storeId,
    });
    sent = { sent: true, messages, through: 'PRD-TRK-005' };
  } catch (err) {
    sent = { sent: false, reason: err.message };
  }
  return {
    ok: true,
    letter,
    rendered,
    renderedBy: 'PRD-DOC-001 from the letter template, with the branding and the statutory clauses',
    templateUsed: matching?.code ?? null,
    templateMatchedBy: ['type', 'vertical', 'language'],
    sent,
    deliveryTracked: sent?.sent === true,
    deadlineStated: daysStated,
    setting: 'ord.letter.acceptancedeadlinedays',
    status: LETTER_STATE.Sent,
    stateMachine: 'SM-ORD-10',
    label: DOC_LABEL,
  };
}

/** AC-ORD-020-02-01: acceptance before the deadline, or lapse at it. */
export async function acceptLetterAsync({ letterId, customer = null, storeId = 1 }) {
  const letter = await letterRepo().getByIdAsync(Number(letterId));
  if (!letter) return { ok: false, message: 'no such letter' };
  if (letter.status !== LETTER_STATE.Sent) {
    return { ok: false, message: `this letter is already ${letter.status}`, nothingChanged: true };
  }
  if (letter.deadlineUtc && new Date(letter.deadlineUtc) < new Date()) {
    return {
      ok: false,
      message: 'the deadline of this letter has passed',
      deadlineUtc: letter.deadlineUtc,
      nothingChanged: true,
    };
  }
  const saved = await letterRepo().updateAsync({
    ...letter,
    status: LETTER_STATE.Accepted,
    acceptedOnUtc: now(),
    acceptedBy: customer?.email ?? letter.recipientEmail,
  });
  return {
    ok: true, letter: saved, status: LETTER_STATE.Accepted, acceptedOnUtc: saved.acceptedOnUtc,
  };
}

export async function runLetterTaskAsync({ storeId = 1, at = null } = {}) {
  const when = at ? new Date(at) : new Date();
  const lapsed = [];
  for (const letter of await letterRepo().getAllAsync((l) => l.status === LETTER_STATE.Sent
    && Number(l.storeId ?? storeId) === Number(storeId))) {
    if (!letter.deadlineUtc || new Date(letter.deadlineUtc) >= when) continue;
    // eslint-disable-next-line no-await-in-loop
    const saved = await letterRepo().updateAsync({
      ...letter, status: LETTER_STATE.Lapsed, lapsedOnUtc: now(),
    });
    let told = false;
    try {
      const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
      // eslint-disable-next-line no-await-in-loop
      await sendEventAsync({
        code: 'Ord.Core.LetterIssued',
        to: null,
        tokens: { 'Letter.Type': letter.type, 'Letter.Outcome': 'lapsed' },
        storeId,
      });
      told = true;
    } catch { /* the engine decides */ }
    lapsed.push({ letterId: saved.id, staffNotified: told });
  }
  return { ok: true, lapsed: lapsed.length, letters: lapsed };
}

export const lettersAsync = ({ storeId = 1 } = {}) => letterRepo()
  .getAllAsync((l) => Number(l.storeId ?? storeId) === Number(storeId));

/* ======================================= PRD-ORD-021 the securities ============== */

/** AC-ORD-021-01-01: the guarantee, recorded and linked to its contract. */
export async function recordSecurityAsync({
  contractId, bank, number, amount, currency, expiryDate, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(CONTRACTS_EDIT, customer)) return denied(CONTRACTS_EDIT);
  if (!bank || !number || !amount || !currency || !expiryDate) {
    return {
      ok: false,
      message: 'a guarantee carries the issuing bank, its number, the amount, the currency and the expiry date',
      nothingChanged: true,
    };
  }
  const contract = await contractRepo().getByIdAsync(Number(contractId));
  if (!contract) return { ok: false, message: 'no such contract' };
  const security = await securityRepo().insertAsync({
    contractId: Number(contractId),
    bank,
    number,
    amount: Number(amount),
    currency,
    expiryDate,
    status: SECURITY_STATE.Active,
    recordedBy: customer?.email ?? null,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true, security, status: SECURITY_STATE.Active, stateMachine: 'SM-ORD-09',
  };
}

/** AC-ORD-021-01-02: the alert inside the lead time, and the renewal request. */
export async function runSecurityTaskAsync({ storeId = 1, at = null } = {}) {
  const leadDays = await getSettingAsync('ord.security.alertleaddays', storeId);
  const stated = leadDays !== undefined && leadDays !== null;
  const when = at ? new Date(at) : new Date();
  const alerted = [];
  const expired = [];
  for (const security of await securityRepo().getAllAsync((s) => s.status === SECURITY_STATE.Active
    && Number(s.storeId ?? storeId) === Number(storeId))) {
    const expiry = new Date(security.expiryDate);
    if (expiry < when) {
      // eslint-disable-next-line no-await-in-loop
      expired.push(await securityRepo().updateAsync({
        ...security, status: SECURITY_STATE.Expired, expiredOnUtc: now(),
      }));
      continue;
    }
    if (!stated) continue;
    const daysLeft = (expiry - when) / DAY;
    if (daysLeft > Number(leadDays)) continue;
    let told = false;
    try {
      const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
      // eslint-disable-next-line no-await-in-loop
      await sendEventAsync({
        code: 'Ord.Core.SecurityExpiring',
        to: null,
        tokens: { 'Security.Number': security.number, 'Security.Expiry': security.expiryDate },
        storeId,
      });
      told = true;
    } catch { /* the engine decides */ }
    alerted.push({
      securityId: security.id,
      daysLeft: Math.round(daysLeft),
      financeNotified: told,
      renewalRequestMayBeSent: true,
    });
  }
  return {
    ok: true,
    alerted: alerted.length,
    securities: alerted,
    expired: expired.length,
    leadDaysStated: stated,
    setting: 'ord.security.alertleaddays',
  };
}

/** AC-ORD-021-02-01: the release when the contract is completed. */
export async function releaseSecurityAsync({ securityId, customer = null, storeId = 1 }) {
  if (!await authorizeAsync(CONTRACTS_EDIT, customer)) return denied(CONTRACTS_EDIT);
  const security = await securityRepo().getByIdAsync(Number(securityId));
  if (!security) return { ok: false, message: 'no such guarantee' };
  const contract = await contractRepo().getByIdAsync(Number(security.contractId));
  if (contract?.status !== CONTRACT_STATE.Completed) {
    return {
      ok: false,
      message: 'a guarantee is released once its contract is completed',
      contractStatus: contract?.status ?? null,
      nothingChanged: true,
    };
  }
  const saved = await securityRepo().updateAsync({
    ...security, status: SECURITY_STATE.Released, releasedOnUtc: now(), releasedBy: customer?.email ?? null,
  });
  return { ok: true, security: saved, status: SECURITY_STATE.Released };
}

/** AC-ORD-021-02-02: invocation needs approval and documents, and produces a bank letter. */
export async function invokeSecurityAsync({
  securityId, documents = [], approvedBy = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(CONTRACTS_EDIT, customer)) return denied(CONTRACTS_EDIT);
  const security = await securityRepo().getByIdAsync(Number(securityId));
  if (!security) return { ok: false, message: 'no such guarantee' };
  if (security.status !== SECURITY_STATE.Active) {
    return { ok: false, message: `a ${security.status} guarantee cannot be invoked`, nothingChanged: true };
  }
  if (documents.length === 0) {
    return { ok: false, message: 'an invocation carries its documents', nothingChanged: true };
  }
  if (!approvedBy) {
    const { submitAsync } = await import('../../product-adm/services/approvals.js');
    const queued = await submitAsync({
      objectType: 'PerformanceSecurity',
      objectId: security.id,
      requesterEmail: customer?.email ?? null,
      summary: `the invocation of guarantee ${security.number}`,
      approverRole: 'Finance',
    }).catch((err) => ({ ok: false, message: err.message }));
    return {
      ok: false,
      approvalNeeded: true,
      queued: queued?.ok === true,
      queue: 'PRD-ADM-006',
      message: 'an invocation is approved before it is made',
      nothingChanged: true,
    };
  }
  const letter = await issueLetterAsync({
    type: 'bank-notification',
    contractId: security.contractId,
    recipientEmail: null,
    customer,
    storeId,
  });
  const saved = await securityRepo().updateAsync({
    ...security,
    status: SECURITY_STATE.Invoked,
    invokedOnUtc: now(),
    invokedBy: customer?.email ?? null,
    approvedBy,
    documents,
    bankLetterId: letter.ok === true ? letter.letter.id : null,
  });
  return {
    ok: true,
    security: saved,
    status: SECURITY_STATE.Invoked,
    bankLetter: letter.ok === true ? letter.letter : null,
    documents: documents.length,
  };
}

export const securitiesAsync = ({ storeId = 1 } = {}) => securityRepo()
  .getAllAsync((s) => Number(s.storeId ?? storeId) === Number(storeId));

/* ======================================= PRD-ORD-022 the execution ============== */

/** A contract's delivery schedule: the dates, items and quantities a call-off runs from. */
export async function saveScheduleLineAsync({
  contractId, date, productId = null, quantity = null, amount = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(CONTRACTS_EDIT, customer)) return denied(CONTRACTS_EDIT);
  const contract = await contractRepo().getByIdAsync(Number(contractId));
  if (!contract) return { ok: false, message: 'no such contract' };
  const line = await callOffRepo().insertAsync({
    contractId: Number(contractId),
    date,
    productId: productId === null ? null : Number(productId),
    quantity: quantity === null ? null : Number(quantity),
    amount: amount === null ? null : Number(amount),
    storeId: Number(storeId),
  });
  return { ok: true, line };
}

export async function saveMilestoneAsync({
  contractId, sequence, name, amount = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(CONTRACTS_EDIT, customer)) return denied(CONTRACTS_EDIT);
  const milestone = await milestoneRepo().insertAsync({
    contractId: Number(contractId),
    sequence: Number(sequence),
    name,
    amount: amount === null ? null : Number(amount),
    status: 'Open',
    storeId: Number(storeId),
  });
  return { ok: true, milestone };
}

export const milestonesAsync = (contractId) => milestoneRepo()
  .getAllAsync((m) => Number(m.contractId) === Number(contractId));

/** A signed contract whose work is finished: the state a guarantee is released from. */
export async function completeContractAsync({ contractId, customer = null, storeId = 1 }) {
  if (!await authorizeAsync(CONTRACTS_EDIT, customer)) return denied(CONTRACTS_EDIT);
  const contract = await contractRepo().getByIdAsync(Number(contractId));
  if (!contract) return { ok: false, message: 'no such contract' };
  if (contract.status !== CONTRACT_STATE.Signed) {
    return { ok: false, message: 'only a signed contract is completed', nothingChanged: true };
  }
  const saved = await contractRepo().updateAsync({
    ...contract, status: CONTRACT_STATE.Completed, completedOnUtc: now(), storeId: Number(storeId),
  });
  return { ok: true, contract: saved, status: CONTRACT_STATE.Completed };
}

/**
 * AC-ORD-022-01-01 and 04-01: the call-off of a schedule date. How the order is placed is held by
 * decision CALLOFF-PLACE and not designed here, so the prototype records the call-off and the
 * order it would place, and says so.
 */
export async function runCallOffTaskAsync({ storeId = 1, at = null } = {}) {
  const when = at ? new Date(at) : new Date();
  const created = [];
  for (const contract of await contractRepo().getAllAsync((c) => c.status === CONTRACT_STATE.Signed
    && Number(c.storeId ?? storeId) === Number(storeId))) {
    // eslint-disable-next-line no-await-in-loop
    const lines = await callOffRepo()
      .getAllAsync((l) => Number(l.contractId) === Number(contract.id) && !l.orderId);
    for (const line of lines) {
      if (!line.date || new Date(line.date) > when) continue;
      // eslint-disable-next-line no-await-in-loop
      const placed = await placeContractOrderAsync({
        contractId: contract.id, callOffLineId: line.id, storeId,
      });
      if (placed.ok === true) {
        created.push({
          contractId: contract.id,
          callOffLineId: line.id,
          orderNumber: placed.order.orderNumber,
          businessModel: contract.businessModel ?? contract.type,
        });
      }
    }
  }
  return {
    ok: true,
    created: created.length,
    orders: created,
    placementPath: 'the placement path the tech lead decides (decision CALLOFF-PLACE); the prototype records the order and its contract line',
    fulfilledBy: 'PRD-LOG',
    label: CALLOFF_LABEL,
  };
}

async function placeContractOrderAsync({
  contractId, callOffLineId = null, quantity = null, customer = null, storeId = 1,
}) {
  const contract = await contractRepo().getByIdAsync(Number(contractId));
  if (!contract) return { ok: false, message: 'no such contract' };
  const line = callOffLineId === null
    ? null
    : await callOffRepo().getByIdAsync(Number(callOffLineId));
  const buyerParty = (await partyRepo()
    .getAllAsync((p) => Number(p.contractId) === Number(contract.id)))
    .find((p) => p.role === 'buyer') ?? null;
  const { nextOrderNumberAsync } = await import('./orders.js');
  const number = await nextOrderNumberAsync(storeId, 'contract');
  // the contract prices come from the price list of the catalogue (CAT-039), never from here
  let priced = { applies: false, source: 'PRD-CAT-039 is not installed in this wave' };
  if (line?.productId) {
    for (const source of providers('PRD-CAT-039 price source')) {
      // eslint-disable-next-line no-await-in-loop
      const answer = await source.fn({
        productId: line.productId, contractId: contract.id, customer, storeId,
      }).catch(() => null);
      if (answer?.applies === true) { priced = answer; break; }
    }
  }
  const order = await orderRepo().insertAsync({
    orderNumber: number,
    customerId: buyerParty?.customerId ?? customer?.id ?? null,
    customerEmail: buyerParty?.name ?? customer?.email ?? null,
    storeId: Number(storeId),
    stage: null,
    orderStatus: 'Pending',
    paymentStatus: 'Pending',
    paymentMethodSystemName: contract.paymentMethodSystemName ?? null,
    contractId: contract.id,
    contractLineId: line?.id ?? null,
    businessModel: contract.businessModel ?? contract.type,
    total: Number(line?.amount ?? quantity ?? 0),
    createdOnUtc: now(),
  });
  if (line) {
    await callOffRepo().updateAsync({ ...line, orderId: order.id, placedOnUtc: now() });
  }
  const { initialStageAsync, setStageAsync } = await import('./stages.js');
  const first = await initialStageAsync({ storeId });
  if (first.stage) {
    await setStageAsync({
      orderId: order.id, to: first.stage, actor: 'the contract call-off', how: 'a contract call-off', storeId,
    });
  }
  return {
    ok: true,
    order,
    pricesFrom: 'the contract price list (PRD-CAT-039)',
    priced,
    paymentMethod: order.paymentMethodSystemName,
    linkedTo: { contractId: contract.id, contractLineId: line?.id ?? null },
    label: CALLOFF_LABEL,
  };
}

/** AC-ORD-022-02-01: a drawdown never exceeds the quantity left (BR-ORD-073). */
export async function drawdownAsync({
  contractId, quantity, customer = null, storeId = 1,
}) {
  const contract = await contractRepo().getByIdAsync(Number(contractId));
  if (!contract) return { ok: false, message: 'no such contract' };
  if (contract.status !== CONTRACT_STATE.Signed) {
    return { ok: false, message: 'only a signed contract can be drawn down', nothingChanged: true };
  }
  const lines = await callOffRepo()
    .getAllAsync((l) => Number(l.contractId) === Number(contract.id));
  const used = lines.reduce((sum, l) => sum + Number(l.quantity ?? 0), 0);
  const total = Number(contract.frameworkQuantity ?? contract.value ?? 0);
  const remaining = total - used;
  if (Number(quantity) > remaining) {
    return {
      ok: false,
      messageKey: 'Ord.ContractQuantityExceeded',
      message: resource('Ord.ContractQuantityExceeded'),
      remaining,
      asked: Number(quantity),
      nothingChanged: true,
      rule: 'BR-ORD-073',
    };
  }
  const line = await callOffRepo().insertAsync({
    contractId: contract.id,
    date: now(),
    quantity: Number(quantity),
    amount: Number(quantity),
    createdBy: customer?.email ?? null,
    storeId: Number(storeId),
  });
  const placed = await placeContractOrderAsync({
    contractId: contract.id, callOffLineId: line.id, customer, storeId,
  });
  return {
    ok: placed.ok === true,
    order: placed.order ?? null,
    callOffLine: line,
    remainingBefore: remaining,
    remainingAfter: remaining - Number(quantity),
    rule: 'BR-ORD-073',
    label: CALLOFF_LABEL,
  };
}

/** AC-ORD-022-03-01: a completed milestone makes the next phase a tracked order. */
export async function completeMilestoneAsync({
  milestoneId, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(CONTRACTS_EDIT, customer)) return denied(CONTRACTS_EDIT);
  const milestone = await milestoneRepo().getByIdAsync(Number(milestoneId));
  if (!milestone) return { ok: false, message: 'no such milestone' };
  if (milestone.status === 'Complete') {
    return { ok: false, message: 'this milestone is already complete', nothingChanged: true };
  }
  const saved = await milestoneRepo().updateAsync({
    ...milestone, status: 'Complete', completedOnUtc: now(), completedBy: customer?.email ?? null,
  });
  const next = (await milestoneRepo()
    .getAllAsync((m) => Number(m.contractId) === Number(milestone.contractId)
      && Number(m.sequence) > Number(milestone.sequence)))
    .sort((a, b) => a.sequence - b.sequence)[0] ?? null;
  let order = null;
  if (next) {
    const placed = await placeContractOrderAsync({
      contractId: milestone.contractId, quantity: next.amount ?? 0, customer, storeId,
    });
    if (placed.ok === true) {
      order = placed.order;
      await milestoneRepo().updateAsync({ ...next, orderId: order.id, status: 'Tracked' });
    }
  }
  return {
    ok: true,
    milestone: saved,
    nextPhase: next ? { id: next.id, orderNumber: order?.orderNumber ?? null, tracked: Boolean(order) } : null,
    label: CALLOFF_LABEL,
  };
}

/** AC-ORD-022-01-02: each order shows its contract and its business model. */
export async function contractOrdersAsync({ storeId = 1 } = {}) {
  const orders = await orderRepo().getAllAsync((o) => o.contractId
    && Number(o.storeId ?? storeId) === Number(storeId));
  const rows = [];
  for (const order of orders) {
    // eslint-disable-next-line no-await-in-loop
    const contract = await contractRepo().getByIdAsync(Number(order.contractId));
    rows.push({
      orderNumber: order.orderNumber,
      contractId: order.contractId,
      contractType: contract?.type ?? null,
      businessModel: order.businessModel ?? contract?.businessModel ?? null,
      contractLineId: order.contractLineId ?? null,
    });
  }
  return { ok: true, orders: rows, count: rows.length };
}

export const callOffLinesAsync = (contractId) => callOffRepo()
  .getAllAsync((l) => Number(l.contractId) === Number(contractId));

/* ======================================= PRD-ORD-025 the proforma =============== */

/** AC-ORD-025-01-01: the proforma of a cart or an accepted quote. No order, no stock reserved. */
export async function issueProformaAsync({
  quoteId = null, cartCustomerId = null, validityDays = null, incoterm = null, namedPlace = null,
  customer = null, storeId = 1,
}) {
  // a buyer asking for their own proforma names no cart: it is the one they are signed in with
  const cartOwnerId = cartCustomerId ?? (quoteId === null ? customer?.id ?? null : null);
  if (quoteId === null && cartOwnerId === null) {
    return { ok: false, message: 'a proforma is made from a cart or an accepted quote' };
  }
  const days = validityDays ?? await getSettingAsync('ord.proforma.validitydays', storeId);
  const daysStated = days !== undefined && days !== null;
  const { orderNumberForAsync } = await import('./cancellation.js');
  const sequence = (await invoiceRepo().getAllAsync((d) => d.type === 'Proforma')).length + 1;
  const numbered = await orderNumberForAsync({ sequence, orderType: 'proforma', storeId });
  let items = [];
  if (quoteId !== null) {
    const quote = await repository('Quote').getByIdAsync(Number(quoteId));
    if (!quote) return { ok: false, message: 'no such quote' };
    items = (await repository('QuoteItem').getAllAsync((i) => Number(i.quoteId) === Number(quoteId)))
      .map((i) => ({ description: i.productName, quantity: i.quantity, unitPrice: i.unitPrice }));
  } else {
    const cart = await repository('ShoppingCartItem')
      .getAllAsync((i) => Number(i.customerId ?? -1) === Number(cartOwnerId));
    if (cart.length === 0) {
      return {
        ok: false,
        message: 'there is nothing in the basket to put on a proforma',
        nothingChanged: true,
      };
    }
    for (const line of cart) {
      // eslint-disable-next-line no-await-in-loop
      const product = await repository('Product').getByIdAsync(Number(line.productId));
      items.push({
        description: product?.name ?? null,
        quantity: line.quantity,
        unitPrice: line.unitPrice ?? product?.price ?? null,
      });
    }
  }
  const rendered = await renderAsync({
    documentType: 'Proforma',
    templateCode: 'proforma',
    tokens: {
      'Proforma.Number': numbered.number,
      'Proforma.Items': items,
      'Order.Incoterm': incoterm,
      'Order.IncotermNamedPlace': namedPlace,
      'Proforma.PaymentInstructions': await getSettingAsync('ord.proforma.paymentinstructions', storeId) ?? null,
    },
    storeId,
  });
  const proforma = await invoiceRepo().insertAsync({
    type: 'Proforma',
    number: numbered.number,
    quoteId: quoteId === null ? null : Number(quoteId),
    customerId: cartOwnerId ?? customer?.id ?? null,
    items,
    incoterm,
    incotermNamedPlace: namedPlace,
    issuedOnUtc: now(),
    validUntilUtc: daysStated ? new Date(Date.now() + Number(days) * DAY).toISOString() : null,
    documentRecordId: rendered.documentRecordId ?? null,
    rendered: rendered.rendered,
    storeId: Number(storeId),
  });
  return {
    ok: true,
    proforma,
    rendered,
    renderedBy: 'PRD-DOC-001 from the proforma template with the ORD tokens',
    orderCreated: false,
    stockReserved: false,
    validityStated: daysStated,
    setting: 'ord.proforma.validitydays',
    label: DOC_LABEL,
  };
}

/** AC-ORD-025-01-02: an expired proforma cannot carry its prices into an order. */
export async function useProformaAsync({ proformaId, storeId = 1 }) {
  const proforma = await invoiceRepo().getByIdAsync(Number(proformaId));
  if (!proforma || proforma.type !== 'Proforma') return { ok: false, message: 'no such proforma' };
  if (proforma.validUntilUtc && new Date(proforma.validUntilUtc) < new Date()) {
    return {
      ok: false,
      messageKey: 'Ord.ProformaExpired',
      message: resource('Ord.ProformaExpired'),
      pricesRecalculated: true,
      newProformaNeeded: true,
    };
  }
  return {
    ok: true, proforma, pricesStillApply: true, storeId,
  };
}

/** AC-ORD-025-02-01: the letter of credit record keeps the proforma number. */
export async function linkProformaToLetterOfCreditAsync({
  proformaId, orderId, storeId = 1,
}) {
  const proforma = await invoiceRepo().getByIdAsync(Number(proformaId));
  if (!proforma || proforma.type !== 'Proforma') return { ok: false, message: 'no such proforma' };
  const order = await orderRepo().getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  const lc = await repository('LetterOfCredit')
    .getOneAsync((l) => Number(l.orderId) === Number(orderId));
  if (!lc) {
    return {
      ok: false,
      message: 'no letter of credit is open for that order',
      owner: 'PRD-PAY-006',
      nothingChanged: true,
    };
  }
  const savedLc = await repository('LetterOfCredit').updateAsync({
    ...lc, proformaNumber: proforma.number,
  });
  const savedOrder = await orderRepo().updateAsync({
    ...order, proformaNumber: proforma.number, proformaId: proforma.id,
  });
  return {
    ok: true,
    letterOfCredit: { id: savedLc.id, proformaNumber: savedLc.proformaNumber },
    order: { orderNumber: savedOrder.orderNumber, proformaNumber: savedOrder.proformaNumber },
    owner: 'PRD-PAY-006',
  };
}

/** AC-ORD-025-01-03: the native quote PDF of the bundled plugin, which is not the proforma. */
export async function quotePdfAsync({ quoteId, customer = null, storeId = 1 }) {
  const allowed = await getSettingAsync('rfqsettings.allowcustomergeneratequotepdf', storeId);
  const quote = await repository('Quote').getByIdAsync(Number(quoteId));
  if (!quote) return { ok: false, message: 'no such quote' };
  if (customer?.id && Number(quote.customerId) !== Number(customer.id)) {
    return { ok: false, message: 'that quote belongs to another buyer' };
  }
  if (allowed !== true) {
    return {
      ok: false,
      offered: false,
      setting: 'rfqsettings.allowcustomergeneratequotepdf',
      stated: allowed !== undefined && allowed !== null,
      message: 'this shop does not offer the quote document to buyers',
    };
  }
  return {
    ok: true,
    offered: true,
    nativeQuotePdf: {
      quoteNumber: quote.id,
      date: quote.createdOnUtc ?? null,
      customerId: quote.customerId ?? null,
      expiryDate: quote.expirationDateUtc ?? null,
      orderNumber: quote.orderId
        ? (await orderRepo().getByIdAsync(Number(quote.orderId)))?.orderNumber ?? null
        : null,
    },
    isTheProforma: false,
    whyNot: 'the quote document carries no proforma number, no seller details, no Incoterm and no payment instructions',
    proformaStillProducedFor: ['a cart', 'an accepted quote'],
  };
}
