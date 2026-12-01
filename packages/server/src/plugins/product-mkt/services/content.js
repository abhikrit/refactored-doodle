// PRD-MKT-007 content management, PRD-MKT-009 SEO and PRD-MKT-010 marketing tags and social.
//
// All three are configuration in the platform: topics, blog posts, news (the bundled Misc.News
// plugin in 5.00), polls (Misc.Polls), menus and the Swiper banner widget are native, as are the
// SEO settings, the sitemap, robots.txt and the bundled analytics and pixel widgets. What is
// built here is the native behaviour the criteria describe, so a reviewer can see it.
// BR-MKT-012: a tag that needs consent is never put in SeoSettings.CustomHeadTags, which is not
// gated; the analytics and marketing widgets are gated by the SEC-007 override.

import { repository } from '../../../core/repository.js';
import { getSettingAsync, saveSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';

const now = () => new Date().toISOString();
const topicRepo = () => repository('Topic');
const blogRepo = () => repository('BlogPost');
const newsRepo = () => repository('NewsItem');
const pollRepo = () => repository('Poll');
const voteRepo = () => repository('PollVotingRecord');
const menuRepo = () => repository('Menu');
const slideRepo = () => repository('SwiperSlide');
const urlRepo = () => repository('UrlRecord');

export const TOPICS_VIEW = 'ContentManagement.TopicsView';
export const TOPICS_EDIT = 'ContentManagement.TopicsCreateEditDelete';
export const BLOG_EDIT = 'ContentManagement.BlogCreateEditDelete';
export const MENUS_EDIT = 'ContentManagement.MenusCreateEditDelete';
export const NEWS_MANAGE = 'News.Manage';
export const POLLS_MANAGE = 'Polls.Manage';
export const MANAGE_WIDGETS = 'Configuration.ManageWidgets';
export const MANAGE_SETTINGS = 'Configuration.ManageSettings';

/** The policy topics 5.00.1 installs and the ones a client adds (AC-MKT-007-03-01). */
export const NATIVE_POLICY_TOPICS = ['PrivacyInfo', 'ConditionsOfUse', 'ShippingInfo'];

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

const withinWindow = (row, at) => {
  const from = row.availableStartDateTimeUtc ?? row.startDateUtc ?? null;
  const to = row.availableEndDateTimeUtc ?? row.endDateUtc ?? null;
  if (from && at < new Date(from)) return false;
  if (to && at > new Date(to)) return false;
  return true;
};

/* ================================= PRD-MKT-007 content ================================ */

/**
 * AC-MKT-007-01-01 and 01-02: a topic with rich text, pictures, an embedded video, a URL name and
 * Published on is available at its URL in the stores and roles it is limited to, and only inside
 * its availability window.
 */
export async function saveTopicAsync({
  id = null, systemName, title = null, body = '', seName = null, published = true,
  limitedToStores = [], customerRoles = [], availableStartDateTimeUtc = null,
  availableEndDateTimeUtc = null, includeInSitemap = false, metaTitle = null,
  metaDescription = null, metaKeywords = null, pictures = [], videoUrl = null,
  customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(TOPICS_EDIT, customer)) return denied(TOPICS_EDIT);
  const existing = id === null
    ? await topicRepo().getOneAsync((t) => t.systemName === systemName)
    : await topicRepo().getByIdAsync(id);
  const row = {
    systemName,
    title,
    body,
    published: published !== false,
    limitedToStores: limitedToStores.map(Number),
    customerRoles: customerRoles.map(String),
    availableStartDateTimeUtc,
    availableEndDateTimeUtc,
    includeInSitemap: includeInSitemap === true,
    metaTitle,
    metaDescription,
    metaKeywords,
    pictures,
    videoUrl,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await topicRepo().updateAsync({ ...existing, ...row })
    : await topicRepo().insertAsync({ ...row, createdOnUtc: now() });
  const slug = seName ?? String(systemName).toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const url = await urlRepo().getOneAsync((u) => u.entityName === 'Topic'
    && Number(u.entityId) === Number(saved.id));
  if (url) await urlRepo().updateAsync({ ...url, slug });
  else {
    await urlRepo().insertAsync({
      entityName: 'Topic', entityId: saved.id, slug, isActive: true, languageId: 0, createdOnUtc: now(),
    });
  }
  return {
    ok: true, topic: saved, url: `/${slug}`, seName: slug, embeddedVideo: Boolean(videoUrl),
  };
}

/** What the storefront finds at a topic URL. */
export async function topicForStorefrontAsync({
  systemName, customer = null, storeId = 1, at = new Date(),
}) {
  const topic = await topicRepo().getOneAsync((t) => t.systemName === systemName);
  if (!topic) return { found: false, reason: 'no such page' };
  if (topic.published === false) return { found: false, reason: 'the page is not published' };
  if (!withinWindow(topic, at)) return { found: false, reason: 'the page is outside its availability window' };
  if (topic.limitedToStores?.length && !topic.limitedToStores.map(Number).includes(Number(storeId))) {
    return { found: false, reason: 'the page is limited to another store' };
  }
  if (topic.customerRoles?.length) {
    const roles = (customer?.roles ?? []).map(String);
    if (!topic.customerRoles.some((r) => roles.includes(String(r)))) {
      return { found: false, reason: 'the page is limited to another customer role' };
    }
  }
  const url = await urlRepo().getOneAsync((u) => u.entityName === 'Topic'
    && Number(u.entityId) === Number(topic.id));
  return {
    found: true,
    topic: {
      systemName: topic.systemName,
      title: topic.title,
      body: topic.body,
      pictures: topic.pictures ?? [],
      videoUrl: topic.videoUrl ?? null,
    },
    url: url ? `/${url.slug}` : null,
    includeInSitemap: topic.includeInSitemap === true,
  };
}

/** AC-MKT-007-01-03: a blog post is listed only between its dates. */
export async function saveBlogPostAsync({
  id = null, title, body = '', startDateUtc = null, endDateUtc = null, pictures = [],
  includeInSitemap = true, customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(BLOG_EDIT, customer)) return denied(BLOG_EDIT);
  const existing = id === null ? null : await blogRepo().getByIdAsync(id);
  const row = {
    title, body, startDateUtc, endDateUtc, pictures, includeInSitemap: includeInSitemap !== false, storeId: Number(storeId),
  };
  const saved = existing
    ? await blogRepo().updateAsync({ ...existing, ...row })
    : await blogRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, post: saved };
}

export async function blogAsync({ storeId = 1, at = new Date() } = {}) {
  const rows = await blogRepo().getAllAsync((b) => Number(b.storeId) === Number(storeId));
  return {
    posts: rows.filter((b) => withinWindow(b, at)),
    hidden: rows.filter((b) => !withinWindow(b, at)).map((b) => ({ id: b.id, title: b.title, reason: 'outside its dates' })),
  };
}

/**
 * AC-MKT-007-01-04: news is the bundled Misc.News plugin in 5.00, installed only if a client uses
 * news; an item is listed only while published and between its dates.
 */
export async function saveNewsItemAsync({
  id = null, title, short = '', full = '', published = true, startDateUtc = null,
  endDateUtc = null, customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(NEWS_MANAGE, customer)) return denied(NEWS_MANAGE);
  const existing = id === null ? null : await newsRepo().getByIdAsync(id);
  const row = {
    title,
    short,
    full,
    published: published !== false,
    startDateUtc,
    endDateUtc,
    plugin: 'Nop.Plugin.Misc.News',
    storeId: Number(storeId),
  };
  const saved = existing
    ? await newsRepo().updateAsync({ ...existing, ...row })
    : await newsRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, newsItem: saved, plugin: 'Misc.News (bundled since 5.00)' };
}

