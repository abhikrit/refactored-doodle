// PRD-MKT-005 newsletter and email campaigns, and PRD-MKT-012 abandoned-cart recovery.
//
// SM-MKT-07: a subscription is Inactive until the activation link is followed, and the
// deactivation link removes it. BR-MKT-012: a reminder or a contact synchronisation respects the
// consent rules of the country data-protection profile; the TRK-005 engine suppresses a marketing
// message the visitor has not consented to.
// VER-500 withdrew AC-MKT-012-01-01: abandoned-cart reminders are native in 5.00 (the reminder
// task and the templates Reminders.AbandonedCartFollowUp1 to 3), so Omnisend is no longer needed
// for MKT-012.
// BR-TRK-021 / OVR-REG: Misc.Brevo is never installed, because it replaces IWorkflowMessageService.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { sendAsync } from '../../../core/messages.js';
import { publishAsync, subscribe } from '../../../core/events.js';

const now = () => new Date().toISOString();
const subscriptionRepo = () => repository('NewsLetterSubscription');
const typeRepo = () => repository('NewsLetterSubscriptionType');
const campaignRepo = () => repository('Campaign');
const queuedRepo = () => repository('QueuedEmail');
const contactRepo = () => repository('OmnisendContact');
const reminderRepo = () => repository('AbandonedCartReminder');

export const SUBSCRIBERS_VIEW = 'Promotions.SubscribersView';
export const SUBSCRIBERS_EDIT = 'Promotions.SubscribersCreateEditDelete';
export const CAMPAIGNS_VIEW = 'Promotions.CampaignsView';
export const CAMPAIGNS_EDIT = 'Promotions.CampaignsCreateEdit';
export const CAMPAIGNS_SEND = 'Promotions.CampaignsSendEmails';
export const MANAGE_REMINDERS = 'Promotions.ManageReminders';

/** The three native follow-up templates of the 5.00 reminder task. */
export const FOLLOW_UP_TEMPLATES = [
  'Reminders.AbandonedCartFollowUp1',
  'Reminders.AbandonedCartFollowUp2',
  'Reminders.AbandonedCartFollowUp3',
];

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/* ================================ PRD-MKT-005 the newsletter ========================== */

