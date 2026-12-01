// PRD-MKT batch D: SEO PRD-MKT-009 (8 ACs), customer segmentation attributes PRD-MKT-011 (5)
// and affiliates and referrals PRD-MKT-013 (6). One test per AC, named by AC ID.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import {
  getSettingAsync, saveSettingAsync, deleteSettingAsync,
} from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { deliveriesAsync } from '../../packages/server/src/core/messages.js';
import { consumerRegister, publishAsync } from '../../packages/server/src/core/events.js';
import {
  saveTopicAsync, pageHeadAsync, generateMetaTextAsync, sitemapAsync, canonicalAsync,
  languageUrlAsync,
} from '../../packages/server/src/plugins/product-mkt/services/content.js';
import {
  captureProfileAsync, saveCustomerAttributeAsync, setCustomerAttributeAsync,
  saveVendorAttributeAsync, setVendorAttributeAsync, saveSegmentRuleAsync, segmentRulesAsync,
  runSegmentTaskAsync, segmentMembersAsync, saveAffiliateAsync, affiliatesAsync,
  arriveFromAffiliateAsync, affiliateOrdersAsync, notifyAffiliateAsync, referralCodeAsync,
  recordReferralAsync, qualifyReferralAsync, referralsAsync, myReferralsAsync,
  saveCommissionRuleAsync, accrueCommissionAsync, runCommissionHoldTaskAsync,
  reverseCommissionAsync, payCommissionAsync, commissionsAsync, referralReportAsync,
  segmentLockKey, REFERRAL_STATE, COMMISSION_STATE,
} from '../../packages/server/src/plugins/product-mkt/services/segments.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const mark = () => `${Date.now().toString().slice(-6)}${(n += 1)}`;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const marketingAsync = () => byEmail('marketing@example.com');
const financeAsync = () => byEmail('finance@example.com');
const contentAsync = () => byEmail('content@example.com');
const catalogueAsync = () => byEmail('catalogue@example.com');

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

async function productAsync(m, extra = {}) {
  const product = await repository('Product').insertAsync({
    name: `An SEO product ${m}`,
    sku: `SEO-${m}`,
    published: true,
    price: 100,
    shortDescription: `A short description of the SEO product ${m}`,
    metaTitle: null,
    metaDescription: null,
    metaKeywords: `seo, ${m}`,
    pictures: [`/images/seo-${m}.png`],
    createdOnUtc: new Date().toISOString(),
    ...extra,
  });
  await repository('UrlRecord').insertAsync({
    entityName: 'Product', entityId: product.id, slug: `an-seo-product-${m}`, isActive: true, languageId: 0, createdOnUtc: new Date().toISOString(),
  });
  return product;
}

/* ====================================== PRD-MKT-009 SEO =============================== */

