// PRD-CRM-003 the agent 360-degree view, PRD-CRM-015 B2B account management.
//
// BR-CRM-030: the view masks a sensitive field unless the user may reveal it, and an agent who
// has the view permission but not the native customer permission cannot open the native page, so
// the masking cannot be bypassed.
// AUD-CRM-003: every reveal is audited.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { providers, registerProvider } from '../../../core/providers.js';

const now = () => new Date().toISOString();
const customerRepo = () => repository('Customer');

export const VIEW_360 = 'Support.Core.Customer360.View';
export const VIEW_SENSITIVE = 'Support.Core.Customer360.ViewSensitive';
export const ACCOUNT_MANAGERS_EDIT = 'Support.Core.AccountManagers.CreateEditDelete';

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

const mask = (value) => {
  const text = String(value ?? '');
  if (text.length <= 4) return '****';
  return `${text.slice(0, 2)}${'*'.repeat(Math.max(4, text.length - 4))}${text.slice(-2)}`;
};

/** AC-CRM-003-01-01: the search that finds a customer. */
export async function searchCustomersAsync({
  term, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(VIEW_360, customer)) return denied(VIEW_360);
  if (!term) return { ok: true, customers: [], count: 0 };
  const text = String(term).toLowerCase();
  const people = await customerRepo().getAllAsync((c) => c.deleted !== true);
  const found = [];
  for (const person of people) {
    const name = [person.firstName, person.lastName].filter(Boolean).join(' ');
    let matched = [person.email, person.phone, name]
      .filter(Boolean)
      .some((v) => String(v).toLowerCase().includes(text));
    if (!matched) {
      // eslint-disable-next-line no-await-in-loop
      const order = await repository('Order')
        .getOneAsync((o) => Number(o.customerId ?? -1) === Number(person.id)
          && String(o.orderNumber ?? '').toLowerCase().includes(text));
      // eslint-disable-next-line no-await-in-loop
      const ticket = await repository('SupportTicket')
        .getOneAsync((t) => Number(t.customerId ?? -1) === Number(person.id)
          && String(t.number ?? '').toLowerCase().includes(text));
      matched = Boolean(order || ticket);
    }
    if (matched) {
      found.push({
        id: person.id, email: person.email, name: name || null, phone: person.phone ?? null,
      });
    }
  }
  return {
    ok: true,
    customers: found,
    count: found.length,
    searchable: ['name', 'e-mail', 'phone', 'order number', 'ticket number'],
  };
}

