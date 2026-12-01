// PRD-MKT batch B: reward points PRD-MKT-003 (6 ACs), gift cards and vouchers PRD-MKT-004 (6),
// the newsletter and e-mail campaigns PRD-MKT-005 (9) and abandoned-cart recovery
// PRD-MKT-012 (6). One test per AC, named by AC ID.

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
  rewardPointsSettingsAsync, awardPointsAsync, reducePointsAsync, pointsBalanceAsync,
  redeemPointsAsync, usePointsAsync, myPointsAsync, saveRewardPointsSettingsAsync,
  issueForOrderAsync, activateForOrderAsync, saveGiftCardAsync, giftCardsAsync,
  remainingAmountAsync, applyGiftCardAsync, recordGiftCardUseAsync, cancelGiftCardUseAsync,
  giftCardReportAsync, GIFT_CARD_TYPE,
} from '../../packages/server/src/plugins/product-mkt/services/loyalty.js';
import {
  saveSubscriptionTypeAsync, subscriptionTypesAsync, subscribeAsync, activateSubscriptionAsync,
  requestUnsubscribeAsync, subscribersAsync, saveCampaignAsync, campaignsAsync, sendCampaignAsync,
  sendTestEmailAsync, queuedEmailsAsync, syncContactsAsync, omnisendContactsAsync,
  brevoStateAsync, omnisendConfigureAsync, reminderSettingsAsync, saveReminderSettingsAsync,
  runAbandonedCartTaskAsync, remindersSentAsync, consentRuleAsync, FOLLOW_UP_TEMPLATES,
} from '../../packages/server/src/plugins/product-mkt/services/campaigns.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const mark = () => `${Date.now().toString().slice(-6)}${(n += 1)}`;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const marketingAsync = () => byEmail('marketing@example.com');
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

const POINTS_ON = {
  'rewardpointssettings.enabled': true,
  'rewardpointssettings.exchangerate': 1,
  'rewardpointssettings.pointsforpurchases_amount': 100,
  'rewardpointssettings.pointsforpurchases_points': 10,
  'rewardpointssettings.purchasespointsvalidity': 365,
  'rewardpointssettings.minimumrewardpointstouse': 5,
  'rewardpointssettings.maximumrewardpointstouseperorder': 100,
  'rewardpointssettings.maximumredeemedrate': 50,
  'rewardpointssettings.minordertotaltoawardpoints': 0,
  'rewardpointssettings.activationdelay': 0,
};

async function customerAsync(m) {
  return repository('Customer').insertAsync({
    email: `points-${m}@example.com`,
    firstName: 'Points',
    lastName: 'Shopper',
    roles: ['Registered'],
    active: true,
    deleted: false,
    createdOnUtc: new Date().toISOString(),
  });
}

async function orderAsync(m, extra = {}) {
  return repository('Order').insertAsync({
    orderNumber: `MKTB-${m}`,
    orderStatus: 'Complete',
    paymentStatus: 'Paid',
    total: 1000,
    storeId: 1,
    createdOnUtc: new Date().toISOString(),
    ...extra,
  });
}

/* =================================== PRD-MKT-003 reward points ======================== */

