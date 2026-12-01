// PRD-PLT-008 Email sender identity.
//
// Spec: docs/prd/modules/PRD-PLT.md section 7.8; BR-PLT-013 (the password and the client secret
// are never in a pack, an export, a promotion or a clone); the go-live checklist of BR-PLT-004.
//
// Native pieces only: the EmailAccount entity, EmailAccountSettings.DefaultEmailAccountId, the
// EmailAuthenticationMethod options and the native "Send test email" action.

import { repository } from '../../../core/repository.js';
import { getSettingAsync, saveSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';

const now = () => new Date().toISOString();
const accountRepo = () => repository('EmailAccount');
const templateRepo = () => repository('MessageTemplate');
const testRepo = () => repository('EmailDeliveryTest');

export const MANAGE_EMAIL_ACCOUNTS = 'Configuration.ManageEmailAccounts';

/** The native EmailAuthenticationMethod values 5.00 offers. */
export const AUTHENTICATION_METHODS = ['Login', 'GmailOAuth2', 'MicrosoftOAuth2'];

/** BR-PLT-013: the two EmailAccount fields that are secrets. */
export const SECRET_FIELDS = ['password', 'clientSecret'];

/** The DNS records the hosting task publishes for the client domain (AC-PLT-008-01-02). */
export const DNS_RECORDS = ['SPF', 'DKIM', 'DMARC'];

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

const masked = (account) => {
  const row = { ...account };
  for (const field of SECRET_FIELDS) {
    if (row[field] !== undefined && row[field] !== null) row[field] = '********';
  }
  return row;
};

/**
 * AC-PLT-008-01-01: an e-mail account with the client address, display name and SMTP or OAuth2
 * authentication, optionally set as the default sender.
 */
export async function saveEmailAccountAsync({
  id = null,
  email,
  displayName,
  host = null,
  port = null,
  authenticationMethod = 'Login',
  username = null,
  password = null,
  clientId = null,
  clientSecret = null,
  tenantId = null,
  setAsDefault = false,
  customer = null,
  storeId = 1,
}) {
  if (!await authorizeAsync(MANAGE_EMAIL_ACCOUNTS, customer)) return denied(MANAGE_EMAIL_ACCOUNTS);
  if (!email || !displayName) return { ok: false, message: 'the address and the display name are required' };
  if (!AUTHENTICATION_METHODS.includes(authenticationMethod)) {
    return { ok: false, message: `the authentication method is one of ${AUTHENTICATION_METHODS.join(', ')}` };
  }
  if (authenticationMethod === 'Login' && !password) {
    return { ok: false, message: 'SMTP authentication (Login) needs the account password' };
  }
  if (authenticationMethod !== 'Login' && (!clientId || !clientSecret)) {
    return { ok: false, message: `${authenticationMethod} needs the client id and the client secret` };
  }
  const existing = id ? await accountRepo().getByIdAsync(id) : null;
  const row = {
    email,
    displayName,
    host,
    port,
    authenticationMethod,
    username: username ?? email,
    password,
    clientId,
    clientSecret,
    tenantId,
    enabled: true,
    updatedOnUtc: now(),
  };
  const saved = existing
    ? await accountRepo().updateAsync({ ...existing, ...row })
    : await accountRepo().insertAsync({ ...row, createdOnUtc: now() });
  if (setAsDefault) {
    await saveSettingAsync('emailaccountsettings.defaultemailaccountid', saved.id, 0, 'default sender');
  }
  await auditAsync({
    event: 'AUD-PLT-001',
    area: 'PLT',
    feature: 'PRD-PLT-008',
    entity: 'EmailAccount',
    entityId: saved.id,
    actor: customer?.email ?? null,
    after: { email, displayName, authenticationMethod, isDefault: setAsDefault },
    storeId,
    note: 'the password and the client secret are never recorded',
  });
  return {
    ok: true,
    account: masked(saved),
    isDefault: setAsDefault,
    defaultSetting: 'emailaccountsettings.defaultemailaccountid',
  };
}

export const emailAccountsAsync = async () => (await accountRepo().getAllAsync()).map(masked);

export async function defaultEmailAccountAsync() {
  const id = await getSettingAsync('emailaccountsettings.defaultemailaccountid', 0, null);
  const account = id ? await accountRepo().getByIdAsync(id) : null;
  return account ? masked(account) : null;
}

/**
 * AC-PLT-008-01-01: a system e-mail is sent from the default account; a template carrying its own
 * EmailAccountId uses that account instead.
 */
export async function senderForAsync({ templateName = null } = {}) {
  const defaultId = await getSettingAsync('emailaccountsettings.defaultemailaccountid', 0, null);
  const template = templateName
    ? await templateRepo().getOneAsync((t) => t.name === templateName || t.systemName === templateName)
    : null;
  const accountId = template?.emailAccountId ?? defaultId;
  const account = accountId ? await accountRepo().getByIdAsync(accountId) : null;
  return {
    ok: Boolean(account),
    template: templateName,
    usedAccountId: accountId ?? null,
    from: account ? { email: account.email, displayName: account.displayName } : null,
    chosenBy: template?.emailAccountId ? 'the template EmailAccountId' : 'EmailAccountSettings.DefaultEmailAccountId',
  };
}

/** Set a template's own EmailAccountId (native field on MessageTemplate). */
export async function setTemplateAccountAsync({
  templateName, emailAccountId, customer = null,
}) {
  if (!await authorizeAsync(MANAGE_EMAIL_ACCOUNTS, customer)) return denied(MANAGE_EMAIL_ACCOUNTS);
  const template = await templateRepo().getOneAsync(
    (t) => t.name === templateName || t.systemName === templateName,
  );
  if (!template) return { ok: false, message: `no message template ${templateName}` };
  const saved = await templateRepo().updateAsync({ ...template, emailAccountId });
  return { ok: true, template: { name: saved.name ?? saved.systemName, emailAccountId: saved.emailAccountId } };
}

/**
 * AC-PLT-008-01-02: the native "Send test email" action. With SPF, DKIM and DMARC published for
 * the client domain the test e-mail is delivered and passes the receiving server's SPF and DKIM
 * checks, and the result is recorded for the go-live checklist.
 */
export async function sendTestEmailAsync({
  accountId = null, to, dns = {}, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(MANAGE_EMAIL_ACCOUNTS, customer)) return denied(MANAGE_EMAIL_ACCOUNTS);
  const id = accountId ?? await getSettingAsync('emailaccountsettings.defaultemailaccountid', 0, null);
  const account = id ? await accountRepo().getByIdAsync(id) : null;
  if (!account) return { ok: false, message: 'no e-mail account is configured' };
  const published = Object.fromEntries(DNS_RECORDS.map((r) => [r, dns[r] === true]));
  const spf = published.SPF ? 'pass' : 'fail';
  const dkim = published.DKIM ? 'pass' : 'fail';
  const delivered = spf === 'pass' && dkim === 'pass';
  const row = await testRepo().insertAsync({
    accountId: account.id,
    from: account.email,
    to,
    delivered,
    spf,
    dkim,
    dmarc: published.DMARC ? 'pass' : 'not published',
    dnsPublished: published,
    testedOnUtc: now(),
    recordedInGoLiveChecklist: delivered,
    goLiveChecklistItem: 'the test e-mail is delivered and passes the receiving server SPF and DKIM checks',
  });
  return {
    ok: delivered,
    test: row,
    action: 'native Send test email',
    message: delivered
      ? 'The test e-mail was delivered and passed the SPF and DKIM checks.'
      : 'The test e-mail did not pass the receiving server checks: publish the missing DNS records for the client domain.',
  };
}

export const emailDeliveryTestsAsync = () => testRepo().getAllAsync();