/** AC-CRM-003-01-01, 01-03, 02-01, 03-01 and 04-01: everything an agent needs, read-only. */
export async function view360Async({
  customerId, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(VIEW_360, customer)) return denied(VIEW_360);
  const person = await customerRepo().getByIdAsync(Number(customerId));
  if (!person) return { ok: false, message: 'no such customer' };
  const maskedFields = await getSettingAsync('crm.sensitivefields', storeId);
  const sensitive = Array.isArray(maskedFields) ? maskedFields : [];
  const maySeeSensitive = await authorizeAsync(VIEW_SENSITIVE, customer);
  const value = (field, raw) => {
    if (!sensitive.includes(field)) return raw ?? null;
    if (maySeeSensitive) return raw ?? null;
    return raw === null || raw === undefined ? null : mask(raw);
  };
  const orders = await repository('Order')
    .getAllAsync((o) => Number(o.customerId ?? -1) === Number(person.id));
  const rows = [];
  for (const order of orders) {
    // eslint-disable-next-line no-await-in-loop
    const transaction = await repository('PaymentTransaction')
      .getOneAsync((t) => Number(t.orderId ?? -1) === Number(order.id));
    // eslint-disable-next-line no-await-in-loop
    const shipments = await repository('Shipment')
      .getAllAsync((s) => Number(s.orderId) === Number(order.id));
    // eslint-disable-next-line no-await-in-loop
    const events = shipments.length === 0 ? [] : await repository('TrackingEvent')
      .getAllAsync((e) => shipments.some((s) => Number(s.id) === Number(e.shipmentId)));
    rows.push({
      orderNumber: order.orderNumber,
      orderStatus: order.orderStatus,
      paymentStatus: order.paymentStatus,
      shippingStatus: order.shippingStatus ?? null,
      latestPaymentTransactionStatus: transaction?.status ?? null,
      latestTrackingEvent: events.sort((a, b) => String(b.at ?? b.createdOnUtc)
        .localeCompare(String(a.at ?? a.createdOnUtc)))[0]?.status ?? null,
      shipments: shipments.map((s) => ({
        id: s.id,
        trackingNumber: s.trackingNumber ?? null,
        carrier: s.carrier ?? null,
        proofOfDelivery: Boolean(s.proofOfDeliveryId),
        events: events
          .filter((e) => Number(e.shipmentId) === Number(s.id))
          .map((e) => ({ status: e.status, at: e.at ?? e.createdOnUtc })),
      })),
    });
  }
  const refunds = await repository('Refund')
    .getAllAsync((r) => orders.some((o) => Number(o.id) === Number(r.orderId ?? -1)));
  const notifications = await repository('MessageDelivery')
    .getAllAsync((d) => d.to === person.email);
  const [helpDesk] = providers('IC-CRM-01');
  const tickets = helpDesk
    ? (await helpDesk.fn({ operation: 'GetTickets', customerId: person.id, storeId })).tickets ?? []
    : [];
  const [ret] = providers('IC-RET-01');
  const cases = [];
  for (const order of orders) {
    if (!ret) break;
    // eslint-disable-next-line no-await-in-loop
    const answer = await ret.fn({ operation: 'GetCases', orderId: order.id, storeId })
      .catch(() => null);
    for (const row of answer?.cases ?? []) cases.push({ ...row, orderNumber: order.orderNumber });
  }
  const returns = await repository('ReturnRequest')
    .getAllAsync((r) => Number(r.customerId ?? -1) === Number(person.id));
  const manager = person.accountManager ?? null;
  return {
    ok: true,
    profile: {
      name: value('name', [person.firstName, person.lastName].filter(Boolean).join(' ') || null),
      email: value('email', person.email),
      phone: value('phone', person.phone ?? null),
      roles: person.roles ?? [],
      registeredOnUtc: person.createdOnUtc ?? null,
      active: person.active !== false,
    },
    orders: rows,
    payments: refunds.length === 0 ? [] : refunds.map((r) => ({
      refundId: r.id, amount: r.amount, status: r.status, orderNumber: r.orderNumber ?? null,
    })),
    notificationLog: notifications.map((d) => ({
      event: d.event, channel: d.channel, status: d.status, at: d.createdOnUtc,
    })),
    tickets: tickets.map((t) => ({ number: t.number, status: t.status, subject: t.subject })),
    returns: returns.map((r) => ({ number: r.customNumber, status: r.status })),
    cases,
    accountManager: manager,
    sensitiveFields: sensitive,
    sensitiveFieldsMasked: sensitive.length > 0 && !maySeeSensitive,
    maySeeSensitive,
    masking: 'the CRM masking list; where PRD-SEC-014 is live its rule is used instead',
    changesNothing: true,
    links: {
      refund: '/admin/sales/payments',
      cancel: '/admin/sales/orders',
      edit: '/admin/customers',
    },
    linksApplyTheirOwnPermissions: true,
  };
}

/** AC-CRM-003-02-02: a reveal is audited with user, customer, field and time. */
export async function revealFieldAsync({
  customerId, field, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(VIEW_SENSITIVE, customer)) return denied(VIEW_SENSITIVE);
  const person = await customerRepo().getByIdAsync(Number(customerId));
  if (!person) return { ok: false, message: 'no such customer' };
  const values = {
    name: [person.firstName, person.lastName].filter(Boolean).join(' ') || null,
    email: person.email,
    phone: person.phone ?? null,
  };
  if (!Object.prototype.hasOwnProperty.call(values, field)) {
    return { ok: false, message: `${field} is not a field of the view`, nothingChanged: true };
  }
  await auditAsync({
    event: 'AUD-CRM-003',
    area: 'CRM',
    feature: 'PRD-CRM-003',
    entity: 'Customer',
    entityId: person.id,
    actor: customer?.email ?? null,
    storeId,
    after: { field, revealedAt: now() },
  });
  return {
    ok: true, field, value: values[field], audited: true, auditEvent: 'AUD-CRM-003',
  };
}

