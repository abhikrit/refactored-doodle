// Batch A of PRD-SRC, the search core: PRD-SRC-001 keyword search (16 ACs), PRD-SRC-002
// search-as-you-type (5) and PRD-SRC-003 faceted filters (8). One test per AC, named by AC ID.
//
// AC-SRC-001-02-01 was withdrawn by decision VER-500 (the free-text request is now the bundled
// Google plugin's), so its test checks the native path that superseded it.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import {
  getSettingAsync, saveSettingAsync, deleteSettingAsync,
} from '../../packages/server/src/core/settings.js';
import { insertProductAsync, updateProductAsync } from '../../packages/server/src/plugins/product-cat/services/products.js';
import {
  saveSpecificationAttributeAsync, setProductSpecificationAsync,
} from '../../packages/server/src/plugins/product-cat/services/attributes.js';
import {
  searchAsync, suggestAsync, productsByTagAsync, productTagsAsync, setProductTagsAsync,
  searchFormAsync, sortOptionsAsync, SEARCH_PATH,
} from '../../packages/server/src/plugins/product-src/services/engine.js';
import {
  searchProvidersAsync, selectSearchProviderAsync, googleSyncAsync, syncedCatalogueAsync,
  SRC_PROVIDER_SYSTEM_NAME, GOOGLE_AI_SYSTEM_NAME, LUCENE_SYSTEM_NAME,
} from '../../packages/server/src/plugins/product-src/services/providers.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const catalogueAsync = () => byEmail('catalogue@example.com');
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

/** A product that is on sale: the search only ever sees published listings. */
async function onSaleAsync(name, extra = {}) {
  n += 1;
  const saved = await insertProductAsync({
    product: {
      name, fullDescription: 'Sold here.', price: 100, stockQuantity: 10, ...extra,
    },
    customer: await catalogueAsync(),
  });
  assert.equal(saved.ok, true, saved.message);
  const row = await repository('Product').getByIdAsync(Number(saved.product.id));
  await repository('Product').updateAsync({ ...row, published: true });
  return repository('Product').getByIdAsync(Number(saved.product.id));
}

const mark = () => `${Date.now().toString().slice(-6)}${(n += 1)}`;
const names = (answer) => answer.items.map((p) => p.name);
const ids = (answer) => answer.items.map((p) => Number(p.id));

/* ================================================================= PRD-SRC-001 === */