describe('PRD-MKT-009 SEO', () => {
  test('AC-MKT-009-01-01', async () => {
    const m = mark();
    const product = await productAsync(m, { metaTitle: `Buy the thing ${m}`, metaDescription: `Why to buy it ${m}` });
    const head = await withSettingsAsync(
      { 'seosettings.pagetitleseparator': ' | ', 'storeinformationsettings.storename': 'The Shop' },
      async () => pageHeadAsync({ entityName: 'Product', entityId: product.id, storeId: 1 }),
    );
    assert.equal(head.ok, true, JSON.stringify(head).slice(0, 300));
    assert.equal(head.url, `/an-seo-product-${m}`, 'the URL uses the name');
    assert.equal(head.usesTheName, true);
    assert.equal(head.head.title, `Buy the thing ${m} | The Shop`, 'the meta title with the separator');
    assert.equal(head.head.description, `Why to buy it ${m}`, 'and the description');
    assert.equal(head.head.keywords, `seo, ${m}`);

    const topic = await saveTopicAsync({
      systemName: `SeoTopic${m}`,
      title: `A page ${m}`,
      body: 'x',
      seName: `a-seo-page-${m}`,
      published: true,
      metaTitle: `Page title ${m}`,
      metaDescription: `Page description ${m}`,
      customer: await contentAsync(),
    });
    const topicHead = await withSettingsAsync(
      { 'seosettings.pagetitleseparator': ' | ', 'storeinformationsettings.storename': 'The Shop' },
      async () => pageHeadAsync({ entityName: 'Topic', entityId: topic.topic.id, storeId: 1 }),
    );
    assert.equal(topicHead.url, `/a-seo-page-${m}`, 'a topic carries one too');
    assert.match(topicHead.head.title, new RegExp(`Page title ${m}`));
  });

  test('AC-MKT-009-01-02', async () => {
    const m = mark();
    const product = await productAsync(m);
    const generated = await withSettingsAsync(
      { 'seosettings.generateproductmetadescription': true },
      async () => pageHeadAsync({ entityName: 'Product', entityId: product.id, storeId: 1 }),
    );
    assert.equal(generated.metaDescriptionGenerated, true, 'a description is generated');
    assert.match(generated.head.description, /A short description of the SEO product/, 'from the short description');
    const off = await withSettingsAsync(
      { 'seosettings.generateproductmetadescription': false },
      async () => pageHeadAsync({ entityName: 'Product', entityId: product.id, storeId: 1 }),
    );
    assert.equal(off.metaDescriptionGenerated, false);
    assert.equal(off.head.description, null, 'with the setting off there is none');
  });

  test('AC-MKT-009-01-03', async () => {
    const m = mark();
    const product = await productAsync(m);
    const off = await generateMetaTextAsync({
      entityName: 'Product', entityId: product.id, field: 'metaTitle', customer: await adminAsync(),
    });
    assert.equal(off.ok, false, 'generating is off unless the client switches it on');

    const generated = await withSettingsAsync(
      {
        'artificialintelligencesettings.enabled': true,
        'artificialintelligencesettings.allowmetatitlegeneration': true,
      },
      async () => generateMetaTextAsync({
        entityName: 'Product', entityId: product.id, field: 'metaTitle', customer: await adminAsync(),
      }),
    );
    assert.equal(generated.ok, true, JSON.stringify(generated).slice(0, 300));
    assert.ok(generated.generated, 'the text is generated');
    assert.equal(generated.forReview, true, 'for review');
    assert.equal(generated.saved, false, 'and saved only when staff save');
    const unchanged = await repository('Product').getByIdAsync(product.id);
    assert.equal(unchanged.metaTitle, null);
  });

  test('AC-MKT-009-02-01', async () => {
    const m = mark();
    const product = await productAsync(m);
    const off = await withSettingsAsync(
      { 'sitemapxmlsettings.sitemapxmlenabled': false },
      async () => sitemapAsync({ storeId: 1 }),
    );
    assert.equal(off.served, false, 'the sitemap is served only when it is switched on');

    const served = await withSettingsAsync(
      {
        'sitemapxmlsettings.sitemapxmlenabled': true,
        'sitemapxmlsettings.includedentitytypes': ['Product'],
        'robotstxtsettings.additionsrules': 'User-agent: *\nDisallow: /admin',
      },
      async () => sitemapAsync({ storeId: 1 }),
    );
    assert.equal(served.ok, true, JSON.stringify(served).slice(0, 300));
    assert.ok(
      served.urls.some((u) => u.loc === `/an-seo-product-${m}`),
      'it lists the URLs of the included types',
    );
    assert.deepEqual(served.includedEntityTypes, ['Product']);
    assert.match(served.robotsTxt, /Disallow: \/admin/, 'and robots.txt is served from its settings');
    assert.ok(product.id);
  });

  test('AC-MKT-009-02-02', async () => {
    const withoutWww = await withSettingsAsync(
      { 'seosettings.canonicalurlsenabled': true, 'seosettings.wwwrequirement': 'WithWww' },
      async () => canonicalAsync({ requestHost: 'shop.example', path: '/a-page', storeId: 1 }),
    );
    assert.equal(withoutWww.canonicalTagPresent, true, 'the canonical link tag is present');
    assert.equal(withoutWww.redirectTo, 'https://www.shop.example/a-page', 'and the request is redirected');
    const withWww = await withSettingsAsync(
      { 'seosettings.canonicalurlsenabled': true, 'seosettings.wwwrequirement': 'WithoutWww' },
      async () => canonicalAsync({ requestHost: 'www.shop.example', path: '/a-page', storeId: 1 }),
    );
    assert.equal(withWww.redirectTo, 'https://shop.example/a-page', 'in the required host form');
    const notStated = await withSettingsAsync(
      { 'seosettings.canonicalurlsenabled': true, 'seosettings.wwwrequirement': undefined },
      async () => canonicalAsync({ requestHost: 'shop.example', path: '/a-page', storeId: 1 }),
    );
    assert.deepEqual(notStated.notStatedInSource, ['seosettings.wwwrequirement']);
  });

  test('AC-MKT-009-02-03', async () => {
    const m = mark();
    const product = await productAsync(m);
    const on = await withSettingsAsync(
      { 'seosettings.microdataenabled': true },
      async () => pageHeadAsync({ entityName: 'Product', entityId: product.id, storeId: 1 }),
    );
    assert.ok(on.head.microdata, 'structured product data is included');
    assert.equal(on.head.microdata['@type'], 'Product');
    assert.equal(Number(on.head.microdata.offers.price), 100);
    const off = await withSettingsAsync(
      { 'seosettings.microdataenabled': false },
      async () => pageHeadAsync({ entityName: 'Product', entityId: product.id, storeId: 1 }),
    );
    assert.equal(off.head.microdata, null);
  });

  test('AC-MKT-009-02-04', async () => {
    const on = await withSettingsAsync(
      { 'localizationsettings.seofriendlyurlsforlanguagesenabled': true },
      async () => languageUrlAsync({ path: '/a-page', languageCode: 'sw', storeId: 1 }),
    );
    assert.equal(on.enabled, true);
    assert.equal(on.url, '/sw/a-page', 'the URL carries the language code');
    assert.equal(on.indexable, true, 'and each language version is indexable');
    assert.ok(on.languages.length >= 1);
    const off = await withSettingsAsync(
      { 'localizationsettings.seofriendlyurlsforlanguagesenabled': false },
      async () => languageUrlAsync({ path: '/a-page', languageCode: 'sw', storeId: 1 }),
    );
    assert.equal(off.url, '/a-page');
  });

  test('AC-MKT-009-03-01', async () => {
    const m = mark();
    const product = await productAsync(m, { metaTitle: `Share me ${m}`, metaDescription: `Shared ${m}` });
    const shared = await withSettingsAsync(
      { 'seosettings.opengraphmetatags': true, 'seosettings.twittermetatags': true },
      async () => pageHeadAsync({ entityName: 'Product', entityId: product.id, storeId: 1 }),
    );
    assert.ok(shared.head.openGraph, 'Open Graph tags are present');
    assert.equal(shared.head.openGraph.title, `Share me ${m}`, 'with the title');
    assert.equal(shared.head.openGraph.description, `Shared ${m}`, 'the description');
    assert.equal(shared.head.openGraph.image, `/images/seo-${m}.png`, 'and the picture');
    assert.ok(shared.head.twitter, 'and the Twitter tags too');
    const off = await withSettingsAsync(
      { 'seosettings.opengraphmetatags': false, 'seosettings.twittermetatags': false },
      async () => pageHeadAsync({ entityName: 'Product', entityId: product.id, storeId: 1 }),
    );
    assert.equal(off.head.openGraph, null);
    assert.equal(off.head.twitter, null);
  });
});

