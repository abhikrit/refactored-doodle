// PRD-SEL-025 commission invoicing to sellers.
//
// On hold: PH-INF, PO-REC-v8, PAY-DIRECT / LIC-01, E-INV, PAID-STUB, DOC-LIB. This is the PRD's
// Proposed option, labelled on every screen.
//
// BR-SEL-021: for orders paid by direct payment there is no split to take commission from
// (BR-PAY-150), so commission and fees accrue per line at the rule versions in force when the
// order was placed and are invoiced per seller per period. The invoice is a receivable in PAY-033
// (IC-SEL-03 PostReceivable) and a fiscal document through PAY-025 where e-invoicing applies.

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { getSettingAsync } from '../../../core/settings.js';
import { postReceivableAsync, DEBTOR_TYPE } from '../../product-pay/services/receivables.js';
import { submitFiscalAsync } from '../../product-pay/services/fiscal.js';
import { directPaymentOrderAsync } from '../../product-pay/services/direct-payment.js';
import { rulesForLineAsync } from './commissions.js';
import { requestPauseAsync, PAUSE_REASON } from './documents.js';
import { sendSelEventAsync } from './notifications.js';

const now = () => new Date().toISOString();
const money = (value) => Math.round(Number(value ?? 0) * 100) / 100;
const accrualRepo = () => repository('CommissionAccrual');
const invoiceRepo = () => repository('CommissionInvoice');

export const INVOICE_STATE = {
  Issued: 'Issued',
  FiscalAccepted: 'FiscalAccepted',
  Overdue: 'Overdue',
  PartlyPaid: 'PartlyPaid',
  Paid: 'Paid',
};

/** SM-SEL-11, as the chapter states it. */
export const SM_SEL_11 = [
  {
    from: null, trigger: 'invoicing period closes (task)', guard: 'accruals exist', to: INVOICE_STATE.Issued, action: 'receivable posted (PAY-033); fiscal submission queued where E-INV applies',
  },
  {
    from: INVOICE_STATE.Issued, trigger: 'authority accepts (PAY-025)', guard: 'E-INV applies', to: INVOICE_STATE.FiscalAccepted, action: 'fiscal number stored',
  },
  {
    from: `${INVOICE_STATE.Issued} / ${INVOICE_STATE.FiscalAccepted}`,
    trigger: 'due date + grace passed unpaid (task)',
    to: INVOICE_STATE.Overdue,
    action: 'seller notified; pause reason CommissionOverdue if the setting is on',
  },
  {
    from: `${INVOICE_STATE.Issued} / ${INVOICE_STATE.FiscalAccepted} / ${INVOICE_STATE.Overdue} / ${INVOICE_STATE.PartlyPaid}`,
    trigger: 'payment allocated (PAY-033)',
    to: `${INVOICE_STATE.PartlyPaid} / ${INVOICE_STATE.Paid}`,
    action: 'CommissionOverdue cleared when nothing is overdue',
  },
];

export const INVOICE_HOLD = {
  decision: 'PAY-DIRECT / E-INV',
  label: 'Prototype default - decisions PAY-DIRECT and E-INV pending',
  note: 'the direct-payment model and where e-invoicing applies are not confirmed; this is the option the PRD proposes',
};

/** The client values this feature needs. None has a value of its own in the source. */
export async function invoicingSettingsAsync(storeId = 1) {
  const period = await getSettingAsync('sel.commissioninvoice.period', storeId);
  const dueDays = await getSettingAsync('sel.commissioninvoice.duedays', storeId);
  const graceDays = await getSettingAsync('sel.commissioninvoice.gracedays', storeId);
  const pauseOnOverdue = await getSettingAsync('sel.commissioninvoice.pauseonoverdue', storeId);
  return {
    period: period ?? null,
    dueDays: dueDays ?? null,
    graceDays: graceDays ?? null,
    pauseOnOverdue: pauseOnOverdue ?? null,
    notStatedInSource: ['sel.commissioninvoice.period', 'sel.commissioninvoice.duedays',
      'sel.commissioninvoice.gracedays', 'sel.commissioninvoice.pauseonoverdue']
      .filter((key, index) => [period, dueDays, graceDays, pauseOnOverdue][index] === undefined
        || [period, dueDays, graceDays, pauseOnOverdue][index] === null),
  };
}

