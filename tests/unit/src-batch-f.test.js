// Batch F of PRD-SRC: PRD-SRC-014 the search engine - relevance, synonyms and languages (12 ACs),
// PRD-SRC-016 taxonomy governance (6, held by WF-ENG) and PRD-SRC-017 seller badges and featured
// sellers (4). One test per AC, named by AC ID.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import {
  getSettingAsync, saveSettingAsync, deleteSettingAsync,
} from '../../packages/server/src/core/settings.js';
import { registerProvider, providers } from '../../packages/server/src/core/providers.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { grantAsync } from '../../packages/server/src/core/permissions.js';
import { insertProductAsync } from '../../packages/server/src/plugins/product-cat/services/products.js';
import {
  submitListingAsync, decideStepAsync, publishListingAsync, saveQueueAsync, rulesAsync,
} from '../../packages/server/src/plugins/product-cat/services/moderation.js';
import { saveCategoryAsync } from '../../packages/server/src/plugins/product-cat/services/categories.js';
import { searchAsync, SEARCH_PATH } from '../../packages/server/src/plugins/product-src/services/engine.js';
import {
  searchProvidersAsync, selectSearchProviderAsync, SRC_PROVIDER_SYSTEM_NAME,
  GOOGLE_AI_SYSTEM_NAME, LUCENE_SYSTEM_NAME,
} from '../../packages/server/src/plugins/product-src/services/providers.js';
import {
  saveSynonymGroupAsync, saveBoostingRuleAsync, setRelevanceActiveAsync, relevanceHistoryAsync,
  proposeCategoryAsync, decideProposalAsync, withdrawProposalAsync, proposalsAsync,
  saveBadgeTypeAsync, assignBadgeAsync, badgesOfSellerAsync, badgesOfProductAsync,
  featureSellerAsync, featuredSellersAsync, PROPOSAL_STATE, PROPOSAL_KIND, SRC_016_LABEL,
} from '../../packages/server/src/plugins/product-src/services/governance.js';
import { stemOf, editDistance, typingDistanceAsync } from '../../packages/server/src/plugins/product-src/services/relevance.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const catalogueAsync = () => byEmail('catalogue@example.com');
const marketingAsync = () => byEmail('marketing@example.com');
const buyerAsync = () => byEmail('buyer@example.com');
const mark = () => `${Date.now().toString().slice(-6)}${(n += 1)}`;
const ids = (answer) => answer.items.map((p) => Number(p.id));
const names = (answer) => answer.items.map((p) => p.name);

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

const jpeg = () => Buffer.concat([
  Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00]),
  Buffer.from('a picture', 'utf8'),
]);

async function ensureQueueAsync() {
  for (const rule of await rulesAsync({})) {
    if (rule.isActive !== true) continue;
    // eslint-disable-next-line no-await-in-loop
    await repository('AssignmentRule').updateAsync({ ...rule, isActive: false });
  }
  const existing = (await repository('ModerationQueue').getAllAsync((q) => q.isDefault === true))[0];
  if (existing) return existing;
  const created = await saveQueueAsync({
    name: `Relevance queue ${mark()}`,
    isDefault: true,
    steps: [{ order: 1, role: 'Administrators' }],
    customer: await adminAsync(),
  });
  return created.queue;
}

async function onSaleAsync(name, extra = {}) {
  await ensureQueueAsync();
  const saved = await insertProductAsync({
    product: {
      name, fullDescription: 'Sold here.', price: 100, stockQuantity: 10, ...extra,
    },
    customer: await catalogueAsync(),
  });
  assert.equal(saved.ok, true, saved.message);
  const { addPictureAsync } = await import('../../packages/server/src/plugins/product-cat/services/media.js');
  await addPictureAsync({
    productId: saved.product.id,
    fileName: `rel-${saved.product.id}.jpg`,
    contentType: 'image/jpeg',
    bytes: jpeg(),
    customer: await catalogueAsync(),
  });
  const submitted = await submitListingAsync({ productId: saved.product.id, customer: await catalogueAsync() });
  assert.equal(submitted.ok, true, JSON.stringify(submitted.missing ?? submitted.message));
  await decideStepAsync({ productId: saved.product.id, decision: 'approve', customer: await adminAsync() });
  const published = await publishListingAsync({ productId: saved.product.id, customer: await adminAsync() });
  assert.equal(published.ok, true, published.message);
  return repository('Product').getByIdAsync(Number(saved.product.id));
}