/* ============================= PRD-MKT-011 segmentation attributes ==================== */

describe('PRD-MKT-011 customer segmentation attributes', () => {
  const shopperAsync = async (m, extra = {}) => repository('Customer').insertAsync({
    email: `segment-${m}@example.com`,
    roles: ['Registered'],
    active: true,
    deleted: false,
    createdOnUtc: new Date().toISOString(),
    ...extra,
  });

  test('AC-MKT-011-01-01', async () => {
    const m = mark();
    const shopper = await shopperAsync(m);
    const captured = await withSettingsAsync(
      { 'customersettings.genderenabled': true, 'customersettings.dateofbirthenabled': true },
      async () => captureProfileAsync({
        customerId: shopper.id, gender: 'F', dateOfBirth: '1990-05-04T00:00:00.000Z',
      }),
    );
    assert.equal(captured.ok, true, JSON.stringify(captured).slice(0, 300));
    assert.equal(captured.gender, 'F', 'gender is captured');
    assert.ok(captured.dateOfBirth, 'and the date of birth');
    assert.equal(captured.ageDerived, true, 'the age is derived from it');
    assert.ok(captured.age >= 30);
    const off = await withSettingsAsync(
      { 'customersettings.genderenabled': false, 'customersettings.dateofbirthenabled': false },
      async () => captureProfileAsync({
        customerId: shopper.id, gender: 'M', dateOfBirth: '1980-01-01T00:00:00.000Z',
      }),
    );
    assert.equal(off.captured.length, 0, 'with the settings off nothing is captured');
    assert.equal(off.ignored.length, 2);
  });

  test('AC-MKT-011-01-02', async () => {
    const m = mark();
    const attribute = await saveCustomerAttributeAsync({
      name: `location type ${m}`,
      controlType: 'DropdownList',
      values: ['rural', 'urban'],
      customer: await adminAsync(),
    });
    assert.equal(attribute.ok, true, JSON.stringify(attribute).slice(0, 200));
    assert.equal(attribute.native, 'CustomerAttribute');
    const shopper = await shopperAsync(m);
    const set = await setCustomerAttributeAsync({
      customerId: shopper.id, name: `location type ${m}`, value: 'rural',
    });
    assert.equal(set.ok, true, JSON.stringify(set).slice(0, 200));
    assert.equal(set.storedWithTheCustomer, true, 'the value is stored with the customer');
    assert.equal(set.customerAttributes[`location type ${m}`], 'rural');
    const refused = await setCustomerAttributeAsync({
      customerId: shopper.id, name: `location type ${m}`, value: 'suburban',
    });
    assert.equal(refused.ok, false, 'only a value of the drop-down is accepted');
  });

  test('AC-MKT-011-01-03', async () => {
    const m = mark();
    const attribute = await saveVendorAttributeAsync({
      name: `seller size ${m}`, values: ['SME', 'large'], customer: await adminAsync(),
    });
    assert.equal(attribute.ok, true, JSON.stringify(attribute).slice(0, 200));
    assert.equal(attribute.native, 'VendorAttribute');
    const vendor = await repository('Vendor').insertAsync({
      name: `A seller ${m}`, active: true, createdOnUtc: new Date().toISOString(),
    });
    const set = await setVendorAttributeAsync({
      vendorId: vendor.id, name: `seller size ${m}`, value: 'SME',
    });
    assert.equal(set.ok, true, JSON.stringify(set).slice(0, 200));
    assert.equal(set.storedWithTheVendor, true, 'the value is stored with the vendor');
    assert.equal(set.vendorAttributes[`seller size ${m}`], 'SME');
  });

  test('AC-MKT-011-02-01', async () => {
    const m = mark();
    await saveCustomerAttributeAsync({
      name: `location type ${m}`, values: ['rural', 'urban'], customer: await adminAsync(),
    });
    await saveCustomerAttributeAsync({
      name: `buyer type ${m}`, values: ['farmer', 'trader'], customer: await adminAsync(),
    });
    const matching = await shopperAsync(m);
    const notMatching = await shopperAsync(`${m}b`);
    await setCustomerAttributeAsync({ customerId: matching.id, name: `location type ${m}`, value: 'rural' });
    await setCustomerAttributeAsync({ customerId: matching.id, name: `buyer type ${m}`, value: 'farmer' });
    await setCustomerAttributeAsync({ customerId: notMatching.id, name: `location type ${m}`, value: 'urban' });

    const rule = await saveSegmentRuleAsync({
      name: `Rural farmers ${m}`,
      conditions: { [`location type ${m}`]: 'rural', [`buyer type ${m}`]: 'farmer' },
      targetRoleSystemName: `SegmentRuralFarmers${m}`,
      customer: await marketingAsync(),
    });
    assert.equal(rule.ok, true, JSON.stringify(rule).slice(0, 300));
    assert.equal(rule.roleSystemManaged, true, 'the target role is system-managed');
    assert.equal(rule.audit, 'AUD-MKT-005');

    const run = await runSegmentTaskAsync({ ruleId: rule.rule.id, storeId: 1 });
    const mine = run.runs[0];
    assert.equal(mine.ok, true, JSON.stringify(mine).slice(0, 300));
    assert.ok(mine.added.includes(matching.email), 'a matching customer is put in the role');
    assert.equal(mine.added.includes(notMatching.email), false);
    assert.equal(mine.lockKey, segmentLockKey(rule.rule.id), 'under the segment lock key');

    // a customer that no longer matches is removed, and a manual change is overwritten
    await setCustomerAttributeAsync({ customerId: matching.id, name: `buyer type ${m}`, value: 'trader' });
    await repository('Customer').updateAsync({
      ...await repository('Customer').getByIdAsync(notMatching.id),
      roles: ['Registered', `SegmentRuralFarmers${m}`],
    });
    const second = await runSegmentTaskAsync({ ruleId: rule.rule.id, storeId: 1 });
    assert.ok(second.runs[0].removed.includes(matching.email), 'one no longer matching is removed');
    assert.ok(
      second.runs[0].removed.includes(notMatching.email),
      'and a manual change is overwritten (BR-MKT-009)',
    );
    assert.equal(second.rule, 'BR-MKT-009');
    const trail = await auditTrailAsync({ event: 'AUD-MKT-005' });
    assert.ok(trail.length >= 1);
  });

  test('AC-MKT-011-02-02', async () => {
    const m = mark();
    await saveCustomerAttributeAsync({
      name: `location type ${m}`, values: ['rural', 'urban'], customer: await adminAsync(),
    });
    const member = await shopperAsync(m);
    await setCustomerAttributeAsync({ customerId: member.id, name: `location type ${m}`, value: 'rural' });
    const rule = await saveSegmentRuleAsync({
      name: `Rural ${m}`,
      conditions: { [`location type ${m}`]: 'rural' },
      targetRoleSystemName: `SegmentRural${m}`,
      customer: await marketingAsync(),
    });
    await runSegmentTaskAsync({ ruleId: rule.rule.id, storeId: 1 });
    const members = await segmentMembersAsync({ targetRoleSystemName: `SegmentRural${m}` });
    assert.ok(members.members.includes(member.email), 'the segment role holds the matching customers');
    assert.ok(
      members.usableBy.some((u) => /Campaign.CustomerRoleId/.test(u)),
      'a campaign can target the role',
    );
    assert.ok(
      members.usableBy.some((u) => /DiscountRules.CustomerRoles/.test(u)),
      'and a discount requirement too',
    );
  });

  test('AC-MKT-PERM-12', async () => {
    const m = mark();
    const refused = await saveSegmentRuleAsync({
      name: `Denied ${m}`,
      conditions: { gender: 'F' },
      targetRoleSystemName: `SegmentDenied${m}`,
      customer: await catalogueAsync(),
    });
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Marketing.Core.Segments.CreateEditDelete');
    const listRefused = await segmentRulesAsync({ customer: await catalogueAsync() });
    assert.equal(listRefused.denied, true);
    const allowed = await saveSegmentRuleAsync({
      name: `Allowed ${m}`,
      conditions: { gender: 'F' },
      targetRoleSystemName: `SegmentAllowed${m}`,
      customer: await marketingAsync(),
    });
    assert.equal(allowed.ok, true, JSON.stringify(allowed).slice(0, 200));
  });
});

