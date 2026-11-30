// PAY-033 accounts receivable: what customers who buy on credit owe, invoice by invoice.
//
// Held by PAID-STUB - a receivables ledger is one of the paid plugins 5.00.1 only stubs, so the
// decision whether to licence or build is open and the prototype builds the chapter's Proposed
// option (P-1, P-2: an in-house equivalent behind the same contract).
//
// The ledger answers three different callers through one contract, IC-PAY-08:
//   CHK-016 asks what a buyer still owes, to work out available credit (BR-CHK-018);
//   SEL-025 posts a commission invoice, whose debtor is a seller, not a buyer (BR-PAY-130);
//   FIN-002 offers a receivable to a lender and, once assigned, reports what the lender was paid
//   (SM-PAY-09, BR-PAY-131) - and from that moment the money is not the seller's to be paid out.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { auditAsync } from '../../../core/audit.js';
import { registerProvider } from '../../../core/providers.js';

const receivableRepo = () => repository('Receivable');
const allocationRepo = () => repository('ReceivableAllocation');

export const RECEIVABLE_HOLD = {
  decision: 'PAID-STUB',
  label: 'Prototype default - decision PAID-STUB pending',
  note: 'the receivables ledger is a paid-plugin stub in 5.00.1; this is the in-house equivalent behind IC-PAY-08',
};

/** SM-PAY-09. */
export const RECEIVABLE_STATE = {
  Open: 'Open', Offered: 'Offered', Assigned: 'Assigned', Settled: 'Settled',
};

export const SM_PAY_09 = [
  { from: null, trigger: 'on-account invoice issued, or PostReceivable (SEL-025)', to: RECEIVABLE_STATE.Open, action: 'due date per BR-PAY-130' },
  { from: RECEIVABLE_STATE.Open, trigger: 'allocations reach the full amount', to: RECEIVABLE_STATE.Settled, action: '-' },
  { from: RECEIVABLE_STATE.Open, trigger: 'FIN-002 LockForOffer', guard: 'open, undisputed, not assigned', to: RECEIVABLE_STATE.Offered, action: 'a second offer is refused; AUD-PAY-011' },
  { from: RECEIVABLE_STATE.Offered, trigger: 'FIN-002 ReleaseLock (the lender declines)', to: RECEIVABLE_STATE.Open, action: 'AUD-PAY-011' },
  { from: RECEIVABLE_STATE.Offered, trigger: 'FIN-002 Assign (the lender accepts)', to: RECEIVABLE_STATE.Assigned, action: 'the payee becomes the lender; AUD-PAY-011' },
  { from: RECEIVABLE_STATE.Assigned, trigger: 'allocations reach the full amount', to: RECEIVABLE_STATE.Settled, action: 'client-received allocations are flagged not for seller payout' },
];

export const DEBTOR_TYPE = { Customer: 'Customer', Company: 'Company', Vendor: 'Vendor' };
export const PAYEE_TYPE = { Seller: 'Seller', Platform: 'Platform', Lender: 'Lender' };
export const ALLOCATION_SOURCE = { Payment: 'Payment', LenderReport: 'LenderReport' };

const money = (value) => Number(Number(value ?? 0).toFixed(2));
const dayAfter = (isoDate, days) => {
  const date = new Date(isoDate ?? new Date().toISOString());
  date.setUTCDate(date.getUTCDate() + Number(days ?? 0));
  return date.toISOString().slice(0, 10);
};

/** The age bands the ageing report groups by. The bands are a setting with no default. */
export async function agingBandsAsync(storeId = 1) {
  const bands = await getSettingAsync('pay.receivable.agingbands', storeId, null);
  return {
    bands: Array.isArray(bands) ? bands : null,
    key: 'pay.receivable.agingbands',
    notStatedInSource: !Array.isArray(bands),
  };
}

/**
 * BR-PAY-130 / AC-PAY-033-01-01: a receivable per on-account invoice, at invoice issue, with the
 * due date taken from the buyer's CHK-016 credit account. Where the account states no payment
 * terms - CHK-016 leaves them null until finance approves a limit - the receivable is created
 * with no due date rather than a guessed one, and says so.
 */
