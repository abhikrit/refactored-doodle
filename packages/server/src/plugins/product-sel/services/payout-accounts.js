// SEL-005 payout accounts and their verification: where a seller is paid, proved to belong to
// them, and never changed by one person alone (SM-SEL-04).
//
// Held by WF-ENG, because the approval of a change is an ADM-006 item. Two rules carry the
// feature. BR-SEL-008: the account identifier is stored encrypted and shown masked to everyone
// but the people who approve changes, and it is never in a configuration pack. BR-SEL-007: a
// change takes effect only once someone other than the requester, and not linked to the seller,
// has approved it - and payouts keep going to the old details until that happens.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { providers } from '../../../core/providers.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { submitAsync } from '../../product-adm/services/approvals.js';
import { verificationCapabilitiesAsync, verifyIdentityAsync } from '../../product-iam/services/auth-events.js';
import { applicationForVendorAsync, APPLICATION_STATE } from './applications.js';
import { sendSelEventAsync } from './notifications.js';

const accountRepo = () => repository('SellerPayoutAccount');
const changeRepo = () => repository('PayoutAccountChange');

export const PAYOUT_HOLD = {
  decision: 'WF-ENG',
  label: 'Prototype default - decision WF-ENG pending',
  note: 'the approval of a change is an ADM-006 item on the prototype approval engine',
};

/** SM-SEL-04. */
export const ACCOUNT_STATE = {
  PendingVerification: 'PendingVerification',
  Verified: 'Verified',
  Failed: 'Failed',
  ChangePending: 'ChangePending',
  Inactive: 'Inactive',
};

export const SM_SEL_04 = [
  { from: null, trigger: 'the seller adds an account', guard: 'the seller is Approved', to: ACCOUNT_STATE.PendingVerification, action: 'the identifier is encrypted' },
  { from: ACCOUNT_STATE.PendingVerification, trigger: 'verification result', to: `${ACCOUNT_STATE.Verified} / ${ACCOUNT_STATE.Failed}`, action: 'the method and time are recorded' },
  { from: ACCOUNT_STATE.Verified, trigger: 'the seller requests a change', to: ACCOUNT_STATE.ChangePending, action: 'a change record; an ADM-006 item; the owner is told' },
  { from: ACCOUNT_STATE.ChangePending, trigger: 'approve', guard: 'the approver is not the requester (BR-SEL-007)', to: ACCOUNT_STATE.Verified, action: 'the new details are active; AUD-SEL-003' },
  { from: ACCOUNT_STATE.ChangePending, trigger: 'reject with a reason', to: ACCOUNT_STATE.Verified, action: 'the old details stay; AUD-SEL-003' },
  { from: `${ACCOUNT_STATE.Verified} / ${ACCOUNT_STATE.Failed}`, trigger: 'the seller removes the account', guard: 'not the default of an unreleased batch', to: ACCOUNT_STATE.Inactive, action: '-' },
];

export const ACCOUNT_TYPE = { MobileMoney: 'MobileMoney', Bank: 'Bank' };

/** The verification methods the PRD names, in the order they are tried. */
export const VERIFICATION_METHOD = {
  BankCheck: 'BankCheck',
  MobileMoneyKyc: 'MobileMoneyKyc',
  FinanceConfirmation: 'FinanceConfirmation',
};

const now = () => new Date().toISOString();

/* BR-SEL-008: a reversible stand-in for encryption at rest; the prototype stores no real account */
const encrypt = (value) => (value === null || value === undefined
  ? null
  : `enc:${Buffer.from(String(value), 'utf8').toString('base64')}`);
const decrypt = (value) => (String(value ?? '').startsWith('enc:')
  ? Buffer.from(String(value).slice(4), 'base64').toString('utf8')
  : value ?? null);

export const maskIdentifier = (value) => {
  const plain = decrypt(value);
  if (!plain) return null;
  const tail = String(plain).slice(-4);
  return `${'*'.repeat(Math.max(0, String(plain).length - 4))}${tail}`;
};

/** How each kind of account is verified for this client. Neither source states it. */
export async function verificationMethodAsync({ type, storeId = 1 }) {
  const map = await getSettingAsync('sel.payout.verificationmethod', storeId, null) ?? {};
  const stated = map[type] ?? null;
  const fallback = type === ACCOUNT_TYPE.Bank
    ? VERIFICATION_METHOD.BankCheck
    : VERIFICATION_METHOD.MobileMoneyKyc;
  return {
    method: stated ?? fallback,
    stated: stated !== null,
    key: 'sel.payout.verificationmethod',
    notStatedInSource: stated === null,
    nextMethod: VERIFICATION_METHOD.FinanceConfirmation,
  };
}

