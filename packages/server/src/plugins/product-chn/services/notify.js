// Decision MSG-ROUTE: CHN sends no notification of its own. It registers the few event codes it
// needs with TRK-005 through IC-TRK-04 RegisterEventCode and asks the engine to send; the engine
// decides channel, template and language and applies the TRK-006 opt-outs.
//
// A reply to an inbound message (an SMS command answer, a WhatsApp or WeChat agent reply) is a
// different thing: it travels outside TRK-005, and the sender asks IC-TRK-06 CheckAllowed first.

import { registerEventCode, sendEventAsync as trkSendEventAsync, isEventCodeRegistered } from '../../product-trk/services/event-codes.js';

export const CHN_EVENT_CODES = [
  { code: 'Chn.SmsOptOutConfirmed', feature: 'PRD-CHN-012', content: 'You will no longer receive these messages. Reply START to receive them again.' },
  { code: 'Chn.SmsOptInConfirmed', feature: 'PRD-CHN-012', content: 'You will receive our messages again. Reply STOP to stop them.' },
];

export function registerEventCodes() {
  for (const entry of CHN_EVENT_CODES) {
    registerEventCode({
      code: entry.code,
      owner: 'Product.CHN',
      feature: entry.feature,
      // an opt-out confirmation is mandatory: a customer who just said stop still gets told so
      category: 'Account',
      defaultChannels: ['sms'],
      content: { sms: entry.content, email: entry.content },
    });
  }
  return CHN_EVENT_CODES.map((e) => e.code);
}

export async function sendEventAsync({
  code, to, tokens = {}, storeId = 1, feature = 'PRD-CHN-012',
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