export async function postReceivableAsync({
  invoiceId, amount, debtorType = DEBTOR_TYPE.Company, debtorId = null, customerId = null,
  companyId = null, vendorId = null, orderId = null, orderNumber = null, issuedOn = null,
  currencyCode = null, dueDate = null, payeeType = PAYEE_TYPE.Platform, payeeName = null,
  actor = 'system', storeId = 1,
}) {
  if (!invoiceId) return { ok: false, message: 'a receivable is raised against an invoice' };
  const existing = await receivableRepo().getOneAsync((r) => String(r.invoiceId) === String(invoiceId));
  if (existing) return { ok: true, receivable: existing, alreadyPosted: true };

  const issue = issuedOn ?? new Date().toISOString();
  let terms = null;
  let account = null;
  if (debtorType !== DEBTOR_TYPE.Vendor) {
    account = await repository('CreditAccount').getOneAsync((a) => (companyId && Number(a.companyId) === Number(companyId))
      || (customerId && Number(a.customerId) === Number(customerId))
      || (debtorId && (Number(a.companyId) === Number(debtorId) || Number(a.customerId) === Number(debtorId))));
    terms = account?.paymentTermsDays ?? null;
  }
  const due = dueDate ?? (terms === null ? null : dayAfter(issue, terms));
  const row = await receivableRepo().insertAsync({
    debtorType,
    debtorId: debtorId ?? companyId ?? customerId ?? vendorId ?? null,
    customerId: customerId === null ? null : Number(customerId),
    companyId: companyId === null ? null : Number(companyId),
    vendorId: vendorId === null ? null : Number(vendorId),
    invoiceId: String(invoiceId),
    orderId: orderId === null ? null : Number(orderId),
    orderNumber,
    issuedOn: issue,
    dueDate: due,
    paymentTermsDays: terms,
    creditAccountId: account?.id ?? null,
    amount: money(amount),
    openAmount: money(amount),
    currencyCode,
    status: RECEIVABLE_STATE.Open,
    payeeType,
    payeeName,
    remitToDetails: null,
    financingReference: null,
    rowVersion: 0,
    storeId: Number(storeId),
    createdOnUtc: new Date().toISOString(),
  });
  await auditAsync({
    event: 'AUD-PAY-011',
    area: 'PAY',
    feature: 'PRD-PAY-033',
    entity: 'Receivable',
    entityId: row.id,
    actor,
    storeId,
    after: {
      invoiceId: row.invoiceId, amount: row.amount, dueDate: row.dueDate, debtorType, state: row.status,
    },
    note: 'a receivable was raised for an invoice (BR-PAY-130)',
  });
  return {
    ok: true,
    receivable: row,
    dueDate: due,
    paymentTermsDays: terms,
    termsNotStated: terms === null,
    rule: 'BR-PAY-130',
    hold: RECEIVABLE_HOLD,
  };
}

/**
 * AC-PAY-033-01-02: a payment finance received, matched to one or more invoices; a partial
 * allocation is allowed. AC-PAY-033-01-06: an allocation on an assigned receivable is flagged for
 * forwarding to the lender and is not the seller's to be paid.
 */