/** What a caller is allowed to see: the full identifier only for the people who approve changes. */
async function viewOfAsync(account, customer) {
  const maySeeFull = await authorizeAsync('Marketplace.Core.PayoutAccounts.Approve', customer);
  return {
    ...account,
    accountIdentifier: maySeeFull ? decrypt(account.accountIdentifier) : maskIdentifier(account.accountIdentifier),
    masked: !maySeeFull,
    rule: 'BR-SEL-008',
  };
}

/**
 * AC-SEL-005-01-01: the seller adds an account. Only an approved seller may, the identifier is
 * encrypted, and the account starts PendingVerification.
 */
export async function addAccountAsync({
  vendorId, type, provider = null, bank = null, branch = null, accountIdentifier, accountName,
  isDefault = false, actor = 'seller', storeId = 1,
}) {
  const application = await applicationForVendorAsync(vendorId);
  if (application?.status !== APPLICATION_STATE.Approved) {
    return {
      ok: false,
      refused: true,
      message: 'a payout account is added once the seller is approved (SM-SEL-04)',
      applicationStatus: application?.status ?? null,
    };
  }
  if (!Object.values(ACCOUNT_TYPE).includes(type)) {
    return { ok: false, message: 'an account is MobileMoney or Bank' };
  }
  if (!accountIdentifier || !accountName) {
    return { ok: false, message: 'an account needs its number and the name it is held in' };
  }
  if (type === ACCOUNT_TYPE.Bank && !bank) return { ok: false, message: 'a bank account needs its bank' };
  if (type === ACCOUNT_TYPE.MobileMoney && !provider) {
    return { ok: false, message: 'a mobile-money account needs its provider' };
  }

  const existing = await accountRepo().getAllAsync((a) => Number(a.vendorId) === Number(vendorId)
    && a.status !== ACCOUNT_STATE.Inactive);
  const row = await accountRepo().insertAsync({
    vendorId: Number(vendorId),
    type,
    provider,
    bank,
    branch,
    accountIdentifier: encrypt(accountIdentifier),
    accountName,
    isDefault: isDefault === true || existing.length === 0,
    status: ACCOUNT_STATE.PendingVerification,
    verifiedBy: null,
    method: null,
    verificationReference: null,
    storeId: Number(storeId),
    createdOnUtc: now(),
  });
  // only one account is the default at a time (AC-SEL-005-01-02)
  if (row.isDefault) {
    for (const other of existing) {
      if (other.isDefault) await accountRepo().updateAsync({ ...other, isDefault: false });
    }
  }
  await auditAsync({
    event: 'AUD-SEL-003',
    area: 'SEL',
    feature: 'PRD-SEL-005',
    entity: 'SellerPayoutAccount',
    entityId: row.id,
    actor,
    storeId,
    after: {
      type, provider, bank, accountIdentifier: maskIdentifier(row.accountIdentifier), accountName, status: row.status,
    },
    note: 'a payout account was added; the identifier is stored encrypted (BR-SEL-008)',
  });
  return {
    ok: true,
    account: { ...row, accountIdentifier: maskIdentifier(row.accountIdentifier) },
    stored: 'encrypted',
    shownMasked: true,
    exportedInPacks: false,
    rule: 'BR-SEL-008',
    hold: PAYOUT_HOLD,
  };
}

/** AC-SEL-005-01-02: the default account is the one settlements are paid to. */
export async function setDefaultAsync({
  accountId, actor = 'seller', storeId = 1,
}) {
  const account = await accountRepo().getByIdAsync(Number(accountId));
  if (!account) return { ok: false, message: 'no such account' };
  if (account.status !== ACCOUNT_STATE.Verified) {
    return {
      ok: false,
      refused: true,
      message: `only a verified account can be the default; this one is ${account.status}`,
    };
  }
  const siblings = await accountRepo().getAllAsync((a) => Number(a.vendorId) === Number(account.vendorId));
  for (const other of siblings) {
    if (Number(other.id) === Number(account.id)) continue;
    if (other.isDefault) await accountRepo().updateAsync({ ...other, isDefault: false });
  }
  const saved = await accountRepo().updateAsync({ ...account, isDefault: true });
  await auditAsync({
    event: 'AUD-SEL-003',
    area: 'SEL',
    feature: 'PRD-SEL-005',
    entity: 'SellerPayoutAccount',
    entityId: saved.id,
    actor,
    storeId,
    before: { isDefault: account.isDefault === true },
    after: { isDefault: true },
  });
  return {
    ok: true,
    account: { ...saved, accountIdentifier: maskIdentifier(saved.accountIdentifier) },
    settlementsPaidHere: true,
    onlyOneDefault: true,
  };
}

