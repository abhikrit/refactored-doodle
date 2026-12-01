// Batch G of PRD-SRC, which completes the module: PRD-SRC-021 web analytics (4 ACs),
// PRD-SRC-022 accessible search and navigation (4), PRD-SRC-023 low-connectivity resilience (4),
// PRD-SRC-024 search API for channels (4, held by PAID-STUB) and PRD-SRC-025 unified search (3).
// One test per AC, named by AC ID.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import {
  getSettingAsync, saveSettingAsync, deleteSettingAsync,
} from '../../packages/server/src/core/settings.js';
import { registerProvider } from '../../packages/server/src/core/providers.js';
import { mockCalls } from '@product/mocks';
import { saveChoiceAsync } from '../../packages/server/src/plugins/product-sec/services/consent.js';
import {
  analyticsConfigurationAsync, trackEcommerceEventAsync, trackPixelEventAsync,
  savePixelConfigurationAsync, saveGoogleAnalyticsAsync, searchTermReportAsync,
  GA_WIDGET, PIXEL_WIDGET,
} from '../../packages/server/src/plugins/product-src/services/analytics.js';
import {
  labelsAsync, accessibilityAuditAsync, LABELS,
} from '../../packages/server/src/plugins/product-src/services/accessibility.js';
import { resilienceAsync } from '../../packages/server/src/plugins/product-src/services/resilience.js';
import { channelSearchAsync, SEARCH_SCOPE, SRC_024_LABEL } from '../../packages/server/src/plugins/product-src/services/channel-api.js';
import { unifiedSearchAsync } from '../../packages/server/src/plugins/product-src/services/unified.js';
import { registerApiClientAsync } from '../../packages/server/src/plugins/product-cat/services/trade-api.js';
import { recordSearchTermAsync } from '../../packages/server/src/plugins/product-src/services/shopper.js';
import { searchAsync } from '../../packages/server/src/plugins/product-src/services/engine.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const mark = () => `${Date.now().toString().slice(-6)}${(n += 1)}`;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const buyerAsync = () => byEmail('buyer@example.com');

async function withSettingsAsync(values, fn, storeId = 1) {
  const kept = {};
  for (const [key, value] of Object.entries(values)) {
    kept[key] = await getSettingAsync(key, storeId);
    await saveSettingAsync(key, value, storeId);
  }
  try { return await fn(); } finally {
    for (const [key, value] of Object.entries(kept)) {
      if (value === undefined) await deleteSettingAsync(key, storeId);
      else await saveSettingAsync(key, value, storeId);
    }
  }
}

const acceptAllAsync = (visitorId) => saveChoiceAsync({ visitorId, option: 'accept-all', storeId: 1 });
const rejectAllAsync = (visitorId) => saveChoiceAsync({
  visitorId, option: 'reject-all-except-necessary', storeId: 1,
});

/* ================================================================= PRD-SRC-021 === */

