// Section 11.2 and decision MSG-ROUTE: RPT sends no message itself. The one administrator
// notification it needs is the TRK-005 event code Analytics.Core.ExtractFailed, registered through
// IC-TRK-04 RegisterEventCode at installation and sent with SendEvent.

import { registerEventCode, sendEventAsync as trkSendEventAsync, isEventCodeRegistered } from '../../product-trk/services/event-codes.js';

export const RPT_EVENT_CODES = [
  {
    code: 'Analytics.Core.ExtractFailed',
    feature: 'PRD-RPT-003',
    content: 'The extract of %Dataset% failed at %At%: %Reason%. The next run restarts from the last successful watermark.',
  },
];

export function registerEventCodes() {
  for (const entry of RPT_EVENT_CODES) {
    registerEventCode({
      code: entry.code,
      owner: 'Product.RPT',
      feature: entry.feature,
      category: 'Operations',
      defaultChannels: ['email'],
      content: { email: entry.content },
    });
  }
  return RPT_EVENT_CODES.map((e) => e.code);
}

export async function sendEventAsync({
  code, to, tokens = {}, storeId = 1, feature = 'PRD-RPT-003',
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