/* ============================ PRD-MKT-013 affiliates and referrals ==================== */

describe('PRD-MKT-013 affiliates and referrals', () => {
  const customerAsync = async (m, extra = {}) => repository('Customer').insertAsync({
    email: `ref-${m}@example.com`,
    roles: ['Registered'],
    active: true,
    deleted: false,
    createdOnUtc: new Date().toISOString(),
    ...extra,
  });

  const orderAsync = async (m, extra = {}) => repository('Order').insertAsync({
    orderNumber: `REF-${m}`,
    orderStatus: 'Complete',
    paymentStatus: 'Paid',
    total: 1000,
    subTotal: 1000,
    storeId: 1,
    createdOnUtc: new Date().toISOString(),
    ...extra,
  });

  test('AC-MKT-013-01-01', async () => {
    const m = mark();
    const affiliate = await saveAffiliateAsync({
      friendlyUrlName: `partner-${m}`,
      email: `affiliate-${m}@example.com`,
      active: true,
      customer: await marketingAsync(),
    });
    assert.equal(affiliate.ok, true, JSON.stringify(affiliate).slice(0, 200));
    const visitor = await customerAsync(m);
    const byName = await arriveFromAffiliateAsync({
      customerId: visitor.id, affiliate: `partner-${m}`,
    });
    assert.equal(byName.applied, true, JSON.stringify(byName).slice(0, 300));
    assert.equal(Number(byName.customerAffiliateId), Number(affiliate.affiliate.id), 'the visitor carries it');
    assert.deepEqual(byName.queryParameters, ['affiliate', 'affiliateid']);
    const byId = await arriveFromAffiliateAsync({
      customerId: visitor.id, affiliateId: affiliate.affiliate.id,
    });
    assert.equal(byId.applied, true, 'either query parameter works');

    const order = await orderAsync(m, {
      customerId: visitor.id, affiliateId: affiliate.affiliate.id,
    });
    const orders = await affiliateOrdersAsync({
      affiliateId: affiliate.affiliate.id, customer: await marketingAsync(),
    });
    assert.ok(
      orders.orders.some((o) => Number(o.id) === Number(order.id)),
      'the order appears in the affiliate order list',
    );
    const notified = await notifyAffiliateAsync({
      orderId: order.id, event: 'OrderPlaced.AffiliateNotification',
    });
    assert.equal(notified.sent, true, 'and the affiliate notification is sent');
    const notices = await deliveriesAsync({ event: 'OrderPlaced.AffiliateNotification' });
    assert.ok(notices.length >= 1);
    assert.ok((await affiliatesAsync({ customer: await marketingAsync() })).length >= 1);
  });

  test('AC-MKT-013-02-01', async () => {
    const m = mark();
    const referrer = await customerAsync(m);
    const referred = await customerAsync(`${m}b`);
    const code = await referralCodeAsync({ customerId: referrer.id });
    assert.ok(code.code, 'the referrer has a link');
    const off = await recordReferralAsync({ code: code.code, referredCustomerId: referred.id });
    assert.equal(off.ok, false, 'referrals must be switched on');

    const recorded = await withSettingsAsync(
      { 'mkt.referralsenabled': true },
      async () => recordReferralAsync({ code: code.code, referredCustomerId: referred.id }),
    );
    assert.equal(recorded.ok, true, JSON.stringify(recorded).slice(0, 300));
    assert.equal(recorded.state, REFERRAL_STATE.registered, 'SM-MKT-04 Registered');
    const consumers = consumerRegister().find((c) => c.eventName === 'CustomerRegisteredEvent');
    assert.ok(consumers.consumers.some((c) => c.feature === 'PRD-MKT-013'));
  });

  test('AC-MKT-013-02-02', async () => {
    const m = mark();
    const referrer = await customerAsync(m);
    const referred = await customerAsync(`${m}b`);
    const code = await referralCodeAsync({ customerId: referrer.id });
    await withSettingsAsync(
      { 'mkt.referralsenabled': true },
      async () => recordReferralAsync({ code: code.code, referredCustomerId: referred.id }),
    );
    const order = await orderAsync(m, { customerId: referred.id });
    const rewarded = await withSettingsAsync(
      { 'mkt.referralsenabled': true, 'mkt.referralpoints': 250 },
      async () => qualifyReferralAsync({ orderId: order.id, storeId: 1 }),
    );
    assert.equal(rewarded.ok, true, JSON.stringify(rewarded).slice(0, 300));
    assert.equal(rewarded.state, REFERRAL_STATE.rewarded, 'it becomes Qualified then Rewarded');
    assert.equal(rewarded.points, 250, 'and the referrer receives the configured points');
    assert.match(rewarded.through, /AddRewardPointsHistoryEntryAsync/);
    const history = await repository('RewardPointsHistory')
      .getAllAsync((h) => Number(h.customerId) === Number(referrer.id));
    assert.ok(history.some((h) => Number(h.points) === 250));
    const again = await withSettingsAsync(
      { 'mkt.referralsenabled': true, 'mkt.referralpoints': 250 },
      async () => qualifyReferralAsync({ orderId: order.id, storeId: 1 }),
    );
    assert.equal(again.alreadyDecided, true, 'the reward is given once (BR-MKT-010)');
    const notices = await deliveriesAsync({ event: 'Mkt.Core.ReferralRewarded' });
    assert.ok(notices.length >= 1, 'and the referrer is told');
  });

  test('AC-MKT-013-02-03', async () => {
    const m = mark();
    const referrer = await customerAsync(m, { phone: `+2659${m}` });
    const sameEmail = await customerAsync(`${m}b`, { email: `ref-${m}@example.com` });
    const code = await referralCodeAsync({ customerId: referrer.id });
    const voided = await withSettingsAsync(
      { 'mkt.referralsenabled': true },
      async () => recordReferralAsync({ code: code.code, referredCustomerId: sameEmail.id }),
    );
    assert.equal(voided.state, REFERRAL_STATE.void, 'the same e-mail voids the referral');
    assert.equal(voided.rule, 'BR-MKT-010');

    const samePhone = await customerAsync(`${m}c`, { phone: `+2659${m}` });
    const referrer2 = await customerAsync(`${m}d`, { phone: `+2659${m}` });
    const code2 = await referralCodeAsync({ customerId: referrer2.id });
    const voided2 = await withSettingsAsync(
      { 'mkt.referralsenabled': true },
      async () => recordReferralAsync({ code: code2.code, referredCustomerId: samePhone.id }),
    );
    assert.equal(voided2.state, REFERRAL_STATE.void, 'and so does the same phone');

    const order = await orderAsync(m, { customerId: sameEmail.id });
    const noReward = await withSettingsAsync(
      { 'mkt.referralsenabled': true, 'mkt.referralpoints': 250 },
      async () => qualifyReferralAsync({ orderId: order.id, storeId: 1 }),
    );
    assert.equal(noReward.rewarded, false, 'no points are awarded');
    assert.equal(noReward.state, REFERRAL_STATE.void);
  });

  test('AC-MKT-013-03-01', async () => {
    const m = mark();
    const affiliate = await saveAffiliateAsync({
      friendlyUrlName: `commission-${m}`, email: `comm-${m}@example.com`, customer: await marketingAsync(),
    });
    const rule = await saveCommissionRuleAsync({
      affiliateId: affiliate.affiliate.id, percentage: 10, holdDays: 30, customer: await marketingAsync(),
    });
    assert.equal(rule.ok, true, JSON.stringify(rule).slice(0, 200));
    const order = await orderAsync(m, { affiliateId: affiliate.affiliate.id, subTotal: 2000 });
    const accrued = await accrueCommissionAsync({ orderId: order.id, storeId: 1 });
    assert.equal(accrued.ok, true, JSON.stringify(accrued).slice(0, 300));
    assert.equal(accrued.state, COMMISSION_STATE.accrued, 'SM-MKT-05 Accrued');
    assert.equal(Number(accrued.commission.amount), 200, 'a percentage of the order subtotal');

    const waiting = await runCommissionHoldTaskAsync({ at: new Date(), storeId: 1 });
    assert.ok(
      waiting.waiting.some((w) => Number(w.id) === Number(accrued.commission.id)),
      'it waits for the hold period',
    );
    const payable = await runCommissionHoldTaskAsync({
      at: new Date(Date.now() + 31 * 86400000), storeId: 1,
    });
    assert.ok(payable.payable >= 1, 'then it becomes Payable');
    const row = await repository('AffiliateCommission').getByIdAsync(accrued.commission.id);
    assert.equal(row.status, COMMISSION_STATE.payable);

    // and a refunded order reverses it instead
    const second = await orderAsync(`${m}b`, { affiliateId: affiliate.affiliate.id, subTotal: 500 });
    const accrued2 = await accrueCommissionAsync({ orderId: second.id, storeId: 1 });
    await repository('Order').updateAsync({
      ...await repository('Order').getByIdAsync(second.id), paymentStatus: 'Refunded',
    });
    const reversed = await reverseCommissionAsync({ orderId: second.id, storeId: 1 });
    assert.equal(reversed.state, COMMISSION_STATE.reversed, 'Reversed when the order is refunded first');
    assert.ok(accrued2.ok);
  });

  test('AC-MKT-013-03-02', async () => {
    const m = mark();
    const affiliate = await saveAffiliateAsync({
      friendlyUrlName: `payable-${m}`, email: `pay-${m}@example.com`, customer: await marketingAsync(),
    });
    await saveCommissionRuleAsync({
      affiliateId: affiliate.affiliate.id, percentage: 5, holdDays: 0, customer: await marketingAsync(),
    });
    const order = await orderAsync(m, { affiliateId: affiliate.affiliate.id, subTotal: 1000 });
    const accrued = await accrueCommissionAsync({ orderId: order.id, storeId: 1 });
    await runCommissionHoldTaskAsync({ at: new Date(Date.now() + 1000), storeId: 1 });
    const offline = await payCommissionAsync({
      id: accrued.commission.id,
      paymentReference: `BANK-${m}`,
      customer: await marketingAsync(),
      storeId: 1,
    });
    assert.equal(offline.ok, true, JSON.stringify(offline).slice(0, 300));
    assert.equal(offline.state, COMMISSION_STATE.paid, 'it becomes Paid');
    assert.equal(offline.paymentReference, `BANK-${m}`, 'with the payment reference');
    const again = await payCommissionAsync({
      id: accrued.commission.id, paymentReference: 'x', customer: await marketingAsync(), storeId: 1,
    });
    assert.equal(again.ok, false, 'only a payable commission is paid');
    assert.equal(again.rule, 'SM-MKT-05');
    const report = await referralReportAsync({ customer: await financeAsync() });
    assert.equal(report.ok, true, 'and finance can read the report');
    assert.ok(report.affiliates.length >= 1);
    assert.ok(publishAsync);
  });

  test('AC-MKT-PERM-15', async () => {
    const refused = await referralsAsync({ customer: await catalogueAsync() });
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Marketing.Engagement.Referrals.View');
    for (const who of [await marketingAsync(), await financeAsync()]) {
      const allowed = await referralsAsync({ customer: who });
      assert.ok(Array.isArray(allowed), who.email);
    }
    const commissionsRefused = await commissionsAsync({ customer: await catalogueAsync() });
    assert.equal(commissionsRefused.denied, true);
  });

  test('AC-MKT-PERM-16', async () => {
    const m = mark();
    const refused = await saveCommissionRuleAsync({
      percentage: 10, holdDays: 30, customer: await catalogueAsync(),
    });
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Marketing.Engagement.Referrals.CreateEditDelete');
    const allowed = await saveCommissionRuleAsync({
      percentage: 10, holdDays: 30, customer: await marketingAsync(),
    });
    assert.equal(allowed.ok, true, JSON.stringify(allowed).slice(0, 200));
    const mine = await withSettingsAsync(
      { 'mkt.referralsenabled': true },
      async () => myReferralsAsync({ customer: await byEmail('buyer@example.com'), storeId: 1 }),
    );
    assert.equal(mine.shown, true, 'and the referral tab shows the link');
    assert.ok(mine.link.includes(mine.code));
    assert.ok(m);
  });

  test('AC-MKT-PERM-06', async () => {
    const m = mark();
    const refused = await saveAffiliateAsync({
      friendlyUrlName: `denied-${m}`, customer: await catalogueAsync(),
    });
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Promotions.AffiliatesCreateEditDelete');
    const listRefused = await affiliatesAsync({ customer: await catalogueAsync() });
    assert.equal(listRefused.denied, true);
    assert.equal(listRefused.permission, 'Promotions.AffiliatesView');
    const allowed = await saveAffiliateAsync({
      friendlyUrlName: `allowed-${m}`, customer: await marketingAsync(),
    });
    assert.equal(allowed.ok, true, JSON.stringify(allowed).slice(0, 200));
  });
});