describe('PRD-SRC-021 web analytics', () => {
  test('AC-SRC-021-01-01', async () => {
    const m = mark();
    const visitorId = `visitor-${m}`;
    await acceptAllAsync(visitorId);
    const before = mockCalls(GA_WIDGET).length;
    await withSettingsAsync({
      'googleanalyticssettings.googleid': `G-${m}`,
      'googleanalyticssettings.enableecommerce': true,
    }, async () => {
      const viewed = await trackEcommerceEventAsync({
        event: 'view_item', visitorId, payload: { items: [{ item_id: 'SKU-1' }] },
      });
      assert.equal(viewed.sent, true, JSON.stringify(viewed));
      assert.equal(viewed.through, GA_WIDGET);
      const added = await trackEcommerceEventAsync({
        event: 'add_to_cart', visitorId, payload: { value: 2.4 },
      });
      assert.equal(added.sent, true);
      // the order event is the one the bundled widget sends from the server
      const bought = await trackEcommerceEventAsync({
        event: 'purchase', visitorId, serverSide: true, payload: { transaction_id: `ORD-${m}`, value: 2.4 },
      });
      assert.equal(bought.sent, true, JSON.stringify(bought));
      assert.equal(bought.serverSide, true);
      assert.equal(bought.response.measurementId, `G-${m}`, 'sent to the client’s own property');
    });
    const calls = mockCalls(GA_WIDGET);
    assert.equal(calls.length - before, 3, 'three events reached the analytics property');
    const events = calls.slice(0, 3).map((c) => c.request.event).sort();
    assert.deepEqual(events, ['add_to_cart', 'purchase', 'view_item']);
    assert.equal(calls.some((c) => JSON.stringify(c).includes('apisecret')), false,
      'and the measurement key is never recorded');
  });

  test('AC-SRC-021-01-02', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    // the search path writes one row per search with the customer and the store
    await searchAsync({ q: `tea ${m}`, customer: buyer, storeId: 1, searchPage: true });
    await recordSearchTermAsync({ keyword: `tea ${m}`, customer: buyer, storeId: 1 });
    await recordSearchTermAsync({ keyword: `tea ${m}`, customer: null, storeId: 1 });
    await recordSearchTermAsync({ keyword: `maize ${m}`, customer: buyer, storeId: 1 });
    const rows = await repository('SearchTerm').getAllAsync((t) => t.keyword === `tea ${m}`);
    assert.equal(rows.length, 2);
    assert.equal(Number(rows[0].storeId), 1, 'the row carries its store');
    assert.equal(Number(rows[0].customerId), Number(buyer.id), 'and, from 5.00, the customer');

    const denied = await searchTermReportAsync({ customer: await buyerAsync() });
    assert.equal(denied.denied, true);
    assert.equal(denied.permission, 'Configuration.ManageSettings');

    const report = await searchTermReportAsync({ customer: await adminAsync() });
    assert.equal(report.ok, true, JSON.stringify(report));
    assert.equal(report.native, true);
    const tea = report.terms.find((t) => t.keyword === `tea ${m}`);
    const maize = report.terms.find((t) => t.keyword === `maize ${m}`);
    assert.equal(tea.count, 2, 'the report counts the searches of a term');
    assert.equal(maize.count, 1);
    assert.ok(report.terms.indexOf(tea) < report.terms.indexOf(maize),
      'and lists the terms by number of searches');
  });

  test('AC-SRC-021-01-03', async () => {
    const m = mark();
    const visitorId = `visitor-${m}`;
    await acceptAllAsync(visitorId);
    const denied = await savePixelConfigurationAsync({
      pixelId: `${m}0000`, customer: await buyerAsync(),
    });
    assert.equal(denied.denied, true);
    assert.equal(denied.permission, 'Configuration.ManageWidgets');

    const saved = await savePixelConfigurationAsync({
      pixelId: `${m}0000`, customer: await adminAsync(),
    });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    const before = mockCalls(PIXEL_WIDGET).length;
    const sent = await trackPixelEventAsync({
      event: 'PageView', visitorId, payload: { dl: '/product/1011' },
    });
    assert.equal(sent.sent, true, JSON.stringify(sent));
    assert.equal(sent.through, PIXEL_WIDGET);
    assert.equal(sent.response.pixelId, `${m}0000`);
    assert.equal(mockCalls(PIXEL_WIDGET).length - before, 1, 'the pixel event was sent');
  });

  test('AC-SRC-021-01-04', async () => {
    const m = mark();
    const visitorId = `visitor-${m}`;
    await rejectAllAsync(visitorId);
    await savePixelConfigurationAsync({ pixelId: `${m}1111`, customer: await adminAsync() });
    await withSettingsAsync({
      'googleanalyticssettings.googleid': `G-${m}`,
      'googleanalyticssettings.enableecommerce': true,
    }, async () => {
      const configuration = await analyticsConfigurationAsync({ visitorId });
      assert.deepEqual(configuration.scripts, [], 'no analytics script is loaded');
      assert.equal(configuration.withheld.length, 2, 'both widgets are withheld');
      assert.deepEqual(
        configuration.withheld.map((w) => w.widget).sort(),
        [PIXEL_WIDGET, GA_WIDGET].sort(),
      );
      assert.equal(configuration.consent.analytics, false);
      assert.equal(configuration.consent.marketing, false);
      assert.equal(configuration.rule, 'BR-SEC-020');
      // and nothing is sent from the page either
      const viewed = await trackEcommerceEventAsync({ event: 'view_item', visitorId });
      assert.equal(viewed.sent, false);
      assert.match(viewed.reason, /has not accepted analytics/);
      const pixel = await trackPixelEventAsync({ event: 'PageView', visitorId });
      assert.equal(pixel.sent, false);
      assert.match(pixel.reason, /has not accepted marketing/);
      // the measurement key is never returned by a read
      assert.equal(configuration.googleAnalytics.apiSecret, undefined);
      assert.equal(JSON.stringify(configuration).includes('apisecret'), false);
    });
  });
});