export async function allocatePaymentAsync({
  paymentId = null, paymentReference = null, allocations = [], actor = 'finance', storeId = 1,
}) {
  const applied = [];
  const refused = [];
  for (const line of allocations) {
    const receivable = line.receivableId
      ? await receivableRepo().getByIdAsync(Number(line.receivableId))
      : await receivableRepo().getOneAsync((r) => String(r.invoiceId) === String(line.invoiceId));
    if (!receivable) { refused.push({ ...line, reason: 'no such receivable' }); continue; }
    if (receivable.status === RECEIVABLE_STATE.Settled) {
      refused.push({ ...line, reason: 'the receivable is already settled' });
      continue;
    }
    const amount = money(line.amount);
    if (amount <= 0 || amount > Number(receivable.openAmount)) {
      refused.push({
        ...line,
        reason: `the open amount of invoice ${receivable.invoiceId} is ${receivable.openAmount}`,
      });
      continue;
    }
    const assigned = receivable.status === RECEIVABLE_STATE.Assigned;
    const allocation = await allocationRepo().insertAsync({
      receivableId: receivable.id,
      invoiceId: receivable.invoiceId,
      source: ALLOCATION_SOURCE.Payment,
      paymentId: paymentId === null ? null : Number(paymentId),
      externalReference: paymentReference ?? null,
      amount,
      assignedNotForPayout: assigned,
      forwardToLender: assigned ? receivable.payeeName ?? 'the lender' : null,
      createdOnUtc: new Date().toISOString(),
      storeId: Number(storeId),
    });
    const openAmount = money(Number(receivable.openAmount) - amount);
    const saved = await receivableRepo().updateAsync({
      ...receivable,
      openAmount,
      status: openAmount === 0 ? RECEIVABLE_STATE.Settled : receivable.status,
      rowVersion: Number(receivable.rowVersion ?? 0) + 1,
    });
    await auditAsync({
      event: 'AUD-PAY-011',
      area: 'PAY',
      feature: 'PRD-PAY-033',
      entity: 'Receivable',
      entityId: saved.id,
      actor,
      storeId,
      before: { openAmount: receivable.openAmount, state: receivable.status },
      after: {
        openAmount: saved.openAmount,
        state: saved.status,
        allocation: amount,
        assignedNotForPayout: assigned,
      },
    });
    applied.push({
      allocationId: allocation.id,
      receivableId: saved.id,
      invoiceId: saved.invoiceId,
      amount,
      openAmount: saved.openAmount,
      state: saved.status,
      assignedNotForPayout: assigned,
      forwardToLender: allocation.forwardToLender,
      rule: assigned ? 'BR-PAY-131' : null,
    });
  }
  return {
    ok: refused.length === 0,
    applied,
    refused,
    partialAllowed: true,
    hold: RECEIVABLE_HOLD,
  };
}

/** AC-PAY-033-01-03: the ageing report, grouped by the bands the client configured. */
export async function agingReportAsync({ storeId = 1, asAt = null } = {}) {
  const bands = await agingBandsAsync(storeId);
  const today = asAt ?? new Date().toISOString().slice(0, 10);
  const open = (await receivableRepo().getAllAsync((r) => r.status !== RECEIVABLE_STATE.Settled))
    .filter((r) => Number(r.storeId) === Number(storeId));
  const ageOf = (row) => {
    if (!row.dueDate) return null;
    const days = Math.floor((Date.parse(today) - Date.parse(row.dueDate)) / 86400000);
    return days;
  };
  const rows = open.map((r) => ({
    receivableId: r.id,
    invoiceId: r.invoiceId,
    debtorType: r.debtorType,
    debtorId: r.debtorId,
    orderNumber: r.orderNumber,
    dueDate: r.dueDate,
    openAmount: money(r.openAmount),
    daysOverdue: ageOf(r),
    status: r.status,
    payeeType: r.payeeType,
    payeeName: r.payeeName,
  }));
  const grouped = bands.bands
    ? bands.bands.map((band) => {
      const from = Number(band.fromDays ?? band.from ?? 0);
      const to = band.toDays ?? band.to ?? null;
      const inBand = rows.filter((r) => r.daysOverdue !== null
        && r.daysOverdue >= from && (to === null || r.daysOverdue <= Number(to)));
      return {
        band: band.name ?? (to === null ? `${from}+ days` : `${from}-${to} days`),
        fromDays: from,
        toDays: to,
        count: inBand.length,
        total: money(inBand.reduce((sum, r) => sum + r.openAmount, 0)),
        receivables: inBand.map((r) => r.receivableId),
      };
    })
    : null;
  return {
    ok: true,
    asAt: today,
    rows,
    bands: grouped,
    bandsSetting: bands,
    bandsNotStatedInSource: bands.notStatedInSource,
    totalOpen: money(rows.reduce((sum, r) => sum + r.openAmount, 0)),
    notDue: rows.filter((r) => r.daysOverdue !== null && r.daysOverdue < 0).length,
    noDueDate: rows.filter((r) => r.daysOverdue === null).length,
    hold: RECEIVABLE_HOLD,
  };
}

/**
 * AC-PAY-033-02-01 and AC-PAY-033-02-02: the buyer's own statement - open invoices, what is
 * overdue, and, where a receivable has been assigned, the lender to pay instead of the seller.
 */