/**
 * AC-SEL-005-02-01 and 02-02: the verification itself. A bank account is checked with the bank
 * (IC-INT-04 VerifyAccount); a mobile-money account against the registered name where the
 * provider supports it (IC-IAM-02); otherwise finance confirms it with evidence. A bank that
 * cannot answer leaves the account PendingVerification for the next method - INT changes no state.
 */
export async function verifyPayoutAccountAsync({
  accountId, method = null, evidenceReference = null, actor = 'finance', storeId = 1, adapter = null,
}) {
  const account = await accountRepo().getByIdAsync(Number(accountId));
  if (!account) return { ok: false, message: 'no such account' };
  if (![ACCOUNT_STATE.PendingVerification, ACCOUNT_STATE.Failed].includes(account.status)) {
    return {
      ok: false,
      refused: true,
      message: `SM-SEL-04 verifies a pending account; this one is ${account.status}`,
    };
  }
  const configured = await verificationMethodAsync({ type: account.type, storeId });
  const chosen = method ?? configured.method;
  const identifier = decrypt(account.accountIdentifier);

  if (chosen === VERIFICATION_METHOD.BankCheck) {
    const verifier = providers('IC-INT-04')[0] ?? null;
    if (!verifier) {
      return {
        ok: true,
        account: { ...account, accountIdentifier: maskIdentifier(account.accountIdentifier) },
        status: account.status,
        method: chosen,
        result: 'NotSupported',
        stillPending: true,
        nextMethod: configured.nextMethod,
        note: 'no bank adapter answers IC-INT-04 in this wave, so the next method applies: finance confirmation with evidence',
      };
    }
    const answer = await verifier.fn({
      bank: account.bank,
      accountNumber: identifier,
      accountName: account.accountName,
      holderName: account.accountName,
    });
    const result = answer?.result ?? answer?.match ?? 'Unavailable';
    if (result === 'Match') {
      return finishVerificationAsync({
        account, to: ACCOUNT_STATE.Verified, method: chosen, reference: answer?.reference ?? null, actor, storeId,
      });
    }
    if (result === 'Mismatch') {
      return finishVerificationAsync({
        account,
        to: ACCOUNT_STATE.Failed,
        method: chosen,
        reference: answer?.reference ?? null,
        reason: answer?.reason ?? 'the bank says the name does not match the account',
        actor,
        storeId,
      });
    }
    return {
      ok: true,
      account: { ...account, accountIdentifier: maskIdentifier(account.accountIdentifier) },
      status: account.status,
      method: chosen,
      result,
      stillPending: true,
      nextMethod: configured.nextMethod,
      intChangedNoState: true,
    };
  }

  if (chosen === VERIFICATION_METHOD.MobileMoneyKyc) {
    const vendor = await repository('Vendor').getByIdAsync(Number(account.vendorId));
    const capabilities = await verificationCapabilitiesAsync({
      country: vendor?.country ?? null, identityType: 'mobile-number', storeId,
    });
    if (!capabilities.supported) {
      return {
        ok: true,
        account: { ...account, accountIdentifier: maskIdentifier(account.accountIdentifier) },
        status: account.status,
        method: chosen,
        result: 'NotAvailable',
        stillPending: true,
        nextMethod: configured.nextMethod,
      };
    }
    const answer = await verifyIdentityAsync({
      subjectType: 'Vendor',
      subjectId: Number(account.vendorId),
      country: vendor?.country ?? null,
      identityType: 'mobile-number',
      identifier,
      name: account.accountName,
      requestedBy: 'SEL',
      adapter,
      storeId,
    });
    const verified = (answer.adapterResult ?? answer.result) === 'Verified';
    return finishVerificationAsync({
      account,
      to: verified ? ACCOUNT_STATE.Verified : ACCOUNT_STATE.Failed,
      method: chosen,
      reference: answer.reference ?? null,
      reason: verified ? null : 'the registered name does not match the account name',
      actor,
      storeId,
    });
  }

  // finance confirmation: the evidence is what makes it a verification
  if (!evidenceReference) {
    return {
      ok: false,
      evidenceRequired: true,
      message: 'a finance confirmation records what it was evidenced by',
    };
  }
  return finishVerificationAsync({
    account,
    to: ACCOUNT_STATE.Verified,
    method: VERIFICATION_METHOD.FinanceConfirmation,
    reference: evidenceReference,
    actor,
    storeId,
  });
}

