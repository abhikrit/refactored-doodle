// PRD-MKT batch C: on-site pop-ups PRD-MKT-006 (7 ACs), content management PRD-MKT-007 (10),
// content approval and policy versioning PRD-MKT-008 (11, held by WF-ENG) and marketing tags and
// social PRD-MKT-010 (7). One test per AC, named by AC ID.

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
import { providers } from '../../packages/server/src/core/providers.js';
import { publishedEvents } from '../../packages/server/src/core/events.js';
import {
  savePopupAsync, setPopupStateAsync, popupsAsync, runPopupScheduleTaskAsync, popupForPageAsync,
  closePopupAsync, popupSubscribeAsync, popupReportAsync, widgetConsentAsync,
  POPUP_STATE, PAGE_RULES, WIDGET_SYSTEM_NAME, WIDGET_ZONE,
} from '../../packages/server/src/plugins/product-mkt/services/popups.js';
import {
  saveTopicAsync, topicForStorefrontAsync, saveBlogPostAsync, blogAsync, saveNewsItemAsync,
  newsAsync, saveMenuAsync, menuAsync, savePollAsync, voteAsync, saveSlideAsync, deleteSlideAsync,
  sliderAsync, policyLinksAsync, helpPagesAsync, onboardingContentAsync, tagWidgetsAsync,
  customHeadTagsAsync, saveCustomHeadTagAsync, socialAsync, attributeOrderAsync,
  attributionsAsync, NATIVE_POLICY_TOPICS,
} from '../../packages/server/src/plugins/product-mkt/services/content.js';
import {
  submitRevisionAsync, decideRevisionAsync, revisionsAsync, approvalEnabledAsync,
  policyHistoryAsync, effectivePolicyVersionAsync, editPolicyVersionAsync, makeEffectiveAsync,
  runPolicyScheduleTaskAsync, REVISION_STATE, POLICY_STATE, LABEL,
} from '../../packages/server/src/plugins/product-mkt/services/revisions.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const mark = () => `${Date.now().toString().slice(-6)}${(n += 1)}`;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const marketingAsync = () => byEmail('marketing@example.com');
const contentAsync = () => byEmail('content@example.com');
const approverAsync = () => byEmail('content.approver@example.com');
const catalogueAsync = () => byEmail('catalogue@example.com');
const buyerAsync = () => byEmail('buyer@example.com');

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

/* ==================================== PRD-MKT-006 pop-ups ============================= */