/* ============================================== the accruals ======================== */

// a consumer of OrderPaidEvent only puts the order on this queue; the accrual itself is written
// by the task below, because a nopCommerce consumer never does the money work
const accrualQueue = [];

export const enqueueAccrualAsync = async ({ orderId, storeId = 1 }) => {
  accrualQueue.push({ orderId: Number(orderId), storeId: Number(storeId), queuedOnUtc: now() });
  return { ok: true, queued: accrualQueue.length };
};

export const accrualQueueState = () => accrualQueue.map((job) => ({ ...job }));

/**
 * AC-SEL-025-01-01: a commission accrual per line, at the rule versions in force when the order
 * was placed. There is no PAY-010 split for a direct-paid order, and none is made here.
 */
export async function accrueForOrderAsync({ orderId, storeId = 1, actor = 'system' }) {
  const order = await repository('Order').getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  const direct = await directPaymentOrderAsync(order);
  if (direct.direct !== true) {
    return {
      ok: true,
      accrued: [],
      directPayment: false,
      note: 'the platform took this payment, so PAY-010 split it and there is nothing to invoice',
    };
  }
  const splits = await repository('PaymentSplit').getAllAsync((s) => Number(s.orderId) === Number(order.id));
  const items = await repository('OrderItem').getAllAsync((i) => Number(i.orderId) === Number(order.id));
  const accrued = [];
  const withoutRule = [];
  for (const item of items) {
    // eslint-disable-next-line no-await-in-loop
    const existing = await accrualRepo().getOneAsync((a) => Number(a.orderItemId) === Number(item.id));
    if (existing) { accrued.push(existing); continue; }
    // eslint-disable-next-line no-await-in-loop
    const rules = await rulesForLineAsync({
      orderId: order.id,
      orderItemId: item.id,
      productId: item.productId,
      vendorId: item.vendorId ?? order.vendorId ?? null,
      at: order.placedOnUtc,
      storeId,
    });
    if (rules.ok !== true) {
      withoutRule.push({ orderItemId: item.id, reason: rules.reason });
      continue;
    }
    const lineAmount = money(item.subtotal);
    const commission = money(lineAmount * Number(rules.rule.commissionRate ?? 0));
    const fees = money(rules.rule.logisticsFee ?? 0);
    const commissionTax = money(commission * Number(rules.rule.commissionTaxRate ?? 0));
    // eslint-disable-next-line no-await-in-loop
    const row = await accrualRepo().insertAsync({
      orderId: order.id,
      orderNumber: order.orderNumber,
      orderItemId: item.id,
      vendorId: item.vendorId ?? order.vendorId ?? null,
      lineAmount,
      commission,
      fees,
      commissionTax,
      reducedAmount: 0,
      ruleVersionIds: rules.ruleVersionIds,
      currencyCode: order.currency ?? null,
      invoiceId: null,
      placedOnUtc: order.placedOnUtc,
      storeId: Number(storeId),
      createdOnUtc: now(),
    });
    accrued.push(row);
  }
  if (accrued.length > 0) {
    await auditAsync({
      event: 'AUD-SEL-005',
      area: 'SEL',
      feature: 'PRD-SEL-025',
      entity: 'CommissionAccrual',
      entityId: accrued[0].id,
      actor,
      storeId,
      after: {
        orderNumber: order.orderNumber,
        lines: accrued.length,
        commission: accrued.reduce((sum, a) => sum + Number(a.commission), 0),
      },
      note: 'the buyer paid the seller directly, so the commission is invoiced (BR-PAY-150)',
    });
  }
  return {
    ok: true,
    accrued,
    withoutRule,
    directPayment: true,
    splitsForOrder: splits.length,
    rule: 'BR-PAY-150',
    hold: INVOICE_HOLD,
  };
}

