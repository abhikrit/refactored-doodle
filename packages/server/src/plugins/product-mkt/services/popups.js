// PRD-MKT-006 on-site pop-ups. SM-MKT-03, BR-MKT-006.
//
// BR-MKT-006: a pop-up is shown only if every rule matches - page, role, store, language,
// schedule and frequency - and its newsletter form uses the native subscription with its
// activation e-mail.
// BR-SEC-020 / BR-MKT-012: consent gating is the SEC-007 IWidgetPluginManager override's, not
// MKT's: a pop-up whose widget is mapped to a cookie category the visitor has not accepted is
// never loaded.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { providers } from '../../../core/providers.js';

const now = () => new Date().toISOString();
const popupRepo = () => repository('Popup');
const impressionRepo = () => repository('PopupImpression');

export const POPUPS_VIEW = 'Marketing.Engagement.Popups.View';
export const POPUPS_EDIT = 'Marketing.Engagement.Popups.CreateEditDelete';

/** SM-MKT-03. */
export const POPUP_STATE = {
  draft: 'Draft', active: 'Active', inactive: 'Inactive', expired: 'Expired',
};

/** The widget zone the pop-up is rendered in. */
export const WIDGET_ZONE = 'body_end_html_tag_before';
export const WIDGET_SYSTEM_NAME = 'Widgets.MktPopup';

/** The page rules a pop-up can carry. */
export const PAGE_RULES = ['home page', 'category pages', 'product pages', 'cart', 'every page'];

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

