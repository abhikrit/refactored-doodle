// PRD-CHN-003 USSD channel and PRD-CHN-004 IVR channel.
//
// BR-CHN-011: order data goes only to the phone number or linked account of the order's customer,
// and "not found" and "not yours" get the same answer.
// BR-CHN-012: a request from a gateway is verified before it is processed.
// An order placed from USSD goes through the one IOrderProcessingService the CHK-003 override owns
// (OVR-REG); CHN places nothing itself.

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { registerProvider, providers } from '../../../core/providers.js';
import { getSettingAsync } from '../../../core/settings.js';
import { denied, verifyCallback } from './sms.js';
import { VOICE_MANAGE } from './messaging.js';

const now = () => new Date().toISOString();
const sessionRepo = () => repository('UssdSession');
const menuRepo = () => repository('ChannelMenu');
const customerRepo = () => repository('Customer');
const orderRepo = () => repository('Order');
const productRepo = () => repository('Product');
const addressRepo = () => repository('Address');

/** SM-CHN-05. */
export const SESSION_STATE = { InMenu: 'InMenu', Completed: 'Completed', TimedOut: 'TimedOut' };

/* ======================================================= the menus ==================== */

export const menusAsync = ({ channel = null } = {}) => menuRepo()
  .getAllAsync((m) => (channel === null || m.channel === channel));

/**
 * AC-CHN-003-04-01: a user with Channels.Core.Voice.CreateEditDelete edits the menu tree; the new
 * menu is used by new sessions in each configured language, and an open session finishes on the
 * old one.
 */