export async function newsAsync({ storeId = 1, at = new Date() } = {}) {
  const rows = await newsRepo().getAllAsync((n) => Number(n.storeId) === Number(storeId));
  return {
    items: rows.filter((n) => n.published !== false && withinWindow(n, at)),
    hidden: rows.filter((n) => n.published === false || !withinWindow(n, at))
      .map((n) => ({
        id: n.id,
        title: n.title,
        reason: n.published === false ? 'not published' : 'outside its dates',
      })),
    plugin: 'Misc.News',
  };
}

/** AC-MKT-007-01-05: a topic linked from a native menu. */
export async function saveMenuAsync({
  id = null, name, items = [], customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(MENUS_EDIT, customer)) return denied(MENUS_EDIT);
  const existing = id === null ? null : await menuRepo().getByIdAsync(id);
  const row = { name, items, storeId: Number(storeId) };
  const saved = existing
    ? await menuRepo().updateAsync({ ...existing, ...row })
    : await menuRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, menu: saved };
}

export async function menuAsync({ name, storeId = 1, at = new Date() }) {
  const menu = await menuRepo().getOneAsync((m) => m.name === name
    && Number(m.storeId) === Number(storeId));
  if (!menu) return { found: false };
  const items = [];
  for (const item of menu.items ?? []) {
    if (item.topicSystemName) {
      const opened = await topicForStorefrontAsync({ systemName: item.topicSystemName, storeId, at });
      items.push({
        label: item.label, url: opened.url, opens: opened.found, topic: item.topicSystemName,
      });
      continue;
    }
    items.push({ label: item.label, url: item.url ?? null, opens: true });
  }
  return { found: true, name: menu.name, items };
}

