// BR-SVC-102: SVC sends no message itself. It registers its event codes with TRK-005 through
// IC-TRK-04 RegisterEventCode at installation and asks the engine to send through SendEvent; the
// engine decides channel, template and language, and the TRK-006 opt-outs apply.

import { registerEventCode, sendEventAsync as trkSendEventAsync, isEventCodeRegistered } from '../../product-trk/services/event-codes.js';

/** Exactly the codes BR-SVC-102 names, with the feature each belongs to. */
export const SVC_EVENT_CODES = [
  { code: 'Svc.ConfirmService', feature: 'PRD-SVC-005', content: 'Your service %Service% is marked as completed. Please confirm it was delivered or tell us if it was not: %Link%' },
  { code: 'Svc.Core.BookingConfirmed', feature: 'PRD-SVC-003', content: 'Your booking for %Service% is confirmed for %Date%.' },
  { code: 'Svc.Core.BookingRescheduled', feature: 'PRD-SVC-003', content: 'Your booking for %Service% has moved to %Date%.' },
  { code: 'Svc.Core.BookingCancelled', feature: 'PRD-SVC-003', content: 'Your booking for %Service% on %Date% is cancelled. %Reason%' },
  { code: 'Svc.Core.CancellationFeeApplied', feature: 'PRD-SVC-003', content: 'A cancellation fee of %Fee% applies to your booking for %Service%. %Refund% will be refunded.' },
  { code: 'Svc.Core.BookingReminder', feature: 'PRD-SVC-010', content: 'Reminder: your %Service% is on %Date%.' },
  { code: 'Svc.Core.VoucherIssued', feature: 'PRD-SVC-009', content: 'Your voucher for %Service% is %Code%. Show it to the provider: %Qr%' },
  { code: 'Svc.Core.BalanceDue', feature: 'PRD-SVC-004', content: 'The balance of %Amount% for your booking of %Service% is due by %Date%.' },
  { code: 'Svc.Core.BalanceOverdue', feature: 'PRD-SVC-004', content: 'The balance of %Amount% for your booking of %Service% is overdue.' },
  { code: 'Svc.Core.SlaAtRisk', feature: 'PRD-SVC-011', content: 'Service order %Order% is close to its %Target% target (due %Due%).' },
  { code: 'Svc.Core.SlaBreached', feature: 'PRD-SVC-011', content: 'Service order %Order% has missed its %Target% target (due %Due%).' },
  { code: 'Svc.Core.FeedbackRequest', feature: 'PRD-SVC-010', content: 'How did we do with %Service%? Please leave a review: %Link%' },
  { code: 'Svc.Core.NotDelivered', feature: 'PRD-SVC-005', content: 'A customer reports that %Service% on order %Order% was not delivered: %Reason%' },
  { code: 'Svc.Core.QualificationExpired', feature: 'PRD-SVC-002', content: 'The qualification %Qualification% of %Resource% expired on %Date%. %Bookings% future bookings need another resource.' },
];

export function registerEventCodes() {
  for (const entry of SVC_EVENT_CODES) {
    registerEventCode({
      code: entry.code,
      owner: 'Product.SVC',
      feature: entry.feature,
      category: 'Operations',
      defaultChannels: ['email', 'sms'],
      content: { email: entry.content, sms: entry.content },
    });
  }
  return SVC_EVENT_CODES.map((e) => e.code);
}

/**
 * The one way SVC asks for a message. A code the engine does not know, or a send that fails, never
 * stops the business step: SVC reports that nothing was sent instead.
 */
export async function sendEventAsync({
  code, to, tokens = {}, storeId = 1, feature = 'PRD-SVC-005',
}) {
  if (!to) return { sent: false, reason: 'no recipient', code };
  if (!isEventCodeRegistered(code)) return { sent: false, reason: `${code} is not registered with TRK-005`, code };
  try {
    const messages = await trkSendEventAsync({
      code, to, tokens, storeId,
    });
    return {
      sent: (messages ?? []).length > 0, code, messages, sentBy: 'PRD-TRK-005', feature,
    };
  } catch (err) {
    return { sent: false, code, reason: err.message };
  }
}
