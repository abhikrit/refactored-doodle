// BR-SEL-022: SEL sends no message itself. Order events use the native vendor templates through
// the TRK-005 override; everything else is a SEL event code registered with TRK at installation
// (IC-TRK-04 RegisterEventCode) and sent through IC-TRK-04 SendEvent, so TRK-006 preferences and
// opt-outs apply.

import { repository } from '../../../core/repository.js';
import { resource, resourceExists } from '../../../core/messages.js';
import {
  registerEventCodeAsync, isEventCodeRegistered, sendNotificationAsync,
} from '../../product-trk/services/notifications.js';

/** The event codes BR-SEL-022 lists, each named after the message key that holds its text. */
export const SEL_EVENT_CODES = [
  { code: 'Sel.ApplicationApproved.SellerNotification', feature: 'PRD-SEL-003', channels: ['email'], textKey: 'Sel.ApplicationApproved' },
  { code: 'Sel.ApplicationRejected.SellerNotification', feature: 'PRD-SEL-003', channels: ['email'], textKey: 'Sel.ApplicationRejected' },
  { code: 'Sel.DocumentExpiring.SellerNotification', feature: 'PRD-SEL-002', channels: ['email', 'sms'], textKey: 'Sel.DocumentExpiring' },
  { code: 'Sel.PayoutAccountChangePending.SellerNotification', feature: 'PRD-SEL-005', channels: ['email', 'sms'], textKey: 'Sel.PayoutAccountChangePending' },
  { code: 'Sel.PanelExpiring.SellerNotification', feature: 'PRD-SEL-014', channels: ['email'], textKey: 'Sel.PanelExpiring' },
  { code: 'Sel.Core.VerificationDecided', feature: 'PRD-SEL-003', channels: ['email'] },
  { code: 'Sel.Core.DocumentResubmissionRequested', feature: 'PRD-SEL-002', channels: ['email'] },
  { code: 'Sel.Core.DocumentRejected', feature: 'PRD-SEL-002', channels: ['email'] },
  { code: 'Sel.Core.DocumentExpired', feature: 'PRD-SEL-002', channels: ['email'] },
  { code: 'Sel.Core.PayoutAccountChangeDecided', feature: 'PRD-SEL-005', channels: ['email'] },
  { code: 'Sel.Core.SettlementPaid', feature: 'PRD-SEL-017', channels: ['email'] },
  { code: 'Sel.Core.SettlementFailed', feature: 'PRD-SEL-017', channels: ['email'] },
  { code: 'Sel.Core.CommissionInvoiceIssued', feature: 'PRD-SEL-025', channels: ['email'] },
  { code: 'Sel.Core.CommissionInvoiceOverdue', feature: 'PRD-SEL-025', channels: ['email'] },
  { code: 'Sel.Core.KpiWarning', feature: 'PRD-SEL-011', channels: ['email', 'inapp'] },
  { code: 'Sel.Core.AppealDecided', feature: 'PRD-SEL-013', channels: ['email'] },
  { code: 'Sel.Core.ComplaintRegistered', feature: 'PRD-SEL-020', channels: ['email'] },
  { code: 'Sel.Core.Invitation', feature: 'PRD-SEL-015', channels: ['email', 'sms'] },
];

/** The native vendor templates SEL relies on rather than writing its own (section 13). */
export const NATIVE_VENDOR_TEMPLATES = [
  'VendorAccountApply.StoreOwnerNotification',
  'OrderPlaced.VendorNotification',
  'OrderPaid.VendorNotification',
  'OrderCancelled.VendorNotification',
  'QuantityBelow.VendorNotification',
];

export function registerSelEventCodes() {
  const registered = [];
  for (const entry of SEL_EVENT_CODES) {
    const key = entry.textKey ?? entry.code;
    const text = resourceExists(key) ? resource(key) : null;
    registered.push(registerEventCodeAsync({
      code: entry.code,
      owningModule: 'Product.SEL',
      feature: entry.feature,
      category: 'Customers',
      defaultChannels: entry.channels,
      content: Object.fromEntries(entry.channels.map((channel) => [channel, text])),
    }));
  }
  return {
    registered: registered.length,
    codes: registered.map((r) => r.code),
    nativeTemplates: NATIVE_VENDOR_TEMPLATES,
    rule: 'BR-SEL-022',
  };
}

export const selEventCodesRegistered = () => SEL_EVENT_CODES.map((entry) => ({
  ...entry,
  registered: isEventCodeRegistered(entry.code),
  defaultText: resourceExists(entry.textKey ?? entry.code) ? resource(entry.textKey ?? entry.code) : null,
}));

/** Every SEL notification goes out this way; a code TRK does not know is refused and logged. */
export async function sendSelEventAsync({
  code, to = null, tokens = {}, storeId = 1, gateways = null, onlyChannels = null,
}) {
  let recipients = null;
  if (to) {
    const customer = await repository('Customer').getOneAsync((c) => c.email === to);
    recipients = [{
      customer: customer ?? null,
      email: to,
      phone: customer?.phone ?? null,
      languageId: customer?.languageId ?? null,
      resolvedBy: 'the address SEL was given',
    }];
  }
  const result = await sendNotificationAsync({
    key: code, tokens, recipients, storeId, gateways, onlyChannels,
  });
  if (result.ok === false && result.unknownKey) {
    await repository('Log').insertAsync({
      level: 'Error',
      shortMessage: `A seller notification was refused: ${code} is not registered`,
      fullMessage: result.message,
      feature: 'PRD-SEL-020',
      createdOnUtc: new Date().toISOString(),
    });
    return { ok: false, refusedByTrk: true, logged: true, code };
  }
  return { ok: true, ...result };
}
