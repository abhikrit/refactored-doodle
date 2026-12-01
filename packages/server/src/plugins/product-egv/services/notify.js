// BR-EGV-016: EGV sends no message itself. It registers its event codes with TRK-005 through
// IC-TRK-04 RegisterEventCode at installation and asks the engine to send through SendEvent; the
// engine decides channel, template and language, and TRK-006 opt-outs apply.

import { registerEventCode, sendEventAsync as trkSendEventAsync, isEventCodeRegistered } from '../../product-trk/services/event-codes.js';

/** The application statuses that carry an Egv.Status.* code (section 11.2). */
export const STATUS_CODES = [
  'AwaitingFee', 'UnderReview', 'ResubmissionRequested', 'Approved', 'Rejected', 'Issued', 'Closed', 'Cancelled',
].map((status) => `Egv.Status.${status}`);

/** The other codes BR-EGV-016 names. */
export const EGV_EVENT_CODES = [
  ...STATUS_CODES.map((code) => ({
    code,
    feature: 'PRD-EGV-002',
    content: `Your application %Application% is now %Status%. %Reason%`,
  })),
  { code: 'Egv.Core.ResubmissionRequested', feature: 'PRD-EGV-002', content: 'The agency needs a new copy of a document for application %Application%: %Reason%' },
  { code: 'Egv.Core.ApplicationToReview', feature: 'PRD-EGV-002', content: 'Application %Application% is waiting for review at agency %Agency%.' },
  { code: 'Egv.Core.AppointmentConfirmed', feature: 'PRD-EGV-003', content: 'Your appointment for application %Application% is on %Date% at %Outlet%, %Address%.' },
  { code: 'Egv.Core.AppointmentChanged', feature: 'PRD-EGV-003', content: 'Your appointment for application %Application% has changed to %Date% at %Outlet%.' },
  { code: 'Egv.Core.AppointmentReminder', feature: 'PRD-EGV-003', content: 'Reminder: your appointment for application %Application% is on %Date% at %Outlet%.' },
  { code: 'Egv.Core.FeeNotificationFailed', feature: 'PRD-EGV-005', content: 'The fee notification for application %Application% to %Agency% failed after %Attempts% attempts.' },
];

export function registerEventCodes() {
  for (const entry of EGV_EVENT_CODES) {
    registerEventCode({
      code: entry.code,
      owner: 'Product.EGV',
      feature: entry.feature,
      category: 'Operations',
      defaultChannels: ['email', 'sms'],
      content: { email: entry.content, sms: entry.content },
    });
  }
  return EGV_EVENT_CODES.map((e) => e.code);
}

/**
 * The one way EGV asks for a message. A code the engine does not know, or a send that fails, never
 * stops the business step: EGV reports that nothing was sent instead.
 */
export async function sendEventAsync({
  code, to, tokens = {}, storeId = 1, feature = 'PRD-EGV-002',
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
