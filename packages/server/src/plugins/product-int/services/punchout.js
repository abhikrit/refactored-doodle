// PRD-INT-012 Punch-out. SM-INT-06, IC-INT-07.
//
// VER-500 withdrew AC-INT-012-01-01 to 01-03: cXML punch-out is native in 5.00 (the bundled
// Misc.PunchOut plugin). What the chapter still asks to verify is AC-INT-012-01-05 to 01-07 (the
// native behaviour) and AC-INT-012-01-04 (the purchase order sent back later, which is not
// native). This module replicates the native plugin's behaviour and builds the one gap.
//
// The setup request validates the sender identity against the stored hash of the PunchOutIdentity
// shared secret; the cart is returned as a cXML PunchOutOrderMessage and no order is created; an
// order is created only when a purchase order arrives, through IOrderProcessingService
// .PlaceOrderAsync (the CHK-003 override, OVR-REG).

import { createHash } from 'node:crypto';
import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { registerProvider } from '../../../core/providers.js';
import { CONNECTORS_EDIT } from './connectors.js';

const now = () => new Date().toISOString();
const identityRepo = () => repository('PunchOutIdentity');
const sessionRepo = () => repository('PunchOutSession');
const logRepo = () => repository('PunchOutLog');

/** SM-INT-06. */
export const SESSION_STATE = {
  started: 'Started',
  cartReturned: 'CartReturned',
  ordered: 'Ordered',
  expired: 'Expired',
};

export const PROTOCOLS = ['cXML', 'OCI'];

const hashOf = (value) => createHash('sha256').update(String(value ?? '')).digest('hex');

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/* ---------------------------------------------------------------- the buyer identities ---- */

