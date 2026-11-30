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
    // SEL knows a seller, a customer or an address; TRK wants a person with a language, so the
    // seller's owner is resolved here rather than leaving TRK to guess
    let customer = null;
    let email = typeof to === 'string' ? to : (to.email ?? null);
    let resolvedBy = 'the address SEL was given';
    if (typeof to !== 'string') {
      if (to.customerId) {
        customer = await repository('Customer').getByIdAsync(Number(to.customerId));
        resolvedBy = 'the customer SEL named';
      } else if (to.vendorId) {
        const owners = await repository('Customer')
          .getAllAsync((c) => Number(c.vendorId) === Number(to.vendorId));
        customer = owners[0] ?? null;
        if (!customer) {
          const vendor = await repository('Vendor').getByIdAsync(Number(to.vendorId));
          email = email ?? vendor?.email ?? null;
          resolvedBy = 'the seller record, which has no user of its own yet';
        } else {
          resolvedBy = 'the owner of the seller account';
        }
      } else if (email) {
        customer = await repository('Customer').getOneAsync((c) => c.email === email);
      }
    } else {
      customer = await repository('Customer').getOneAsync((c) => c.email === email);
    }
    if (!customer && !email) {
      await repository('Log').insertAsync({
        level: 'Warning',
        shortMessage: `A seller notification had nobody to go to: ${code}`,
        fullMessage: JSON.stringify(to),
        feature: 'PRD-SEL-020',
        createdOnUtc: new Date().toISOString(),
      });
      return { ok: false, noRecipient: true, logged: true, code };
    }
    recipients = [{
      customer: customer ?? null,
      email: customer?.email ?? email,
      phone: customer?.phone ?? null,
      languageId: customer?.languageId ?? null,
      resolvedBy,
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

/* ============================================== PRD-SEL-020 the seller notices ====== */

// AC-SEL-020-01-03: CRM publishes Complaint.Created; the SEL consumer only enqueues the notice,
// and the job below sends it. The complaint reference and the response due date come from the
// event, because CRM-004 owns both.
const complaintQueue = [];

export const enqueueComplaintNoticeAsync = async (payload = {}) => {
  complaintQueue.push({
    vendorId: payload.vendorId ?? payload.sellerId ?? null,
    ticketReference: payload.ticketReference ?? payload.ticket ?? null,
    category: payload.category ?? null,
    responseDueOnUtc: payload.responseDueOnUtc ?? payload.dueOnUtc ?? null,
    storeId: payload.storeId ?? 1,
    queuedOnUtc: new Date().toISOString(),
  });
  return { ok: true, queued: complaintQueue.length };
};

export const complaintQueueState = () => complaintQueue.map((job) => ({ ...job }));

/** The job that drains the queue: one SEL event code per complaint, through TRK-005. */
export async function runComplaintNoticeTaskAsync({ storeId = 1, gateways = null } = {}) {
  const sent = [];
  while (complaintQueue.length > 0) {
    const job = complaintQueue.shift();
    if (!job.vendorId) continue;
    // eslint-disable-next-line no-await-in-loop
    const told = await sendSelEventAsync({
      code: 'Sel.Core.ComplaintRegistered',
      to: { vendorId: job.vendorId },
      tokens: {
        reference: job.ticketReference ?? '',
        category: job.category ?? '',
        dueOn: job.responseDueOnUtc ?? '',
      },
      storeId: job.storeId ?? storeId,
      gateways,
    });
    sent.push({
      vendorId: job.vendorId,
      ticketReference: job.ticketReference,
      responseDueOnUtc: job.responseDueOnUtc,
      sent: told?.ok === true,
      channels: told?.channels ?? null,
      fallbackUsed: told?.fallbackUsed ?? false,
    });
  }
  return {
    ok: true,
    sent,
    owner: 'PRD-CRM-004 owns the complaint itself and is not built in this wave',
    contract: 'IC-TRK-04 SendEvent',
  };
}

/**
 * AC-SEL-020-01-01: the order events a seller is told about use the native vendor templates,
 * which TRK-005 owns as the IWorkflowMessageService override; SEL adds no template of its own.
 */
export async function orderNoticeStateAsync({ storeId = 1 } = {}) {
  const templates = await repository('MessageTemplate').getAllAsync(() => true);
  const rows = NATIVE_VENDOR_TEMPLATES.map((name) => {
    const template = templates.find((t) => t.name === name || t.systemName === name) ?? null;
    return {
      name,
      installed: template !== null,
      active: template?.isActive ?? null,
      sentThrough: 'PRD-TRK-005 (the IWorkflowMessageService override)',
    };
  });
  return {
    ok: true,
    templates: rows,
    furtherChannels: 'where TRK-005 maps the event to SMS or an app message, the seller gets that too',
    language: 'the seller s own language, which TRK resolves',
    rule: 'BR-SEL-022',
    storeId: Number(storeId),
  };
}
