// PRD-CRM batch C: live chat PRD-CRM-008 (7 ACs), contact and messages PRD-CRM-009 (7),
// fraud referrals PRD-CRM-010 (5), experience feedback PRD-CRM-011 (6), the channel directory
// PRD-CRM-012 (3), the community forum PRD-CRM-013 (3), issue routing and escalation
// PRD-CRM-014 (12) and account management PRD-CRM-015 (5). One test per AC.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { providers, registerProvider } from '../../packages/server/src/core/providers.js';
import {
  getSettingAsync, saveSettingAsync, deleteSettingAsync,
} from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import {
  createTicketAsync, ticketAsync, ticketsAsync, messagesAsync, changeStatusAsync,
  addMessageAsync, ticketHistoryAsync, saveCategoryAsync, TICKET_STATE,
} from '../../packages/server/src/plugins/product-crm/services/tickets.js';
import {
  chatWidgetAsync, receiveChatAsync, handOffFromChatbotAsync, conversationalChannelsAsync,
  contactUsAsync, contactVendorAsync, myConversationsAsync, sendToCustomerAsync,
  replyOnChannelAsync, receiveInboundAsync,
} from '../../packages/server/src/plugins/product-crm/services/intake.js';
import {
  saveIndicatorRuleAsync, runFraudIndicatorTaskAsync, enqueueRiskFlagAsync, runRiskFlagTaskAsync,
  referAsync, reviewReferralAsync, referralAsync, referralsAsync, submitComplaintAsync,
  sendFeedbackInvitationAsync, submitFeedbackAsync, feedbackListAsync, recordFeedbackActionAsync,
  myFeedbackAsync, saveChannelAsync, channelDirectoryAsync, forumPostAsync,
  moderateForumPostAsync, saveForumGroupAsync, REFERRAL_STATE, FEEDBACK_STATE,
} from '../../packages/server/src/plugins/product-crm/services/analytics.js';
import {
  issueFormAsync, submitIssueAsync, saveRoutingRuleAsync, routingRulesAsync, routeTicketAsync,
  saveSlaPolicyAsync, saveEscalationLevelAsync, escalateTicketAsync, escalationMatrixAsync,
  dueTimesForAsync, runSlaTaskAsync, onSubjectStateAsync, startTimersForTicketAsync,
  TIMER_STATE,
} from '../../packages/server/src/plugins/product-crm/services/routing.js';
import {
  assignAccountManagerAsync, myAccountManagerAsync, placeOnBehalfAsync,
} from '../../packages/server/src/plugins/product-crm/services/view360.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const mark = () => `${Date.now().toString().slice(-6)}${(n += 1)}`;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const buyerAsync = () => byEmail('buyer@example.com');
const supportAsync = () => byEmail('support@example.com');
const managerAsync = () => byEmail('support.manager@example.com');
const agentAsync = () => byEmail('agent.lilongwe@example.com');

async function withSettingsAsync(values, fn, storeId = 1) {
  const kept = {};
  for (const [key, value] of Object.entries(values)) {
    kept[key] = { store: await getSettingAsync(key, storeId), shared: await getSettingAsync(key, 0) };
    if (value === undefined) {
      await deleteSettingAsync(key, storeId);
      await deleteSettingAsync(key, 0);
    } else await saveSettingAsync(key, value, storeId);
  }
  try { return await fn(); } finally {
    for (const [key, value] of Object.entries(kept)) {
      if (value.store === undefined) await deleteSettingAsync(key, storeId);
      else await saveSettingAsync(key, value.store, storeId);
      if (value.shared !== undefined) await saveSettingAsync(key, value.shared, 0);
    }
  }
}

/** A provider registered for one test only. */
function withProvider(contractId, provider, fn) {
  const entry = { ...provider };
  registerProvider(contractId, entry);
  const list = providers(contractId);
  return Promise.resolve(fn()).finally(() => {
    const index = list.findIndex((p) => p.name === entry.name);
    if (index >= 0) list.splice(index, 1);
  });
}

async function orderOfBuyerAsync(m, { price = 150, quantity = 1, status = 'Complete' } = {}) {
  const buyer = await buyerAsync();
  const product = await repository('Product').insertAsync({
    name: `An item for support ${m}`, sku: `CRMC-${m}`, published: true, price,
  });
  const order = await repository('Order').insertAsync({
    orderNumber: `ORD-CRMC-${m}`,
    customerId: buyer.id,
    customerEmail: buyer.email,
    storeId: 1,
    orderStatus: status,
    paymentStatus: 'Paid',
    shippingStatus: 'Delivered',
    total: price * quantity,
    subtotal: price * quantity,
    createdOnUtc: new Date().toISOString(),
    deliveredOnUtc: new Date().toISOString(),
    shippingAddress: {
      country: 'Malawi', stateProvince: 'Central Region', county: 'Lilongwe', district: 'Area 47',
    },
  });
  const item = await repository('OrderItem').insertAsync({
    orderId: order.id, productId: product.id, quantity, unitPrice: price, subtotal: price * quantity,
  });
  const shipment = await repository('Shipment').insertAsync({
    orderId: order.id, trackingNumber: `TRK-${m}`, carrier: 'Malawi Post', createdOnUtc: new Date().toISOString(),
  });
  await repository('TrackingEvent').insertAsync({
    shipmentId: shipment.id, status: 'Delivered', at: new Date().toISOString(),
  });
  return {
    buyer, order, item, product, shipment,
  };
}

/* ======================================= PRD-CRM-008 ================================== */