/** AC-MKT-007-01-06: the bundled Misc.Polls plugin counts one vote per customer. */
export async function savePollAsync({
  id = null, name, answers = [], published = true, customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(POLLS_MANAGE, customer)) return denied(POLLS_MANAGE);
  const existing = id === null ? null : await pollRepo().getByIdAsync(id);
  const row = {
    name,
    answers: answers.map((a, index) => ({ id: index + 1, name: a, votes: 0 })),
    published: published !== false,
    plugin: 'Nop.Plugin.Misc.Polls',
    storeId: Number(storeId),
  };
  const saved = existing
    ? await pollRepo().updateAsync({ ...existing, ...row })
    : await pollRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, poll: saved, plugin: 'Misc.Polls (bundled since 5.00)' };
}

export async function voteAsync({
  pollId, answerId, customer = null, storeId = 1,
}) {
  const poll = await pollRepo().getByIdAsync(pollId);
  if (!poll) return { ok: false, message: 'no such poll' };
  if (poll.published === false) return { ok: false, message: 'that poll is not published' };
  if (!customer?.id) return { ok: false, message: 'only a registered shopper votes' };
  const already = await voteRepo().getOneAsync((v) => Number(v.pollId) === Number(pollId)
    && Number(v.customerId) === Number(customer.id));
  if (already) {
    return {
      ok: false, refused: true, alreadyVoted: true, message: 'you have already voted in this poll',
    };
  }
  await voteRepo().insertAsync({
    pollId: Number(pollId), answerId: Number(answerId), customerId: Number(customer.id), createdOnUtc: now(), storeId: Number(storeId),
  });
  const answers = (poll.answers ?? []).map((a) => (Number(a.id) === Number(answerId)
    ? { ...a, votes: Number(a.votes ?? 0) + 1 }
    : a));
  const saved = await pollRepo().updateAsync({ ...poll, answers });
  return {
    ok: true, poll: saved, countedOncePerCustomer: true,
  };
}

/** AC-MKT-007-02-01: the bundled Widgets.Swiper home-page slider. */
export async function saveSlideAsync({
  id = null, picture, title = null, altText = null, link = null, displayOrder = 0,
  customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(MANAGE_WIDGETS, customer)) return denied(MANAGE_WIDGETS);
  const existing = id === null ? null : await slideRepo().getByIdAsync(id);
  const row = {
    picture, title, altText, link, displayOrder: Number(displayOrder), widget: 'Widgets.Swiper', storeId: Number(storeId),
  };
  const saved = existing
    ? await slideRepo().updateAsync({ ...existing, ...row })
    : await slideRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, slide: saved, widget: 'Widgets.Swiper' };
}