describe('PRD-MKT-006 on-site pop-ups', () => {
  /** Only one pop-up can be the first match, so the others are switched off first. */
  const onlyThisOneAsync = async (id) => {
    const all = await popupsAsync({ storeId: 1 });
    for (const popup of all) {
      if (Number(popup.id) === Number(id) || popup.status !== POPUP_STATE.active) continue;
      // eslint-disable-next-line no-await-in-loop
      await setPopupStateAsync({
        id: popup.id, state: POPUP_STATE.inactive, customer: await marketingAsync(),
      });
    }
  };

  const activePopupAsync = async (m, extra = {}) => {
    const saved = await savePopupAsync({
      name: `A pop-up ${m}`,
      content: { 1: `<p>Offer ${m}</p>` },
      pageRules: ['home page', 'category pages'],
      customer: await marketingAsync(),
      ...extra,
    });
    assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 300));
    await setPopupStateAsync({
      id: saved.popup.id, state: POPUP_STATE.active, customer: await marketingAsync(),
    });
    await onlyThisOneAsync(saved.popup.id);
    return saved.popup;
  };

  test('AC-MKT-006-01-01', async () => {
    const m = mark();
    const from = new Date(Date.now() - 3600000).toISOString();
    const to = new Date(Date.now() + 3600000).toISOString();
    const popup = await activePopupAsync(m, { startsOnUtc: from, endsOnUtc: to });
    const onHome = await popupForPageAsync({
      page: 'home page', visitorId: `v-${m}`, languageId: 1, defaultLanguageId: 1,
    });
    assert.equal(onHome.shown, true, JSON.stringify(onHome).slice(0, 300));
    assert.equal(Number(onHome.popup.id), Number(popup.id));
    assert.equal(onHome.zone, WIDGET_ZONE, 'rendered in the widget zone');
    assert.equal(onHome.widget, WIDGET_SYSTEM_NAME);

    const onProduct = await popupForPageAsync({
      page: 'product pages', visitorId: `v2-${m}`, languageId: 1, defaultLanguageId: 1,
    });
    assert.equal(
      onProduct.shown === true && Number(onProduct.popup?.id) === Number(popup.id),
      false,
      'not on other pages',
    );
    const after = await popupForPageAsync({
      page: 'home page',
      visitorId: `v3-${m}`,
      languageId: 1,
      defaultLanguageId: 1,
      at: new Date(Date.now() + 10 * 86400000),
    });
    assert.equal(
      after.shown === true && Number(after.popup?.id) === Number(popup.id),
      false,
      'and not outside its schedule',
    );
    assert.ok(PAGE_RULES.includes('every page'));
  });

  test('AC-MKT-006-01-02', async () => {
    const m = mark();
    const popup = await activePopupAsync(m, { roleIds: ['Wholesale'] });
    const outside = await popupForPageAsync({
      page: 'home page',
      visitorId: `v-${m}`,
      customer: { id: 1, email: 'r@example.com', roles: ['Registered'] },
      languageId: 1,
      defaultLanguageId: 1,
    });
    assert.equal(
      outside.shown === true && Number(outside.popup?.id) === Number(popup.id),
      false,
      'a customer outside the role does not see it',
    );
    const inside = await popupForPageAsync({
      page: 'home page',
      visitorId: `v2-${m}`,
      customer: { id: 2, email: 'w@example.com', roles: ['Registered', 'Wholesale'] },
      languageId: 1,
      defaultLanguageId: 1,
    });
    assert.equal(inside.shown, true, JSON.stringify(inside).slice(0, 300));
    assert.equal(Number(inside.popup.id), Number(popup.id));
  });

  test('AC-MKT-006-01-03', async () => {
    const m = mark();
    const popup = await activePopupAsync(m, { frequencyDays: 7 });
    const first = await popupForPageAsync({
      page: 'home page', visitorId: `v-${m}`, languageId: 1, defaultLanguageId: 1,
    });
    assert.equal(Number(first.popup.id), Number(popup.id));
    const closed = await closePopupAsync({ popupId: popup.id, visitorId: `v-${m}` });
    assert.equal(closed.ok, true, JSON.stringify(closed).slice(0, 200));
    const again = await popupForPageAsync({
      page: 'home page', visitorId: `v-${m}`, languageId: 1, defaultLanguageId: 1,
    });
    assert.equal(
      again.shown === true && Number(again.popup?.id) === Number(popup.id),
      false,
      'it is not shown to that visitor again within the frequency',
    );
    const later = await popupForPageAsync({
      page: 'home page',
      visitorId: `v-${m}`,
      languageId: 1,
      defaultLanguageId: 1,
      at: new Date(Date.now() + 8 * 86400000),
    });
    assert.equal(Number(later.popup?.id), Number(popup.id), 'and shown again once N days have passed');
    const another = await popupForPageAsync({
      page: 'home page', visitorId: `other-${m}`, languageId: 1, defaultLanguageId: 1,
    });
    assert.ok(another.shown, 'the frequency is per visitor');
  });

  test('AC-MKT-006-01-04', async () => {
    const m = mark();
    const popup = await savePopupAsync({
      name: `One language ${m}`,
      content: { 1: `<p>Default language ${m}</p>` },
      pageRules: ['every page'],
      customer: await marketingAsync(),
    });
    await setPopupStateAsync({
      id: popup.popup.id, state: POPUP_STATE.active, customer: await marketingAsync(),
    });
    await onlyThisOneAsync(popup.popup.id);
    const other = await popupForPageAsync({
      page: 'home page', visitorId: `v-${m}`, languageId: 2, defaultLanguageId: 1,
    });
    assert.equal(other.shown, true, JSON.stringify(other).slice(0, 300));
    assert.equal(other.fellBackToDefaultLanguage, true, 'the default-language content is shown');
    assert.match(other.content, new RegExp(`Default language ${m}`));
  });

  test('AC-MKT-006-01-05', async () => {
    const m = mark();
    await activePopupAsync(m);
    const shown = await popupForPageAsync({
      page: 'home page', visitorId: `v-${m}`, languageId: 1, defaultLanguageId: 1,
    });
    assert.equal(shown.keyboard.closesOnEscape, true, 'it closes with the Escape key');
    assert.equal(shown.keyboard.closeButtonTabbable, true, 'and the close button is reachable by Tab');
  });

  test('AC-MKT-006-01-06', async () => {
    const m = mark();
    const popup = await activePopupAsync(m);
    const mapped = await withSettingsAsync(
      {
        'sec.widgetcategorymap': { [WIDGET_SYSTEM_NAME]: 'marketing' },
        'sec.cookieconsentrequired': true,
      },
      async () => widgetConsentAsync({ storeId: 1 }),
    );
    assert.equal(mapped.mapped, true, 'the widget is mapped to a cookie category');
    assert.equal(mapped.category, 'marketing');
    assert.match(mapped.gatedBy, /PRD-SEC-007 IWidgetPluginManager override/);

    const notAccepted = await withSettingsAsync(
      {
        'sec.widgetcategorymap': { [WIDGET_SYSTEM_NAME]: 'marketing' },
        'sec.cookieconsentrequired': true,
      },
      async () => popupForPageAsync({
        page: 'home page',
        visitorId: `v-${m}`,
        languageId: 1,
        defaultLanguageId: 1,
        cookieCategoriesAccepted: ['necessary'],
      }),
    );
    assert.equal(notAccepted.shown, false, 'the pop-up is not rendered');
    assert.equal(notAccepted.widgetLoaded, false, 'because the widget is not loaded');
    assert.equal(notAccepted.rule, 'BR-SEC-020');

    const accepted = await withSettingsAsync(
      {
        'sec.widgetcategorymap': { [WIDGET_SYSTEM_NAME]: 'marketing' },
        'sec.cookieconsentrequired': true,
      },
      async () => popupForPageAsync({
        page: 'home page',
        visitorId: `v2-${m}`,
        languageId: 1,
        defaultLanguageId: 1,
        cookieCategoriesAccepted: ['necessary', 'marketing'],
      }),
    );
    assert.equal(Number(accepted.popup?.id), Number(popup.id), 'and is rendered once accepted');
  });

  test('AC-MKT-006-02-01', async () => {
    const m = mark();
    const popup = await activePopupAsync(m, { hasNewsletterForm: true });
    // the visitor sees the pop-up first, which is how the form is reached
    const shown = await popupForPageAsync({
      page: 'home page', visitorId: `v-${m}`, languageId: 1, defaultLanguageId: 1,
    });
    assert.equal(Number(shown.popup?.id), Number(popup.id), JSON.stringify(shown).slice(0, 300));
    const subscribed = await withSettingsAsync(
      { 'customersettings.newsletterenabled': true },
      async () => popupSubscribeAsync({
        popupId: popup.id, email: `popup-${m}@example.com`, visitorId: `v-${m}`,
      }),
    );
    assert.equal(subscribed.ok, true, JSON.stringify(subscribed).slice(0, 300));
    assert.equal(subscribed.state, 'Inactive', 'the native subscription flow runs');
    assert.equal(subscribed.activationSent, true, 'with its activation e-mail');
    assert.equal(subscribed.messageKey, 'Mkt.PopupSubscribed');
    assert.match(subscribed.message, /check your email/i);
    const report = await popupReportAsync({ customer: await marketingAsync() });
    assert.ok(report.rows.some((row) => Number(row.id) === Number(popup.id) && row.signedUp >= 1));
  });

  test('AC-MKT-PERM-13', async () => {
    const refused = await popupsAsync({ customer: await catalogueAsync() });
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Marketing.Engagement.Popups.View');
    assert.ok(Array.isArray(await popupsAsync({ customer: await marketingAsync() })));
    const reportRefused = await popupReportAsync({ customer: await catalogueAsync() });
    assert.equal(reportRefused.denied, true);
  });

  test('AC-MKT-PERM-14', async () => {
    const m = mark();
    const refused = await savePopupAsync({
      name: `Denied pop-up ${m}`, content: { 1: 'x' }, customer: await catalogueAsync(),
    });
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Marketing.Engagement.Popups.CreateEditDelete');
    const saved = await savePopupAsync({
      name: `Allowed pop-up ${m}`, content: { 1: 'x' }, customer: await marketingAsync(),
    });
    assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 200));
    assert.equal(saved.state, POPUP_STATE.draft, 'SM-MKT-03 Draft');
    const stateRefused = await setPopupStateAsync({
      id: saved.popup.id, state: POPUP_STATE.active, customer: await catalogueAsync(),
    });
    assert.equal(stateRefused.denied, true);
    const activated = await setPopupStateAsync({
      id: saved.popup.id, state: POPUP_STATE.active, customer: await marketingAsync(),
    });
    assert.equal(activated.state, POPUP_STATE.active);
    const badTransition = await setPopupStateAsync({
      id: saved.popup.id, state: POPUP_STATE.draft, customer: await marketingAsync(),
    });
    assert.equal(badTransition.ok, false, 'SM-MKT-03 allows only the listed transitions');
    assert.equal(badTransition.rule, 'SM-MKT-03');
    const expired = await savePopupAsync({
      name: `Expiring pop-up ${m}`,
      content: { 1: 'x' },
      endsOnUtc: new Date(Date.now() - 3600000).toISOString(),
      customer: await marketingAsync(),
    });
    await setPopupStateAsync({
      id: expired.popup.id, state: POPUP_STATE.active, customer: await marketingAsync(),
    });
    const swept = await runPopupScheduleTaskAsync({});
    assert.ok(swept.expired >= 1, 'and the schedule sweep expires one past its end date');
  });
});

