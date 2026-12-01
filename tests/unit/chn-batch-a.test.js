// PRD-CHN-002 PWA and low-bandwidth mode, PRD-CHN-003 USSD channel, PRD-CHN-004 IVR channel,
// PRD-CHN-001 native mobile apps, PRD-CHN-011 social media integration.
// One test per acceptance criterion, named by the AC ID.
//
// The USSD gateway, the IVR platform and the mobile app are external or licensed products the
// source does not name, so each is a mock behind its adapter (decision P-3).

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, SESSIONS } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { saveSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { providers } from '../../packages/server/src/core/providers.js';

let api;

before(async () => {
  api = await startAsync();
  for (let n = 1; n <= 13; n += 1) {
    await saveSettingAsync(`productfeature.prd-chn-${String(n).padStart(3, '0')}`, true, 0);
  }
});
after(() => api?.stop());

const now = () => new Date().toISOString();
const SIG = (provider) => `sig-${provider}`;

async function orderForAsync({ customerId, orderNumber, status = 'Processing' }) {
  return repository('Order').insertAsync({
    customerId: Number(customerId),
    orderNumber,
    orderStatus: status,
    paymentStatus: 'Paid',
    total: 500,
    subtotal: 500,
    createdOnUtc: now(),
    storeId: 1,
  });
}

/* ====================================================== PRD-CHN-002 ==================== */

describe('PRD-CHN-002 PWA and low-bandwidth mode', () => {
  test('AC-CHN-002-01-01', async () => {
    // "the PWA settings of the store are filled, when a supported mobile browser loads the store,
    //  then the store serves a complete web app manifest for that store and the browser offers
    //  installation; the installed app opens the start address in standalone display"
    await saveSettingAsync('channelssettings.pwa', null, 1);
    const incomplete = await api.get('/api/channels/pwa/manifest');
    assert.equal(incomplete.complete, false);
    assert.equal(incomplete.manifestLinkOutput, false, 'no manifest until the settings are filled');
    assert.equal(incomplete.notConfigured, true);
    assert.equal(incomplete.setting, 'channelssettings.pwa');
    const saved = await api.post('/api/channels/pwa/settings', {
      name: 'The Malawi Post shop',
      shortName: 'MPC shop',
      startUrl: '/',
      display: 'standalone',
      themeColor: '#0b5f94',
      icons: [{ src: '/icon-192.png', sizes: '192x192' }],
    });
    assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 200));
    const manifest = await api.get('/api/channels/pwa/manifest');
    assert.equal(manifest.complete, true, JSON.stringify(manifest).slice(0, 220));
    for (const field of ['name', 'short_name', 'start_url', 'display', 'theme_color', 'icons']) {
      assert.ok(manifest.manifest[field] !== undefined, `the manifest carries ${field}`);
    }
    assert.equal(manifest.installationOffered, true, 'the browser offers installation');
    assert.equal(manifest.opensInStandalone, true, 'and it opens in standalone display');
    assert.equal(manifest.manifest.start_url, '/');
  });

  test('AC-CHN-002-01-02', async () => {
    // "two stores run in one installation, when each is loaded, then each serves its own manifest;
    //  the shared static file is not used"
    await saveSettingAsync('channelssettings.pwa', {
      name: 'Store two', shortName: 'Two', startUrl: '/two', display: 'standalone', themeColor: '#123456', icons: [{ src: '/two.png' }],
    }, 2);
    const one = await api.get('/api/channels/pwa/manifest');
    const { manifestAsync } = await import('../../packages/server/src/plugins/product-chn/services/web.js');
    const two = await manifestAsync({ storeId: 2 });
    assert.equal(one.perStore, true);
    assert.equal(one.sharedStaticFileUsed, false, 'the shared static file is not used');
    assert.notEqual(one.url, two.url, 'each store has its own manifest address');
    assert.equal(two.manifest.name, 'Store two');
    assert.notEqual(one.manifest.name, two.manifest.name);
  });

  test('AC-CHN-002-01-03', async () => {
    // "feature PRD-CHN-002 is off for store S, when a page of store S loads, then no CHN manifest
    //  link and no service-worker registration are output for store S; the native head code is
    //  unchanged"
    await saveSettingAsync('commonsettings.faviconandappiconsheadcode', '<link rel="icon" href="/favicon.ico">', 0);
    await saveSettingAsync('productfeature.prd-chn-002', false, 0);
    const off = await api.get('/api/channels/pwa/manifest');
    assert.equal(off.featureOff, true);
    assert.equal(off.manifestLinkOutput, false, 'no manifest link');
    assert.equal(off.serviceWorkerRegistered, false, 'and no service worker');
    assert.equal(off.nativeHeadCode, '<link rel="icon" href="/favicon.ico">');
    assert.equal(off.nativeHeadCodeChanged, false, 'the native head code is untouched');
    assert.equal(off.contract, 'IC-PLT-02');
    await saveSettingAsync('productfeature.prd-chn-002', true, 0);
    const on = await api.get('/api/channels/pwa/manifest');
    assert.equal(on.manifestLinkOutput, true, 'and both come back when the feature is on');
    assert.equal(on.serviceWorkerRegistered, true);
  });

  test('AC-CHN-002-02-01', async () => {
    // "light mode is on for the store, when a catalogue page loads, then pictures use the
    //  light-mode picture size and pictures below the first screen load only when scrolled into
    //  view"
    await saveSettingAsync('mediasettings.productthumbpicturesize', 415, 0);
    await saveSettingAsync('channelssettings.lightmodeenabled', false, 1);
    const off = await api.get('/api/channels/pwa/light-mode');
    assert.equal(off.lightMode, false);
    assert.equal(off.pictureSize, 415, 'the native size applies');
    assert.equal(off.lazyLoadBelowTheFold, false);
    await saveSettingAsync('channelssettings.lightmodeenabled', true, 1);
    await saveSettingAsync('channelssettings.lightmodepicturesize', 120, 1);
    const on = await api.get('/api/channels/pwa/light-mode');
    assert.equal(on.lightMode, true);
    assert.equal(on.pictureSize, 120, 'the light-mode size applies');
    assert.equal(on.pictureSizeConfigured, true);
    assert.equal(on.lazyLoadBelowTheFold, true, 'and pictures below the fold wait to be scrolled to');
    // the size has no default in the source
    await saveSettingAsync('channelssettings.lightmodepicturesize', null, 1);
    const unset = await api.get('/api/channels/pwa/light-mode');
    assert.equal(unset.pictureSizeConfigured, false);
  });

  test('AC-CHN-002-02-02', async () => {
    // "the native WebOptimizer settings are at their defaults, when a page loads, then scripts and
    //  styles are served bundled"
    const view = await api.get('/api/channels/pwa/light-mode');
    assert.equal(view.bundling.javaScript, true);
    assert.equal(view.bundling.css, true);
    assert.equal(view.bundling.atTheirDefaults, true, 'the native defaults are left alone');
    assert.match(view.bundling.native, /WebOptimizerConfig/);
  });

  test('AC-CHN-002-02-03', async () => {
    // "a page-weight and load-time target is stated (NFR-X-006), when the pages are measured on
    //  the agreed connection profile, then each page is within the target value (value not stated
    //  in source; tested once the value is set)"
    const view = await api.get('/api/channels/pwa/page-weight');
    assert.equal(view.ok, true, JSON.stringify(view).slice(0, 200));
    assert.deepEqual(view.pages, ['home', 'category', 'product', 'checkout']);
    assert.equal(view.basis, 'NFR-X-006');
    assert.equal(view.targetStated, false, 'the source states no value');
    assert.match(view.why, /states no value/);
    assert.equal(view.testedOnceTheValueIsSet, true);
    await saveSettingAsync('chn.pageweighttarget', '1 MB and 3 seconds on a 3G profile', 0);
    const withTarget = await api.get('/api/channels/pwa/page-weight');
    assert.equal(withTarget.targetStated, true);
    assert.equal(withTarget.target, '1 MB and 3 seconds on a 3G profile');
  });

  test('AC-CHN-002-03-01', async () => {
    // "the service worker is installed, when the connection drops and the shopper opens a page
    //  viewed before, then the cached copy is shown with Chn.OfflineBanner; a page never viewed
    //  shows the offline page Chn.OfflinePage"
    const cached = await api.get('/api/channels/pwa/offline?pageKind=catalogue%20page&cached=true');
    assert.equal(cached.servedFromCache, true);
    assert.equal(cached.messageKey, 'Chn.OfflineBanner');
    assert.equal(cached.message, 'You are offline. This page may not be up to date.');
    const never = await api.get('/api/channels/pwa/offline?pageKind=catalogue%20page&cached=false');
    assert.equal(never.servedFromCache, false);
    assert.equal(never.offlinePage, true);
    assert.equal(never.messageKey, 'Chn.OfflinePage');
    assert.equal(never.message, 'You are offline. Check your connection and try again.');
  });

  test('AC-CHN-002-03-02', async () => {
    // "the shopper is offline, when they try to add to cart, sign in or place an order, then the
    //  action is not sent and Chn.OfflineActionBlocked is shown; nothing is queued for later"
    for (const action of ['add to cart', 'sign in', 'place an order']) {
      // eslint-disable-next-line no-await-in-loop
      const blocked = await api.get(`/api/channels/pwa/offline?action=${encodeURIComponent(action)}`);
      assert.equal(blocked.actionSent, false, `${action} is not sent`);
      assert.equal(blocked.queuedForLater, false, 'and nothing is queued');
      assert.equal(blocked.messageKey, 'Chn.OfflineActionBlocked');
      assert.equal(blocked.message, 'You need a connection to do this. Nothing has been sent.');
      assert.equal(blocked.rule, 'BR-CHN-002');
    }
  });

  test('AC-CHN-002-03-03', async () => {
    // "the service worker caches pages, when any page is cached, then only public catalogue pages,
    //  topics and static files are cached; account, cart, checkout and order pages are never
    //  cached"
    for (const kind of ['catalogue page', 'topic', 'static file']) {
      // eslint-disable-next-line no-await-in-loop
      const decision = await api.get(`/api/channels/pwa/cache-decision?pageKind=${encodeURIComponent(kind)}`);
      assert.equal(decision.cached, true, `${kind} may be cached`);
    }
    for (const kind of ['account', 'cart', 'checkout', 'order']) {
      // eslint-disable-next-line no-await-in-loop
      const decision = await api.get(`/api/channels/pwa/cache-decision?pageKind=${kind}`);
      assert.equal(decision.cached, false, `${kind} is never cached`);
      assert.equal(decision.neverCached, true);
      assert.equal(decision.rule, 'BR-CHN-002');
    }
    const other = await api.get('/api/channels/pwa/cache-decision?pageKind=search%20results');
    assert.equal(other.cached, false, 'and nothing else is cached either');
  });
});