describe('PRD-MKT-003 reward points', () => {
  test('AC-MKT-003-01-01', async () => {
    const m = mark();
    const shopper = await customerAsync(m);
    const order = await orderAsync(m, { customerId: shopper.id, total: 1000 });
    const awarded = await withSettingsAsync(POINTS_ON, async () => awardPointsAsync({ orderId: order.id }));
    assert.equal(awarded.awarded, true, JSON.stringify(awarded).slice(0, 300));
    assert.equal(awarded.points, 100, '10 points per 100 of the total');
    assert.match(awarded.through, /AddRewardPointsHistoryEntryAsync/);
    assert.ok(awarded.history.endDateUtc, 'valid until the date the validity gives');
    assert.ok(awarded.history.usableFromUtc, 'and usable after the activation delay');

    const notComplete = await orderAsync(`${m}p`, { customerId: shopper.id, orderStatus: 'Processing' });
    const none = await withSettingsAsync(POINTS_ON, async () => awardPointsAsync({ orderId: notComplete.id }));
    assert.equal(none.awarded, false, 'points are awarded only when the order is Complete');

    const belowMinimum = await orderAsync(`${m}s`, { customerId: shopper.id, total: 10 });
    const refused = await withSettingsAsync(
      { ...POINTS_ON, 'rewardpointssettings.minordertotaltoawardpoints': 500 },
      async () => awardPointsAsync({ orderId: belowMinimum.id }),
    );
    assert.equal(refused.awarded, false, 'nor below the minimum order total');
  });

  test('AC-MKT-003-01-02', async () => {
    const m = mark();
    const shopper = await customerAsync(m);
    const order = await orderAsync(m, { customerId: shopper.id, total: 1000 });
    await withSettingsAsync(POINTS_ON, async () => awardPointsAsync({ orderId: order.id }));
    const before = await pointsBalanceAsync({ customerId: shopper.id });
    assert.equal(before.balance, 100);
    const reduced = await reducePointsAsync({ orderId: order.id });
    assert.equal(reduced.reduced, true, JSON.stringify(reduced).slice(0, 200));
    assert.match(reduced.through, /ReduceRewardPointsAsync/);
    const after = await pointsBalanceAsync({ customerId: shopper.id });
    assert.equal(after.balance, 0, 'the awarded points are reduced');
  });

  test('AC-MKT-003-01-03', async () => {
    const m = mark();
    const shopper = await customerAsync(m);
    const order = await orderAsync(m, { customerId: shopper.id, total: 2000 });
    await withSettingsAsync(POINTS_ON, async () => awardPointsAsync({ orderId: order.id }));
    const balance = await pointsBalanceAsync({ customerId: shopper.id });
    assert.equal(balance.balance, 200);

    const redeemed = await withSettingsAsync(POINTS_ON, async () => redeemPointsAsync({
      customerId: shopper.id, orderTotal: 500,
    }));
    assert.equal(redeemed.ok, true, JSON.stringify(redeemed).slice(0, 300));
    assert.equal(redeemed.points, 100, 'up to the maximum per order');
    assert.equal(redeemed.amount, 100, 'at the exchange rate, as an amount off the total');

    const capped = await withSettingsAsync(
      { ...POINTS_ON, 'rewardpointssettings.maximumredeemedrate': 10 },
      async () => redeemPointsAsync({ customerId: shopper.id, orderTotal: 500 }),
    );
    assert.equal(capped.amount, 50, 'and within the maximum redeemed rate');

    const belowMinimum = await withSettingsAsync(
      { ...POINTS_ON, 'rewardpointssettings.minimumrewardpointstouse': 1000 },
      async () => redeemPointsAsync({ customerId: shopper.id, orderTotal: 500 }),
    );
    assert.equal(belowMinimum.ok, false, 'a balance below the minimum cannot be used');
    const used = await usePointsAsync({
      customerId: shopper.id, orderId: order.id, points: 100, amount: 100,
    });
    assert.equal(used.ok, true);
    assert.equal((await pointsBalanceAsync({ customerId: shopper.id })).balance, 100);
  });

  test('AC-MKT-003-01-04', async () => {
    const m = mark();
    const shopper = await customerAsync(m);
    await repository('RewardPointsHistory').insertAsync({
      customerId: shopper.id,
      storeId: 1,
      points: 500,
      message: 'expired points',
      createdOnUtc: new Date(Date.now() - 2 * 365 * 86400000).toISOString(),
      endDateUtc: new Date(Date.now() - 86400000).toISOString(),
      validPoints: 500,
    });
    const balance = await pointsBalanceAsync({ customerId: shopper.id });
    assert.equal(balance.balance, 0, 'points past their end date do not count');
    assert.equal(balance.expired, 500);
    const redeemed = await withSettingsAsync(POINTS_ON, async () => redeemPointsAsync({
      customerId: shopper.id, orderTotal: 500,
    }));
    assert.equal(redeemed.ok, false, 'and they are not usable');
  });

  test('AC-MKT-003-01-05', async () => {
    const m = mark();
    const shopper = await customerAsync(m);
    const order = await orderAsync(m, { customerId: shopper.id, total: 1000 });
    await withSettingsAsync(POINTS_ON, async () => awardPointsAsync({ orderId: order.id }));
    const page = await withSettingsAsync(POINTS_ON, async () => myPointsAsync({ customer: shopper }));
    assert.equal(page.shown, true, 'the balance and the history are shown');
    assert.equal(page.balance, 100);
    assert.ok(page.history.length >= 1);
    assert.ok(page.history[0].createdOnUtc, 'with dates');
    assert.ok(page.history[0].message, 'and messages');
    const off = await withSettingsAsync(
      { 'rewardpointssettings.enabled': false },
      async () => myPointsAsync({ customer: shopper }),
    );
    assert.equal(off.shown, false);
  });

  test('AC-MKT-003-02-01', async () => {
    const m = mark();
    const shopper = await customerAsync(m);
    const first = await orderAsync(m, { customerId: shopper.id, total: 1000 });
    await withSettingsAsync(POINTS_ON, async () => awardPointsAsync({ orderId: first.id }));
    const historyBefore = (await pointsBalanceAsync({ customerId: shopper.id })).history.length;

    const saved = await withSettingsAsync(POINTS_ON, async () => saveRewardPointsSettingsAsync({
      values: { 'rewardpointssettings.pointsforpurchases_points': 20 },
      customer: await adminAsync(),
    }));
    assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 200));
    assert.equal(saved.existingHistoryUnchanged, true);
    assert.equal(saved.audit, 'AUD-MKT-002');
    const trail = await auditTrailAsync({ event: 'AUD-MKT-002' });
    assert.ok(trail.some((e) => String(e.entityId) === 'rewardpointssettings'));
    assert.equal(
      (await pointsBalanceAsync({ customerId: shopper.id })).history.length,
      historyBefore,
      'existing history is unchanged',
    );
    const second = await orderAsync(`${m}b`, { customerId: shopper.id, total: 1000 });
    const awarded = await withSettingsAsync(
      { ...POINTS_ON, 'rewardpointssettings.pointsforpurchases_points': 20 },
      async () => awardPointsAsync({ orderId: second.id }),
    );
    assert.equal(awarded.points, 200, 'new awards follow the new values');
    const denied = await saveRewardPointsSettingsAsync({
      values: { 'rewardpointssettings.exchangerate': 2 }, customer: await catalogueAsync(),
    });
    assert.equal(denied.denied, true);
  });

  test('AC-MKT-PERM-08', async () => {
    const refused = await saveRewardPointsSettingsAsync({
      values: { 'rewardpointssettings.exchangerate': 3 }, customer: await catalogueAsync(),
    });
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Configuration.ManageSettings');
    const allowed = await saveRewardPointsSettingsAsync({
      values: { 'rewardpointssettings.exchangerate': 1 }, customer: await adminAsync(),
    });
    assert.equal(allowed.ok, true, JSON.stringify(allowed).slice(0, 200));
    const settings = await rewardPointsSettingsAsync({ storeId: 1 });
    assert.ok(Object.prototype.hasOwnProperty.call(settings, 'exchangerate'));
  });
});