/* ================================== PRD-MKT-007 content =============================== */

describe('PRD-MKT-007 content management', () => {
  test('AC-MKT-007-01-01', async () => {
    const m = mark();
    const saved = await saveTopicAsync({
      systemName: `Page${m}`,
      title: `A page ${m}`,
      body: `<p>Rich text ${m}</p>`,
      seName: `a-page-${m}`,
      published: true,
      pictures: [`/images/${m}.png`],
      videoUrl: `https://video.example/${m}`,
      customer: await contentAsync(),
    });
    assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 300));
    assert.equal(saved.url, `/a-page-${m}`, 'the page is available at its URL');
    assert.equal(saved.embeddedVideo, true, 'with its embedded video');
    const opened = await topicForStorefrontAsync({ systemName: `Page${m}` });
    assert.equal(opened.found, true);
    assert.equal(opened.topic.pictures.length, 1, 'and its pictures');

    const unpublished = await saveTopicAsync({
      systemName: `Page${m}`,
      title: `A page ${m}`,
      body: 'x',
      seName: `a-page-${m}`,
      published: false,
      customer: await contentAsync(),
    });
    assert.equal(unpublished.ok, true);
    const gone = await topicForStorefrontAsync({ systemName: `Page${m}` });
    assert.equal(gone.found, false, 'with Published off it is not found');

    const limited = await saveTopicAsync({
      systemName: `Limited${m}`,
      title: 'Limited',
      body: 'x',
      published: true,
      limitedToStores: [2],
      customerRoles: ['Wholesale'],
      customer: await contentAsync(),
    });
    assert.equal(limited.ok, true);
    const otherStore = await topicForStorefrontAsync({ systemName: `Limited${m}`, storeId: 1 });
    assert.equal(otherStore.found, false, 'it is available only in the stores it is limited to');
    const otherRole = await topicForStorefrontAsync({
      systemName: `Limited${m}`,
      storeId: 2,
      customer: { id: 1, email: 'r@example.com', roles: ['Registered'] },
    });
    assert.equal(otherRole.found, false, 'and only to the roles');
  });

  test('AC-MKT-007-01-02', async () => {
    const m = mark();
    await saveTopicAsync({
      systemName: `Window${m}`,
      title: 'In a window',
      body: 'x',
      published: true,
      availableStartDateTimeUtc: new Date(Date.now() + 86400000).toISOString(),
      availableEndDateTimeUtc: new Date(Date.now() + 2 * 86400000).toISOString(),
      customer: await contentAsync(),
    });
    const outside = await topicForStorefrontAsync({ systemName: `Window${m}` });
    assert.equal(outside.found, false, 'it is not shown outside its window');
    assert.match(outside.reason, /availability window/);
    const inside = await topicForStorefrontAsync({
      systemName: `Window${m}`, at: new Date(Date.now() + 86400000 + 3600000),
    });
    assert.equal(inside.found, true, 'and shown inside it');
  });

  test('AC-MKT-007-01-03', async () => {
    const m = mark();
    const post = await saveBlogPostAsync({
      title: `A farmer story ${m}`,
      body: 'x',
      pictures: [`/images/blog-${m}.png`],
      startDateUtc: new Date(Date.now() - 3600000).toISOString(),
      endDateUtc: new Date(Date.now() + 3600000).toISOString(),
      customer: await contentAsync(),
    });
    assert.equal(post.ok, true, JSON.stringify(post).slice(0, 200));
    const listed = await blogAsync({ storeId: 1 });
    assert.ok(listed.posts.some((p) => Number(p.id) === Number(post.post.id)), 'listed between its dates');
    const later = await blogAsync({ storeId: 1, at: new Date(Date.now() + 10 * 86400000) });
    assert.equal(
      later.posts.some((p) => Number(p.id) === Number(post.post.id)),
      false,
      'and not outside them',
    );
    assert.ok(later.hidden.some((p) => Number(p.id) === Number(post.post.id)));
  });

  test('AC-MKT-007-01-04', async () => {
    const m = mark();
    const item = await saveNewsItemAsync({
      title: `An announcement ${m}`,
      short: 'x',
      published: true,
      startDateUtc: new Date(Date.now() - 3600000).toISOString(),
      endDateUtc: new Date(Date.now() + 3600000).toISOString(),
      customer: await contentAsync(),
    });
    assert.equal(item.ok, true, JSON.stringify(item).slice(0, 200));
    assert.match(item.plugin, /Misc\.News/, 'news is the bundled plugin in 5.00');
    const listed = await newsAsync({ storeId: 1 });
    assert.ok(listed.items.some((i) => Number(i.id) === Number(item.newsItem.id)));
    const unpublished = await saveNewsItemAsync({
      id: item.newsItem.id, title: item.newsItem.title, published: false, customer: await contentAsync(),
    });
    assert.equal(unpublished.ok, true);
    const after = await newsAsync({ storeId: 1 });
    assert.equal(
      after.items.some((i) => Number(i.id) === Number(item.newsItem.id)),
      false,
      'with Published off it is hidden',
    );
    assert.ok(after.hidden.some((i) => Number(i.id) === Number(item.newsItem.id)
      && i.reason === 'not published'));
  });

  test('AC-MKT-007-01-05', async () => {
    const m = mark();
    await saveTopicAsync({
      systemName: `Charter${m}`,
      title: `Customer service charter ${m}`,
      body: 'x',
      seName: `charter-${m}`,
      published: true,
      customer: await contentAsync(),
    });
    const menu = await saveMenuAsync({
      name: `Main ${m}`,
      items: [{ label: 'Our charter', topicSystemName: `Charter${m}` }],
      customer: await contentAsync(),
    });
    assert.equal(menu.ok, true, JSON.stringify(menu).slice(0, 200));
    const opened = await menuAsync({ name: `Main ${m}`, storeId: 1 });
    assert.equal(opened.found, true);
    assert.equal(opened.items[0].opens, true, 'the charter page opens from the menu');
    assert.equal(opened.items[0].url, `/charter-${m}`);
  });

  test('AC-MKT-007-01-06', async () => {
    const m = mark();
    const poll = await savePollAsync({
      name: `A poll ${m}`, answers: ['Yes', 'No'], published: true, customer: await contentAsync(),
    });
    assert.equal(poll.ok, true, JSON.stringify(poll).slice(0, 200));
    assert.match(poll.plugin, /Misc\.Polls/, 'polls are the bundled plugin');
    const shopper = await repository('Customer').insertAsync({
      email: `voter-${m}@example.com`, roles: ['Registered'], active: true, deleted: false, createdOnUtc: new Date().toISOString(),
    });
    const voted = await voteAsync({ pollId: poll.poll.id, answerId: 1, customer: shopper });
    assert.equal(voted.ok, true, JSON.stringify(voted).slice(0, 200));
    assert.equal(voted.countedOncePerCustomer, true);
    assert.equal(voted.poll.answers.find((a) => a.id === 1).votes, 1);
    const again = await voteAsync({ pollId: poll.poll.id, answerId: 2, customer: shopper });
    assert.equal(again.ok, false, 'the vote is counted once per customer');
    assert.equal(again.alreadyVoted, true);
    const guest = await voteAsync({ pollId: poll.poll.id, answerId: 1, customer: null });
    assert.equal(guest.ok, false, 'only a registered shopper votes');
  });

  test('AC-MKT-007-02-01', async () => {
    const m = mark();
    const slide = await saveSlideAsync({
      picture: `/images/slide-${m}.png`,
      title: `A slide ${m}`,
      altText: `Alt ${m}`,
      link: `/offers-${m}`,
      displayOrder: 1,
      customer: await adminAsync(),
    });
    assert.equal(slide.ok, true, JSON.stringify(slide).slice(0, 200));
    assert.equal(slide.widget, 'Widgets.Swiper');
    const shown = await sliderAsync({ storeId: 1 });
    assert.ok(shown.some((s) => Number(s.id) === Number(slide.slide.id)), 'it appears in the slider');
    const deleted = await deleteSlideAsync({ id: slide.slide.id, customer: await adminAsync() });
    assert.equal(deleted.ok, true);
    const after = await sliderAsync({ storeId: 1 });
    assert.equal(
      after.some((s) => Number(s.id) === Number(slide.slide.id)),
      false,
      'and deleting it removes it',
    );
  });

  test('AC-MKT-007-03-01', async () => {
    const m = mark();
    for (const systemName of NATIVE_POLICY_TOPICS) {
      await saveTopicAsync({
        systemName,
        title: systemName,
        body: 'x',
        seName: String(systemName).toLowerCase(),
        published: true,
        customer: await contentAsync(),
      });
    }
    await saveTopicAsync({
      systemName: `ReturnsPolicy${m}`,
      title: 'Returns',
      body: 'x',
      seName: `returns-${m}`,
      published: true,
      customer: await contentAsync(),
    });
    const links = await withSettingsAsync(
      { 'mkt.policytopics': [`ReturnsPolicy${m}`] },
      async () => policyLinksAsync({ storeId: 1 }),
    );
    for (const systemName of NATIVE_POLICY_TOPICS) {
      assert.ok(links.footer.some((l) => l.systemName === systemName), `${systemName} is linked`);
    }
    assert.ok(links.footer.some((l) => l.systemName === `ReturnsPolicy${m}`), 'the client policy too');
    assert.ok(links.checkoutAcceptance, 'and the checkout acceptance opens the conditions of use');
    assert.equal(links.checkoutAcceptance.systemName, 'ConditionsOfUse');
  });

  test('AC-MKT-007-04-01', async () => {
    const m = mark();
    await saveTopicAsync({
      systemName: `Faq${m}`,
      title: `How do I pay ${m}`,
      body: 'x',
      seName: `faq-${m}`,
      published: true,
      includeInSitemap: true,
      customer: await contentAsync(),
    });
    await saveMenuAsync({
      name: 'Help',
      items: [{ label: 'How do I pay', topicSystemName: `Faq${m}` }],
      customer: await contentAsync(),
    });
    const help = await helpPagesAsync({ storeId: 1 });
    assert.equal(help.found, true);
    const page = help.pages.find((p) => p.url === `/faq-${m}`);
    assert.ok(page, JSON.stringify(help).slice(0, 300));
    assert.equal(page.opens, true, 'each FAQ page opens');
    assert.equal(page.includeInSitemap, true, 'and is listed in the sitemap');
  });

  test('AC-MKT-007-05-01', async () => {
    const m = mark();
    await saveTopicAsync({
      systemName: `Onboarding${m}`,
      title: `Getting started ${m}`,
      body: 'x',
      seName: `getting-started-${m}`,
      published: true,
      customerRoles: ['Registered'],
      customer: await contentAsync(),
    });
    const registered = await withSettingsAsync(
      { 'mkt.onboardingtopics': [`Onboarding${m}`] },
      async () => onboardingContentAsync({
        customer: { id: 1, email: 'new@example.com', roles: ['Registered'] }, storeId: 1,
      }),
    );
    assert.ok(
      registered.shownInMyAccount.some((r) => r.systemName === `Onboarding${m}`),
      JSON.stringify(registered).slice(0, 300),
    );
    const guest = await withSettingsAsync(
      { 'mkt.onboardingtopics': [`Onboarding${m}`] },
      async () => onboardingContentAsync({ customer: null, storeId: 1 }),
    );
    assert.equal(guest.shownInMyAccount.length, 0, 'a guest sees no onboarding link');
  });

  test('AC-MKT-PERM-05', async () => {
    const m = mark();
    const refused = await saveTopicAsync({
      systemName: `Denied${m}`, title: 'x', body: 'x', customer: await catalogueAsync(),
    });
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'ContentManagement.TopicsCreateEditDelete');
    const blogRefused = await saveBlogPostAsync({ title: 'x', customer: await catalogueAsync() });
    assert.equal(blogRefused.permission, 'ContentManagement.BlogCreateEditDelete');
    const newsRefused = await saveNewsItemAsync({ title: 'x', customer: await catalogueAsync() });
    assert.equal(newsRefused.permission, 'News.Manage');
    const pollRefused = await savePollAsync({ name: 'x', customer: await catalogueAsync() });
    assert.equal(pollRefused.permission, 'Polls.Manage');
    const menuRefused = await saveMenuAsync({ name: 'x', customer: await catalogueAsync() });
    assert.equal(menuRefused.permission, 'ContentManagement.MenusCreateEditDelete');
    const allowed = await saveTopicAsync({
      systemName: `Allowed${m}`, title: 'x', body: 'x', customer: await contentAsync(),
    });
    assert.equal(allowed.ok, true, JSON.stringify(allowed).slice(0, 200));
  });

  test('AC-MKT-PERM-07', async () => {
    const m = mark();
    const refused = await saveSlideAsync({ picture: 'x', customer: await catalogueAsync() });
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Configuration.ManageWidgets');
    const allowed = await saveSlideAsync({
      picture: `/images/perm-${m}.png`, customer: await adminAsync(),
    });
    assert.equal(allowed.ok, true, JSON.stringify(allowed).slice(0, 200));
    const deleteRefused = await deleteSlideAsync({
      id: allowed.slide.id, customer: await catalogueAsync(),
    });
    assert.equal(deleteRefused.denied, true);
  });
});