async function finishVerificationAsync({
  account, to, method, reference = null, reason = null, actor = 'finance', storeId = 1,
}) {
  const saved = await accountRepo().updateAsync({
    ...account,
    status: to,
    method,
    verificationReference: reference,
    verifiedBy: to === ACCOUNT_STATE.Verified ? actor : null,
    verifiedOnUtc: to === ACCOUNT_STATE.Verified ? now() : null,
    failureReason: to === ACCOUNT_STATE.Failed ? reason : null,
  });
  await auditAsync({
    event: 'AUD-SEL-003',
    area: 'SEL',
    feature: 'PRD-SEL-005',
    entity: 'SellerPayoutAccount',
    entityId: saved.id,
    actor,
    actorRole: 'Finance',
    reason,
    storeId,
    before: { status: account.status },
    after: {
      status: to, method, reference, accountIdentifier: maskIdentifier(saved.accountIdentifier),
    },
  });
  return {
    ok: true,
    account: { ...saved, accountIdentifier: maskIdentifier(saved.accountIdentifier) },
    status: to,
    method,
    reference,
    reason,
    recordedAt: saved.verifiedOnUtc ?? now(),
  };
}

/**
 * AC-SEL-005-03-01: the seller asks to change the details. The account becomes ChangePending, an
 * ADM-006 item is raised (IC-ADM-03 Submit) and payouts keep going to the current details.
 */
export async function requestChangeAsync({
  accountId, newDetails = {}, requestedBy = 'seller', storeId = 1, gateways = null,
}) {
  const account = await accountRepo().getByIdAsync(Number(accountId));
  if (!account) return { ok: false, message: 'no such account' };
  if (account.status !== ACCOUNT_STATE.Verified) {
    return {
      ok: false,
      refused: true,
      message: `SM-SEL-04 changes a Verified account; this one is ${account.status}`,
    };
  }
  const change = await changeRepo().insertAsync({
    accountId: account.id,
    vendorId: account.vendorId,
    sellerId: account.vendorId,
    oldAccount: {
      type: account.type,
      provider: account.provider,
      bank: account.bank,
      branch: account.branch,
      accountIdentifier: account.accountIdentifier,
      accountName: account.accountName,
    },
    newAccount: {
      ...newDetails,
      accountIdentifier: newDetails.accountIdentifier
        ? encrypt(newDetails.accountIdentifier)
        : account.accountIdentifier,
    },
    status: 'PendingApproval',
    requestedBy,
    requestedOnUtc: now(),
    storeId: Number(storeId),
  });
  const saved = await accountRepo().updateAsync({ ...account, status: ACCOUNT_STATE.ChangePending });
  const item = await submitAsync({
    objectType: 'PayoutAccountChange',
    objectId: change.id,
    requesterEmail: requestedBy,
    summary: `Payout account change for seller ${account.vendorId}`,
    chainCode: 'payout-account-change',
  });
  await changeRepo().updateAsync({ ...change, approvalItemId: item.item?.id ?? null });
  const owners = await repository('Customer')
    .getAllAsync((c) => Number(c.vendorId) === Number(account.vendorId));
  const told = await sendSelEventAsync({
    code: 'Sel.PayoutAccountChangePending.SellerNotification',
    to: owners[0]?.email ?? null,
    tokens: { seller: String(account.vendorId) },
    storeId,
    gateways,
  });
  await auditAsync({
    event: 'AUD-SEL-003',
    area: 'SEL',
    feature: 'PRD-SEL-005',
    entity: 'PayoutAccountChange',
    entityId: change.id,
    actor: requestedBy,
    storeId,
    before: { accountIdentifier: maskIdentifier(account.accountIdentifier), accountName: account.accountName },
    after: {
      accountIdentifier: maskIdentifier(change.newAccount.accountIdentifier),
      accountName: change.newAccount.accountName ?? account.accountName,
      approvalItemId: item.item?.id ?? null,
    },
  });
  return {
    ok: true,
    change,
    account: { ...saved, accountIdentifier: maskIdentifier(saved.accountIdentifier) },
    approvalItemId: item.item?.id ?? null,
    payoutsContinueToCurrentDetails: true,
    ownerTold: told?.ok !== false,
    contract: 'IC-ADM-03 Submit',
    hold: PAYOUT_HOLD,
  };
}

