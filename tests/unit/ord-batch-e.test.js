// Batch E of PRD-ORD: requests for quotation PRD-ORD-012 (9 ACs) and quote negotiation and
// conversion PRD-ORD-013 (8). One test per AC.
//
// The bundled Misc.RFQ tables are reused as they are and everything the product adds lives in its
// own side tables (BR-ORD-060).

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import {
  getSettingAsync, saveSettingAsync, deleteSettingAsync,
} from '../../packages/server/src/core/settings.js';
import { providers } from '../../packages/server/src/core/providers.js';
import {
  createRequestFromCartAsync, inviteSellersAsync, sellerRequestsAsync, askQuestionAsync,
  answerQuestionAsync, submitQuoteAsync, quoteChainAsync, createRequestForProductAsync,
  bundledPluginSettingsAsync, compareQuotesAsync, counterOfferAsync, acceptCounterOfferAsync,
  acceptQuoteAsync, linkOrderToQuoteAsync, runQuoteExpiryTaskAsync, quotesAsync,
  negotiationRoundsAsync, QUOTE_STATUS, REQUEST_STATUS,
} from '../../packages/server/src/plugins/product-ord/services/rfq.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const mark = () => `${Date.now().toString().slice(-6)}${(n += 1)}`;
const DAY = 24 * 60 * 60 * 1000;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const buyerAsync = () => byEmail('buyer@example.com');
const sellerAsync = () => byEmail('seller@example.com');

async function withSettingsAsync(values, fn, storeId = 1) {
  const kept = {};
  for (const [key, value] of Object.entries(values)) {
    kept[key] = { store: await getSettingAsync(key, storeId), shared: await getSettingAsync(key, 0) };
    if (value === undefined) {
      await deleteSettingAsync(key, storeId);
      await deleteSettingAsync(key, 0);
    } else await saveSettingAsync(key, value, storeId);
  }
  try { return await fn(); } finally {
    for (const [key, value] of Object.entries(kept)) {
      if (value.store === undefined) await deleteSettingAsync(key, storeId);
      else await saveSettingAsync(key, value.store, storeId);
      if (value.shared !== undefined) await saveSettingAsync(key, value.shared, 0);
    }
  }
}

/** A product of the seeded seller, so an invitation has somebody to go to. */
async function sellerProductAsync(m) {
  const seller = await sellerAsync();
  return repository('Product').insertAsync({
    name: `Quoted item ${m}`,
    sku: `RFQ-${m}`,
    published: true,
    price: 100,
    vendorId: seller.vendorId,
    categoryIds: [1],
    isShipEnabled: true,
  });
}

/* ======================================= PRD-ORD-012 ================================== */