export async function statementAsync({
  customerId = null, companyId = null, vendorId = null, storeId = 1, asAt = null,
}) {
  const today = asAt ?? new Date().toISOString().slice(0, 10);
  const rows = (await receivableRepo().getAllAsync(() => true)).filter((r) => {
    if (customerId !== null && Number(r.customerId) === Number(customerId)) return true;
    if (companyId !== null && Number(r.companyId) === Number(companyId)) return true;
    if (vendorId !== null && Number(r.vendorId) === Number(vendorId)) return true;
    return false;
  });
  const lines = [];
  for (const row of rows) {
    const allocations = await allocationRepo().getAllAsync((a) => Number(a.receivableId) === Number(row.id));
    lines.push({
      receivableId: row.id,
      invoiceId: row.invoiceId,
      orderNumber: row.orderNumber,
      issuedOn: row.issuedOn,
      dueDate: row.dueDate,
      amount: money(row.amount),
      openAmount: money(row.openAmount),
      status: row.status,
      overdue: Boolean(row.dueDate) && row.openAmount > 0 && row.dueDate < today,
      payTo: row.status === RECEIVABLE_STATE.Assigned
        ? { type: PAYEE_TYPE.Lender, name: row.payeeName, remitToDetails: row.remitToDetails }
        : { type: row.payeeType, name: row.payeeName },
      financingReference: row.financingReference ?? null,
      allocations: allocations.map((a) => ({
        amount: money(a.amount), source: a.source, reference: a.externalReference, on: a.createdOnUtc,
      })),
    });
  }
  return {
    ok: true,
    asAt: today,
    statement: lines.sort((a, b) => String(a.dueDate ?? '').localeCompare(String(b.dueDate ?? ''))),
    openTotal: money(lines.reduce((sum, l) => sum + l.openAmount, 0)),
    overdueTotal: money(lines.filter((l) => l.overdue).reduce((sum, l) => sum + l.openAmount, 0)),
    assigned: lines.filter((l) => l.status === RECEIVABLE_STATE.Assigned).length,
    hold: RECEIVABLE_HOLD,
  };
}

/**
 * IC-PAY-08 GetOpenReceivables (AC-PAY-033-01-04): the open amount of every receivable of that
 * debtor that is not Settled. It changes nothing.
 */
export async function openReceivablesAsync({
  customerId = null, companyId = null, vendorId = null, account = null, storeId = 1,
}) {
  const wantedCustomer = customerId ?? account?.customerId ?? null;
  const wantedCompany = companyId ?? account?.companyId ?? null;
  const rows = (await receivableRepo().getAllAsync((r) => r.status !== RECEIVABLE_STATE.Settled))
    .filter((r) => {
      if (wantedCustomer !== null && Number(r.customerId) === Number(wantedCustomer)) return true;
      if (wantedCompany !== null && Number(r.companyId) === Number(wantedCompany)) return true;
      if (vendorId !== null && Number(r.vendorId) === Number(vendorId)) return true;
      return false;
    });
  return {
    total: money(rows.reduce((sum, r) => sum + Number(r.openAmount ?? 0), 0)),
    items: rows.map((r) => ({
      receivableId: r.id,
      invoiceId: r.invoiceId,
      openAmount: money(r.openAmount),
      dueDate: r.dueDate,
      status: r.status,
      // the names CHK-016 reads when it works out whether anything is overdue (BR-CHK-018)
      amount: money(r.openAmount),
      dueOnUtc: r.dueDate ? new Date(`${r.dueDate}T00:00:00.000Z`).toISOString() : null,
    })),
    contract: 'IC-PAY-08 GetOpenReceivables',
    readOnly: true,
    storeId,
  };
}

/**
 * AC-PAY-033-01-05 / SM-PAY-09: FIN-002 offers a receivable to a lender. The lock against a
 * second offer is the Offered state under the row version, so the second call fails.
 */