export async function savePopupAsync({
  id = null, name, content = {}, pageRules = ['every page'], roleIds = [], storeIds = [],
  startsOnUtc = null, endsOnUtc = null, frequencyDays = null, hasNewsletterForm = false,
  customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(POPUPS_EDIT, customer)) return denied(POPUPS_EDIT);
  const outside = pageRules.filter((r) => !PAGE_RULES.includes(r));
  if (outside.length) {
    return {
      ok: false, refused: true, message: `${outside.join(', ')} is not a page rule`, pageRules: PAGE_RULES,
    };
  }
  if (!content || !Object.keys(content).length) {
    return { ok: false, refused: true, message: 'a pop-up carries content in at least one language' };
  }
  const existing = id === null ? null : await popupRepo().getByIdAsync(id);
  const row = {
    name,
    content,
    pageRules,
    roleIds: roleIds.map(String),
    storeIds: storeIds.map(Number),
    startsOnUtc,
    endsOnUtc,
    frequencyDays: frequencyDays === null ? null : Number(frequencyDays),
    hasNewsletterForm: hasNewsletterForm === true,
    status: existing?.status ?? POPUP_STATE.draft,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await popupRepo().updateAsync({ ...existing, ...row })
    : await popupRepo().insertAsync({ ...row, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-MKT-002',
    area: 'MKT',
    feature: 'PRD-MKT-006',
    entity: 'Popup',
    entityId: saved.id,
    actor: customer?.email ?? (system ? 'system' : null),
    storeId,
    before: existing ? { name: existing.name, status: existing.status } : null,
    after: { name: saved.name, status: saved.status },
    note: existing ? 'pop-up changed' : 'pop-up created',
  });
  return {
    ok: true,
    popup: saved,
    state: saved.status,
    frequencyStated: row.frequencyDays !== null,
    notStatedInSource: row.frequencyDays === null ? ['the frequency in days is a setting with no default'] : [],
  };
}

/** SM-MKT-03: activate, deactivate, and expiry when the schedule end passes. */
export async function setPopupStateAsync({
  id, state, customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(POPUPS_EDIT, customer)) return denied(POPUPS_EDIT);
  const popup = await popupRepo().getByIdAsync(id);
  if (!popup) return { ok: false, message: 'no such pop-up' };
  const allowed = {
    [POPUP_STATE.draft]: [POPUP_STATE.active],
    [POPUP_STATE.inactive]: [POPUP_STATE.active],
    [POPUP_STATE.active]: [POPUP_STATE.inactive, POPUP_STATE.expired],
    [POPUP_STATE.expired]: [],
  };
  if (!(allowed[popup.status] ?? []).includes(state)) {
    return {
      ok: false,
      refused: true,
      rule: 'SM-MKT-03',
      message: `${popup.status} to ${state} is not an allowed transition`,
      nothingChanged: true,
    };
  }
  const saved = await popupRepo().updateAsync({ ...popup, status: state });
  await auditAsync({
    event: 'AUD-MKT-002',
    area: 'MKT',
    feature: 'PRD-MKT-006',
    entity: 'Popup',
    entityId: id,
    actor: customer?.email ?? 'system',
    storeId,
    before: { status: popup.status },
    after: { status: state },
    note: `pop-up ${state.toLowerCase()}`,
  });
  return { ok: true, popup: saved, state };
}

export async function popupsAsync({ customer = null, storeId = null } = {}) {
  if (customer !== null && !await authorizeAsync(POPUPS_VIEW, customer)) return denied(POPUPS_VIEW);
  return popupRepo().getAllAsync((p) => (storeId === null ? true : Number(p.storeId) === Number(storeId)));
}

/** The schedule sweep: an Active pop-up past its end date becomes Expired. */
export async function runPopupScheduleTaskAsync({ at = new Date() } = {}) {
  const active = await popupRepo().getAllAsync((p) => p.status === POPUP_STATE.active
    && p.endsOnUtc
    && new Date(p.endsOnUtc) <= at);
  const expired = [];
  for (const popup of active) {
    expired.push(await setPopupStateAsync({ id: popup.id, state: POPUP_STATE.expired, system: true }));
  }
  return { ok: true, expired: expired.length };
}

/**
 * AC-MKT-006-01-01 to 01-06: what the widget renders for one page view. Every rule must match,
 * the frequency is per visitor, a language without its own content falls back to the default
 * language, and SEC-007 decides whether the widget may load at all.
 */
export async function popupForPageAsync({
  page = 'home page', visitorId = null, customer = null, languageId = null,
  defaultLanguageId = null, storeId = 1, at = new Date(), cookieCategoriesAccepted = null,
}) {
  const widgetActive = (await getSettingAsync('widgetsettings.activewidgetsystemnames', storeId)) ?? [];
  const mapped = await widgetConsentAsync({ storeId });
  // BR-SEC-020: the SEC-007 override does not load a widget whose category was not accepted
  if (mapped.consentRequired && cookieCategoriesAccepted !== null
    && !cookieCategoriesAccepted.includes(mapped.category)) {
    return {
      shown: false,
      reason: `the ${mapped.category} cookie category was not accepted`,
      rule: 'BR-SEC-020',
      gatedBy: 'PRD-SEC-007 IWidgetPluginManager override',
      widgetLoaded: false,
    };
  }
  const candidates = await popupRepo().getAllAsync((p) => p.status === POPUP_STATE.active);
  const rejected = [];
  for (const popup of candidates) {
    if (popup.storeIds?.length && !popup.storeIds.map(Number).includes(Number(storeId))) {
      rejected.push({ id: popup.id, reason: 'another store' });
      continue;
    }
    if (!popup.pageRules.includes('every page') && !popup.pageRules.includes(page)) {
      rejected.push({ id: popup.id, reason: `not shown on ${page}` });
      continue;
    }
    const from = popup.startsOnUtc ? new Date(popup.startsOnUtc) : null;
    const to = popup.endsOnUtc ? new Date(popup.endsOnUtc) : null;
    if ((from && at < from) || (to && at > to)) {
      rejected.push({ id: popup.id, reason: 'outside its schedule' });
      continue;
    }
    if (popup.roleIds?.length) {
      const roles = (customer?.roles ?? []).map(String);
      if (!popup.roleIds.some((r) => roles.includes(String(r)))) {
        rejected.push({ id: popup.id, reason: 'the customer is not in its role' });
        continue;
      }
    }
    if (popup.frequencyDays !== null && visitorId) {
      const closed = await impressionRepo().getAllAsync((i) => Number(i.popupId) === Number(popup.id)
        && i.visitorId === visitorId
        && i.closedOnUtc);
      const last = closed.map((i) => new Date(i.closedOnUtc).getTime()).sort().pop() ?? null;
      if (last && at.getTime() - last < Number(popup.frequencyDays) * 86400000) {
        rejected.push({ id: popup.id, reason: `it was closed less than ${popup.frequencyDays} days ago` });
        continue;
      }
    }
    const wanted = languageId === null ? null : String(languageId);
    const fallback = defaultLanguageId === null ? null : String(defaultLanguageId);
    const content = (wanted && popup.content[wanted])
      ?? (fallback && popup.content[fallback])
      ?? Object.values(popup.content)[0];
    const languageUsed = wanted && popup.content[wanted]
      ? wanted
      : (fallback && popup.content[fallback] ? fallback : Object.keys(popup.content)[0]);
    await impressionRepo().insertAsync({
      popupId: popup.id, visitorId, shownOnUtc: now(), closedOnUtc: null, storeId: Number(storeId),
    });
    return {
      shown: true,
      popup: {
        id: popup.id, name: popup.name, hasNewsletterForm: popup.hasNewsletterForm === true,
      },
      content,
      languageUsed,
      fellBackToDefaultLanguage: Boolean(wanted) && !popup.content[wanted],
      zone: WIDGET_ZONE,
      widget: WIDGET_SYSTEM_NAME,
      widgetActive: widgetActive.includes(WIDGET_SYSTEM_NAME),
      // NFR-X-005: the pop-up closes with Escape and its close button is reachable by Tab
      keyboard: { closesOnEscape: true, closeButtonTabbable: true },
      rejected,
    };
  }
  return { shown: false, reason: 'no pop-up matches every rule', rejected };
}

export async function closePopupAsync({ popupId, visitorId, storeId = 1 }) {
  const shown = (await impressionRepo().getAllAsync((i) => Number(i.popupId) === Number(popupId)
    && i.visitorId === visitorId
    && !i.closedOnUtc)).pop();
  if (!shown) return { ok: false, message: 'that pop-up was not shown to this visitor' };
  const saved = await impressionRepo().updateAsync({ ...shown, closedOnUtc: now() });
  const popup = await popupRepo().getByIdAsync(popupId);
  return {
    ok: true,
    impression: saved,
    notShownAgainUntil: popup?.frequencyDays
      ? new Date(Date.now() + Number(popup.frequencyDays) * 86400000).toISOString()
      : null,
    storeId: Number(storeId),
  };
}

/** AC-MKT-006-02-01: the newsletter form of a pop-up uses the native subscription flow. */
export async function popupSubscribeAsync({
  popupId, email, visitorId = null, storeId = 1,
}) {
  const popup = await popupRepo().getByIdAsync(popupId);
  if (!popup) return { ok: false, message: 'no such pop-up' };
  if (popup.hasNewsletterForm !== true) {
    return { ok: false, message: 'that pop-up carries no newsletter form' };
  }
  const { subscribeAsync } = await import('./campaigns.js');
  const subscribed = await subscribeAsync({ email, storeId });
  if (subscribed.ok !== true) return subscribed;
  const shown = (await impressionRepo().getAllAsync((i) => Number(i.popupId) === Number(popupId)
    && i.visitorId === visitorId)).pop();
  if (shown) await impressionRepo().updateAsync({ ...shown, subscribedOnUtc: now() });
  return {
    ok: true,
    state: subscribed.state,
    activationSent: subscribed.activationSent,
    messageKey: 'Mkt.PopupSubscribed',
    message: resource('Mkt.PopupSubscribed'),
  };
}

/** The pop-up impression and sign-up report of section 14.1. */
export async function popupReportAsync({ customer = null } = {}) {
  if (customer !== null && !await authorizeAsync(POPUPS_VIEW, customer)) return denied(POPUPS_VIEW);
  const popups = await popupRepo().getAllAsync(() => true);
  const impressions = await impressionRepo().getAllAsync(() => true);
  return {
    ok: true,
    report: 'Pop-up impressions and sign-ups',
    rows: popups.map((p) => ({
      id: p.id,
      name: p.name,
      status: p.status,
      shown: impressions.filter((i) => Number(i.popupId) === Number(p.id)).length,
      closed: impressions.filter((i) => Number(i.popupId) === Number(p.id) && i.closedOnUtc).length,
      signedUp: impressions.filter((i) => Number(i.popupId) === Number(p.id) && i.subscribedOnUtc).length,
    })),
  };
}

/** The SEC-007 widget-category map row of this widget (BR-MKT-012). */
export async function widgetConsentAsync({ storeId = 1 } = {}) {
  const map = (await getSettingAsync('sec.widgetcategorymap', storeId)) ?? {};
  const required = await getSettingAsync('sec.cookieconsentrequired', storeId);
  const [sec] = providers('IC-SEC-05');
  return {
    widget: WIDGET_SYSTEM_NAME,
    category: map[WIDGET_SYSTEM_NAME] ?? 'marketing',
    mapped: Object.prototype.hasOwnProperty.call(map, WIDGET_SYSTEM_NAME),
    consentRequired: required === true,
    gatedBy: 'PRD-SEC-007 IWidgetPluginManager override',
    secHostInstalled: Boolean(sec),
    rule: 'BR-SEC-020 / BR-MKT-012',
  };
}
