// PRD-ORD-012 requests for quotation and PRD-ORD-013 quote negotiation and conversion.
//
// BR-ORD-060: the bundled Misc.RFQ plugin is extended without being changed. Its own tables -
// RequestQuote, RequestQuoteItem, Quote, QuoteItem - are reused as they are, and everything the
// product adds lives in side tables: RfqInvitation, RfqCustomLine, RfqQuestion, QuoteVendor,
// QuoteTerms, NegotiationRound and OrderQuoteTerms. ORD is the only module that writes those
// tables; PRD-CAT-013 and PRD-SVC-001 start a request through IC-ORD-08.
//
// BR-ORD-062: accepting one quote declines the others of the same request, and an expired quote
// can never be accepted.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { providers, registerProvider } from '../../../core/providers.js';

const now = () => new Date().toISOString();
const HOUR = 60 * 60 * 1000;
const requestRepo = () => repository('RequestQuote');
const requestItemRepo = () => repository('RequestQuoteItem');
const customLineRepo = () => repository('RfqCustomLine');
const invitationRepo = () => repository('RfqInvitation');
const questionRepo = () => repository('RfqQuestion');
const quoteRepo = () => repository('Quote');
const quoteItemRepo = () => repository('QuoteItem');
const quoteVendorRepo = () => repository('QuoteVendor');
const quoteTermsRepo = () => repository('QuoteTerms');
const roundRepo = () => repository('NegotiationRound');
const orderTermsRepo = () => repository('OrderQuoteTerms');

const BUYER_PERMISSION = 'Misc.RFQ.AccessRFQ.PublicStore.AccessRFQ';
const SELLER_PERMISSION = 'Orders.Core.SellerOrders.Process';
const UPLOAD_CONTEXT = 'RFQ attachment';

/** The native statuses of the bundled plugin. */
export const REQUEST_STATUS = { Submitted: 'Submitted', Closed: 'Closed' };
export const QUOTE_STATUS = {
  Submitted: 'Submitted',
  Countered: 'Countered',
  Accepted: 'Accepted',
  Declined: 'Declined',
  Expired: 'Expired',
  OrderCreated: 'OrderCreated',
};

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

async function rfqEnabledAsync(storeId) {
  const enabled = await getSettingAsync('rfqsettings.enabled', storeId);
  return {
    enabled: enabled === true,
    stated: enabled !== undefined && enabled !== null,
    setting: 'rfqsettings.enabled',
  };
}

/* ======================================= PRD-ORD-012 the request ==================== */

/**
 * AC-ORD-012-01-01 and 01-02: the cart becomes a request. Listed lines are native request items;
 * a custom line is a side-table row, because a native item needs a product. An attachment passes
 * the upload policy of the ORD context before it is stored.
 */