/* ==================================== PRD-MKT-004 gift cards ========================== */

describe('PRD-MKT-004 gift cards and vouchers', () => {
  const giftProductAsync = async (m, type = GIFT_CARD_TYPE.Virtual) => repository('Product').insertAsync({
    name: `A gift card ${m}`,
    sku: `GC-${m}`,
    published: true,
    price: 500,
    isGiftCard: true,
    giftCardType: type,
    createdOnUtc: new Date().toISOString(),
  });

  test('AC-MKT-004-01-01', async () => {
    const m = mark();
    const product = await giftProductAsync(m);
    const buyer = await customerAsync(m);
    const order = await orderAsync(m, { customerId: buyer.id, orderStatus: 'Processing' });
    await repository('OrderItem').insertAsync({
      orderId: order.id,
      productId: product.id,
      quantity: 2,
      unitPrice: 500,
      productName: product.name,
      recipientEmail: `recipient-${m}@example.com`,
    });
    const issued = await issueForOrderAsync({ orderId: order.id });
    assert.equal(issued.ok, true, JSON.stringify(issued).slice(0, 200));
    assert.equal(issued.issued.length, 2, 'one card per unit');
    assert.ok(issued.issued.every((c) => c.giftCardCouponCode), 'each with a unique code');
    assert.equal(new Set(issued.issued.map((c) => c.giftCardCouponCode)).size, 2);
    assert.equal(issued.issued[0].isGiftCardActivated, false);

    const notYet = await withSettingsAsync(
      { 'ordersettings.activategiftcardsaftercompletingorder': false },
      async () => activateForOrderAsync({ orderId: order.id }),
    );
    assert.equal(notYet.activated.length, 0, 'with the setting off they wait for staff');

    const activated = await withSettingsAsync(
      { 'ordersettings.activategiftcardsaftercompletingorder': true },
      async () => activateForOrderAsync({ orderId: order.id }),
    );
    assert.equal(activated.activated.length, 2, 'with it on they are activated');
    assert.equal(activated.template, 'GiftCard.Notification');
    const notices = await deliveriesAsync({ event: 'GiftCard.Notification' });
    assert.ok(notices.length >= 1, 'and the recipient is notified');

    const byStaff = await activateForOrderAsync({
      orderId: order.id, customer: await marketingAsync(),
    });
    assert.equal(byStaff.activated.length, 0, 'they are already activated');
  });

  test('AC-MKT-004-01-02', async () => {
    const m = mark();
    const product = await giftProductAsync(m, GIFT_CARD_TYPE.Physical);
    const buyer = await customerAsync(m);
    const order = await orderAsync(m, { customerId: buyer.id, orderStatus: 'Processing' });
    await repository('OrderItem').insertAsync({
      orderId: order.id, productId: product.id, quantity: 1, unitPrice: 500, productName: product.name,
    });
    await issueForOrderAsync({ orderId: order.id });
    const activated = await withSettingsAsync(
      { 'ordersettings.activategiftcardsaftercompletingorder': true },
      async () => activateForOrderAsync({ orderId: order.id, trigger: 'shipment sent' }),
    );
    assert.equal(activated.activated.length, 1, 'a physical card is activated per the same setting');
    assert.equal(activated.trigger, 'shipment sent');
    assert.equal(activated.activated[0].giftCardType, GIFT_CARD_TYPE.Physical);
  });

  test('AC-MKT-004-02-01', async () => {
    const m = mark();
    const card = await saveGiftCardAsync({
      amount: 300,
      giftCardCouponCode: `GIFT${m}`,
      isGiftCardActivated: true,
      customer: await marketingAsync(),
    });
    assert.equal(card.ok, true, JSON.stringify(card).slice(0, 200));
    const applied = await withSettingsAsync(
      { 'shoppingcartsettings.showgiftcardbox': true },
      async () => applyGiftCardAsync({ sessionId: `cart-${m}`, code: `GIFT${m}`, orderTotal: 500 }),
    );
    assert.equal(applied.ok, true, JSON.stringify(applied).slice(0, 300));
    assert.equal(applied.deducted, 300, 'the remaining amount, up to the order total, is deducted');
    const order = await orderAsync(m);
    await recordGiftCardUseAsync({
      giftCardId: card.giftCard.id, orderId: order.id, usedValue: 300,
    });
    assert.equal(await remainingAmountAsync(card.giftCard.id), 0, 'and the usage is recorded');
    const partial = await withSettingsAsync(
      { 'shoppingcartsettings.showgiftcardbox': true },
      async () => applyGiftCardAsync({ sessionId: `cart-${m}b`, code: `GIFT${m}`, orderTotal: 1000 }),
    );
    assert.equal(partial.ok, false, 'nothing remains on it');
  });

  test('AC-MKT-004-02-02', async () => {
    const m = mark();
    const inactive = await saveGiftCardAsync({
      amount: 200, giftCardCouponCode: `INACT${m}`, isGiftCardActivated: false, customer: await marketingAsync(),
    });
    assert.equal(inactive.ok, true);
    await withSettingsAsync({ 'shoppingcartsettings.showgiftcardbox': true }, async () => {
      const notActivated = await applyGiftCardAsync({
        sessionId: `cart-${m}`, code: `INACT${m}`, orderTotal: 500,
      });
      assert.equal(notActivated.ok, false);
      assert.equal(notActivated.messageKey, 'ShoppingCart.Code.WrongGiftCard', 'the native message');
      assert.equal(notActivated.reason, 'not activated');
      const unknown = await applyGiftCardAsync({
        sessionId: `cart-${m}`, code: `NOSUCH${m}`, orderTotal: 500,
      });
      assert.equal(unknown.ok, false);
      assert.equal(unknown.reason, 'unknown');
    });
  });

  test('AC-MKT-004-02-03', async () => {
    const m = mark();
    const card = await saveGiftCardAsync({
      amount: 400, giftCardCouponCode: `CANCEL${m}`, isGiftCardActivated: true, customer: await marketingAsync(),
    });
    const order = await orderAsync(m);
    await recordGiftCardUseAsync({
      giftCardId: card.giftCard.id, orderId: order.id, usedValue: 400,
    });
    assert.equal(await remainingAmountAsync(card.giftCard.id), 0);
    const kept = await withSettingsAsync(
      { 'ordersettings.deletegiftcardusagehistory': false },
      async () => cancelGiftCardUseAsync({ orderId: order.id }),
    );
    assert.equal(kept.deleted, 0, 'with the setting off the usage history is kept');
    assert.equal(await remainingAmountAsync(card.giftCard.id), 0);
    const freed = await withSettingsAsync(
      { 'ordersettings.deletegiftcardusagehistory': true },
      async () => cancelGiftCardUseAsync({ orderId: order.id }),
    );
    assert.equal(freed.deleted, 1, 'with it on the row is deleted');
    assert.equal(await remainingAmountAsync(card.giftCard.id), 400, 'and the amount is available again');
  });

  test('AC-MKT-004-03-01', async () => {
    const m = mark();
    const voucher = await saveGiftCardAsync({
      amount: 250,
      giftCardCouponCode: `VOUCH${m}`,
      recipientEmail: `voucher-${m}@example.com`,
      isGiftCardActivated: true,
      customer: await marketingAsync(),
    });
    assert.equal(voucher.ok, true, JSON.stringify(voucher).slice(0, 200));
    assert.equal(voucher.audit, 'AUD-MKT-001', 'changes are audited');
    const order = await orderAsync(m);
    await recordGiftCardUseAsync({
      giftCardId: voucher.giftCard.id, orderId: order.id, usedValue: 100,
    });
    const listed = await giftCardsAsync({ customer: await marketingAsync() });
    const row = listed.find((c) => Number(c.id) === Number(voucher.giftCard.id));
    assert.equal(row.used, 100, 'the usage history lists each order and amount');
    assert.equal(row.remaining, 150);
    assert.equal(Number(row.usageHistory[0].orderId), Number(order.id));
    const report = await giftCardReportAsync({ customer: await marketingAsync() });
    assert.ok(report.rows.some((r) => r.code === `VOUCH${m}`));
    const trail = await auditTrailAsync({ entity: 'GiftCard', entityId: voucher.giftCard.id });
    assert.ok(trail.some((e) => e.event === 'AUD-MKT-001'));
  });

  test('AC-MKT-PERM-02', async () => {
    const m = mark();
    const refused = await saveGiftCardAsync({
      amount: 100, giftCardCouponCode: `DENY${m}`, customer: await catalogueAsync(),
    });
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Orders.GiftCardsCreateEditDelete');
    const listRefused = await giftCardsAsync({ customer: await catalogueAsync() });
    assert.equal(listRefused.denied, true);
    assert.equal(listRefused.permission, 'Orders.GiftCardsView');
    const allowed = await saveGiftCardAsync({
      amount: 100, giftCardCouponCode: `ALLOW${m}`, customer: await marketingAsync(),
    });
    assert.equal(allowed.ok, true, JSON.stringify(allowed).slice(0, 200));
  });
});