export async function deleteSlideAsync({ id, customer = null }) {
  if (!await authorizeAsync(MANAGE_WIDGETS, customer)) return denied(MANAGE_WIDGETS);
  const slide = await slideRepo().getByIdAsync(id);
  if (!slide) return { ok: false, message: 'no such slide' };
  await slideRepo().deleteAsync(id);
  return { ok: true, deleted: true };
}

export async function sliderAsync({ storeId = 1 } = {}) {
  const rows = await slideRepo().getAllAsync((s) => Number(s.storeId) === Number(storeId));
  return rows.slice().sort((a, b) => Number(a.displayOrder) - Number(b.displayOrder));
}

/** AC-MKT-007-03-01: the policy links the footer and the checkout show. */
export async function policyLinksAsync({ storeId = 1, at = new Date() } = {}) {
  const clientTopics = (await getSettingAsync('mkt.policytopics', storeId)) ?? [];
  const wanted = [...NATIVE_POLICY_TOPICS, ...clientTopics];
  const links = [];
  for (const systemName of wanted) {
    const opened = await topicForStorefrontAsync({ systemName, storeId, at });
    links.push({
      systemName, url: opened.url, shown: opened.found, native: NATIVE_POLICY_TOPICS.includes(systemName),
    });
  }
  return {
    footer: links.filter((l) => l.shown),
    checkoutAcceptance: links.find((l) => l.systemName === 'ConditionsOfUse') ?? null,
    missing: links.filter((l) => !l.shown),
  };
}

/** AC-MKT-007-04-01: the FAQ pages of the help menu, each in the sitemap. */
export async function helpPagesAsync({ storeId = 1, at = new Date() } = {}) {
  const menu = await menuAsync({ name: 'Help', storeId, at });
  const rows = [];
  for (const item of menu.items ?? []) {
    if (!item.topic) continue;
    const topic = await topicRepo().getOneAsync((t) => t.systemName === item.topic);
    rows.push({
      label: item.label,
      url: item.url,
      opens: item.opens,
      includeInSitemap: topic?.includeInSitemap === true,
    });
  }
  return { found: menu.found, pages: rows };
}

/** AC-MKT-007-05-01: the onboarding content a newly registered customer sees. */
export async function onboardingContentAsync({
  customer = null, storeId = 1, at = new Date(),
}) {
  const systemNames = (await getSettingAsync('mkt.onboardingtopics', storeId)) ?? [];
  const rows = [];
  for (const systemName of systemNames) {
    const opened = await topicForStorefrontAsync({
      systemName, customer, storeId, at,
    });
    rows.push({ systemName, url: opened.url, shown: opened.found, reason: opened.reason ?? null });
  }
  return {
    shownInMyAccount: rows.filter((r) => r.shown),
    notShown: rows.filter((r) => !r.shown),
    notStatedInSource: systemNames.length ? [] : ['mkt.onboardingtopics'],
  };
}

/* ====================================== PRD-MKT-009 SEO =============================== */

const SEO_KEYS = [
  'seosettings.pagetitleseparator',
  'seosettings.generateproductmetadescription',
  'seosettings.canonicalurlsenabled',
  'seosettings.wwwrequirement',
  'seosettings.opengraphmetatags',
  'seosettings.twittermetatags',
  'seosettings.microdataenabled',
  'seosettings.customheadtags',
];

export async function seoSettingsAsync({ storeId = 1 } = {}) {
  const out = {};
  const notStated = [];
  for (const key of SEO_KEYS) {
    const value = await getSettingAsync(key, storeId);
    out[key.split('.')[1]] = value === undefined ? null : value;
    if (value === undefined || value === null) notStated.push(key);
  }
  return { ...out, notStatedInSource: notStated };
}

/**
 * AC-MKT-009-01-01 and 01-02: the URL name and the page head of an entity. With
 * GenerateProductMetaDescription on and no meta description, one is generated from the short
 * description.
 */