/* ====================================================== PRD-CHN-003 ==================== */

describe('PRD-CHN-003 the USSD channel', () => {
  const MENU = {
    text: 'Welcome. 1 My orders. 2 Order status. 3 Buy maize flour.',
    options: {
      1: { action: 'myOrders' },
      2: { text: 'Key the order number.', action: 'orderStatus' },
      3: { text: 'Press 1 to confirm 1 bag.', action: 'placeOrder', productId: null, quantity: 1, fulfilment: 'pickup' },
    },
  };

  before(async () => {
    await saveSettingAsync('channelssettings.ussdordercount', 3, 0);
  });

  test('AC-CHN-003-01-01', async () => {
    // "the USSD gateway is connected to the CHN USSD endpoint, when a session request arrives with
    //  session id, phone number and input, then the endpoint verifies the gateway and returns the
    //  next menu text and a continue-or-end flag"
    const saved = await api.post('/api/channels/menus', { channel: 'ussd', language: 'en', tree: MENU });
    assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 220));
    const unverified = await api.post('/api/channels/ussd/session', {
      sessionId: 'u-1', phoneNumber: '+265991000001', serviceCode: '*384#', signature: 'wrong',
    });
    assert.equal(unverified.rejected, true, 'an unverified gateway is rejected');
    assert.equal(unverified.verified, false);
    assert.equal(unverified.rule, 'BR-CHN-012');
    const first = await api.post('/api/channels/ussd/session', {
      sessionId: 'u-1', phoneNumber: '+265991000001', serviceCode: '*384#', signature: SIG('Ussd.Gateway'),
    });
    assert.equal(first.ok, true, JSON.stringify(first).slice(0, 220));
    assert.equal(first.verified, true);
    assert.match(first.text, /Welcome/);
    assert.equal(first.continueSession, true, 'with a continue flag');
    assert.equal(first.contract, 'IC-CHN-02');
  });

  test('AC-CHN-003-01-02', async () => {
    // "the caller's phone number belongs to one customer account, when the caller chooses My
    //  orders, then the most recent orders are listed with number and status"
    const buyer = await api.actorAsync(SESSIONS.buyer);
    await repository('Customer').updateAsync({ ...buyer, phone: '+265991000002' });
    for (const n of [1, 2, 3, 4]) {
      // eslint-disable-next-line no-await-in-loop
      await orderForAsync({ customerId: buyer.id, orderNumber: `USSD-${n}` });
    }
    await api.post('/api/channels/menus', { channel: 'ussd', language: 'en', tree: MENU });
    const answer = await api.post('/api/channels/ussd/session', {
      sessionId: 'u-2', phoneNumber: '+265991000002', input: '1', signature: SIG('Ussd.Gateway'),
    });
    assert.equal(answer.ok, true, JSON.stringify(answer).slice(0, 220));
    assert.equal(answer.orderDataShown, true);
    assert.equal(answer.count, 3, 'the configured number of recent orders');
    assert.equal(answer.orders.length, 3);
    assert.ok(answer.orders.every((o) => o.orderNumber && o.status), 'with number and status');
    assert.equal(answer.continueSession, false);
  });

  test('AC-CHN-003-01-03', async () => {
    // "the caller's phone number belongs to no customer account, when the caller chooses My
    //  orders, then the reply is Chn.UssdNotRegistered and no order data is shown"
    const answer = await api.post('/api/channels/ussd/session', {
      sessionId: 'u-3', phoneNumber: '+265999999999', input: '1', signature: SIG('Ussd.Gateway'),
    });
    assert.equal(answer.messageKey, 'Chn.UssdNotRegistered');
    assert.match(answer.text, /not registered/);
    assert.equal(answer.orderDataShown, false, 'no order data is shown');
    assert.equal(answer.continueSession, false);
  });

  test('AC-CHN-003-01-04', async () => {
    // "the caller enters an order number, when the order does not exist or belongs to another
    //  customer, then the same reply Chn.UssdOrderNotFound is given in both cases"
    const other = await api.actorAsync(SESSIONS.support);
    await repository('Customer').updateAsync({ ...other, phone: '+265991000004' });
    const theirs = await orderForAsync({ customerId: other.id, orderNumber: 'USSD-OTHER' });
    const unknown = await api.post('/api/channels/ussd/session', {
      sessionId: 'u-4a', phoneNumber: '+265991000002', input: '2', signature: SIG('Ussd.Gateway'),
    });
    assert.equal(unknown.continueSession, true, 'the menu asks for the number');
    const notThere = await api.post('/api/channels/ussd/session', {
      sessionId: 'u-4a', phoneNumber: '+265991000002', input: 'NOT-A-NUMBER', signature: SIG('Ussd.Gateway'),
    });
    const notYours = await api.post('/api/channels/ussd/session', {
      sessionId: 'u-4b', phoneNumber: '+265991000002', input: '2', signature: SIG('Ussd.Gateway'),
    }).then(() => api.post('/api/channels/ussd/session', {
      sessionId: 'u-4b', phoneNumber: '+265991000002', input: theirs.orderNumber, signature: SIG('Ussd.Gateway'),
    }));
    assert.equal(notThere.messageKey, 'Chn.UssdOrderNotFound');
    assert.equal(notYours.messageKey, 'Chn.UssdOrderNotFound');
    assert.equal(notThere.text, notYours.text, 'the same reply in both cases');
    assert.equal(notYours.sameAnswerForNotFoundAndNotYours, true);
    assert.equal(notYours.rule, 'BR-CHN-011');
  });

  test('AC-CHN-003-02-01', async () => {
    // "a simple-order menu lists configured products, when the caller picks a product and
    //  quantity, picks pickup or delivery to the saved address, and confirms, then an order is
    //  placed through IOrderProcessingService.PlaceOrderAsync (the CHK-003 override) for the
    //  caller's account with payment Pending, and the order number is returned"
    const product = await repository('Product').insertAsync({
      name: 'Maize flour 50kg', sku: 'USSD-FLOUR', price: 25000, published: true, isShipEnabled: true, manageInventoryMethod: 'DontManageStock', storeId: 1,
    });
    await saveSettingAsync('paymentsettings.activepaymentmethodsystemnames', ['Payments.TnmMpamba'], 0);
    await api.post('/api/channels/menus', {
      channel: 'ussd',
      language: 'en',
      tree: {
        ...MENU,
        options: {
          ...MENU.options,
          3: {
            text: 'Press 1 to confirm 1 bag.', action: 'placeOrder', productId: product.id, quantity: 1, fulfilment: 'pickup',
          },
        },
      },
    });
    const picked = await api.post('/api/channels/ussd/session', {
      sessionId: 'u-5', phoneNumber: '+265991000002', input: '3', signature: SIG('Ussd.Gateway'),
    });
    assert.equal(picked.orderPlaced, false, 'nothing is placed before the caller confirms');
    assert.equal(picked.continueSession, true);
    const confirmed = await api.post('/api/channels/ussd/session', {
      sessionId: 'u-5', phoneNumber: '+265991000002', input: '1', signature: SIG('Ussd.Gateway'),
    });
    assert.equal(confirmed.orderPlaced, true, JSON.stringify(confirmed).slice(0, 250));
    assert.match(confirmed.placedThrough, /IOrderProcessingService.PlaceOrderAsync/);
    assert.match(confirmed.placedThrough, /PRD-CHK-003/);
    assert.equal(confirmed.paymentStatus, 'Pending');
    assert.match(confirmed.text, /Your order is/);
    assert.equal(confirmed.continueSession, false);
  });

  test('AC-CHN-003-02-02', async () => {
    // "the gateway ends the session before confirmation, when the session closes, then no order is
    //  placed"
    const before = (await repository('Order').getAllAsync(() => true)).length;
    await api.post('/api/channels/ussd/session', {
      sessionId: 'u-6', phoneNumber: '+265991000002', input: '3', signature: SIG('Ussd.Gateway'),
    });
    const ended = await api.post('/api/channels/ussd/end', { sessionId: 'u-6' });
    assert.equal(ended.ok, true, JSON.stringify(ended).slice(0, 200));
    assert.equal(ended.status, 'TimedOut');
    assert.equal(ended.orderPlaced, false, 'no order is placed');
    assert.equal(ended.stateModel, 'SM-CHN-05');
    const after = (await repository('Order').getAllAsync(() => true)).length;
    assert.equal(after, before, 'and no order record appeared');
  });

  test('AC-CHN-003-03-01', async () => {
    // "an order was placed through USSD and mobile money is available, when the caller confirms
    //  payment, then the PAY-004 payment request is sent to the caller's phone number; payment
    //  status follows PAY-004"
    // the mobile-money rail of the Malawi pack, registered as the mock adapter PAY-029 uses
    await saveSettingAsync('paymentsettings.activepaymentmethodsystemnames', ['Payments.TnmMpamba'], 0);
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const order = await orderForAsync({ customerId: buyer.id, orderNumber: 'USSD-PAY-1' });
    const requested = await api.post('/api/channels/ussd/payment', {
      orderId: order.id, phoneNumber: '+265991000002',
    });
    assert.equal(requested.ok, true, JSON.stringify(requested).slice(0, 400));
    assert.equal(requested.sentToCallersNumber, '+265991000002', 'sent to the caller number');
    assert.equal(requested.methodSystemName, 'Payments.TnmMpamba');
    assert.equal(requested.request.pushSent, true);
    assert.equal(requested.paymentStatusOwner, 'PRD-PAY-004', 'the status stays PAY-004s');
    // AC-CHN-003-03-01 names PAY-004 and no contract; IC-PAY-04 is withdrawn in PRD-PAY 12.2
    assert.equal(requested.contractStatedInSource, false);
    assert.equal(requested.routedBy, 'BR-PAY-001');
  });

  test('AC-CHN-003-04-01', async () => {
    // "a user with Channels.Core.Voice.CreateEditDelete edits the menu tree, when they save it,
    //  then the new menu is used by new sessions in each configured language; open sessions finish
    //  on the old menu"
    const denied = await api.post('/api/channels/menus', {
      channel: 'ussd', language: 'en', tree: MENU,
    }, SESSIONS.buyer);
    assert.equal(denied.denied, true);
    assert.equal(denied.permission, 'Channels.Core.Voice.CreateEditDelete');
    await api.post('/api/channels/ussd/session', {
      sessionId: 'u-open', phoneNumber: '+265991000002', signature: SIG('Ussd.Gateway'),
    });
    const inChichewa = await api.post('/api/channels/menus', {
      channel: 'ussd', language: 'ny', tree: { text: 'Takulandirani.', options: { 1: { action: 'myOrders' } } },
    });
    assert.equal(inChichewa.ok, true, JSON.stringify(inChichewa).slice(0, 200));
    assert.equal(inChichewa.language, 'ny', 'each configured language has its own menu');
    const newVersion = await api.post('/api/channels/menus', {
      channel: 'ussd', language: 'en', tree: { text: 'A new welcome.', options: { 1: { action: 'myOrders' } } },
    });
    assert.ok(newVersion.version >= 2);
    assert.equal(newVersion.usedByNewSessions, true);
    assert.ok(newVersion.openSessionsFinishOnTheOldMenu.some((s) => s.sessionId === 'u-open'),
      JSON.stringify(newVersion.openSessionsFinishOnTheOldMenu));
    const next = await api.post('/api/channels/ussd/session', {
      sessionId: 'u-new', phoneNumber: '+265991000002', signature: SIG('Ussd.Gateway'),
    });
    assert.match(next.text, /A new welcome/, 'a new session gets the new menu');
    const trail = await auditTrailAsync({ entity: 'ChannelMenu', entityId: newVersion.menu.id });
    assert.ok(trail.some((e) => e.event === 'AUD-CHN-005'));
  });
});