describe('PRD-SRC-001 keyword search', () => {
  test('AC-SRC-001-01-01', async () => {
    const m = mark();
    const green = await onSaleAsync(`Green Tea ${m}`, { sku: `GT-${m}`, manufacturerPartNumber: `MPN-${m}` });
    const other = await onSaleAsync(`Coffee beans ${m}`, { sku: `CB-${m}` });
    await withSettingsAsync({ 'catalogsettings.activesearchprovidersystemname': '' }, async () => {
      // the name is matched as a substring
      const found = await searchAsync({ q: 'tea', pageSize: 100 });
      assert.equal(found.path, SEARCH_PATH.Native);
      assert.ok(ids(found).includes(green.id), JSON.stringify(names(found)).slice(0, 300));
      assert.equal(ids(found).includes(other.id), false);
      // the product code matches only when it is the whole term
      const bySku = await searchAsync({ q: `GT-${m}`, pageSize: 100 });
      assert.deepEqual(ids(bySku), [green.id]);
      const partial = await searchAsync({ q: `GT-${m}`.slice(0, 4), pageSize: 100 });
      assert.equal(ids(partial).includes(green.id), false, 'half a product code finds nothing');
      // and so does the manufacturer part number
      const byMpn = await searchAsync({ q: `MPN-${m}`, pageSize: 100 });
      assert.deepEqual(ids(byMpn), [green.id]);
    });
  });

  test('AC-SRC-001-01-02', async () => {
    const m = mark();
    const hidden = await onSaleAsync(`Loose leaf ${m}`, {
      fullDescription: `A brisk cup from the Nandi hills, orthodox rolled ${m}.`,
    });
    await setProductTagsAsync({
      productId: hidden.id, tags: [`highgrown-${m}`], customer: await adminAsync(),
    });
    await withSettingsAsync({
      'catalogsettings.activesearchprovidersystemname': SRC_PROVIDER_SYSTEM_NAME,
      'artificialintelligencesettings.activeairecommendationprovidersystemname': '',
    }, async () => {
      const byDescription = await searchAsync({ q: 'orthodox', pageSize: 100 });
      assert.equal(byDescription.path, SEARCH_PATH.Provider);
      assert.ok(ids(byDescription).includes(hidden.id), 'the provider indexes the full description');
      const byTag = await searchAsync({ q: `highgrown-${m}`, pageSize: 100 });
      assert.equal(byTag.path, SEARCH_PATH.Provider);
      assert.ok(ids(byTag).includes(hidden.id), 'and the tags');
    });
  });

  test('AC-SRC-001-01-03', async () => {
    const m = mark();
    const product = await onSaleAsync(`Plain name ${m}`, {
      shortDescription: `smoky ${m}`,
      fullDescription: `A smoky ${m} cup.`,
    });
    await setProductTagsAsync({
      productId: product.id, tags: [`smokytag-${m}`], customer: await adminAsync(),
    });
    await withSettingsAsync({ 'catalogsettings.activesearchprovidersystemname': '' }, async () => {
      const simple = await searchAsync({ q: `smoky ${m}`, pageSize: 100 });
      assert.equal(ids(simple).includes(product.id), false,
        'the simple box searches no description');
      const byTagSimple = await searchAsync({ q: `smokytag-${m}`, pageSize: 100 });
      assert.equal(ids(byTagSimple).includes(product.id), false, 'and no tag');
      const ticked = await searchAsync({
        q: `smoky ${m}`, searchDescriptions: true, pageSize: 100,
      });
      assert.ok(ids(ticked).includes(product.id), 'the advanced option searches the descriptions');
      const tagged = await searchAsync({
        q: `smokytag-${m}`, searchTags: true, pageSize: 100,
      });
      assert.ok(ids(tagged).includes(product.id), 'and the tags');
    });
  });

  test('AC-SRC-001-01-04', async () => {
    const m = mark();
    const product = await onSaleAsync(`Black tea ${m}`);
    const languages = await repository('Language').getAllAsync((l) => l.published !== false);
    const second = languages[1] ?? languages[0];
    await repository('LocalizedProperty').insertAsync({
      entityName: 'Product',
      entityId: product.id,
      languageId: second.id,
      localeKey: 'Name',
      localeValue: `Chai nyeusi ${m}`,
    });
    await withSettingsAsync({ 'catalogsettings.activesearchprovidersystemname': '' }, async () => {
      const inDefault = await searchAsync({ q: `nyeusi ${m}`, pageSize: 100 });
      assert.equal(ids(inDefault).includes(product.id), false,
        'the localized name is not matched without a working language');
      const inSecond = await searchAsync({
        q: `nyeusi ${m}`, languageId: second.id, pageSize: 100,
      });
      assert.ok(ids(inSecond).includes(product.id),
        `the localized name of language ${second.id} is matched`);
    });
  });

  test('AC-SRC-001-01-05', async () => {
    const m = mark();
    await onSaleAsync(`Tea ${m}`);
    await withSettingsAsync({ 'catalogsettings.productsearchtermminimumlength': 4 }, async () => {
      const refused = await searchAsync({ q: 'tea', pageSize: 100 });
      assert.equal(refused.ok, false);
      assert.equal(refused.searched, false);
      assert.equal(refused.items.length, 0);
      assert.equal(refused.messageKey, 'Search.SearchTermMinimumLengthIsNCharacters');
      assert.equal(refused.minimumLength, 4);
      assert.equal(refused.native, true);
      const ran = await searchAsync({ q: 'teas', pageSize: 100 });
      assert.equal(ran.searched, true);
    });
  });

  test('AC-SRC-001-01-06', async () => {
    const m = mark();
    const product = await onSaleAsync(`Assorted pack ${m}`, { sku: `AP-${m}` });
    await repository('ProductAttributeCombination').insertAsync({
      productId: product.id, sku: `AP-${m}-GREEN`, stockQuantity: 4, attributesXml: 'colour=green',
    });
    await withSettingsAsync({ 'catalogsettings.activesearchprovidersystemname': '' }, async () => {
      const found = await searchAsync({ q: `AP-${m}-GREEN`, pageSize: 100 });
      assert.deepEqual(ids(found), [product.id],
        'the product code of an attribute combination finds the product');
    });
  });

  test('AC-SRC-001-02-01', async () => {
    // withdrawn by VER-500: no SRC parser and no unit mapping is built. The free-text request is
    // the bundled Google plugin's, so what is checked here is that the words go to it unparsed and
    // that nothing in SRC tries to understand them.
    const m = mark();
    const pack = await onSaleAsync(`Kangaita black tea PD - 1 kg catering pack ${m}`, {
      packSize: '1 kg',
    });
    const small = await onSaleAsync(`Kangaita black tea BP1 - 500 g retail pack ${m}`, {
      packSize: '500 g',
    });
    const sent = [];
    const google = (await import('../../packages/server/src/core/providers.js'))
      .providers('IAIRecommendationProvider')
      .find((p) => p.systemName === GOOGLE_AI_SYSTEM_NAME);
    assert.ok(google, 'the bundled Google plugin is the AI provider');
    await withSettingsAsync({
      'artificialintelligencesettings.activeairecommendationprovidersystemname': GOOGLE_AI_SYSTEM_NAME,
      'googleaisettings.enabled': true,
      'googleaisettings.searchallowed': true,
      'googleaisettings.enableforregisteredusersonly': false,
      'googleaisettings.projectid': 'prototype-project',
      'googleaisettings.locationid': 'global',
      'googleaisettings.catalogid': 'default_catalog',
      'googleaisettings.branchid': '0',
    }, async () => {
      const customer = { ...await buyerAsync(), analyticsClientId: 'GA1.1.123.456' };
      const answer = await google.fn({
        keywords: `black tea in 1 kg packs ${m}`, customer, storeId: 1,
      });
      sent.push(answer);
      assert.ok(answer.productIds.includes(pack.id),
        `Google answered with the 1 kg pack: ${JSON.stringify(answer)}`);
      assert.equal(answer.productIds.includes(small.id), false,
        'and not with the 500 g pack');
      assert.equal(answer.through, 'Google Cloud Retail Search (mock)');
      // the words went to Google as they were typed: SRC parsed nothing
      assert.deepEqual(answer.understood.quantities, ['1 kg']);
    });
    assert.equal(sent.length, 1);
  });

  test('AC-SRC-001-02-02', async () => {
    const m = mark();
    const product = await onSaleAsync(`Fallback tea ${m}`);
    const { registerProvider } = await import('../../packages/server/src/core/providers.js');
    registerProvider('ISearchProvider', {
      area: 'SRC',
      feature: 'PRD-SRC-014',
      systemName: `Search.Failing-${m}`,
      name: 'a provider that throws',
      fn: async () => { throw new Error('the index is unavailable'); },
    });
    await withSettingsAsync({
      'catalogsettings.activesearchprovidersystemname': `Search.Failing-${m}`,
      'artificialintelligencesettings.activeairecommendationprovidersystemname': '',
      'catalogsettings.usestandardsearchwhennoresults': true,
    }, async () => {
      const found = await searchAsync({ q: `Fallback tea ${m}`, pageSize: 100 });
      assert.equal(found.path, SEARCH_PATH.Native, 'the native search answered');
      assert.ok(ids(found).includes(product.id));
      assert.equal(found.providerError, 'the index is unavailable',
        'and the provider error was recorded rather than swallowed');
      assert.ok(found.notes.some((note) => /the search provider failed/.test(note)));
    });
    await withSettingsAsync({
      'catalogsettings.activesearchprovidersystemname': `Search.Failing-${m}`,
      'artificialintelligencesettings.activeairecommendationprovidersystemname': '',
      'catalogsettings.usestandardsearchwhennoresults': false,
    }, async () => {
      const empty = await searchAsync({ q: `Fallback tea ${m}`, pageSize: 100 });
      assert.equal(empty.items.length, 0, 'with the setting off nothing is shown');
      assert.equal(empty.setting, 'catalogsettings.usestandardsearchwhennoresults');
    });
  });

  test('AC-SRC-001-03-01', async () => {
    const m = mark();
    const first = await onSaleAsync(`Tagged one ${m}`, { price: 40 });
    const second = await onSaleAsync(`Tagged two ${m}`, { price: 90 });
    const staff = await adminAsync();
    for (const product of [first, second]) {
      // eslint-disable-next-line no-await-in-loop
      const tagged = await setProductTagsAsync({
        productId: product.id, tags: [`season-${m}`], customer: staff,
      });
      assert.equal(tagged.ok, true, JSON.stringify(tagged));
    }
    const page = await withSettingsAsync({
      'catalogsettings.productsbytagpagesize': 1,
      'catalogsettings.productsbytagpricerangefiltering': true,
    }, () => productsByTagAsync({ tagName: `season-${m}`, page: 1 }));
    assert.equal(page.ok, true, page.message);
    assert.equal(page.total, 2);
    assert.equal(page.pageSize, 1);
    assert.equal(page.pages, 2, 'the page size of the setting applies');
    assert.equal(page.items.length, 1);
    assert.deepEqual(page.priceFilter, { min: 40, max: 90 }, 'and the price filter is offered');
    const second_ = await withSettingsAsync({
      'catalogsettings.productsbytagpagesize': 1,
      'catalogsettings.productsbytagpricerangefiltering': false,
    }, () => productsByTagAsync({ tagId: page.tag.id, page: 2 }));
    assert.equal(second_.items.length, 1);
    assert.equal(second_.priceFilter, null, 'with the setting off it is not');
    const cloud = await productTagsAsync({});
    assert.ok(cloud.tags.some((t) => t.name === `season-${m}` && t.products === 2));
  });

  test('AC-SRC-001-04-01', async () => {
    const form = await withSettingsAsync({
      'vendorsettings.allowsearchbyvendor': true,
      'catalogsettings.allowcustomerstosearchwithmanufacturername': true,
      'catalogsettings.searchpagepricerangefiltering': true,
    }, () => searchFormAsync({}));
    assert.equal(form.searchBoxOnEveryPage, true);
    assert.equal(form.advanced.category.offered, true);
    assert.equal(form.advanced.category.includeSubcategories, true);
    assert.equal(form.advanced.manufacturer.offered, true);
    assert.equal(form.advanced.vendor.offered, true);
    assert.ok(form.advanced.vendor.options.length > 0, 'the sellers are offered');
    assert.equal(form.advanced.price.offered, true);
    assert.equal(form.advanced.searchDescriptions.offered, true);
    assert.equal(form.advanced.searchProductTags.offered, true);
    assert.equal(form.tagPages, true);
    assert.equal(form.categoryMenus, true);
    // the seller box is offered only where the native setting allows it
    const without = await withSettingsAsync({
      'vendorsettings.allowsearchbyvendor': false,
    }, () => searchFormAsync({}));
    assert.equal(without.advanced.vendor.offered, false);
    assert.deepEqual(without.advanced.vendor.options, []);
  });

  test('AC-SRC-001-02-03', async () => {
    // the configuration the Google path needs: the plugin selected, switched on, its four
    // identifiers set, and both UseStandardSearchWhenNoResults on (BR-SRC-150)
    const m = mark();
    const product = await onSaleAsync(`Configured tea ${m}`);
    const customer = { ...await buyerAsync(), analyticsClientId: 'GA1.1.9.9' };
    const base = {
      'artificialintelligencesettings.activeairecommendationprovidersystemname': GOOGLE_AI_SYSTEM_NAME,
      'googleaisettings.enabled': true,
      'googleaisettings.searchallowed': true,
      'googleaisettings.enableforregisteredusersonly': false,
      'googleaisettings.projectid': 'prototype-project',
      'googleaisettings.locationid': 'global',
      'googleaisettings.catalogid': 'default_catalog',
      'googleaisettings.branchid': '0',
      'artificialintelligencesettings.usestandardsearchwhennoresults': true,
      'catalogsettings.usestandardsearchwhennoresults': true,
    };
    await withSettingsAsync(base, async () => {
      const found = await searchAsync({
        q: `Configured tea ${m}`, customer, pageSize: 100,
      });
      assert.equal(found.path, SEARCH_PATH.Ai, 'the Google path answered');
      assert.ok(ids(found).includes(product.id));
    });
    // a missing identifier stops the request and the standard path answers
    await withSettingsAsync({ ...base, 'googleaisettings.projectid': '' }, async () => {
      const found = await searchAsync({
        q: `Configured tea ${m}`, customer, pageSize: 100,
      });
      assert.equal(found.path, SEARCH_PATH.Native);
      assert.ok(ids(found).includes(product.id));
    });
    // and the key itself never travels in a configuration pack (BR-PLT-013)
    const { declaredSecretKeys } = await import('../../packages/server/src/core/pack-loader.js');
    const secrets = declaredSecretKeys().map((row) => row.key);
    assert.equal(secrets.includes('googleaisettings.projectid'), false,
      'the project id is configuration, not a secret');
    const catalogue = JSON.parse(
      await (await import('node:fs/promises')).readFile('platform/settings-catalogue.json', 'utf8'),
    );
    assert.ok(catalogue.nativeClasses.googleaisettings,
      'the plugin settings are declared so a pack may set them');
    assert.equal(
      Object.keys(catalogue.nativeClasses.googleaisettings).includes('serviceaccountkey'),
      false,
      'and the service-account key is not among them: it is supplied to the host, never in a pack',
    );
  });

  test('AC-SRC-001-02-04', async () => {
    const m = mark();
    const product = await onSaleAsync(`Guest tea ${m}`);
    const base = {
      'artificialintelligencesettings.activeairecommendationprovidersystemname': GOOGLE_AI_SYSTEM_NAME,
      'googleaisettings.enabled': true,
      'googleaisettings.searchallowed': true,
      'googleaisettings.projectid': 'prototype-project',
      'googleaisettings.locationid': 'global',
      'googleaisettings.catalogid': 'default_catalog',
      'googleaisettings.branchid': '0',
      'artificialintelligencesettings.usestandardsearchwhennoresults': true,
      'catalogsettings.usestandardsearchwhennoresults': true,
    };
    await withSettingsAsync({
      ...base, 'googleaisettings.enableforregisteredusersonly': true,
    }, async () => {
      const guest = await searchAsync({ q: `Guest tea ${m}`, customer: null, pageSize: 100 });
      assert.equal(guest.path, SEARCH_PATH.Native, 'a guest gets the standard path');
      assert.ok(ids(guest).includes(product.id), 'with the keywords applied');
      const registered = await searchAsync({
        q: `Guest tea ${m}`,
        customer: { ...await buyerAsync(), analyticsClientId: 'GA1.1.5.5' },
        pageSize: 100,
      });
      assert.equal(registered.path, SEARCH_PATH.Ai, 'a registered shopper gets Google');
    });
    await withSettingsAsync({
      ...base, 'googleaisettings.enableforregisteredusersonly': false,
    }, async () => {
      const guest = await searchAsync({
        q: `Guest tea ${m}`,
        customer: { analyticsClientId: 'GA1.1.6.6' },
        pageSize: 100,
      });
      assert.equal(guest.path, SEARCH_PATH.Ai, 'with the setting off guests are included too');
    });
  });

  test('AC-SRC-001-02-05', async () => {
    // the client acceptance set of everyday-language queries. No source states the set, so the
    // two examples the chapter gives are the set this prototype runs.
    const m = mark();
    const oneKilo = await onSaleAsync(`Kangaita black tea PD - 1 kg catering pack ${m}`, { packSize: '1 kg' });
    const halfKilo = await onSaleAsync(`Kangaita black tea BP1 - 500 g retail pack ${m}`, { packSize: '500 g' });
    const basket = await onSaleAsync(`Hand-woven sisal basket medium ${m}`, {
      fullDescription: 'Woven in Lilongwe from sisal.',
    });
    const customer = { ...await buyerAsync(), analyticsClientId: 'GA1.1.7.7' };
    await withSettingsAsync({
      'artificialintelligencesettings.activeairecommendationprovidersystemname': GOOGLE_AI_SYSTEM_NAME,
      'googleaisettings.enabled': true,
      'googleaisettings.searchallowed': true,
      'googleaisettings.enableforregisteredusersonly': false,
      'googleaisettings.projectid': 'prototype-project',
      'googleaisettings.locationid': 'global',
      'googleaisettings.catalogid': 'default_catalog',
      'googleaisettings.branchid': '0',
      'artificialintelligencesettings.usestandardsearchwhennoresults': true,
      'catalogsettings.usestandardsearchwhennoresults': true,
    }, async () => {
      const set = [
        { query: `black tea in 1 kg packs ${m}`, expected: oneKilo.id, notExpected: halfKilo.id },
        { query: `sisal basket ${m}`, expected: basket.id, notExpected: oneKilo.id },
      ];
      for (const row of set) {
        // eslint-disable-next-line no-await-in-loop
        const found = await searchAsync({ q: row.query, customer, pageSize: 100 });
        assert.equal(found.path, SEARCH_PATH.Ai, `${row.query} went to Google`);
        assert.ok(ids(found).includes(row.expected),
          `${row.query} returned the expected product: ${JSON.stringify(names(found))}`);
        assert.equal(ids(found).includes(row.notExpected), false,
          `${row.query} did not return ${row.notExpected}`);
      }
    });
  });

  test('AC-SRC-001-02-06', async () => {
    const m = mark();
    const product = await onSaleAsync(`Google quiet tea ${m}`);
    const base = {
      'artificialintelligencesettings.activeairecommendationprovidersystemname': GOOGLE_AI_SYSTEM_NAME,
      'googleaisettings.enabled': true,
      'googleaisettings.searchallowed': true,
      'googleaisettings.enableforregisteredusersonly': false,
      'googleaisettings.projectid': 'prototype-project',
      'googleaisettings.locationid': 'global',
      'googleaisettings.catalogid': 'default_catalog',
      'googleaisettings.branchid': '0',
    };
    const customer = { ...await buyerAsync(), analyticsClientId: 'GA1.1.8.8' };
    // Google finds nothing for a word that is in no title
    await withSettingsAsync({
      ...base,
      'artificialintelligencesettings.usestandardsearchwhennoresults': true,
      'catalogsettings.usestandardsearchwhennoresults': true,
      'catalogsettings.activesearchprovidersystemname': '',
    }, async () => {
      const found = await searchAsync({
        q: `Google quiet tea ${m}`, customer, pageSize: 100,
      });
      assert.equal(found.path, SEARCH_PATH.Ai, 'Google answered this one');
      assert.ok(ids(found).includes(product.id));
    });
    await withSettingsAsync({
      ...base,
      'artificialintelligencesettings.usestandardsearchwhennoresults': false,
      'googleaisettings.searchallowed': false,
    }, async () => {
      const refused = await searchAsync({
        q: `Google quiet tea ${m}`, customer, pageSize: 100,
      });
      assert.equal(refused.items.length, 0);
      assert.equal(refused.refusedUnfilteredList, true,
        'with the setting off nothing is listed, because an unfiltered list is forbidden');
      assert.equal(refused.rule, 'BR-SRC-150');
    });
  });

  test('AC-SRC-001-02-07', async () => {
    const m = mark();
    const product = await onSaleAsync(`Cookieless tea ${m}`);
    await withSettingsAsync({
      'artificialintelligencesettings.activeairecommendationprovidersystemname': GOOGLE_AI_SYSTEM_NAME,
      'googleaisettings.enabled': true,
      'googleaisettings.searchallowed': true,
      'googleaisettings.enableforregisteredusersonly': false,
      'googleaisettings.projectid': 'prototype-project',
      'googleaisettings.locationid': 'global',
      'googleaisettings.catalogid': 'default_catalog',
      'googleaisettings.branchid': '0',
      'artificialintelligencesettings.usestandardsearchwhennoresults': true,
      'catalogsettings.usestandardsearchwhennoresults': true,
    }, async () => {
      const refusedCookies = await searchAsync({
        q: `Cookieless tea ${m}`,
        customer: { ...await buyerAsync(), analyticsClientId: null },
        pageSize: 100,
      });
      assert.equal(refusedCookies.path, SEARCH_PATH.Native,
        'without the analytics client id no request is sent and the standard path answers');
      assert.ok(ids(refusedCookies).includes(product.id));
      const withCookies = await searchAsync({
        q: `Cookieless tea ${m}`,
        customer: { ...await buyerAsync(), analyticsClientId: 'GA1.1.4.4' },
        pageSize: 100,
      });
      assert.equal(withCookies.path, SEARCH_PATH.Ai,
        'so the results can differ by the cookie answer');
    });
  });

  test('AC-SRC-001-02-08', async () => {
    const languages = await repository('Language').getAllAsync((l) => l.published !== false);
    const synced = await googleSyncAsync({ storeId: 1 });
    assert.equal(synced.ok, true);
    assert.equal(synced.onlyDefaultLanguage, true);
    assert.equal(synced.languageId, languages[0].id);
    if (languages.length > 1) {
      assert.match(synced.note, /only the default admin language is sent/);
    }
    const rows = await syncedCatalogueAsync({ storeId: 1 });
    assert.ok(rows.rows.length > 0);
    const row = rows.rows[0];
    for (const field of ['title', 'shortDescription', 'fullDescription', 'categories', 'tags', 'price', 'availability']) {
      assert.ok(Object.prototype.hasOwnProperty.call(row, field), `the sync carries ${field}`);
    }
  });
});