export async function pageHeadAsync({
  entityName, entityId, storeId = 1,
}) {
  const settings = await seoSettingsAsync({ storeId });
  const repoName = {
    Product: 'Product', Category: 'Category', Manufacturer: 'Manufacturer', Topic: 'Topic', BlogPost: 'BlogPost', NewsItem: 'NewsItem',
  }[entityName];
  if (!repoName) return { ok: false, message: `${entityName} carries no URL record` };
  const row = await repository(repoName).getByIdAsync(entityId);
  if (!row) return { ok: false, message: 'no such record' };
  const url = await urlRepo().getOneAsync((u) => u.entityName === entityName
    && Number(u.entityId) === Number(entityId));
  const separator = settings.pagetitleseparator ?? '. ';
  const storeName = await getSettingAsync('storeinformationsettings.storename', storeId);
  let metaDescription = row.metaDescription ?? null;
  let generated = false;
  if (!metaDescription && entityName === 'Product' && settings.generateproductmetadescription === true) {
    metaDescription = String(row.shortDescription ?? '').slice(0, 300);
    generated = true;
  }
  return {
    ok: true,
    url: url ? `/${url.slug}` : null,
    usesTheName: Boolean(url),
    head: {
      title: [row.metaTitle ?? row.name ?? row.title, storeName].filter(Boolean).join(separator),
      description: metaDescription,
      keywords: row.metaKeywords ?? null,
      canonical: settings.canonicalurlsenabled === true && url ? `/${url.slug}` : null,
      openGraph: settings.opengraphmetatags === true
        ? {
          title: row.metaTitle ?? row.name ?? row.title,
          description: metaDescription,
          image: (row.pictures ?? [])[0] ?? null,
        }
        : null,
      twitter: settings.twittermetatags === true
        ? {
          title: row.metaTitle ?? row.name ?? row.title,
          description: metaDescription,
          image: (row.pictures ?? [])[0] ?? null,
        }
        : null,
      microdata: settings.microdataenabled === true && entityName === 'Product'
        ? { '@type': 'Product', name: row.name, offers: { price: row.price } }
        : null,
      customHeadTags: settings.customheadtags ?? null,
    },
    separator,
    metaDescriptionGenerated: generated,
  };
}

/** AC-MKT-009-01-03: generated meta text is offered for review and saved only when staff save. */
export async function generateMetaTextAsync({
  entityName, entityId, field = 'metaTitle', customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(MANAGE_SETTINGS, customer)
    && !await authorizeAsync('Catalog.ProductsCreateEditDelete', customer)) {
    return denied('Catalog.ProductsCreateEditDelete');
  }
  const enabled = await getSettingAsync('artificialintelligencesettings.enabled', storeId);
  const allowed = await getSettingAsync(`artificialintelligencesettings.allow${String(field).toLowerCase()}generation`, storeId);
  if (enabled !== true || allowed !== true) {
    return {
      ok: false,
      generated: null,
      reason: 'generating meta text is not switched on for this client',
      settings: ['artificialintelligencesettings.enabled', `artificialintelligencesettings.allow${String(field).toLowerCase()}generation`],
    };
  }
  const row = await repository(entityName).getByIdAsync(entityId);
  if (!row) return { ok: false, message: 'no such record' };
  const source = `${row.name ?? row.title ?? ''} ${row.shortDescription ?? ''}`.trim();
  const generated = field === 'metaTitle'
    ? String(row.name ?? row.title ?? '').slice(0, 70)
    : source.slice(0, 160);
  const before = row[field] ?? null;
  return {
    ok: true,
    generated,
    forReview: true,
    saved: false,
    currentValue: before,
    note: 'the text is saved only when staff save the record',
  };
}