export async function runAccrualTaskAsync({ storeId = 1 } = {}) {
  const done = [];
  while (accrualQueue.length > 0) {
    const job = accrualQueue.shift();
    // eslint-disable-next-line no-await-in-loop
    const result = await accrueForOrderAsync({ orderId: job.orderId, storeId: job.storeId ?? storeId });
    done.push({ orderId: job.orderId, accrued: (result.accrued ?? []).length });
  }
  return { ok: true, orders: done };
}

/**
 * AC-SEL-025-01-04: a direct-paid line refunded before invoicing reduces its accrual in
 * proportion (BR-PAY-051). Once invoiced, the invoice stands and the next period carries it.
 */
export async function reduceAccrualAsync({
  orderItemId = null, orderId = null, refundedAmount, actor = 'system', storeId = 1,
}) {
  const accruals = orderItemId
    ? [await accrualRepo().getOneAsync((a) => Number(a.orderItemId) === Number(orderItemId))].filter(Boolean)
    : await accrualRepo().getAllAsync((a) => Number(a.orderId) === Number(orderId));
  if (accruals.length === 0) return { ok: false, message: 'no accrual for that line' };
  const reduced = [];
  for (const accrual of accruals) {
    if (accrual.invoiceId !== null) {
      reduced.push({ accrualId: accrual.id, reduced: false, reason: 'already invoiced' });
      continue;
    }
    const share = Math.min(1, money(refundedAmount) / Number(accrual.lineAmount || 1));
    const saved = await accrualRepo().updateAsync({
      ...accrual,
      commission: money(Number(accrual.commission) * (1 - share)),
      fees: money(Number(accrual.fees) * (1 - share)),
      commissionTax: money(Number(accrual.commissionTax) * (1 - share)),
      reducedAmount: money(Number(accrual.reducedAmount ?? 0) + money(refundedAmount)),
      reducedOnUtc: now(),
    });
    reduced.push({
      accrualId: saved.id,
      reduced: true,
      proportion: Math.round(share * 10000) / 10000,
      commission: saved.commission,
    });
    // eslint-disable-next-line no-await-in-loop
    await auditAsync({
      event: 'AUD-SEL-005',
      area: 'SEL',
      feature: 'PRD-SEL-025',
      entity: 'CommissionAccrual',
      entityId: saved.id,
      actor,
      storeId,
      before: { commission: accrual.commission },
      after: { commission: saved.commission, refunded: money(refundedAmount) },
      note: 'the accrual was reduced in proportion to the refund (BR-PAY-051)',
    });
  }
  return { ok: true, reduced, rule: 'BR-PAY-051' };
}

export const accrualsAsync = ({ vendorId = null, uninvoicedOnly = false } = {}) => accrualRepo()
  .getAllAsync((a) => (vendorId === null || Number(a.vendorId) === Number(vendorId))
    && (uninvoicedOnly !== true || a.invoiceId === null));

/* ============================================== the invoice ========================= */

/**
 * AC-SEL-025-01-02 and 01-03: the period closes, each seller with accruals gets one invoice with
 * its lines, the commission, the fees and the tax on them; it is posted as a receivable in PAY-033
 * and, where e-invoicing applies, submitted through PAY-025.
 */