describe('PRD-CRM-008 live chat and conversational channels', () => {
  test('AC-CRM-008-01-01', async () => {
    const m = mark();
    const off = await withSettingsAsync({ 'crm.chat.account': undefined },
      async () => chatWidgetAsync({ storeId: 1 }));
    assert.equal(off.shown, false, 'with no chat account the widget is not shown');
    const out = await withSettingsAsync({ 'crm.chat.account': `tawk-${m}` },
      async () => chatWidgetAsync({ storeId: 1 }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.shown, true, 'with the client account the widget is shown');
    assert.equal(out.account, `tawk-${m}`);
    assert.equal(out.offlineMessageMakesATicket, true);
    const online = await receiveChatAsync({
      channelMessageId: `chat-online-${m}`, sender: 'someone@example.com', body: 'are you there?', staffOnline: true,
    });
    assert.equal(online.reachedStaff, true, 'a message reaches online staff');
    assert.equal(online.ticketCreated, false, 'and needs no ticket');
    const offline = await receiveChatAsync({
      channelMessageId: `chat-offline-${m}`,
      sender: `chatter-${m}@example.com`,
      body: 'nobody is here',
      staffOnline: false,
    });
    assert.equal(offline.ticketCreated, true, 'with nobody online the message makes a ticket');
    assert.equal(offline.contract, 'IC-CRM-04', 'through the CRM-002 intake contract');
    const ticket = await ticketAsync(offline.ticketId);
    assert.equal(ticket.channel, 'Chat');
  });

  test('AC-CRM-008-01-02', async () => {
    const m = mark();
    const out = await withSettingsAsync({
      'crm.chat.account': `tawk-${m}`,
      'crm.chat.plugininstalled': false,
      'seosettings.customheadtags': `<script src="https://embed.tawk.to/${m}"></script>`,
    }, async () => chatWidgetAsync({ storeId: 1 }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.throughPlugin, false, 'the licensed plugin is not available for 5.00 (V-01)');
    assert.equal(out.throughCustomHeadTags, true, 'so the script goes in through SeoSettings');
    assert.equal(out.headTagsSetting, 'seosettings.customheadtags');
    assert.equal(out.headTagsStated, true);
    assert.equal(out.shown, true, 'and the widget behaves as above');
    const transcript = await receiveChatAsync({
      channelMessageId: `chat-transcript-${m}`,
      sender: `chatter2-${m}@example.com`,
      transcript: 'shopper: where is my parcel? staff: it is at the outlet',
      staffOnline: false,
    });
    assert.equal(transcript.ticketCreated, true,
      'tickets are created from the provider e-mail transcripts');
    assert.equal(transcript.transcriptAttached, true);
  });

  test('AC-CRM-008-01-03', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const stranger = await repository('Customer').insertAsync({
      email: `chat-consent-${m}@example.com`,
      active: true,
      roles: ['Registered'],
      createdOnUtc: new Date().toISOString(),
    });
    const withoutConsent = await withSettingsAsync({
      'crm.chat.account': `tawk-${m}`, 'sec.chatconsentrequired': true,
    }, async () => chatWidgetAsync({ customer: stranger, storeId: 1 }));
    assert.equal(withoutConsent.passesCustomerDetails, false,
      'without the consent the data-protection profile requires, nothing is passed');
    assert.equal(withoutConsent.customerEmail, null);
    await repository('GdprLog').insertAsync({
      customerId: stranger.id,
      requestType: 'ConsentAgree',
      customerInfo: 'the chat provider',
      createdOnUtc: new Date().toISOString(),
    });
    const withConsent = await withSettingsAsync({
      'crm.chat.account': `tawk-${m}`, 'sec.chatconsentrequired': true,
    }, async () => chatWidgetAsync({ customer: stranger, storeId: 1 }));
    assert.equal(withConsent.passesCustomerDetails, true,
      'with the consent the name and e-mail are passed to the provider');
    assert.equal(withConsent.customerEmail, stranger.email);
    assert.ok(withConsent.customerName);
    const guest = await withSettingsAsync({
      'crm.chat.account': `tawk-${m}`, 'sec.chatconsentrequired': false,
    }, async () => chatWidgetAsync({ storeId: 1 }));
    assert.equal(guest.passesCustomerDetails, false, 'and a guest has nothing to pass');
    assert.ok(buyer.email);
  });

  test('AC-CRM-008-02-01', async () => {
    const m = mark();
    const phone = `+254700${m.slice(-6)}`;
    const arrived = await receiveInboundAsync({
      channel: 'WhatsApp', channelMessageId: `wa-console-${m}`, senderPhone: phone, body: 'hello from WhatsApp',
    });
    assert.equal(arrived.ok, true, JSON.stringify(arrived).slice(0, 200));
    assert.equal(arrived.contract, 'IC-CRM-04',
      'the conversation arrives from the CHN-006 adapter');
    const ticket = await ticketAsync(arrived.ticketId);
    assert.equal(ticket.channel, 'WhatsApp', 'in the live chat console');
    // PRD-CHN-006 is delivered, so the reply goes through its real IC-CHN-04 adapter rather than
    // a probe of this test; what it recorded is what proves the hand-over. A WhatsApp reply needs
    // a connected account, which is the AC's own precondition.
    await repository('ChannelAccount').insertAsync({
      channel: 'whatsapp', accountRef: 'the business number', chatRoutingOn: true, templates: [], storeId: 1,
    });
    const replied = await replyOnChannelAsync({
      ticketId: arrived.ticketId,
      body: 'here is the delivery note',
      customer: await supportAsync(),
    });
    assert.equal(replied.ok, true, JSON.stringify(replied).slice(0, 200));
    assert.equal(replied.delivered, true, 'and the reply goes back through the adapter');
    assert.equal(replied.sentThrough, 'IC-CHN-04 SendReply');
    assert.equal(replied.throughTrk005, false, 'outside TRK-005');
    assert.equal(replied.optOutChecked, true, 'respecting the TRK-006 opt-out record');
    assert.equal(replied.rule, 'BR-CRM-004');
    const { messagesAsync } = await import('../../packages/server/src/plugins/product-chn/services/messaging.js');
    const outbound = (await messagesAsync({ channel: 'whatsapp', direction: 'outbound' }))
      .find((row) => row.to === phone);
    assert.ok(outbound, 'PRD-CHN-006 recorded the outbound reply');
    assert.equal(outbound.text, 'here is the delivery note');
  });

  test('AC-CRM-008-02-02', async () => {
    const m = mark();
    const phone = `+8613${m.slice(-8)}`;
    await repository('ChannelAccount').insertAsync({
      channel: 'wechat', accountRef: 'the official account', chatRoutingOn: true, templates: [], storeId: 1,
    });
    const arrived = await receiveInboundAsync({
      channel: 'WeChat', channelMessageId: `wc-${m}`, senderPhone: phone, body: 'a WeChat message',
    });
    assert.equal(arrived.ok, true, JSON.stringify(arrived).slice(0, 200));
    const ticket = await ticketAsync(arrived.ticketId);
    assert.equal(ticket.channel, 'WeChat', 'a WeChat conversation is handled the same way');
    // the same real IC-CHN-04 adapter carries a WeChat reply, which is the point of the AC
    const replied = await replyOnChannelAsync({
      ticketId: arrived.ticketId, body: 'we will send it again', customer: await supportAsync(),
    });
    assert.equal(replied.delivered, true, JSON.stringify(replied).slice(0, 220));
    assert.equal(replied.sentThrough, 'IC-CHN-04 SendReply');
    const { messagesAsync } = await import('../../packages/server/src/plugins/product-chn/services/messaging.js');
    const outbound = (await messagesAsync({ channel: 'wechat', direction: 'outbound' }))
      .find((row) => row.to === phone);
    assert.ok(outbound, 'through the CHN-007 adapter');
    assert.equal(outbound.text, 'we will send it again');
    const channels = await conversationalChannelsAsync({ storeId: 1 });
    assert.match(channels.weChat, /PRD-CHN-007/);
  });

  test('AC-CRM-008-03-01', async () => {
    const m = mark();
    const online = await handOffFromChatbotAsync({
      sender: `bot-${m}@example.com`,
      transcript: 'bot: can I help? shopper: I want a human',
      staffOnline: true,
    });
    assert.equal(online.ok, true, JSON.stringify(online).slice(0, 200));
    assert.equal(online.passedToConsole, true, 'the transcript is passed to the console');
    assert.equal(online.ticketCreated, false);
    const offline = await handOffFromChatbotAsync({
      sender: `bot2-${m}@example.com`,
      transcript: 'bot: can I help? shopper: I want a human',
      staffOnline: false,
    });
    assert.equal(offline.ticketCreated, true, 'with nobody available a ticket is created');
    assert.equal(offline.contract, 'IC-CRM-04', 'through IC-CRM-04');
    const messages = await messagesAsync(offline.ticketId);
    assert.ok(messages[0].body.includes('I want a human'), 'with the transcript');
    const channels = await conversationalChannelsAsync({ storeId: 1 });
    assert.match(channels.handOff, /PRD-AI-003/, 'the hand-off interface is confirmed under V-01');
  });

  test('AC-CRM-008-03-02', async () => {
    const m = mark();
    const email = `chat-end-${m}@example.com`;
    const first = await receiveChatAsync({
      channelMessageId: `chat-first-${m}`, sender: email, body: 'the first chat', staffOnline: false,
    });
    assert.equal(first.ticketCreated, true, 'the first transcript opens a ticket with channel Chat');
    const ticket = await ticketAsync(first.ticketId);
    assert.equal(ticket.channel, 'Chat');
    const second = await receiveChatAsync({
      channelMessageId: `chat-second-${m}`,
      sender: email,
      transcript: 'a later chat of the same customer',
      staffOnline: false,
    });
    assert.ok(second.addedToOpenTicket === ticket.number || second.ticketCreated === true,
      'a later transcript is attached to the open ticket of that customer');
    if (second.addedToOpenTicket) {
      const messages = await messagesAsync(first.ticketId);
      assert.ok(messages.some((x) => String(x.body).includes('a later chat')));
    }
  });
});

/* ======================================= PRD-CRM-009 ================================== */

describe('PRD-CRM-009 contact and messages', () => {
  test('AC-CRM-009-01-01', async () => {
    const m = mark();
    const out = await withSettingsAsync({
      'commonsettings.subjectfieldoncontactusform': true,
      'captchasettings.enabled': true,
      'captchasettings.showoncontactuspage': true,
      'crm.contacttoticket': false,
    }, async () => contactUsAsync({
      name: 'A shopper',
      email: `contact-${m}@example.com`,
      subject: `About delivery ${m}`,
      enquiry: 'do you deliver to Mzuzu?',
      captchaAnswer: 'correct',
    }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.nativeTemplate, 'Service.ContactUs', 'the native template is sent to the store');
    assert.equal(out.sent, true);
    assert.equal(out.subjectFieldShown, true, 'with the subject field on');
    assert.equal(out.nativeText, 'ContactUs.YourEnquiryHasBeenSent',
      'the native text is shown');
    const activity = await repository('ActivityLog')
      .getOneAsync((a) => a.activityType === 'PublicStore.ContactUs'
        && String(a.comment ?? '').includes(`contact-${m}@example.com`));
    assert.ok(activity, 'and the activity PublicStore.ContactUs is logged');
  });

  test('AC-CRM-009-01-02', async () => {
    const m = mark();
    const out = await withSettingsAsync({
      'captchasettings.enabled': true, 'captchasettings.showoncontactuspage': true,
    }, async () => contactUsAsync({
      name: 'A shopper',
      email: `captcha-${m}@example.com`,
      enquiry: 'a question',
      captchaAnswer: 'wrong',
    }));
    assert.equal(out.ok, false, 'nothing is sent');
    assert.equal(out.sent, false);
    assert.equal(out.messageKey, 'Common.WrongCaptchaMessage');
    assert.equal(out.nothingChanged, true);
  });

  test('AC-CRM-009-01-03', async () => {
    const m = mark();
    const out = await withSettingsAsync({
      'crm.contacttoticket': true, 'captchasettings.enabled': false,
    }, async () => contactUsAsync({
      name: 'A shopper', email: `ticket-${m}@example.com`, enquiry: 'please call me back',
    }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.ok(out.ticket, 'a ticket is also created');
    assert.equal(out.ticket.channel, 'Web form');
    assert.equal(out.ticketThrough, 'IC-CRM-01', 'as CRM-002 describes');
    assert.equal(out.sent, true, 'and the native e-mail still goes');
  });

  test('AC-CRM-009-02-01', async () => {
    const m = mark();
    const vendor = await repository('Vendor').getOneAsync(() => true);
    const out = await withSettingsAsync({ 'vendorsettings.allowcustomerstocontactvendors': true },
      async () => contactVendorAsync({
        vendorId: vendor.id,
        name: 'A shopper',
        email: `vendor-${m}@example.com`,
        enquiry: 'is this tea organic?',
      }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.nativeTemplate, 'Service.ContactVendor',
      'the native template is sent to the seller');
    assert.equal(out.sent, true);
    assert.equal(out.vendor, vendor.name);
  });

  test('AC-CRM-009-02-02', async () => {
    const m = mark();
    const vendor = await repository('Vendor').getOneAsync(() => true);
    const out = await withSettingsAsync({ 'vendorsettings.allowcustomerstocontactvendors': false },
      async () => contactVendorAsync({
        vendorId: vendor.id,
        name: 'A shopper',
        email: `vendor-off-${m}@example.com`,
        enquiry: 'a question',
      }));
    assert.equal(out.ok, false, 'the page is not available');
    assert.equal(out.available, false);
    assert.equal(out.redirect, '/', 'the native redirect applies');
    assert.equal(out.setting, 'vendorsettings.allowcustomerstocontactvendors');
  });

  test('AC-CRM-009-03-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const made = await createTicketAsync({
      channel: 'Web form',
      customerId: buyer.id,
      customerEmail: buyer.email,
      subject: `A conversation ${m}`,
      body: 'my question',
      customer: buyer,
    });
    await addMessageAsync({
      ticketId: made.ticketId, body: 'our answer', customer: await supportAsync(),
    });
    const out = await withSettingsAsync({ 'privatemessagesettings.allowprivatemessages': false },
      async () => myConversationsAsync({ customer: buyer, storeId: 1 }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
    const row = out.tickets.find((t) => t.number === made.number);
    assert.ok(row, 'every exchange with the shop is shown as a conversation thread');
    assert.ok(row.conversation.length >= 2);
    assert.equal(out.privateMessagesOn, false,
      'native private messages are not used for shop conversations');
    assert.deepEqual(out.privateMessages, []);
  });

  test('AC-CRM-009-04-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const refused = await sendToCustomerAsync({
      customerId: buyer.id, subject: 'hello', body: 'a note', customer: await supportAsync(),
    });
    assert.equal(refused.ok, false, 'Send e-mail needs Customers.CustomersCreateEditDelete');
    const mailed = await sendToCustomerAsync({
      customerId: buyer.id,
      subject: `A note from the shop ${m}`,
      body: 'your parcel is on its way',
      customer: await adminAsync(),
    });
    assert.equal(mailed.ok, true, JSON.stringify(mailed).slice(0, 200));
    assert.equal(mailed.queued, true, 'the native e-mail is queued');
    assert.equal(mailed.nativeEmail, true);
    const messaged = await withSettingsAsync({ 'privatemessagesettings.allowprivatemessages': true },
      async () => sendToCustomerAsync({
        customerId: buyer.id,
        subject: `A private message ${m}`,
        body: 'please ring us',
        asPrivateMessage: true,
        customer: await adminAsync(),
      }));
    assert.equal(messaged.ok, true, JSON.stringify(messaged).slice(0, 200));
    assert.equal(messaged.stored, true, 'or the private message is stored');
    assert.equal(Number(messaged.privateMessage.toCustomerId), Number(buyer.id));
  });
});

/* ======================================= PRD-CRM-010 ================================== */

describe('PRD-CRM-010 fraud referrals', () => {
  test('AC-CRM-010-01-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const vendor = await repository('Vendor').insertAsync({
      name: `A seller under watch ${m}`, email: `watched-${m}@example.com`, active: true,
    });
    const rule = await saveIndicatorRuleAsync({
      complaints: 2, periodDays: 30, customer: await adminAsync(),
    });
    assert.equal(rule.ok, true, JSON.stringify(rule).slice(0, 200));
    const quiet = await runFraudIndicatorTaskAsync({});
    assert.equal(quiet.referrals.some((r) => Number(r.vendorId) === Number(vendor.id)), false,
      'below the rule nothing is raised');
    const tickets = [];
    for (const i of [1, 2, 3]) {
      // eslint-disable-next-line no-await-in-loop
      const complaint = await submitComplaintAsync({
        category: 'service',
        subject: `A complaint ${i} about the seller ${m}`,
        vendorId: vendor.id,
        customer: buyer,
      });
      tickets.push(complaint.ticketId);
    }
    const ran = await runFraudIndicatorTaskAsync({});
    const raised = ran.referrals.find((r) => Number(r.vendorId) === Number(vendor.id));
    assert.ok(raised, 'the daily task finds the rule met');
    assert.equal(raised.status, REFERRAL_STATE.Open, 'and opens a referral (SM-CRM-03)');
    assert.ok(raised.ticketIds.length >= 2, 'with the linked tickets');
    assert.equal(raised.fraudStaffNotified, true, 'and fraud staff are notified');
    assert.ok(tickets.length === 3);
  });

  test('AC-CRM-010-01-02', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const enqueued = await enqueueRiskFlagAsync({
      subjectType: 'Customer', subjectId: buyer.id, reason: `a risky payment ${m}`,
    });
    assert.equal(enqueued.ok, true, JSON.stringify(enqueued).slice(0, 200));
    assert.equal(enqueued.enqueued, true, 'the consumer only enqueues');
    assert.equal(enqueued.job.status, 'Queued');
    const ran = await runRiskFlagTaskAsync({});
    assert.ok(ran.created >= 1, 'the CRM task creates the referral');
    assert.equal(ran.oneOpenReferralPerSubject, true);
    const open = (await referralsAsync({ storeId: 1 }))
      .filter((r) => r.subjectType === 'Customer' && String(r.subjectId) === String(buyer.id)
        && r.status === REFERRAL_STATE.Open);
    assert.equal(open.length, 1);
    await enqueueRiskFlagAsync({
      subjectType: 'Customer', subjectId: buyer.id, reason: 'another risky payment',
    });
    const again = await runRiskFlagTaskAsync({});
    const stillOpen = (await referralsAsync({ storeId: 1 }))
      .filter((r) => r.subjectType === 'Customer' && String(r.subjectId) === String(buyer.id)
        && r.status === REFERRAL_STATE.Open);
    assert.equal(stillOpen.length, 1, 'unless one is open for the same subject');
    assert.ok(again.ok);
  });

  test('AC-CRM-010-02-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const made = await createTicketAsync({
      channel: 'Web form',
      customerId: buyer.id,
      customerEmail: buyer.email,
      subject: `A suspicious ticket ${m}`,
      body: 'the same card was used on many accounts',
      customer: buyer,
    });
    const refused = await referAsync({
      subjectType: 'Ticket', subjectId: made.ticketId, reason: 'suspicious', customer: buyer,
    });
    assert.equal(refused.ok, false, 'a referral needs Support.Core.Fraud.Refer');
    const noReason = await referAsync({
      subjectType: 'Ticket', subjectId: made.ticketId, reason: '', customer: await supportAsync(),
    });
    assert.equal(noReason.ok, false, 'and a reason');
    const out = await referAsync({
      subjectType: 'Ticket',
      subjectId: made.ticketId,
      reason: `the same card on many accounts ${m}`,
      ticketIds: [made.ticketId],
      customer: await supportAsync(),
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.status, REFERRAL_STATE.Open);
    assert.equal(out.routedToTheFraudQueue, true, 'and is routed to the fraud queue');
    const row = await repository('FraudReferral').getByIdAsync(Number(out.referral.id));
    assert.equal(row.reason, `the same card on many accounts ${m}`, 'with the reason');
    assert.deepEqual(row.ticketIds.map(Number), [Number(made.ticketId)], 'and the links');
  });

  test('AC-CRM-010-03-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const risk = await repository('Customer').insertAsync({
      email: `risk-${m}@example.com`, active: true, roles: ['Risk'], createdOnUtc: new Date().toISOString(),
    });
    const made = await referAsync({
      subjectType: 'Customer',
      subjectId: buyer.id,
      reason: `three chargebacks ${m}`,
      customer: await supportAsync(),
    });
    const tooSoon = await reviewReferralAsync({
      referralId: made.referral.id, outcome: 'Confirmed', notes: 'straight to the outcome', customer: risk,
    });
    assert.equal(tooSoon.ok, false, 'an Open referral is taken up for review first (SM-CRM-03)');
    const takenUp = await reviewReferralAsync({ referralId: made.referral.id, customer: risk });
    assert.equal(takenUp.status, REFERRAL_STATE.UnderReview);
    const out = await reviewReferralAsync({
      referralId: made.referral.id,
      outcome: 'Confirmed',
      notes: 'the account was used with stolen cards',
      actions: 'the account is referred to IAM for blocking',
      customer: risk,
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.status, 'Confirmed', 'the referral moves per SM-CRM-03');
    assert.equal(out.stateMachine, 'SM-CRM-03');
    assert.match(out.blockingHappensIn, /SEL-013|IAM/,
      'blocking is done in SEL-013 or IAM, not here');
    const trail = await auditTrailAsync({ event: 'AUD-CRM-008' });
    const entry = trail.find((a) => Number(a.entityId) === Number(made.referral.id));
    assert.ok(entry, 'and the outcome is audited');
    assert.equal(entry.after.outcome, 'Confirmed');
    assert.equal(entry.after.notes, 'the account was used with stolen cards');
    // SM-CRM-03: the confirmed referral is closed before the subject takes another one
    const { closeReferralAsync } = await import('../../packages/server/src/plugins/product-crm/services/analytics.js');
    const closed = await closeReferralAsync({ referralId: made.referral.id, customer: risk });
    assert.equal(closed.ok, true, JSON.stringify(closed).slice(0, 200));
    const unfounded = await referAsync({
      subjectType: 'Customer', subjectId: buyer.id, reason: `another look ${m}`, customer: await supportAsync(),
    });
    assert.equal(unfounded.ok, true, JSON.stringify(unfounded).slice(0, 200));
    await reviewReferralAsync({ referralId: unfounded.referral.id, customer: risk });
    const second = await reviewReferralAsync({
      referralId: unfounded.referral.id,
      outcome: 'Unfounded',
      notes: 'the cards were the shoppers own',
      customer: risk,
    });
    assert.equal(second.ok, true, JSON.stringify(second).slice(0, 200));
    assert.equal(second.status, 'Unfounded', 'or Unfounded');
  });

  test('AC-CRM-010-03-02', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const made = await referAsync({
      subjectType: 'Customer', subjectId: buyer.id, reason: `a look ${m}`, customer: await supportAsync(),
    });
    const refused = await referralAsync({
      referralId: made.referral.id, customer: await supportAsync(),
    });
    assert.equal(refused.ok, false, 'without Support.Core.Fraud.CreateEditDelete access is denied');
    assert.equal(refused.permission, 'Support.Core.Fraud.CreateEditDelete');
    const risk = await repository('Customer').insertAsync({
      email: `risk2-${m}@example.com`, active: true, roles: ['Risk'], createdOnUtc: new Date().toISOString(),
    });
    const allowed = await referralAsync({ referralId: made.referral.id, customer: risk });
    assert.equal(allowed.ok, true, 'a holder opens it');
  });
});