export async function saveIdentityAsync({
  senderIdentity, sharedSecret, buyerOrganisation = null, protocol = 'cXML',
  restrictedCustomerRoles = [], customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(CONNECTORS_EDIT, customer)) return denied(CONNECTORS_EDIT);
  if (!PROTOCOLS.includes(protocol)) {
    return { ok: false, refused: true, message: `the protocol is ${PROTOCOLS.join(' or ')}` };
  }
  if (protocol === 'OCI') {
    return {
      ok: false,
      refused: true,
      notNative: true,
      message: 'OCI is not native in 5.00.1 and is built only when a client requires it',
      openItem: 'OCI (SAP Open Catalog Interface)',
      nothingSaved: true,
    };
  }
  const existing = await identityRepo().getOneAsync((i) => i.senderIdentity === senderIdentity);
  const row = {
    senderIdentity,
    secretHash: hashOf(sharedSecret),
    buyerOrganisation,
    protocol,
    restrictedCustomerRoles,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await identityRepo().updateAsync({ ...existing, ...row })
    : await identityRepo().insertAsync({ ...row, createdOnUtc: now() });
  return {
    ok: true,
    identity: { ...saved, secretHash: '[hash]' },
    native: 'Plugins/Nop.Plugin.Misc.PunchOut PunchOutIdentity',
    secretStoredAsHash: true,
  };
}

export const identitiesAsync = () => identityRepo().getAllAsync(() => true)
  .then((rows) => rows.map((r) => ({ ...r, secretHash: '[hash]' })));

export const punchOutLogAsync = () => logRepo().getAllAsync(() => true);

/* -------------------------------------------------------------------- the setup request --- */

/**
 * AC-INT-012-01-05 and 01-06: the setup request. A wrong identity or secret returns a cXML error
 * response, is written to the punch-out log and starts no session. The correct secret starts a
 * session, and the contact of the request is signed in (created when missing) unless the account
 * is in a role listed in PunchOutSettings.RestrictedCustomerRoleIds.
 */
export async function setupRequestAsync({
  senderIdentity, sharedSecret, contactEmail = null, returnUrl = null, buyerCookie = null,
  storeId = 1,
}) {
  const identity = await identityRepo().getOneAsync((i) => i.senderIdentity === senderIdentity);
  const valid = Boolean(identity) && identity.secretHash === hashOf(sharedSecret);
  if (!valid) {
    await logRepo().insertAsync({
      senderIdentity,
      outcome: 'rejected',
      reason: identity ? 'the shared secret does not match' : 'the sender identity is not known',
      atUtc: now(),
      storeId: Number(storeId),
    });
    return {
      ok: false,
      cxml: '<cXML><Response><Status code="401" text="Unauthorized"/></Response></cXML>',
      status: 401,
      sessionStarted: false,
      logged: true,
      message: 'the sender identity or the shared secret is not valid',
    };
  }
  const session = await sessionRepo().insertAsync({
    sessionId: `po_${Math.random().toString(36).slice(2, 14)}`,
    senderIdentity,
    buyerOrganisation: identity.buyerOrganisation,
    protocol: identity.protocol,
    buyerCookie: buyerCookie ?? `cookie_${Math.random().toString(36).slice(2, 10)}`,
    returnUrl,
    contactEmail,
    customerId: null,
    status: SESSION_STATE.started,
    isActive: true,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  await logRepo().insertAsync({
    senderIdentity, outcome: 'accepted', reason: null, sessionId: session.sessionId, atUtc: now(), storeId: Number(storeId),
  });
  return {
    ok: true,
    cxml: `<cXML><Response><Status code="200" text="OK"/><PunchOutSetupResponse><StartPage><URL>/punchout/start?session=${session.sessionId}</URL></StartPage></PunchOutSetupResponse></Response></cXML>`,
    status: 200,
    session,
    startUrl: `/punchout/start?session=${session.sessionId}`,
    sessionStarted: true,
  };
}

/** The start URL: the contact is signed in, unless the account holds a restricted role. */
export async function startSessionAsync({ sessionId, cartSessionId = null, storeId = 1 }) {
  const session = await sessionRepo().getOneAsync((s) => s.sessionId === sessionId);
  if (!session) return { ok: false, message: 'no such punch-out session' };
  const expiry = await expiredAsync(session, storeId);
  if (expiry.expired) return expiry.answer;
  const identity = await identityRepo().getOneAsync((i) => i.senderIdentity === session.senderIdentity);
  const restricted = identity?.restrictedCustomerRoles ?? [];
  let account = session.contactEmail
    ? await repository('Customer').getOneAsync((c) => c.email === session.contactEmail && !c.deleted)
    : null;
  if (account && restricted.some((role) => (account.roles ?? []).includes(role))) {
    return {
      ok: false,
      signedIn: false,
      restrictedRole: true,
      setting: 'PunchOutSettings.RestrictedCustomerRoleIds',
      message: 'the account is in a role that may not punch out',
    };
  }
  let created = false;
  if (!account && session.contactEmail) {
    account = await repository('Customer').insertAsync({
      email: session.contactEmail,
      firstName: 'Punch-out',
      lastName: 'buyer',
      roles: ['Registered'],
      active: true,
      deleted: false,
      createdOnUtc: now(),
    });
    created = true;
  }
  const updated = await sessionRepo().updateAsync({
    ...session,
    customerId: account?.id ?? null,
    cartSessionId: cartSessionId ?? session.cartSessionId ?? null,
    startedOnUtc: now(),
  });
  return {
    ok: true,
    session: updated,
    signedIn: Boolean(account),
    customerCreated: created,
    punchOutMode: true,
    state: updated.status,
  };
}

async function expiredAsync(session, storeId) {
  const minutes = await getSettingAsync('int.punchout.sessionminutes', storeId);
  if (minutes === undefined || minutes === null) {
    return {
      expired: false,
      timeToExpireStated: false,
      note: 'PunchOutSettings.TimeToExpire is not stated in source',
    };
  }
  const age = Date.now() - new Date(session.createdOnUtc).getTime();
  if (age <= Number(minutes) * 60000) return { expired: false };
  const updated = await sessionRepo().updateAsync({
    ...session, status: SESSION_STATE.expired, isActive: false,
  });
  return {
    expired: true,
    answer: {
      ok: false,
      expired: true,
      state: updated.status,
      rule: 'SM-INT-06',
      message: 'the punch-out session has expired',
    },
  };
}

/**
 * AC-INT-012-01-07: the cart is returned to the session return URL as a cXML PunchOutOrderMessage
 * with the configured unit of measure, the session data is cleared and no order is created.
 */
export async function returnCartAsync({ sessionId, items = null, storeId = 1 }) {
  const session = await sessionRepo().getOneAsync((s) => s.sessionId === sessionId);
  if (!session) return { ok: false, message: 'no such punch-out session' };
  if (session.status !== SESSION_STATE.started) {
    return {
      ok: false, refused: true, rule: 'SM-INT-06', state: session.status, message: 'only a started session returns a cart',
    };
  }
  const expiry = await expiredAsync(session, storeId);
  if (expiry.expired) return expiry.answer;
  const lines = items ?? await repository('ShoppingCartItem').getAllAsync(
    (i) => (session.cartSessionId ? i.sessionId === session.cartSessionId : false)
      || (session.customerId !== null && Number(i.customerId) === Number(session.customerId)),
  );
  const unit = await getSettingAsync('int.punchout.unitofmeasurecode', storeId);
  const body = [
    '<cXML><Message><PunchOutOrderMessage>',
    `<BuyerCookie>${session.buyerCookie}</BuyerCookie>`,
    ...lines.map((l) => [
      '<ItemIn quantity="', String(l.quantity ?? 1), '"><ItemID><SupplierPartID>',
      String(l.sku ?? l.productId ?? ''), '</SupplierPartID></ItemID>',
      '<ItemDetail><UnitOfMeasure>', String(unit ?? ''), '</UnitOfMeasure></ItemDetail></ItemIn>',
    ].join('')),
    '</PunchOutOrderMessage></Message></cXML>',
  ].join('');
  const updated = await sessionRepo().updateAsync({
    ...session,
    status: SESSION_STATE.cartReturned,
    isActive: false,
    cartReturnedOnUtc: now(),
    returnedLines: lines.length,
  });
  return {
    ok: true,
    session: updated,
    state: updated.status,
    postedTo: session.returnUrl,
    cxml: body,
    orderCreated: false,
    sessionCleared: true,
    unitOfMeasureCode: unit ?? null,
    notStatedInSource: unit === undefined || unit === null ? ['int.punchout.unitofmeasurecode'] : [],
  };
}

/**
 * AC-INT-012-01-04: the purchase order the procurement system sends later. The order is created
 * through IOrderProcessingService.PlaceOrderAsync (the CHK-003 override, OVR-REG) for that
 * account and the PO number is stored; a purchase order for an unknown or expired session is
 * refused. This is the one part of punch-out that is not native in 5.00.1.
 */
export async function purchaseOrderAsync({
  sessionId, poNumber, paymentMethodSystemName = null, storeId = 1,
}) {
  const session = sessionId
    ? await sessionRepo().getOneAsync((s) => s.sessionId === sessionId)
    : null;
  if (!session) {
    return {
      ok: false, refused: true, message: 'the purchase order names no known punch-out session', orderCreated: false,
    };
  }
  if (session.status === SESSION_STATE.expired) {
    return {
      ok: false, refused: true, expired: true, message: 'the punch-out session has expired', orderCreated: false,
    };
  }
  if (session.status !== SESSION_STATE.cartReturned) {
    return {
      ok: false,
      refused: true,
      rule: 'SM-INT-06',
      state: session.status,
      message: 'a purchase order follows a returned cart',
      orderCreated: false,
    };
  }
  const { placeOrderAsync } = await import('../../product-chk/services/checkout.js')
    .catch(() => ({ placeOrderAsync: null }));
  const account = session.customerId
    ? await repository('Customer').getByIdAsync(session.customerId)
    : null;
  const placed = placeOrderAsync && session.cartSessionId && account
    ? await placeOrderAsync({
      sessionId: session.cartSessionId,
      customer: account,
      storeId,
      paymentMethodSystemName: paymentMethodSystemName ?? 'Payments.OnAccount',
      termsAccepted: true,
      actor: 'punch-out purchase order',
    }).catch((err) => ({ ok: false, message: err.message }))
    : {
      ok: false,
      message: placeOrderAsync
        ? 'the punch-out session holds no cart to place'
        : 'the CHK-003 order host is not installed',
    };
  const updated = await sessionRepo().updateAsync({
    ...session, status: SESSION_STATE.ordered, poNumber, orderedOnUtc: now(),
  });
  return {
    ok: placed.ok !== false,
    session: updated,
    state: updated.status,
    poNumber,
    poNumberStored: true,
    order: placed.order ?? placed.orders ?? null,
    through: 'IOrderProcessingService.PlaceOrderAsync (the PRD-CHK-003 override, OVR-REG)',
    message: placed.message ?? null,
  };
}

export const sessionsAsync = ({ senderIdentity = null } = {}) => sessionRepo()
  .getAllAsync((s) => (senderIdentity === null ? true : s.senderIdentity === senderIdentity));

/** IC-INT-07. */
export function registerPunchOutContract() {
  return registerProvider('IC-INT-07', {
    area: 'INT',
    feature: 'PRD-INT-012',
    name: 'punch-out',
    operations: ['Setup', 'Start', 'ReturnCart', 'PurchaseOrder'],
    fn: async ({ operation, ...args }) => {
      switch (operation) {
        case 'Setup': return setupRequestAsync(args);
        case 'Start': return startSessionAsync(args);
        case 'ReturnCart': return returnCartAsync(args);
        case 'PurchaseOrder': return purchaseOrderAsync(args);
        default: return { ok: false, message: `IC-INT-07 has no operation ${operation}` };
      }
    },
  });
}

/** What 5.00.1 gives natively and what INT-012 adds (VER-500). */
export const nativeStateAsync = async () => ({
  nativePlugin: 'Nop.Plugin.Misc.PunchOut (cXML)',
  nativeRoutes: ['punchout/setup', 'punchout/start', 'punchout/return'],
  withdrawnCriteria: ['AC-INT-012-01-01', 'AC-INT-012-01-02', 'AC-INT-012-01-03'],
  builtHere: ['AC-INT-012-01-04 (the purchase order)'],
  openItems: ['OCI (SAP Open Catalog Interface) is not native and is built only if required'],
  phase: 'P3',
});