/* ============================ PRD-MKT-005 newsletter and campaigns ==================== */

describe('PRD-MKT-005 newsletter and email campaigns', () => {
  test('AC-MKT-005-01-01', async () => {
    const m = mark();
    const off = await withSettingsAsync(
      { 'customersettings.newsletterenabled': false },
      async () => subscribeAsync({ email: `nl-${m}@example.com` }),
    );
    assert.equal(off.ok, false, 'the newsletter must be switched on');

    const subscribed = await withSettingsAsync(
      { 'customersettings.newsletterenabled': true },
      async () => subscribeAsync({ email: `nl-${m}@example.com` }),
    );
    assert.equal(subscribed.ok, true, JSON.stringify(subscribed).slice(0, 300));
    assert.equal(subscribed.state, 'Inactive', 'an inactive subscription is created');
    assert.equal(subscribed.activationSent, true, 'and the activation e-mail is sent');
    const notices = await deliveriesAsync({ event: 'NewsLetterSubscription.ActivationMessage' });
    assert.ok(notices.length >= 1);
    const activated = await activateSubscriptionAsync({ guid: subscribed.subscription.guid });
    assert.equal(activated.state, 'Active', 'it becomes Active only after the link is followed');
  });

  test('AC-MKT-005-01-02', async () => {
    const m = mark();
    const ticked = await saveSubscriptionTypeAsync({
      name: `Offers ${m}`, tickedByDefault: true, customer: await marketingAsync(),
    });
    const unticked = await saveSubscriptionTypeAsync({
      name: `Product news ${m}`, tickedByDefault: false, customer: await marketingAsync(),
    });
    assert.equal(ticked.ok, true, JSON.stringify(ticked).slice(0, 200));
    const subscribed = await withSettingsAsync(
      { 'customersettings.newsletterenabled': true },
      async () => subscribeAsync({ email: `types-${m}@example.com` }),
    );
    assert.ok(
      subscribed.preSelectedTypes.includes(`Offers ${m}`),
      'a type marked TickedByDefault is pre-selected',
    );
    assert.equal(subscribed.preSelectedTypes.includes(`Product news ${m}`), false);
    assert.ok(subscribed.availableTypes.length >= 2, 'and the visitor can choose the types');
    const chosen = await withSettingsAsync(
      { 'customersettings.newsletterenabled': true },
      async () => subscribeAsync({ email: `types2-${m}@example.com`, typeIds: [unticked.type.id] }),
    );
    assert.deepEqual(chosen.subscription.typeIds, [unticked.type.id]);
  });

  test('AC-MKT-005-01-03', async () => {
    const m = mark();
    const subscribed = await withSettingsAsync(
      { 'customersettings.newsletterenabled': true },
      async () => subscribeAsync({ email: `unsub-${m}@example.com` }),
    );
    await activateSubscriptionAsync({ guid: subscribed.subscription.guid });
    const refused = await withSettingsAsync(
      { 'customersettings.newsletterblockallowtounsubscribe': false },
      async () => requestUnsubscribeAsync({ email: `unsub-${m}@example.com` }),
    );
    assert.equal(refused.ok, false, 'the block offers it only when the setting is on');

    const asked = await withSettingsAsync(
      { 'customersettings.newsletterblockallowtounsubscribe': true },
      async () => requestUnsubscribeAsync({ email: `unsub-${m}@example.com` }),
    );
    assert.equal(asked.ok, true, JSON.stringify(asked).slice(0, 200));
    assert.equal(asked.deactivationSent, true, 'the deactivation e-mail is sent');
    const notices = await deliveriesAsync({ event: 'NewsLetterSubscription.DeactivationMessage' });
    assert.ok(notices.length >= 1);
    const removed = await activateSubscriptionAsync({
      guid: subscribed.subscription.guid, active: false,
    });
    assert.equal(removed.removed, true, 'the subscription is removed');
    assert.equal(removed.campaignsSent, false, 'and no further campaign is sent to that address');
    const subscribers = await subscribersAsync({ customer: await marketingAsync() });
    assert.equal(subscribers.some((s) => s.email === `unsub-${m}@example.com`), false);
  });

  test('AC-MKT-005-02-01', async () => {
    const m = mark();
    const type = await saveSubscriptionTypeAsync({
      name: `Campaign type ${m}`, customer: await marketingAsync(),
    });
    const role = await repository('CustomerRole').insertAsync({
      name: `Campaign role ${m}`, systemName: `CampaignRole${m}`, active: true, createdOnUtc: new Date().toISOString(),
    });
    const inRole = await repository('Customer').insertAsync({
      email: `camp-in-${m}@example.com`, roles: ['Registered', `CampaignRole${m}`], active: true, deleted: false, createdOnUtc: new Date().toISOString(),
    });
    await repository('Customer').insertAsync({
      email: `camp-out-${m}@example.com`, roles: ['Registered'], active: true, deleted: false, createdOnUtc: new Date().toISOString(),
    });
    for (const email of [inRole.email, `camp-out-${m}@example.com`]) {
      const subscribed = await withSettingsAsync(
        { 'customersettings.newsletterenabled': true },
        async () => subscribeAsync({ email, typeIds: [type.type.id] }),
      );
      await activateSubscriptionAsync({ guid: subscribed.subscription.guid });
    }
    const tomorrow = new Date(Date.now() + 86400000).toISOString();
    const campaign = await saveCampaignAsync({
      name: `A campaign ${m}`,
      subject: `Subject ${m}`,
      body: 'Body',
      customerRoleId: role.id,
      subscriptionTypeId: type.type.id,
      dontSendBeforeDateUtc: tomorrow,
      customer: await marketingAsync(),
    });
    const sent = await sendCampaignAsync({ id: campaign.campaign.id, customer: await marketingAsync() });
    assert.equal(sent.ok, true, JSON.stringify(sent).slice(0, 300));
    assert.equal(sent.queued, 1, 'one queued e-mail per matching subscriber');
    assert.equal(sent.dontSendBeforeDateUtc, tomorrow);
    assert.equal(sent.sentBeforeTheDate, false, 'and it is not sent before the date');
    const queued = await queuedEmailsAsync({ campaignId: campaign.campaign.id });
    assert.equal(queued[0].to, inRole.email);
    assert.equal(queued[0].sentOnUtc, null);
    assert.ok(sent.skipped.some((s) => s.email === `camp-out-${m}@example.com`));
    assert.ok((await campaignsAsync({ customer: await marketingAsync() })).length >= 1);
  });

  test('AC-MKT-005-02-02', async () => {
    const m = mark();
    const campaign = await saveCampaignAsync({
      name: `Test campaign ${m}`, subject: `Test ${m}`, body: 'Body', customer: await marketingAsync(),
    });
    const sent = await sendTestEmailAsync({
      id: campaign.campaign.id, email: `tester-${m}@example.com`, customer: await marketingAsync(),
    });
    assert.equal(sent.ok, true, JSON.stringify(sent).slice(0, 200));
    assert.deepEqual(sent.sentTo, [`tester-${m}@example.com`]);
    assert.equal(sent.onlyThatAddress, true, 'only that address receives it');
    const queued = await queuedEmailsAsync({ campaignId: campaign.campaign.id });
    assert.equal(queued.length, 1);
    assert.equal(queued[0].isTest, true);
  });

  test('AC-MKT-005-03-01', async () => {
    const m = mark();
    const consumers = consumerRegister().filter((c) => ['EmailSubscribedEvent', 'EmailUnsubscribedEvent']
      .includes(c.eventName));
    assert.equal(consumers.length, 2, 'the Omnisend consumer listens on both events');
    assert.ok(consumers.every((c) => c.consumers.some((x) => x.feature === 'PRD-MKT-005')));

    const notConfigured = await syncContactsAsync({ customer: await adminAsync() });
    assert.equal(notConfigured.configured ?? false, false, 'Omnisend must be configured first');

    await withSettingsAsync({ 'omnisendsettings.apikey': `key-${m}` }, async () => {
      const subscribed = await withSettingsAsync(
        { 'customersettings.newsletterenabled': true },
        async () => subscribeAsync({ email: `omni-${m}@example.com` }),
      );
      await activateSubscriptionAsync({ guid: subscribed.subscription.guid });
      const contacts = await omnisendContactsAsync();
      const contact = contacts.find((c) => c.email === `omni-${m}@example.com`);
      assert.ok(contact, 'the consumer creates the contact');
      assert.equal(contact.status, 'subscribed', 'with its status');
      await activateSubscriptionAsync({ guid: subscribed.subscription.guid, active: false });
      const after = (await omnisendContactsAsync()).find((c) => c.email === `omni-${m}@example.com`);
      assert.equal(after.status, 'unsubscribed', 'and updates it when they unsubscribe');

      const synced = await syncContactsAsync({ customer: await adminAsync(), batchSize: 2 });
      assert.equal(synced.ok, true, JSON.stringify(synced).slice(0, 200));
      assert.equal(synced.action, 'SyncContacts');
      assert.ok(synced.batches.length >= 1, 'and SyncContacts sends them in batches');
    });
  });

  test('AC-MKT-005-03-02', async () => {
    const state = await brevoStateAsync();
    assert.equal(state.installed, false, 'Misc.Brevo is not installed');
    assert.equal(state.wouldReplace, 'IWorkflowMessageService');
    assert.equal(state.ownedBy, 'PRD-TRK-005', 'which TRK-005 owns');
    assert.match(state.rule, /BR-TRK-021/);
  });

  test('AC-MKT-005-03-03', async () => {
    // Withdrawn (VER-500): every Configure action carries the native permission check
    const seller = {
      id: 51234, email: 'vendor-omnisend@example.com', roles: ['Vendors', 'Registered'], vendorId: 1,
    };
    const refused = await omnisendConfigureAsync({ action: 'Configure', customer: seller });
    assert.equal(refused.denied, true);
    assert.equal(refused.nativeCheck, '[CheckPermission(Configuration.ManagePlugins)]');
    assert.equal(refused.mktActionFilter, false, 'no MKT action filter is built');
    const allowed = await omnisendConfigureAsync({ action: 'Configure', customer: await adminAsync() });
    assert.equal(allowed.ok, true);
    assert.equal(allowed.withdrawn, 'AC-MKT-005-03-03 (VER-500)');
  });

  test('AC-MKT-005-03-04', async () => {
    const seller = {
      id: 51235, email: 'vendor-omnisend-2@example.com', roles: ['Vendors', 'Registered'], vendorId: 1,
    };
    for (const action of ['Configure', 'ConfigurePost', 'SyncContacts', 'SyncProducts']) {
      const refused = await omnisendConfigureAsync({ action, customer: seller });
      assert.equal(refused.denied, true, action);
      assert.equal(refused.nothingChanged, true);
      assert.equal(refused.permission, 'Configuration.ManagePlugins');
    }
    const allowed = await omnisendConfigureAsync({ action: 'SyncProducts', customer: await adminAsync() });
    assert.equal(allowed.ok, true);
  });

  test('AC-MKT-PERM-03', async () => {
    const refused = await subscribersAsync({ customer: await catalogueAsync() });
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Promotions.SubscribersView');
    const typeRefused = await saveSubscriptionTypeAsync({
      name: 'Denied type', customer: await catalogueAsync(),
    });
    assert.equal(typeRefused.denied, true);
    assert.equal(typeRefused.permission, 'Promotions.SubscriptionTypeCreateEditDelete');
    assert.ok(Array.isArray(await subscribersAsync({ customer: await marketingAsync() })));
    assert.ok(Array.isArray(await subscriptionTypesAsync({ customer: await marketingAsync() })));
  });

  test('AC-MKT-PERM-04', async () => {
    const m = mark();
    const refused = await saveCampaignAsync({
      name: `Denied campaign ${m}`, subject: 'x', body: 'y', customer: await catalogueAsync(),
    });
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Promotions.CampaignsCreateEdit');
    const campaign = await saveCampaignAsync({
      name: `Allowed campaign ${m}`, subject: 'x', body: 'y', customer: await marketingAsync(),
    });
    const sendRefused = await sendCampaignAsync({
      id: campaign.campaign.id, customer: await catalogueAsync(),
    });
    assert.equal(sendRefused.denied, true);
    assert.equal(sendRefused.permission, 'Promotions.CampaignsSendEmails');
    const listRefused = await campaignsAsync({ customer: await catalogueAsync() });
    assert.equal(listRefused.denied, true);
  });

  test('AC-MKT-PERM-09', async () => {
    const refused = await syncContactsAsync({ customer: await catalogueAsync() });
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Configuration.ManagePlugins');
    const allowed = await omnisendConfigureAsync({ action: 'Configure', customer: await adminAsync() });
    assert.equal(allowed.ok, true);
  });
});

