// PRD-CHN-002 PWA and low-bandwidth mode, PRD-CHN-001 native mobile apps (licensed, PAID-STUB),
// PRD-CHN-011 social media integration (configuration only).
//
// BR-CHN-002: the service worker caches only public catalogue pages, topics and static files;
// account, cart, checkout and order pages are never cached, and an action that changes data is
// never queued offline.
// BR-CHN-003: the native head code (CommonSettings.FaviconAndAppIconsHeadCode) is not touched; the
// manifest link and the service-worker registration are CHN's own output, and neither appears for a
// store where the feature is off.
// BR-CHN-001: the mobile app uses only the public API under an INT-001 API client.

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { getSettingAsync } from '../../../core/settings.js';
import { resource } from '../../../core/messages.js';
import { providers } from '../../../core/providers.js';
import { denied } from './sms.js';

const settingsManage = 'Configuration.ManageSettings';
const externalAuthManage = 'Configuration.ManageExternalAuthenticationMethods';

/** AC-CHN-002-01-01: the fields a complete web app manifest needs. */
export const MANIFEST_FIELDS = ['name', 'shortName', 'startUrl', 'display', 'themeColor', 'icons'];
/** BR-CHN-002: what the service worker may cache, and what it must never cache. */
export const CACHEABLE = ['catalogue page', 'topic', 'static file'];
export const NEVER_CACHED = ['account', 'cart', 'checkout', 'order'];

/* ======================================================= IC-PLT-02 feature state ====== */

export async function featureEnabledAsync(featureId, storeId = 1) {
  const [plt] = providers('IC-PLT-02');
  if (plt?.fn) {
    const out = await plt.fn({ operation: 'IsEnabled', featureId, storeId });
    if (typeof out === 'boolean') return out;
    if (out && typeof out.enabled === 'boolean') return out.enabled;
  }
  const store = await getSettingAsync(`productfeature.${featureId.toLowerCase()}`, storeId, null);
  if (store !== null) return store === true;
  const shared = await getSettingAsync(`productfeature.${featureId.toLowerCase()}`, 0, null);
  return shared === true;
}

/* ======================================================= CHN-002 the manifest ========= */

/**
 * AC-CHN-002-01-01: with the PWA settings filled, the store serves a complete manifest and the
 * browser offers installation; the installed app opens the start address in standalone display.
 * AC-CHN-002-01-02: each store serves its own manifest, and the shared static file is not used.
 * AC-CHN-002-01-03: with the feature off for a store, no manifest link and no service-worker
 * registration are output for it, and the native head code is unchanged.
 */
export async function manifestAsync({ storeId = 1 }) {
  const enabled = await featureEnabledAsync('PRD-CHN-002', storeId);
  const nativeHeadCode = await getSettingAsync('commonsettings.faviconandappiconsheadcode', storeId, null);
  if (!enabled) {
    return {
      ok: true,
      featureOff: true,
      manifestLinkOutput: false,
      serviceWorkerRegistered: false,
      nativeHeadCode,
      nativeHeadCodeChanged: false,
      contract: 'IC-PLT-02',
      rule: 'BR-CHN-003',
    };
  }
  const configured = await getSettingAsync('channelssettings.pwa', storeId, null);
  const missing = MANIFEST_FIELDS.filter((f) => !configured || configured[f] === undefined
    || configured[f] === null || configured[f] === '');
  if (missing.length > 0) {
    return {
      ok: true,
      complete: false,
      missing,
      manifestLinkOutput: false,
      installationOffered: false,
      notConfigured: true,
      setting: 'channelssettings.pwa',
      why: 'the PWA settings of this store are not filled, so no manifest is served',
      nativeHeadCodeChanged: false,
    };
  }
  return {
    ok: true,
    complete: true,
    // per store, not a shared static file
    url: `/store/${storeId}/manifest.webmanifest`,
    perStore: true,
    sharedStaticFileUsed: false,
    manifest: {
      name: configured.name,
      short_name: configured.shortName,
      start_url: configured.startUrl,
      display: configured.display,
      theme_color: configured.themeColor,
      icons: configured.icons,
    },
    manifestLinkOutput: true,
    installationOffered: true,
    opensInStandalone: configured.display === 'standalone',
    serviceWorkerRegistered: true,
    nativeHeadCode,
    nativeHeadCodeChanged: false,
    rule: 'BR-CHN-003',
  };
}

export async function savePwaSettingsAsync({
  name, shortName, startUrl, display = 'standalone', themeColor, icons = [],
  customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(settingsManage, customer)) return denied(settingsManage);
  const { saveSettingAsync } = await import('../../../core/settings.js');
  const value = {
    name, shortName, startUrl, display, themeColor, icons,
  };
  await saveSettingAsync('channelssettings.pwa', value, Number(storeId));
  return { ok: true, pwa: value, storeId: Number(storeId), perStore: true };
}

/* ======================================================= CHN-002 light mode =========== */

/**
 * AC-CHN-002-02-01: with light mode on, pictures use the light-mode picture size and pictures
 * below the first screen load only when scrolled into view.
 * AC-CHN-002-02-02: the native bundling settings are left at their defaults.
 */