const PROVIDER_ON = {
  'catalogsettings.activesearchprovidersystemname': SRC_PROVIDER_SYSTEM_NAME,
  'artificialintelligencesettings.activeairecommendationprovidersystemname': '',
};

/* ================================================================= PRD-SRC-014 === */

describe('PRD-SRC-014 the search engine: relevance, synonyms, multilingual', () => {
  test('AC-SRC-014-01-01', async () => {
    const m = mark();
    const first = await onSaleAsync(`Relevant tea ${m}`);
    const second = await onSaleAsync(`A tea that mentions ${m} once`, {
      fullDescription: `Tea ${m}.`,
    });
    const draft = await insertProductAsync({
      product: { name: `Relevant draft ${m}`, fullDescription: 'x', price: 1, stockQuantity: 1 },
      customer: await catalogueAsync(),
    });
    const found = await withSettingsAsync(PROVIDER_ON, () => searchAsync({
      q: `Relevant tea ${m}`, sort: 'position', pageSize: 50,
    }));
    assert.equal(found.path, SEARCH_PATH.Provider, 'the provider answered');
    assert.equal(ids(found)[0], Number(first.id),
      `the best match is first: ${JSON.stringify(names(found))}`);
    assert.equal(ids(found).includes(Number(draft.product.id)), false,
      'the native filters run after the provider, so a draft is not listed');
    assert.ok(second.id);
  });

  test('AC-SRC-014-01-02', async () => {
    const listed = await searchProvidersAsync({});
    const lucene = listed.providers.find((p) => p.systemName === LUCENE_SYSTEM_NAME);
    assert.ok(lucene, 'the bundled plugin is listed');
    assert.equal(lucene.selectable, false, 'and it cannot be selected');
    assert.match(lucene.reason, /IMiscPlugin/);
    assert.equal(lucene.decision, 'PAID-STUB');
    const refused = await selectSearchProviderAsync({ systemName: LUCENE_SYSTEM_NAME });
    assert.equal(refused.ok, false);
    assert.equal(refused.nothingChanged, true);
    const selected = await getSettingAsync('catalogsettings.activesearchprovidersystemname', 1);
    assert.notEqual(selected, LUCENE_SYSTEM_NAME, 'nothing changed');
    // the in-house provider is selectable
    const ours = listed.providers.find((p) => p.systemName === SRC_PROVIDER_SYSTEM_NAME);
    assert.ok(ours, 'the in-house engine is offered');
    assert.equal(ours.selectable, true);
  });

  test('AC-SRC-014-01-03', async () => {
    const m = mark();
    const product = await onSaleAsync(`Maize meal ${m}`);
    const staff = await catalogueAsync();
    const group = await saveSynonymGroupAsync({
      terms: [`maize${m}`, `corn${m}`], languageId: null, customer: staff,
    });
    assert.equal(group.ok, true, JSON.stringify(group));
    await repository('Product').updateAsync({
      ...await repository('Product').getByIdAsync(Number(product.id)),
      name: `maize${m} meal`,
    });
    const found = await withSettingsAsync(PROVIDER_ON, () => searchAsync({
      q: `corn${m}`, sort: 'position', pageSize: 50,
    }));
    assert.ok(ids(found).includes(Number(product.id)),
      `the synonym found the product: ${JSON.stringify(names(found))}`);
  });

  test('AC-SRC-014-01-04', async () => {
    const m = mark();
    const product = await onSaleAsync(`Basket${m}`);
    assert.equal(stemOf('baskets'), 'basket', 'the stemmer drops a plural s');
    assert.equal(stemOf('boxes'), 'box');
    assert.equal(stemOf('berries'), 'berry');
    const found = await withSettingsAsync(PROVIDER_ON, () => searchAsync({
      q: `basket${m}s`, sort: 'position', pageSize: 50,
    }));
    assert.ok(ids(found).includes(Number(product.id)),
      `the plural found the singular: ${JSON.stringify(names(found))}`);
  });

  test('AC-SRC-014-01-05', async () => {
    const basis = await typingDistanceAsync({});
    assert.equal(basis.stated, false);
    assert.match(basis.note, /no default/);
    assert.equal(editDistance('kettle', 'ketle'), 1);
    assert.equal(editDistance('kettle', 'kettle'), 0);
    assert.equal(editDistance('kettle', 'bottle'), 2);
    const set = await withSettingsAsync({
      'srcsettings.typingdistance': 1,
    }, () => typingDistanceAsync({}));
    assert.equal(set.distance, 1);
    assert.equal(set.stated, true);
    assert.equal(set.note, null);
  });

  test('AC-SRC-014-02-01', async () => {
    const m = mark();
    const product = await onSaleAsync(`Localized tea ${m}`);
    const languages = await repository('Language').getAllAsync((l) => l.published !== false);
    const second = languages[1] ?? languages[0];
    await repository('LocalizedProperty').insertAsync({
      entityName: 'Product',
      entityId: product.id,
      languageId: second.id,
      localeKey: 'Name',
      localeValue: `Chai ya kienyeji ${m}`,
    });
    const inLanguage = await withSettingsAsync(PROVIDER_ON, () => searchAsync({
      q: `kienyeji ${m}`, languageId: second.id, sort: 'position', pageSize: 50,
    }));
    assert.ok(ids(inLanguage).includes(Number(product.id)),
      'the provider searched the localized values of the working language');
    // and the default language still finds it by its own name
    const inDefault = await withSettingsAsync(PROVIDER_ON, () => searchAsync({
      q: `Localized tea ${m}`, sort: 'position', pageSize: 50,
    }));
    assert.ok(ids(inDefault).includes(Number(product.id)));
  });

  test('AC-SRC-014-03-01', async () => {
    const m = mark();
    const boosted = await repository('Category').insertAsync({ name: `Boosted ${m}`, published: true });
    const plain = await repository('Category').insertAsync({ name: `Plain ${m}`, published: true });
    const inBoosted = await onSaleAsync(`Equal match A ${m}`, { categoryIds: [boosted.id] });
    const inPlain = await onSaleAsync(`Equal match B ${m}`, { categoryIds: [plain.id] });
    const before = await withSettingsAsync(PROVIDER_ON, () => searchAsync({
      q: `Equal match`, sort: 'position', pageSize: 50,
    }));
    assert.ok(ids(before).includes(Number(inBoosted.id)) && ids(before).includes(Number(inPlain.id)));
    const rule = await saveBoostingRuleAsync({
      dimension: 'category', weight: 50, categoryId: boosted.id, customer: await catalogueAsync(),
    });
    assert.equal(rule.ok, true, JSON.stringify(rule));
    const after = await withSettingsAsync(PROVIDER_ON, () => searchAsync({
      q: `Equal match`, sort: 'position', pageSize: 50,
    }));
    const order = ids(after);
    assert.ok(order.indexOf(Number(inBoosted.id)) < order.indexOf(Number(inPlain.id)),
      `the boosted category ranks first: ${JSON.stringify(names(after))}`);
    // and the boost changed the order only, not who is eligible
    assert.equal(order.length, ids(before).length, 'the same products are listed');
  });

  test('AC-SRC-014-03-02', async () => {
    const m = mark();
    const staff = await catalogueAsync();
    // a user without the permission changes nothing
    const denied = await saveSynonymGroupAsync({
      terms: [`a${m}`, `b${m}`], customer: await buyerAsync(),
    });
    assert.equal(denied.denied, true);
    assert.equal(denied.permission, 'Search.Core.Relevance.CreateEditDelete');
    assert.equal(denied.nothingChanged, true);

    const created = await saveSynonymGroupAsync({ terms: [`a${m}`, `b${m}`], customer: staff });
    assert.equal(created.version, 1, 'the first save is version 1');
    const changed = await saveSynonymGroupAsync({
      id: created.group.id, terms: [`a${m}`, `b${m}`, `c${m}`], customer: staff,
    });
    assert.equal(changed.version, 2, 'a change is a new version');
    const disabled = await setRelevanceActiveAsync({
      entity: 'SynonymGroup', id: created.group.id, isActive: false, customer: staff,
    });
    assert.equal(disabled.version, 3);
    assert.equal(disabled.state, 'Inactive');
    const enabled = await setRelevanceActiveAsync({
      entity: 'SynonymGroup', id: created.group.id, isActive: true, customer: staff,
    });
    assert.equal(enabled.version, 4, 'and so is switching it on again');

    const trail = await auditTrailAsync({ entity: 'SynonymGroup', entityId: created.group.id });
    const entries = trail.filter((e) => e.event === 'AUD-SRC-001');
    assert.ok(entries.length >= 4, 'every step is audited');
    // the trail is newest first
    assert.equal(entries[0].actor, staff.email, 'with the user');
    assert.ok(entries[0].at ?? entries[0].createdOnUtc, 'and the time');
    assert.deepEqual(entries[0].before, { isActive: false }, 'with the old value');
    assert.deepEqual(entries[0].after, { isActive: true, version: 4 }, 'and the new one');

    // the history is readable by the people allowed to read it, and not by others
    const readable = await relevanceHistoryAsync({
      entity: 'SynonymGroup', entityId: created.group.id, customer: await marketingAsync(),
    });
    assert.equal(readable.ok, true, JSON.stringify(readable));
    assert.ok(readable.versions.length >= 4);
    const refused = await relevanceHistoryAsync({
      entity: 'SynonymGroup', entityId: created.group.id, customer: await buyerAsync(),
    });
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Search.Core.Relevance.View');
  });

  test('AC-SRC-014-01-06', async () => {
    const m = mark();
    const product = await onSaleAsync(`Indexed then withdrawn ${m}`);
    const { registerProvider: register } = await import('../../packages/server/src/core/providers.js');
    // a provider whose index is behind the database still names the product
    register('ISearchProvider', {
      area: 'SRC',
      feature: 'PRD-SRC-014',
      systemName: `Search.Stale-${m}`,
      name: 'a provider with a stale index',
      fn: async () => ({ productIds: [Number(product.id)] }),
    });
    await repository('Product').updateAsync({
      ...await repository('Product').getByIdAsync(Number(product.id)), published: false,
    });
    const found = await withSettingsAsync({
      'catalogsettings.activesearchprovidersystemname': `Search.Stale-${m}`,
      'artificialintelligencesettings.activeairecommendationprovidersystemname': '',
      'catalogsettings.usestandardsearchwhennoresults': false,
    }, () => searchAsync({ q: `Indexed then withdrawn ${m}`, pageSize: 50 }));
    assert.equal(ids(found).includes(Number(product.id)), false,
      'the native filters run after the provider, so the unpublished product is not shown');
  });

  test('AC-SRC-014-01-07', async () => {
    const m = mark();
    const product = await onSaleAsync(`Admin searched ${m}`);
    const asked = [];
    const { registerProvider: register } = await import('../../packages/server/src/core/providers.js');
    register('ISearchProvider', {
      area: 'SRC',
      feature: 'PRD-SRC-014',
      systemName: `Search.Counting-${m}`,
      name: 'a provider that counts its calls',
      fn: async ({ keywords }) => { asked.push(keywords); return { productIds: [Number(product.id)] }; },
    });
    await withSettingsAsync({
      'catalogsettings.activesearchprovidersystemname': `Search.Counting-${m}`,
      'artificialintelligencesettings.activeairecommendationprovidersystemname': '',
    }, async () => {
      await searchAsync({ q: `Admin searched ${m}`, pageSize: 50 });
      assert.equal(asked.length, 1, 'a storefront search asks the provider');
      await searchAsync({ q: `Admin searched ${m}`, showHidden: true, pageSize: 50 });
      assert.equal(asked.length, 1, 'an admin search does not');
    });
  });

  test('AC-SRC-014-01-08', async () => {
    const m = mark();
    const product = await onSaleAsync(`Both providers ${m}`);
    const calls = [];
    const { registerProvider: register } = await import('../../packages/server/src/core/providers.js');
    register('IAIRecommendationProvider', {
      area: 'SRC',
      feature: 'PRD-SRC-001',
      systemName: `AIRecommendation.Test-${m}`,
      name: 'an AI provider that answers',
      fn: async ({ keywords }) => {
        calls.push(`ai:${keywords}`);
        // the AI provider understands this product only
        const asked = String(keywords).toLowerCase();
        return { productIds: asked.includes('both providers') ? [Number(product.id)] : [] };
      },
    });
    register('ISearchProvider', {
      area: 'SRC',
      feature: 'PRD-SRC-014',
      systemName: `Search.Second-${m}`,
      name: 'the SRC provider',
      fn: async ({ keywords }) => { calls.push(`src:${keywords}`); return { productIds: [Number(product.id)] }; },
    });
    const both = {
      'artificialintelligencesettings.activeairecommendationprovidersystemname': `AIRecommendation.Test-${m}`,
      'catalogsettings.activesearchprovidersystemname': `Search.Second-${m}`,
      'artificialintelligencesettings.usestandardsearchwhennoresults': true,
      'catalogsettings.usestandardsearchwhennoresults': true,
    };
    const answered = await withSettingsAsync(both, () => searchAsync({
      q: `Both providers ${m}`, pageSize: 50,
    }));
    assert.equal(answered.path, SEARCH_PATH.Ai, 'the AI provider answers first');
    assert.equal(calls.filter((c) => c.startsWith('src:')).length, 0,
      'and the SRC provider is not asked at all');
    // when the AI provider finds nothing, the SRC provider and its rules are used
    calls.length = 0;
    const empty = await withSettingsAsync(both, () => searchAsync({
      q: `nothing like this ${m}`, pageSize: 50,
    }));
    assert.ok(calls.some((c) => c.startsWith('ai:')));
    assert.ok(calls.some((c) => c.startsWith('src:')), 'the SRC provider answers second');
    assert.equal(empty.path, SEARCH_PATH.Provider);
  });

  test('AC-SRC-014-01-09', async () => {
    const m = mark();
    const product = await onSaleAsync(`Empty provider ${m}`);
    const { registerProvider: register } = await import('../../packages/server/src/core/providers.js');
    register('ISearchProvider', {
      area: 'SRC',
      feature: 'PRD-SRC-014',
      systemName: `Search.Empty-${m}`,
      name: 'a provider that finds nothing',
      fn: async () => ({ productIds: [] }),
    });
    const on = await withSettingsAsync({
      'catalogsettings.activesearchprovidersystemname': `Search.Empty-${m}`,
      'artificialintelligencesettings.activeairecommendationprovidersystemname': '',
      'catalogsettings.usestandardsearchwhennoresults': true,
    }, () => searchAsync({ q: `Empty provider ${m}`, pageSize: 50 }));
    assert.equal(on.path, SEARCH_PATH.Native,
      'an empty provider result falls back to the native search, not only an exception');
    assert.ok(ids(on).includes(Number(product.id)), 'and the keywords are applied');
    const off = await withSettingsAsync({
      'catalogsettings.activesearchprovidersystemname': `Search.Empty-${m}`,
      'artificialintelligencesettings.activeairecommendationprovidersystemname': '',
      'catalogsettings.usestandardsearchwhennoresults': false,
    }, () => searchAsync({ q: `Empty provider ${m}`, pageSize: 50 }));
    assert.equal(off.items.length, 0);
  });
});