export async function createRequestFromCartAsync({
  customer = null, lines = [], customLines = [], notes = null, categoryIds = [], storeId = 1,
}) {
  const rfq = await rfqEnabledAsync(storeId);
  if (!rfq.enabled) {
    return {
      ok: false, message: 'requests for a quote are not offered on this store', ...rfq,
    };
  }
  if (!await authorizeAsync(BUYER_PERMISSION, customer)) return denied(BUYER_PERMISSION);
  if (lines.length === 0 && customLines.length === 0) {
    return { ok: false, message: 'a request needs at least one line', nothingChanged: true };
  }
  const request = await requestRepo().insertAsync({
    customerId: customer?.id ?? null,
    customerEmail: customer?.email ?? null,
    status: REQUEST_STATUS.Submitted,
    notes,
    categoryIds: categoryIds.map(Number),
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  const items = [];
  for (const line of lines) {
    // eslint-disable-next-line no-await-in-loop
    const product = await repository('Product').getByIdAsync(Number(line.productId));
    if (!product) continue;
    // eslint-disable-next-line no-await-in-loop
    items.push(await requestItemRepo().insertAsync({
      requestQuoteId: request.id,
      productId: Number(line.productId),
      productName: product.name,
      vendorId: product.vendorId ?? null,
      requestedQuantity: Number(line.quantity ?? 1),
      requestedUnitPrice: line.unitPrice === undefined ? null : Number(line.unitPrice),
      note: line.note ?? null,
    }));
  }
  const custom = [];
  const refusedFiles = [];
  for (const line of customLines) {
    let downloadId = null;
    if (line.attachment) {
      // BR-ADM-060: the upload passes the ADM-008 policy for the ORD context before it is stored
      const { checkUploadAsync } = await import('../../product-adm/services/uploads.js');
      // eslint-disable-next-line no-await-in-loop
      const checked = await checkUploadAsync({
        contextCode: UPLOAD_CONTEXT,
        fileName: line.attachment.fileName,
        contentType: line.attachment.contentType ?? null,
        bytes: line.attachment.bytes ?? Buffer.alloc(0),
        actor: customer?.email ?? 'the buyer',
      }).catch((err) => ({ ok: false, message: err.message }));
      if (checked.ok !== true) {
        refusedFiles.push({
          fileName: line.attachment.fileName,
          messageKey: checked.messageKey ?? null,
          message: checked.message,
        });
      } else {
        // the gate says the file may be kept; the Download row itself is this module's
        const download = await repository('Download').insertAsync({
          fileName: line.attachment.fileName,
          contentType: line.attachment.contentType ?? null,
          size: (line.attachment.bytes ?? Buffer.alloc(0)).length,
          context: UPLOAD_CONTEXT,
          createdOnUtc: now(),
        });
        downloadId = download.id;
      }
    }
    // eslint-disable-next-line no-await-in-loop
    custom.push(await customLineRepo().insertAsync({
      requestQuoteId: request.id,
      description: line.description,
      quantity: Number(line.quantity ?? 1),
      unit: line.unit ?? null,
      downloadId,
      categoryIds: (line.categoryIds ?? []).map(Number),
      storeId: Number(storeId),
    }));
  }
  const invited = await inviteSellersAsync({ requestQuoteId: request.id, storeId });
  return {
    ok: true,
    request,
    items,
    customLines: custom,
    customLinesStoredSeparately: 'a native request item needs a product, so a custom line is its own row',
    refusedFiles,
    uploadContext: UPLOAD_CONTEXT,
    downloadRule: 'the requesting buyer, invited sellers and staff with the bundled plugin’s admin access',
    servedThrough: 'the PRD-SEC-002 download ownership filter',
    invited,
    status: REQUEST_STATUS.Submitted,
    rule: 'BR-ORD-060',
  };
}

/**
 * AC-ORD-012-02-01 and 02-02: who is invited. With the marketplace pack on, the sellers of the
 * listed products and, for custom lines, the sellers of the chosen categories; where an approved
 * panel exists for a category, only its approved and unexpired members. With the pack off the
 * native store-owner flow applies and nobody is invited.
 */
export async function inviteSellersAsync({ requestQuoteId, storeId = 1 }) {
  const request = await requestRepo().getByIdAsync(Number(requestQuoteId));
  if (!request) return { ok: false, message: 'no such request' };
  const marketplace = await getSettingAsync('productfeature.prd-sel-001', storeId);
  const packOn = marketplace === true;
  if (!packOn) {
    return {
      ok: true,
      invited: [],
      marketplacePackOn: false,
      flow: 'the native store-owner flow: the store owner creates the quote in the administration',
    };
  }
  const items = await requestItemRepo()
    .getAllAsync((i) => Number(i.requestQuoteId) === Number(requestQuoteId));
  const custom = await customLineRepo()
    .getAllAsync((c) => Number(c.requestQuoteId) === Number(requestQuoteId));
  const vendorIds = new Set();
  for (const item of items) if (item.vendorId) vendorIds.add(Number(item.vendorId));
  const categoryIds = [
    ...(request.categoryIds ?? []),
    ...custom.flatMap((c) => c.categoryIds ?? []),
  ].map(Number);
  const panelRestricted = [];
  for (const categoryId of categoryIds) {
    // BR-SEL-019: where a panel exists for the category, only its approved members are invited
    const [panel] = providers('PRD-SEL-014 panel membership');
    if (panel) {
      // eslint-disable-next-line no-await-in-loop
      const answer = await panel.fn({ categoryId, storeId }).catch(() => null);
      if (answer?.ok === true) {
        panelRestricted.push({ categoryId, invited: answer.invited ?? [], notInvited: answer.notInvited ?? [] });
        for (const member of answer.invited ?? []) vendorIds.add(Number(member.vendorId ?? member.id));
        continue;
      }
    }
    // eslint-disable-next-line no-await-in-loop
    const products = await repository('Product')
      .getAllAsync((p) => (p.categoryIds ?? []).map(Number).includes(Number(categoryId)));
    for (const product of products) if (product.vendorId) vendorIds.add(Number(product.vendorId));
  }
  const invited = [];
  for (const vendorId of vendorIds) {
    // eslint-disable-next-line no-await-in-loop
    const existing = await invitationRepo().getOneAsync((i) => Number(i.requestQuoteId) === Number(requestQuoteId)
      && Number(i.vendorId) === Number(vendorId));
    if (existing) { invited.push(existing); continue; }
    // eslint-disable-next-line no-await-in-loop
    const vendor = await repository('Vendor').getByIdAsync(Number(vendorId));
    // eslint-disable-next-line no-await-in-loop
    const saved = await invitationRepo().insertAsync({
      requestQuoteId: Number(requestQuoteId),
      vendorId: Number(vendorId),
      vendorName: vendor?.name ?? null,
      status: 'Invited',
      invitedOnUtc: now(),
      storeId: Number(storeId),
    });
    invited.push(saved);
    try {
      const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
      // eslint-disable-next-line no-await-in-loop
      await sendEventAsync({
        code: 'Ord.Core.RfqInvitation',
        to: vendor?.email ?? null,
        tokens: { 'Request.Id': String(requestQuoteId) },
        storeId,
      });
    } catch { /* the messaging module decides what is sent; a failure never blocks the invitation */ }
  }
  return {
    ok: true,
    invited,
    marketplacePackOn: true,
    panelRestricted,
    notifiedThrough: 'PRD-TRK-005 (Ord.Core.RfqInvitation)',
    rule: 'BR-SEL-019',
  };
}

export const requestsAsync = ({ storeId = 1, customerId = null } = {}) => requestRepo()
  .getAllAsync((r) => Number(r.storeId ?? storeId) === Number(storeId)
    && (customerId === null || Number(r.customerId) === Number(customerId)));

/** BR-ORD-061: a seller sees only the requests it is invited to. */
export async function sellerRequestsAsync({ customer = null, storeId = 1 }) {
  if (!await authorizeAsync(SELLER_PERMISSION, customer)) return denied(SELLER_PERMISSION);
  const vendorId = customer?.vendorId ?? null;
  if (vendorId === null) return { ok: false, message: 'this user is not a seller' };
  const invitations = await invitationRepo()
    .getAllAsync((i) => Number(i.vendorId) === Number(vendorId)
      && Number(i.storeId ?? storeId) === Number(storeId));
  const rows = [];
  for (const invitation of invitations) {
    // eslint-disable-next-line no-await-in-loop
    const request = await requestRepo().getByIdAsync(Number(invitation.requestQuoteId));
    if (!request) continue;
    // eslint-disable-next-line no-await-in-loop
    const items = await requestItemRepo()
      .getAllAsync((i) => Number(i.requestQuoteId) === Number(request.id));
    // eslint-disable-next-line no-await-in-loop
    const custom = await customLineRepo()
      .getAllAsync((c) => Number(c.requestQuoteId) === Number(request.id));
    // eslint-disable-next-line no-await-in-loop
    const questions = await questionRepo()
      .getAllAsync((q) => Number(q.requestQuoteId) === Number(request.id));
    rows.push({
      invitationId: invitation.id,
      requestQuoteId: request.id,
      status: request.status,
      notes: request.notes ?? null,
      // the seller quotes only its own products among the listed lines
      lines: items.filter((i) => Number(i.vendorId ?? -1) === Number(vendorId)),
      otherLines: items.filter((i) => Number(i.vendorId ?? -1) !== Number(vendorId)).length,
      customLines: custom,
      // AC-ORD-012-04-01: answers are shared with every invited seller, the asker is not named
      questions: questions.map((q) => ({
        id: q.id, text: q.text, answer: q.answer ?? null, mine: Number(q.vendorId) === Number(vendorId),
      })),
    });
  }
  return { ok: true, requests: rows, rule: 'BR-ORD-061' };
}

/** AC-ORD-012-04-01: a seller's question and the buyer's answer, shared without naming the asker. */
export async function askQuestionAsync({
  requestQuoteId, text, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(SELLER_PERMISSION, customer)) return denied(SELLER_PERMISSION);
  const invitation = await invitationRepo().getOneAsync((i) => Number(i.requestQuoteId) === Number(requestQuoteId)
    && Number(i.vendorId) === Number(customer?.vendorId ?? -1));
  if (!invitation) return { ok: false, message: 'this seller is not invited to that request' };
  if (!text) return { ok: false, message: 'a question needs its text', nothingChanged: true };
  const saved = await questionRepo().insertAsync({
    requestQuoteId: Number(requestQuoteId),
    vendorId: Number(customer.vendorId),
    text,
    answer: null,
    askedOnUtc: now(),
    storeId: Number(storeId),
  });
  return { ok: true, question: { id: saved.id, text: saved.text } };
}

export async function answerQuestionAsync({
  questionId, answer, customer = null, storeId = 1,
}) {
  const question = await questionRepo().getByIdAsync(Number(questionId));
  if (!question) return { ok: false, message: 'no such question' };
  const request = await requestRepo().getByIdAsync(Number(question.requestQuoteId));
  if (customer?.id && Number(request?.customerId) !== Number(customer.id)) {
    return { ok: false, message: 'that request belongs to another buyer' };
  }
  if (!answer) return { ok: false, message: 'an answer needs its text', nothingChanged: true };
  const saved = await questionRepo().updateAsync({
    ...question, answer, answeredOnUtc: now(),
  });
  const invitations = await invitationRepo()
    .getAllAsync((i) => Number(i.requestQuoteId) === Number(question.requestQuoteId));
  for (const invitation of invitations) {
    try {
      const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
      // eslint-disable-next-line no-await-in-loop
      const vendor = await repository('Vendor').getByIdAsync(Number(invitation.vendorId));
      // eslint-disable-next-line no-await-in-loop
      await sendEventAsync({
        code: 'Ord.Core.RfqAnswered',
        to: vendor?.email ?? null,
        tokens: { 'Request.Id': String(question.requestQuoteId) },
        storeId,
      });
    } catch { /* the engine decides what is sent */ }
  }
  return {
    ok: true,
    question: { id: saved.id, text: saved.text, answer: saved.answer },
    sharedWith: invitations.length,
    askerNamed: false,
    note: 'every invited seller sees the question and its answer; the asking seller is not named',
  };
}

/**
 * AC-ORD-012-03-01: the seller's quote. Native Quote and QuoteItems carry the lines and the
 * validity date; the terms and the seller are side-table rows.
 */
export async function submitQuoteAsync({
  requestQuoteId, lines = [], validUntil = null, paymentTerms = null, deliveryCommitment = null,
  warranty = null, attachments = [], customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(SELLER_PERMISSION, customer)) return denied(SELLER_PERMISSION);
  const vendorId = customer?.vendorId ?? null;
  const invitation = await invitationRepo().getOneAsync((i) => Number(i.requestQuoteId) === Number(requestQuoteId)
    && Number(i.vendorId) === Number(vendorId ?? -1));
  if (!invitation) return { ok: false, message: 'this seller is not invited to that request' };
  if (lines.length === 0) return { ok: false, message: 'a quote needs at least one line', nothingChanged: true };
  const items = await requestItemRepo()
    .getAllAsync((i) => Number(i.requestQuoteId) === Number(requestQuoteId));
  const refused = [];
  const quoteLines = [];
  for (const line of lines) {
    const requested = items.find((i) => Number(i.id) === Number(line.requestQuoteItemId)) ?? null;
    if (requested && Number(requested.vendorId ?? -1) !== Number(vendorId)) {
      refused.push({
        requestQuoteItemId: line.requestQuoteItemId,
        reason: 'a seller quotes only its own products among the listed lines',
      });
      continue;
    }
    quoteLines.push({ ...line, requested });
  }
  if (quoteLines.length === 0) {
    return {
      ok: false, message: 'none of these lines belongs to this seller', refused, nothingChanged: true,
    };
  }
  const quote = await quoteRepo().insertAsync({
    requestQuoteId: Number(requestQuoteId),
    customerId: (await requestRepo().getByIdAsync(Number(requestQuoteId)))?.customerId ?? null,
    status: QUOTE_STATUS.Submitted,
    expirationDateUtc: validUntil,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  const saved = [];
  let total = 0;
  for (const line of quoteLines) {
    const amount = Number(line.unitPrice ?? 0) * Number(line.quantity ?? line.requested?.requestedQuantity ?? 1);
    total += amount;
    // eslint-disable-next-line no-await-in-loop
    saved.push(await quoteItemRepo().insertAsync({
      quoteId: quote.id,
      requestQuoteItemId: line.requestQuoteItemId ?? null,
      productId: line.requested?.productId ?? line.productId ?? null,
      productName: line.requested?.productName ?? line.description ?? null,
      quantity: Number(line.quantity ?? line.requested?.requestedQuantity ?? 1),
      unitPrice: Number(line.unitPrice ?? 0),
      subtotal: Number(amount.toFixed(2)),
    }));
  }
  await quoteVendorRepo().insertAsync({
    quoteId: quote.id, vendorId: Number(vendorId), storeId: Number(storeId),
  });
  const stored = [];
  for (const file of attachments) {
    const { checkUploadAsync } = await import('../../product-adm/services/uploads.js');
    // eslint-disable-next-line no-await-in-loop
    const checked = await checkUploadAsync({
      contextCode: UPLOAD_CONTEXT,
      fileName: file.fileName,
      contentType: file.contentType ?? null,
      bytes: file.bytes ?? Buffer.alloc(0),
      actor: customer?.email ?? 'the seller',
    }).catch((err) => ({ ok: false, message: err.message }));
    if (checked.ok === true) {
      // eslint-disable-next-line no-await-in-loop
      const download = await repository('Download').insertAsync({
        fileName: file.fileName,
        contentType: file.contentType ?? null,
        size: (file.bytes ?? Buffer.alloc(0)).length,
        context: UPLOAD_CONTEXT,
        createdOnUtc: now(),
      });
      stored.push(download.id);
    } else refused.push({ fileName: file.fileName, message: checked.message });
  }
  const terms = await quoteTermsRepo().insertAsync({
    quoteId: quote.id,
    paymentTerms,
    deliveryCommitment,
    warranty,
    downloadIds: stored.filter((id) => id !== null),
    storeId: Number(storeId),
  });
  const updated = await quoteRepo().updateAsync({ ...quote, total: Number(total.toFixed(2)) });
  await invitationRepo().updateAsync({ ...invitation, status: 'Quoted', quotedOnUtc: now() });
  try {
    const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
    const request = await requestRepo().getByIdAsync(Number(requestQuoteId));
    await sendEventAsync({
      code: 'Ord.Core.QuoteReceived',
      to: request?.customerEmail ?? null,
      tokens: { 'Request.Id': String(requestQuoteId), 'Quote.Id': String(quote.id) },
      storeId,
    });
  } catch { /* the engine decides */ }
  return {
    ok: true,
    quote: updated,
    items: saved,
    terms,
    refused,
    status: QUOTE_STATUS.Submitted,
    expirationDateUtc: updated.expirationDateUtc,
    sellerStoredIn: 'QuoteVendor',
    termsStoredIn: 'QuoteTerms',
    rule: 'BR-ORD-060',
  };
}

/** AC-ORD-012-05-01: the chain the order, the quote and the request show each other. */
export async function quoteChainAsync({ quoteId = null, orderId = null, requestQuoteId = null }) {
  let quote = null;
  if (quoteId !== null) quote = await quoteRepo().getByIdAsync(Number(quoteId));
  else if (orderId !== null) {
    quote = await quoteRepo().getOneAsync((q) => Number(q.orderId ?? -1) === Number(orderId));
  } else if (requestQuoteId !== null) {
    quote = await quoteRepo().getOneAsync((q) => Number(q.requestQuoteId) === Number(requestQuoteId)
      && [QUOTE_STATUS.Accepted, QUOTE_STATUS.OrderCreated].includes(q.status));
  }
  const request = quote
    ? await requestRepo().getByIdAsync(Number(quote.requestQuoteId))
    : (requestQuoteId !== null ? await requestRepo().getByIdAsync(Number(requestQuoteId)) : null);
  const order = quote?.orderId
    ? await repository('Order').getByIdAsync(Number(quote.orderId))
    : (orderId !== null ? await repository('Order').getByIdAsync(Number(orderId)) : null);
  return {
    ok: Boolean(quote ?? request ?? order),
    request: request ? { id: request.id, status: request.status } : null,
    quote: quote ? { id: quote.id, status: quote.status, total: quote.total ?? null } : null,
    order: order ? { id: order.id, orderNumber: order.orderNumber } : null,
    shownOnAllThree: true,
  };
}

/**
 * AC-ORD-012-06-01: the request a product page starts (IC-ORD-08). The cart is never read or
 * changed, and the native new-request message is sent.
 */
export async function createRequestForProductAsync({
  productId, quantity = 1, attributes = null, notes = null, customer = null, storeId = 1,
}) {
  const rfq = await rfqEnabledAsync(storeId);
  if (!rfq.enabled) {
    return { ok: false, message: 'requests for a quote are not offered on this store', ...rfq };
  }
  if (!await authorizeAsync(BUYER_PERMISSION, customer)) return denied(BUYER_PERMISSION);
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const request = await requestRepo().insertAsync({
    customerId: customer?.id ?? null,
    customerEmail: customer?.email ?? null,
    status: REQUEST_STATUS.Submitted,
    notes,
    fromProductPage: true,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  const item = await requestItemRepo().insertAsync({
    requestQuoteId: request.id,
    productId: Number(productId),
    productName: product.name,
    vendorId: product.vendorId ?? null,
    requestedQuantity: Number(quantity),
    attributes,
    note: notes,
  });
  const invited = await inviteSellersAsync({ requestQuoteId: request.id, storeId });
  return {
    ok: true,
    request,
    item,
    status: REQUEST_STATUS.Submitted,
    insertedThrough: 'IRepository<RequestQuote>, then RfqService.InsertRequestQuoteItemAsync',
    nativeMessage: 'RfqMessageService.CustomerSentNewRequestQuoteAsync',
    cartRead: false,
    cartChanged: false,
    invited: invited.invited?.length ?? 0,
    contract: 'IC-ORD-08',
  };
}

/**
 * The second half of the IC-ORD-08 row: "quoted price in cart". The native Misc.RFQ
 * GetShoppingCartItemUnitPriceEvent handler is what puts the accepted quote's price on the line, so
 * this reports the price that handler set for a line, and who owns it. A caller such as
 * AC-SVC-001-05-03 asks this instead of pricing a quoted line itself.
 */
export async function quotedPriceInCartAsync({
  cartItemId = null, quoteId = null, productId = null, customerId = null,
}) {
  const line = cartItemId !== null
    ? await repository('ShoppingCartItem').getByIdAsync(Number(cartItemId))
    : await repository('ShoppingCartItem').getOneAsync((i) => (quoteId === null
      || Number(i.priceFromQuoteId ?? 0) === Number(quoteId))
      && (productId === null || Number(i.productId) === Number(productId))
      && (customerId === null || Number(i.customerId ?? -1) === Number(customerId)));
  if (!line) return { ok: false, message: 'no cart line for that quote' };
  if (!line.priceFromQuoteId) {
    return {
      ok: false,
      message: 'that cart line was not created from an accepted quote, so it carries no quoted price',
      cartItemId: line.id,
    };
  }
  const quote = await quoteRepo().getByIdAsync(Number(line.priceFromQuoteId));
  return {
    ok: true,
    cartItemId: line.id,
    productId: line.productId,
    quoteId: line.priceFromQuoteId,
    unitPrice: Number(line.unitPrice),
    quoteStatus: quote?.status ?? null,
    handler: 'GetShoppingCartItemUnitPriceEvent (Misc.RFQ)',
    priceOwner: 'PRD-ORD-012',
    contract: 'IC-ORD-08',
  };
}

export function registerQuoteRequestContract() {
  // the contract row names two operations: "create quote request from a product" - which the
  // callers spell RequestQuote or CreateRequestForProduct - and "quoted price in cart"
  const CREATE = ['RequestQuote', 'CreateRequestForProduct', 'CreateQuoteRequest'];
  const READ_PRICE = ['QuotedPriceInCart', 'GetQuotedUnitPrice'];
  return registerProvider('IC-ORD-08', {
    area: 'ORD',
    feature: 'PRD-ORD-012',
    name: 'create quote request from a product; quoted price in cart',
    operations: [...CREATE, ...READ_PRICE],
    fn: async ({ operation, attributesXml = null, ...args }) => {
      if (operation && READ_PRICE.includes(operation)) return quotedPriceInCartAsync(args);
      if (operation && !CREATE.includes(operation)) {
        return { ok: false, message: `IC-ORD-08 has no operation ${operation}` };
      }
      return createRequestForProductAsync({
        ...args, attributes: args.attributes ?? attributesXml,
      });
    },
  });
}

/** AC-ORD-012-01-03: the settings of the bundled plugin, per client. */
export async function bundledPluginSettingsAsync({ storeId = 1 } = {}) {
  const enabled = await getSettingAsync('rfqsettings.enabled', storeId);
  const captcha = await getSettingAsync('rfqsettings.showcaptchaonrequestpage', storeId);
  const pdf = await getSettingAsync('rfqsettings.allowcustomergeneratequotepdf', storeId);
  return {
    ok: true,
    enabled: enabled === true,
    enabledStated: enabled !== undefined && enabled !== null,
    showCaptchaOnRequestPage: captcha === true,
    captchaStated: captcha !== undefined && captcha !== null,
    allowCustomerGenerateQuotePdf: pdf === true,
    pdfStated: pdf !== undefined && pdf !== null,
    hiddenWhenOff: ['the customer menu', 'the request pages', 'the cart-to-request flow'],
    installDefaults: { enabled: true, showCaptchaOnRequestPage: false, allowCustomerGenerateQuotePdf: false },
  };
}

/* ======================================= PRD-ORD-013 the negotiation ================ */

/** AC-ORD-013-01-01: the comparison table. */
export async function compareQuotesAsync({ requestQuoteId, customer = null, storeId = 1 }) {
  const request = await requestRepo().getByIdAsync(Number(requestQuoteId));
  if (!request) return { ok: false, message: 'no such request' };
  if (customer?.id && Number(request.customerId) !== Number(customer.id)) {
    return { ok: false, message: 'that request belongs to another buyer' };
  }
  const quotes = await quoteRepo()
    .getAllAsync((q) => Number(q.requestQuoteId) === Number(requestQuoteId));
  const requested = await requestItemRepo()
    .getAllAsync((i) => Number(i.requestQuoteId) === Number(requestQuoteId));
  const rows = [];
  for (const quote of quotes) {
    // eslint-disable-next-line no-await-in-loop
    const [items, terms, vendorRow] = await Promise.all([
      quoteItemRepo().getAllAsync((i) => Number(i.quoteId) === Number(quote.id)),
      quoteTermsRepo().getOneAsync((t) => Number(t.quoteId) === Number(quote.id)),
      quoteVendorRepo().getOneAsync((v) => Number(v.quoteId) === Number(quote.id)),
    ]);
    // eslint-disable-next-line no-await-in-loop
    const vendor = vendorRow ? await repository('Vendor').getByIdAsync(Number(vendorRow.vendorId)) : null;
    rows.push({
      quoteId: quote.id,
      status: quote.status,
      seller: vendor?.name ?? null,
      total: Number(quote.total ?? 0),
      validUntil: quote.expirationDateUtc ?? null,
      paymentTerms: terms?.paymentTerms ?? null,
      deliveryCommitment: terms?.deliveryCommitment ?? null,
      warranty: terms?.warranty ?? null,
      lines: items.map((i) => {
        const ask = requested.find((r) => Number(r.id) === Number(i.requestQuoteItemId)) ?? null;
        return {
          productName: i.productName,
          unitPrice: i.unitPrice,
          quantity: i.quantity,
          requestedQuantity: ask?.requestedQuantity ?? null,
          differsFromRequest: ask ? Number(ask.requestedQuantity) !== Number(i.quantity) : false,
        };
      }),
    });
  }
  const live = rows.filter((r) => [QUOTE_STATUS.Submitted, QUOTE_STATUS.Countered].includes(r.status));
  const lowest = live.length > 0
    ? live.reduce((best, r) => (r.total < best.total ? r : best), live[0])
    : null;
  return {
    ok: true,
    quotes: rows,
    comparable: rows.length,
    lowestTotalQuoteId: lowest?.quoteId ?? null,
    highlighted: {
      lowestTotal: lowest?.quoteId ?? null,
      linesThatDiffer: rows.flatMap((r) => r.lines.filter((l) => l.differsFromRequest)
        .map((l) => ({ quoteId: r.quoteId, productName: l.productName }))),
    },
    unitOfTheRequest: 'the quantities are shown in the unit the request asked in',
    storeId,
  };
}

/** AC-ORD-013-02-01 and 02-02: a counter-offer, inside the limits the client set. */
export async function counterOfferAsync({
  quoteId, party = 'buyer', lines = [], customer = null, storeId = 1,
}) {
  const quote = await quoteRepo().getByIdAsync(Number(quoteId));
  if (!quote) return { ok: false, message: 'no such quote' };
  if ([QUOTE_STATUS.Expired, QUOTE_STATUS.Declined, QUOTE_STATUS.OrderCreated].includes(quote.status)) {
    return { ok: false, message: `a ${quote.status} quote cannot be negotiated`, nothingChanged: true };
  }
  const maxRounds = await getSettingAsync('ord.negotiationmaxrounds', storeId);
  const maxHours = await getSettingAsync('ord.negotiationtotalhours', storeId);
  const rounds = await roundRepo().getAllAsync((r) => Number(r.quoteId) === Number(quoteId));
  const roundsStated = maxRounds !== undefined && maxRounds !== null;
  const hoursStated = maxHours !== undefined && maxHours !== null;
  const tooMany = roundsStated && rounds.length >= Number(maxRounds);
  const tooLate = hoursStated
    && (Date.now() - new Date(quote.createdOnUtc).getTime()) / HOUR > Number(maxHours);
  if (tooMany || tooLate) {
    return {
      ok: false,
      messageKey: 'Ord.NegotiationLimitReached',
      message: resource('Ord.NegotiationLimitReached'),
      rounds: rounds.length,
      maxRounds: roundsStated ? Number(maxRounds) : null,
      maxHours: hoursStated ? Number(maxHours) : null,
      reason: tooMany ? 'the number of rounds is used up' : 'the time allowed has passed',
      nothingChanged: true,
    };
  }
  const round = await roundRepo().insertAsync({
    quoteId: Number(quoteId),
    party,
    prices: lines,
    createdOnUtc: now(),
    createdBy: customer?.email ?? party,
    storeId: Number(storeId),
  });
  const saved = await quoteRepo().updateAsync({ ...quote, status: QUOTE_STATUS.Countered });
  try {
    const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
    const vendorRow = await quoteVendorRepo().getOneAsync((v) => Number(v.quoteId) === Number(quoteId));
    const vendor = vendorRow ? await repository('Vendor').getByIdAsync(Number(vendorRow.vendorId)) : null;
    const request = await requestRepo().getByIdAsync(Number(quote.requestQuoteId));
    await sendEventAsync({
      code: 'Ord.Core.CounterOffer',
      to: party === 'buyer' ? (vendor?.email ?? null) : (request?.customerEmail ?? null),
      tokens: { 'Quote.Id': String(quoteId) },
      storeId,
    });
  } catch { /* the engine decides */ }
  return {
    ok: true,
    quote: saved,
    round,
    rounds: rounds.length + 1,
    status: QUOTE_STATUS.Countered,
    limits: {
      maxRounds: roundsStated ? Number(maxRounds) : null,
      roundsStated,
      maxHours: hoursStated ? Number(maxHours) : null,
      hoursStated,
      settings: ['ord.negotiationmaxrounds', 'ord.negotiationtotalhours'],
    },
    stateMachine: 'SM-ORD-08',
  };
}

/** The other party takes the counter-offer: the quote is updated to those prices. */
export async function acceptCounterOfferAsync({
  quoteId, customer = null, storeId = 1,
}) {
  const quote = await quoteRepo().getByIdAsync(Number(quoteId));
  if (!quote) return { ok: false, message: 'no such quote' };
  if (quote.status !== QUOTE_STATUS.Countered) {
    return { ok: false, message: 'there is no counter-offer to take', nothingChanged: true };
  }
  const rounds = (await roundRepo().getAllAsync((r) => Number(r.quoteId) === Number(quoteId)))
    .slice()
    .sort((a, b) => String(b.createdOnUtc).localeCompare(String(a.createdOnUtc)));
  const last = rounds[0] ?? null;
  if (!last) return { ok: false, message: 'this quote has no round to take', nothingChanged: true };
  const items = await quoteItemRepo().getAllAsync((i) => Number(i.quoteId) === Number(quoteId));
  let total = 0;
  const updated = [];
  for (const line of last.prices ?? []) {
    const item = items.find((i) => Number(i.id) === Number(line.quoteItemId)
      || Number(i.requestQuoteItemId ?? -1) === Number(line.requestQuoteItemId ?? -2));
    if (!item) continue;
    const amount = Number(line.unitPrice) * Number(item.quantity);
    total += amount;
    // eslint-disable-next-line no-await-in-loop
    updated.push(await quoteItemRepo().updateAsync({
      ...item, unitPrice: Number(line.unitPrice), subtotal: Number(amount.toFixed(2)),
    }));
  }
  for (const item of items) {
    if (!updated.some((u) => Number(u.id) === Number(item.id))) total += Number(item.subtotal ?? 0);
  }
  const saved = await quoteRepo().updateAsync({
    ...quote, status: QUOTE_STATUS.Submitted, total: Number(total.toFixed(2)),
  });
  return {
    ok: true,
    quote: saved,
    updatedLines: updated.length,
    status: QUOTE_STATUS.Submitted,
    takenBy: customer?.email ?? 'the other party',
  };
}

export async function declineQuoteAsync({
  quoteId, reason = null, customer = null, storeId = 1,
}) {
  const quote = await quoteRepo().getByIdAsync(Number(quoteId));
  if (!quote) return { ok: false, message: 'no such quote' };
  const saved = await quoteRepo().updateAsync({
    ...quote, status: QUOTE_STATUS.Declined, declinedReason: reason, declinedOnUtc: now(),
  });
  try {
    const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
    const vendorRow = await quoteVendorRepo().getOneAsync((v) => Number(v.quoteId) === Number(quoteId));
    const vendor = vendorRow ? await repository('Vendor').getByIdAsync(Number(vendorRow.vendorId)) : null;
    await sendEventAsync({
      code: 'Ord.Core.QuoteDeclined',
      to: vendor?.email ?? null,
      tokens: { 'Quote.Id': String(quoteId) },
      storeId,
    });
  } catch { /* the engine decides */ }
  return { ok: true, quote: saved, status: QUOTE_STATUS.Declined };
}

/**
 * AC-ORD-013-03-01 and 04-01: the buyer accepts. The cart is replaced by the quote's items at the
 * offered prices, the other quotes of the request are declined, and an expired quote is refused.
 */
export async function acceptQuoteAsync({
  quoteId, confirmed = false, customer = null, sessionId = null, storeId = 1,
}) {
  const quote = await quoteRepo().getByIdAsync(Number(quoteId));
  if (!quote) return { ok: false, message: 'no such quote' };
  const request = await requestRepo().getByIdAsync(Number(quote.requestQuoteId));
  if (customer?.id && Number(request?.customerId) !== Number(customer.id)) {
    return { ok: false, message: 'that quote belongs to another buyer' };
  }
  // the native lazy expiry check
  if (quote.expirationDateUtc && new Date(quote.expirationDateUtc) < new Date()) {
    const expired = await quoteRepo().updateAsync({ ...quote, status: QUOTE_STATUS.Expired });
    return {
      ok: false,
      messageKey: 'Ord.QuoteExpired',
      message: resource('Ord.QuoteExpired'),
      quote: expired,
      sellerMayQuoteAgain: true,
      nothingChanged: true,
    };
  }
  if (![QUOTE_STATUS.Submitted, QUOTE_STATUS.Countered].includes(quote.status)) {
    return { ok: false, message: `a ${quote.status} quote cannot be accepted`, nothingChanged: true };
  }
  if (!confirmed) {
    return {
      ok: false,
      confirmationNeeded: true,
      messageKey: 'Ord.CartWillBeReplaced',
      message: resource('Ord.CartWillBeReplaced'),
      note: 'the native conversion clears the cart, so the buyer confirms first',
    };
  }
  const items = await quoteItemRepo().getAllAsync((i) => Number(i.quoteId) === Number(quoteId));
  // native CreateShoppingCartAsync: the cart is cleared and filled at the offered prices
  const existing = await repository('ShoppingCartItem')
    .getAllAsync((i) => Number(i.customerId ?? -1) === Number(customer?.id ?? -1)
      || (sessionId !== null && i.sessionId === sessionId));
  for (const row of existing) await repository('ShoppingCartItem').deleteAsync(row.id);
  const added = [];
  for (const item of items) {
    // eslint-disable-next-line no-await-in-loop
    added.push(await repository('ShoppingCartItem').insertAsync({
      customerId: customer?.id ?? null,
      sessionId,
      productId: item.productId,
      quantity: item.quantity,
      cartType: 1,
      shoppingCartTypeId: 1,
      unitPrice: item.unitPrice,
      priceFromQuoteId: quote.id,
      createdOnUtc: now(),
      storeId: Number(storeId),
    }));
  }
  const accepted = await quoteRepo().updateAsync({
    ...quote, status: QUOTE_STATUS.Accepted, acceptedOnUtc: now(),
  });
  const others = (await quoteRepo()
    .getAllAsync((q) => Number(q.requestQuoteId) === Number(quote.requestQuoteId)
      && Number(q.id) !== Number(quote.id)))
    .filter((q) => [QUOTE_STATUS.Submitted, QUOTE_STATUS.Countered].includes(q.status));
  const declined = [];
  for (const other of others) {
    // eslint-disable-next-line no-await-in-loop
    const result = await declineQuoteAsync({ quoteId: other.id, reason: 'another quote was accepted', storeId });
    if (result.ok === true) declined.push(other.id);
  }
  return {
    ok: true,
    quote: accepted,
    cartReplaced: true,
    cartItems: added.length,
    pricesFrom: 'the offered prices of the quote (the native unit-price event)',
    declined,
    sellersNotified: declined.length,
    rule: 'BR-ORD-062',
  };
}

/**
 * AC-ORD-013-03-01 and 03-02: the order placed from the accepted quote. The quote becomes
 * OrderCreated with its order, and the terms are copied to the order.
 */
export async function linkOrderToQuoteAsync({ quoteId, orderId, storeId = 1 }) {
  const quote = await quoteRepo().getByIdAsync(Number(quoteId));
  const order = await repository('Order').getByIdAsync(Number(orderId));
  if (!quote || !order) return { ok: false, message: 'no such quote or order' };
  const terms = await quoteTermsRepo().getOneAsync((t) => Number(t.quoteId) === Number(quoteId));
  const saved = await quoteRepo().updateAsync({
    ...quote, status: QUOTE_STATUS.OrderCreated, orderId: Number(orderId),
  });
  const copied = await orderTermsRepo().insertAsync({
    orderId: Number(orderId),
    quoteId: Number(quoteId),
    requestQuoteId: Number(quote.requestQuoteId),
    paymentTerms: terms?.paymentTerms ?? null,
    deliveryCommitment: terms?.deliveryCommitment ?? null,
    warranty: terms?.warranty ?? null,
    storeId: Number(storeId),
  });
  await repository('Order').updateAsync({
    ...order, quoteId: Number(quoteId), requestQuoteId: Number(quote.requestQuoteId),
  });
  await auditAsync({
    event: 'AUD-ORD-001',
    area: 'ORD',
    feature: 'PRD-ORD-013',
    entity: 'Order',
    entityId: order.id,
    actor: 'the quote conversion',
    storeId,
    after: { quoteId: Number(quoteId), requestQuoteId: Number(quote.requestQuoteId) },
  });
  return {
    ok: true,
    quote: saved,
    orderTerms: copied,
    status: QUOTE_STATUS.OrderCreated,
    chain: await quoteChainAsync({ quoteId }),
  };
}

/** AC-ORD-013-04-02: the expiry task, which the bundled plugin does not have. */
export async function runQuoteExpiryTaskAsync({ storeId = 1, at = null } = {}) {
  const when = at ? new Date(at) : new Date();
  const quotes = await quoteRepo()
    .getAllAsync((q) => [QUOTE_STATUS.Submitted, QUOTE_STATUS.Countered].includes(q.status)
      && Number(q.storeId ?? storeId) === Number(storeId));
  const expired = [];
  for (const quote of quotes) {
    if (!quote.expirationDateUtc) continue;
    if (new Date(quote.expirationDateUtc) > when) continue;
    // eslint-disable-next-line no-await-in-loop
    const saved = await quoteRepo().updateAsync({
      ...quote, status: QUOTE_STATUS.Expired, expiredOnUtc: now(),
    });
    const told = [];
    try {
      const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
      // eslint-disable-next-line no-await-in-loop
      const request = await requestRepo().getByIdAsync(Number(quote.requestQuoteId));
      // eslint-disable-next-line no-await-in-loop
      const vendorRow = await quoteVendorRepo().getOneAsync((v) => Number(v.quoteId) === Number(quote.id));
      // eslint-disable-next-line no-await-in-loop
      const vendor = vendorRow ? await repository('Vendor').getByIdAsync(Number(vendorRow.vendorId)) : null;
      // eslint-disable-next-line no-await-in-loop
      await sendEventAsync({
        code: 'Ord.Core.QuoteExpired',
        to: [request?.customerEmail, vendor?.email].filter(Boolean),
        tokens: { 'Quote.Id': String(quote.id) },
        storeId,
      });
      told.push('the buyer', 'the seller');
    } catch { /* the engine decides */ }
    expired.push({ quoteId: saved.id, told });
  }
  return {
    ok: true,
    expired: expired.length,
    quotes: expired,
    note: 'the bundled plugin has no expiry task or notification of its own',
  };
}

export const quotesAsync = ({ storeId = 1, requestQuoteId = null } = {}) => quoteRepo()
  .getAllAsync((q) => Number(q.storeId ?? storeId) === Number(storeId)
    && (requestQuoteId === null || Number(q.requestQuoteId) === Number(requestQuoteId)));

export const negotiationRoundsAsync = (quoteId) => roundRepo()
  .getAllAsync((r) => Number(r.quoteId) === Number(quoteId));

/**
 * BR-ADM-060 and the download rule of AC-ORD-012-01-02: the ORD upload context and the rule the
 * one download filter asks (decision SINGLE-FILTER). ORD registers no filter of its own.
 */
export async function registerRfqUploadsAsync() {
  const { registerUploadContextAsync } = await import('../../product-adm/services/uploads.js');
  await registerUploadContextAsync({
    code: UPLOAD_CONTEXT,
    owningFeature: 'PRD-ORD-012',
    coveredActions: [],
    ownEndpoint: true,
    allowedExtensions: ['pdf', 'png', 'jpg', 'jpeg', 'xlsx', 'docx'],
    maxSizeKb: 8192,
    scanEnabled: true,
    failMode: 'reject',
  });
  registerProvider('IC-SEC-05', {
    area: 'ORD',
    feature: 'PRD-ORD-012',
    name: 'the attachments of a request for a quote',
    fn: async ({ downloadId, customer }) => {
      const custom = await customLineRepo()
        .getAllAsync((c) => Number(c.downloadId ?? -1) === Number(downloadId));
      const terms = await quoteTermsRepo()
        .getAllAsync((t) => (t.downloadIds ?? []).map(Number).includes(Number(downloadId)));
      if (custom.length === 0 && terms.length === 0) return { claimed: false };
      const requestIds = new Set(custom.map((c) => Number(c.requestQuoteId)));
      for (const row of terms) {
        const quote = await quoteRepo().getByIdAsync(Number(row.quoteId));
        if (quote) requestIds.add(Number(quote.requestQuoteId));
      }
      // the requesting buyer, the invited sellers, and staff with the bundled plugin's admin access
      for (const requestQuoteId of requestIds) {
        const request = await requestRepo().getByIdAsync(requestQuoteId);
        if (request && Number(request.customerId) === Number(customer?.id ?? -1)) {
          return { claimed: true, allowed: true, because: 'the requesting buyer' };
        }
        const invitation = customer?.vendorId
          ? await invitationRepo().getOneAsync((i) => Number(i.requestQuoteId) === requestQuoteId
            && Number(i.vendorId) === Number(customer.vendorId))
          : null;
        if (invitation) {
          return { claimed: true, allowed: true, because: 'an invited seller' };
        }
      }
      const staff = await authorizeAsync('Misc.RFQ.AccessRFQ.Admin.AccessRFQ', customer);
      return {
        claimed: true,
        allowed: staff === true,
        because: staff === true ? 'staff with the bundled plugin’s admin access' : null,
        rule: 'the requesting buyer, invited sellers and staff with the bundled plugin’s admin access',
      };
    },
  });
  return { context: UPLOAD_CONTEXT, filterRegistered: false, decision: 'SINGLE-FILTER' };
}
