// PRD-SRC-021 Web analytics: the two bundled widgets (Google Analytics with its e-commerce
// events, and the Facebook Pixel), the native search-term statistics behind the admin
// popular-search-terms report, and the consent gate that decides whether either script loads.
//
// BR-SEC-020 (PRD-SEC-007 owns it): nothing but a necessary cookie is set before the visitor has
// chosen, and a widget whose cookie category has not been accepted is not rendered. This module
// asks that service rather than keeping a second consent rule.
// BR-SEC-021: the bundled Widgets.GoogleAnalytics sends order events server-side from event
// consumers with no per-visitor check, so GoogleAnalyticsSettings.EnableEcommerce stays false
// unless the country privacy profile says consent is not needed. PRD-SEC-007 guards the setting;
// this module only reads it.
//
// The analytics property itself is an external system, so both widgets talk to the mocks of P-3
// behind the adapter interface. The measurement key (GoogleAnalyticsSettings.ApiSecret) is a
// secret: it is never returned by any read here and never travels in a configuration pack
// (BR-PLT-013 - the pack loader refuses a key whose last segment ends in "secret").

import { repository } from '../../../core/repository.js';
import { getSettingAsync, saveSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { isWidgetActiveAsync } from '../../product-sec/services/consent.js';
import { popularSearchTermsAsync } from './shopper.js';

const pixelRepo = () => repository('FacebookPixelConfiguration');
const now = () => new Date().toISOString();

export const GA_WIDGET = 'Widgets.GoogleAnalytics';
export const PIXEL_WIDGET = 'Widgets.FacebookPixel';

/** The e-commerce events the bundled plugin sends (GA4 names). */
export const ECOMMERCE_EVENTS = ['view_item', 'add_to_cart', 'purchase'];
/** The pixel events the bundled plugin sends. */
export const PIXEL_EVENTS = ['PageView', 'ViewContent', 'AddToCart', 'AddToWishlist', 'InitiateCheckout', 'Search', 'Purchase'];

const adapterAsync = async (systemName) => {
  const { mockRegistry } = await import('@product/mocks');
  return mockRegistry[systemName] ?? null;
};

/* ============================================ the configuration ================= */

/**
 * AC-SRC-021-01-01, 01-03 and 01-04: what the two widgets are configured with, and which of
 * their scripts this visitor's cookie choice allows. The measurement key is never returned.
 */
export async function analyticsConfigurationAsync({
  visitorId = null, customer = null, storeId = 1,
}) {
  const googleId = (await getSettingAsync('googleanalyticssettings.googleid', storeId)) ?? '';
  const enableEcommerce = await getSettingAsync('googleanalyticssettings.enableecommerce', storeId) === true;
  const apiSecret = (await getSettingAsync('googleanalyticssettings.apisecret', storeId)) ?? '';
  const pixel = (await pixelRepo().getAllAsync((p) => Number(p.storeId ?? storeId) === Number(storeId)))[0] ?? null;

  const gaGate = await isWidgetActiveAsync({
    systemName: GA_WIDGET, visitorId, customerId: customer?.id ?? null, storeId,
  });
  const pixelGate = await isWidgetActiveAsync({
    systemName: PIXEL_WIDGET, visitorId, customerId: customer?.id ?? null, storeId,
  });

  const scripts = [];
  const withheld = [];
  const ga = {
    widget: GA_WIDGET,
    configured: googleId !== '',
    googleId: googleId === '' ? null : googleId,
    enableEcommerce,
    measurementKeySet: apiSecret !== '',
    cookieCategory: 'analytics',
  };
  const fb = {
    widget: PIXEL_WIDGET,
    configured: Boolean(pixel?.pixelId) && pixel?.enabled !== false,
    pixelId: pixel?.pixelId ?? null,
    cookieCategory: 'marketing',
  };
  if (ga.configured) {
    (gaGate.active ? scripts : withheld).push({
      widget: GA_WIDGET, src: `https://www.googletagmanager.com/gtag/js?id=${googleId}`, category: 'analytics',
    });
  }
  if (fb.configured) {
    (pixelGate.active ? scripts : withheld).push({
      widget: PIXEL_WIDGET, src: 'https://connect.facebook.net/en_US/fbevents.js', category: 'marketing',
    });
  }
  return {
    ok: true,
    googleAnalytics: ga,
    facebookPixel: fb,
    scripts,
    withheld,
    consent: { analytics: gaGate.active === true, marketing: pixelGate.active === true },
    rule: 'BR-SEC-020',
    note: 'the measurement key is never returned by this read (BR-PLT-013)',
  };
}

/** The Facebook Pixel configuration row, which the bundled plugin keeps per store. */
export async function savePixelConfigurationAsync({
  id = null, pixelId, enabled = true, events = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync('Configuration.ManageWidgets', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Configuration.ManageWidgets',
      message: 'Access denied: Configuration.ManageWidgets is required.',
      nothingChanged: true,
    };
  }
  if (!pixelId) return { ok: false, message: 'the pixel needs its id' };
  const existing = id
    ? await pixelRepo().getByIdAsync(Number(id))
    : (await pixelRepo().getAllAsync((p) => Number(p.storeId ?? storeId) === Number(storeId)))[0] ?? null;
  const row = {
    pixelId: String(pixelId),
    enabled: enabled !== false,
    events: events ?? PIXEL_EVENTS,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await pixelRepo().updateAsync({ ...existing, ...row })
    : await pixelRepo().insertAsync({ ...row, createdOnUtc: now() });
  // the SRC chapter declares AUD-SRC-001 and AUD-SRC-002 only, so no audit code is invented
  // here: the write itself is recorded by the PRD-SEC-004 repository decorator
  return { ok: true, configuration: saved, recordedBy: 'the PRD-SEC-004 repository decorator' };
}

/** The Google Analytics property, set by a user who holds Configuration.ManageWidgets. */
export async function saveGoogleAnalyticsAsync({
  googleId = null, apiSecret = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync('Configuration.ManageWidgets', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Configuration.ManageWidgets',
      message: 'Access denied: Configuration.ManageWidgets is required.',
      nothingChanged: true,
    };
  }
  if (googleId !== null) await saveSettingAsync('googleanalyticssettings.googleid', String(googleId), storeId);
  if (apiSecret !== null) await saveSettingAsync('googleanalyticssettings.apisecret', String(apiSecret), storeId);
  return {
    ok: true,
    googleIdSet: googleId !== null,
    measurementKeySet: apiSecret !== null && String(apiSecret) !== '',
    enableEcommerceOwnedBy: 'PRD-SEC-007 (BR-SEC-021)',
    note: 'EnableEcommerce is set through the PRD-SEC-007 action filter, not here',
  };
}

/* ============================================ the events ======================= */

/**
 * AC-SRC-021-01-01: one e-commerce event. It is sent only when the property is configured, the
 * visitor's cookie choice allows analytics, and - for the server-side order event - the native
 * EnableEcommerce setting is on.
 */
export async function trackEcommerceEventAsync({
  event, payload = {}, visitorId = null, customer = null, storeId = 1, serverSide = false,
}) {
  if (!ECOMMERCE_EVENTS.includes(event)) {
    return { ok: false, sent: false, message: `${event} is not an e-commerce event of the bundled widget` };
  }
  const configuration = await analyticsConfigurationAsync({ visitorId, customer, storeId });
  const ga = configuration.googleAnalytics;
  if (!ga.configured) {
    return {
      ok: true, sent: false, event, reason: 'the analytics property is not configured (GoogleId is empty)',
    };
  }
  if (serverSide === true && ga.enableEcommerce !== true) {
    return {
      ok: true,
      sent: false,
      event,
      reason: 'server-side e-commerce events are off (GoogleAnalyticsSettings.EnableEcommerce)',
      setting: 'googleanalyticssettings.enableecommerce',
      rule: 'BR-SEC-021',
    };
  }
  if (serverSide !== true && configuration.consent.analytics !== true) {
    return {
      ok: true,
      sent: false,
      event,
      reason: 'the visitor has not accepted analytics cookies',
      rule: 'BR-SEC-020',
    };
  }
  const adapter = await adapterAsync(GA_WIDGET);
  if (!adapter) return { ok: false, sent: false, event, message: 'the analytics mock is not installed' };
  const answer = await adapter.sendEventAsync({
    event,
    measurementId: ga.googleId,
    serverSide: serverSide === true,
    payload,
  });
  return {
    ok: true,
    sent: answer?.accepted === true,
    event,
    through: GA_WIDGET,
    response: answer,
    serverSide: serverSide === true,
  };
}

/** AC-SRC-021-01-03: one pixel event, gated on the marketing cookie category. */
export async function trackPixelEventAsync({
  event, payload = {}, visitorId = null, customer = null, storeId = 1,
}) {
  const configuration = await analyticsConfigurationAsync({ visitorId, customer, storeId });
  const fb = configuration.facebookPixel;
  if (!fb.configured) {
    return { ok: true, sent: false, event, reason: 'the pixel is not configured' };
  }
  if (configuration.consent.marketing !== true) {
    return {
      ok: true, sent: false, event, reason: 'the visitor has not accepted marketing cookies', rule: 'BR-SEC-020',
    };
  }
  if (!PIXEL_EVENTS.includes(event)) {
    return { ok: false, sent: false, event, message: `${event} is not a pixel event of the bundled widget` };
  }
  const adapter = await adapterAsync(PIXEL_WIDGET);
  if (!adapter) return { ok: false, sent: false, event, message: 'the pixel mock is not installed' };
  const answer = await adapter.sendEventAsync({ event, pixelId: fb.pixelId, payload });
  return {
    ok: true, sent: answer?.accepted === true, event, through: PIXEL_WIDGET, response: answer,
  };
}

/* ============================================ the report ======================= */

/**
 * AC-SRC-021-01-02: the native popular-search-terms report. The rows are the SearchTerm rows the
 * search path writes, counted by keyword for this store.
 */
export async function searchTermReportAsync({ customer = null, storeId = 1 }) {
  if (!await authorizeAsync('Configuration.ManageSettings', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Configuration.ManageSettings',
      message: 'Access denied: Configuration.ManageSettings is required.',
      terms: [],
    };
  }
  const report = await popularSearchTermsAsync({ storeId });
  return {
    ok: true,
    terms: report.terms,
    includesDeleted: report.includesDeleted,
    native: true,
    screen: 'Reports > Popular search terms (native)',
    service: 'SearchTermService.GetStatsAsync',
  };
}