/* ================================================================= PRD-SRC-016 === */

describe('PRD-SRC-016 taxonomy governance', () => {
  before(async () => {
    // the catalogue role proposes and the administrators decide (SRC chapter section 4)
    for (const [permission, role] of [
      ['Search.Core.Taxonomy.Propose', 'Catalogue'],
      ['Search.Core.Taxonomy.Approve', 'Administrators'],
      ['Catalog.CategoriesCreateEditDelete', 'Administrators'],
    ]) {
      // eslint-disable-next-line no-await-in-loop
      try { await grantAsync(permission, role); } catch { /* already granted */ }
    }
  });

  test('AC-SRC-016-01-01', async () => {
    const m = mark();
    const denied = await proposeCategoryAsync({
      kind: PROPOSAL_KIND.Create, name: `Proposed ${m}`, reason: 'we sell these now', customer: await buyerAsync(),
    });
    assert.equal(denied.denied, true);
    assert.equal(denied.permission, 'Search.Core.Taxonomy.Propose');
    const proposed = await proposeCategoryAsync({
      kind: PROPOSAL_KIND.Create,
      name: `Proposed ${m}`,
      reason: 'we sell these now',
      customer: await catalogueAsync(),
    });
    assert.equal(proposed.ok, true, JSON.stringify(proposed));
    assert.equal(proposed.state, PROPOSAL_STATE.Submitted);
    assert.equal(proposed.visibleInStorefront, false);
    assert.equal(proposed.label, SRC_016_LABEL);
    const inTree = await repository('Category').getOneAsync((c) => c.name === `Proposed ${m}`);
    assert.equal(inTree, null, 'nothing is in the tree yet');
    // a proposal with no reason is refused
    const noReason = await proposeCategoryAsync({
      kind: PROPOSAL_KIND.Create, name: `No reason ${m}`, reason: '', customer: await catalogueAsync(),
    });
    assert.equal(noReason.ok, false);
    assert.equal(noReason.nothingCreated, true);
  });

  test('AC-SRC-016-02-01', async () => {
    const m = mark();
    const proposer = await catalogueAsync();
    const proposed = await proposeCategoryAsync({
      kind: PROPOSAL_KIND.Create, name: `Approved ${m}`, reason: 'a new line', customer: proposer,
    });
    // the proposer may not approve their own proposal
    const own = await decideProposalAsync({
      proposalId: proposed.proposal.id, decision: 'approve', customer: proposer,
    });
    assert.equal(own.ok, false);
    assert.equal(own.messageKey, 'Src.CannotApproveOwn');
    assert.equal(own.message, 'You cannot approve a proposal you submitted.');
    assert.equal(own.nothingChanged, true);
    const approved = await decideProposalAsync({
      proposalId: proposed.proposal.id, decision: 'approve', customer: await adminAsync(),
    });
    assert.equal(approved.ok, true, JSON.stringify(approved));
    assert.equal(approved.state, PROPOSAL_STATE.Approved);
    assert.equal(approved.treeChanged, true);
    assert.equal(approved.through, 'ICategoryService');
    const inTree = await repository('Category').getOneAsync((c) => c.name === `Approved ${m}`);
    assert.ok(inTree, 'the category is in the tree');
    assert.equal(inTree.published, true);
  });

  test('AC-SRC-016-02-02', async () => {
    const m = mark();
    const proposed = await proposeCategoryAsync({
      kind: PROPOSAL_KIND.Create, name: `Rejected ${m}`, reason: 'maybe', customer: await catalogueAsync(),
    });
    const noReason = await decideProposalAsync({
      proposalId: proposed.proposal.id, decision: 'reject', customer: await adminAsync(),
    });
    assert.equal(noReason.ok, false, 'a rejection carries its reason');
    const rejected = await decideProposalAsync({
      proposalId: proposed.proposal.id,
      decision: 'reject',
      reason: 'we already have one of these',
      customer: await adminAsync(),
    });
    assert.equal(rejected.state, PROPOSAL_STATE.Rejected);
    assert.equal(rejected.treeChanged, false);
    assert.equal(await repository('Category').getOneAsync((c) => c.name === `Rejected ${m}`), null,
      'nothing changed in the tree');
  });

  test('AC-SRC-016-01-02', async () => {
    const m = mark();
    const category = await saveCategoryAsync({
      name: `Retiring ${m}`, published: true, customer: await adminAsync(),
    });
    const product = await onSaleAsync(`Orphan to be ${m}`, { categoryIds: [category.category.id] });
    const proposed = await proposeCategoryAsync({
      kind: PROPOSAL_KIND.Retire,
      categoryId: category.category.id,
      reason: 'we stopped selling these',
      customer: await catalogueAsync(),
    });
    assert.equal(proposed.ok, true, JSON.stringify(proposed));
    const approved = await decideProposalAsync({
      proposalId: proposed.proposal.id, decision: 'approve', customer: await adminAsync(),
    });
    assert.equal(approved.state, PROPOSAL_STATE.Approved);
    const row = await repository('Category').getByIdAsync(Number(category.category.id));
    assert.equal(row.published, false, 'the category is unpublished');
    assert.equal(row.retired, true, 'and marked retired, so nothing new is mapped to it');
    assert.ok(approved.needsAnotherCategory.some((p) => Number(p.id) === Number(product.id)),
      'and its products are listed as needing another category');
  });

  test('AC-SRC-016-01-03', async () => {
    const m = mark();
    const filter = providers('IC-SRC-02').find((f) => f.kind === 'action-filter');
    assert.ok(filter, 'the action filter is registered');
    const off = await withSettingsAsync({
      'srcsettings.taxonomyworkflowactive': false,
    }, () => filter.fn({ action: 'Create', storeId: 1 }));
    assert.equal(off.allowed, true, 'with the workflow off the native action is allowed');
    const refused = await withSettingsAsync({
      'srcsettings.taxonomyworkflowactive': true,
    }, () => filter.fn({ action: 'Create', storeId: 1 }));
    assert.equal(refused.allowed, false);
    assert.equal(refused.messageKey, 'Src.UseTaxonomyWorkflow');
    assert.equal(refused.message,
      'Categories are changed through a category proposal. Your changes were not saved.');
    assert.equal(refused.rule, 'BR-SRC-060');
    for (const action of ['Edit', 'Delete', 'DeleteSelected', 'ImportFromXlsx']) {
      // eslint-disable-next-line no-await-in-loop
      const answer = await withSettingsAsync({
        'srcsettings.taxonomyworkflowactive': true,
      }, () => filter.fn({ action, storeId: 1 }));
      assert.equal(answer.allowed, false, `${action} is refused too`);
    }
    // the governance service itself is not refused
    const viaGovernance = await withSettingsAsync({
      'srcsettings.taxonomyworkflowactive': true,
    }, () => filter.fn({ action: 'Create', viaGovernance: true, storeId: 1 }));
    assert.equal(viaGovernance.allowed, true);
    assert.ok(m);
  });

  test('AC-SRC-016-02-03', async () => {
    const m = mark();
    const proposer = await catalogueAsync();
    const proposed = await proposeCategoryAsync({
      kind: PROPOSAL_KIND.Create, name: `Audited ${m}`, reason: 'for the record', customer: proposer,
    });
    const withdrawn = await withdrawProposalAsync({
      proposalId: proposed.proposal.id, customer: proposer,
    });
    assert.equal(withdrawn.state, PROPOSAL_STATE.Withdrawn);
    const trail = await auditTrailAsync({
      entity: 'TaxonomyProposal', entityId: proposed.proposal.id,
    });
    const entries = trail.filter((e) => e.event === 'AUD-SRC-002');
    assert.ok(entries.length >= 2, 'both steps are audited');
    assert.equal(entries[0].actor, proposer.email, 'with the user');
    assert.ok(entries[0].at ?? entries[0].createdOnUtc, 'and the time');
    assert.deepEqual(entries[0].before, { status: PROPOSAL_STATE.Submitted }, 'the old value');
    assert.deepEqual(entries[0].after, { status: PROPOSAL_STATE.Withdrawn }, 'and the new one');
    const listed = await proposalsAsync({ status: PROPOSAL_STATE.Withdrawn });
    assert.ok(listed.some((p) => Number(p.id) === Number(proposed.proposal.id)));
  });
});