/* ================================================================= PRD-SRC-022 === */

describe('PRD-SRC-022 accessible search and navigation', () => {
  test('AC-SRC-022-01-01', async () => {
    const audit = await accessibilityAuditAsync({});
    const keyboard = audit.checks.find((c) => c.id === 'combobox-keyboard');
    assert.equal(keyboard.criterion, 'AC-SRC-022-01-01');
    assert.equal(keyboard.met, true);
    assert.match(keyboard.check, /arrow keys/);
    assert.match(keyboard.check, /Enter/);
    assert.match(keyboard.check, /focused element is always visible/);
    const labels = await labelsAsync();
    assert.ok(labels.labels.searchBox.text, 'the box carries a label');
  });

  test('AC-SRC-022-01-02', async () => {
    const audit = await accessibilityAuditAsync({});
    const keyboard = audit.checks.find((c) => c.id === 'filters-and-menus-keyboard');
    assert.equal(keyboard.criterion, 'AC-SRC-022-01-02');
    assert.equal(keyboard.met, true);
    assert.ok(audit.pages.some((p) => p.page.includes('filters')));
    assert.ok(audit.pages.some((p) => p.page.includes('menus')));
  });

  test('AC-SRC-022-01-03', async () => {
    const { labels } = await labelsAsync();
    for (const key of ['searchBox', 'searchButton', 'suggestions', 'filters', 'mainMenu', 'footerMenu']) {
      assert.ok(labels[key]?.text, `${key} has a label`);
      assert.ok(labels[key]?.key || labels[key]?.proposed, `${key} names the resource it comes from`);
    }
    assert.equal(labels.searchBox.key, 'Search.SearchBox.Text.Label',
      'the box uses the native resource the kit names');
    assert.match(labels.suggestionsAvailable.text, /\{count\}/,
      'the announcement carries the number of suggestions');
    assert.equal(labels.suggestionsAvailable.proposed, true);
    assert.match(labels.suggestionsAvailable.note, /names no resource key/);
    assert.equal(LABELS.searchBox.native, true);
  });

  test('AC-SRC-022-01-04', async () => {
    const audit = await accessibilityAuditAsync({});
    assert.equal(audit.noFailureOnTheChecksMade, true);
    assert.equal(audit.failures.length, 0);
    const wcag = audit.checks.find((c) => c.id === 'wcag-aa');
    assert.equal(wcag.met, null, 'the WCAG result is not claimed here');
    assert.equal(wcag.needs, 'PRD-PLT-018');
    assert.equal(audit.wcagAuditHost.installed, false);
    assert.match(audit.wcagAuditHost.note, /PRD-PLT-018/);
    assert.ok(audit.openItems.some((o) => o.id === 'suggestion-count-announced'));

    // with the audit host installed its findings come back beside these checks
    registerProvider('IAccessibilityAuditHost', {
      area: 'PLT',
      feature: 'PRD-PLT-018',
      name: 'the accessibility audit',
      fn: async ({ pages }) => ({ ok: true, pagesChecked: pages.length, failures: [] }),
    });
    const withHost = await accessibilityAuditAsync({});
    assert.equal(withHost.wcagAuditHost.installed, true);
    assert.equal(withHost.wcagAuditHost.findings.pagesChecked, withHost.pages.length);
    assert.deepEqual(withHost.wcagAuditHost.findings.failures, []);
  });
});

/* ================================================================= PRD-SRC-023 === */