/**
 * AC-SEL-005-03-02 and 03-03: the OnApproved effect. A requester approving their own change is
 * refused with Sel.SelfApprovalNotAllowed, the change stays ChangePending and SEL returns a module
 * error (BR-SEL-007).
 */
export async function applyChangeAsync({
  changeId, approver = null, storeId = 1, gateways = null, itemId = null,
}) {
  const change = await changeRepo().getByIdAsync(Number(changeId));
  if (!change) return { ok: false, applied: false, moduleError: 'no such change' };
  if (change.status !== 'PendingApproval') {
    return { ok: false, applied: false, moduleError: `the change is ${change.status}` };
  }
  if (approver && String(approver).toLowerCase() === String(change.requestedBy ?? '').toLowerCase()) {
    return {
      ok: false,
      applied: false,
      moduleError: 'Sel.SelfApprovalNotAllowed: the person who requested the change may not approve it',
      messageKey: 'Sel.SelfApprovalNotAllowed',
      message: resource('Sel.SelfApprovalNotAllowed'),
      changeStaysPending: true,
      rule: 'BR-SEL-007',
    };
  }
  const user = approver ? await repository('Customer').getOneAsync((c) => c.email === approver) : null;
  if (user && Number(user.vendorId) === Number(change.vendorId)) {
    return {
      ok: false,
      applied: false,
      moduleError: 'Sel.SelfApprovalNotAllowed: a user linked to the seller may not approve its payout change',
      messageKey: 'Sel.SelfApprovalNotAllowed',
      message: resource('Sel.SelfApprovalNotAllowed'),
      changeStaysPending: true,
      rule: 'BR-SEL-007',
    };
  }
  const account = await accountRepo().getByIdAsync(Number(change.accountId ?? 0));
  const saved = account
    ? await accountRepo().updateAsync({
      ...account,
      ...Object.fromEntries(Object.entries(change.newAccount ?? {}).filter(([, v]) => v !== undefined)),
      status: ACCOUNT_STATE.Verified,
      verifiedBy: approver,
      verifiedOnUtc: now(),
    })
    : null;
  const appliedChange = await changeRepo().updateAsync({
    ...change, status: 'Applied', approvedBy: approver, appliedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-SEL-003',
    area: 'SEL',
    feature: 'PRD-SEL-005',
    entity: 'PayoutAccountChange',
    entityId: appliedChange.id,
    actor: approver ?? 'finance',
    actorRole: 'Finance',
    storeId,
    before: {
      accountIdentifier: maskIdentifier(change.oldAccount?.accountIdentifier),
      accountName: change.oldAccount?.accountName ?? null,
    },
    after: {
      accountIdentifier: maskIdentifier(saved?.accountIdentifier),
      accountName: saved?.accountName ?? null,
      approvalItemId: itemId ?? change.approvalItemId ?? null,
      approvedBy: approver,
    },
  });
  const owners = await repository('Customer')
    .getAllAsync((c) => Number(c.vendorId) === Number(change.vendorId));
  await sendSelEventAsync({
    code: 'Sel.Core.PayoutAccountChangeDecided',
    to: owners[0]?.email ?? null,
    tokens: { decision: 'approved' },
    storeId,
    gateways,
  });
  return {
    ok: true,
    applied: true,
    change: appliedChange,
    account: saved ? { ...saved, accountIdentifier: maskIdentifier(saved.accountIdentifier) } : null,
    newDetailsActive: true,
    approvalItemId: itemId ?? change.approvalItemId ?? null,
  };
}