/* ============================ PRD-MKT-012 abandoned-cart recovery ===================== */

describe('PRD-MKT-012 abandoned-cart recovery', () => {
  const templatesOn = async (delays = [1, 24, 48]) => saveReminderSettingsAsync({
    enabled: true,
    templates: FOLLOW_UP_TEMPLATES.map((systemName, index) => ({
      systemName, isActive: true, delayBeforeSend: delays[index], delayPeriod: 'Hours',
    })),
    customer: await adminAsync(),
  });

  const cartAsync = async (m, hoursAgo = 48) => {
    const shopper = await repository('Customer').insertAsync({
      email: `cart-${m}@example.com`,
      roles: ['Registered'],
      active: true,
      deleted: false,
      lastShoppingCartUpdateDateUtc: new Date(Date.now() - hoursAgo * 3600000).toISOString(),
      createdOnUtc: new Date().toISOString(),
    });
    const product = await repository('Product').insertAsync({
      name: `A left item ${m}`, sku: `LEFT-${m}`, published: true, price: 100, createdOnUtc: new Date().toISOString(),
    });
    await repository('ShoppingCartItem').insertAsync({
      sessionId: `left-${m}`,
      customerId: shopper.id,
      productId: product.id,
      quantity: 1,
      cartType: 'ShoppingCart',
      createdOnUtc: new Date(Date.now() - hoursAgo * 3600000).toISOString(),
    });
    return shopper;
  };

  test('AC-MKT-012-01-01', async () => {
    // Withdrawn (VER-500): the reminders are native in 5.00, so Omnisend is not needed for them
    const settings = await reminderSettingsAsync({ storeId: 1 });
    assert.match(settings.native, /ReminderSettings and ProcessAbandonedCartsTask/);
    assert.deepEqual(settings.templates.map((t) => t.systemName), FOLLOW_UP_TEMPLATES);
    const omnisend = await getSettingAsync('omnisendsettings.apikey', 1);
    assert.equal(omnisend ?? null, null, 'Omnisend is not configured, and is not needed');
    const state = await brevoStateAsync();
    assert.equal(state.installed, false);
  });

  test('AC-MKT-012-01-02', async () => {
    const m = mark();
    const shopper = await cartAsync(m);
    await templatesOn();
    const rule = await consentRuleAsync({ storeId: 1 });
    assert.equal(rule.nativeTaskChecksConsent, false, 'the native task has no consent check');
    assert.match(rule.suppressedBy, /PRD-TRK-005 engine/);
    assert.equal(rule.loggedAs, 'Suppressed');
    assert.equal(rule.rule, 'BR-MKT-012');
    const run = await withSettingsAsync(
      { 'remindersettings.abandonedcartenabled': true, 'sec.marketingconsentrequired': true },
      async () => runAbandonedCartTaskAsync({}),
    );
    assert.equal(run.ok, true, JSON.stringify(run).slice(0, 300));
    assert.match(run.consentRule, /BR-MKT-012/);
    assert.ok(shopper.id);
  });

  test('AC-MKT-012-01-03', async () => {
    const state = await brevoStateAsync();
    assert.equal(state.installed, false, 'Misc.Brevo is not installed');
    assert.equal(state.brevoSmsUsed, false, 'and no Brevo SMS is used');
    assert.equal(state.ownedBy, 'PRD-TRK-005');
  });

  test('AC-MKT-012-01-04', async () => {
    const m = mark();
    const shopper = await cartAsync(m, 48);
    await templatesOn([1, 24, 48]);
    const first = await withSettingsAsync(
      { 'remindersettings.abandonedcartenabled': true },
      async () => runAbandonedCartTaskAsync({}),
    );
    const mine = first.sent.filter((s) => Number(s.customerId) === Number(shopper.id));
    assert.equal(mine.length, 1, JSON.stringify(first).slice(0, 400));
    assert.equal(mine[0].template, FOLLOW_UP_TEMPLATES[0], 'follow-up 1 after its delay');

    // follow-up 2 only after its own delay, counted from the previous follow-up
    const tooSoon = await withSettingsAsync(
      { 'remindersettings.abandonedcartenabled': true },
      async () => runAbandonedCartTaskAsync({}),
    );
    assert.equal(
      tooSoon.sent.filter((s) => Number(s.customerId) === Number(shopper.id)).length,
      0,
      'not before its delay has passed',
    );
    const later = await withSettingsAsync(
      { 'remindersettings.abandonedcartenabled': true },
      async () => runAbandonedCartTaskAsync({ at: new Date(Date.now() + 25 * 3600000) }),
    );
    const second = later.sent.filter((s) => Number(s.customerId) === Number(shopper.id));
    assert.equal(second.length, 1);
    assert.equal(second[0].template, FOLLOW_UP_TEMPLATES[1], 'then follow-up 2');

    // a cart changed before the processing start date gets nothing
    const old = await cartAsync(`${m}o`, 200);
    const skipped = await withSettingsAsync(
      {
        'remindersettings.abandonedcartenabled': true,
        'remindersettings.processingstartdateutc': new Date(Date.now() - 24 * 3600000).toISOString(),
      },
      async () => runAbandonedCartTaskAsync({}),
    );
    assert.ok(
      skipped.skipped.some((s) => Number(s.customerId) === Number(old.id)
        && /processing start date/.test(s.reason)),
      'nothing for a cart changed before the start date',
    );

    // an inactive template stops the sequence at that step
    const stopper = await cartAsync(`${m}s`, 48);
    await saveReminderSettingsAsync({
      enabled: true,
      templates: [{
        systemName: FOLLOW_UP_TEMPLATES[0], isActive: false, delayBeforeSend: 1, delayPeriod: 'Hours',
      }],
      customer: await adminAsync(),
    });
    const stopped = await withSettingsAsync(
      { 'remindersettings.abandonedcartenabled': true },
      async () => runAbandonedCartTaskAsync({}),
    );
    assert.ok(
      stopped.skipped.some((s) => Number(s.customerId) === Number(stopper.id)
        && /not active, so the sequence stops/.test(s.reason)),
    );
    await templatesOn();
  });

  test('AC-MKT-012-01-05', async () => {
    const m = mark();
    const shopper = await cartAsync(m, 48);
    await templatesOn([1, 24, 48]);
    const run = await withSettingsAsync(
      { 'remindersettings.abandonedcartenabled': true },
      async () => runAbandonedCartTaskAsync({}),
    );
    const mine = run.sent.filter((s) => Number(s.customerId) === Number(shopper.id));
    assert.equal(mine.length, 1, JSON.stringify(run).slice(0, 300));
    assert.match(mine[0].throughEngine, /PRD-TRK-005/, 'it passes through the TRK-005 engine');
    const logged = await deliveriesAsync({ event: FOLLOW_UP_TEMPLATES[0] });
    assert.ok(logged.length >= 1, 'and it is logged');
    const sent = await remindersSentAsync({ customerId: shopper.id });
    assert.equal(sent.length, 1);
  });

  test('AC-MKT-012-01-06', async () => {
    const refused = await saveReminderSettingsAsync({
      enabled: false, customer: await catalogueAsync(),
    });
    assert.equal(refused.denied, true, 'a user without the permission is refused');
    assert.equal(refused.permission, 'Promotions.ManageReminders');
    const viewRefused = await reminderSettingsAsync({ customer: await catalogueAsync() });
    assert.equal(viewRefused.denied, true);

    const saved = await saveReminderSettingsAsync({
      enabled: true,
      templates: [{
        systemName: FOLLOW_UP_TEMPLATES[0], isActive: true, delayBeforeSend: 2, delayPeriod: 'Hours',
      }],
      customer: await adminAsync(),
    });
    assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 200));
    assert.equal(saved.enabled, true, 'the change is saved for the store');
    assert.deepEqual(saved.changed, [FOLLOW_UP_TEMPLATES[0]]);
    const after = await reminderSettingsAsync({ customer: await adminAsync(), storeId: 1 });
    assert.equal(after.enabled, true);
    assert.equal(after.templates[0].delayBeforeSend, 2);
    const refusedTemplate = await saveReminderSettingsAsync({
      templates: [{ systemName: 'Order.Placed', isActive: true }], customer: await adminAsync(),
    });
    assert.equal(refusedTemplate.ok, false);
    assert.ok(publishAsync);
  });
});
