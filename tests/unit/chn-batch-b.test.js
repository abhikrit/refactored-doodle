// PRD-CHN-005 the SMS channel, PRD-CHN-012 sender ID, opt-out keywords and quiet hours.
// One test per acceptance criterion, named by the AC ID.
//
// The SMS aggregator is an external system the source does not name, so it is a mock behind
// IC-CHN-01 (decision P-3). TRK-006 keeps every preference and opt-out: CHN keeps none
// (BR-CHN-020), so each test reads the answer back from TRK.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, SESSIONS } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { saveSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { messageGateways } from '../../packages/mocks/src/index.js';
import {
  queueSmsAsync, sendQueuedAsync, deliveryReceiptAsync, inboundSmsAsync, queueAsync,
  SMS_STATE, SMS_PURPOSE, configurationCheckAsync, registerSmsAdapter, smsCapabilities,
} from '../../packages/server/src/plugins/product-chn/services/sms.js';
import { providers } from '../../packages/server/src/core/providers.js';

let api;

before(async () => {
  api = await startAsync();
  for (let n = 1; n <= 13; n += 1) {
    await saveSettingAsync(`productfeature.prd-chn-${String(n).padStart(3, '0')}`, true, 0);
  }
  await saveSettingAsync('channelssettings.smssenderid', 'MPCSHOP', 0);
  await saveSettingAsync('channelssettings.smsoptoutkeywords', ['STOP'], 0);
  await saveSettingAsync('channelssettings.smsoptinkeywords', ['START'], 0);
  await saveSettingAsync('channelssettings.smscommandkeywords', { orderStatus: 'STATUS' }, 0);
  await api.post('/api/channels/sms/providers', {
    systemName: 'Sms.Gateway', name: 'The aggregator', primary: true,
  });
});
after(() => api?.stop());

const now = () => new Date().toISOString();
const SIG = 'sig-Sms.Gateway';

async function orderForAsync({ customerId, orderNumber, status = 'Processing', billingAddressId = null }) {
  return repository('Order').insertAsync({
    customerId: Number(customerId),
    orderNumber,
    orderStatus: status,
    paymentStatus: 'Paid',
    total: 100,
    subtotal: 100,
    billingAddressId,
    createdOnUtc: now(),
    storeId: 1,
  });
}

/* ====================================================== PRD-CHN-005 ==================== */