export async function runInvoicingTaskAsync({
  at = null, storeId = 1, actor = 'finance', gateways = null,
}) {
  const when = at ?? now();
  const settings = await invoicingSettingsAsync(storeId);
  const pending = await accrualsAsync({ uninvoicedOnly: true });
  const byVendor = new Map();
  for (const accrual of pending) {
    if (Number(accrual.storeId) !== Number(storeId)) continue;
    const list = byVendor.get(Number(accrual.vendorId)) ?? [];
    list.push(accrual);
    byVendor.set(Number(accrual.vendorId), list);
  }
  const issued = [];
  for (const [vendorId, accruals] of byVendor) {
    const commission = money(accruals.reduce((sum, a) => sum + Number(a.commission), 0));
    const fees = money(accruals.reduce((sum, a) => sum + Number(a.fees), 0));
    const tax = money(accruals.reduce((sum, a) => sum + Number(a.commissionTax), 0));
    const total = money(commission + fees + tax);
    if (total <= 0) continue;
    const dueDate = settings.dueDays === null
      ? null
      : new Date(Date.parse(when) + Number(settings.dueDays) * 86400000).toISOString();
    // eslint-disable-next-line no-await-in-loop
    const invoice = await invoiceRepo().insertAsync({
      vendorId,
      period: settings.period ?? String(when).slice(0, 7),
      periodClosedOnUtc: when,
      lines: accruals.map((a) => ({
        accrualId: a.id,
        orderNumber: a.orderNumber,
        orderItemId: a.orderItemId,
        lineAmount: a.lineAmount,
        commission: a.commission,
        fees: a.fees,
        commissionTax: a.commissionTax,
        ruleVersionIds: a.ruleVersionIds,
      })),
      commission,
      fees,
      tax,
      total,
      dueDate,
      dueDaysStated: settings.dueDays !== null,
      currencyCode: accruals[0].currencyCode ?? null,
      receivableId: null,
      fiscalSubmissionId: null,
      paidAmount: 0,
      status: INVOICE_STATE.Issued,
      storeId: Number(storeId),
      issuedOnUtc: now(),
    });
    const reference = `COMM-${invoice.id}`;
    // eslint-disable-next-line no-await-in-loop
    const receivable = await postReceivableAsync({
      invoiceId: reference,
      amount: total,
      debtorType: DEBTOR_TYPE.Vendor,
      vendorId,
      issuedOn: invoice.issuedOnUtc,
      dueDate,
      currencyCode: invoice.currencyCode,
      actor: 'PRD-SEL-025',
      storeId,
    });
    // eslint-disable-next-line no-await-in-loop
    const fiscal = await submitFiscalAsync({
      documentReference: reference, documentType: 'CommissionInvoice', vendorId, storeId,
    });
    // eslint-disable-next-line no-await-in-loop
    const download = await repository('Download').insertAsync({
      downloadGuid: `commission-invoice-${invoice.id}`,
      contentType: 'text/csv',
      filename: `${reference}.csv`,
      extension: '.csv',
      bytes: 0,
      isNew: false,
      createdOnUtc: now(),
    });
    // eslint-disable-next-line no-await-in-loop
    const saved = await invoiceRepo().updateAsync({
      ...invoice,
      reference,
      receivableId: receivable.receivable?.id ?? null,
      fiscalSubmissionId: fiscal.submissionId ?? null,
      fiscalStatus: fiscal.ok === true ? fiscal.status : null,
      eInvoicing: fiscal.ok === true,
      downloadId: download.id,
    });
    for (const accrual of accruals) {
      // eslint-disable-next-line no-await-in-loop
      await accrualRepo().updateAsync({ ...accrual, invoiceId: saved.id });
    }
    // eslint-disable-next-line no-await-in-loop
    await auditAsync({
      event: 'AUD-SEL-005',
      area: 'SEL',
      feature: 'PRD-SEL-025',
      entity: 'CommissionInvoice',
      entityId: saved.id,
      actor,
      storeId,
      after: {
        vendorId, total, status: saved.status, receivableId: saved.receivableId, fiscal: saved.fiscalStatus,
      },
    });
    // eslint-disable-next-line no-await-in-loop
    const told = await sendSelEventAsync({
      code: 'Sel.Core.CommissionInvoiceIssued',
      to: { vendorId },
      tokens: { total: String(total), reference },
      storeId,
      gateways,
    });
    issued.push({
      invoice: saved,
      receivable: receivable.receivable ?? null,
      receivablePosted: receivable.ok === true,
      fiscal,
      sellerTold: told?.ok !== false,
      downloadId: download.id,
    });
  }
  return {
    ok: true,
    issued,
    settings,
    states: SM_SEL_11,
    hold: INVOICE_HOLD,
    contract: 'IC-SEL-03 PostReceivable / SubmitFiscal',
  };
}

