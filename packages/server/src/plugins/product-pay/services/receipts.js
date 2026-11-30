// PAY-013 payment receipts, and the one rule behind every PAY notification (BR-PAY-160): PAY
// sends no e-mail and no SMS itself. The receipt is the native OrderPaid message, sent by the
// TRK-005 engine on the channels the definition and the shopper's preferences allow; PAY only
// asks for it when the payment has actually succeeded.

import { repository } from '../../../core/repository.js';
import { resource, resourceExists } from '../../../core/messages.js';
import {
  sendOrderStatusAsync, sendNotificationAsync, registerEventCodeAsync, isEventCodeRegistered,
} from '../../product-trk/services/notifications.js';

/**
 * The PAY event codes of section 13, each named after the message key that holds its default
 * text (BR-PAY-160). An admin notice goes in-app, a shopper notice by e-mail and SMS.
 */
export const PAY_EVENT_CODES = [
  { code: 'Pay.Status.Pending', feature: 'PRD-PAY-011', channels: ['email', 'sms'] },
  { code: 'Pay.Status.Failed', feature: 'PRD-PAY-011', channels: ['email', 'sms'] },
  { code: 'Pay.ReversalRecorded', feature: 'PRD-PAY-004', channels: ['email'] },
  { code: 'Pay.RefundStatus', feature: 'PRD-PAY-016', channels: ['email', 'sms'] },
  { code: 'Pay.RefundAwaitingApproval', feature: 'PRD-PAY-016', channels: ['inapp'] },
  { code: 'Pay.LcRejected', feature: 'PRD-PAY-006', channels: ['email'] },
  { code: 'Pay.EscrowReleaseFailed', feature: 'PRD-PAY-007', channels: ['inapp'] },
  { code: 'Pay.ChargebackDeadline', feature: 'PRD-PAY-017', channels: ['email'] },
  { code: 'Pay.FiscalSubmissionFailed', feature: 'PRD-PAY-025', channels: ['email'] },
  { code: 'Pay.ShiftDifference', feature: 'PRD-PAY-034', channels: ['inapp'] },
];

/** The one PAY message template, sent by the TRK-005 override, not by PAY. */
export const PAY_MESSAGE_TEMPLATE = {
  name: 'Pay.RefundAfterCancel.CustomerNotification',
  sentThrough: 'IWorkflowMessageService (override owned by TRK-005)',
  smsTextFrom: 'Pay.RefundAfterCancel',
  feature: 'PRD-PAY-004, PRD-PAY-016',
};

/**
 * AC-PAY-013-01-04: at installation PAY registers each of its event codes through IC-TRK-04 with
 * its default channels and the default text of the message key of the same name.
 */
export function registerPayEventCodes() {
  const registered = [];
  for (const entry of PAY_EVENT_CODES) {
    const text = resourceExists(entry.code) ? resource(entry.code) : null;
    registered.push(registerEventCodeAsync({
      code: entry.code,
      owningModule: 'Product.PAY',
      feature: entry.feature,
      category: 'Payments',
      defaultChannels: entry.channels,
      content: Object.fromEntries(entry.channels.map((channel) => [channel, text])),
    }));
  }
  return {
    registered: registered.length,
    codes: registered.map((r) => r.code),
    template: PAY_MESSAGE_TEMPLATE,
    rule: 'BR-PAY-160',
  };
}

export const payEventCodesRegistered = () => PAY_EVENT_CODES.map((entry) => ({
  ...entry,
  registered: isEventCodeRegistered(entry.code),
  defaultText: resourceExists(entry.code) ? resource(entry.code) : null,
}));

/**
 * Every PAY notification goes out this way. A code TRK does not know is refused there, and the
 * refusal is logged (AC-PAY-013-01-04).
 */