describe('PRD-CHN-005 the SMS channel', () => {
  test('AC-CHN-005-01-01', async () => {
    // "an SMS provider adapter is active, when TRK-005 sends through IC-TRK-02 Send (idempotency
    //  key = TRK message id) or IAM-002 sends a one-time code through IC-IAM-01 SendCode, then the
    //  message is queued as QueuedSms (SM-CHN-01), sent through the adapter, and the provider's
    //  delivery receipt sets it Delivered or Failed; a TRK-005 status is reported through
    //  IC-TRK-02 DeliveryReceipt"
    const queued = await queueSmsAsync({
      to: '+265991000101', text: 'Your parcel is ready.', idempotencyKey: 'trk-msg-1',
    });
    assert.equal(queued.queued, true, JSON.stringify(queued).slice(0, 200));
    assert.equal(queued.message.status, SMS_STATE.Queued);
    assert.equal(queued.stateModel, 'SM-CHN-01');
    const sent = await sendQueuedAsync({ queuedSmsId: queued.message.id, gateways: messageGateways });
    assert.equal(sent.status, SMS_STATE.Sent, JSON.stringify(sent).slice(0, 200));
    assert.ok(sent.providerMessageId, 'the adapter returned a provider message id');
    const delivered = await deliveryReceiptAsync({
      providerMessageId: sent.providerMessageId, status: 'Delivered', gateways: messageGateways,
    });
    assert.equal(delivered.status, SMS_STATE.Delivered);
    assert.match(delivered.contract, /IC-TRK-02 DeliveryReceipt/);
    assert.ok(delivered.passedToTrk007, 'the status is reported to TRK');
    // the one-time code path reaches the same channel
    const code = await queueSmsAsync({
      to: '+265991000101', text: 'Your code is 123456.', purpose: SMS_PURPOSE.SecurityCode, idempotencyKey: 'iam-code-1',
    });
    assert.equal(code.queued, true, JSON.stringify(code).slice(0, 200));
    const codeSent = await sendQueuedAsync({ queuedSmsId: code.message.id, gateways: messageGateways });
    assert.equal(codeSent.status, SMS_STATE.Sent);
    const failed = await deliveryReceiptAsync({
      providerMessageId: codeSent.providerMessageId, status: 'Failed', reason: 'unreachable', gateways: messageGateways,
    });
    assert.equal(failed.status, SMS_STATE.Failed, 'a receipt can also set it Failed');
  });

  test('AC-CHN-005-01-02', async () => {
    // "the provider returns a transient error, when sending is attempted, then it is retried per
    //  the retry setting (default not stated); if a secondary provider is configured it is used
    //  after the retries; otherwise the message becomes Failed and the failure is logged"
    await saveSettingAsync('channelssettings.smsretrycount', null, 0);
    const transient = {
      sms: { async sendAsync() { return { status: 'error', reason: 'the gateway timed out', transient: true }; } },
    };
    const one = await queueSmsAsync({ to: '+265991000102', text: 'first', idempotencyKey: 'retry-1' });
    const noSetting = await sendQueuedAsync({ queuedSmsId: one.message.id, gateways: transient });
    assert.equal(noSetting.retriesNotConfigured, true, 'the source states no default');
    await saveSettingAsync('channelssettings.smsretrycount', 1, 0);
    const two = await queueSmsAsync({ to: '+265991000103', text: 'second', idempotencyKey: 'retry-2' });
    const first = await sendQueuedAsync({ queuedSmsId: two.message.id, gateways: transient });
    assert.equal(first.retrying, true, JSON.stringify(first).slice(0, 200));
    assert.equal(first.status, SMS_STATE.Queued);
    assert.equal(first.attempts, 1);
    const second = await sendQueuedAsync({ queuedSmsId: two.message.id, gateways: transient });
    assert.equal(second.status, SMS_STATE.Failed, 'no secondary provider, so it fails');
    assert.equal(second.logged, true);
    // with a secondary provider the retries are followed by it
    await api.post('/api/channels/sms/providers', {
      systemName: 'Sms.Secondary', name: 'The fallback aggregator', secondary: true,
    });
    const three = await queueSmsAsync({ to: '+265991000104', text: 'third', idempotencyKey: 'retry-3' });
    await sendQueuedAsync({ queuedSmsId: three.message.id, gateways: transient });
    const onSecondary = await sendQueuedAsync({ queuedSmsId: three.message.id, gateways: messageGateways });
    assert.equal(onSecondary.usedSecondaryProvider, true, JSON.stringify(onSecondary).slice(0, 220));
    assert.equal(onSecondary.status, SMS_STATE.Sent);
  });

  test('AC-CHN-005-01-03', async () => {
    // "when the configuration check runs, then the bundled Misc.Brevo plugin is not installed,
    //  because it replaces IWorkflowMessageService (NopStartup Order 3000), which OVR-REG gives to
    //  TRK-005; CHN registers no IWorkflowMessageService override"
    const check = await api.get('/api/channels/sms/configuration-check');
    assert.equal(check.ok, true, JSON.stringify(check).slice(0, 200));
    assert.equal(check.brevoInstalled, false, 'Misc.Brevo is not in plugins.json');
    assert.equal(check.chnRegistersWorkflowMessageServiceOverride, false);
    assert.equal(check.chnRegistersNoWorkflowMessageServiceOverride, true);
    assert.equal(check.workflowMessageServiceOwner, 'PRD-TRK-005');
    assert.deepEqual(check.rules, ['BR-CHN-010', 'BR-TRK-021']);
    // and the override register agrees: TRK-005 owns the service, at startup order 3000 or above
    const register = await api.get('/api/platform/plugins');
    const owners = (register.overrideRegister ?? []).filter((o) => o.service === 'IWorkflowMessageService');
    assert.equal(owners.length, 1, JSON.stringify(owners));
    assert.equal(owners[0].feature, 'PRD-TRK-005');
    assert.ok(owners[0].startupOrder >= 3000);
  });

  test('AC-CHN-005-01-04', async () => {
    // "a reply to an inbound SMS command is to be sent by CHN-005 outside TRK-005, when CHN-005
    //  calls IC-TRK-06 CheckAllowed (phone, channel SMS, category Conversation replies, sender
    //  CHN) and TRK answers Blocked, then the reply is not sent and the QueuedSms becomes
    //  Suppressed; with Allowed it is sent; one-time codes are not checked again by CHN-005"
    const { updatePreferenceAsync } = await import('../../packages/server/src/plugins/product-trk/services/preferences.js');
    const allowed = await queueSmsAsync({
      to: '+265991000105', text: 'a reply', purpose: SMS_PURPOSE.CommandReply, category: 'Conversation replies',
    });
    assert.equal(allowed.queued, true);
    assert.equal(allowed.askedTrk006, true, 'TRK-006 is asked');
    await updatePreferenceAsync({
      phone: '+265991000105', channel: 'sms', allCategories: true, allowed: false, source: 'keyword',
    });
    const blocked = await queueSmsAsync({
      to: '+265991000105', text: 'another reply', purpose: SMS_PURPOSE.CommandReply, category: 'Conversation replies',
    });
    assert.equal(blocked.suppressed, true, JSON.stringify(blocked).slice(0, 220));
    assert.equal(blocked.message.status, SMS_STATE.Suppressed);
    assert.equal(blocked.contract, 'IC-TRK-06 CheckAllowed');
    assert.equal(blocked.stateModel, 'SM-CHN-01');
    // a one-time code is mandatory: CHN does not block it, because IAM-002 checked already
    const code = await queueSmsAsync({
      to: '+265991000105', text: 'Your code is 654321.', purpose: SMS_PURPOSE.SecurityCode,
    });
    assert.equal(code.queued, true, JSON.stringify(code).slice(0, 220));
    assert.equal(code.message.status, SMS_STATE.Queued);
    await updatePreferenceAsync({
      phone: '+265991000105', channel: 'sms', allCategories: true, allowed: true, source: 'keyword',
    });
  });

  test('AC-CHN-005-02-01', async () => {
    // "the command keyword for order status is set (Proposed default STATUS), when an SMS
    //  'STATUS <order number>' arrives from the phone number of that order's customer or billing
    //  address, then the reply gives the order number and status"
    const buyer = await api.actorAsync(SESSIONS.buyer);
    await repository('Customer').updateAsync({ ...buyer, phone: '+265991000110' });
    await orderForAsync({ customerId: buyer.id, orderNumber: 'SMS-1', status: 'Shipped' });
    const answered = await inboundSmsAsync({
      from: '+265991000110', text: 'STATUS SMS-1', signature: SIG, gateways: messageGateways,
    });
    assert.equal(answered.handledAs, 'orderStatus', JSON.stringify(answered).slice(0, 220));
    assert.equal(answered.found, true);
    assert.equal(answered.orderNumber, 'SMS-1');
    assert.equal(answered.orderStatus, 'Shipped');
    assert.match(answered.reply.message.text, /SMS-1: Shipped/);
    // or from the billing address of the order, with no customer account on that number
    const billing = await repository('Address').insertAsync({
      customerId: buyer.id, phoneNumber: '+265991000111', address1: 'A post office', city: 'Blantyre',
    });
    await orderForAsync({
      customerId: buyer.id, orderNumber: 'SMS-2', status: 'Processing', billingAddressId: billing.id,
    });
    const viaBilling = await inboundSmsAsync({
      from: '+265991000111', text: 'STATUS SMS-2', signature: SIG, gateways: messageGateways,
    });
    assert.equal(viaBilling.found, true, JSON.stringify(viaBilling).slice(0, 220));
    assert.equal(viaBilling.orderStatus, 'Processing');
  });

  test('AC-CHN-005-02-02', async () => {
    // "an order-status command arrives from a number that does not belong to the order, or names
    //  an unknown order, when it is processed, then the reply is Chn.SmsCommandNotFound in both
    //  cases"
    const unknown = await inboundSmsAsync({
      from: '+265991000110', text: 'STATUS NO-SUCH-ORDER', signature: SIG, gateways: messageGateways,
    });
    const notYours = await inboundSmsAsync({
      from: '+265991000199', text: 'STATUS SMS-1', signature: SIG, gateways: messageGateways,
    });
    assert.equal(unknown.messageKey, 'Chn.SmsCommandNotFound');
    assert.equal(notYours.messageKey, 'Chn.SmsCommandNotFound');
    assert.equal(unknown.reply.message.text, notYours.reply.message.text, 'the same reply');
    assert.equal(notYours.sameAnswerForNotFoundAndNotYours, true);
    assert.equal(notYours.rule, 'BR-CHN-011');
  });

  test('AC-CHN-005-02-03', async () => {
    // "an SMS with an unknown keyword arrives, when it is processed, then the reply is
    //  Chn.SmsCommandHelp listing the available commands"
    const help = await inboundSmsAsync({
      from: '+265991000110', text: 'HELLO', signature: SIG, gateways: messageGateways,
    });
    assert.equal(help.handledAs, 'help');
    assert.equal(help.messageKey, 'Chn.SmsCommandHelp');
    assert.match(help.reply.message.text, /STATUS/, 'the available commands are listed');
  });

  test('AC-CHN-005-02-04', async () => {
    // "an inbound SMS callback arrives, when it fails provider verification (signature, token or
    //  source address as the provider supports), then it is rejected and logged; no reply is sent"
    const before = (await queueAsync({})).length;
    const rejected = await inboundSmsAsync({
      from: '+265991000110', text: 'STATUS SMS-1', signature: 'not-the-signature', gateways: messageGateways,
    });
    assert.equal(rejected.rejected, true);
    assert.equal(rejected.verified, false);
    assert.equal(rejected.replySent, false, 'no reply is sent');
    assert.equal(rejected.logged, true);
    assert.equal(rejected.rule, 'BR-CHN-012');
    assert.equal((await queueAsync({})).length, before, 'and nothing was queued');
    const stored = await repository('InboundSms').getAllAsync((i) => i.text === 'STATUS SMS-1' && i.signature === 'not-the-signature');
    assert.equal(stored.length, 0, 'an unverified callback is not stored as an inbound message');
  });

  test('AC-CHN-005-03-01', async () => {
    // "a new provider adapter implements IC-CHN-01 (Send, ParseDeliveryReceipt, ParseInbound) and,
    //  since 5.00, the core ISmsProvider plugin type (SendSmsAsync) in the same plugin, when it is
    //  installed and configured, then SMS can be sent through it with no change to TRK-005 or
    //  IAM-002, and it is listed as an SMS provider in the native admin SMS provider list"
    const capabilities = smsCapabilities();
    for (const operation of ['Send', 'ParseDeliveryReceipt', 'ParseInbound']) {
      assert.equal(capabilities.contractOperations.includes(operation), true, `IC-CHN-01 ${operation}`);
    }
    assert.equal(capabilities.implementsCoreSmsProvider, true, 'the 5.00 ISmsProvider plugin type');
    assert.equal(capabilities.coreMethod, 'SendSmsAsync');
    const [adapter] = providers('IC-CHN-01');
    assert.ok(adapter, 'IC-CHN-01 is registered');
    assert.equal(adapter.feature, 'PRD-CHN-005');
    const saved = await api.post('/api/channels/sms/providers', {
      systemName: 'Sms.NewAggregator', name: 'A new aggregator', primary: false,
    });
    assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 200));
    const listed = await api.get('/api/channels/sms/providers');
    assert.ok(listed.some((p) => p.systemName === 'Sms.NewAggregator'), 'listed as an SMS provider');
    assert.equal(saved.noChangeToTrkOrIam, true, 'no change to TRK-005 or IAM-002');
    assert.equal(saved.listedInNativeAdmin, true, 'listed in the native SMS provider list');
    assert.equal(saved.nativeType, 'ISmsProvider.SendSmsAsync');
  });

  test('AC-CHN-005-03-02', async () => {
    // "TRK-005 repeats IC-TRK-02 Send with a message id the SMS channel has already accepted,
    //  when the request is received, then no second SMS is queued and the first provider message
    //  id is returned"
    const first = await queueSmsAsync({ to: '+265991000120', text: 'once', idempotencyKey: 'trk-dup-1' });
    const sent = await sendQueuedAsync({ queuedSmsId: first.message.id, gateways: messageGateways });
    const again = await queueSmsAsync({ to: '+265991000120', text: 'once', idempotencyKey: 'trk-dup-1' });
    assert.equal(again.queued, false, 'nothing is queued twice');
    assert.equal(again.alreadyAccepted, true);
    assert.equal(again.providerMessageId, sent.providerMessageId, 'the first provider id comes back');
    const rows = await queueAsync({ to: '+265991000120' });
    assert.equal(rows.length, 1, 'one QueuedSms row only');
  });

  test('AC-CHN-005-03-03', async () => {
    // "the client's aggregator adapter is the primary SMS provider
    //  (MessagesSettings.ActiveSmsProviderSystemName) and IAM uses the native 5.00 phone one-time
    //  code flow, when nopCommerce sends a code through ISmsService.SendSmsAsync, then the adapter
    //  calls IC-TRK-06 CheckAllowed (channel SMS, category Security codes), queues it as QueuedSms,
    //  sends it and returns true only when the provider accepted it; the delivery receipt later
    //  updates QueuedSms; the bundled Sms.Twilio is not the primary provider unless the client has
    //  confirmed it"
    await saveSettingAsync('messagessettings.activesmsprovidersystemname', 'Sms.Gateway', 0);
    const [adapter] = providers('IC-CHN-01');
    const sent = await adapter.fn({
      operation: 'SendSmsAsync', to: '+265991000130', text: 'Your code is 777111.', purpose: SMS_PURPOSE.SecurityCode,
    });
    assert.equal(sent.returned, true, JSON.stringify(sent).slice(0, 250));
    assert.equal(sent.askedTrk006, true);
    assert.equal(sent.category, 'Security codes');
    assert.ok(sent.queuedSmsId, 'a QueuedSms row was created');
    const receipt = await deliveryReceiptAsync({
      providerMessageId: sent.providerMessageId, status: 'Delivered', gateways: messageGateways,
    });
    assert.equal(receipt.status, SMS_STATE.Delivered, 'the receipt updates the same row');
    const check = await api.get('/api/channels/sms/configuration-check');
    assert.equal(check.twilioIsPrimary, false);
    assert.equal(check.twilioNeedsClientConfirmation, true, 'an open item until the client confirms');
    // a provider that refuses the code makes the adapter return false
    const refused = await adapter.fn({
      operation: 'SendSmsAsync',
      to: '+265991000131',
      text: 'Your code is 777112.',
      purpose: SMS_PURPOSE.SecurityCode,
      gateways: { sms: { async sendAsync() { return { status: 'error', reason: 'refused' }; } } },
    });
    assert.equal(refused.returned, false, 'true only when the provider accepted it');
  });
});