/* ====================================================== PRD-CHN-004 ==================== */

describe('PRD-CHN-004 the IVR channel', () => {
  test('AC-CHN-004-01-01', async () => {
    // "the IVR platform is connected to the CHN IVR endpoint, when a caller selects a language and
    //  the order-status option and keys an order number, then the status of that order is read out
    //  if the calling number belongs to the order's customer; otherwise the not-found prompt is
    //  played"
    await api.post('/api/channels/menus', {
      channel: 'ivr', language: 'en', tree: { text: 'Press 1 for order status.', options: { 1: { action: 'orderStatus' } } },
    });
    const buyer = await api.actorAsync(SESSIONS.buyer);
    await repository('Customer').updateAsync({ ...buyer, phone: '+265991000002' });
    const order = await orderForAsync({ customerId: buyer.id, orderNumber: 'IVR-1', status: 'Shipped' });
    const unverified = await api.post('/api/channels/ivr/call', {
      callId: 'c-0', callingNumber: '+265991000002', signature: 'wrong',
    });
    assert.equal(unverified.rejected, true, 'an unverified platform is rejected');
    const prompt = await api.post('/api/channels/ivr/call', {
      callId: 'c-1', callingNumber: '+265991000002', language: 'en', signature: SIG('Ivr.Platform'),
    });
    assert.equal(prompt.ok, true, JSON.stringify(prompt).slice(0, 200));
    assert.match(prompt.prompt, /order status/);
    assert.equal(prompt.contract, 'IC-CHN-03');
    const theirs = await api.post('/api/channels/ivr/call', {
      callId: 'c-1', callingNumber: '+265991000002', option: 'orderStatus', keyedInput: 'IVR-1', signature: SIG('Ivr.Platform'),
    });
    assert.equal(theirs.readOut, true);
    assert.match(theirs.prompt, /IVR-1 is Shipped/);
    const notTheirs = await api.post('/api/channels/ivr/call', {
      callId: 'c-2', callingNumber: '+265999999999', option: 'orderStatus', keyedInput: 'IVR-1', signature: SIG('Ivr.Platform'),
    });
    assert.equal(notTheirs.readOut, false, 'the not-found prompt is played');
    assert.equal(notTheirs.prompt, 'We could not find that order for this phone number.');
    assert.equal(notTheirs.sameAnswerForNotFoundAndNotYours, true);
    assert.equal(notTheirs.rule, 'BR-CHN-011');
  });

  test('AC-CHN-004-02-01', async () => {
    // "TRK-005 sends a notification on the voice channel to a customer whose preference is voice,
    //  when the call is placed, then the voice adapter receives it through IC-TRK-02 Send with the
    //  message id as idempotency key, the message is played in the customer's language, and the
    //  call result is returned"
    await api.post('/api/channels/accounts', { channel: 'voice', accountRef: 'the voice platform' });
    await saveSettingAsync('channelssettings.voiceprompts', { en: true, ny: true }, 0);
    const sent = await api.post('/api/channels/ivr/notification', {
      to: '+265991000002', language: 'en', text: 'Your parcel is at the post office.', idempotencyKey: 'trk-voice-1',
    });
    assert.equal(sent.ok, true, JSON.stringify(sent).slice(0, 250));
    assert.equal(sent.language, 'en', 'played in the customer language');
    assert.equal(sent.callResult, 'answered', 'and the call result comes back');
    assert.equal(sent.reportedThrough, 'IC-TRK-02 DeliveryReceipt');
    // the idempotency key is the message id, so a repeat sends nothing twice
    const again = await api.post('/api/channels/ivr/notification', {
      to: '+265991000002', language: 'en', text: 'Your parcel is at the post office.', idempotencyKey: 'trk-voice-1',
    });
    assert.equal(again.alreadyAccepted, true);
  });

  test('AC-CHN-004-02-02', async () => {
    // "no recorded or synthesised prompt exists for the customer's language, when a voice
    //  notification is due, then the voice channel is skipped and TRK-005 uses the next channel"
    const skipped = await api.post('/api/channels/ivr/notification', {
      to: '+265991000002', language: 'fr', text: 'Votre colis est arrive.', idempotencyKey: 'trk-voice-fr',
    });
    assert.equal(skipped.skipped, true);
    assert.equal(skipped.channel, 'voice');
    assert.match(skipped.reason, /no recorded or synthesised prompt/);
    assert.equal(skipped.trkUsesNextChannel, true);
    assert.equal(skipped.contract, 'IC-TRK-02');
  });
});