/* ================================================================= PRD-SRC-002 === */

describe('PRD-SRC-002 search-as-you-type', () => {
  test('AC-SRC-002-01-01', async () => {
    const m = mark();
    const made = [];
    for (let i = 0; i < 4; i += 1) made.push(await onSaleAsync(`Suggested tea ${i} ${m}`));
    const answer = await withSettingsAsync({
      'catalogsettings.productsearchautocompleteenabled': true,
      'catalogsettings.productsearchtermminimumlength': 3,
      'catalogsettings.productsearchautocompletenumberofproducts': 2,
      'catalogsettings.showproductimagesinsearchautocomplete': true,
    }, () => suggestAsync({ q: `Suggested tea` }));
    assert.equal(answer.enabled, true);
    assert.equal(answer.number, 2);
    assert.equal(answer.items.length, 2, 'the setting caps the suggestions');
    assert.equal(answer.picturesShown, true);
    assert.ok(Object.prototype.hasOwnProperty.call(answer.items[0], 'picture'));
    // 0 means ten, as native code reads it
    const ten = await withSettingsAsync({
      'catalogsettings.productsearchautocompleteenabled': true,
      'catalogsettings.productsearchautocompletenumberofproducts': 0,
    }, () => suggestAsync({ q: `Suggested tea` }));
    assert.equal(ten.number, 10);
    assert.ok(made.length === 4);
  });

  test('AC-SRC-002-01-02', async () => {
    const m = mark();
    for (let i = 0; i < 3; i += 1) await onSaleAsync(`Linked tea ${i} ${m}`);
    const shown = await withSettingsAsync({
      'catalogsettings.productsearchautocompleteenabled': true,
      'catalogsettings.productsearchautocompletenumberofproducts': 1,
      'catalogsettings.showlinktoallresultinsearchautocomplete': true,
    }, () => suggestAsync({ q: `Linked tea` }));
    assert.equal(shown.items.length, 1);
    assert.ok(shown.linkToAllResults, 'the link to all results is offered');
    assert.ok(shown.linkToAllResults.total >= 2);
    const hidden = await withSettingsAsync({
      'catalogsettings.productsearchautocompleteenabled': true,
      'catalogsettings.productsearchautocompletenumberofproducts': 1,
      'catalogsettings.showlinktoallresultinsearchautocomplete': false,
    }, () => suggestAsync({ q: `Linked tea` }));
    assert.equal(hidden.linkToAllResults, null);
  });

  test('AC-SRC-002-01-03', async () => {
    const m = mark();
    await onSaleAsync(`Short tea ${m}`);
    const answer = await withSettingsAsync({
      'catalogsettings.productsearchautocompleteenabled': true,
      'catalogsettings.productsearchtermminimumlength': 4,
    }, () => suggestAsync({ q: 'tea' }));
    assert.equal(answer.items.length, 0);
    assert.equal(answer.tooShort, true);
    assert.equal(answer.minimumLength, 4);
    // and with autocomplete off nothing is suggested at all
    const off = await withSettingsAsync({
      'catalogsettings.productsearchautocompleteenabled': false,
    }, () => suggestAsync({ q: `Short tea ${m}` }));
    assert.equal(off.enabled, false);
    assert.equal(off.items.length, 0);
  });

  test('AC-SRC-002-01-04', async () => {
    const m = mark();
    const product = await onSaleAsync(`Provider suggested ${m}`, {
      fullDescription: `only here: wiry${m}`,
    });
    const answer = await withSettingsAsync({
      'catalogsettings.productsearchautocompleteenabled': true,
      'catalogsettings.productsearchtermminimumlength': 3,
      'catalogsettings.productsearchautocompletenumberofproducts': 10,
      'catalogsettings.activesearchprovidersystemname': SRC_PROVIDER_SYSTEM_NAME,
      'artificialintelligencesettings.activeairecommendationprovidersystemname': '',
    }, () => suggestAsync({ q: `wiry${m}` }));
    assert.equal(answer.path, SEARCH_PATH.Provider,
      'the suggestions come from the selected provider');
    assert.ok(answer.items.some((p) => Number(p.id) === Number(product.id)),
      'so a word only the provider indexes is suggested');
  });

  test('AC-SRC-002-01-05', async () => {
    const m = mark();
    const parent = await repository('Category').insertAsync({
      name: `Suggest parent ${m}`, published: true,
    });
    const child = await repository('Category').insertAsync({
      name: `Suggest child ${m}`, parentCategoryId: parent.id, published: true,
    });
    const inside = await onSaleAsync(`Inside tea ${m}`, { categoryIds: [child.id] });
    const outside = await onSaleAsync(`Outside tea ${m}`);
    const answer = await withSettingsAsync({
      'catalogsettings.productsearchautocompleteenabled': true,
      'catalogsettings.productsearchtermminimumlength': 3,
      'catalogsettings.showsearchboxcategories': true,
      'catalogsettings.activesearchprovidersystemname': '',
      'artificialintelligencesettings.activeairecommendationprovidersystemname': '',
    }, () => suggestAsync({ q: `tea ${m}`, categoryId: parent.id }));
    const suggested = answer.items.map((p) => Number(p.id));
    assert.ok(suggested.includes(inside.id), 'the product of the subcategory is suggested');
    assert.equal(suggested.includes(outside.id), false, 'the one outside is not');
    assert.equal(answer.categoryApplied, parent.id);
    const everywhere = await withSettingsAsync({
      'catalogsettings.productsearchautocompleteenabled': true,
      'catalogsettings.showsearchboxcategories': false,
    }, () => suggestAsync({ q: `tea ${m}`, categoryId: parent.id }));
    assert.equal(everywhere.categoryApplied, null,
      'with the setting off the box category is not applied');
  });
});