/** AC-SEL-005-03-04: the OnRejected effect. The old details stay and the account is Verified again. */
export async function rejectChangeAsync({
  changeId, reason = null, approver = null, storeId = 1, gateways = null,
}) {
  const change = await changeRepo().getByIdAsync(Number(changeId));
  if (!change) return { ok: false, applied: false };
  const account = await accountRepo().getByIdAsync(Number(change.accountId ?? 0));
  const saved = account
    ? await accountRepo().updateAsync({ ...account, status: ACCOUNT_STATE.Verified })
    : null;
  const rejected = await changeRepo().updateAsync({
    ...change, status: 'Rejected', rejectedBy: approver, reason, rejectedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-SEL-003',
    area: 'SEL',
    feature: 'PRD-SEL-005',
    entity: 'PayoutAccountChange',
    entityId: rejected.id,
    actor: approver ?? 'finance',
    actorRole: 'Finance',
    reason,
    storeId,
    before: { status: change.status },
    after: { status: 'Rejected', oldDetailsKept: true },
  });
  const owners = await repository('Customer')
    .getAllAsync((c) => Number(c.vendorId) === Number(change.vendorId));
  await sendSelEventAsync({
    code: 'Sel.Core.PayoutAccountChangeDecided',
    to: owners[0]?.email ?? null,
    tokens: { decision: 'rejected', reason },
    storeId,
    gateways,
  });
  return {
    ok: true,
    applied: false,
    change: rejected,
    account: saved ? { ...saved, accountIdentifier: maskIdentifier(saved.accountIdentifier) } : null,
    oldDetailsStay: true,
    reasonShownToSeller: reason,
  };
}

/** SM-SEL-04: removing an account, unless a batch that has not been paid yet points at it. */
export async function removeAccountAsync({ accountId, actor = 'seller', storeId = 1 }) {
  const account = await accountRepo().getByIdAsync(Number(accountId));
  if (!account) return { ok: false, message: 'no such account' };
  const batches = await repository('SettlementBatch')
    .getAllAsync((b) => Number(b.vendorId) === Number(account.vendorId)
      && !['Paid', 'Failed'].includes(b.status))
    .catch(() => []);
  if (account.isDefault && batches.length) {
    return {
      ok: false,
      refused: true,
      message: 'this account is the default of a settlement that has not been paid yet',
      batches: batches.length,
    };
  }
  const saved = await accountRepo().updateAsync({
    ...account, status: ACCOUNT_STATE.Inactive, isDefault: false, removedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-SEL-003',
    area: 'SEL',
    feature: 'PRD-SEL-005',
    entity: 'SellerPayoutAccount',
    entityId: saved.id,
    actor,
    storeId,
    before: { status: account.status, isDefault: account.isDefault === true },
    after: { status: ACCOUNT_STATE.Inactive },
  });
  return { ok: true, account: { ...saved, accountIdentifier: maskIdentifier(saved.accountIdentifier) } };
}

/** The accounts of a seller, each masked unless the viewer approves changes (BR-SEL-008). */
export async function accountsAsync({ vendorId, customer = null, storeId = 1 }) {
  const rows = await accountRepo().getAllAsync((a) => Number(a.vendorId) === Number(vendorId)
    && (storeId === null || Number(a.storeId) === Number(storeId)));
  return Promise.all(rows.map((a) => viewOfAsync(a, customer)));
}

/** The seller's own page, and the finance screen for the changes waiting for approval. */
export async function payoutAccountsViewAsync({
  vendorId = null, customer = null, storeId = 1,
}) {
  const accounts = vendorId === null
    ? []
    : await accountsAsync({ vendorId, customer, storeId });
  const vendors = await repository('Vendor').getAllAsync(() => true);
  const changes = (await changeRepo().getAllAsync(() => true))
    .filter((c) => (vendorId === null || Number(c.vendorId) === Number(vendorId)))
    .map((c) => ({
      ...c,
      vendorName: vendors.find((v) => Number(v.id) === Number(c.vendorId ?? c.sellerId))?.name ?? null,
      oldAccount: c.oldAccount
        ? { ...c.oldAccount, accountIdentifier: maskIdentifier(c.oldAccount.accountIdentifier) }
        : null,
      newAccount: c.newAccount
        ? { ...c.newAccount, accountIdentifier: maskIdentifier(c.newAccount.accountIdentifier) }
        : null,
    }));
  return {
    ok: true,
    accounts,
    changes,
    states: SM_SEL_04,
    accountTypes: Object.values(ACCOUNT_TYPE),
    methods: Object.values(VERIFICATION_METHOD),
    methodForBank: await verificationMethodAsync({ type: ACCOUNT_TYPE.Bank, storeId }),
    methodForMobileMoney: await verificationMethodAsync({ type: ACCOUNT_TYPE.MobileMoney, storeId }),
    identifiersMasked: true,
    exportedInPacks: false,
    rule: 'BR-SEL-008',
    hold: PAYOUT_HOLD,
  };
}