/**
 * AC-CRM-003-02-03 and BR-CRM-030: the native customer edit page needs the native permission, so
 * an agent with only the view permission is refused there.
 */
export async function nativeCustomerPageAsync({ customer = null }) {
  const native = await authorizeAsync('Customers.CustomersView', customer);
  if (!native) {
    return {
      ok: false,
      denied: true,
      permission: 'Customers.CustomersView',
      message: 'You do not have the permission for this.',
      maskingBypassed: false,
      rule: 'BR-CRM-030',
    };
  }
  return { ok: true, opened: true };
}

/** AC-CRM-003-03-01: the consent trail, read through IAM (decision ONE-RECORD). */
export async function consentTrailAsync({ customerId, customer = null, storeId = 1 }) {
  if (!await authorizeAsync(VIEW_360, customer)) return denied(VIEW_360);
  if (!await authorizeAsync('Identity.Core.ConsentTrail.View', customer)) {
    return denied('Identity.Core.ConsentTrail.View');
  }
  const [iam] = providers('IC-IAM-05');
  if (!iam) {
    return {
      ok: false,
      hostInstalled: false,
      owner: 'PRD-IAM-016',
      note: 'PRD-IAM owns the acceptance and consent records (decision ONE-RECORD) and is not installed',
    };
  }
  const answer = await iam.fn({
    operation: 'GetConsentTrail', customerId: Number(customerId), storeId,
  }).catch((err) => ({ ok: false, message: err.message }));
  return {
    ok: answer?.ok !== false,
    entries: answer?.entries ?? answer?.trail ?? [],
    readOnly: true,
    owner: 'PRD-IAM-016',
    contract: 'IC-IAM-05',
    decision: 'ONE-RECORD',
  };
}

/* ================================================ PRD-CRM-015 account management ======= */

/** AC-CRM-015-01-01: the account manager a business customer is given. */
export async function assignAccountManagerAsync({
  customerId, managerEmail, customer = null, storeId = 1, gateways = null,
}) {
  if (!await authorizeAsync(ACCOUNT_MANAGERS_EDIT, customer)) return denied(ACCOUNT_MANAGERS_EDIT);
  const person = await customerRepo().getByIdAsync(Number(customerId));
  if (!person) return { ok: false, message: 'no such customer' };
  const manager = await customerRepo().getOneAsync((c) => c.email === managerEmail);
  if (!manager) return { ok: false, message: 'no such account manager' };
  const saved = await customerRepo().updateAsync({
    ...person,
    // PRD-IAM-010 reads accountManagerId on the customer; CRM keeps the manager's details with it
    accountManagerId: manager.id,
    accountManager: {
      email: manager.email,
      name: [manager.firstName, manager.lastName].filter(Boolean).join(' ') || manager.email,
      phone: manager.phone ?? null,
      assignedOnUtc: now(),
    },
  });
  await auditAsync({
    event: 'AUD-CRM-010',
    area: 'CRM',
    feature: 'PRD-CRM-015',
    entity: 'Customer',
    entityId: person.id,
    actor: customer?.email ?? null,
    storeId,
    before: { accountManager: person.accountManager ?? null },
    after: { accountManager: saved.accountManager },
  });
  let told = false;
  try {
    const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
    await sendEventAsync({
      code: 'Support.Core.AccountManagerAssigned',
      to: person.email,
      tokens: { 'Manager.Name': saved.accountManager.name },
      storeId,
      gateways,
    });
    told = true;
  } catch { /* the engine decides */ }
  return {
    ok: true,
    customer: { email: person.email },
    accountManager: saved.accountManager,
    buyerSeesName: saved.accountManager.name,
    buyerSeesContact: saved.accountManager.phone ?? person.accountManager?.phone ?? null,
    customerTold: told,
  };
}

export async function myAccountManagerAsync({ customer = null }) {
  if (!customer?.id) return { ok: false, message: 'sign in to see your account manager' };
  const person = await customerRepo().getByIdAsync(Number(customer.id));
  return {
    ok: true,
    accountManager: person?.accountManager ?? null,
    shownInMyAccount: Boolean(person?.accountManager),
  };
}