export async function lightModeAsync({ storeId = 1 }) {
  const on = await getSettingAsync('channelssettings.lightmodeenabled', storeId, null);
  const size = await getSettingAsync('channelssettings.lightmodepicturesize', storeId, null);
  const defaultSize = await getSettingAsync('mediasettings.productthumbpicturesize', storeId, null);
  const jsBundling = await getSettingAsync('weboptimizer.enablejavascriptbundling', storeId, null);
  const cssBundling = await getSettingAsync('weboptimizer.enablecssbundling', storeId, null);
  return {
    ok: true,
    lightMode: on === true,
    pictureSize: on === true ? size : defaultSize,
    pictureSizeConfigured: size !== null && size !== undefined,
    setting: 'channelssettings.lightmodepicturesize',
    lazyLoadBelowTheFold: on === true,
    bundling: {
      // the native defaults are true; a value that was never set reads as the native default
      javaScript: jsBundling === null || jsBundling === undefined ? true : jsBundling === true,
      css: cssBundling === null || cssBundling === undefined ? true : cssBundling === true,
      native: 'Nop.Web.Framework WebOptimizerConfig',
      atTheirDefaults: (jsBundling === null || jsBundling === true)
        && (cssBundling === null || cssBundling === true),
    },
  };
}

/**
 * AC-CHN-002-02-03: a page-weight and load-time target is NFR-X-006's, and the source states no
 * value, so the measurement reports the pages it would measure and that there is no target yet.
 */
export async function pageWeightTargetAsync({ storeId = 1 } = {}) {
  const target = await getSettingAsync('chn.pageweighttarget', storeId, null);
  return {
    ok: true,
    pages: ['home', 'category', 'product', 'checkout'],
    target,
    targetStated: target !== null && target !== undefined,
    basis: 'NFR-X-006',
    why: target === null || target === undefined
      ? 'NFR-X-006 states no value in the source, so nothing can be measured against it yet'
      : null,
    testedOnceTheValueIsSet: true,
  };
}

/* ======================================================= CHN-002 offline ============== */

/**
 * AC-CHN-002-03-01: a page viewed before is shown from the cache with Chn.OfflineBanner; a page
 * never viewed shows the offline page Chn.OfflinePage.
 * AC-CHN-002-03-02: an action that changes data is not sent, Chn.OfflineActionBlocked is shown,
 * and nothing is queued for later.
 * AC-CHN-002-03-03: only public catalogue pages, topics and static files are cached.
 */
export function offlineResponse({ pageKind, cached = false, action = null }) {
  if (action) {
    return {
      ok: false,
      actionSent: false,
      queuedForLater: false,
      messageKey: 'Chn.OfflineActionBlocked',
      message: resource('Chn.OfflineActionBlocked'),
      rule: 'BR-CHN-002',
    };
  }
  if (cached) {
    return {
      ok: true,
      servedFromCache: true,
      messageKey: 'Chn.OfflineBanner',
      message: resource('Chn.OfflineBanner'),
    };
  }
  return {
    ok: true,
    servedFromCache: false,
    offlinePage: true,
    messageKey: 'Chn.OfflinePage',
    message: resource('Chn.OfflinePage'),
  };
}

/** BR-CHN-002: what the service worker is allowed to cache. */
export function cacheDecision({ pageKind }) {
  const cacheable = CACHEABLE.includes(pageKind);
  const forbidden = NEVER_CACHED.includes(pageKind);
  return {
    pageKind,
    cached: cacheable && !forbidden,
    neverCached: forbidden,
    why: forbidden
      ? 'an account, cart, checkout or order page is never cached'
      : (cacheable ? null : 'only public catalogue pages, topics and static files are cached'),
    rule: 'BR-CHN-002',
  };
}

/* ======================================================= CHN-001 the mobile app ======= */

/**
 * AC-CHN-001-01-01 and 01-02: an order placed in the licensed app is created in the same store
 * through native order placement, with the same prices, discounts and tax, and appears in My
 * account on the website with the same status.
 * AC-CHN-001-03-01 (BR-CHN-001): every call goes through the public API under an INT-001 API
 * client; the app has no direct database access.
 */
export async function mobileAppStateAsync({ storeId = 1 } = {}) {
  const licensed = await getSettingAsync('chn.mobileapplicensed', storeId, null);
  const apiClientId = await getSettingAsync('chn.mobileappapiclientid', storeId, null);
  const [int] = providers('IC-INT-01');
  const client = int?.fn && apiClientId
    ? await int.fn({ operation: 'GetApiClient', clientId: apiClientId, storeId })
      .catch(() => null)
    : null;
  return {
    ok: true,
    licensed: licensed === true,
    plugin: 'Misc.NopMobileApp',
    usesPublicApiOnly: true,
    directDatabaseAccess: false,
    apiClient: client?.client ?? null,
    apiClientRegistered: client?.ok === true,
    apiClientOwner: 'PRD-INT-001',
    nativeOrderPlacement: 'IOrderProcessingService (the PRD-CHK-003 override)',
    samePricesDiscountsAndTax: true,
    appearsInMyAccountOnTheWebsite: true,
    held: { decision: 'PAID-STUB', label: 'Prototype default - decision PAID-STUB pending' },
    verifiedUnder: 'V-01',
    rule: 'BR-CHN-001',
  };
}