/** AC-MKT-009-02-01: the sitemap and robots.txt. */
export async function sitemapAsync({ storeId = 1, at = new Date() } = {}) {
  const enabled = await getSettingAsync('sitemapxmlsettings.sitemapxmlenabled', storeId);
  if (enabled !== true) {
    return {
      ok: false, served: false, setting: 'sitemapxmlsettings.sitemapxmlenabled', message: 'the sitemap is not switched on',
    };
  }
  const included = (await getSettingAsync('sitemapxmlsettings.includedentitytypes', storeId))
    ?? ['Product', 'Category', 'Topic'];
  const urls = [];
  for (const entityName of included) {
    const rows = await urlRepo().getAllAsync((u) => u.entityName === entityName && u.isActive !== false);
    for (const url of rows) urls.push({ entityName, loc: `/${url.slug}` });
  }
  const topics = await topicRepo().getAllAsync((t) => t.includeInSitemap === true
    && t.published !== false
    && withinWindow(t, at));
  for (const topic of topics) {
    const url = await urlRepo().getOneAsync((u) => u.entityName === 'Topic'
      && Number(u.entityId) === Number(topic.id));
    if (url && !urls.some((u) => u.loc === `/${url.slug}`)) urls.push({ entityName: 'Topic', loc: `/${url.slug}` });
  }
  return {
    ok: true,
    served: true,
    includedEntityTypes: included,
    urls,
    robotsTxt: (await getSettingAsync('robotstxtsettings.additionsrules', storeId)) ?? 'User-agent: *\nDisallow:',
  };
}

/** AC-MKT-009-02-02: the canonical tag and the www redirect. */
export async function canonicalAsync({
  requestHost, path, storeId = 1,
}) {
  const settings = await seoSettingsAsync({ storeId });
  const requirement = settings.wwwrequirement ?? null;
  const hasWww = String(requestHost ?? '').toLowerCase().startsWith('www.');
  let redirectTo = null;
  if (requirement === 'WithWww' && !hasWww) redirectTo = `https://www.${requestHost}${path}`;
  if (requirement === 'WithoutWww' && hasWww) redirectTo = `https://${String(requestHost).slice(4)}${path}`;
  return {
    canonicalTagPresent: settings.canonicalurlsenabled === true,
    canonical: settings.canonicalurlsenabled === true ? path : null,
    wwwRequirement: requirement,
    redirectTo,
    notStatedInSource: requirement === null ? ['seosettings.wwwrequirement'] : [],
  };
}

/** AC-MKT-009-02-04: the language code in the URL when SEO-friendly language URLs are on. */
export async function languageUrlAsync({ path, languageCode, storeId = 1 }) {
  const on = await getSettingAsync('localizationsettings.seofriendlyurlsforlanguagesenabled', storeId);
  const languages = await repository('Language').getAllAsync((l) => l.published !== false);
  return {
    enabled: on === true,
    url: on === true ? `/${languageCode}${path}` : path,
    indexable: true,
    languages: languages.map((l) => l.uniqueSeoCode ?? l.languageCulture ?? l.name),
  };
}

/* ================================ PRD-MKT-010 tags and social ========================= */

/** AC-MKT-010-01-01 and 01-02: the bundled analytics and pixel widgets. */
export async function tagWidgetsAsync({ storeId = 1, cookieCategoriesAccepted = null } = {}) {
  const active = (await getSettingAsync('widgetsettings.activewidgetsystemnames', storeId)) ?? [];
  const map = (await getSettingAsync('sec.widgetcategorymap', storeId)) ?? {};
  const consentRequired = await getSettingAsync('sec.cookieconsentrequired', storeId);
  const rows = [];
  for (const systemName of ['Widgets.GoogleAnalytics', 'Widgets.FacebookPixel', 'Misc.Omnisend']) {
    const category = map[systemName] ?? null;
    const accepted = cookieCategoriesAccepted === null
      ? true
      : (category === null ? false : cookieCategoriesAccepted.includes(category));
    const gated = consentRequired === true && !accepted;
    rows.push({
      systemName,
      active: active.includes(systemName),
      cookieCategory: category,
      mapped: category !== null,
      rendered: active.includes(systemName) && !gated,
      gatedByConsent: gated,
      gatedBy: 'PRD-SEC-007 IWidgetPluginManager override',
    });
  }
  return {
    widgets: rows,
    googleAnalytics: {
      googleId: await getSettingAsync('googleanalyticssettings.googleid', storeId) ?? null,
      enableEcommerce: await getSettingAsync('googleanalyticssettings.enableecommerce', storeId) === true,
      apiSecretIsSecret: true,
    },
    unmappedNonNecessary: rows.filter((r) => r.active && !r.mapped).map((r) => r.systemName),
    rule: 'BR-MKT-012 / BR-SEC-020',
  };
}

