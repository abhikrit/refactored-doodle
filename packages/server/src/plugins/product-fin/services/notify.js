// BR-FIN-013: every FIN notification is sent by TRK-005 through IC-TRK-04 SendEvent; FIN
// registers its event codes at installation and sends no message itself. TRK-006 opt-outs apply.

import { registerEventCode, sendEventAsync as trkSendEventAsync, isEventCodeRegistered } from '../../product-trk/services/event-codes.js';

export const FIN_EVENT_CODES = [
  { code: 'Fin.Core.ReferralStatusChanged', feature: 'PRD-FIN-001', content: 'Your finance application %Referral% with %Partner% is now %Status%.' },
  { code: 'Fin.Core.RepaymentDeducted', feature: 'PRD-FIN-001', content: 'A loan repayment of %Amount% was deducted from settlement %Settlement%.' },
  { code: 'Fin.Core.InvoiceFinancingDecided', feature: 'PRD-FIN-002', content: 'Your request to finance invoice %Invoice% was %Decision%. %Amount%' },
  { code: 'Fin.Core.PolicyIssued', feature: 'PRD-FIN-003', content: 'Your insurance policy %Policy% for order %Order% has been issued.' },
  { code: 'Fin.Core.PolicyIssueFailed', feature: 'PRD-FIN-003', content: 'The insurance policy for order %Order% could not be issued; the premium is being refunded.' },
  { code: 'Fin.Core.ClaimStatusChanged', feature: 'PRD-FIN-003', content: 'Your claim %Claim% is now %Status%. %Reason%' },
  { code: 'Fin.Core.PartnerFulfilmentCompleted', feature: 'PRD-FIN-005', content: 'Your %Service% was completed by %Partner%. Receipt %Receipt%.' },
  { code: 'Fin.Core.PartnerFulfilmentFailed', feature: 'PRD-FIN-005', content: 'Your %Service% could not be completed by %Partner%; the amount is being refunded.' },
];

export function registerEventCodes() {
  for (const entry of FIN_EVENT_CODES) {
    registerEventCode({
      code: entry.code,
      owner: 'Product.FIN',
      feature: entry.feature,
      category: 'Operations',
      defaultChannels: ['email', 'sms'],
      content: { email: entry.content, sms: entry.content },
    });
  }
  return FIN_EVENT_CODES.map((e) => e.code);
}

/** The one way FIN asks for a message; a send that cannot happen never stops the business step. */
export async function sendEventAsync({
  code, to, tokens = {}, storeId = 1, feature = 'PRD-FIN-001',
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