describe('PRD-ORD-012 requests for quotation', () => {
  test('AC-ORD-012-01-01', async () => {
    const m = mark();
    const product = await sellerProductAsync(m);
    const off = await withSettingsAsync(
      { 'rfqsettings.enabled': false },
      () => createRequestFromCartAsync({
        customer: null, lines: [{ productId: product.id, quantity: 5 }],
      }),
    );
    assert.equal(off.ok, false, 'with the bundled plugin off nothing is offered');
    assert.equal(off.setting, 'rfqsettings.enabled');

    const buyer = await buyerAsync();
    const created = await withSettingsAsync(
      { 'rfqsettings.enabled': true },
      () => createRequestFromCartAsync({
        customer: buyer,
        lines: [{ productId: product.id, quantity: 5, unitPrice: 90, note: 'we buy this often' }],
        notes: 'please quote for monthly supply',
      }),
    );
    assert.equal(created.ok, true, JSON.stringify(created).slice(0, 260));
    assert.equal(created.status, REQUEST_STATUS.Submitted, 'the request is submitted');
    assert.equal(created.items.length, 1, 'with its native request items');
    assert.equal(created.items[0].requestedQuantity, 5, 'and the quantity asked for');
    assert.equal(created.items[0].requestedUnitPrice, 90, 'and the unit price asked for');
    assert.equal(created.rule, 'BR-ORD-060');
  });

  test('AC-ORD-012-01-02', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const created = await withSettingsAsync(
      { 'rfqsettings.enabled': true },
      () => createRequestFromCartAsync({
        customer: buyer,
        customLines: [{
          description: `a crate of something we do not list ${m}`,
          quantity: 2,
          unit: 'crate',
          categoryIds: [1],
          attachment: { fileName: 'drawing.pdf', contentType: 'application/pdf', bytes: Buffer.from('%PDF-1.4 test') },
        }],
      }),
    );
    assert.equal(created.ok, true, JSON.stringify(created).slice(0, 300));
    assert.equal(created.customLines.length, 1, 'the custom line is stored on its own');
    assert.match(created.customLinesStoredSeparately, /needs a product/, 'because a native item needs a product');
    assert.equal(created.uploadContext, 'RFQ attachment', 'the attachment goes through the ORD upload context');
    assert.match(created.downloadRule, /the requesting buyer, invited sellers/, 'with its download rule');
    assert.match(created.servedThrough, /PRD-SEC-002/, 'served by the one download filter');

    const refused = await withSettingsAsync(
      { 'rfqsettings.enabled': true },
      () => createRequestFromCartAsync({
        customer: buyer,
        customLines: [{
          description: 'something with a file we do not accept',
          quantity: 1,
          attachment: { fileName: 'script.exe', contentType: 'application/octet-stream', bytes: Buffer.from('MZ') },
        }],
      }),
    );
    assert.equal(refused.refusedFiles.length, 1, 'a file outside the policy is not stored');
    const stored = await repository('RfqCustomLine')
      .getOneAsync((c) => Number(c.requestQuoteId) === Number(refused.request.id));
    assert.equal(stored.downloadId, null, 'and the line keeps no download');
  });

  test('AC-ORD-012-02-01', async () => {
    const m = mark();
    const product = await sellerProductAsync(m);
    const buyer = await buyerAsync();
    const created = await withSettingsAsync(
      { 'rfqsettings.enabled': true, 'productfeature.prd-sel-001': true },
      () => createRequestFromCartAsync({
        customer: buyer, lines: [{ productId: product.id, quantity: 3 }],
      }),
    );
    assert.equal(created.ok, true, JSON.stringify(created).slice(0, 240));
    assert.equal(created.invited.marketplacePackOn, true);
    const seller = await sellerAsync();
    assert.ok(
      created.invited.invited.some((i) => Number(i.vendorId) === Number(seller.vendorId)),
      `the seller of the listed product is invited: ${JSON.stringify(created.invited).slice(0, 240)}`,
    );
    assert.match(created.invited.notifiedThrough, /PRD-TRK-005/, 'and told through the messaging module');
    assert.equal(created.invited.rule, 'BR-SEL-019');
  });

  test('AC-ORD-012-02-02', async () => {
    const m = mark();
    const product = await sellerProductAsync(m);
    const buyer = await buyerAsync();
    const created = await withSettingsAsync(
      { 'rfqsettings.enabled': true, 'productfeature.prd-sel-001': false },
      () => createRequestFromCartAsync({
        customer: buyer, lines: [{ productId: product.id, quantity: 3 }],
      }),
    );
    assert.equal(created.ok, true, JSON.stringify(created).slice(0, 240));
    assert.equal(created.invited.marketplacePackOn, false, 'with the marketplace pack off');
    assert.equal(created.invited.invited.length, 0, 'nobody is invited');
    assert.match(created.invited.flow, /store owner creates the quote/, 'and the native flow applies');
  });

  test('AC-ORD-012-03-01', async () => {
    const m = mark();
    const product = await sellerProductAsync(m);
    const buyer = await buyerAsync();
    const seller = await sellerAsync();
    const created = await withSettingsAsync(
      { 'rfqsettings.enabled': true, 'productfeature.prd-sel-001': true },
      () => createRequestFromCartAsync({
        customer: buyer, lines: [{ productId: product.id, quantity: 4 }],
      }),
    );
    const validUntil = new Date(Date.now() + 14 * DAY).toISOString();
    const quoted = await submitQuoteAsync({
      requestQuoteId: created.request.id,
      lines: [{ requestQuoteItemId: created.items[0].id, quantity: 4, unitPrice: 95 }],
      validUntil,
      paymentTerms: '30 days from invoice',
      deliveryCommitment: 'within five working days',
      warranty: 'twelve months',
      attachments: [{ fileName: 'specification.pdf', contentType: 'application/pdf', bytes: Buffer.from('%PDF-1.4') }],
      customer: seller,
    });
    assert.equal(quoted.ok, true, JSON.stringify(quoted).slice(0, 300));
    assert.equal(quoted.status, QUOTE_STATUS.Submitted);
    assert.equal(quoted.expirationDateUtc, validUntil, 'the validity date is the expiry date');
    assert.equal(quoted.items.length, 1, 'with its native quote items');
    assert.equal(quoted.items[0].unitPrice, 95);
    assert.equal(quoted.quote.total, 380, 'and the total of the offer');
    assert.equal(quoted.termsStoredIn, 'QuoteTerms', 'the terms are their own row');
    assert.equal(quoted.sellerStoredIn, 'QuoteVendor', 'and so is the seller');
    assert.equal(quoted.terms.paymentTerms, '30 days from invoice');
    assert.ok((quoted.terms.downloadIds ?? []).length >= 1, 'the attachment is kept');

    // a seller cannot quote another seller's line
    const other = await repository('Product').insertAsync({
      name: `Another seller's item ${m}`, sku: `OTH-${m}`, published: true, price: 50, vendorId: 99999,
    });
    const second = await withSettingsAsync(
      { 'rfqsettings.enabled': true, 'productfeature.prd-sel-001': true },
      () => createRequestFromCartAsync({
        customer: buyer, lines: [{ productId: other.id, quantity: 1 }],
      }),
    );
    await repository('RfqInvitation').insertAsync({
      requestQuoteId: second.request.id, vendorId: seller.vendorId, status: 'Invited', storeId: 1,
    });
    const refused = await submitQuoteAsync({
      requestQuoteId: second.request.id,
      lines: [{ requestQuoteItemId: second.items[0].id, quantity: 1, unitPrice: 40 }],
      customer: seller,
    });
    assert.equal(refused.ok, false, 'a seller quotes only its own products');
    assert.equal(refused.refused.length, 1);
  });

  test('AC-ORD-012-04-01', async () => {
    const m = mark();
    const product = await sellerProductAsync(m);
    const buyer = await buyerAsync();
    const seller = await sellerAsync();
    const created = await withSettingsAsync(
      { 'rfqsettings.enabled': true, 'productfeature.prd-sel-001': true },
      () => createRequestFromCartAsync({
        customer: buyer, lines: [{ productId: product.id, quantity: 2 }],
      }),
    );
    const asked = await askQuestionAsync({
      requestQuoteId: created.request.id,
      text: 'is the packaging included?',
      customer: seller,
    });
    assert.equal(asked.ok, true, JSON.stringify(asked).slice(0, 200));

    const answered = await answerQuestionAsync({
      questionId: asked.question.id, answer: 'yes, the price includes packaging', customer: buyer,
    });
    assert.equal(answered.ok, true, JSON.stringify(answered).slice(0, 240));
    assert.equal(answered.askerNamed, false, 'the asking seller is not named');
    assert.ok(answered.sharedWith >= 1, 'and every invited seller sees it');

    const seen = await sellerRequestsAsync({ customer: seller });
    const row = seen.requests.find((rq) => Number(rq.requestQuoteId) === Number(created.request.id));
    assert.ok(row, 'the seller sees the request it is invited to');
    assert.equal(row.questions[0].answer, 'yes, the price includes packaging', 'with the answer');
    assert.ok(!('vendorId' in row.questions[0]), 'and no sign of who asked');
  });

  test('AC-ORD-012-05-01', async () => {
    const m = mark();
    const product = await sellerProductAsync(m);
    const buyer = await buyerAsync();
    const seller = await sellerAsync();
    const created = await withSettingsAsync(
      { 'rfqsettings.enabled': true, 'productfeature.prd-sel-001': true },
      () => createRequestFromCartAsync({
        customer: buyer, lines: [{ productId: product.id, quantity: 2 }],
      }),
    );
    const quoted = await submitQuoteAsync({
      requestQuoteId: created.request.id,
      lines: [{ requestQuoteItemId: created.items[0].id, quantity: 2, unitPrice: 100 }],
      validUntil: new Date(Date.now() + 7 * DAY).toISOString(),
      customer: seller,
    });
    const order = await repository('Order').insertAsync({
      orderNumber: `QO-${m}`,
      customerId: buyer.id,
      customerEmail: buyer.email,
      storeId: 1,
      stage: 'Created',
      orderStatus: 'Pending',
      total: 200,
    });
    const linked = await linkOrderToQuoteAsync({ quoteId: quoted.quote.id, orderId: order.id });
    assert.equal(linked.ok, true, JSON.stringify(linked).slice(0, 240));
    const chain = await quoteChainAsync({ orderId: order.id });
    assert.equal(Number(chain.request.id), Number(created.request.id), 'the order finds its request');
    assert.equal(Number(chain.quote.id), Number(quoted.quote.id), 'and its quote');
    assert.equal(chain.shownOnAllThree, true);
    const fromRequest = await quoteChainAsync({ requestQuoteId: created.request.id });
    assert.equal(Number(fromRequest.order.id), Number(order.id), 'and the request finds the order');
  });

  test('AC-ORD-012-06-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const product = await repository('Product').insertAsync({
      name: `Call for price ${m}`,
      sku: `CFP-${m}`,
      published: true,
      callForPrice: true,
      vendorId: (await sellerAsync()).vendorId,
    });
    const before = await repository('ShoppingCartItem')
      .getAllAsync((i) => Number(i.customerId ?? -1) === Number(buyer.id));
    const [host] = providers('IC-ORD-08');
    assert.ok(host, 'the request service is offered on IC-ORD-08');
    const created = await withSettingsAsync(
      { 'rfqsettings.enabled': true, 'productfeature.prd-sel-001': true },
      () => host.fn({
        operation: 'CreateRequestForProduct',
        productId: product.id,
        quantity: 2,
        notes: 'what would this cost?',
        customer: buyer,
      }),
    );
    assert.equal(created.ok, true, JSON.stringify(created).slice(0, 260));
    assert.equal(created.status, REQUEST_STATUS.Submitted);
    assert.match(created.insertedThrough, /IRepository<RequestQuote>/, 'the request is inserted as the chapter says');
    assert.match(created.nativeMessage, /CustomerSentNewRequestQuoteAsync/, 'and the native message is sent');
    assert.equal(created.cartRead, false, 'the cart is not read');
    assert.equal(created.cartChanged, false, 'or changed');
    const after = await repository('ShoppingCartItem')
      .getAllAsync((i) => Number(i.customerId ?? -1) === Number(buyer.id));
    assert.equal(after.length, before.length, 'so the cart is as it was');
  });

  test('AC-ORD-012-01-03', async () => {
    const settings = await bundledPluginSettingsAsync({ storeId: 1 });
    assert.equal(settings.ok, true);
    assert.equal(settings.enabled, true, 'the bundled plugin is on for this client');
    assert.equal(settings.enabledStated, true);
    assert.equal(settings.captchaStated, true, 'the captcha setting is set per client');
    assert.equal(settings.pdfStated, true, 'and so is the buyer PDF setting');
    assert.deepEqual(settings.installDefaults, {
      enabled: true, showCaptchaOnRequestPage: false, allowCustomerGenerateQuotePdf: false,
    });
    assert.deepEqual(settings.hiddenWhenOff, [
      'the customer menu', 'the request pages', 'the cart-to-request flow',
    ]);
  });
});