/* ======================= PRD-MKT-008 content approval and policy versions ============= */

describe('PRD-MKT-008 content approval and policy versioning', () => {
  const approvalOn = (fn) => withSettingsAsync({ 'mkt.contentapprovaltypes': ['Topic', 'NewsItem', 'BlogPost'] }, fn);

  test('AC-MKT-008-01-01', async () => {
    const m = mark();
    const topic = await saveTopicAsync({
      systemName: `Approved${m}`,
      title: `Live title ${m}`,
      body: '<p>live</p>',
      published: true,
      customer: await contentAsync(),
    });
    const submitted = await approvalOn(async () => submitRevisionAsync({
      objectType: 'Topic',
      objectId: topic.topic.id,
      payload: { systemName: `Approved${m}`, title: `Edited title ${m}`, body: '<p>edited</p>' },
      localized: { 2: { title: `Titre ${m}` } },
      customer: await contentAsync(),
    }));
    assert.equal(submitted.ok, true, JSON.stringify(submitted).slice(0, 400));
    assert.equal(submitted.state, REVISION_STATE.PendingApproval, 'SM-MKT-01 PendingApproval');
    assert.equal(submitted.messageKey, 'Mkt.ContentSubmitted');
    assert.match(submitted.label, /decision WF-ENG pending/, 'and it carries the hold label');
    const live = await repository('Topic').getByIdAsync(topic.topic.id);
    assert.equal(live.title, `Live title ${m}`, 'the live topic is not changed');
    assert.ok(submitted.revision.localized, 'the posted content of every language is stored');
    const gate = await approvalOn(async () => approvalEnabledAsync({ objectType: 'Topic', storeId: 1 }));
    assert.equal(gate.enabled, true);
  });

  test('AC-MKT-008-01-02', async () => {
    const m = mark();
    const topic = await saveTopicAsync({
      systemName: `Decided${m}`, title: `Before ${m}`, body: 'x', published: true, customer: await contentAsync(),
    });
    const submitted = await approvalOn(async () => submitRevisionAsync({
      objectType: 'Topic',
      objectId: topic.topic.id,
      payload: { systemName: `Decided${m}`, title: `After ${m}`, body: 'y' },
      customer: await contentAsync(),
    }));
    const approved = await approvalOn(async () => decideRevisionAsync({
      revisionId: submitted.revision.id, decision: 'approve', customer: await approverAsync(),
    }));
    assert.equal(approved.ok, true, JSON.stringify(approved).slice(0, 400));
    assert.equal(approved.state, REVISION_STATE.Approved);
    const live = await repository('Topic').getByIdAsync(topic.topic.id);
    assert.equal(live.title, `After ${m}`, 'the revision is applied through the native service');
    const trail = await auditTrailAsync({ event: 'AUD-MKT-003' });
    assert.ok(trail.length >= 1, 'and it is audited');
  });

  test('AC-MKT-008-01-03', async () => {
    const m = mark();
    const topic = await saveTopicAsync({
      systemName: `Rejected${m}`, title: `Before ${m}`, body: 'x', published: true, customer: await contentAsync(),
    });
    const submitted = await approvalOn(async () => submitRevisionAsync({
      objectType: 'Topic',
      objectId: topic.topic.id,
      payload: { systemName: `Rejected${m}`, title: `After ${m}`, body: 'y' },
      customer: await contentAsync(),
    }));
    const noReason = await approvalOn(async () => decideRevisionAsync({
      revisionId: submitted.revision.id, decision: 'reject', customer: await approverAsync(),
    }));
    assert.equal(noReason.ok, false, 'a rejection carries a reason');
    const rejected = await approvalOn(async () => decideRevisionAsync({
      revisionId: submitted.revision.id,
      decision: 'reject',
      reason: 'the wording needs legal review',
      customer: await approverAsync(),
    }));
    assert.equal(rejected.state, REVISION_STATE.Rejected);
    assert.equal(rejected.revision.reason, 'the wording needs legal review', 'the author sees the reason');
    const live = await repository('Topic').getByIdAsync(topic.topic.id);
    assert.equal(live.title, `Before ${m}`, 'and the live topic is untouched');

    const resubmitted = await approvalOn(async () => submitRevisionAsync({
      objectType: 'Topic',
      objectId: topic.topic.id,
      payload: { systemName: `Rejected${m}`, title: `Reworded ${m}`, body: 'z' },
      resubmitOf: submitted.revision.id,
      customer: await contentAsync(),
    }));
    assert.equal(resubmitted.ok, true, JSON.stringify(resubmitted).slice(0, 300));
    assert.equal(resubmitted.state, REVISION_STATE.PendingApproval, 'and can edit and resubmit');
  });

  test('AC-MKT-008-01-04', async () => {
    const m = mark();
    const topic = await saveTopicAsync({
      systemName: `SelfApprove${m}`, title: 'x', body: 'x', published: true, customer: await contentAsync(),
    });
    const approver = await approverAsync();
    const submitted = await approvalOn(async () => submitRevisionAsync({
      objectType: 'Topic',
      objectId: topic.topic.id,
      payload: { systemName: `SelfApprove${m}`, title: `Mine ${m}`, body: 'y' },
      customer: approver,
    }));
    assert.equal(submitted.ok, true, JSON.stringify(submitted).slice(0, 300));
    const refused = await approvalOn(async () => decideRevisionAsync({
      revisionId: submitted.revision.id, decision: 'approve', customer: approver,
    }));
    assert.equal(refused.ok, false);
    assert.equal(refused.messageKey, 'Mkt.SelfApprovalNotAllowed');
    assert.equal(refused.rule, 'BR-MKT-007');
    assert.equal(refused.nothingChanged, true);
  });

  test('AC-MKT-008-01-05', async () => {
    const m = mark();
    const topicsBefore = (await repository('Topic').getAllAsync(() => true)).length;
    const submitted = await approvalOn(async () => submitRevisionAsync({
      objectType: 'Topic',
      objectId: null,
      payload: { systemName: `Created${m}`, title: `New page ${m}`, body: 'x', published: true },
      customer: await contentAsync(),
    }));
    assert.equal(submitted.ok, true, JSON.stringify(submitted).slice(0, 300));
    assert.equal(submitted.state, REVISION_STATE.PendingApproval);
    assert.equal(
      (await repository('Topic').getAllAsync(() => true)).length,
      topicsBefore,
      'no live item is created',
    );
    const approved = await approvalOn(async () => decideRevisionAsync({
      revisionId: submitted.revision.id, decision: 'approve', customer: await approverAsync(),
    }));
    assert.equal(approved.ok, true, JSON.stringify(approved).slice(0, 300));
    const created = await repository('Topic').getOneAsync((t) => t.systemName === `Created${m}`);
    assert.ok(created, 'the item is created through the native service only on approval');
  });

  test('AC-MKT-008-01-06', async () => {
    const m = mark();
    const article = await saveTopicAsync({
      systemName: `KbArticle${m}`,
      title: `An article ${m}`,
      body: 'x',
      published: true,
      customer: await contentAsync(),
    });
    const editor = await contentAsync();
    const submitted = await approvalOn(async () => submitRevisionAsync({
      objectType: 'Topic',
      objectId: article.topic.id,
      payload: { systemName: `KbArticle${m}`, title: `Changed article ${m}`, body: 'y' },
      customer: editor,
    }));
    assert.equal(submitted.state, REVISION_STATE.PendingApproval, 'it is held as a revision');
    const live = await topicForStorefrontAsync({ systemName: `KbArticle${m}` });
    assert.equal(live.topic.title, `An article ${m}`, 'and is not visible to shoppers until approved');
    const selfApproval = await approvalOn(async () => decideRevisionAsync({
      revisionId: submitted.revision.id, decision: 'approve', customer: editor,
    }));
    assert.equal(
      selfApproval.ok === false || selfApproval.denied === true,
      true,
      'the approver cannot be its author',
    );
  });

  test('AC-MKT-008-02-01', async () => {
    const m = mark();
    const policy = `PrivacyInfo${m}`;
    const topic = await saveTopicAsync({
      systemName: policy, title: `Privacy ${m}`, body: 'v1', published: true, customer: await contentAsync(),
    });
    const effectiveFrom = new Date(Date.now() + 86400000).toISOString();
    const submitted = await withSettingsAsync(
      { 'mkt.contentapprovaltypes': ['Topic'], 'mkt.policytopics': [policy] },
      async () => submitRevisionAsync({
        objectType: 'Topic',
        objectId: topic.topic.id,
        payload: { systemName: policy, title: `Privacy ${m}`, body: 'v2' },
        localized: { 2: { body: 'v2 fr' } },
        customer: await contentAsync(),
      }),
    );
    assert.equal(submitted.ok, true, JSON.stringify(submitted).slice(0, 300));
    const approved = await withSettingsAsync(
      { 'mkt.contentapprovaltypes': ['Topic'], 'mkt.policytopics': [policy] },
      async () => decideRevisionAsync({
        revisionId: submitted.revision.id,
        decision: 'approve',
        effectiveFromUtc: effectiveFrom,
        reacceptanceRequired: true,
        customer: await approverAsync(),
      }),
    );
    assert.equal(approved.ok, true, JSON.stringify(approved).slice(0, 400));
    assert.ok(approved.policyVersion, 'a PolicyVersion is created');
    assert.equal(approved.policyVersion.policySystemName, policy, 'with the policy system name');
    assert.ok(Number(approved.policyVersion.versionNo) >= 1, 'the next version number');
    assert.equal(approved.policyVersion.effectiveFromUtc, effectiveFrom, 'the effective date');
    assert.equal(approved.policyVersion.reacceptanceRequired, true, 'the re-acceptance flag');
    assert.ok(approved.policyVersion.approvedBy, 'and the approver');
    assert.equal(approved.policyVersion.state ?? approved.policyVersion.status, POLICY_STATE.Scheduled);
    const swept = await runPolicyScheduleTaskAsync({
      storeId: 1, at: new Date(Date.now() + 2 * 86400000),
    });
    assert.ok(swept.becameEffective >= 1, 'it becomes Effective on that date');
  });

  test('AC-MKT-008-02-02', async () => {
    const m = mark();
    const policy = `ConditionsOfUse${m}`;
    const topic = await saveTopicAsync({
      systemName: policy, title: `Terms ${m}`, body: 'v1', published: true, customer: await contentAsync(),
    });
    const submitted = await withSettingsAsync(
      { 'mkt.contentapprovaltypes': ['Topic'], 'mkt.policytopics': [policy] },
      async () => submitRevisionAsync({
        objectType: 'Topic',
        objectId: topic.topic.id,
        payload: { systemName: policy, title: `Terms ${m}`, body: 'v2' },
        customer: await contentAsync(),
      }),
    );
    const approved = await withSettingsAsync(
      { 'mkt.contentapprovaltypes': ['Topic'], 'mkt.policytopics': [policy] },
      async () => decideRevisionAsync({
        revisionId: submitted.revision.id,
        decision: 'approve',
        effectiveFromUtc: new Date(Date.now() - 1000).toISOString(),
        reacceptanceRequired: true,
        customer: await approverAsync(),
      }),
    );
    assert.equal(approved.ok, true, JSON.stringify(approved).slice(0, 300));
    const published = publishedEvents().some((e) => e.eventName === 'Policy.VersionPublished');
    assert.equal(published, true, 'MKT publishes Policy.VersionPublished');
    const effective = await effectivePolicyVersionAsync({ policySystemName: policy, storeId: 1 });
    assert.equal(effective.policySystemName, policy, 'IAM-016 reads it through IC-MKT-03');
    assert.equal(effective.reacceptanceRequired, true, 'with the flag');
    const [contract] = providers('IC-MKT-03');
    assert.ok(contract, 'IC-MKT-03 is registered');
  });

  test('AC-MKT-008-02-03', async () => {
    const m = mark();
    const policy = `ShippingInfo${m}`;
    const topic = await saveTopicAsync({
      systemName: policy, title: `Shipping ${m}`, body: 'v1', published: true, customer: await contentAsync(),
    });
    for (const body of ['v2', 'v3']) {
      const submitted = await withSettingsAsync(
        { 'mkt.contentapprovaltypes': ['Topic'], 'mkt.policytopics': [policy] },
        async () => submitRevisionAsync({
          objectType: 'Topic',
          objectId: topic.topic.id,
          payload: { systemName: policy, title: `Shipping ${m}`, body },
          customer: await contentAsync(),
        }),
      );
      await withSettingsAsync(
        { 'mkt.contentapprovaltypes': ['Topic'], 'mkt.policytopics': [policy] },
        async () => decideRevisionAsync({
          revisionId: submitted.revision.id,
          decision: 'approve',
          effectiveFromUtc: new Date(Date.now() - 1000).toISOString(),
          customer: await approverAsync(),
        }),
      );
    }
    const history = await policyHistoryAsync({
      policySystemName: policy, customer: await approverAsync(), storeId: 1,
    });
    assert.ok(history.versions.length >= 2, JSON.stringify(history).slice(0, 300));
    assert.ok(history.versions.every((v) => v.versionNo !== undefined), 'each with its number');
    assert.ok(history.versions.every((v) => v.effectiveFromUtc !== undefined), 'its effective date');
    assert.ok(history.versions.every((v) => 'approvedBy' in v), 'and its approver');
    assert.ok(history.versions.every((v) => v.content !== undefined || v.body !== undefined),
      'and each can be read in full');
    const refused = await policyHistoryAsync({
      policySystemName: policy, customer: await catalogueAsync(), storeId: 1,
    });
    assert.equal(refused.denied, true);
  });

  test('AC-MKT-008-02-04', async () => {
    const m = mark();
    const policy = `ReturnsPolicy${m}`;
    const topic = await saveTopicAsync({
      systemName: policy, title: `Returns ${m}`, body: 'v1', published: true, customer: await contentAsync(),
    });
    const submitted = await withSettingsAsync(
      { 'mkt.contentapprovaltypes': ['Topic'], 'mkt.policytopics': [policy] },
      async () => submitRevisionAsync({
        objectType: 'Topic',
        objectId: topic.topic.id,
        payload: { systemName: policy, title: `Returns ${m}`, body: 'v2' },
        customer: await contentAsync(),
      }),
    );
    const approved = await withSettingsAsync(
      { 'mkt.contentapprovaltypes': ['Topic'], 'mkt.policytopics': [policy] },
      async () => decideRevisionAsync({
        revisionId: submitted.revision.id,
        decision: 'approve',
        effectiveFromUtc: new Date(Date.now() - 1000).toISOString(),
        customer: await approverAsync(),
      }),
    );
    const versionId = approved.policyVersion.id;
    const edit = await editPolicyVersionAsync({ versionId, customer: await adminAsync(), storeId: 1 });
    assert.equal(edit.ok, false, 'a policy version cannot be changed');
    assert.equal(edit.rule ?? 'BR-MKT-008', 'BR-MKT-008');
    assert.equal(edit.immutable, true);
    assert.equal(edit.correctionIs, 'a new version', 'corrections are new versions');
    assert.equal(edit.nothingChanged, true);
  });

  test('AC-MKT-008-02-05', async () => {
    const m = mark();
    const policy = `VendorTermsOfService${m}`;
    const topic = await saveTopicAsync({
      systemName: policy, title: `Seller terms ${m}`, body: 'v1', published: true, customer: await contentAsync(),
    });
    const submitted = await withSettingsAsync(
      { 'mkt.contentapprovaltypes': ['Topic'], 'mkt.policytopics': [policy] },
      async () => submitRevisionAsync({
        objectType: 'Topic',
        objectId: topic.topic.id,
        payload: { systemName: policy, title: `Seller terms ${m}`, body: 'v2' },
        customer: await contentAsync(),
      }),
    );
    const approved = await withSettingsAsync(
      { 'mkt.contentapprovaltypes': ['Topic'], 'mkt.policytopics': [policy] },
      async () => decideRevisionAsync({
        revisionId: submitted.revision.id,
        decision: 'approve',
        effectiveFromUtc: new Date(Date.now() - 1000).toISOString(),
        reacceptanceRequired: true,
        customer: await approverAsync(),
      }),
    );
    const effective = await effectivePolicyVersionAsync({ policySystemName: policy, storeId: 1 });
    assert.equal(Number(effective.versionNo), Number(approved.policyVersion.versionNo));
    // the acceptance record is IAM's, read through IC-IAM-05; MKT keeps none
    const [iam] = providers('IC-IAM-05');
    assert.ok(iam, 'IC-IAM-05 is the one acceptance record (ONE-RECORD)');
    const recorded = await iam.fn({
      operation: 'RecordAcceptance',
      customerId: (await buyerAsync()).id,
      policySystemName: policy,
      versionNo: effective.versionNo,
      storeId: 1,
    }).catch((err) => ({ ok: false, message: err.message }));
    assert.equal(recorded.ok !== false, true, JSON.stringify(recorded).slice(0, 300));
    // ONE-RECORD: the acceptance record is IAM's, and it carries the version MKT gave it
    assert.match(iam.feature, /^PRD-IAM-/, 'the one acceptance record belongs to IAM');
    const held = await iam.fn({
      operation: 'GetAcceptances',
      customerId: (await buyerAsync()).id,
      policySystemName: policy,
      storeId: 1,
    }).catch(() => null);
    const rows = held?.acceptances ?? held?.rows ?? [];
    assert.ok(
      rows.some((row) => Number(row.versionNo ?? row.version) === Number(effective.versionNo)),
      `the IAM record stores the version number: ${JSON.stringify(held).slice(0, 300)}`,
    );
    assert.equal(
      (await repository('MktPolicyAcceptance').getAllAsync(() => true)).length,
      0,
      'and MKT keeps no acceptance records of its own',
    );
  });

  test('AC-MKT-PERM-10', async () => {
    const m = mark();
    const topic = await saveTopicAsync({
      systemName: `PermApprove${m}`, title: 'x', body: 'x', published: true, customer: await contentAsync(),
    });
    const submitted = await approvalOn(async () => submitRevisionAsync({
      objectType: 'Topic',
      objectId: topic.topic.id,
      payload: { systemName: `PermApprove${m}`, title: 'y', body: 'y' },
      customer: await contentAsync(),
    }));
    const refused = await approvalOn(async () => decideRevisionAsync({
      revisionId: submitted.revision.id, decision: 'approve', customer: await catalogueAsync(),
    }));
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Marketing.Core.Content.Approve');
    const allowed = await approvalOn(async () => decideRevisionAsync({
      revisionId: submitted.revision.id, decision: 'approve', customer: await approverAsync(),
    }));
    assert.equal(allowed.ok, true, JSON.stringify(allowed).slice(0, 300));
    assert.ok(Array.isArray((await revisionsAsync({ storeId: 1 }))));
    assert.match(LABEL, /decision WF-ENG pending/);
  });

  test('AC-MKT-PERM-11', async () => {
    const refused = await policyHistoryAsync({ customer: await catalogueAsync(), storeId: 1 });
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Marketing.Core.PolicyVersions.View');
    for (const who of [await adminAsync(), await approverAsync(), await contentAsync()]) {
      const allowed = await policyHistoryAsync({ customer: who, storeId: 1 });
      assert.notEqual(allowed.denied, true, who.email);
    }
  });
});