describe('PRD-SRC-023 low-connectivity resilience', () => {
  test('AC-SRC-023-01-01', async () => {
    const set = await withSettingsAsync({
      'srcsettings.lowconnectivitytimeoutseconds': 3,
    }, () => resilienceAsync({}));
    assert.equal(set.timeoutMs, 3000, 'the timeout is the one the shop set');
    assert.equal(set.stated.timeout, true);
    assert.equal(set.messages.slow.key, 'Src.SearchSlow');
    assert.equal(set.messages.slow.text, 'The search is taking longer than usual. Try again.');
    assert.equal(set.behaviour.retryButton, true);
    assert.equal(set.behaviour.keepsTypedText, true);
    assert.equal(set.rule, 'BR-SRC-110');
  });

  test('AC-SRC-023-01-02', async () => {
    const answer = await resilienceAsync({});
    assert.equal(answer.messages.offline.key, 'Src.Offline');
    assert.equal(answer.messages.offline.text,
      'You are offline. We will search again when your connection returns.');
    assert.equal(answer.behaviour.resendOnceWhenOnline, true);
  });

  test('AC-SRC-023-01-03', async () => {
    const set = await withSettingsAsync({
      'srcsettings.lowconnectivityretries': 1,
    }, () => resilienceAsync({}));
    assert.equal(set.retryLimit, 1, 'the retry limit is the one the shop set');
    assert.equal(set.stated.retries, true);
    assert.equal(set.behaviour.retryButton, true, 'the button stays whatever the limit');

    // with nothing set there is no hidden default: the setting is reported as not stated. The
    // pack writes the two keys at StoreId 0, which every store falls back to, so both rows go.
    const rows = await repository('Setting').getAllAsync((row) => [
      'srcsettings.lowconnectivitytimeoutseconds', 'srcsettings.lowconnectivityretries',
    ].includes(row.name));
    for (const row of rows) await deleteSettingAsync(row.name, row.storeId);
    try {
      const unset = await resilienceAsync({});
      assert.equal(unset.retryLimit, null);
      assert.equal(unset.timeoutMs, null);
      assert.equal(unset.stated.retries, false);
      assert.match(unset.note, /no value/);
      assert.deepEqual(unset.settings, {
        timeout: 'srcsettings.lowconnectivitytimeoutseconds',
        retries: 'srcsettings.lowconnectivityretries',
      });
    } finally {
      for (const row of rows) await saveSettingAsync(row.name, row.value, row.storeId);
    }
  });

  test('AC-SRC-023-01-04', async () => {
    const answer = await resilienceAsync({});
    assert.equal(answer.behaviour.suggestionFailureStillSubmits, true);
    // the search itself does not depend on the suggestions: the same engine answers a plain
    // keyword search with no suggestion request at all
    const searched = await searchAsync({ q: 'tea', pageSize: 5, searchPage: true });
    assert.equal(searched.ok, true);
    assert.equal(searched.searched, true);
  });
});

/* ================================================================= PRD-SRC-024 === */