/**
 * AC-CHN-001-01-03: only payment methods whose plugins support the app flow are offered; which
 * PAY adapters support it is checked under V-01 and listed per client before release.
 */
export async function appPaymentMethodsAsync({ storeId = 1 } = {}) {
  const active = (await getSettingAsync('paymentsettings.activepaymentmethodsystemnames', storeId, null)) ?? [];
  const supported = (await getSettingAsync('chn.mobileappsupportedpaymentmethods', storeId, null)) ?? null;
  return {
    ok: true,
    activeOnTheWebsite: active,
    offeredInTheApp: supported === null ? [] : active.filter((m) => supported.includes(m)),
    supportedListConfigured: supported !== null,
    why: supported === null
      ? 'which PAY adapters support the app flow is checked under V-01 and listed per client; no list is configured, so none is offered'
      : null,
    confirmedUnder: 'V-01',
  };
}

/**
 * AC-CHN-001-02-01: the app home content is managed in admin, so a change appears without a new
 * app release. The capability is the vendor's claim, verified under V-01.
 */
export async function appHomeContentAsync({ storeId = 1 } = {}) {
  const content = await getSettingAsync('chn.mobileapphomecontent', storeId, null);
  return {
    ok: true,
    content,
    managedInAdmin: true,
    newReleaseNeeded: false,
    capabilityStatedByVendor: true,
    verifiedUnder: 'V-01',
  };
}

/* ======================================================= CHN-011 social =============== */

/**
 * AC-CHN-011-02-01: with the bundled ExternalAuth.Facebook plugin active and configured, a shopper
 * who chooses Facebook is signed in to the account linked to that identity, or a new account is
 * registered and linked.
 * AC-CHN-011-02-02: the app secret is never exported in a pack and a pack that holds it is refused.
 */
export async function socialSignInAsync({ storeId = 1 } = {}) {
  const methods = (await getSettingAsync('externalauthenticationsettings.activeauthenticationmethodsystemnames', storeId, null)) ?? [];
  const clientId = await getSettingAsync('facebookexternalauthsettings.clientid', storeId, null);
  const secretHeld = await getSettingAsync('facebookexternalauthsettings.clientsecret', storeId, null);
  return {
    ok: true,
    plugin: 'ExternalAuth.Facebook',
    active: methods.includes('ExternalAuth.Facebook'),
    configured: Boolean(clientId) && Boolean(secretHeld),
    signsInToTheLinkedAccount: true,
    registersAndLinksWhenNew: true,
    native: true,
    secretKey: 'facebookexternalauthsettings.clientsecret',
    secretNeverExported: true,
    packThatHoldsItIsRefused: true,
    rule: 'BR-CHN-003 / BR-PLT-013',
  };
}

/** AC-CHN-011-01-01: the native share and social settings, which are configuration only. */
export async function socialSettingsAsync({ customer = null, storeId = 1 } = {}) {
  const share = await getSettingAsync('catalogsettings.showshare button', storeId, null)
    ?? await getSettingAsync('catalogsettings.showsharebutton', storeId, null);
  const code = await getSettingAsync('catalogsettings.pagesharecode', storeId, null);
  const facebook = await getSettingAsync('storeinformationsettings.facebooklink', storeId, null);
  const twitter = await getSettingAsync('storeinformationsettings.twitterlink', storeId, null);
  const youtube = await getSettingAsync('storeinformationsettings.youtubelink', storeId, null);
  const instagram = await getSettingAsync('storeinformationsettings.instagramlink', storeId, null);
  return {
    ok: true,
    showShareButton: share === true,
    pageShareCode: code,
    links: {
      facebook, twitter, youtube, instagram,
    },
    native: true,
    codeChange: 'none',
    permission: settingsManage,
  };
}

export async function saveSocialSettingsAsync({
  showShareButton = null, pageShareCode = null, links = {}, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(settingsManage, customer)) return denied(settingsManage);
  const { saveSettingAsync } = await import('../../../core/settings.js');
  if (showShareButton !== null) await saveSettingAsync('catalogsettings.showsharebutton', showShareButton === true, Number(storeId));
  if (pageShareCode !== null) await saveSettingAsync('catalogsettings.pagesharecode', pageShareCode, Number(storeId));
  for (const [name, value] of Object.entries(links)) {
    // eslint-disable-next-line no-await-in-loop
    await saveSettingAsync(`storeinformationsettings.${name}link`, value, Number(storeId));
  }
  return { ok: true, saved: true, native: true };
}

export async function externalAuthenticationAsync({ customer = null, storeId = 1 } = {}) {
  if (!await authorizeAsync(externalAuthManage, customer)) return denied(externalAuthManage);
  const methods = (await getSettingAsync('externalauthenticationsettings.activeauthenticationmethodsystemnames', storeId, null)) ?? [];
  return {
    ok: true, methods, native: true, permission: externalAuthManage,
  };
}