/** The authority accepted the fiscal document: the invoice becomes FiscalAccepted. */
export async function recordFiscalAcceptanceAsync({
  invoiceId, fiscalNumber = null, actor = 'system', storeId = 1,
}) {
  const invoice = await invoiceRepo().getByIdAsync(Number(invoiceId));
  if (!invoice) return { ok: false, message: 'no such invoice' };
  if (invoice.status !== INVOICE_STATE.Issued) {
    return { ok: false, message: `SM-SEL-11 accepts an Issued invoice; this one is ${invoice.status}` };
  }
  const saved = await invoiceRepo().updateAsync({
    ...invoice, status: INVOICE_STATE.FiscalAccepted, fiscalNumber, fiscalAcceptedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-SEL-005',
    area: 'SEL',
    feature: 'PRD-SEL-025',
    entity: 'CommissionInvoice',
    entityId: saved.id,
    actor,
    storeId,
    before: { status: invoice.status },
    after: { status: saved.status, fiscalNumber },
  });
  return { ok: true, invoice: saved };
}

/**
 * AC-SEL-025-02-01: unpaid past the due date plus the grace days becomes Overdue; the seller is
 * told and, where the client asks for it, a listing pause with reason CommissionOverdue is
 * requested.
 */
export async function runOverdueTaskAsync({
  at = null, storeId = 1, gateways = null,
}) {
  const when = at ?? now();
  const settings = await invoicingSettingsAsync(storeId);
  const open = await invoiceRepo().getAllAsync((i) => [
    INVOICE_STATE.Issued, INVOICE_STATE.FiscalAccepted, INVOICE_STATE.PartlyPaid,
  ].includes(i.status) && Number(i.storeId) === Number(storeId));
  const overdue = [];
  for (const invoice of open) {
    if (!invoice.dueDate) continue;
    const grace = settings.graceDays === null ? 0 : Number(settings.graceDays);
    const deadline = Date.parse(invoice.dueDate) + grace * 86400000;
    if (deadline > Date.parse(when)) continue;
    // eslint-disable-next-line no-await-in-loop
    const saved = await invoiceRepo().updateAsync({
      ...invoice, status: INVOICE_STATE.Overdue, overdueOnUtc: when,
    });
    let pause = null;
    if (settings.pauseOnOverdue === true) {
      // eslint-disable-next-line no-await-in-loop
      pause = await requestPauseAsync({
        vendorId: invoice.vendorId,
        reason: PAUSE_REASON.CommissionOverdue,
        actor: 'system',
        storeId,
        feature: 'PRD-SEL-025',
      });
    }
    // eslint-disable-next-line no-await-in-loop
    const told = await sendSelEventAsync({
      code: 'Sel.Core.CommissionInvoiceOverdue',
      to: { vendorId: invoice.vendorId },
      tokens: { reference: invoice.reference ?? String(invoice.id), total: String(invoice.total) },
      storeId,
      gateways,
    });
    // eslint-disable-next-line no-await-in-loop
    await auditAsync({
      event: 'AUD-SEL-005',
      area: 'SEL',
      feature: 'PRD-SEL-025',
      entity: 'CommissionInvoice',
      entityId: saved.id,
      actor: 'system',
      storeId,
      before: { status: invoice.status },
      after: { status: saved.status, pauseRequested: pause?.ok === true },
    });
    overdue.push({
      invoice: saved,
      sellerTold: told?.ok !== false,
      listingPause: pause,
      pauseRequested: pause !== null,
      pauseSettingOn: settings.pauseOnOverdue === true,
      pauseSettingStated: settings.pauseOnOverdue !== null,
    });
  }
  return {
    ok: true, at: when, overdue, settings, hold: INVOICE_HOLD,
  };
}