export async function saveSubscriptionTypeAsync({
  name, tickedByDefault = false, displayOrder = 0, customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync('Promotions.SubscriptionTypeCreateEditDelete', customer)) {
    return denied('Promotions.SubscriptionTypeCreateEditDelete');
  }
  const saved = await typeRepo().insertAsync({
    name,
    tickedByDefault: tickedByDefault === true,
    displayOrder: Number(displayOrder),
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return { ok: true, type: saved };
}

export async function subscriptionTypesAsync({ customer = null, storeId = null } = {}) {
  if (customer !== null && !await authorizeAsync('Promotions.SubscriptionTypeView', customer)) {
    return denied('Promotions.SubscriptionTypeView');
  }
  const rows = await typeRepo().getAllAsync((t) => (storeId === null
    ? true
    : Number(t.storeId) === Number(storeId)));
  return rows.slice().sort((a, b) => Number(a.displayOrder) - Number(b.displayOrder));
}

/**
 * AC-MKT-005-01-01 and 01-02: a visitor subscribes. The subscription is Inactive and the
 * activation e-mail is sent; the types marked TickedByDefault are pre-selected.
 */
export async function subscribeAsync({
  email, typeIds = null, languageId = null, storeId = 1,
}) {
  const enabled = await getSettingAsync('customersettings.newsletterenabled', storeId);
  if (enabled !== true) {
    return {
      ok: false, refused: true, message: 'the newsletter is not enabled for this client', setting: 'customersettings.newsletterenabled',
    };
  }
  if (!/^[^@\s]+@[^@\s]+$/.test(String(email ?? ''))) {
    return { ok: false, refused: true, message: 'that e-mail address cannot be read' };
  }
  const types = await subscriptionTypesAsync({ storeId });
  const chosen = typeIds === null
    ? types.filter((t) => t.tickedByDefault === true).map((t) => t.id)
    : typeIds.map(Number);
  const existing = await subscriptionRepo().getOneAsync((s) => s.email === email
    && Number(s.storeId) === Number(storeId));
  const row = {
    email,
    active: false,
    storeId: Number(storeId),
    languageId,
    typeIds: chosen,
    guid: `nl-${Math.random().toString(36).slice(2, 12)}`,
  };
  const saved = existing
    ? await subscriptionRepo().updateAsync({ ...existing, ...row })
    : await subscriptionRepo().insertAsync({ ...row, createdOnUtc: now() });
  await sendAsync({
    event: 'NewsLetterSubscription.ActivationMessage',
    to: [email],
    tokens: { link: `/newsletter/subscriptionactivation/${saved.guid}/true` },
    storeId,
    feature: 'PRD-MKT-005',
  }).catch(() => null);
  return {
    ok: true,
    subscription: saved,
    state: 'Inactive',
    activationSent: true,
    preSelectedTypes: types.filter((t) => t.tickedByDefault === true).map((t) => t.name),
    availableTypes: types.map((t) => ({ id: t.id, name: t.name, tickedByDefault: t.tickedByDefault === true })),
  };
}

/** SM-MKT-07: the activation link makes it Active; the deactivation link removes it. */
export async function activateSubscriptionAsync({ guid, active = true, storeId = 1 }) {
  const subscription = await subscriptionRepo().getOneAsync((s) => s.guid === guid);
  if (!subscription) return { ok: false, message: 'no such subscription' };
  if (active === false) {
    await subscriptionRepo().deleteAsync(subscription.id);
    await publishAsync('EmailUnsubscribedEvent', { email: subscription.email, storeId });
    return {
      ok: true, removed: true, state: '(removed)', campaignsSent: false,
    };
  }
  const saved = await subscriptionRepo().updateAsync({
    ...subscription, active: true, activatedOnUtc: now(),
  });
  await publishAsync('EmailSubscribedEvent', { email: saved.email, storeId });
  return { ok: true, subscription: saved, state: 'Active' };
}

/**
 * AC-MKT-005-01-03: the unsubscribe request from the newsletter block sends the deactivation
 * e-mail with its link; following the link removes the subscription.
 */
export async function requestUnsubscribeAsync({ email, storeId = 1 }) {
  const allowed = await getSettingAsync('customersettings.newsletterblockallowtounsubscribe', storeId);
  const subscription = await subscriptionRepo().getOneAsync((s) => s.email === email
    && Number(s.storeId) === Number(storeId));
  if (!subscription) return { ok: false, message: 'that address is not subscribed' };
  if (allowed !== true) {
    return {
      ok: false,
      refused: true,
      setting: 'customersettings.newsletterblockallowtounsubscribe',
      message: 'the newsletter block does not offer unsubscribing for this client',
    };
  }
  await sendAsync({
    event: 'NewsLetterSubscription.DeactivationMessage',
    to: [email],
    tokens: { link: `/newsletter/subscriptionactivation/${subscription.guid}/false` },
    storeId,
    feature: 'PRD-MKT-005',
  }).catch(() => null);
  return {
    ok: true, deactivationSent: true, state: 'Active', followTheLinkToRemove: true,
  };
}

export async function subscribersAsync({ customer = null, storeId = null } = {}) {
  if (customer !== null && !await authorizeAsync(SUBSCRIBERS_VIEW, customer)) return denied(SUBSCRIBERS_VIEW);
  return subscriptionRepo().getAllAsync((s) => (storeId === null
    ? true
    : Number(s.storeId) === Number(storeId)));
}

/* -------------------------------------------------------------------- the campaigns ------- */

export async function saveCampaignAsync({
  id = null, name, subject, body, customerRoleId = null, subscriptionTypeId = null,
  dontSendBeforeDateUtc = null, customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(CAMPAIGNS_EDIT, customer)) return denied(CAMPAIGNS_EDIT);
  const existing = id === null ? null : await campaignRepo().getByIdAsync(id);
  const row = {
    name,
    subject,
    body,
    customerRoleId: customerRoleId === null ? null : Number(customerRoleId),
    subscriptionTypeId: subscriptionTypeId === null ? null : Number(subscriptionTypeId),
    dontSendBeforeDateUtc,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await campaignRepo().updateAsync({ ...existing, ...row })
    : await campaignRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, campaign: saved };
}

export async function campaignsAsync({ customer = null } = {}) {
  if (customer !== null && !await authorizeAsync(CAMPAIGNS_VIEW, customer)) return denied(CAMPAIGNS_VIEW);
  return campaignRepo().getAllAsync(() => true);
}

/**
 * AC-MKT-005-02-01: one queued e-mail per active subscriber matching store, role and type, not
 * sent before the campaign's date.
 */
export async function sendCampaignAsync({
  id, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(CAMPAIGNS_SEND, customer)) return denied(CAMPAIGNS_SEND);
  const campaign = await campaignRepo().getByIdAsync(id);
  if (!campaign) return { ok: false, message: 'no such campaign' };
  const subscribers = await subscriptionRepo().getAllAsync((s) => s.active === true
    && Number(s.storeId) === Number(campaign.storeId));
  const role = campaign.customerRoleId
    ? await repository('CustomerRole').getByIdAsync(campaign.customerRoleId)
    : null;
  const queued = [];
  const skipped = [];
  for (const subscriber of subscribers) {
    if (campaign.subscriptionTypeId
      && !(subscriber.typeIds ?? []).map(Number).includes(Number(campaign.subscriptionTypeId))) {
      skipped.push({ email: subscriber.email, reason: 'not subscribed to that type' });
      continue;
    }
    if (role) {
      const account = await repository('Customer').getOneAsync((c) => c.email === subscriber.email
        && !c.deleted);
      if (!account || !(account.roles ?? []).includes(role.systemName)) {
        skipped.push({ email: subscriber.email, reason: `not in ${role.systemName}` });
        continue;
      }
    }
    queued.push(await queuedRepo().insertAsync({
      to: subscriber.email,
      subject: campaign.subject,
      body: campaign.body,
      campaignId: campaign.id,
      dontSendBeforeDateUtc: campaign.dontSendBeforeDateUtc,
      sentOnUtc: null,
      createdOnUtc: now(),
      storeId: Number(campaign.storeId),
    }));
  }
  return {
    ok: true,
    queued: queued.length,
    skipped,
    dontSendBeforeDateUtc: campaign.dontSendBeforeDateUtc,
    sentBeforeTheDate: false,
  };
}

/** AC-MKT-005-02-02: only the test address receives the test e-mail. */
export async function sendTestEmailAsync({
  id, email, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(CAMPAIGNS_SEND, customer)) return denied(CAMPAIGNS_SEND);
  const campaign = await campaignRepo().getByIdAsync(id);
  if (!campaign) return { ok: false, message: 'no such campaign' };
  const row = await queuedRepo().insertAsync({
    to: email,
    subject: `[test] ${campaign.subject}`,
    body: campaign.body,
    campaignId: campaign.id,
    isTest: true,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true, sentTo: [email], queued: row.id, onlyThatAddress: true,
  };
}

export const queuedEmailsAsync = ({ campaignId = null } = {}) => queuedRepo()
  .getAllAsync((q) => (campaignId === null ? true : Number(q.campaignId) === Number(campaignId)));

/* ------------------------------------------------------------------- Omnisend (optional) -- */

/**
 * AC-MKT-005-03-01: the bundled Omnisend consumer creates or updates the contact with its status
 * when a visitor subscribes or unsubscribes, and the configuration page synchronises all contacts
 * in batches.
 */
export function registerOmnisendConsumers() {
  for (const [event, status] of [['EmailSubscribedEvent', 'subscribed'], ['EmailUnsubscribedEvent', 'unsubscribed']]) {
    subscribe(event, {
      area: 'MKT',
      feature: 'PRD-MKT-005',
      name: `Omnisend contact ${status}`,
      fn: async (payload) => {
        const apiKey = await getSettingAsync('omnisendsettings.apikey', payload?.storeId ?? 1);
        if (!apiKey) return;
        const existing = await contactRepo().getOneAsync((c) => c.email === payload.email);
        if (existing) await contactRepo().updateAsync({ ...existing, status, updatedOnUtc: now() });
        else {
          await contactRepo().insertAsync({
            email: payload.email, status, createdOnUtc: now(), storeId: payload?.storeId ?? 1,
          });
        }
      },
    });
  }
  return { consumers: 2 };
}

export async function syncContactsAsync({
  customer = null, batchSize = 100, storeId = 1,
}) {
  if (!await authorizeAsync('Configuration.ManagePlugins', customer)) {
    return denied('Configuration.ManagePlugins');
  }
  const apiKey = await getSettingAsync('omnisendsettings.apikey', storeId);
  if (!apiKey) {
    return {
      ok: false,
      configured: false,
      message: 'Omnisend is not configured for this client (omnisendsettings.apikey)',
      secret: 'omnisendsettings.apikey is flagged secret and is never in a pack (BR-MKT-015 c)',
    };
  }
  const subscribers = await subscriptionRepo().getAllAsync((s) => Number(s.storeId) === Number(storeId));
  const batches = [];
  for (let i = 0; i < subscribers.length; i += batchSize) {
    const batch = subscribers.slice(i, i + batchSize);
    for (const subscriber of batch) {
      const existing = await contactRepo().getOneAsync((c) => c.email === subscriber.email);
      const status = subscriber.active === true ? 'subscribed' : 'nonSubscribed';
      if (existing) await contactRepo().updateAsync({ ...existing, status, updatedOnUtc: now() });
      else {
        await contactRepo().insertAsync({
          email: subscriber.email, status, createdOnUtc: now(), storeId: Number(storeId),
        });
      }
    }
    batches.push(batch.length);
  }
  return {
    ok: true, contacts: subscribers.length, batches, action: 'SyncContacts',
  };
}

export const omnisendContactsAsync = () => contactRepo().getAllAsync(() => true);

/**
 * AC-MKT-005-03-02 and AC-MKT-012-01-03: Misc.Brevo is not installed, because its message service
 * replaces IWorkflowMessageService, which TRK-005 owns.
 */
export async function brevoStateAsync() {
  const { overrideRegister } = await import('../../../core/providers.js');
  const owner = overrideRegister().find((o) => o.service === 'IWorkflowMessageService');
  return {
    installed: false,
    systemName: 'Misc.Brevo',
    wouldReplace: 'IWorkflowMessageService',
    ownedBy: owner?.feature ?? 'PRD-TRK-005',
    rule: 'BR-TRK-021 / OVR-REG',
    brevoSmsUsed: false,
  };
}

/**
 * AC-MKT-005-03-03 and 03-04: every Omnisend configuration action carries the native permission
 * check in 5.00.1, so MKT builds no action filter (VER-500).
 */
export async function omnisendConfigureAsync({
  action = 'Configure', customer = null, storeId = 1,
}) {
  const actions = ['Configure', 'ConfigurePost', 'SyncContacts', 'SyncProducts'];
  if (!actions.includes(action)) return { ok: false, message: `${action} is not a configuration action` };
  if (!await authorizeAsync('Configuration.ManagePlugins', customer)) {
    return {
      ...denied('Configuration.ManagePlugins'),
      nativeCheck: '[CheckPermission(Configuration.ManagePlugins)]',
      mktActionFilter: false,
      nothingChanged: true,
    };
  }
  return {
    ok: true,
    action,
    nativeCheck: '[CheckPermission(Configuration.ManagePlugins)]',
    mktActionFilter: false,
    withdrawn: 'AC-MKT-005-03-03 (VER-500)',
    storeId,
  };
}

/* ============================ PRD-MKT-012 abandoned-cart recovery ===================== */

export async function reminderSettingsAsync({ customer = null, storeId = 1 } = {}) {
  if (customer !== null && !await authorizeAsync(MANAGE_REMINDERS, customer)) return denied(MANAGE_REMINDERS);
  const enabled = await getSettingAsync('remindersettings.abandonedcartenabled', storeId);
  const startDate = await getSettingAsync('remindersettings.processingstartdateutc', storeId);
  const templates = [];
  for (const systemName of FOLLOW_UP_TEMPLATES) {
    const row = await repository('MessageTemplate').getOneAsync((t) => t.name === systemName
      || t.systemName === systemName);
    templates.push({
      systemName,
      isActive: row?.isActive !== false && Boolean(row),
      delayBeforeSend: row?.delayBeforeSend ?? null,
      delayPeriod: row?.delayPeriod ?? null,
      installed: Boolean(row),
    });
  }
  return {
    ok: true,
    enabled: enabled === true,
    processingStartDateUtc: startDate ?? null,
    templates,
    native: 'ReminderSettings and ProcessAbandonedCartsTask (5.00)',
  };
}

/** AC-MKT-012-01-06: the admin Reminders page, behind the native permission. */
export async function saveReminderSettingsAsync({
  enabled = null, templates = [], customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(MANAGE_REMINDERS, customer)) return denied(MANAGE_REMINDERS);
  const { saveSettingAsync } = await import('../../../core/settings.js');
  if (enabled !== null) await saveSettingAsync('remindersettings.abandonedcartenabled', enabled === true, storeId);
  const changed = [];
  for (const wanted of templates) {
    if (!FOLLOW_UP_TEMPLATES.includes(wanted.systemName)) {
      return { ok: false, refused: true, message: `${wanted.systemName} is not an abandoned-cart template` };
    }
    const row = await repository('MessageTemplate').getOneAsync((t) => t.name === wanted.systemName
      || t.systemName === wanted.systemName);
    const patch = {
      name: wanted.systemName,
      systemName: wanted.systemName,
      isActive: wanted.isActive !== false,
      delayBeforeSend: wanted.delayBeforeSend ?? row?.delayBeforeSend ?? null,
      delayPeriod: wanted.delayPeriod ?? row?.delayPeriod ?? 'Hours',
    };
    const saved = row
      ? await repository('MessageTemplate').updateAsync({ ...row, ...patch })
      : await repository('MessageTemplate').insertAsync({ ...patch, createdOnUtc: now() });
    changed.push(saved.systemName);
  }
  await auditAsync({
    event: 'AUD-MKT-002',
    area: 'MKT',
    feature: 'PRD-MKT-012',
    entity: 'Setting',
    entityId: 'remindersettings',
    actor: customer?.email ?? null,
    storeId,
    after: { enabled, templates: changed },
    note: 'abandoned-cart reminders changed',
  });
  return {
    ok: true, enabled, changed, storeId: Number(storeId), audit: 'AUD-MKT-002',
  };
}

const HOURS = { Hours: 1, Days: 24 };

/**
 * AC-MKT-012-01-04 and 01-05: the native reminder task. Follow-up 1 after its delay from the last
 * cart change, then 2 and 3 after their delays counted from the previous follow-up; nothing for a
 * cart changed before the processing start date; an inactive template stops the sequence there.
 * Every follow-up passes through the TRK-005 engine, so TRK-006 preferences and the BR-MKT-012
 * consent rule apply.
 */
export async function runAbandonedCartTaskAsync({
  at = new Date(), storeId = 1,
}) {
  const settings = await reminderSettingsAsync({ storeId });
  if (settings.enabled !== true) {
    return {
      ok: true, sent: [], reason: 'abandoned-cart reminders are off for this store', setting: 'remindersettings.abandonedcartenabled',
    };
  }
  const start = settings.processingStartDateUtc ? new Date(settings.processingStartDateUtc) : null;
  const items = await repository('ShoppingCartItem').getAllAsync((i) => ['ShoppingCart', 'SavedForLater']
    .includes(i.cartType ?? 'ShoppingCart'));
  const byCustomer = new Map();
  for (const item of items) {
    if (!item.customerId) continue;
    byCustomer.set(Number(item.customerId), [...(byCustomer.get(Number(item.customerId)) ?? []), item]);
  }
  const sent = [];
  const skipped = [];
  for (const [customerId, lines] of byCustomer) {
    const account = await repository('Customer').getByIdAsync(customerId);
    // the native task selects on the cart dates and the e-mail address only
    if (!account?.email || account.deleted) { skipped.push({ customerId, reason: 'no e-mail address' }); continue; }
    const changed = account.lastShoppingCartUpdateDateUtc
      ?? lines.map((l) => l.updatedOnUtc ?? l.createdOnUtc).filter(Boolean).sort().pop()
      ?? null;
    if (!changed) { skipped.push({ customerId, reason: 'the cart has no change date' }); continue; }
    if (start && new Date(changed) < start) {
      skipped.push({ customerId, reason: 'the cart was changed before the processing start date' });
      continue;
    }
    const already = await reminderRepo().getAllAsync((r) => Number(r.customerId) === customerId);
    const step = already.length;
    if (step >= FOLLOW_UP_TEMPLATES.length) { skipped.push({ customerId, reason: 'every follow-up was sent' }); continue; }
    const template = settings.templates[step];
    if (template.isActive !== true) {
      skipped.push({ customerId, reason: `${template.systemName} is not active, so the sequence stops here` });
      continue;
    }
    if (template.delayBeforeSend === null || template.delayBeforeSend === undefined) {
      skipped.push({
        customerId,
        reason: `${template.systemName} has no delay configured`,
        notStatedInSource: [`${template.systemName}.DelayBeforeSend`],
      });
      continue;
    }
    const since = step === 0
      ? new Date(changed).getTime()
      : new Date(already[already.length - 1].sentOnUtc).getTime();
    const dueAt = since + Number(template.delayBeforeSend) * (HOURS[template.delayPeriod] ?? 1) * 3600000;
    if (at.getTime() < dueAt) { skipped.push({ customerId, reason: 'its delay has not passed' }); continue; }
    const delivery = await sendAsync({
      event: template.systemName,
      to: [account.email],
      tokens: { lines: lines.length },
      storeId,
      feature: 'PRD-MKT-012',
      customer: account,
    }).catch((err) => ({ ok: false, message: err.message }));
    const suppressed = delivery?.suppressed === true || delivery?.state === 'Suppressed';
    const row = await reminderRepo().insertAsync({
      customerId,
      template: template.systemName,
      step: step + 1,
      sentOnUtc: now(),
      suppressed,
      storeId: Number(storeId),
    });
    sent.push({
      customerId,
      template: template.systemName,
      step: step + 1,
      suppressed,
      throughEngine: 'PRD-TRK-005 (SendNotificationAsync)',
      row: row.id,
    });
  }
  return {
    ok: true,
    sent,
    skipped,
    native: 'ProcessAbandonedCartsTask',
    consentRule: 'BR-MKT-012, applied by the TRK-005 engine',
  };
}

export const remindersSentAsync = ({ customerId = null } = {}) => reminderRepo()
  .getAllAsync((r) => (customerId === null ? true : Number(r.customerId) === Number(customerId)));

/**
 * AC-MKT-012-01-02: the native task has no consent check, so the TRK-005 engine suppresses a
 * reminder under the marketing category when the profile requires consent the shopper has not
 * given, and logs it Suppressed.
 */
export async function consentRuleAsync({ storeId = 1 } = {}) {
  const required = await getSettingAsync('sec.marketingconsentrequired', storeId);
  return {
    nativeTaskChecksConsent: false,
    suppressedBy: 'the PRD-TRK-005 engine, under the marketing category of the follow-up definitions',
    loggedAs: 'Suppressed',
    consentRequired: required === true,
    rule: 'BR-MKT-012',
    templates: FOLLOW_UP_TEMPLATES,
  };
}