/* ======================================= PRD-ORD-013 ================================== */

describe('PRD-ORD-013 quote negotiation and conversion', () => {
  /** A request with two quotes, from two sellers. */
  async function twoQuotesAsync(m) {
    const buyer = await buyerAsync();
    const seller = await sellerAsync();
    const product = await sellerProductAsync(m);
    const created = await withSettingsAsync(
      { 'rfqsettings.enabled': true, 'productfeature.prd-sel-001': true },
      () => createRequestFromCartAsync({
        customer: buyer, lines: [{ productId: product.id, quantity: 10 }],
      }),
    );
    const first = await submitQuoteAsync({
      requestQuoteId: created.request.id,
      lines: [{ requestQuoteItemId: created.items[0].id, quantity: 10, unitPrice: 95 }],
      validUntil: new Date(Date.now() + 10 * DAY).toISOString(),
      paymentTerms: '30 days',
      deliveryCommitment: 'five days',
      customer: seller,
    });
    // a second seller, invited to the same request
    const otherVendor = await repository('Vendor').insertAsync({
      name: `Second seller ${m}`, email: `second${m}@example.com`, active: true,
    });
    await repository('RfqInvitation').insertAsync({
      requestQuoteId: created.request.id, vendorId: otherVendor.id, status: 'Invited', storeId: 1,
    });
    const otherProduct = await repository('Product').insertAsync({
      name: `Quoted item ${m}-b`, sku: `RFQ-${m}-B`, published: true, price: 100, vendorId: otherVendor.id,
    });
    const otherItem = await repository('RequestQuoteItem').insertAsync({
      requestQuoteId: created.request.id,
      productId: otherProduct.id,
      productName: otherProduct.name,
      vendorId: otherVendor.id,
      requestedQuantity: 10,
    });
    const sellerTwo = { ...seller, vendorId: otherVendor.id, email: otherVendor.email };
    const second = await submitQuoteAsync({
      requestQuoteId: created.request.id,
      lines: [{ requestQuoteItemId: otherItem.id, quantity: 10, unitPrice: 88 }],
      validUntil: new Date(Date.now() + 10 * DAY).toISOString(),
      paymentTerms: 'on delivery',
      deliveryCommitment: 'ten days',
      customer: sellerTwo,
    });
    return {
      buyer, seller, sellerTwo, request: created.request, items: created.items, first, second,
    };
  }

  test('AC-ORD-013-01-01', async () => {
    const m = mark();
    const made = await twoQuotesAsync(m);
    const compared = await compareQuotesAsync({
      requestQuoteId: made.request.id, customer: made.buyer,
    });
    assert.equal(compared.ok, true, JSON.stringify(compared).slice(0, 260));
    assert.equal(compared.comparable, 2, 'both quotes are in the table');
    for (const row of compared.quotes) {
      assert.ok('total' in row, 'with the total');
      assert.ok('validUntil' in row, 'the validity');
      assert.ok('paymentTerms' in row, 'the payment terms');
      assert.ok('deliveryCommitment' in row, 'and the delivery commitment');
      assert.ok(row.lines.every((l) => 'unitPrice' in l), 'and the unit price of each line');
    }
    assert.equal(
      Number(compared.lowestTotalQuoteId),
      Number(made.second.quote.id),
      'the lowest total is highlighted',
    );
    assert.ok('linesThatDiffer' in compared.highlighted, 'and the lines that differ from the request');
  });

  test('AC-ORD-013-02-01', async () => {
    const m = mark();
    const made = await twoQuotesAsync(m);
    const countered = await withSettingsAsync(
      { 'ord.negotiationmaxrounds': 3, 'ord.negotiationtotalhours': 168 },
      () => counterOfferAsync({
        quoteId: made.first.quote.id,
        party: 'buyer',
        lines: [{ quoteItemId: made.first.items[0].id, unitPrice: 85 }],
        customer: made.buyer,
      }),
    );
    assert.equal(countered.ok, true, JSON.stringify(countered).slice(0, 260));
    assert.equal(countered.status, QUOTE_STATUS.Countered, 'the seller sees a counter-offer');
    assert.equal(countered.rounds, 1, 'and the round is kept');
    assert.equal(countered.stateMachine, 'SM-ORD-08');
    const rounds = await negotiationRoundsAsync(made.first.quote.id);
    assert.equal(rounds.length, 1);

    const taken = await acceptCounterOfferAsync({
      quoteId: made.first.quote.id, customer: made.seller,
    });
    assert.equal(taken.ok, true, JSON.stringify(taken).slice(0, 240));
    assert.equal(taken.status, QUOTE_STATUS.Submitted, 'taking it updates the quote');
    assert.equal(taken.quote.total, 850, 'at the new prices');
  });

  test('AC-ORD-013-02-02', async () => {
    const m = mark();
    const made = await twoQuotesAsync(m);
    const refused = await withSettingsAsync(
      { 'ord.negotiationmaxrounds': 1 },
      async () => {
        await counterOfferAsync({
          quoteId: made.first.quote.id,
          party: 'buyer',
          lines: [{ quoteItemId: made.first.items[0].id, unitPrice: 90 }],
          customer: made.buyer,
        });
        return counterOfferAsync({
          quoteId: made.first.quote.id,
          party: 'seller',
          lines: [{ quoteItemId: made.first.items[0].id, unitPrice: 92 }],
          customer: made.seller,
        });
      },
    );
    assert.equal(refused.ok, false, 'the round limit is reached');
    assert.equal(refused.messageKey, 'Ord.NegotiationLimitReached');
    assert.equal(refused.nothingChanged, true);

    const late = await withSettingsAsync(
      { 'ord.negotiationmaxrounds': 10, 'ord.negotiationtotalhours': 0 },
      () => counterOfferAsync({
        quoteId: made.second.quote.id,
        party: 'buyer',
        lines: [{ quoteItemId: made.second.items[0].id, unitPrice: 80 }],
        customer: made.buyer,
      }),
    );
    assert.equal(late.ok, false, 'and so is the time limit');
    assert.equal(late.messageKey, 'Ord.NegotiationLimitReached');
  });

  test('AC-ORD-013-02-03', async () => {
    const m = mark();
    // a KTDA buyer's bid is a counter-offer on a quote and nothing else: held by K-01, and there
    // is no ranking, bidding or auction (decision D-02, BR-ORD-063)
    const made = await twoQuotesAsync(m);
    const bid = await withSettingsAsync(
      { 'ord.negotiationmaxrounds': 3, 'ord.negotiationtotalhours': 168 },
      () => counterOfferAsync({
        quoteId: made.first.quote.id,
        party: 'buyer',
        lines: [{ quoteItemId: made.first.items[0].id, unitPrice: 80 }],
        customer: made.buyer,
      }),
    );
    assert.equal(bid.ok, true, JSON.stringify(bid).slice(0, 240));
    assert.equal(bid.status, QUOTE_STATUS.Countered, 'a bid follows the counter-offer criteria');
    const rounds = await negotiationRoundsAsync(made.first.quote.id);
    assert.equal(rounds.length, 1, 'and is kept as a round, not as a bid of its own');
    assert.equal(rounds[0].party, 'buyer');
  });

  test('AC-ORD-013-03-01', async () => {
    const m = mark();
    const made = await twoQuotesAsync(m);
    // something already in the cart, which the native conversion clears
    await repository('ShoppingCartItem').insertAsync({
      customerId: made.buyer.id, productId: made.items[0].productId, quantity: 1, cartType: 1, shoppingCartTypeId: 1,
    });
    const warned = await acceptQuoteAsync({ quoteId: made.first.quote.id, customer: made.buyer });
    assert.equal(warned.ok, false, 'the buyer is warned first');
    assert.equal(warned.messageKey, 'Ord.CartWillBeReplaced');

    const accepted = await acceptQuoteAsync({
      quoteId: made.first.quote.id, confirmed: true, customer: made.buyer,
    });
    assert.equal(accepted.ok, true, JSON.stringify(accepted).slice(0, 300));
    assert.equal(accepted.cartReplaced, true, 'the cart is filled from the quote');
    assert.equal(accepted.cartItems, 1);
    assert.match(accepted.pricesFrom, /offered prices/);
    assert.ok(
      accepted.declined.includes(made.second.quote.id),
      'the other quotes of the request are declined',
    );
    assert.equal(accepted.rule, 'BR-ORD-062');
    const cart = await repository('ShoppingCartItem')
      .getAllAsync((i) => Number(i.customerId ?? -1) === Number(made.buyer.id));
    assert.equal(cart.length, 1, 'and the old cart is gone');
    assert.equal(cart[0].unitPrice, 95, 'at the price the seller offered');

    const order = await repository('Order').insertAsync({
      orderNumber: `QA-${m}`,
      customerId: made.buyer.id,
      customerEmail: made.buyer.email,
      storeId: 1,
      stage: 'Created',
      total: 950,
    });
    const linked = await linkOrderToQuoteAsync({ quoteId: made.first.quote.id, orderId: order.id });
    assert.equal(linked.status, QUOTE_STATUS.OrderCreated, 'at placement the quote is OrderCreated');
    assert.equal(Number(linked.quote.orderId), Number(order.id), 'with its order');
    assert.equal(linked.orderTerms.paymentTerms, '30 days', 'and the terms are copied to the order');
  });

  test('AC-ORD-013-03-02', async () => {
    const m = mark();
    const made = await twoQuotesAsync(m);
    await acceptQuoteAsync({ quoteId: made.first.quote.id, confirmed: true, customer: made.buyer });
    const order = await repository('Order').insertAsync({
      orderNumber: `QL-${m}`,
      customerId: made.buyer.id,
      storeId: 1,
      stage: 'Created',
      total: 950,
    });
    await linkOrderToQuoteAsync({ quoteId: made.first.quote.id, orderId: order.id });
    const row = await repository('Order').getByIdAsync(order.id);
    assert.equal(Number(row.quoteId), Number(made.first.quote.id), 'the order links to the quote');
    assert.equal(Number(row.requestQuoteId), Number(made.request.id), 'and to its request');
    const chain = await quoteChainAsync({ orderId: order.id });
    assert.ok(chain.request && chain.quote && chain.order, 'and the chain shows all three');
  });

  test('AC-ORD-013-04-01', async () => {
    const m = mark();
    const made = await twoQuotesAsync(m);
    await repository('Quote').updateAsync({
      ...made.first.quote, expirationDateUtc: new Date(Date.now() - DAY).toISOString(),
    });
    const refused = await acceptQuoteAsync({
      quoteId: made.first.quote.id, confirmed: true, customer: made.buyer,
    });
    assert.equal(refused.ok, false, 'an expired quote cannot be accepted');
    assert.equal(refused.messageKey, 'Ord.QuoteExpired');
    assert.equal(refused.quote.status, QUOTE_STATUS.Expired, 'the lazy check sets it expired');
    assert.equal(refused.sellerMayQuoteAgain, true, 'and the seller may quote again');

    const again = await submitQuoteAsync({
      requestQuoteId: made.request.id,
      lines: [{ requestQuoteItemId: made.items[0].id, quantity: 10, unitPrice: 99 }],
      validUntil: new Date(Date.now() + 5 * DAY).toISOString(),
      customer: made.seller,
    });
    assert.equal(again.ok, true, 'a new quote for the same request is allowed');
  });

  test('AC-ORD-013-04-02', async () => {
    const m = mark();
    const made = await twoQuotesAsync(m);
    await repository('Quote').updateAsync({
      ...made.second.quote, expirationDateUtc: new Date(Date.now() - DAY).toISOString(),
    });
    const run = await runQuoteExpiryTaskAsync({ storeId: 1 });
    assert.equal(run.ok, true, JSON.stringify(run).slice(0, 240));
    const mine = run.quotes.find((q) => Number(q.quoteId) === Number(made.second.quote.id));
    assert.ok(mine, `the quote is expired by the task: ${JSON.stringify(run).slice(0, 240)}`);
    assert.deepEqual(mine.told, ['the buyer', 'the seller'], 'and both are told');
    assert.match(run.note, /no expiry task or notification of its own/);
    const row = (await quotesAsync({ requestQuoteId: made.request.id }))
      .find((q) => Number(q.id) === Number(made.second.quote.id));
    assert.equal(row.status, QUOTE_STATUS.Expired);
  });
});