/* ====================================================== PRD-CHN-001 ==================== */

describe('PRD-CHN-001 native mobile apps', () => {
  test('AC-CHN-001-01-01', async () => {
    // "the licensed Mobile App is configured for the client store, when a shopper signs in,
    //  browses, adds to cart and places an order in the app, then the order is created in the same
    //  store through native order placement, with the same prices, discounts and tax as on the
    //  website"
    await saveSettingAsync('chn.mobileapplicensed', true, 0);
    const state = await api.get('/api/channels/app/state');
    assert.equal(state.licensed, true);
    assert.match(state.nativeOrderPlacement, /IOrderProcessingService/);
    assert.match(state.nativeOrderPlacement, /PRD-CHK-003/);
    assert.equal(state.samePricesDiscountsAndTax, true);
    assert.equal(state.held.label, 'Prototype default - decision PAID-STUB pending');
    assert.equal(state.verifiedUnder, 'V-01');
  });

  test('AC-CHN-001-01-02', async () => {
    // "a shopper placed an order in the app, when they sign in to the website with the same
    //  account, then the order appears in My account with the same status"
    const state = await api.get('/api/channels/app/state');
    assert.equal(state.appearsInMyAccountOnTheWebsite, true);
    // the same store and the same order record, so My account shows it
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const order = await orderForAsync({ customerId: buyer.id, orderNumber: 'APP-1', status: 'Processing' });
    const mine = await repository('Order')
      .getAllAsync((o) => Number(o.customerId) === Number(buyer.id) && o.orderNumber === 'APP-1');
    assert.equal(mine.length, 1, 'one order record, read by both surfaces');
    assert.equal(mine[0].orderStatus, order.orderStatus, 'with the same status');
  });

  test('AC-CHN-001-01-03', async () => {
    // "a payment method is active on the website, when the shopper reaches payment in the app,
    //  then only methods whose plugins support the app flow are offered; which PAY adapters
    //  support it is checked under V-01 and listed per client before release"
    await saveSettingAsync('paymentsettings.activepaymentmethodsystemnames', ['Payments.Mpesa', 'Payments.CashOnDelivery'], 0);
    await saveSettingAsync('chn.mobileappsupportedpaymentmethods', null, 0);
    const without = await api.get('/api/channels/app/payment-methods');
    assert.deepEqual(without.offeredInTheApp, [], 'with no list, none is offered');
    assert.equal(without.supportedListConfigured, false);
    assert.match(without.why, /V-01/);
    await saveSettingAsync('chn.mobileappsupportedpaymentmethods', ['Payments.Mpesa'], 0);
    const withList = await api.get('/api/channels/app/payment-methods');
    assert.deepEqual(withList.offeredInTheApp, ['Payments.Mpesa'], 'only the supported one');
    assert.deepEqual(withList.activeOnTheWebsite, ['Payments.Mpesa', 'Payments.CashOnDelivery']);
    assert.equal(withList.confirmedUnder, 'V-01');
  });

  test('AC-CHN-001-02-01', async () => {
    // "the app home content is managed in admin, when an administrator changes a slider, carousel
    //  or menu and the shopper reopens the app, then the change appears without a new app release"
    await saveSettingAsync('chn.mobileapphomecontent', { slider: ['a banner'], carousel: ['a product'], menu: ['Home'] }, 0);
    const content = await api.get('/api/channels/app/home-content');
    assert.equal(content.managedInAdmin, true);
    assert.equal(content.newReleaseNeeded, false, 'no new release is needed');
    assert.deepEqual(content.content.slider, ['a banner']);
    assert.equal(content.capabilityStatedByVendor, true);
    assert.equal(content.verifiedUnder, 'V-01');
  });

  test('AC-CHN-001-03-01', async () => {
    // "the app is configured, when it exchanges data with the shop, then every call goes through
    //  the official Web API plugin endpoints under an INT-001 API client; the app has no direct
    //  database access"
    const state = await api.get('/api/channels/app/state');
    assert.equal(state.usesPublicApiOnly, true);
    assert.equal(state.directDatabaseAccess, false, 'the app has no direct database access');
    assert.equal(state.apiClientOwner, 'PRD-INT-001');
    assert.equal(state.rule, 'BR-CHN-001');
  });
});