/* ================================= PRD-MKT-010 tags and social ======================== */

describe('PRD-MKT-010 marketing tags and social', () => {
  test('AC-MKT-010-01-01', async () => {
    const widgets = await withSettingsAsync(
      {
        'widgetsettings.activewidgetsystemnames': ['Widgets.GoogleAnalytics'],
        'googleanalyticssettings.googleid': 'G-TEST',
        'googleanalyticssettings.enableecommerce': true,
      },
      async () => tagWidgetsAsync({ storeId: 1 }),
    );
    const row = widgets.widgets.find((w) => w.systemName === 'Widgets.GoogleAnalytics');
    assert.equal(row.active, true, 'the widget is active');
    assert.equal(row.rendered, true, 'so the tag is on every storefront page');
    assert.equal(widgets.googleAnalytics.googleId, 'G-TEST');
    assert.equal(widgets.googleAnalytics.enableEcommerce, true, 'with ecommerce events');
    assert.equal(widgets.googleAnalytics.apiSecretIsSecret, true, 'and the API secret is a secret key');
  });

  test('AC-MKT-010-01-02', async () => {
    const widgets = await withSettingsAsync(
      { 'widgetsettings.activewidgetsystemnames': ['Widgets.FacebookPixel'] },
      async () => tagWidgetsAsync({ storeId: 1 }),
    );
    const row = widgets.widgets.find((w) => w.systemName === 'Widgets.FacebookPixel');
    assert.equal(row.active, true);
    assert.equal(row.rendered, true, 'the pixel and its events are rendered');
  });

  test('AC-MKT-010-01-03', async () => {
    const m = mark();
    const saved = await withSettingsAsync(
      { 'sec.cookieconsentrequired': false },
      async () => saveCustomHeadTagAsync({
        tag: `<script src="https://ads.example/${m}.js"></script>`, customer: await adminAsync(),
      }),
    );
    assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 200));
    const tags = await withSettingsAsync(
      { 'seosettings.customheadtags': `<script src="https://ads.example/${m}.js"></script>` },
      async () => customHeadTagsAsync({ storeId: 1 }),
    );
    assert.equal(tags.renderedOnEveryPage, true, 'the tag is in the head on every page');
    assert.equal(tags.gatedByConsent, false, 'whatever the cookie choice');
    assert.match(tags.renderedBy, /_Root\.Head\.cshtml/);
    assert.equal(tags.rule, 'BR-MKT-012');
    const refused = await withSettingsAsync(
      { 'sec.cookieconsentrequired': true },
      async () => saveCustomHeadTagAsync({ tag: '<script></script>', customer: await adminAsync() }),
    );
    assert.equal(refused.ok, false, 'so a tag that needs consent is never put there');
    assert.equal(refused.rule, 'BR-MKT-012');
  });

  test('AC-MKT-010-01-04', async () => {
    const notAccepted = await withSettingsAsync(
      {
        'widgetsettings.activewidgetsystemnames': ['Widgets.GoogleAnalytics', 'Widgets.FacebookPixel', 'Misc.Omnisend'],
        'sec.widgetcategorymap': {
          'Widgets.GoogleAnalytics': 'analytics',
          'Widgets.FacebookPixel': 'marketing',
          'Misc.Omnisend': 'marketing',
        },
        'sec.cookieconsentrequired': true,
      },
      async () => tagWidgetsAsync({ storeId: 1, cookieCategoriesAccepted: ['necessary'] }),
    );
    assert.ok(notAccepted.widgets.every((w) => w.rendered === false), 'no tag widget is rendered');
    assert.ok(notAccepted.widgets.every((w) => w.gatedByConsent === true));
    assert.ok(notAccepted.widgets.every((w) => /PRD-SEC-007/.test(w.gatedBy)));
    const accepted = await withSettingsAsync(
      {
        'widgetsettings.activewidgetsystemnames': ['Widgets.GoogleAnalytics', 'Widgets.FacebookPixel', 'Misc.Omnisend'],
        'sec.widgetcategorymap': {
          'Widgets.GoogleAnalytics': 'analytics',
          'Widgets.FacebookPixel': 'marketing',
          'Misc.Omnisend': 'marketing',
        },
        'sec.cookieconsentrequired': true,
      },
      async () => tagWidgetsAsync({
        storeId: 1, cookieCategoriesAccepted: ['necessary', 'analytics', 'marketing'],
      }),
    );
    assert.ok(accepted.widgets.every((w) => w.rendered === true), 'and they render once consent is given');
    assert.deepEqual(accepted.unmappedNonNecessary, [], 'every widget is mapped before go-live');
  });

  test('AC-MKT-010-02-01', async () => {
    const social = await withSettingsAsync(
      { 'catalogsettings.showsharebutton': true, 'catalogsettings.pagesharecode': '<div class="share"></div>' },
      async () => socialAsync({ storeId: 1 }),
    );
    assert.equal(social.shareButtonsShown, true, 'share buttons are shown on a product page');
    assert.ok(social.pageShareCode);
    const off = await withSettingsAsync(
      { 'catalogsettings.showsharebutton': false },
      async () => socialAsync({ storeId: 1 }),
    );
    assert.equal(off.shareButtonsShown, false);
  });

  test('AC-MKT-010-02-02', async () => {
    const social = await withSettingsAsync(
      {
        'storeinformationsettings.facebooklink': 'https://facebook.example/shop',
        'storeinformationsettings.twitterlink': 'https://x.example/shop',
        'storeinformationsettings.youtubelink': 'https://youtube.example/shop',
        'storeinformationsettings.instagramlink': 'https://instagram.example/shop',
      },
      async () => socialAsync({ storeId: 1 }),
    );
    assert.equal(Object.keys(social.footerLinks).length, 4, 'the footer shows the social links');
    assert.equal(social.footerLinks.facebooklink, 'https://facebook.example/shop');
  });

  test('AC-MKT-010-03-01', async () => {
    const m = mark();
    const order = await repository('Order').insertAsync({
      orderNumber: `UTM-${m}`, orderStatus: 'Complete', paymentStatus: 'Paid', total: 750, storeId: 1, createdOnUtc: new Date().toISOString(),
    });
    const attributed = await withSettingsAsync(
      { 'googleanalyticssettings.enableecommerce': true },
      async () => attributeOrderAsync({
        orderId: order.id,
        utm: { utm_source: 'newsletter', utm_medium: 'email', utm_campaign: `spring-${m}` },
      }),
    );
    assert.equal(attributed.ok, true, JSON.stringify(attributed).slice(0, 300));
    assert.equal(attributed.attribution.utmCampaign, `spring-${m}`, 'the revenue is attributed');
    assert.equal(Number(attributed.attribution.revenue), 750);
    assert.equal(attributed.sentToAnalytics, true);
    assert.match(attributed.availableTo, /PRD-RPT-011/, 'and available to the RPT-011 dashboard');
    assert.ok((await attributionsAsync()).length >= 1);
  });
});