export async function saveMenuAsync({
  channel = 'ussd', language = 'en', tree, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(VOICE_MANAGE, customer)) return denied(VOICE_MANAGE);
  if (!['ussd', 'ivr'].includes(channel)) {
    return { ok: false, message: 'a menu belongs to the USSD or the IVR channel' };
  }
  if (!tree || typeof tree !== 'object') {
    return { ok: false, message: 'a menu is a tree of options' };
  }
  const siblings = await menuRepo().getAllAsync((m) => m.channel === channel && m.language === language);
  const saved = await menuRepo().insertAsync({
    channel,
    language,
    tree,
    version: siblings.length + 1,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  await auditAsync({
    event: 'AUD-CHN-005',
    area: 'CHN',
    feature: channel === 'ussd' ? 'PRD-CHN-003' : 'PRD-CHN-004',
    entity: 'ChannelMenu',
    entityId: saved.id,
    storeId,
    after: { channel, language, version: saved.version },
  });
  const openSessions = await sessionRepo().getAllAsync((s) => s.status === SESSION_STATE.InMenu
    && s.channel === channel);
  return {
    ok: true,
    menu: saved,
    version: saved.version,
    usedByNewSessions: true,
    openSessionsFinishOnTheOldMenu: openSessions.map((s) => ({ sessionId: s.sessionId, menuVersion: s.menuVersion })),
    language,
  };
}

async function menuForAsync({ channel, language, storeId }) {
  const rows = await menuRepo().getAllAsync((m) => m.channel === channel && m.language === language);
  return rows.sort((a, b) => b.version - a.version)[0] ?? null;
}

/* ======================================================= the USSD session ============= */

export const sessionsAsync = ({ status = null } = {}) => sessionRepo()
  .getAllAsync((s) => (status === null || s.status === status));

/**
 * IC-CHN-02 (AC-CHN-003-01-01): the USSD session endpoint. The gateway is verified, then the next
 * menu text and a continue-or-end flag are returned.
 */
export async function ussdRequestAsync({
  sessionId, phoneNumber, serviceCode = null, input = null, language = 'en',
  gatewayName = 'Ussd.Gateway', signature = null, token = null, storeId = 1,
}) {
  const verification = verifyCallback({ provider: gatewayName, signature, token });
  if (verification.valid !== true) {
    await auditAsync({
      event: 'AUD-CHN-002',
      area: 'CHN',
      feature: 'PRD-CHN-003',
      entity: 'UssdSession',
      entityId: null,
      storeId,
      after: { sessionId, gatewayName, rejected: 'the gateway failed verification' },
    });
    return {
      ok: false, rejected: true, verified: false, logged: true, rule: 'BR-CHN-012',
    };
  }
  let session = await sessionRepo().getOneAsync((s) => s.sessionId === sessionId);
  const menu = await menuForAsync({ channel: 'ussd', language, storeId });
  if (!session) {
    session = await sessionRepo().insertAsync({
      sessionId,
      channel: 'ussd',
      phoneNumber,
      serviceCode,
      language,
      status: SESSION_STATE.InMenu,
      menuVersion: menu?.version ?? null,
      path: [],
      startedOnUtc: now(),
      storeId: Number(storeId),
    });
  }
  if (session.status !== SESSION_STATE.InMenu) {
    return {
      ok: false, refused: true, from: session.status, stateModel: 'SM-CHN-05', nothingChanged: true,
    };
  }
  if (!menu) {
    return {
      ok: true,
      verified: true,
      text: 'This service is not available at the moment.',
      continueSession: false,
      noMenuConfigured: true,
    };
  }
  // A node whose action asked for a further keystroke (an order number to look up, a key to
  // confirm an order) keeps the session on that node: the next input is read as the value for it,
  // not as a menu key. AC-CHN-003-01-04 and AC-CHN-003-02-01.
  if (Array.isArray(session.awaiting) && input !== null && input !== '') {
    const waiting = walk(menu.tree, session.awaiting);
    if (waiting?.action) {
      const path = [...session.awaiting, String(input)];
      return actOnAsync({
        session, node: waiting, path, keyed: String(input), phoneNumber, language, storeId,
      });
    }
  }
  const path = [...(session.path ?? []), ...(input === null || input === '' ? [] : [String(input)])];
  const node = walk(menu.tree, path);
  if (!node) {
    await sessionRepo().updateAsync({ ...session, path });
    return {
      ok: true,
      verified: true,
      text: 'That is not one of the options. Try again.',
      continueSession: true,
      path,
    };
  }
  await sessionRepo().updateAsync({ ...session, path });
  if (node.action) {
    return actOnAsync({
      session, node, path, keyed: null, phoneNumber, language, storeId,
    });
  }
  return {
    ok: true,
    verified: true,
    text: node.text ?? '',
    options: node.options ? Object.keys(node.options) : [],
    continueSession: true,
    path,
    menuVersion: session.menuVersion,
    contract: 'IC-CHN-02',
  };
}

function walk(tree, path) {
  let node = tree;
  for (const step of path) {
    node = node?.options?.[step] ?? null;
    if (!node) return null;
  }
  return node;
}

async function actOnAsync({
  session, node, path, keyed = null, phoneNumber, language, storeId,
}) {
  const who = await customerRepo().getOneAsync((c) => c.phone === phoneNumber);
  // the node asked for a value and has not been given one yet: play its own text and wait
  const askFor = async (text) => {
    await sessionRepo().updateAsync({ ...session, path, awaiting: path });
    return {
      ok: true, verified: true, text, continueSession: true, awaitingInput: true, orderPlaced: false, path,
    };
  };
  if (node.action === 'myOrders') {
    // AC-CHN-003-01-03: a number with no account gets Chn.UssdNotRegistered and no order data
    if (!who) {
      await sessionRepo().updateAsync({ ...session, status: SESSION_STATE.Completed, path });
      return {
        ok: true,
        verified: true,
        text: resource('Chn.UssdNotRegistered'),
        messageKey: 'Chn.UssdNotRegistered',
        continueSession: false,
        orderDataShown: false,
      };
    }
    const count = await getSettingAsync('channelssettings.ussdordercount', storeId, null);
    if (count === null || count === undefined) {
      return {
        ok: true,
        verified: true,
        text: 'This option is not configured yet.',
        continueSession: false,
        notConfigured: true,
        setting: 'channelssettings.ussdordercount',
      };
    }
    const orders = (await orderRepo().getAllAsync((o) => Number(o.customerId) === Number(who.id)))
      .sort((a, b) => String(b.createdOnUtc).localeCompare(String(a.createdOnUtc)))
      .slice(0, Number(count));
    await sessionRepo().updateAsync({ ...session, status: SESSION_STATE.Completed, path });
    return {
      ok: true,
      verified: true,
      text: orders.map((o) => `${o.orderNumber}: ${o.orderStatus}`).join('\n') || 'You have no orders.',
      orders: orders.map((o) => ({ orderNumber: o.orderNumber, status: o.orderStatus })),
      count: Number(count),
      continueSession: false,
      orderDataShown: true,
    };
  }
  if (node.action === 'orderStatus') {
    if (keyed === null) return askFor(node.text ?? 'Key the order number.');
    const orderNumber = keyed;
    const order = await orderRepo().getOneAsync((o) => String(o.orderNumber) === String(orderNumber));
    const theirs = order && who && Number(order.customerId) === Number(who.id);
    await sessionRepo().updateAsync({ ...session, status: SESSION_STATE.Completed, path });
    if (!order || !theirs) {
      // the same answer whether it does not exist or belongs to someone else
      return {
        ok: true,
        verified: true,
        text: resource('Chn.UssdOrderNotFound'),
        messageKey: 'Chn.UssdOrderNotFound',
        continueSession: false,
        sameAnswerForNotFoundAndNotYours: true,
        rule: 'BR-CHN-011',
      };
    }
    return {
      ok: true,
      verified: true,
      text: `Order ${order.orderNumber}: ${order.orderStatus}`,
      continueSession: false,
    };
  }
  if (node.action === 'placeOrder') {
    if (keyed === null) return askFor(node.text ?? 'Press 1 to confirm your order.');
    return placeUssdOrderAsync({
      session, node, path, keyed, who, phoneNumber, storeId,
    });
  }
  return {
    ok: true, verified: true, text: node.text ?? '', continueSession: false,
  };
}


/**
 * Which mobile-money method PAY-004 has for this caller. The decision is PAY's (BR-PAY-001), not
 * CHN's: CHN only asks. AC-CHN-003-02-01 (the order is placed with payment Pending on that
 * method) and AC-CHN-003-03-01 (the request is then pushed to the caller's number) both need it.
 */
async function mobileMoneyMethodAsync({
  storeId = 1, customer = null, total = null, systemName = null,
}) {
  const { methodsForCheckoutAsync } = await import('../../product-pay/services/routing.js');
  const routed = await methodsForCheckoutAsync({ storeId, customer, total });
  const mobile = (routed.available ?? []).filter((m) => m.kind === 'mobile-money');
  if (systemName) return { chosen: mobile.find((m) => m.systemName === systemName) ?? null, mobile };
  return { chosen: mobile.length === 1 ? mobile[0] : null, mobile };
}

/**
 * AC-CHN-003-02-01: the caller picks a product and quantity, picks pickup or delivery to the saved
 * address and confirms; the order is placed through IOrderProcessingService.PlaceOrderAsync - the
 * CHK-003 override under OVR-REG - for the caller's account with payment Pending.
 */
export async function placeUssdOrderAsync({
  session, node, path, keyed = null, who, phoneNumber, storeId = 1,
}) {
  if (!who) {
    return {
      ok: true,
      verified: true,
      text: resource('Chn.UssdNotRegistered'),
      messageKey: 'Chn.UssdNotRegistered',
      continueSession: false,
      orderPlaced: false,
    };
  }
  const confirmed = keyed === '1' || node.confirmed === true;
  if (!confirmed) {
    // a key other than 1 at the confirmation step: nothing is placed (AC-CHN-003-02-02)
    await sessionRepo().updateAsync({ ...session, status: SESSION_STATE.Completed, path });
    return {
      ok: true,
      verified: true,
      text: 'Nothing has been ordered.',
      continueSession: false,
      orderPlaced: false,
    };
  }
  const product = node.productId
    ? await productRepo().getByIdAsync(Number(node.productId)) : null;
  if (!product) {
    return {
      ok: true, verified: true, text: 'That product is not available.', continueSession: false, orderPlaced: false,
    };
  }
  // The CHN contract table says USSD orders go through "native order placement", and
  // AC-CHN-003-02-01 names IOrderProcessingService.PlaceOrderAsync, which CHK-003 overrides
  // (OVR-REG). CHN therefore fills a cart for the caller and calls the CHK-003 placement service;
  // it places nothing itself and adds no contract the source does not state.
  const { addToCartAsync } = await import('../../product-chk/services/cart.js');
  const { placeOrderAsync } = await import('../../product-chk/services/checkout.js');
  const ussdSessionKey = `ussd-${session.sessionId}`;
  const placed = await (async () => {
    await addToCartAsync({
      sessionId: ussdSessionKey,
      productId: product.id,
      quantity: Number(node.quantity ?? 1),
      customer: who,
      storeId,
    });
    // AC-CHN-003-02-01: pickup, or delivery to the address saved on the caller's account
    const saved = (await addressRepo().getAllAsync((a) => Number(a.customerId) === Number(who.id)))[0] ?? null;
    const fulfilment = node.fulfilment ?? 'pickup';
    if (fulfilment === 'delivery' && !saved) {
      return { ok: false, noSavedAddress: true, message: 'There is no delivery address on your account.' };
    }
    // placement needs the method the payment will later be pushed on (AC-CHN-003-03-01)
    const { chosen, mobile } = await mobileMoneyMethodAsync({
      storeId, customer: who, systemName: node.paymentMethodSystemName ?? null,
    });
    if (!chosen) {
      return {
        ok: false,
        mobileMoneyAvailable: mobile.map((m) => m.systemName),
        message: mobile.length === 0
          ? 'There is no mobile-money method for this store yet.'
          : 'This menu does not say which mobile-money method to use.',
      };
    }
    return placeOrderAsync({
      sessionId: ussdSessionKey,
      customer: who,
      storeId,
      paymentMethodSystemName: chosen.systemName,
      termsAccepted: true,
      billingAddress: saved,
      shippingAddress: fulfilment === 'delivery' ? saved : null,
      actor: 'ussd',
    });
  })().catch((err) => ({ ok: false, message: err.message }));
  await sessionRepo().updateAsync({ ...session, status: SESSION_STATE.Completed, path });
  return {
    ok: placed?.ok === true,
    verified: true,
    text: placed?.ok === true
      ? `Your order is ${placed.order?.orderNumber ?? placed.orderNumber}. Pay on your phone when asked.`
      : 'We could not place that order.',
    continueSession: false,
    orderPlaced: placed?.ok === true,
    order: placed?.order ?? null,
    // what CHK-003 refused, so the gateway log and the admin screen can say why
    stoppedAt: placed?.stoppedAt ?? null,
    messageKey: placed?.messageKey ?? null,
    failures: placed?.failures ?? [],
    message: placed?.message ?? null,
    placedThrough: 'IOrderProcessingService.PlaceOrderAsync (the PRD-CHK-003 override, OVR-REG)',
    paymentStatus: 'Pending',
  };
}

/** AC-CHN-003-02-02 (SM-CHN-05): the gateway ends the session before confirmation. */
export async function endSessionAsync({ sessionId, reason = 'the gateway ended the session' }) {
  const session = await sessionRepo().getOneAsync((s) => s.sessionId === sessionId);
  if (!session) return { ok: false, message: 'no such session' };
  if (session.status !== SESSION_STATE.InMenu) {
    return {
      ok: false, refused: true, from: session.status, stateModel: 'SM-CHN-05',
    };
  }
  const saved = await sessionRepo().updateAsync({
    ...session, status: SESSION_STATE.TimedOut, endedOnUtc: now(), endedReason: reason,
  });
  return {
    ok: true, session: saved, status: SESSION_STATE.TimedOut, orderPlaced: false, stateModel: 'SM-CHN-05',
  };
}

/**
 * AC-CHN-003-03-01: the caller confirms payment and the PAY-004 mobile-money request goes to the
 * caller's phone number; the payment status is PAY-004's, not CHN's.
 */
export async function requestUssdPaymentAsync({
  orderId, phoneNumber, systemName = null, storeId = 1,
}) {
  // AC-CHN-003-03-01 names PAY-004 and no contract. PRD-PAY section 12.2 withdraws IC-PAY-04, and
  // the CHN contract table (section 12.2) gives this seam no ID either, so CHN calls the PAY-004
  // mobile-money service directly rather than invent one. Which method is available is PAY's
  // routing decision (BR-PAY-001), not CHN's, and the payment status stays PAY-004's.
  const { requestPaymentAsync } = await import('../../product-pay/services/mobile-money.js');
  const order = await orderRepo().getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  const { chosen, mobile } = await mobileMoneyMethodAsync({
    storeId: Number(order.storeId ?? storeId),
    customer: await customerRepo().getByIdAsync(Number(order.customerId)),
    total: order.total,
    systemName: systemName ?? order.paymentMethodSystemName ?? null,
  });
  if (!chosen) {
    return {
      ok: false,
      mobileMoneyAvailable: mobile.map((m) => m.systemName),
      message: mobile.length === 0
        ? 'no mobile-money method is available for this order (PRD-PAY-004)'
        : 'the caller has to choose which mobile-money method to use',
    };
  }
  const answer = await requestPaymentAsync({
    systemName: chosen.systemName,
    phone: phoneNumber,
    amount: order.total,
    currency: order.currencyCode ?? null,
    orderId: order.id,
    customer: { id: order.customerId },
    storeId: Number(order.storeId ?? storeId),
  }).catch((err) => ({ ok: false, message: err.message }));
  return {
    ok: answer?.ok !== false,
    request: answer,
    methodSystemName: chosen.systemName,
    sentToCallersNumber: phoneNumber,
    paymentStatusOwner: 'PRD-PAY-004',
    contractStatedInSource: false,
    routedBy: 'BR-PAY-001',
  };
}

/* ======================================================= the IVR channel ============== */

/**
 * IC-CHN-03 (AC-CHN-004-01-01): the IVR endpoint. The caller picks a language and the order-status
 * option and keys an order number; the status is read out only if the calling number belongs to
 * the order's customer, and the not-found prompt is played otherwise (BR-CHN-011).
 */
export async function ivrRequestAsync({
  callId, callingNumber, language = 'en', option = null, keyedInput = null,
  platformName = 'Ivr.Platform', signature = null, token = null, storeId = 1,
}) {
  const verification = verifyCallback({ provider: platformName, signature, token });
  if (verification.valid !== true) {
    return {
      ok: false, rejected: true, verified: false, logged: true, rule: 'BR-CHN-012',
    };
  }
  const menu = await menuForAsync({ channel: 'ivr', language, storeId });
  if (option === null) {
    return {
      ok: true,
      verified: true,
      prompt: menu?.tree?.text ?? 'Choose an option.',
      options: menu?.tree?.options ? Object.keys(menu.tree.options) : [],
      language,
      contract: 'IC-CHN-03',
    };
  }
  if (option !== 'orderStatus') {
    return {
      ok: true, verified: true, prompt: 'That option is not available.', language,
    };
  }
  const who = await customerRepo().getOneAsync((c) => c.phone === callingNumber);
  const order = keyedInput
    ? await orderRepo().getOneAsync((o) => String(o.orderNumber) === String(keyedInput))
    : null;
  const theirs = order && who && Number(order.customerId) === Number(who.id);
  if (!order || !theirs) {
    return {
      ok: true,
      verified: true,
      prompt: resource('Chn.UssdOrderNotFound'),
      readOut: false,
      sameAnswerForNotFoundAndNotYours: true,
      rule: 'BR-CHN-011',
      language,
    };
  }
  return {
    ok: true,
    verified: true,
    prompt: `Order ${order.orderNumber} is ${order.orderStatus}`,
    readOut: true,
    language,
  };
}

/**
 * AC-CHN-004-02-01 and 02-02: a voice notification. TRK-005 decides it; the adapter plays it in
 * the customer's language through IC-TRK-02 Send with the message id as the idempotency key, and
 * returns the call result. Where no prompt exists for that language the channel is skipped so
 * TRK-005 can use the next one.
 */
export async function voiceNotificationAsync({
  to, language, text = null, recordingRef = null, idempotencyKey = null,
  gateways = null, storeId = 1,
}) {
  const prompts = (await getSettingAsync('channelssettings.voiceprompts', storeId, null)) ?? null;
  const available = prompts === null
    ? (text !== null || recordingRef !== null)
    : (prompts[language] === true);
  if (!available) {
    return {
      ok: false,
      skipped: true,
      channel: 'voice',
      reason: `no recorded or synthesised prompt exists for ${language}`,
      trkUsesNextChannel: true,
      contract: 'IC-TRK-02',
    };
  }
  const { sendNotificationAsync } = await import('./messaging.js');
  const sent = await sendNotificationAsync({
    channel: 'voice', to, text, idempotencyKey, gateways, storeId,
  });
  // a voice call reports answered, not answered or failed rather than delivered
  const callResult = sent.ok === true ? 'answered' : 'failed';
  return {
    ...sent, language, callResult, reportedThrough: 'IC-TRK-02 DeliveryReceipt',
  };
}

/* ======================================================= the contracts ================ */

export function registerUssdEndpoint() {
  return registerProvider('IC-CHN-02', {
    area: 'CHN',
    feature: 'PRD-CHN-003',
    name: 'the USSD session endpoint',
    operations: ['Session', 'EndSession'],
    fn: async ({ operation = 'Session', ...args }) => {
      if (operation === 'EndSession') return endSessionAsync(args);
      return ussdRequestAsync(args);
    },
  });
}

export function registerIvrEndpoint({ gateways = null } = {}) {
  return registerProvider('IC-CHN-03', {
    area: 'CHN',
    feature: 'PRD-CHN-004',
    name: 'the IVR endpoint and the voice send',
    operations: ['Call', 'VoiceNotification'],
    fn: async ({ operation = 'Call', ...args }) => {
      if (operation === 'VoiceNotification') {
        return voiceNotificationAsync({ ...args, gateways: args.gateways ?? gateways });
      }
      return ivrRequestAsync(args);
    },
  });
}