describe('PRD-SRC-024 search API for channels', () => {
  const clientAsync = async (overrides = {}) => {
    const m = mark();
    const registered = await registerApiClientAsync({
      name: `USSD gateway ${m}`,
      token: `tok-${m}`,
      scopes: [SEARCH_SCOPE],
      rateLimit: null,
      customer: await adminAsync(),
      ...overrides,
    });
    assert.equal(registered.ok, true, JSON.stringify(registered));
    return { token: overrides.token ?? `tok-${m}`, registered, mark: m };
  };

  test('AC-SRC-024-01-01', async () => {
    const { token } = await clientAsync();
    const onSale = (await repository('Product').getAllAsync((p) => p.published === true
      && p.deleted !== true))[0];
    const word = String(onSale.name).split(' ')[0];
    const storefront = await searchAsync({ q: word, pageSize: 5, searchPage: true });
    assert.ok(storefront.items.length > 0, 'the storefront finds something for this word');
    const answer = await channelSearchAsync({
      token, keywords: word, page: 1, pageSize: 5, languageId: null,
    });
    assert.equal(answer.ok, true, JSON.stringify(answer));
    assert.equal(answer.status, 200);
    assert.equal(answer.scope, 'search.read');
    assert.equal(answer.label, SRC_024_LABEL);
    assert.equal(answer.total, storefront.total, 'the same results as the storefront');
    assert.deepEqual(
      answer.results.map((r) => r.id),
      storefront.items.map((p) => Number(p.id)),
      'in the same order',
    );
    assert.match(answer.through, /IProductService\.SearchProductsAsync/);
    for (const row of answer.results) {
      assert.deepEqual(Object.keys(row).sort(),
        ['availability', 'currency', 'id', 'name', 'price', 'url'].sort());
      assert.ok(row.url.startsWith('/product/'));
      assert.ok(row.availability);
    }
  });

  test('AC-SRC-024-01-02', async () => {
    const none = await channelSearchAsync({ token: null, keywords: 'tea' });
    assert.equal(none.ok, false);
    assert.equal(none.status, 401);
    assert.deepEqual(none.results, []);
    const unknown = await channelSearchAsync({ token: 'not-a-token', keywords: 'tea' });
    assert.equal(unknown.status, 401);
    assert.deepEqual(unknown.results, []);

    // a client that holds another scope only
    const m = mark();
    const other = await registerApiClientAsync({
      name: `Kiosk ${m}`,
      token: `kiosk-${m}`,
      scopes: ['products.read'],
      customer: await adminAsync(),
    });
    assert.equal(other.ok, true, JSON.stringify(other));
    const refused = await channelSearchAsync({ token: `kiosk-${m}`, keywords: 'tea' });
    assert.equal(refused.status, 403);
    assert.match(refused.message, /search\.read/);
    assert.deepEqual(refused.results, []);
    assert.equal(refused.rule, 'BR-INT-002');

    // and outside its stores
    const scoped = await registerApiClientAsync({
      name: `Kiosk store 2 ${m}`,
      token: `store2-${m}`,
      scopes: [SEARCH_SCOPE],
      storeIds: [2],
      customer: await adminAsync(),
    });
    assert.equal(scoped.ok, true);
    const outside = await channelSearchAsync({ token: `store2-${m}`, keywords: 'tea', storeId: 1 });
    assert.equal(outside.status, 403);
  });

  test('AC-SRC-024-01-03', async () => {
    const m = mark();
    const registered = await registerApiClientAsync({
      name: `SMS gateway ${m}`,
      token: `sms-${m}`,
      scopes: [SEARCH_SCOPE],
      rateLimit: 2,
      windowSeconds: 60,
      customer: await adminAsync(),
    });
    assert.equal(registered.ok, true, JSON.stringify(registered));
    const first = await channelSearchAsync({ token: `sms-${m}`, keywords: 'tea' });
    assert.equal(first.status, 200);
    const second = await channelSearchAsync({ token: `sms-${m}`, keywords: 'tea' });
    assert.equal(second.status, 200);
    const third = await channelSearchAsync({ token: `sms-${m}`, keywords: 'tea' });
    assert.equal(third.ok, false);
    assert.equal(third.status, 429);
    assert.equal(third.rule, 'BR-INT-004');
    assert.deepEqual(third.results, []);
    assert.equal(third.rateLimit.limit, 2);
  });

  test('AC-SRC-024-01-04', async () => {
    const { token } = await clientAsync();
    // a word from the seeded catalogue of this run, so there is something to shorten
    const onSale = (await repository('Product').getAllAsync((p) => p.published === true
      && p.deleted !== true))[0];
    const word = String(onSale.name).split(' ')[0];
    const compact = await channelSearchAsync({
      token, keywords: word, pageSize: 3, format: 'compact', nameWidth: 20,
    });
    assert.equal(compact.ok, true, JSON.stringify(compact));
    assert.equal(compact.format, 'compact');
    assert.equal(compact.nameWidth, 20);
    assert.ok(compact.results.length > 0, 'something was found to shorten');
    for (const row of compact.results) {
      assert.deepEqual(Object.keys(row).sort(), ['id', 'name', 'price']);
      assert.ok(row.name.length <= 20, `${row.name} fits a small screen`);
    }
    const full = await channelSearchAsync({ token, keywords: word, pageSize: 3 });
    assert.ok(full.results[0].name.length >= compact.results[0].name.length);
  });
});

/* ================================================================= PRD-SRC-025 === */