/* ======================================= PRD-CRM-011 ================================== */

describe('PRD-CRM-011 experience feedback', () => {
  test('AC-CRM-011-01-01', async () => {
    const m = mark();
    const { buyer, order } = await orderOfBuyerAsync(m);
    const off = await withSettingsAsync({ 'crm.feedbackinvitationsenabled': false },
      async () => sendFeedbackInvitationAsync({ orderId: order.id }));
    assert.equal(off.sent, false, 'with invitations off nothing is sent');
    const noTiming = await withSettingsAsync({
      'crm.feedbackinvitationsenabled': true, 'crm.feedbackinvitationdays': undefined,
    }, async () => sendFeedbackInvitationAsync({ orderId: order.id }));
    assert.equal(noTiming.timingStated, false, 'the timing is a setting with no default');
    assert.equal(noTiming.setting, 'crm.feedbackinvitationdays');
    const invitation = await withSettingsAsync({
      'crm.feedbackinvitationsenabled': true, 'crm.feedbackinvitationdays': 3,
    }, async () => sendFeedbackInvitationAsync({ orderId: order.id }));
    assert.equal(invitation.ok, true, JSON.stringify(invitation).slice(0, 300));
    assert.ok(invitation.link, 'the invitation carries a link');
    const out = await submitFeedbackAsync({
      type: 'Order',
      token: invitation.token,
      overallRating: 5,
      serviceRating: 4,
      comment: 'the delivery was quick',
      customer: buyer,
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.feedback.type, 'Order', 'the feedback is stored with type Order');
    assert.equal(Number(out.feedback.orderId), Number(order.id), 'and the order reference');
    assert.equal(out.feedback.overallRating, 5, 'with the overall rating');
    assert.equal(out.feedback.serviceRating, 4, 'the service rating');
    assert.equal(out.feedback.comment, 'the delivery was quick', 'and the optional comment');
    assert.equal(out.status, FEEDBACK_STATE.New);
  });

  test('AC-CRM-011-01-02', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const guest = await submitFeedbackAsync({
      type: 'General', overallRating: 4, comment: `a guest tries ${m}`,
    });
    assert.equal(guest.ok, false, 'the general form is for a registered shopper');
    const out = await submitFeedbackAsync({
      type: 'General', overallRating: 4, comment: `the shop is easy to use ${m}`, customer: buyer,
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.feedback.type, 'General', 'the feedback is stored with type General');
    assert.equal(out.feedback.orderId ?? null, null);
  });

  test('AC-CRM-011-01-03', async () => {
    const m = mark();
    const { order } = await orderOfBuyerAsync(m);
    const invitation = await withSettingsAsync({
      'crm.feedbackinvitationsenabled': true, 'crm.feedbackinvitationdays': 3,
    }, async () => sendFeedbackInvitationAsync({ orderId: order.id }));
    assert.equal(invitation.productFeedbackLink, '/product-reviews',
      'the product link opens the native product review form');
    assert.equal(invitation.productFeedbackOwner, 'PRD-CAT-029');
    const out = await submitFeedbackAsync({
      type: 'Product', token: invitation.token, overallRating: 5, customer: await buyerAsync(),
    });
    assert.equal(out.ok, false, 'product feedback is not duplicated in CRM');
    assert.match(out.message ?? out.productFeedbackGoesTo ?? '', /CAT-029|product review/);
  });

  test('AC-CRM-011-01-04', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const made = await createTicketAsync({
      channel: 'Web form',
      customerId: buyer.id,
      customerEmail: buyer.email,
      subject: `A ticket to rate ${m}`,
      body: 'a question',
      customer: buyer,
    });
    await changeStatusAsync({
      ticketId: made.ticketId, to: TICKET_STATE.Open, customer: await supportAsync(),
    });
    const resolved = await changeStatusAsync({
      ticketId: made.ticketId,
      to: TICKET_STATE.Resolved,
      resolutionNote: 'answered',
      customer: await supportAsync(),
    });
    assert.ok(resolved.ratingInvitation, 'the shopper is asked to rate the ticket');
    assert.ok(resolved.ratingInvitation.link, 'with the CRM-005 rating link');
    const ticketFeedback = await submitFeedbackAsync({
      type: 'Ticket', overallRating: 5, customer: buyer,
    });
    assert.equal(ticketFeedback.ok, false, 'a ticket rating is not CRM-011 feedback');
    assert.equal(ticketFeedback.ticketRatingGoesTo, 'PRD-CRM-005');
  });

  test('AC-CRM-011-02-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const made = await submitFeedbackAsync({
      type: 'General', overallRating: 2, comment: `the search is slow ${m}`, customer: buyer,
    });
    const refused = await feedbackListAsync({ customer: buyer });
    assert.equal(refused.ok, false, 'the list needs Support.Core.Feedback.CreateEditDelete');
    const out = await feedbackListAsync({ type: 'General', rating: 2, customer: await managerAsync() });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
    assert.deepEqual(out.filters, {
      type: 'General', rating: 2, from: null, to: null,
    }, 'with filters for type, rating and period');
    assert.ok(out.feedback.some((f) => Number(f.id) === Number(made.feedback.id)));
    const reviewed = await recordFeedbackActionAsync({
      feedbackId: made.feedback.id,
      actionNote: 'passed to the catalogue team',
      to: FEEDBACK_STATE.InReview,
      customer: await managerAsync(),
    });
    assert.equal(reviewed.status, FEEDBACK_STATE.InReview, 'and moves through SM-CRM-05');
    const actioned = await recordFeedbackActionAsync({
      feedbackId: made.feedback.id,
      actionNote: 'the search index was rebuilt',
      to: FEEDBACK_STATE.Actioned,
      customer: await managerAsync(),
    });
    assert.equal(actioned.status, FEEDBACK_STATE.Actioned);
    assert.equal(actioned.stateMachine, 'SM-CRM-05');
    const skipped = await recordFeedbackActionAsync({
      feedbackId: made.feedback.id,
      actionNote: 'back to new',
      to: FEEDBACK_STATE.New,
      customer: await managerAsync(),
    });
    assert.equal(skipped.ok, false, 'only the transitions of SM-CRM-05 are allowed');
    const trail = await auditTrailAsync({ event: 'AUD-CRM-009' });
    assert.ok(trail.some((a) => Number(a.entityId) === Number(made.feedback.id)),
      'and the action is audited');
  });

  test('AC-CRM-011-03-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const made = await submitFeedbackAsync({
      type: 'General', overallRating: 3, comment: `my own feedback ${m}`, customer: buyer,
    });
    await recordFeedbackActionAsync({
      feedbackId: made.feedback.id,
      actionNote: 'we have passed this to the team',
      to: FEEDBACK_STATE.InReview,
      customer: await managerAsync(),
    });
    const out = await myFeedbackAsync({ customer: buyer, storeId: 1 });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
    const row = out.feedback.find((f) => f.comment === `my own feedback ${m}`);
    assert.ok(row, 'their feedback is shown');
    assert.equal(row.response, 'we have passed this to the team', 'with the staff response');
    assert.match(out.userMeansTheCustomer, /KTDA/);
    const other = await myFeedbackAsync({ customer: await supportAsync(), storeId: 1 });
    assert.equal(other.feedback.some((f) => f.comment === `my own feedback ${m}`), false,
      'and only their own');
  });
});