/* ================================================================= PRD-SRC-017 === */

describe('PRD-SRC-017 seller badges and featured sellers', () => {
  test('AC-SRC-017-01-01', async () => {
    const m = mark();
    const marketing = await marketingAsync();
    const vendors = await repository('Vendor').getAllAsync((v) => v.active !== false);
    const vendor = vendors[0];
    const denied = await saveBadgeTypeAsync({ name: `Verified ${m}`, customer: await buyerAsync() });
    assert.equal(denied.denied, true);
    assert.equal(denied.permission, 'Search.Core.Badges.CreateEditDelete');
    const type = await saveBadgeTypeAsync({
      name: `Verified ${m}`, icon: 'shield', customer: marketing,
    });
    assert.equal(type.ok, true, JSON.stringify(type));
    const assigned = await assignBadgeAsync({
      badgeTypeId: type.badgeType.id, vendorId: vendor.id, customer: marketing,
    });
    assert.equal(assigned.ok, true, JSON.stringify(assigned));
    assert.deepEqual(assigned.widgetZones,
      ['productbox_addinfo_before', 'productbox_addinfo_middle']);
    const onSeller = await badgesOfSellerAsync({ vendorId: vendor.id });
    assert.ok(onSeller.badges.some((b) => b.name === `Verified ${m}`),
      'the badge is on the seller page');
    // and on the card and page of a product of that seller
    const product = await onSaleAsync(`Badged product ${m}`, { vendorId: vendor.id });
    const onProduct = await badgesOfProductAsync({ productId: product.id });
    assert.ok(onProduct.badges.some((b) => b.name === `Verified ${m}`));
  });

  test('AC-SRC-017-01-02', async () => {
    const m = mark();
    const marketing = await marketingAsync();
    const vendors = await repository('Vendor').getAllAsync((v) => v.active !== false);
    const vendor = vendors[0];
    const type = await saveBadgeTypeAsync({ name: `Seasonal ${m}`, customer: marketing });
    await assignBadgeAsync({
      badgeTypeId: type.badgeType.id,
      vendorId: vendor.id,
      startUtc: new Date(Date.now() - 2 * 86400000).toISOString(),
      endUtc: new Date(Date.now() - 86400000).toISOString(),
      customer: marketing,
    });
    const showing = await badgesOfSellerAsync({ vendorId: vendor.id });
    assert.equal(showing.badges.some((b) => b.name === `Seasonal ${m}`), false,
      'a badge whose end date has passed is not shown');
    // inside its window it is
    const current = await saveBadgeTypeAsync({ name: `Current ${m}`, customer: marketing });
    await assignBadgeAsync({
      badgeTypeId: current.badgeType.id,
      vendorId: vendor.id,
      startUtc: new Date(Date.now() - 86400000).toISOString(),
      endUtc: new Date(Date.now() + 86400000).toISOString(),
      customer: marketing,
    });
    const now_ = await badgesOfSellerAsync({ vendorId: vendor.id });
    assert.ok(now_.badges.some((b) => b.name === `Current ${m}`));
  });

  test('AC-SRC-017-01-03', async () => {
    const m = mark();
    const marketing = await marketingAsync();
    const vendor = await repository('Vendor').insertAsync({
      name: `Paused seller ${m}`, email: `paused-${m}@example.com`, active: true,
    });
    const type = await saveBadgeTypeAsync({ name: `Top rated ${m}`, customer: marketing });
    await assignBadgeAsync({
      badgeTypeId: type.badgeType.id, vendorId: vendor.id, customer: marketing,
    });
    await featureSellerAsync({
      vendorId: vendor.id,
      startUtc: new Date(Date.now() - 86400000).toISOString(),
      endUtc: new Date(Date.now() + 86400000).toISOString(),
      customer: marketing,
    });
    const active = await badgesOfSellerAsync({ vendorId: vendor.id });
    assert.ok(active.badges.length >= 1, 'while the seller is active the badge shows');
    const featured = await featuredSellersAsync({});
    assert.ok(featured.showing.some((f) => Number(f.vendorId) === Number(vendor.id)));
    // the seller is deactivated
    await repository('Vendor').updateAsync({
      ...await repository('Vendor').getByIdAsync(Number(vendor.id)), active: false,
    });
    const off = await badgesOfSellerAsync({ vendorId: vendor.id });
    assert.equal(off.shown, false);
    assert.deepEqual(off.badges, []);
    assert.match(off.reason, /not active/);
    const afterwards = await featuredSellersAsync({});
    assert.equal(afterwards.showing.some((f) => Number(f.vendorId) === Number(vendor.id)), false,
      'and the featured placement is gone too');
  });

  test('AC-SRC-017-02-01', async () => {
    const m = mark();
    const marketing = await marketingAsync();
    const vendor = await repository('Vendor').insertAsync({
      name: `Featured seller ${m}`, email: `featured-${m}@example.com`, active: true,
    });
    const denied = await featureSellerAsync({ vendorId: vendor.id, customer: await buyerAsync() });
    assert.equal(denied.denied, true);
    assert.equal(denied.permission, 'Search.Core.Merchandising.CreateEditDelete');
    const inWindowNow = await featureSellerAsync({
      vendorId: vendor.id,
      startUtc: new Date(Date.now() - 86400000).toISOString(),
      endUtc: new Date(Date.now() + 86400000).toISOString(),
      customer: marketing,
    });
    assert.equal(inWindowNow.ok, true, JSON.stringify(inWindowNow));
    const later = await repository('Vendor').insertAsync({
      name: `Later seller ${m}`, email: `later-${m}@example.com`, active: true,
    });
    await featureSellerAsync({
      vendorId: later.id,
      startUtc: new Date(Date.now() + 7 * 86400000).toISOString(),
      endUtc: new Date(Date.now() + 14 * 86400000).toISOString(),
      customer: marketing,
    });
    const answer = await featuredSellersAsync({});
    assert.ok(answer.showing.some((f) => Number(f.vendorId) === Number(vendor.id)),
      'the seller inside its window is in the block');
    assert.ok(answer.waiting.some((f) => Number(f.vendorId) === Number(later.id)),
      'the one whose window has not started is not');
    assert.equal(answer.showing.some((f) => Number(f.vendorId) === Number(later.id)), false);
    assert.equal(answer.rule, 'BR-SRC-070');
    // and after its window it is gone
    const afterwards = await featuredSellersAsync({ at: new Date(Date.now() + 30 * 86400000) });
    assert.equal(afterwards.showing.some((f) => Number(f.vendorId) === Number(vendor.id)), false);
  });
});