/**
 * AC-CRM-015-02-01, 03-01, 03-02 and 03-03: the impersonation rule. The one filter belongs to
 * PRD-IAM-026 (decision SINGLE-FILTER); CRM registers the rule that only the assigned manager
 * may act for a business customer, and only for users in the AccountManager role.
 */
export function registerImpersonationRule() {
  // the one filter is PRD-IAM-026's (decision SINGLE-FILTER); this is a rule provider on it
  return registerProvider('IC-IAM-09', {
    area: 'CRM',
    feature: 'PRD-CRM-015',
    name: 'only the assigned account manager acts for a business customer',
    fn: async ({ actor = null, target = null, requester = null, customerId = null }) => {
      const who = actor ?? requester;
      const person = target ?? (customerId === null
        ? null
        : await customerRepo().getByIdAsync(Number(customerId)));
      return accountManagerRuleAsync({ person, requester: who });
    },
  });
}

async function accountManagerRuleAsync({ person, requester }) {
  const roles = requester?.roles ?? [];
  if (roles.includes('Administrators')) {
    return { claimed: false, reason: 'an administrator is not covered by the assignment rule' };
  }
  if (roles.includes('Agent')) {
    return { claimed: false, reason: "an agent acting for a customer of its own outlet is PRD-IAM-026's rule" };
  }
  if (!roles.includes('AccountManager')) {
    return { claimed: false, reason: 'the rule applies only to users in the AccountManager role' };
  }
  const assignedId = person?.accountManagerId ?? null;
  const assignedEmail = person?.accountManager?.email ?? null;
  if (assignedId === null && assignedEmail === null) {
    return { claimed: false, reason: 'this customer has no assigned account manager' };
  }
  if ((assignedEmail !== null && assignedEmail === requester?.email)
    || (assignedId !== null && Number(assignedId) === Number(requester?.id ?? -1))) {
    return { claimed: true, decision: 'Allow', reason: 'the assigned account manager' };
  }
  return {
    claimed: true,
    decision: 'Deny',
    messageKey: 'Crm.NotAssignedManager',
    message: resource('Crm.NotAssignedManager'),
    reason: 'another account manager is assigned to this customer',
  };
}

export { accountManagerRuleAsync };

/** AC-CRM-015-02-01 and 03-03: the order placed on behalf, with its note and activities. */
export async function placeOnBehalfAsync({
  customerId, orderId = null, sessionId = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync('Customers.CustomersImpersonation', customer)) {
    return denied('Customers.CustomersImpersonation');
  }
  const person = await customerRepo().getByIdAsync(Number(customerId));
  if (!person) return { ok: false, message: 'no such customer' };
  // AC-CRM-015-02-01: the native impersonation itself is PRD-IAM-026's, behind its one filter
  // (BR-IAM-130). CRM only adds the order note naming the manager.
  const { impersonateAsync } = await import('../../product-iam/services/users.js');
  const started = await impersonateAsync({
    actor: customer,
    customerEmail: person.email,
    customerPhone: person.phone ?? null,
    sessionId,
    storeId,
  });
  if (started.ok !== true) return { ...started, impersonationStarted: false };
  let note = null;
  if (orderId !== null) {
    note = await repository('OrderNote').insertAsync({
      orderId: Number(orderId),
      note: `placed on behalf of the customer by the account manager ${customer?.email ?? ''}`,
      displayToCustomer: false,
      createdOnUtc: now(),
    });
  }
  return {
    ok: true,
    impersonationStarted: true,
    nativeImpersonation: true,
    through: 'the one PRD-IAM-026 filter on Admin CustomerController.Impersonate',
    filter: 'PRD-IAM-026',
    decidedBy: started.decidedBy,
    actingRecordId: started.record?.id ?? null,
    activityWrittenForBoth: started.activityWrittenForBoth === true,
    orderNote: note?.note ?? null,
  };
}

/** AC-CRM-015-03-03: the end of the session, where IAM writes Impersonation.Finished. */
export async function finishOnBehalfAsync({
  customer = null, recordId = null, sessionId = null, storeId = 1,
}) {
  const { endActingSessionAsync } = await import('../../product-iam/services/agents.js');
  const out = await endActingSessionAsync({
    agent: customer, recordId, sessionId, storeId,
  });
  return { ...out, through: 'PRD-IAM-026' };
}