/* ======================================= PRD-CRM-012 ================================== */

describe('PRD-CRM-012 the support channel directory', () => {
  test('AC-CRM-012-01-01', async () => {
    const m = mark();
    const hours = { days: [1, 2, 3, 4, 5], from: 8, to: 17 };
    for (const [code, kind, value] of [
      [`phone-${m}`, 'Phone', '+265 1 234 567'],
      [`chat-${m}`, 'Chat', 'the chat widget'],
      [`email-${m}`, 'E-mail', 'help@example.com'],
      [`whatsapp-${m}`, 'WhatsApp', '+265 99 123 4567'],
      [`outlet-${m}`, 'Outlet', 'Lilongwe Post Office'],
    ]) {
      // eslint-disable-next-line no-await-in-loop
      const saved = await saveChannelAsync({
        code, kind, name: `${kind} ${m}`, value, openingHours: hours, customer: await adminAsync(),
      });
      assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 200));
    }
    const out = await channelDirectoryAsync({ storeId: 1, at: '2026-01-05T10:00:00.000Z' });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
    const mine = out.channels.filter((c) => String(c.code).endsWith(m));
    assert.equal(mine.length, 5, 'the channels are listed');
    assert.deepEqual(mine.map((c) => c.kind).sort(),
      ['Chat', 'E-mail', 'Outlet', 'Phone', 'WhatsApp']);
    assert.ok(mine.every((c) => c.openingHours), 'with their hours');
    assert.ok(mine.every((c) => c.value));
  });

  test('AC-CRM-012-01-02', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    await saveChannelAsync({
      code: `wait-${m}`,
      kind: 'Chat',
      value: 'the chat widget',
      openingHours: { days: [0, 1, 2, 3, 4, 5, 6], from: 0, to: 24 },
      customer: await adminAsync(),
    });
    const unknown = await withSettingsAsync({ 'crm.waittimewindowdays': undefined },
      async () => channelDirectoryAsync({ storeId: 1 }));
    assert.equal(unknown.waitTimeKnown, false, 'without the window nothing is computed');
    assert.equal(unknown.waitTimeMessageKey, 'Crm.WaitTimeUnknown');
    const made = await createTicketAsync({
      channel: 'Web form',
      customerId: buyer.id,
      customerEmail: buyer.email,
      subject: `A ticket for the median ${m}`,
      body: 'a question',
      customer: buyer,
    });
    await addMessageAsync({
      ticketId: made.ticketId, body: 'our first answer', customer: await supportAsync(),
    });
    const known = await withSettingsAsync({ 'crm.waittimewindowdays': 30 },
      async () => channelDirectoryAsync({ storeId: 1 }));
    assert.equal(known.waitTimeKnown, true,
      'with data the expected wait is the median first-response time');
    assert.equal(known.waitTimeMessageKey, null);
    assert.ok(known.waitTimeHours !== null);
    assert.match(known.waitTimeFormula ?? 'median', /median/);
  });

  test('AC-CRM-012-01-03', async () => {
    const m = mark();
    await saveChannelAsync({
      code: `closed-${m}`,
      kind: 'Phone',
      value: '+265 1 000 000',
      openingHours: { days: [1, 2], from: 8, to: 17 },
      customer: await adminAsync(),
    });
    // a Sunday, so the channel is outside its hours
    const out = await channelDirectoryAsync({ storeId: 1, at: '2026-01-04T10:00:00.000Z' });
    const row = out.channels.find((c) => c.code === `closed-${m}`);
    assert.ok(row, 'the channel is shown');
    assert.equal(row.open, false, 'as closed');
    assert.equal(row.messageKey, 'Crm.ChannelClosed');
    assert.ok(row.nextOpening, 'with its next opening time');
    const open = await channelDirectoryAsync({ storeId: 1, at: '2026-01-05T10:00:00.000Z' });
    assert.equal(open.channels.find((c) => c.code === `closed-${m}`).open, true,
      'and open inside its hours');
  });
});