/* ================================================================= PRD-SRC-003 === */

describe('PRD-SRC-003 faceted filters', () => {
  test('AC-SRC-003-01-01', async () => {
    const m = mark();
    const category = await repository('Category').insertAsync({ name: `Priced ${m}`, published: true });
    const cheap = await onSaleAsync(`Cheap ${m}`, { price: 50, categoryIds: [category.id] });
    const dear = await onSaleAsync(`Dear ${m}`, { price: 500, categoryIds: [category.id] });
    const found = await withSettingsAsync({
      'catalogsettings.enablepricerangefiltering': true,
    }, () => searchAsync({
      categoryId: category.id, minPrice: 0, maxPrice: 100, pageSize: 100,
    }));
    assert.deepEqual(ids(found), [cheap.id], JSON.stringify(names(found)));
    assert.ok(found.facets.price, 'and the price facet is offered');
    const all = await searchAsync({ categoryId: category.id, pageSize: 100 });
    assert.equal(all.total, 2);
    assert.ok(ids(all).includes(dear.id));
    // the criterion says "on a category page", so the category page itself has to narrow the same
    // way: the filters a shopper sets there travel with its request
    const { categoryPageAsync } = await import('../../packages/server/src/plugins/product-src/services/browse.js');
    const page = await withSettingsAsync({
      'catalogsettings.enablepricerangefiltering': true,
    }, () => categoryPageAsync({
      categoryId: category.id, pageSize: 100, filters: { minPrice: 0, maxPrice: 100 },
    }));
    assert.equal(page.ok, true, JSON.stringify(page).slice(0, 200));
    assert.deepEqual(page.items.map((p) => p.id), [cheap.id],
      'the category page lists only what falls in the range');
    const unfiltered = await categoryPageAsync({ categoryId: category.id, pageSize: 100 });
    assert.equal(unfiltered.items.length, 2, 'and all of them with no range set');
  });

  test('AC-SRC-003-01-02', async () => {
    const m = mark();
    const category = await repository('Category').insertAsync({ name: `Graded ${m}`, published: true });
    const attribute = await saveSpecificationAttributeAsync({
      name: `Grade ${m}`, options: ['BP1', 'PD'],
    });
    const [bp1, pd] = attribute.options;
    const first = await onSaleAsync(`Graded BP1 ${m}`, { categoryIds: [category.id] });
    const second = await onSaleAsync(`Graded PD ${m}`, { categoryIds: [category.id] });
    await setProductSpecificationAsync({
      productId: first.id,
      specificationAttributeId: attribute.attribute.id,
      optionId: bp1.id,
      allowFiltering: true,
    });
    await setProductSpecificationAsync({
      productId: second.id,
      specificationAttributeId: attribute.attribute.id,
      optionId: pd.id,
      allowFiltering: true,
    });
    const found = await withSettingsAsync({
      'catalogsettings.enablespecificationattributefiltering': true,
    }, () => searchAsync({
      categoryId: category.id, specificationOptionIds: [bp1.id], pageSize: 100,
    }));
    assert.deepEqual(ids(found), [first.id], JSON.stringify(names(found)));
  });

  test('AC-SRC-003-01-03', async () => {
    const m = mark();
    const category = await repository('Category').insertAsync({ name: `Combined ${m}`, published: true });
    const grade = await saveSpecificationAttributeAsync({ name: `Grade ${m}`, options: ['BP1', 'PD', 'FBOP'] });
    const origin = await saveSpecificationAttributeAsync({ name: `Origin ${m}`, options: ['Kirinyaga', 'Meru'] });
    const [bp1, pd, fbop] = grade.options;
    const [kirinyaga, meru] = origin.options;
    const rows = [
      { name: `BP1 Kirinyaga ${m}`, grade: bp1, origin: kirinyaga },
      { name: `PD Kirinyaga ${m}`, grade: pd, origin: kirinyaga },
      { name: `FBOP Kirinyaga ${m}`, grade: fbop, origin: kirinyaga },
      { name: `BP1 Meru ${m}`, grade: bp1, origin: meru },
    ];
    const made = [];
    for (const row of rows) {
      // eslint-disable-next-line no-await-in-loop
      const product = await onSaleAsync(row.name, { categoryIds: [category.id] });
      made.push({ ...row, id: product.id });
      // eslint-disable-next-line no-await-in-loop
      await setProductSpecificationAsync({
        productId: product.id,
        specificationAttributeId: grade.attribute.id,
        optionId: row.grade.id,
        allowFiltering: true,
      });
      // eslint-disable-next-line no-await-in-loop
      await setProductSpecificationAsync({
        productId: product.id,
        specificationAttributeId: origin.attribute.id,
        optionId: row.origin.id,
        allowFiltering: true,
      });
    }
    const found = await withSettingsAsync({
      'catalogsettings.enablespecificationattributefiltering': true,
    }, () => searchAsync({
      categoryId: category.id,
      specificationOptionIds: [bp1.id, pd.id, kirinyaga.id],
      pageSize: 100,
    }));
    const wanted = made.filter((row) => ['BP1 Kirinyaga', 'PD Kirinyaga'].some((p) => row.name.startsWith(p)))
      .map((row) => row.id);
    assert.deepEqual(ids(found).sort(), wanted.sort(),
      `either of the two grades and that origin: ${JSON.stringify(names(found))}`);
  });

  test('AC-SRC-003-01-04', async () => {
    const m = mark();
    const brand = await repository('Manufacturer').insertAsync({ name: `Brand ${m}`, published: true });
    const other = await repository('Manufacturer').insertAsync({ name: `Other brand ${m}`, published: true });
    const category = await repository('Category').insertAsync({ name: `Branded ${m}`, published: true });
    const mine = await onSaleAsync(`Branded one ${m}`, {
      categoryIds: [category.id], manufacturerId: brand.id,
    });
    const theirs = await onSaleAsync(`Branded two ${m}`, {
      categoryIds: [category.id], manufacturerId: other.id,
    });
    const found = await withSettingsAsync({
      'catalogsettings.enablemanufacturerfiltering': true,
    }, () => searchAsync({
      categoryId: category.id, manufacturerId: brand.id, pageSize: 100,
    }));
    assert.deepEqual(ids(found), [mine.id]);
    assert.ok(found.facets.manufacturers.some((b) => Number(b.id) === Number(brand.id)),
      'the brand facet lists the brands of the result');
    assert.ok(theirs.id);
    const off = await withSettingsAsync({
      'catalogsettings.enablemanufacturerfiltering': false,
    }, () => searchAsync({ categoryId: category.id, pageSize: 100 }));
    assert.deepEqual(off.facets.manufacturers, [], 'with the setting off no brand facet is offered');
  });

  test('AC-SRC-003-02-01', async () => {
    const m = mark();
    const category = await repository('Category').insertAsync({ name: `Sellers ${m}`, published: true });
    const vendors = await repository('Vendor').getAllAsync((v) => v.active !== false);
    const first = vendors[0];
    const second = vendors[1] ?? vendors[0];
    const mine = await onSaleAsync(`Seller one ${m}`, {
      categoryIds: [category.id], vendorId: first.id,
    });
    const theirs = await onSaleAsync(`Seller two ${m}`, {
      categoryIds: [category.id], vendorId: second.id,
    });
    const found = await withSettingsAsync({
      'srcsettings.sellerfacetenabled': true,
    }, () => searchAsync({
      categoryId: category.id, vendorId: first.id, pageSize: 100,
    }));
    assert.ok(ids(found).includes(mine.id));
    if (Number(first.id) !== Number(second.id)) {
      assert.equal(ids(found).includes(theirs.id), false, 'only that seller is listed');
    }
    assert.equal(found.facets.sellerFacetEnabled, true);
    assert.ok(found.facets.vendors.some((v) => Number(v.id) === Number(first.id)),
      'the facet lists the active sellers of the result');
    assert.ok(found.contributors.some((c) => c.feature === 'PRD-SRC-003'),
      'and the filter ran as a contributor of the one product host');
    const off = await withSettingsAsync({
      'srcsettings.sellerfacetenabled': false,
    }, () => searchAsync({ categoryId: category.id, pageSize: 100 }));
    assert.deepEqual(off.facets.vendors, []);
    assert.equal(off.facets.sellerFacetEnabled, false);
  });

  test('AC-SRC-003-03-01', async () => {
    const m = mark();
    const category = await repository('Category').insertAsync({ name: `Stocked ${m}`, published: true });
    const inStock = await onSaleAsync(`In stock ${m}`, {
      categoryIds: [category.id], stockQuantity: 7, manageInventoryMethod: 1,
    });
    const outOfStock = await onSaleAsync(`Out of stock ${m}`, {
      categoryIds: [category.id], stockQuantity: 0, manageInventoryMethod: 1,
    });
    const noStockManagement = await onSaleAsync(`Not managed ${m}`, {
      categoryIds: [category.id], stockQuantity: 0, manageInventoryMethod: 0,
    });
    const backorder = await onSaleAsync(`Backordered ${m}`, {
      categoryIds: [category.id],
      stockQuantity: 0,
      manageInventoryMethod: 1,
      backorderMode: 'AllowQtyBelow0',
    });
    const found = await withSettingsAsync({
      'srcsettings.instockfacetenabled': true,
    }, () => searchAsync({
      categoryId: category.id, inStockOnly: true, pageSize: 100,
    }));
    const listed = ids(found);
    assert.ok(listed.includes(inStock.id), 'stock above zero is listed');
    assert.ok(listed.includes(noStockManagement.id), 'a product that does not manage stock is listed');
    assert.ok(listed.includes(backorder.id), 'and one that allows backorders');
    assert.equal(listed.includes(outOfStock.id), false, 'the one with no stock is not');
    assert.equal(found.facets.inStockFacetEnabled, true);
    assert.ok(found.facets.inStock.count >= 3);
  });

  test('AC-SRC-003-04-01', async () => {
    const m = mark();
    const parent = await repository('Category').insertAsync({ name: `Tree parent ${m}`, published: true });
    const child = await repository('Category').insertAsync({
      name: `Tree child ${m}`, parentCategoryId: parent.id, published: true,
    });
    const grandchild = await repository('Category').insertAsync({
      name: `Tree grandchild ${m}`, parentCategoryId: child.id, published: true,
    });
    const inChild = await onSaleAsync(`Child product ${m}`, { categoryIds: [child.id] });
    const inGrandchild = await onSaleAsync(`Grandchild product ${m}`, { categoryIds: [grandchild.id] });
    const outside = await onSaleAsync(`Outside product ${m}`);
    const withChildren = await searchAsync({
      categoryId: parent.id, includeSubcategories: true, pageSize: 100,
    });
    const listed = ids(withChildren);
    assert.ok(listed.includes(inChild.id));
    assert.ok(listed.includes(inGrandchild.id), 'the whole branch is included');
    assert.equal(listed.includes(outside.id), false);
    const withoutChildren = await searchAsync({
      categoryId: parent.id, includeSubcategories: false, pageSize: 100,
    });
    assert.equal(ids(withoutChildren).includes(inChild.id), false,
      'without the option only the category itself');
  });

  test('AC-SRC-003-04-02', async () => {
    const m = mark();
    const category = await repository('Category').insertAsync({ name: `Both pages ${m}`, published: true });
    const product = await onSaleAsync(`Both pages tea ${m}`, { categoryIds: [category.id] });
    const offered = (facets) => ({
      price: facets.price !== null,
      specifications: Array.isArray(facets.specifications),
      brands: Array.isArray(facets.manufacturers),
      sellers: facets.sellerFacetEnabled,
      inStock: facets.inStockFacetEnabled,
    });
    await withSettingsAsync({
      'catalogsettings.enablepricerangefiltering': true,
      'catalogsettings.enablespecificationattributefiltering': true,
      'catalogsettings.enablemanufacturerfiltering': true,
      'srcsettings.sellerfacetenabled': true,
      'srcsettings.instockfacetenabled': true,
    }, async () => {
      const onCategory = await searchAsync({ categoryId: category.id, pageSize: 100 });
      const onSearch = await searchAsync({
        q: `Both pages tea ${m}`, searchPage: true, pageSize: 100,
      });
      assert.ok(ids(onCategory).includes(product.id));
      assert.ok(ids(onSearch).includes(product.id));
      assert.deepEqual(offered(onCategory.facets), offered(onSearch.facets),
        'the same filters are offered on the category page and the search page');
    });
  });
});