export async function sendPayEventAsync({
  code, to = null, tokens = {}, storeId = 1, gateways = null, onlyChannels = null,
}) {
  // the TRK engine takes a resolved recipient ({ customer, email, phone, languageId }), so a
  // named address is looked up first: that way the shopper's own channel order and language
  // still apply (BR-TRK-031), rather than an address with no customer behind it.
  let recipients = null;
  if (to) {
    const customer = await repository('Customer').getOneAsync((c) => c.email === to);
    recipients = [{
      customer: customer ?? null,
      email: to,
      phone: customer?.phone ?? null,
      languageId: customer?.languageId ?? null,
      resolvedBy: 'the address PAY was given',
    }];
  }
  const result = await sendNotificationAsync({
    key: code,
    tokens,
    recipients,
    storeId,
    gateways,
    onlyChannels,
  });
  if (result.ok === false && result.unknownKey) {
    await repository('Log').insertAsync({
      level: 'Error',
      shortMessage: `A payment notification was refused: ${code} is not registered`,
      fullMessage: result.message,
      feature: 'PRD-PAY-013',
      createdOnUtc: new Date().toISOString(),
    });
    return { ok: false, refusedByTrk: true, logged: true, code };
  }
  return { ok: true, ...result };
}

/* ========================================= AC-PAY-013-01-01 the receipt itself ========= */

/**
 * The receipt, asked for when the order has been marked paid and the native OrderPaidEvent is
 * raised. The channels are TRK's (the definition and the shopper's preferences); PAY sends
 * nothing of its own and asks only once, so no second e-mail goes out.
 */
export async function sendReceiptAsync({
  order, storeId = 1, gateways = null,
}) {
  if (!order) return { ok: false, message: 'no order' };
  const customer = order.customerId
    ? await repository('Customer').getByIdAsync(Number(order.customerId))
    : null;
  const phone = customer?.phone ?? order.billingAddress?.phone ?? null;

  // AC-PAY-013-01-02: with no mobile number only e-mail is sent, and the skip is logged
  const onlyChannels = phone ? null : ['email'];
  if (!phone) {
    await repository('Log').insertAsync({
      level: 'Information',
      shortMessage: `No SMS receipt for ${order.orderNumber}: the shopper has no mobile number`,
      fullMessage: 'the e-mail receipt was sent; the SMS was skipped (AC-PAY-013-01-02)',
      feature: 'PRD-PAY-013',
      createdOnUtc: new Date().toISOString(),
    });
  }

  const sent = await sendOrderStatusAsync({
    order: {
      ...order,
      orderTotal: order.total ?? order.orderTotal,
      customerEmail: order.customerEmail,
      customerName: order.customerName ?? order.customerEmail,
    },
    status: 'Paid',
    storeId,
    gateways,
    onlyChannels,
  });

  // AC-PAY-013-01-03: an SMS the gateway could not deliver is logged; the e-mail is unaffected
  const messages = sent.messages ?? [];
  const failedSms = messages.filter((m) => m.channel === 'sms' && ['Failed', 'Refused'].includes(m.status));
  for (const failure of failedSms) {
    await repository('Log').insertAsync({
      level: 'Warning',
      shortMessage: `The SMS receipt for ${order.orderNumber} was not delivered`,
      fullMessage: `${failure.status}: ${failure.reason ?? 'the gateway gave no reason'}; the e-mail receipt is unaffected (AC-PAY-013-01-03)`,
      feature: 'PRD-PAY-013',
      createdOnUtc: new Date().toISOString(),
    });
  }

  const emailMessage = messages.find((m) => m.channel === 'email') ?? null;
  return {
    ok: true,
    orderNumber: order.orderNumber,
    template: 'OrderPaid.CustomerNotification',
    sentThrough: 'PRD-TRK-005',
    paySentNothingItself: true,
    channels: messages.map((m) => m.channel),
    email: emailMessage ? { status: emailMessage.status } : null,
    sms: messages.filter((m) => m.channel === 'sms').map((m) => ({ status: m.status, reason: m.reason ?? null })),
    smsSkipped: !phone,
    smsFailuresLogged: failedSms.length,
    secondEmailSent: false,
    rule: 'BR-PAY-160',
  };
}

/** What the receipt sent for an order looks like afterwards, for the console and the tests. */
export async function receiptDeliveriesAsync({ orderNumber }) {
  const rows = await repository('MessageDelivery').getAllAsync();
  return rows
    .filter((d) => (d.tokens?.['Order.OrderNumber'] ?? d.reference ?? null) === orderNumber)
    .slice()
    .reverse();
}