describe('PRD-SRC-025 unified search', () => {
  test('AC-SRC-025-01-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const order = await repository('Order').insertAsync({
      orderNumber: `UNI-${m}`,
      checkoutReference: `REF-${m}`,
      customerId: buyer.id,
      customerEmail: buyer.email,
      vendorName: 'KTDA Kangaita Factory',
      stage: 'Paid',
      storeId: 1,
      total: 120,
    });
    await repository('Quote').insertAsync({
      quoteNumber: `Q-${m}`, customerId: buyer.id, status: 'Offered', total: 500,
    });
    await repository('RequestQuote').insertAsync({
      requestNumber: `RQ-${m}`, customerId: buyer.id, status: 'Submitted', productName: `tea ${m}`,
    });
    await repository('ReturnRequest').insertAsync({
      customerId: buyer.id, orderNumber: `UNI-${m}`, status: 'Pending', reasonForReturn: 'damaged',
    });
    await repository('Address').insertAsync({
      customerId: buyer.id, address1: `${m} Market Street`, city: 'Nairobi',
    });

    const answer = await unifiedSearchAsync({ q: m, customer: buyer, storeId: 1 });
    assert.equal(answer.ok, true);
    assert.equal(answer.signedIn, true);
    assert.deepEqual(answer.groups.map((g) => g.key), ['products', 'orders', 'quotes', 'account']);
    for (const group of answer.groups) {
      assert.ok(group.page, `${group.key} carries a link to its page`);
      assert.ok(group.title);
    }
    const orders = answer.groups.find((g) => g.key === 'orders');
    assert.ok(orders.items.some((i) => i.title === `Order UNI-${m}`), 'the buyer’s own order');
    const quotes = answer.groups.find((g) => g.key === 'quotes');
    assert.ok(quotes.items.some((i) => i.title === `Quote Q-${m}`), 'their quote');
    assert.ok(quotes.items.some((i) => i.title === `Request RQ-${m}`), 'and their request');
    const account = answer.groups.find((g) => g.key === 'account');
    assert.ok(account.items.some((i) => /Market Street/.test(i.title)), 'and their own records');
    assert.ok(order.id);

    // the order is also found by its checkout reference
    const byReference = await unifiedSearchAsync({ q: `REF-${m}`, customer: buyer, storeId: 1 });
    assert.ok(byReference.groups.find((g) => g.key === 'orders').items.length > 0);
  });

  test('AC-SRC-025-01-02', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    await repository('Order').insertAsync({
      orderNumber: `GUEST-${m}`, customerId: buyer.id, storeId: 1, stage: 'Paid', total: 10,
    });
    const answer = await unifiedSearchAsync({ q: `GUEST-${m}`, customer: null, storeId: 1 });
    assert.equal(answer.signedIn, false);
    assert.deepEqual(answer.groups.map((g) => g.key), ['products'], 'a guest is shown products only');
    assert.match(answer.note, /products only/);
  });

  test('AC-SRC-025-01-03', async () => {
    const m = mark();
    const mine = await buyerAsync();
    const other = await repository('Customer').insertAsync({
      email: `other-${m}@example.com`, firstName: 'Other', lastName: 'Buyer', roles: ['Registered'],
    });
    await repository('Order').insertAsync({
      orderNumber: `OTHER-${m}`,
      customerId: other.id,
      customerEmail: other.email,
      storeId: 1,
      stage: 'Paid',
      total: 99,
    });
    await repository('Quote').insertAsync({
      quoteNumber: `OQ-${m}`, customerId: other.id, status: 'Offered', total: 99,
    });
    const answer = await unifiedSearchAsync({ q: `OTHER-${m}`, customer: mine, storeId: 1 });
    const orders = answer.groups.find((g) => g.key === 'orders');
    assert.equal(orders.total, 0, 'another customer’s order is not returned');
    assert.deepEqual(orders.items, []);
    const quotes = await unifiedSearchAsync({ q: `OQ-${m}`, customer: mine, storeId: 1 });
    assert.equal(quotes.groups.find((g) => g.key === 'quotes').total, 0);
    assert.equal(answer.ownRecordsOnly, true);
  });
});