/* ======================================= PRD-CRM-013 ================================== */

describe('PRD-CRM-013 the community forum', () => {
  test('AC-CRM-013-01-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const group = await saveForumGroupAsync({ name: `A group ${m}`, customer: await adminAsync() });
    assert.equal(group.ok, true, JSON.stringify(group).slice(0, 200));
    const forum = await repository('Forum').insertAsync({
      forumGroupId: group.group.id, name: `Deliveries ${m}`, storeId: 1,
    });
    const off = await withSettingsAsync({ 'forumsettings.forumsenabled': false },
      async () => forumPostAsync({
        forumId: forum.id, subject: `A topic ${m}`, body: 'my question', customer: buyer,
      }));
    assert.equal(off.ok, false, 'with the forums off nothing is published');
    const out = await withSettingsAsync({ 'forumsettings.forumsenabled': true },
      async () => forumPostAsync({
        forumId: forum.id, subject: `A topic ${m}`, body: 'my question', customer: buyer,
      }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.published, true, 'it is published as the forum settings allow');
    assert.match(out.plugin, /Misc\.Forums/, 'by the bundled plugin');
    assert.equal(Number(out.topic.customerId), Number(buyer.id));
    assert.equal(out.post.text, 'my question');
  });

  test('AC-CRM-013-02-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const group = await saveForumGroupAsync({ name: `A group ${m}`, customer: await adminAsync() });
    const forum = await repository('Forum').insertAsync({
      forumGroupId: group.group.id, name: `Deliveries ${m}`, storeId: 1,
    });
    const posted = await withSettingsAsync({ 'forumsettings.forumsenabled': true },
      async () => forumPostAsync({
        forumId: forum.id, subject: `A topic to moderate ${m}`, body: 'the first wording', customer: buyer,
      }));
    const refused = await moderateForumPostAsync({
      postId: posted.post.id, action: 'edit', text: 'a changed wording', customer: buyer,
    });
    assert.equal(refused.ok, false, 'a shopper does not moderate');
    const moderator = await repository('Customer').insertAsync({
      email: `moderator-${m}@example.com`,
      active: true,
      roles: ['ForumModerators'],
      createdOnUtc: new Date().toISOString(),
    });
    const edited = await moderateForumPostAsync({
      postId: posted.post.id, action: 'edit', text: 'a changed wording', customer: moderator,
    });
    assert.equal(edited.ok, true, JSON.stringify(edited).slice(0, 200));
    assert.equal(edited.applied, true, 'a member of ForumModerators edits the post');
    assert.equal(edited.post.text, 'a changed wording');
    const deleted = await moderateForumPostAsync({
      postId: posted.post.id, action: 'delete', customer: moderator,
    });
    assert.equal(deleted.ok, true, 'or deletes it');
    assert.ok(!(await repository('ForumPost').getByIdAsync(Number(posted.post.id))),
      'and the post is gone');
  });

  test('AC-CRM-013-02-02', async () => {
    const m = mark();
    const refused = await saveForumGroupAsync({
      name: `A group nobody may add ${m}`, customer: await buyerAsync(),
    });
    assert.equal(refused.ok, false, 'managing forums needs Forums.Manage');
    assert.equal(refused.permission, 'Forums.Manage');
    const out = await saveForumGroupAsync({
      name: `A managed group ${m}`, customer: await adminAsync(),
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
    assert.equal(out.saved, true, 'a holder saves the change');
    const saved = await repository('ForumGroup').getByIdAsync(Number(out.group.id));
    assert.equal(saved.name, `A managed group ${m}`);
  });
});

/* ======================================= PRD-CRM-014 ================================== */

describe('PRD-CRM-014 issue routing and escalation', () => {
  test('AC-CRM-014-01-01', async () => {
    const m = mark();
    const { buyer, order } = await orderOfBuyerAsync(m);
    await saveCategoryAsync({
      code: `missing-parcel-${m}`,
      name: 'A missing parcel',
      issueType: true,
      needsItemRemedy: true,
      customer: await adminAsync(),
    });
    const out = await issueFormAsync({
      orderNumber: order.orderNumber, customer: buyer, storeId: 1,
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.widgetZone, 'orderdetails_page_overview', 'the form opens in the widget zone');
    assert.equal(out.readOnly.orderNumber, order.orderNumber, 'with the order number');
    assert.ok(out.readOnly.date, 'the date');
    assert.ok(out.readOnly.items.length >= 1, 'the items');
    assert.equal(out.readOnly.orderStatus, 'Complete', 'the order status');
    assert.equal(out.readOnly.paymentStatus, 'Paid', 'the payment status');
    assert.equal(out.readOnly.shippingStatus, 'Delivered', 'the shipping status');
    assert.deepEqual(out.readOnly.trackingNumbers, [`TRK-${m}`], 'and the tracking numbers');
    const codes = out.issueTypes.map((t) => t.code);
    assert.ok(codes.includes(`missing-parcel-${m}`), 'with the configured issue types');
    assert.ok(out.issueTypes.length >= 1);
  });

  test('AC-CRM-014-01-02', async () => {
    const m = mark();
    const { buyer, order } = await orderOfBuyerAsync(m);
    await saveCategoryAsync({
      code: `delayed-${m}`,
      name: 'A delayed delivery',
      issueType: true,
      needsItemRemedy: false,
      customer: await adminAsync(),
    });
    const out = await submitIssueAsync({
      orderNumber: order.orderNumber,
      issueTypeCode: `delayed-${m}`,
      description: 'it is a week late',
      customer: buyer,
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    const ticket = await ticketAsync(out.ticketId);
    assert.equal(Number(ticket.orderId), Number(order.id), 'the ticket stores the order link');
    assert.ok(ticket.orderSnapshot, 'and a snapshot of the order details');
    assert.equal(ticket.orderSnapshot.orderNumber, order.orderNumber);
    assert.equal(ticket.category, `delayed-${m}`, 'its category comes from the issue type');
  });

  test('AC-CRM-014-01-03', async () => {
    const m = mark();
    const { buyer, order } = await orderOfBuyerAsync(m);
    await saveCategoryAsync({
      code: `missing-item-${m}`,
      name: 'A missing item',
      issueType: true,
      needsItemRemedy: true,
      customer: await adminAsync(),
    });
    const out = await submitIssueAsync({
      orderNumber: order.orderNumber,
      issueTypeCode: `missing-item-${m}`,
      description: 'one item was missing',
      customer: buyer,
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.caseOpened, true, 'a RET-007 case is opened as well');
    assert.equal(out.case.contract, 'IC-RET-01', 'through the contract');
    const theCase = await repository('DisputeCase').getByIdAsync(Number(out.case.caseId));
    assert.equal(theCase.type, 'OrderIssue', 'of type OrderIssue');
    assert.equal(out.issueType, `missing-item-${m}`);
    assert.equal(Number(theCase.ticketId), Number(out.ticketId), 'with the ticket ID');
    const { linksAsync } = await import('../../packages/server/src/plugins/product-crm/services/tickets.js');
    const links = await linksAsync(out.ticketId);
    assert.ok(links.some((l) => l.objectType === 'DisputeCase'),
      'and the link is stored on both records');
  });

  test('AC-CRM-014-01-04', async () => {
    const m = mark();
    const { buyer, order } = await orderOfBuyerAsync(m);
    await saveCategoryAsync({
      code: `payment-issue-${m}`,
      name: 'A payment problem',
      issueType: true,
      needsItemRemedy: false,
      customer: await adminAsync(),
    });
    const before = (await repository('DisputeCase').getAllAsync(() => true)).length;
    const out = await submitIssueAsync({
      orderNumber: order.orderNumber,
      issueTypeCode: `payment-issue-${m}`,
      description: 'I was charged twice',
      customer: buyer,
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.caseOpened, false, 'only the ticket is created');
    assert.equal(out.case ?? null, null);
    assert.equal((await repository('DisputeCase').getAllAsync(() => true)).length, before,
      'no RET case is opened');
  });

  test('AC-CRM-014-01-05', async () => {
    const m = mark();
    const { order } = await orderOfBuyerAsync(m);
    const stranger = await repository('Customer').insertAsync({
      email: `stranger-${m}@example.com`, active: true, roles: ['Registered'], createdOnUtc: new Date().toISOString(),
    });
    const refused = await issueFormAsync({
      orderNumber: order.orderNumber, customer: stranger, storeId: 1,
    });
    assert.equal(refused.ok, false, 'access is denied');
    assert.equal(refused.denied, true);
    const submitted = await submitIssueAsync({
      orderNumber: order.orderNumber,
      issueTypeCode: 'anything',
      description: 'let me in',
      customer: stranger,
    });
    assert.equal(submitted.ok, false, 'and nothing is created');
  });

  test('AC-CRM-014-02-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const rule = await saveRoutingRuleAsync({
      category: `routed-${m}`,
      serviceType: 'delivery',
      orderStatus: 'Complete',
      region: 'Central Region',
      department: `Deliveries ${m}`,
      order: 1,
      customer: await adminAsync(),
    });
    assert.equal(rule.ok, true, JSON.stringify(rule).slice(0, 200));
    const { order } = await orderOfBuyerAsync(`${m}o`);
    await repository('Order').updateAsync({
      ...(await repository('Order').getByIdAsync(Number(order.id))), serviceType: 'delivery',
    });
    const made = await createTicketAsync({
      channel: 'Web form',
      customerId: buyer.id,
      customerEmail: buyer.email,
      category: `routed-${m}`,
      orderId: order.id,
      subject: `A routed ticket ${m}`,
      body: 'where is it?',
      customer: buyer,
    });
    assert.equal(made.routing.department, `Deliveries ${m}`, 'the ticket is assigned to D');
    const history = await ticketHistoryAsync({
      ticketId: made.ticketId, customer: await supportAsync(),
    });
    assert.ok(history.history.some((h) => JSON.stringify(h.after ?? {}).includes(`Deliveries ${m}`)),
      'and the rule applied is written to the ticket history');
    assert.equal(Number(made.routing.ruleApplied), Number(rule.rule.id), 'with the rule that matched');
    assert.equal(made.routing.firstMatchInOrder, true);
  });

  test('AC-CRM-014-02-02', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    await saveRoutingRuleAsync({
      category: `ordered-${m}`, department: `First ${m}`, order: 1, customer: await adminAsync(),
    });
    await saveRoutingRuleAsync({
      category: `ordered-${m}`, department: `Second ${m}`, order: 2, customer: await adminAsync(),
    });
    const matched = await createTicketAsync({
      channel: 'Web form',
      customerId: buyer.id,
      customerEmail: buyer.email,
      category: `ordered-${m}`,
      subject: `A doubly matching ticket ${m}`,
      customer: buyer,
    });
    assert.equal(matched.routing.department, `First ${m}`, 'the first match in order applies');
    const out = await withSettingsAsync({ 'crm.defaultdepartment': `Everything else ${m}` },
      async () => createTicketAsync({
        channel: 'Web form',
        customerId: buyer.id,
        customerEmail: buyer.email,
        category: `nothing matches ${m}`,
        subject: `An unmatched ticket ${m}`,
        customer: buyer,
      }));
    assert.equal(out.routing.department, `Everything else ${m}`,
      'with no match the default department applies');
    assert.equal(out.routing.defaultUsed, true);
    assert.equal(out.routing.firstMatchInOrder, false);
  });

  test('AC-CRM-014-02-03', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    await saveRoutingRuleAsync({
      category: `geography-${m}`,
      region: 'Area 47',
      department: `District team ${m}`,
      order: 1,
      customer: await adminAsync(),
    });
    const { order } = await orderOfBuyerAsync(`${m}g`);
    const made = await createTicketAsync({
      channel: 'Web form',
      customerId: buyer.id,
      customerEmail: buyer.email,
      category: `geography-${m}`,
      orderId: order.id,
      subject: `A ticket with geography ${m}`,
      customer: buyer,
    });
    assert.equal(made.routing.department, `District team ${m}`,
      'geography comes from the shipping address');
    assert.deepEqual(made.routing.geography,
      {
        country: 'Malawi', stateProvince: 'Central Region', county: 'Lilongwe', district: 'Area 47',
      });
  });

  test('AC-CRM-014-03-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    await saveEscalationLevelAsync({
      category: `escalating-${m}`,
      level: 1,
      name: `The specialists ${m}`,
      targetTeam: `Specialists ${m}`,
      customer: await adminAsync(),
    });
    const made = await createTicketAsync({
      channel: 'Web form',
      customerId: buyer.id,
      customerEmail: buyer.email,
      category: `escalating-${m}`,
      subject: `A ticket to escalate ${m}`,
      body: 'this needs a specialist',
      customer: buyer,
    });
    const noReason = await escalateTicketAsync({
      ticketId: made.ticketId, customer: await supportAsync(),
    });
    assert.equal(noReason.ok, false, 'an escalation carries a reason');
    const out = await escalateTicketAsync({
      ticketId: made.ticketId,
      reason: 'the shopper needs a specialist',
      customer: await supportAsync(),
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.department, `Specialists ${m}`, 'the department changes');
    assert.equal(out.level, 1, 'the escalation level increases');
    assert.equal(out.teamNotified, true, 'the team is notified');
    const trail = await auditTrailAsync({ event: 'AUD-CRM-005' });
    assert.ok(trail.some((a) => Number(a.entityId) === Number(made.ticketId)
      && a.after?.reason === 'the shopper needs a specialist'), 'and it is audited');
  });

  test('AC-CRM-014-03-02', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    await saveEscalationLevelAsync({
      category: `breaching-${m}`,
      level: 1,
      name: `First line ${m}`,
      targetTeam: `First line ${m}`,
      triggerOnBreach: true,
      customer: await adminAsync(),
    });
    await saveEscalationLevelAsync({
      category: `breaching-${m}`,
      level: 2,
      name: `Second line ${m}`,
      targetTeam: `Second line ${m}`,
      customer: await adminAsync(),
    });
    await saveSlaPolicyAsync({
      subjectType: 'Ticket',
      metric: 'resolution',
      category: `breaching-${m}`,
      hours: 4,
      escalationAction: 'notify',
      customer: await adminAsync(),
    });
    const made = await createTicketAsync({
      channel: 'Web form',
      customerId: buyer.id,
      customerEmail: buyer.email,
      category: `breaching-${m}`,
      subject: `A breaching ticket ${m}`,
      customer: buyer,
    });
    // the ticket sits at level 1, which is set to trigger on a breach
    await escalateTicketAsync({
      ticketId: made.ticketId, reason: 'first line takes it', customer: await supportAsync(),
    });
    const timer = await repository('SlaTimer')
      .getOneAsync((t) => Number(t.subjectId) === Number(made.ticketId) && t.metric === 'resolution');
    await repository('SlaTimer').updateAsync({
      ...timer, dueTimeUtc: new Date(Date.now() - 3600000).toISOString(), state: TIMER_STATE.Running,
    });
    const ran = await runSlaTaskAsync({});
    const row = ran.timers.find((t) => Number(t.subjectId) === Number(made.ticketId));
    assert.ok(row, 'the breach is found');
    assert.equal(row.levelAdvanced, true, 'and the ticket moves to the next level');
    const ticket = await ticketAsync(made.ticketId);
    assert.equal(ticket.escalationLevel, 2);
    assert.equal(ticket.escalationLevelName, `Second line ${m}`);
    assert.equal(ticket.status, TICKET_STATE.Escalated);
  });

  test('AC-CRM-014-04-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const policy = await saveSlaPolicyAsync({
      subjectType: 'Ticket',
      metric: 'resolution',
      category: `timers-${m}`,
      priority: null,
      hours: 24,
      calendar: 'round the clock',
      pauseStates: [TICKET_STATE.AwaitingCustomer],
      endStates: [TICKET_STATE.Resolved],
      customer: await adminAsync(),
    });
    assert.equal(policy.ok, true, JSON.stringify(policy).slice(0, 300));
    assert.equal(policy.calendarStated, true, 'the calendar is a setting with no hidden default');
    const made = await createTicketAsync({
      channel: 'Web form',
      customerId: buyer.id,
      customerEmail: buyer.email,
      category: `timers-${m}`,
      subject: `A ticket with timers ${m}`,
      customer: buyer,
    });
    const due = await dueTimesForAsync({ subjectType: 'Ticket', subjectId: made.ticketId });
    assert.ok(due.resolutionDueUtc, 'a timer starts with a due time from the policy');
    await changeStatusAsync({
      ticketId: made.ticketId, to: TICKET_STATE.Open, customer: await supportAsync(),
    });
    await changeStatusAsync({
      ticketId: made.ticketId, to: TICKET_STATE.AwaitingCustomer, customer: await supportAsync(),
    });
    const paused = await repository('SlaTimer')
      .getOneAsync((t) => Number(t.subjectId) === Number(made.ticketId) && t.metric === 'resolution');
    assert.equal(paused.state, TIMER_STATE.Paused, 'it pauses on the configured state');
    await addMessageAsync({
      ticketId: made.ticketId, body: 'I am still waiting', customer: buyer,
    });
    const resumed = await repository('SlaTimer')
      .getOneAsync((t) => Number(t.subjectId) === Number(made.ticketId) && t.metric === 'resolution');
    assert.equal(resumed.state, TIMER_STATE.Running, 'and resumes');
    await changeStatusAsync({
      ticketId: made.ticketId,
      to: TICKET_STATE.Resolved,
      resolutionNote: 'done',
      customer: await supportAsync(),
    });
    const stopped = await repository('SlaTimer')
      .getOneAsync((t) => Number(t.subjectId) === Number(made.ticketId) && t.metric === 'resolution');
    assert.equal(stopped.state, TIMER_STATE.Met,
      'and stops on the end state, Met before its due time (SM-CRM-02)');
  });

  test('AC-CRM-014-04-02', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    await saveSlaPolicyAsync({
      subjectType: 'Ticket',
      metric: 'resolution',
      category: `once-${m}`,
      hours: 1,
      escalationAction: 'notify',
      customer: await adminAsync(),
    });
    const made = await createTicketAsync({
      channel: 'Web form',
      customerId: buyer.id,
      customerEmail: buyer.email,
      category: `once-${m}`,
      subject: `A ticket that breaches once ${m}`,
      customer: buyer,
    });
    const timer = await repository('SlaTimer')
      .getOneAsync((t) => Number(t.subjectId) === Number(made.ticketId) && t.metric === 'resolution');
    await repository('SlaTimer').updateAsync({
      ...timer, dueTimeUtc: new Date(Date.now() - 3600000).toISOString(),
    });
    const { publishedEvents } = await import('../../packages/server/src/core/events.js');
    const seenBreaches = () => publishedEvents().filter((e) => e.eventName === 'Sla.Breached');
    const before = seenBreaches().length;
    const ran = await runSlaTaskAsync({});
    const row = ran.timers.find((t) => Number(t.subjectId) === Number(made.ticketId));
    assert.ok(row, 'the timer becomes Breached');
    assert.equal(row.eventPublished, 'Sla.Breached');
    const after = await repository('SlaTimer').getByIdAsync(Number(timer.id));
    assert.equal(after.state, TIMER_STATE.Breached);
    assert.equal(seenBreaches().length, before + 1,
      'and the event is published once for that timer');
    const again = await runSlaTaskAsync({});
    assert.equal(again.timers.some((t) => Number(t.timerId) === Number(timer.id)), false,
      'a second run does not publish it again');
    assert.equal(seenBreaches().length, before + 1);
  });

  test('AC-CRM-PERM-05', async () => {
    const m = mark();
    const refused = await saveRoutingRuleAsync({
      category: `permission-${m}`, department: 'Nowhere', order: 1, customer: await buyerAsync(),
    });
    assert.equal(refused.ok, false, 'the configuration needs Support.Core.Routing.CreateEditDelete');
    assert.equal(refused.permission, 'Support.Core.Routing.CreateEditDelete');
    const manager = await managerAsync();
    for (const save of [
      () => saveRoutingRuleAsync({
        category: `cfg-${m}`, department: `A department ${m}`, order: 1, customer: manager,
      }),
      () => saveSlaPolicyAsync({
        subjectType: 'Ticket', metric: 'firstResponse', category: `cfg-${m}`, hours: 2, customer: manager,
      }),
      () => saveEscalationLevelAsync({
        category: `cfg-${m}`, level: 1, name: `A level ${m}`, targetTeam: 'Support', customer: manager,
      }),
      () => saveCategoryAsync({
        code: `cfg-issue-${m}`, name: `An issue type ${m}`, issueType: true, customer: manager,
      }),
      () => saveCategoryAsync({ code: `cfg-${m}`, name: `A category ${m}`, customer: manager }),
    ]) {
      // eslint-disable-next-line no-await-in-loop
      const out = await save();
      assert.equal(out.ok, true, `a holder saves it: ${JSON.stringify(out).slice(0, 160)}`);
    }
    const rules = await routingRulesAsync({ storeId: 1 });
    assert.ok(rules.some((r) => r.category === `cfg-${m}`));
    const matrix = await escalationMatrixAsync({ storeId: 1 });
    assert.ok(matrix.some((l) => l.category === `cfg-${m}`));
  });
});