/* ====================================================== PRD-CHN-012 ==================== */

describe('PRD-CHN-012 sender ID, opt-out keywords and quiet hours', () => {
  test('AC-CHN-012-01-01', async () => {
    // "a sender ID is set for the client on the provider adapter, when any SMS is sent, then it
    //  carries that sender ID; if the provider rejects the sender ID the message becomes Failed
    //  with the reason and administrators are alerted"
    const queued = await queueSmsAsync({ to: '+265991000140', text: 'with a sender id', idempotencyKey: 'sender-1' });
    assert.equal(queued.senderId, 'MPCSHOP');
    assert.equal(queued.senderIdConfigured, true);
    const sent = await sendQueuedAsync({ queuedSmsId: queued.message.id, gateways: messageGateways });
    assert.equal(sent.senderId, 'MPCSHOP', 'the SMS carries it');
    const rejecting = {
      sms: { async sendAsync() { return { status: 'error', reason: 'sender id not registered', transient: true }; } },
    };
    const two = await queueSmsAsync({ to: '+265991000141', text: 'rejected sender', idempotencyKey: 'sender-2' });
    const failed = await sendQueuedAsync({ queuedSmsId: two.message.id, gateways: rejecting });
    assert.equal(failed.status, SMS_STATE.Failed, 'a rejected sender id is permanent, not retried');
    assert.equal(failed.senderIdRejected, true);
    assert.match(failed.reason, /sender id/i);
    assert.ok(failed.administratorsAlerted, 'administrators are alerted');
    const trail = await auditTrailAsync({ entity: 'QueuedSms', entityId: failed.message.id });
    assert.ok(trail.some((e) => e.event === 'AUD-CHN-001'), JSON.stringify(trail).slice(0, 200));
  });

  test('AC-CHN-012-02-01', async () => {
    // "opt-out keywords are set (Proposed default STOP), when a customer texts an opt-out keyword
    //  from a number that belongs to a customer account, then CHN-012 records the keyword
    //  (InboundSms) and calls IC-TRK-06 UpdatePreference (customer, channel SMS, all non-mandatory
    //  categories, opted out, source keyword), which sets that customer's SMS preference to off; a
    //  confirmation Chn.SmsOptOutConfirmed is sent once through TRK-005; later non-mandatory SMS
    //  are not sent because TRK-005 applies the preference"
    const support = await api.actorAsync(SESSIONS.support);
    await repository('Customer').updateAsync({ ...support, phone: '+265991000150' });
    const out = await inboundSmsAsync({
      from: '+265991000150', text: 'STOP', signature: SIG, gateways: messageGateways,
    });
    assert.equal(out.handledAs, 'optOut', JSON.stringify(out).slice(0, 220));
    assert.equal(out.keyword, 'STOP');
    assert.equal(out.hasAccount, true);
    assert.equal(out.contract, 'IC-TRK-06 UpdatePreference');
    assert.equal(out.preferenceOwner, 'PRD-TRK-006');
    assert.equal(out.chnKeepsNoOptOutList, true);
    assert.equal(out.messageKey, 'Chn.SmsOptOutConfirmed');
    assert.equal(out.confirmation.sent, true, 'the confirmation goes out through TRK-005');
    assert.equal(out.confirmation.sentBy, 'PRD-TRK-005');
    assert.equal(out.rule, 'BR-CHN-020');
    const stored = await repository('InboundSms').getAllAsync((i) => i.from === '+265991000150' && i.keyword === 'STOP');
    assert.equal(stored.length, 1, 'the keyword is recorded as an InboundSms');
    // TRK-005 now refuses a non-mandatory SMS to that customer
    const { checkAllowedAsync } = await import('../../packages/server/src/plugins/product-trk/services/preferences.js');
    const verdict = await checkAllowedAsync({
      customerId: support.id, phone: '+265991000150', channel: 'sms', category: 'Order updates', sender: 'TRK',
    });
    assert.equal(verdict.allowed, false, JSON.stringify(verdict));
  });

  test('AC-CHN-012-02-02', async () => {
    // "the customer has opted out by SMS, when the customer texts the opt-in keyword (Proposed
    //  default START), then CHN-012 calls IC-TRK-06 UpdatePreference with opted in; the TRK-006
    //  SMS preference (and any ContactOptOut record of that number) is set back on and
    //  Chn.SmsOptInConfirmed is sent through TRK-005"
    const support = await api.actorAsync(SESSIONS.support);
    const back = await inboundSmsAsync({
      from: '+265991000150', text: 'START', signature: SIG, gateways: messageGateways,
    });
    assert.equal(back.handledAs, 'optIn', JSON.stringify(back).slice(0, 220));
    assert.equal(back.messageKey, 'Chn.SmsOptInConfirmed');
    assert.equal(back.confirmation.sent, true);
    assert.equal(back.confirmation.sentBy, 'PRD-TRK-005');
    const { checkAllowedAsync } = await import('../../packages/server/src/plugins/product-trk/services/preferences.js');
    const verdict = await checkAllowedAsync({
      customerId: support.id, phone: '+265991000150', channel: 'sms', category: 'Order updates', sender: 'TRK',
    });
    assert.equal(verdict.allowed, true, 'the preference is back on');
    const optOuts = await repository('ContactOptOut')
      .getAllAsync((c) => c.phone === '+265991000150' && c.status === 'OptedOut');
    assert.equal(optOuts.length, 0, 'and the ContactOptOut record is cleared');
  });

  test('AC-CHN-012-02-03', async () => {
    // "an opt-out keyword arrives from a number that belongs to no customer account, when it is
    //  processed, then CHN-012 calls IC-TRK-06 UpdatePreference with the number in international
    //  format, channel SMS, opted out and source keyword; TRK-006 keeps the ContactOptOut record
    //  (SM-TRK-09); CHN keeps no consent record of its own; later non-mandatory SMS to that number
    //  are not sent"
    const out = await inboundSmsAsync({
      from: '+265991000160', text: 'STOP', signature: SIG, gateways: messageGateways,
    });
    assert.equal(out.handledAs, 'optOut');
    assert.equal(out.hasAccount, false, 'no customer account on that number');
    assert.equal(out.chnKeepsNoOptOutList, true);
    const kept = await repository('ContactOptOut')
      .getAllAsync((c) => c.phone === '+265991000160');
    assert.equal(kept.length, 1, 'TRK-006 keeps the ContactOptOut record');
    assert.equal(kept[0].status, 'OptedOut');
    assert.equal(kept[0].source, 'keyword');
    // a notification, a command reply and a one-time code are each refused or checked
    const { checkAllowedAsync } = await import('../../packages/server/src/plugins/product-trk/services/preferences.js');
    const notification = await checkAllowedAsync({
      phone: '+265991000160', channel: 'sms', category: 'Order updates', sender: 'TRK',
    });
    assert.equal(notification.allowed, false, 'TRK-005 does not send it');
    const reply = await queueSmsAsync({
      to: '+265991000160', text: 'a reply', purpose: SMS_PURPOSE.CommandReply, category: 'Conversation replies',
    });
    assert.equal(reply.suppressed, true, 'and nor does a command reply go out');
  });

  test('AC-CHN-012-03-01', async () => {
    // "quiet hours are set in TRK-006 (customer or client default), when a non-urgent SMS
    //  notification falls inside them, then TRK-005 holds it and releases it when quiet hours end;
    //  CHN-005 receives it only when released; CHN-012 holds no quiet-hours setting of its own"
    const keys = await api.get('/api/channels/keys');
    const quiet = (keys.keys ?? []).filter((k) => /quiet/i.test(k.key));
    assert.deepEqual(quiet, [], 'CHN holds no quiet-hours setting of its own');
    const view = await api.get('/api/channels/sms/quiet-hours');
    assert.equal(view.owner, 'PRD-TRK-006');
    assert.equal(view.chnHoldsNoQuietHoursSetting, true);
    assert.equal(view.rule, 'BR-CHN-021');
    assert.equal(view.heldByTrk005, true, 'TRK-005 holds the message, not CHN');
    assert.equal(view.chnReceivesItOnlyWhenReleased, true);
    assert.equal(view.releasedBy, 'BR-TRK-032');
  });

  test('AC-CHN-012-03-02', async () => {
    // "IAM-002 requests a one-time code through IC-IAM-01 inside quiet hours, when the request is
    //  received, then the code is sent at once"
    const view = await api.get('/api/channels/sms/quiet-hours');
    assert.equal(view.securityCodesSentAtOnce, true);
    assert.equal(view.rule, 'BR-CHN-021');
    const code = await queueSmsAsync({
      to: '+265991000170', text: 'Your code is 999000.', purpose: SMS_PURPOSE.SecurityCode, idempotencyKey: 'quiet-code-1',
    });
    assert.equal(code.queued, true, JSON.stringify(code).slice(0, 220));
    assert.equal(code.message.status, SMS_STATE.Queued, 'not held');
    const sent = await sendQueuedAsync({ queuedSmsId: code.message.id, gateways: messageGateways });
    assert.equal(sent.status, SMS_STATE.Sent, 'it goes at once');
  });

  test('AC-CHN-PERM-03', async () => {
    const refused = await api.get('/api/channels/sms/queue', SESSIONS.buyer);
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Channels.Core.Sms.View');
    const allowed = await api.get('/api/channels/sms/queue');
    assert.ok(Array.isArray(allowed) || allowed.ok === true, JSON.stringify(allowed).slice(0, 160));
  });

  test('AC-CHN-PERM-04', async () => {
    const refused = await api.post('/api/channels/sms/providers', {
      systemName: 'Sms.Nope', name: 'Refused', primary: false,
    }, SESSIONS.buyer);
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Channels.Core.Sms.CreateEditDelete');
    assert.equal(refused.nothingSaved, true);
    const providersList = await api.get('/api/channels/sms/providers');
    assert.equal(providersList.some((p) => p.systemName === 'Sms.Nope'), false);
  });

  test('AC-CHN-PERM-03-inbound-log', async () => {
    // the same permission as AC-CHN-PERM-03, on the other read it guards
    const refused = await api.get('/api/channels/sms/inbound', SESSIONS.buyer);
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Channels.Core.Sms.View');
    const allowed = await api.get('/api/channels/sms/inbound');
    assert.ok(Array.isArray(allowed), JSON.stringify(allowed).slice(0, 160));
  });
});