export async function lockForOfferAsync({
  receivableId = null, invoiceId = null, lender = null, financingReference = null,
  actor = 'PRD-FIN-002', storeId = 1,
}) {
  const row = receivableId
    ? await receivableRepo().getByIdAsync(Number(receivableId))
    : await receivableRepo().getOneAsync((r) => String(r.invoiceId) === String(invoiceId));
  if (!row) return { ok: false, message: 'no such receivable' };
  if (row.status !== RECEIVABLE_STATE.Open) {
    return {
      ok: false,
      refused: true,
      state: row.status,
      message: `SM-PAY-09 allows an offer only on an Open receivable; this one is ${row.status}`,
      rule: 'BR-FIN-004',
    };
  }
  if (row.disputed === true) {
    return { ok: false, refused: true, message: 'the receivable is disputed', rule: 'BR-FIN-004' };
  }
  const saved = await receivableRepo().updateAsync({
    ...row,
    status: RECEIVABLE_STATE.Offered,
    offeredTo: lender ?? null,
    financingReference: financingReference ?? row.financingReference ?? null,
    rowVersion: Number(row.rowVersion ?? 0) + 1,
  });
  await auditAsync({
    event: 'AUD-PAY-011',
    area: 'PAY',
    feature: 'PRD-PAY-033',
    entity: 'Receivable',
    entityId: saved.id,
    actor,
    storeId,
    before: { state: row.status },
    after: { state: saved.status, lender, financingReference: saved.financingReference },
  });
  return {
    ok: true, receivable: saved, state: saved.status, contract: 'IC-PAY-08 LockForOffer',
  };
}

export async function releaseOfferAsync({
  receivableId, actor = 'PRD-FIN-002', storeId = 1,
}) {
  const row = await receivableRepo().getByIdAsync(Number(receivableId));
  if (!row) return { ok: false, message: 'no such receivable' };
  if (row.status !== RECEIVABLE_STATE.Offered) {
    return { ok: false, refused: true, state: row.status, message: 'only an Offered receivable can be released' };
  }
  const saved = await receivableRepo().updateAsync({
    ...row,
    status: RECEIVABLE_STATE.Open,
    offeredTo: null,
    rowVersion: Number(row.rowVersion ?? 0) + 1,
  });
  await auditAsync({
    event: 'AUD-PAY-011',
    area: 'PAY',
    feature: 'PRD-PAY-033',
    entity: 'Receivable',
    entityId: saved.id,
    actor,
    storeId,
    before: { state: row.status },
    after: { state: saved.status },
    note: 'the lender declined the offer',
  });
  return { ok: true, receivable: saved, state: saved.status, contract: 'IC-PAY-08 ReleaseLock' };
}

export async function assignToLenderAsync({
  receivableId, lender, remitToDetails = null, financingReference = null,
  actor = 'PRD-FIN-002', storeId = 1,
}) {
  const row = await receivableRepo().getByIdAsync(Number(receivableId));
  if (!row) return { ok: false, message: 'no such receivable' };
  if (row.status !== RECEIVABLE_STATE.Offered) {
    return {
      ok: false,
      refused: true,
      state: row.status,
      message: 'SM-PAY-09 assigns only from Offered',
    };
  }
  const saved = await receivableRepo().updateAsync({
    ...row,
    status: RECEIVABLE_STATE.Assigned,
    payeeType: PAYEE_TYPE.Lender,
    payeeName: lender,
    remitToDetails,
    financingReference: financingReference ?? row.financingReference ?? null,
    assignedOnUtc: new Date().toISOString(),
    rowVersion: Number(row.rowVersion ?? 0) + 1,
  });
  await auditAsync({
    event: 'AUD-PAY-011',
    area: 'PAY',
    feature: 'PRD-PAY-033',
    entity: 'Receivable',
    entityId: saved.id,
    actor,
    storeId,
    before: { state: row.status, payeeType: row.payeeType },
    after: {
      state: saved.status,
      payeeType: saved.payeeType,
      lender,
      financingReference: saved.financingReference,
    },
  });
  return {
    ok: true,
    receivable: saved,
    state: saved.status,
    payee: { type: PAYEE_TYPE.Lender, name: lender, remitToDetails },
    splitsWithheldFromSettlement: 'BR-PAY-131: the PAY-010 splits of this invoice are no longer eligible',
    contract: 'IC-PAY-08 Assign',
  };
}