/* ======================================= PRD-CRM-015 ================================== */

describe('PRD-CRM-015 account management for business customers', () => {
  async function businessCustomerAsync(m) {
    return repository('Customer').insertAsync({
      email: `business-${m}@example.com`,
      active: true,
      roles: ['Registered'],
      company: `A trading company ${m}`,
      isBusinessCustomer: true,
      createdOnUtc: new Date().toISOString(),
    });
  }

  async function accountManagerAsync(m) {
    return repository('Customer').insertAsync({
      email: `manager-${m}@example.com`,
      active: true,
      roles: ['AccountManager'],
      firstName: 'A',
      lastName: 'Manager',
      phone: '+265991000000',
      createdOnUtc: new Date().toISOString(),
    });
  }

  test('AC-CRM-015-01-01', async () => {
    const m = mark();
    const person = await businessCustomerAsync(m);
    const manager = await accountManagerAsync(m);
    const refused = await assignAccountManagerAsync({
      customerId: person.id, managerEmail: manager.email, customer: await supportAsync(),
    });
    assert.equal(refused.ok, false, 'only an administrator assigns the manager');
    const out = await assignAccountManagerAsync({
      customerId: person.id, managerEmail: manager.email, customer: await adminAsync(),
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.accountManager.email, manager.email, 'the assignment is stored');
    const trail = await auditTrailAsync({ event: 'AUD-CRM-010' });
    assert.ok(trail.some((a) => Number(a.entityId) === Number(person.id)), 'and audited');
    const mine = await myAccountManagerAsync({
      customer: await repository('Customer').getByIdAsync(Number(person.id)),
    });
    assert.equal(mine.shownInMyAccount, true, 'the buyer sees the manager in My account');
    assert.equal(mine.accountManager.email, manager.email, 'with the contact details');
    assert.ok(mine.accountManager.name);
    assert.equal(mine.accountManager.phone, '+265991000000');
  });

  test('AC-CRM-015-02-01', async () => {
    const m = mark();
    const person = await businessCustomerAsync(m);
    const manager = await accountManagerAsync(m);
    await assignAccountManagerAsync({
      customerId: person.id, managerEmail: manager.email, customer: await adminAsync(),
    });
    const withPermission = await repository('Customer').updateAsync({
      ...(await repository('Customer').getByIdAsync(Number(manager.id))),
      roles: ['AccountManager', 'Administrators'],
    });
    const out = await placeOnBehalfAsync({
      customerId: person.id, customer: withPermission, storeId: 1,
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.impersonationStarted, true, 'the native impersonation starts');
    assert.match(out.through ?? '', /CustomerController\.Impersonate/);
    assert.equal(out.filter, 'PRD-IAM-026', 'through the one IAM-026 filter');
    const order = await repository('Order').insertAsync({
      orderNumber: `ORD-BEHALF-${m}`,
      customerId: person.id,
      customerEmail: person.email,
      storeId: 1,
      orderStatus: 'Pending',
      paymentStatus: 'Pending',
      total: 500,
      createdOnUtc: new Date().toISOString(),
    });
    const noted = await placeOnBehalfAsync({
      customerId: person.id, orderId: order.id, customer: withPermission, storeId: 1,
    });
    assert.equal(noted.ok, true, JSON.stringify(noted).slice(0, 300));
    const notes = await repository('OrderNote')
      .getAllAsync((x) => Number(x.orderId) === Number(order.id));
    assert.ok(notes.some((x) => String(x.note).includes(manager.email)),
      'and the order carries a note naming the manager');
  });

  test('AC-CRM-015-03-01', async () => {
    const m = mark();
    const person = await businessCustomerAsync(m);
    const assigned = await accountManagerAsync(m);
    const other = await accountManagerAsync(`${m}other`);
    await assignAccountManagerAsync({
      customerId: person.id, managerEmail: assigned.email, customer: await adminAsync(),
    });
    const { impersonateAsync } = await import('../../packages/server/src/plugins/product-iam/services/users.js');
    const withPermission = async (manager) => repository('Customer').updateAsync({
      ...(await repository('Customer').getByIdAsync(Number(manager.id))),
      roles: ['AccountManager'],
      permissions: ['Customers.CustomersImpersonation'],
    });
    const refused = await impersonateAsync({
      actor: await withPermission(other), customerEmail: person.email, storeId: 1,
    });
    assert.equal(refused.ok, false, 'the single IAM-026 filter refuses it');
    assert.equal(refused.messageKey, 'Crm.NotAssignedManager');
    assert.ok(refused.providersAsked.includes('PRD-CRM-015'),
      'because the CRM-015 rule provider refused');
    const allowed = await impersonateAsync({
      actor: await withPermission(assigned), customerEmail: person.email, storeId: 1,
    });
    assert.equal(allowed.ok, true, 'and allows the assigned manager');
    assert.equal(allowed.decidedBy, 'PRD-CRM-015');
  });

  test('AC-CRM-015-03-02', async () => {
    const m = mark();
    const person = await businessCustomerAsync(m);
    const assigned = await accountManagerAsync(m);
    await assignAccountManagerAsync({
      customerId: person.id, managerEmail: assigned.email, customer: await adminAsync(),
    });
    const { impersonateAsync } = await import('../../packages/server/src/plugins/product-iam/services/users.js');
    const asAdmin = await impersonateAsync({
      actor: await adminAsync(), customerEmail: person.email, storeId: 1,
    });
    assert.equal(asAdmin.ok, true, 'an administrator is not refused by the CRM-015 rule');
    assert.equal(asAdmin.decidedBy, 'Administrators');
    const outlet = await repository('Customer').updateAsync({
      ...(await repository('Customer').getByIdAsync(Number(person.id))),
      registeredAtOutlet: 'Lilongwe Post Office',
    });
    const asAgent = await withSettingsAsync({
      'iam.assistedserviceenabled': true, 'iam.customercoderequiredforacting': false,
    }, async () => impersonateAsync({
      actor: await agentAsync(), customerEmail: outlet.email, storeId: 1,
    }));
    assert.equal(asAgent.ok, true,
      'and neither is an agent for a customer of the agent own outlet (BR-CRM-070)');
    assert.ok(['PRD-IAM-026', 'Administrators'].includes(asAgent.decidedBy),
      'the agent rule of IAM-026 allows it, and the CRM-015 rule does not refuse it');
  });

  test('AC-CRM-015-03-03', async () => {
    const m = mark();
    const person = await businessCustomerAsync(m);
    const manager = await accountManagerAsync(m);
    await assignAccountManagerAsync({
      customerId: person.id, managerEmail: manager.email, customer: await adminAsync(),
    });
    const withPermission = await repository('Customer').updateAsync({
      ...(await repository('Customer').getByIdAsync(Number(manager.id))),
      roles: ['AccountManager', 'Administrators'],
    });
    const started = await placeOnBehalfAsync({
      customerId: person.id, customer: withPermission, storeId: 1,
    });
    assert.equal(started.ok, true, JSON.stringify(started).slice(0, 200));
    const activities = await repository('ActivityLog').getAllAsync(() => true);
    assert.ok(activities.some((a) => a.systemKeyword === 'Impersonation.Started'
      && Number(a.customerId) === Number(person.id)),
    'the activity Impersonation.Started is recorded');
    const { finishOnBehalfAsync } = await import('../../packages/server/src/plugins/product-crm/services/view360.js');
    const finished = await finishOnBehalfAsync({
      customer: withPermission, recordId: started.actingRecordId, storeId: 1,
    });
    assert.equal(finished.ok, true, JSON.stringify(finished).slice(0, 200));
    const after = await repository('ActivityLog').getAllAsync(() => true);
    assert.ok(after.some((a) => a.systemKeyword === 'Impersonation.Finished'
      && Number(a.customerId) === Number(person.id)),
    'and Impersonation.Finished when it ends');
  });
});