/**
 * AC-MKT-010-01-03: a tag in SeoSettings.CustomHeadTags is rendered on every page whatever the
 * visitor's cookie choice, because the head renders it and not a widget - so BR-MKT-012 allows it
 * only where the country profile needs no consent for it.
 */
export async function customHeadTagsAsync({ storeId = 1 } = {}) {
  const tags = await getSettingAsync('seosettings.customheadtags', storeId);
  const consentRequired = await getSettingAsync('sec.cookieconsentrequired', storeId);
  return {
    tags: tags ?? null,
    renderedOnEveryPage: Boolean(tags),
    gatedByConsent: false,
    renderedBy: '_Root.Head.cshtml AppendHeadCustomParts',
    allowedOnlyWithoutConsentNeed: true,
    consentRequiredForThisProfile: consentRequired === true,
    rule: 'BR-MKT-012',
  };
}

export async function saveCustomHeadTagAsync({
  tag, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(MANAGE_SETTINGS, customer)) return denied(MANAGE_SETTINGS);
  const consentRequired = await getSettingAsync('sec.cookieconsentrequired', storeId);
  const before = await getSettingAsync('seosettings.customheadtags', storeId);
  if (consentRequired === true) {
    return {
      ok: false,
      refused: true,
      rule: 'BR-MKT-012',
      message: 'a tag that needs consent is never put in the custom head tags, which are not gated',
      nothingChanged: true,
    };
  }
  await saveSettingAsync('seosettings.customheadtags', tag, storeId);
  await auditAsync({
    event: 'AUD-MKT-002',
    area: 'MKT',
    feature: 'PRD-MKT-010',
    entity: 'Setting',
    entityId: 'seosettings.customheadtags',
    actor: customer?.email ?? null,
    storeId,
    before: { customHeadTags: before ?? null },
    after: { customHeadTags: tag },
    note: 'custom head tags changed',
  });
  return { ok: true, tag, audit: 'AUD-MKT-002' };
}

/** AC-MKT-010-02-01 and 02-02: the share buttons and the social links. */
export async function socialAsync({ storeId = 1 } = {}) {
  const show = await getSettingAsync('catalogsettings.showsharebutton', storeId);
  const code = await getSettingAsync('catalogsettings.pagesharecode', storeId);
  const links = {};
  for (const key of ['facebooklink', 'twitterlink', 'youtubelink', 'instagramlink']) {
    links[key] = await getSettingAsync(`storeinformationsettings.${key}`, storeId) ?? null;
  }
  return {
    shareButtonsShown: show === true && Boolean(code),
    pageShareCode: code ?? null,
    footerLinks: Object.fromEntries(Object.entries(links).filter(([, v]) => v)),
    notStatedInSource: Object.entries(links).filter(([, v]) => !v).map(([k]) => `storeinformationsettings.${k}`),
  };
}

/**
 * AC-MKT-010-03-01: an order from a campaign link is attributed to the campaign, and the data is
 * available to the RPT-011 dashboard.
 */
export async function attributeOrderAsync({
  orderId, utm = {}, storeId = 1,
}) {
  const order = await repository('Order').getByIdAsync(orderId);
  if (!order) return { ok: false, message: 'no such order' };
  const ecommerce = await getSettingAsync('googleanalyticssettings.enableecommerce', storeId);
  const saved = await repository('CampaignAttribution').insertAsync({
    orderId: Number(orderId),
    utmSource: utm.utm_source ?? null,
    utmMedium: utm.utm_medium ?? null,
    utmCampaign: utm.utm_campaign ?? null,
    revenue: Number(order.total ?? 0),
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    attribution: saved,
    sentToAnalytics: ecommerce === true,
    availableTo: 'PRD-RPT-011 marketing performance dashboard',
  };
}

export const attributionsAsync = () => repository('CampaignAttribution').getAllAsync(() => true);