/**
 * AC-SEL-025-02-02: PAY-033 allocated a payment, so the invoice becomes PartlyPaid or Paid and
 * the CommissionOverdue reason is cleared when nothing of this seller is overdue any more.
 */
export async function recordAllocationAsync({
  invoiceId, amount, actor = 'finance', storeId = 1,
}) {
  const invoice = await invoiceRepo().getByIdAsync(Number(invoiceId));
  if (!invoice) return { ok: false, message: 'no such invoice' };
  const paid = money(Number(invoice.paidAmount ?? 0) + money(amount));
  if (paid > Number(invoice.total)) {
    return { ok: false, message: `the open amount of this invoice is ${money(Number(invoice.total) - Number(invoice.paidAmount ?? 0))}` };
  }
  const status = paid >= Number(invoice.total) ? INVOICE_STATE.Paid : INVOICE_STATE.PartlyPaid;
  const saved = await invoiceRepo().updateAsync({
    ...invoice, paidAmount: paid, status, paidOnUtc: status === INVOICE_STATE.Paid ? now() : null,
  });
  const stillOverdue = (await invoiceRepo().getAllAsync((i) => Number(i.vendorId) === Number(invoice.vendorId)))
    .filter((i) => i.status === INVOICE_STATE.Overdue);
  let resume = null;
  if (stillOverdue.length === 0) {
    resume = await requestPauseAsync({
      vendorId: invoice.vendorId,
      reason: PAUSE_REASON.CommissionOverdue,
      resume: true,
      actor,
      storeId,
      feature: 'PRD-SEL-025',
    });
  }
  await auditAsync({
    event: 'AUD-SEL-005',
    area: 'SEL',
    feature: 'PRD-SEL-025',
    entity: 'CommissionInvoice',
    entityId: saved.id,
    actor,
    storeId,
    before: { status: invoice.status, paidAmount: invoice.paidAmount ?? 0 },
    after: { status: saved.status, paidAmount: saved.paidAmount, overdueCleared: stillOverdue.length === 0 },
  });
  return {
    ok: true,
    invoice: saved,
    status,
    overdueCleared: stillOverdue.length === 0,
    listingResume: resume,
    openAmount: money(Number(saved.total) - paid),
  };
}

export const invoicesAsync = ({ vendorId = null, status = null } = {}) => invoiceRepo()
  .getAllAsync((i) => (vendorId === null || Number(i.vendorId) === Number(i.vendorId))
    && (vendorId === null || Number(i.vendorId) === Number(vendorId))
    && (status === null || i.status === status));

/** The admin screen and the seller's own list. */
export async function commissionInvoiceViewAsync({ vendorId = null, storeId = 1 } = {}) {
  const invoices = await invoicesAsync({ vendorId });
  const vendors = await repository('Vendor').getAllAsync(() => true);
  return {
    ok: true,
    invoices: invoices
      .filter((i) => Number(i.storeId) === Number(storeId))
      .map((i) => ({
        ...i,
        vendorName: vendors.find((v) => Number(v.id) === Number(i.vendorId))?.name ?? null,
        openAmount: money(Number(i.total) - Number(i.paidAmount ?? 0)),
      }))
      .sort((a, b) => String(b.issuedOnUtc).localeCompare(String(a.issuedOnUtc))),
    accruals: await accrualsAsync({ vendorId, uninvoicedOnly: true }),
    settings: await invoicingSettingsAsync(storeId),
    states: SM_SEL_11,
    hold: INVOICE_HOLD,
    rule: 'BR-SEL-021',
  };
}