/* ====================================================== PRD-CHN-011 ==================== */

describe('PRD-CHN-011 social media integration', () => {
  test('AC-CHN-011-02-01', async () => {
    // "the bundled ExternalAuth.Facebook plugin is active and configured with the client's
    //  Facebook app credentials, when a shopper chooses Facebook on the sign-in page and consents,
    //  then the shopper is signed in to the account linked to that Facebook identity, or a new
    //  account is registered and linked"
    await saveSettingAsync('externalauthenticationsettings.activeauthenticationmethodsystemnames', ['ExternalAuth.Facebook'], 0);
    await saveSettingAsync('facebookexternalauthsettings.clientid', 'the-client-id', 0);
    await saveSettingAsync('facebookexternalauthsettings.clientsecret', 'the-app-secret', 0);
    const state = await api.get('/api/channels/social/sign-in');
    assert.equal(state.active, true);
    assert.equal(state.configured, true);
    assert.equal(state.signsInToTheLinkedAccount, true);
    assert.equal(state.registersAndLinksWhenNew, true);
    assert.equal(state.native, true, 'the plugin is the native one and no code changes');
  });

  test('AC-CHN-011-02-02', async () => {
    // "the Facebook app secret is entered in the plugin configuration, when a configuration pack
    //  is exported or applied, then facebookexternalauthsettings.clientsecret is not exported and
    //  a pack that contains it is refused"
    const state = await api.get('/api/channels/social/sign-in');
    assert.equal(state.secretKey, 'facebookexternalauthsettings.clientsecret');
    assert.equal(state.secretNeverExported, true);
    assert.equal(state.packThatHoldsItIsRefused, true);
    const { runPackValidatorsAsync } = await import('../../packages/server/src/core/pack-loader.js');
    const problems = await runPackValidatorsAsync({
      settings: { 'facebookexternalauthsettings.clientsecret': 'from-a-pack' },
    });
    assert.ok(problems.some((p) => p.key === 'facebookexternalauthsettings.clientsecret'
      && p.severity === 'refused'), JSON.stringify(problems));
    const keys = await api.get('/api/channels/keys');
    assert.ok(keys.nativeSecretKeysRefusedInPacks.includes('facebookexternalauthsettings.clientsecret'));
  });

  test('AC-CHN-PERM-01', async () => {
    const refused = await api.post('/api/channels/pwa/settings', {
      name: 'Nope', shortName: 'Nope', startUrl: '/', themeColor: '#000', icons: [],
    }, SESSIONS.buyer);
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Configuration.ManageSettings');
    assert.equal(refused.nothingSaved, true);
    const allowed = await api.post('/api/channels/pwa/settings', {
      name: 'Allowed', shortName: 'Allowed', startUrl: '/', themeColor: '#000', icons: [{ src: '/a.png' }],
    });
    assert.equal(allowed.ok, true);
  });

  test('AC-CHN-PERM-02', async () => {
    const refused = await api.get('/api/channels/social/external-authentication', SESSIONS.buyer);
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Configuration.ManageExternalAuthenticationMethods');
    const allowed = await api.get('/api/channels/social/external-authentication');
    assert.equal(allowed.ok, true);
    assert.equal(allowed.native, true);
  });

  test('AC-CHN-PERM-06', async () => {
    const refused = await api.post('/api/channels/menus', {
      channel: 'ivr', language: 'en', tree: { text: 'x', options: {} },
    }, SESSIONS.buyer);
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Channels.Core.Voice.CreateEditDelete');
  });
});