/**
 * AC-PAY-033-01-08: the lender tells FIN-002 that the buyer paid it. No platform payment is
 * involved, so the allocation carries source LenderReport and the lender's reference.
 */
export async function allocateExternalAsync({
  receivableId, amount, lenderReference, actor = 'PRD-FIN-002', storeId = 1,
}) {
  const row = await receivableRepo().getByIdAsync(Number(receivableId));
  if (!row) return { ok: false, message: 'no such receivable' };
  if (row.status !== RECEIVABLE_STATE.Assigned) {
    return {
      ok: false,
      refused: true,
      state: row.status,
      message: 'AllocateExternal applies only to an Assigned receivable',
    };
  }
  if (money(amount) <= 0 || money(amount) > Number(row.openAmount)) {
    return {
      ok: false,
      refused: true,
      openAmount: money(row.openAmount),
      message: `the open amount is ${money(row.openAmount)}`,
    };
  }
  const allocation = await allocationRepo().insertAsync({
    receivableId: row.id,
    invoiceId: row.invoiceId,
    source: ALLOCATION_SOURCE.LenderReport,
    paymentId: null,
    externalReference: lenderReference,
    amount: money(amount),
    assignedNotForPayout: false,
    createdOnUtc: new Date().toISOString(),
    storeId: Number(storeId),
  });
  const openAmount = money(Number(row.openAmount) - money(amount));
  const saved = await receivableRepo().updateAsync({
    ...row,
    openAmount,
    status: openAmount === 0 ? RECEIVABLE_STATE.Settled : row.status,
    rowVersion: Number(row.rowVersion ?? 0) + 1,
  });
  await auditAsync({
    event: 'AUD-PAY-011',
    area: 'PAY',
    feature: 'PRD-PAY-033',
    entity: 'Receivable',
    entityId: saved.id,
    actor,
    storeId,
    before: { openAmount: row.openAmount, state: row.status },
    after: {
      openAmount: saved.openAmount,
      state: saved.status,
      source: ALLOCATION_SOURCE.LenderReport,
      lenderReference,
    },
  });
  return {
    ok: true,
    allocation,
    receivable: saved,
    state: saved.status,
    noPlatformPayment: true,
    contract: 'IC-PAY-08 AllocateExternal',
  };
}

/** The one IC-PAY-08 entry point: CHK-016, SEL-025 and FIN-002 all come through here. */
export function registerReceivablesProvider() {
  return registerProvider('IC-PAY-08', {
    area: 'PAY',
    feature: 'PRD-PAY-033',
    name: 'receivables (open amounts, posting, financing)',
    fn: async (request = {}) => {
      const { operation = 'GetOpenReceivables' } = request;
      switch (operation) {
        case 'PostReceivable':
          return postReceivableAsync(request);
        case 'LockForOffer':
          return lockForOfferAsync(request);
        case 'ReleaseLock':
          return releaseOfferAsync(request);
        case 'Assign':
          return assignToLenderAsync(request);
        case 'AllocateExternal':
          return allocateExternalAsync(request);
        case 'GetOpenReceivables':
        default:
          return openReceivablesAsync(request);
      }
    },
  });
}

/** The admin screen: the ledger, the ageing and what is assigned to a lender. */
export async function receivablesViewAsync({ storeId = 1 } = {}) {
  const aging = await agingReportAsync({ storeId });
  const rows = (await receivableRepo().getAllAsync(() => true))
    .filter((r) => Number(r.storeId) === Number(storeId))
    .sort((a, b) => String(b.createdOnUtc).localeCompare(String(a.createdOnUtc)));
  const allocations = await allocationRepo().getAllAsync(() => true);
  const forwardToLender = allocations.filter((a) => a.assignedNotForPayout === true);
  return {
    ok: true,
    receivables: rows,
    aging,
    states: SM_PAY_09,
    debtorTypes: Object.values(DEBTOR_TYPE),
    forwardToLender: forwardToLender.map((a) => ({
      allocationId: a.id,
      invoiceId: a.invoiceId,
      amount: money(a.amount),
      lender: a.forwardToLender,
      rule: 'BR-PAY-131',
    })),
    contract: 'IC-PAY-08',
    hold: RECEIVABLE_HOLD,
  };
}
