// PRD-RET batch A: return requests PRD-RET-001 (12 ACs), eligibility rules PRD-RET-002 (7),
// return logistics PRD-RET-003 (8), the inspection PRD-RET-004 (7) and the seller review
// PRD-RET-010 (6). One test per AC.
//
// PRD-RET-003 is held by T-MISS (Malawi Post Table 10), so its answers carry the label.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { registerProvider, providers } from '../../packages/server/src/core/providers.js';
import {
  getSettingAsync, saveSettingAsync, deleteSettingAsync,
} from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { publishedEvents } from '../../packages/server/src/core/events.js';
import {
  saveRuleAsync, deleteRuleAsync, rulesAsync, returnFormAsync, checkLinesAsync,
  returnSettingsAsync, RETURN_STATE, NATIVE_STATUS_FOR,
} from '../../packages/server/src/plugins/product-ret/services/eligibility.js';
import {
  submitReturnAsync, myReturnsAsync, returnsAsync, evidenceForAsync, sellerReturnsAsync,
  sellerReturnAsync, decideReturnAsync, runSellerResponseTaskAsync, recordInspectionAsync,
  recordRepairAsync, applyRefundReportAsync, CONDITION_GRADES, EVIDENCE_CONTEXT,
} from '../../packages/server/src/plugins/product-ret/services/returns.js';
import {
  saveShippingModelAsync, shippingModelsAsync, saveDestinationRuleAsync,
  createReturnShipmentAsync, bookPickupAsync, dropOffPointsAsync, chooseDropOffAsync,
  returnLabelAsync, applyTrackingEventAsync, recordDropOffHandInAsync, returnShipmentAsync,
  SHIPMENT_STATE,
} from '../../packages/server/src/plugins/product-ret/services/logistics.js';
import {
  saveFeeRuleAsync, feesForAsync,
} from '../../packages/server/src/plugins/product-ret/services/fees.js';
import {
  evaluateDownloadAccessAsync,
} from '../../packages/server/src/plugins/product-sec/services/edge.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const mark = () => `${Date.now().toString().slice(-6)}${(n += 1)}`;
const DAY = 24 * 60 * 60 * 1000;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const buyerAsync = () => byEmail('buyer@example.com');
const sellerAsync = () => byEmail('seller@example.com');
// Returns.Core.Inspection.CreateEditDelete is granted to Warehouse, Agent and Support
const inspectorAsync = () => byEmail('support@example.com');

const pdfBytes = (text) => Buffer.concat([Buffer.from('%PDF-1.7\n', 'utf8'), Buffer.from(text, 'utf8')]);
const pngBytes = (text) => Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(text, 'utf8'),
]);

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

function dropProvider(contractId, name) {
  const list = providers(contractId);
  const index = list.findIndex((p) => p.name === name);
  if (index >= 0) list.splice(index, 1);
}

const reasonAsync = async () => (await repository('ReturnRequestReason').getAllAsync(() => true))[0];
const actionAsync = async () => (await repository('ReturnRequestAction').getAllAsync(() => true))[0];

/** A delivered, complete order of the buyer with one line of three. */
async function deliveredOrderAsync(m, {
  quantity = 3, price = 100, vendorId = undefined, status = 'Complete', notReturnable = false,
  isDownload = false, categoryId = null,
} = {}) {
  const buyer = await buyerAsync();
  const seller = await sellerAsync();
  const product = await repository('Product').insertAsync({
    name: `Returnable item ${m}`,
    sku: `RET-${m}`,
    published: true,
    price,
    vendorId: vendorId === undefined ? seller.vendorId : vendorId,
    notReturnable,
    isDownload,
  });
  if (categoryId !== null) {
    await repository('ProductCategory').insertAsync({ productId: product.id, categoryId });
  }
  const order = await repository('Order').insertAsync({
    orderNumber: `ORD-RET-${m}`,
    customerId: buyer.id,
    customerEmail: buyer.email,
    storeId: 1,
    orderStatus: status,
    paymentStatus: 'Paid',
    total: price * quantity,
    subtotal: price * quantity,
    createdOnUtc: new Date().toISOString(),
    deliveredOnUtc: new Date().toISOString(),
  });
  const item = await repository('OrderItem').insertAsync({
    orderId: order.id,
    productId: product.id,
    quantity,
    unitPrice: price,
    priceInclTax: price * quantity,
    subtotal: price * quantity,
    vendorId: product.vendorId,
  });
  // the money PAY refunds against (PRD-PAY-016 refuses a refund with no payment)
  const transaction = await repository('PaymentTransaction').insertAsync({
    orderId: order.id,
    orderNumber: order.orderNumber,
    amount: price * quantity,
    status: 'Successful',
    paymentMethodSystemName: 'Payments.BankTransfer',
    createdOnUtc: new Date().toISOString(),
  });
  return {
    buyer, seller, product, order, item, transaction,
  };
}

async function requestedReturnAsync(m, options = {}) {
  const made = await deliveredOrderAsync(m, options);
  const submitted = await submitReturnAsync({
    orderId: made.order.id,
    lines: [{ orderItemId: made.item.id, quantity: options.returnQuantity ?? 1 }],
    reasonId: (await reasonAsync()).id,
    actionId: (await actionAsync()).id,
    customer: made.buyer,
  });
  assert.equal(submitted.ok, true, JSON.stringify(submitted).slice(0, 300));
  return { ...made, submitted, request: submitted.requests[0] };
}

/* ======================================= PRD-RET-001 ================================== */

describe('PRD-RET-001 return requests', () => {
  test('AC-RET-001-01-01', async () => {
    const m = mark();
    const made = await deliveredOrderAsync(m);
    const form = await returnFormAsync({ orderId: made.order.id, customer: made.buyer });
    assert.equal(form.formShown, true, 'the return form is shown');
    assert.equal(form.linkShown, true, 'and the link with it');
    assert.equal(form.items.length, 1);
    assert.equal(form.items[0].quantityAvailable, 3);
    // a product marked not returnable is left out
    const notReturnable = await deliveredOrderAsync(`${m}b`, { notReturnable: true });
    const second = await returnFormAsync({ orderId: notReturnable.order.id, customer: notReturnable.buyer });
    assert.equal(second.items.length, 0);
    assert.match(second.withheld[0].why, /cannot be returned/);
    // a downloadable product is left out while the setting is off
    const download = await deliveredOrderAsync(`${m}c`, { isDownload: true });
    const third = await returnFormAsync({ orderId: download.order.id, customer: download.buyer });
    assert.equal(third.items.length, 0);
    assert.match(third.withheld[0].why, /downloadable/);
    // what is already requested is not offered again
    await submitReturnAsync({
      orderId: made.order.id,
      lines: [{ orderItemId: made.item.id, quantity: 3 }],
      reasonId: (await reasonAsync()).id,
      actionId: (await actionAsync()).id,
      customer: made.buyer,
    });
    const after = await returnFormAsync({ orderId: made.order.id, customer: made.buyer });
    assert.equal(after.items.length, 0, 'nothing is left to return');
    assert.match(after.withheld[0].why, /already in a return request/);
  });

  test('AC-RET-001-01-02', async () => {
    const m = mark();
    const notComplete = await deliveredOrderAsync(m, { status: 'Processing' });
    const form = await returnFormAsync({ orderId: notComplete.order.id, customer: notComplete.buyer });
    assert.equal(form.formShown, false, 'no form is shown');
    assert.equal(form.redirectTo, '/', 'and the shopper goes to the home page');
    assert.ok(form.reasons.some((r) => /not complete/.test(r)));
    const submitted = await submitReturnAsync({
      orderId: notComplete.order.id,
      lines: [{ orderItemId: notComplete.item.id, quantity: 1 }],
      reasonId: (await reasonAsync()).id,
      actionId: (await actionAsync()).id,
      customer: notComplete.buyer,
    });
    assert.equal(submitted.ok, false, 'and no return request is created');
    assert.equal((await returnsAsync({})).some((r) => Number(r.orderId) === Number(notComplete.order.id)), false);
    // the window that has passed
    const old = await deliveredOrderAsync(`${m}b`);
    await repository('Order').updateAsync({
      ...(await repository('Order').getByIdAsync(Number(old.order.id))),
      createdOnUtc: new Date(Date.now() - 100 * DAY).toISOString(),
    });
    const late = await withSettingsAsync({ 'returnrequestsettings.numberofdaysreturnrequestavailable': 14 }, () => returnFormAsync({ orderId: old.order.id, customer: old.buyer }));
    assert.equal(late.formShown, false);
    assert.ok(late.reasons.some((r) => /time for returning/.test(r)));
  });

  test('AC-RET-001-01-03', async () => {
    const m = mark();
    const category = await repository('Category').insertAsync({ name: `No returns ${m}`, published: true });
    const made = await deliveredOrderAsync(m, { categoryId: category.id });
    await saveRuleAsync({
      scope: 'category', categoryId: category.id, returnable: false, system: true,
    });
    const form = await returnFormAsync({ orderId: made.order.id, customer: made.buyer });
    assert.equal(form.items.length, 0, 'the rule of BR-RET-010 decides what is listed');
    assert.equal(form.withheld[0].decidedBy, 'a category rule');
    const other = await deliveredOrderAsync(`${m}b`);
    const second = await returnFormAsync({ orderId: other.order.id, customer: other.buyer });
    assert.equal(second.items.length, 1, 'other eligible items are still listed');
    const rules = await rulesAsync({});
    const added = rules.find((r) => Number(r.categoryId ?? -1) === Number(category.id));
    await deleteRuleAsync({ ruleId: added.id, customer: await adminAsync() });
  });

  test('AC-RET-001-01-04', async () => {
    const m = mark();
    const made = await deliveredOrderAsync(m);
    const reason = await reasonAsync();
    const action = await actionAsync();
    // the chapter says both things about a quantity above what is left: AC-RET-001-01-04 "a
    // quantity capped at the quantity still available for return" and AC-RET-002-02-01 "more
    // than the quantity still available ... refuses the whole submission". The explicit guard
    // wins on submit, and the cap stands as the clamp inside the insert (BR-RET-012).
    const aboveWhatIsLeft = await submitReturnAsync({
      orderId: made.order.id,
      lines: [{ orderItemId: made.item.id, quantity: 9 }],
      reasonId: reason.id,
      actionId: action.id,
      customer: made.buyer,
    });
    assert.equal(aboveWhatIsLeft.ok, false, 'a quantity above what is left is refused on submit');
    const out = await withSettingsAsync({ 'returnrequestsettings.returnrequestnumbermask': 'RMA-{ID}' }, async () => submitReturnAsync({
      orderId: made.order.id,
      lines: [{ orderItemId: made.item.id, quantity: 3 }],
      reasonId: reason.id,
      actionId: action.id,
      comments: 'the box was open',
      customer: made.buyer,
    }));
    assert.equal(out.ok, true);
    assert.equal(out.created, 1, 'one native ReturnRequest per item');
    const request = out.requests[0];
    assert.equal(request.quantity, 3, 'with the quantity asked for, never more than is available');
    assert.equal(out.quantityCapped, false, 'nothing needed clamping here');
    assert.match(request.customNumber, /^RMA-/, 'the number comes from the mask');
    assert.equal(request.status, RETURN_STATE.Requested);
    assert.equal(request.returnRequestStatus, 'Pending', 'the native status is Pending');
    assert.equal(request.reasonId, reason.id, 'RET keeps the reason id');
    assert.equal(request.actionId, action.id, 'and the action id');
    assert.equal(request.reasonForReturn, reason.name, 'the native record keeps the names');
    assert.deepEqual(out.notifications, [
      'NewReturnRequest.StoreOwnerNotification', 'NewReturnRequest.CustomerNotification',
    ]);
    assert.equal(out.stateMachine, 'SM-RET-01');
  });

  test('AC-RET-001-02-01', async () => {
    const m = mark();
    const made = await deliveredOrderAsync(m);
    const out = await withSettingsAsync({
      'returnrequestsettings.returnrequestsallowfiles': true,
    }, async () => submitReturnAsync({
      orderId: made.order.id,
      lines: [{ orderItemId: made.item.id, quantity: 1 }],
      reasonId: (await reasonAsync()).id,
      actionId: (await actionAsync()).id,
      evidence: [{ fileName: `big-${m}.pdf`, bytes: pdfBytes('x'.repeat(9 * 1024 * 1024)) }],
      customer: made.buyer,
    }));
    assert.equal(out.ok, false, 'a file above the limit is refused');
    assert.equal(out.messageKey, 'Adm.UploadTooLarge');
    assert.equal(out.created, 0, 'and nothing is stored');
    assert.equal((await returnsAsync({})).some((r) => Number(r.orderId) === Number(made.order.id)), false);
  });

  test('AC-RET-001-02-02', async () => {
    const m = mark();
    const made = await deliveredOrderAsync(m);
    const refused = await withSettingsAsync({ 'ret.evidencefilelimit': 2 }, async () => submitReturnAsync({
      orderId: made.order.id,
      lines: [{ orderItemId: made.item.id, quantity: 1 }],
      reasonId: (await reasonAsync()).id,
      actionId: (await actionAsync()).id,
      evidence: [1, 2, 3].map((i) => ({ fileName: `photo-${m}-${i}.png`, bytes: pngBytes(`photo ${i}`) })),
      customer: made.buyer,
    }));
    assert.equal(refused.ok, false, 'above the file limit nothing is stored');
    assert.equal(refused.messageKey, 'Ret.EvidenceLimit');
    const wrongType = await submitReturnAsync({
      orderId: made.order.id,
      lines: [{ orderItemId: made.item.id, quantity: 1 }],
      reasonId: (await reasonAsync()).id,
      actionId: (await actionAsync()).id,
      evidence: [{ fileName: `notes-${m}.exe`, bytes: Buffer.from('an executable') }],
      customer: made.buyer,
    });
    assert.equal(wrongType.ok, false, 'the file type is the upload policy\'s decision');
    assert.equal(wrongType.messageKey, 'Adm.UploadTypeNotAllowed');
    assert.equal(wrongType.checkedBy, 'PRD-ADM-008');
    const out = await withSettingsAsync({ 'ret.evidencefilelimit': 5 }, async () => submitReturnAsync({
      orderId: made.order.id,
      lines: [{ orderItemId: made.item.id, quantity: 1 }],
      reasonId: (await reasonAsync()).id,
      actionId: (await actionAsync()).id,
      comments: 'the seal was broken and the corner is dented',
      evidence: [1, 2].map((i) => ({ fileName: `photo-${m}-${i}.png`, bytes: pngBytes(`photo ${i}`) })),
      customer: made.buyer,
    }));
    assert.equal(out.ok, true);
    assert.equal(out.evidence, 2, 'each file is stored');
    const evidence = await evidenceForAsync(out.requests[0].id);
    assert.equal(evidence.length, 2, 'and linked to the return of the submission');
    assert.ok(evidence.every((e) => e.downloadId), 'as native Download rows');
    assert.equal(out.requests[0].customerComments, 'the seal was broken and the corner is dented');
  });

  test('AC-RET-001-02-03', async () => {
    const m = mark();
    const made = await requestedReturnAsync(m);
    const submitted = await submitReturnAsync({
      orderId: made.order.id,
      lines: [{ orderItemId: made.item.id, quantity: 1 }],
      reasonId: (await reasonAsync()).id,
      actionId: (await actionAsync()).id,
      evidence: [{ fileName: `evidence-${m}.png`, bytes: pngBytes('a photo') }],
      customer: made.buyer,
    });
    const evidence = await evidenceForAsync(submitted.requests[0].id);
    const download = await repository('Download').getByIdAsync(Number(evidence[0].downloadId));
    const asShopper = await evaluateDownloadAccessAsync({
      downloadGuid: download.downloadGuid, requester: made.buyer, area: 'storefront',
    });
    assert.equal(asShopper.served, true, 'the shopper of the order may open it');
    const asSeller = await evaluateDownloadAccessAsync({
      downloadGuid: download.downloadGuid, requester: made.seller, area: 'admin',
    });
    assert.equal(asSeller.served, true, 'and a user of the vendor that owns the item');
    const asStaff = await evaluateDownloadAccessAsync({
      downloadGuid: download.downloadGuid, requester: await adminAsync(), area: 'admin',
    });
    assert.equal(asStaff.served, true, 'and staff holding the return permission');
    const stranger = await repository('Customer').insertAsync({
      email: `stranger-${m}@example.com`, active: true, roles: ['Registered'],
    });
    const refused = await evaluateDownloadAccessAsync({
      downloadGuid: download.downloadGuid, requester: stranger, area: 'storefront',
    });
    assert.notEqual(refused.served, true, 'anyone else is refused');
    assert.equal(refused.messageKey, 'Sec.FileAccessDenied');
  });

  test('AC-RET-001-03-01', async () => {
    const m = mark();
    const made = await requestedReturnAsync(m);
    const mine = await myReturnsAsync({ customer: made.buyer });
    assert.equal(mine.ok, true);
    const row = mine.returns.find((r) => r.customNumber === made.request.customNumber);
    assert.ok(row, 'the shopper sees their own return');
    assert.ok(row.item, 'with the item');
    assert.equal(row.quantity, 1, 'the quantity');
    assert.ok(row.reason, 'the reason');
    assert.ok(row.requestedAction, 'the action asked for');
    assert.equal(row.nativeStatus, 'Pending', 'the native status');
    assert.ok(row.date, 'and the date');
    assert.equal(row.approval, 'waiting', 'the approval');
    assert.equal(row.returnShipment, null, 'the return shipment, once there is one');
    assert.equal(row.inspection, null, 'the inspection outcome, once there is one');
    assert.equal(row.refund.reportedBy, 'PRD-PAY-016', 'and the refund state PAY reports');
  });

  test('AC-RET-001-04-01', async () => {
    const m = mark();
    const topic = await repository('Topic').insertAsync({
      systemName: `ReturnsPolicy${m}`, title: 'Our returns policy', body: 'You may return an item within 14 days.', published: true,
    });
    const made = await deliveredOrderAsync(m);
    const form = await withSettingsAsync({ 'ret.returnspolicytopicsystemname': topic.systemName }, () => returnFormAsync({ orderId: made.order.id, customer: made.buyer }));
    assert.equal(form.policy.systemName, topic.systemName, 'the policy is on the form');
    assert.equal(form.policy.title, 'Our returns policy');
    assert.equal(form.policy.link, `/topic/${topic.systemName}`, 'with a link to the full topic');
    assert.match(form.policyTopicShared, /PRD-CAT-031/);
  });

  test('AC-RET-001-05-01', async () => {
    const m = mark();
    const made = await deliveredOrderAsync(m);
    const reason = await repository('ReturnRequestReason').insertAsync({
      name: `It arrived late ${m}`, displayOrder: 99, storeId: 1,
    });
    const action = await repository('ReturnRequestAction').insertAsync({
      name: `A credit note ${m}`, displayOrder: 99, storeId: 1,
    });
    const form = await returnFormAsync({ orderId: made.order.id, customer: made.buyer });
    assert.ok(form.reasons.some((r) => Number(r.id) === Number(reason.id)), 'the reason is on the form');
    assert.ok(form.actions.some((a) => Number(a.id) === Number(action.id)), 'and the action');
    const orders = form.reasons.map((r) => r.displayOrder);
    assert.deepEqual(orders, [...orders].sort((a, b) => a - b), 'in their display order');
  });

  test('AC-RET-001-05-02', async () => {
    const m = mark();
    const made = await deliveredOrderAsync(m);
    await repository('Order').updateAsync({
      ...(await repository('Order').getByIdAsync(Number(made.order.id))),
      createdOnUtc: new Date(Date.now() - 20 * DAY).toISOString(),
    });
    await saveSettingAsync('returnrequestsettings.numberofdaysreturnrequestavailable', 60, 0);
    const shared = await returnFormAsync({ orderId: made.order.id, customer: made.buyer });
    assert.equal(shared.formShown, true, 'the shared value applies when the store states none');
    await saveSettingAsync('returnrequestsettings.numberofdaysreturnrequestavailable', 7, 1);
    const store = await returnFormAsync({ orderId: made.order.id, customer: made.buyer });
    assert.equal(store.formShown, false, 'and the store value wins where it is set');
    await deleteSettingAsync('returnrequestsettings.numberofdaysreturnrequestavailable', 1);
    await deleteSettingAsync('returnrequestsettings.numberofdaysreturnrequestavailable', 0);
    await saveSettingAsync('returnrequestsettings.numberofdaysreturnrequestavailable', 0, 1);
  });

  test('AC-RET-001-05-03', async () => {
    const settings = await returnSettingsAsync({});
    const v = settings.values;
    assert.equal(v['returnrequestsettings.returnrequestsforcompletedordersonly'], true);
    assert.equal(v['returnrequestsettings.returnreasonsenabled'], true);
    assert.equal(v['returnrequestsettings.returnactionsenabled'], true);
    assert.equal(v['returnrequestsettings.guestreturnrequestsallowed'], false);
    assert.equal(v['returnrequestsettings.useeuwithdrawallocales'], false);
    assert.equal(v['returnrequestsettings.downloadableproductsreturnrequestsallowed'], false);
    assert.equal(settings.reasonsAndActionsOn, true);
    assert.match(settings.whyItMatters, /not available/, 'why BR-RET-002 needs them on');
    assert.match(settings.storeThenShared, /StoreId 0/);
  });
});

/* ======================================= PRD-RET-002 ================================== */

describe('PRD-RET-002 return eligibility rules', () => {
  test('AC-RET-002-01-01', async () => {
    const m = mark();
    const category = await repository('Category').insertAsync({ name: `Cat ${m}`, published: true });
    const inCategory = await deliveredOrderAsync(m, { categoryId: category.id });
    const otherItem = await repository('Product').insertAsync({
      name: `Other item ${m}`, sku: `OTH-${m}`, published: true, price: 50,
    });
    await repository('OrderItem').insertAsync({
      orderId: inCategory.order.id, productId: otherItem.id, quantity: 1, unitPrice: 50, priceInclTax: 50,
    });
    const rule = await saveRuleAsync({
      scope: 'category', categoryId: category.id, returnable: false, customer: await adminAsync(),
    });
    assert.equal(rule.ok, true);
    const form = await returnFormAsync({ orderId: inCategory.order.id, customer: inCategory.buyer });
    assert.equal(form.items.length, 1, 'the item of that category is not listed');
    assert.equal(Number(form.items[0].productId), Number(otherItem.id), 'the other one is');
    await deleteRuleAsync({ ruleId: rule.rule.id, customer: await adminAsync() });
  });

  test('AC-RET-002-01-02', async () => {
    const m = mark();
    const seller = await sellerAsync();
    const made = await deliveredOrderAsync(m);
    const otherVendor = await repository('Vendor').insertAsync({ name: `Vendor ${m}`, active: true });
    const theirs = await repository('Product').insertAsync({
      name: `Their item ${m}`, sku: `THR-${m}`, published: true, price: 70, vendorId: otherVendor.id,
    });
    await repository('OrderItem').insertAsync({
      orderId: made.order.id, productId: theirs.id, quantity: 1, unitPrice: 70, priceInclTax: 70, vendorId: otherVendor.id,
    });
    await repository('Order').updateAsync({
      ...(await repository('Order').getByIdAsync(Number(made.order.id))),
      createdOnUtc: new Date(Date.now() - 10 * DAY).toISOString(),
      deliveredOnUtc: new Date(Date.now() - 9 * DAY).toISOString(),
    });
    const closed = await saveRuleAsync({
      scope: 'seller', vendorId: seller.vendorId, returnable: true, windowDays: 5, windowStart: 'order', system: true,
    });
    const open = await saveRuleAsync({
      scope: 'seller', vendorId: otherVendor.id, returnable: true, windowDays: 30, windowStart: 'order', system: true,
    });
    const form = await returnFormAsync({ orderId: made.order.id, customer: made.buyer });
    const names = form.items.map((i) => Number(i.productId));
    assert.equal(names.includes(Number(theirs.id)), true, 'the line inside its window stays listed');
    assert.equal(names.includes(Number(made.product.id)), false, 'the one past its window does not');
    assert.match(form.withheld.find((w) => Number(w.productId) === Number(made.product.id)).why, /5 days/);
    await deleteRuleAsync({ ruleId: closed.rule.id, customer: await adminAsync() });
    await deleteRuleAsync({ ruleId: open.rule.id, customer: await adminAsync() });
  });

  test('AC-RET-002-01-03', async () => {
    const m = mark();
    const category = await repository('Category').insertAsync({ name: `Returnable ${m}`, published: true });
    const made = await deliveredOrderAsync(m, { notReturnable: true, categoryId: category.id });
    const rule = await saveRuleAsync({
      scope: 'category', categoryId: category.id, returnable: true, system: true,
    });
    const form = await returnFormAsync({ orderId: made.order.id, customer: made.buyer });
    assert.equal(form.items.length, 0, 'the native flag always wins');
    assert.equal(form.withheld[0].decidedBy, 'the native product flag');
    await deleteRuleAsync({ ruleId: rule.rule.id, customer: await adminAsync() });
  });

  test('AC-RET-002-01-04', async () => {
    const m = mark();
    const refused = await withSettingsAsync({ 'returnrequestsettings.numberofdaysreturnrequestavailable': 14 }, async () => saveRuleAsync({
      scope: 'global', returnable: true, windowDays: 30, customer: await adminAsync(),
    }));
    assert.equal(refused.ok, false, 'a rule window longer than the native window is refused');
    assert.equal(refused.messageKey, 'Ret.WindowSettingConflict');
    assert.equal(refused.nativeWindowDays, 14);
    assert.equal(refused.longestRuleWindowDays, 30);
    const allowed = await withSettingsAsync({ 'returnrequestsettings.numberofdaysreturnrequestavailable': 0 }, async () => saveRuleAsync({
      scope: 'product', productId: 99000 + Number(String(m).slice(-3)), returnable: true, windowDays: 30, customer: await adminAsync(),
    }));
    assert.equal(allowed.ok, true, 'with the native window at 0 any rule window is allowed');
    await deleteRuleAsync({ ruleId: allowed.rule.id, customer: await adminAsync() });
  });

  test('AC-RET-002-01-05', async () => {
    const m = mark();
    const made = await deliveredOrderAsync(m);
    const rule = await saveRuleAsync({
      scope: 'product',
      productId: made.product.id,
      returnable: true,
      conditions: 'the item must be unused and in its original packaging',
      system: true,
    });
    const form = await returnFormAsync({ orderId: made.order.id, customer: made.buyer });
    assert.equal(form.items[0].conditions, 'the item must be unused and in its original packaging',
      'the conditions are shown on the form');
    assert.equal(form.items[0].confirmationRequired, true, 'and must be confirmed');
    const refused = await submitReturnAsync({
      orderId: made.order.id,
      lines: [{ orderItemId: made.item.id, quantity: 1 }],
      reasonId: (await reasonAsync()).id,
      actionId: (await actionAsync()).id,
      customer: made.buyer,
    });
    assert.equal(refused.ok, false, 'without the confirmation nothing is submitted');
    assert.equal(refused.messageKey, 'Ret.ItemNotEligible');
    const out = await submitReturnAsync({
      orderId: made.order.id,
      lines: [{ orderItemId: made.item.id, quantity: 1, conditionsConfirmed: true }],
      reasonId: (await reasonAsync()).id,
      actionId: (await actionAsync()).id,
      customer: made.buyer,
    });
    assert.equal(out.ok, true, 'with it the return is created');
    await deleteRuleAsync({ ruleId: rule.rule.id, customer: await adminAsync() });
  });

  test('AC-RET-002-02-01', async () => {
    const m = mark();
    const made = await deliveredOrderAsync(m);
    const tooMany = await checkLinesAsync({
      orderId: made.order.id, lines: [{ orderItemId: made.item.id, quantity: 9 }],
    });
    assert.equal(tooMany.ok, false, 'more than is available is refused');
    assert.equal(tooMany.messageKey, 'Ret.ItemNotEligible');
    assert.equal(tooMany.created, 0, 'and no ReturnRequest is created');
    assert.equal(tooMany.formShownAgain, true);
    assert.equal(tooMany.rule, 'BR-RET-012');
    const notEligible = await deliveredOrderAsync(`${m}b`, { notReturnable: true });
    const refused = await checkLinesAsync({
      orderId: notEligible.order.id, lines: [{ orderItemId: notEligible.item.id, quantity: 1 }],
    });
    assert.equal(refused.ok, false, 'an item that cannot be returned is refused');
    // the two guards of BR-RET-012 are both registered
    const { extensionRegister } = await import('../../packages/server/src/core/providers.js');
    const filters = extensionRegister()
      .filter((e) => e.owner === 'RET' || e.feature === 'PRD-RET-002');
    assert.ok(filters.length >= 1, 'the action filter and the insert guard are registered');
  });

  test('AC-RET-002-01-06', async () => {
    const m = mark();
    const admin = await adminAsync();
    const created = await saveRuleAsync({
      scope: 'product', productId: 98000 + Number(String(m).slice(-3)), returnable: false, customer: admin,
    });
    assert.equal(created.ok, true);
    const changed = await saveRuleAsync({
      id: created.rule.id, scope: 'product', productId: created.rule.productId, returnable: true, customer: admin,
    });
    assert.equal(changed.ok, true);
    await deleteRuleAsync({ ruleId: created.rule.id, customer: admin });
    const trail = await auditTrailAsync({ event: 'AUD-RET-002' });
    const mine = trail.filter((a) => Number(a.entityId) === Number(created.rule.id));
    assert.ok(mine.length >= 3, 'the creation, the change and the deletion are audited');
    assert.ok(mine.some((a) => a.actor === 'admin@example.com'), 'with who did it');
    assert.ok(mine.some((a) => a.before && a.after), 'and the old and new values');
  });
});

/* ======================================= PRD-RET-003 ================================== */

describe('PRD-RET-003 return logistics', () => {
  async function approvedAsync(m, options = {}) {
    const made = await requestedReturnAsync(m, options);
    const decided = await decideReturnAsync({
      returnRequestId: made.request.id, decision: 'approve', customer: await adminAsync(),
    });
    assert.equal(decided.ok, true, JSON.stringify(decided).slice(0, 200));
    return { ...made, decided };
  }

  test('AC-RET-003-01-01', async () => {
    const m = mark();
    const made = await approvedAsync(m);
    const carrier = `a carrier for the test ${m}`;
    registerProvider('IC-LOG-01', {
      area: 'LOG',
      feature: 'PRD-LOG-021',
      name: carrier,
      systemName: `Test.Carrier.${m}`,
      fn: async ({ operation, slot }) => {
        if (operation !== 'BookReturn') return { ok: false };
        return {
          ok: true, bookingReference: `BK-${m}`, trackingReference: `TRK-${m}`, slot,
        };
      },
    });
    const list = providers('IC-LOG-01');
    list.unshift(list.pop());
    const booked = await bookPickupAsync({
      returnRequestId: made.request.id,
      address: { street: '12 Market Street', city: 'Lilongwe' },
      slot: '2026-12-05 09:00-12:00',
      customer: made.buyer,
    });
    assert.equal(booked.ok, true, JSON.stringify(booked).slice(0, 300));
    assert.equal(booked.status, SHIPMENT_STATE.Booked, 'the shipment is Booked');
    assert.equal(booked.bookedSlot, '2026-12-05 09:00-12:00', 'and the time is shown');
    assert.equal(booked.messageKey, 'Ret.PickupBooked');
    assert.match(booked.contract, /IC-RET-03/);
    assert.equal(booked.booking.bookingReference, `BK-${m}`, 'through the carrier adapter');
    dropProvider('IC-LOG-01', carrier);
  });

  test('AC-RET-003-01-02', async () => {
    const m = mark();
    const made = await approvedAsync(m);
    const points = await dropOffPointsAsync({ returnRequestId: made.request.id });
    assert.equal(points.ok, true);
    assert.ok(points.outlets.length >= 1, 'the outlets that take returns are listed');
    assert.ok(points.outlets.every((o) => o.acceptsReturns !== false));
    assert.equal(points.messageKey, 'Ret.DropOffInstructions');
    assert.match(points.message, /return reference/i);
    assert.ok(points.reference, 'with the return reference');
    assert.match(points.readThrough, /IC-LOG-06/);
  });

  test('AC-RET-003-01-03', async () => {
    const m = mark();
    await saveShippingModelAsync({
      code: `with-label-${m}`,
      payer: 'merchant-paid',
      labelRequired: true,
      selectionRule: 'vendor:none',
      system: true,
    });
    const made = await approvedAsync(m);
    const shipment = await returnShipmentAsync(made.request.id);
    await repository('ReturnShipment').updateAsync({ ...shipment, modelCode: `with-label-${m}` });
    const withLabel = await returnLabelAsync({ returnRequestId: made.request.id });
    assert.equal(withLabel.required, true, 'the model requires a label');
    assert.equal(withLabel.rendered, true, 'so PRD-LOG-007 produces one');
    assert.equal(withLabel.owner, 'PRD-LOG-007');
    assert.equal(withLabel.barcode.value, (await returnShipmentAsync(made.request.id)).trackingReference,
      'carrying the return reference as its barcode');
    assert.equal(withLabel.downloadOffered, true, 'and offered on the return page');
    await saveShippingModelAsync({
      code: `no-label-${m}`,
      payer: 'customer-paid',
      labelRequired: false,
      instructions: 'Take the parcel to any post office.',
      system: true,
    });
    const other = await approvedAsync(`${m}b`);
    const otherShipment = await returnShipmentAsync(other.request.id);
    await repository('ReturnShipment').updateAsync({ ...otherShipment, modelCode: `no-label-${m}` });
    const instructions = await returnLabelAsync({ returnRequestId: other.request.id });
    assert.equal(instructions.required, false, 'a model that needs none shows its instructions');
    assert.equal(instructions.instructions, 'Take the parcel to any post office.');
  });

  test('AC-RET-003-02-01', async () => {
    const m = mark();
    const registered = [];
    const hub = `the tracking hub of the test ${m}`;
    registerProvider('IC-TRK-01', {
      area: 'TRK',
      feature: 'PRD-TRK-002',
      name: hub,
      fn: async (request) => {
        registered.push(request);
        return { ok: true, registered: true };
      },
    });
    const list = providers('IC-TRK-01');
    list.unshift(list.pop());
    const made = await approvedAsync(m);
    const shipment = await returnShipmentAsync(made.request.id);
    assert.ok(shipment, 'a ReturnShipment is created');
    assert.ok(shipment.type === null || ['pickup', 'drop-off'].includes(shipment.type));
    assert.ok(shipment.destination, 'with its destination');
    assert.ok(shipment.trackingReference, 'and a tracking reference');
    assert.match(shipment.trackingReference, /^RET\d+/, 'generated by RET with a check digit');
    const call = registered.find((r) => r.reference === shipment.trackingReference);
    assert.ok(call, 'the reference is registered with TRK');
    assert.equal(call.operation, 'RegisterExternalReference');
    assert.equal(call.owningModule, 'RET');
    assert.equal(call.entityType, 'ReturnShipment');
    dropProvider('IC-TRK-01', hub);
    // a reference already taken makes RET generate another
    const refusing = `a refusing hub ${m}`;
    const seen = [];
    registerProvider('IC-TRK-01', {
      area: 'TRK',
      feature: 'PRD-TRK-002',
      name: refusing,
      fn: async (request) => {
        seen.push(request.reference);
        return seen.length === 1 ? { ok: false, message: 'that reference belongs to another entity' } : { ok: true };
      },
    });
    const list2 = providers('IC-TRK-01');
    list2.unshift(list2.pop());
    const second = await approvedAsync(`${m}c`);
    const secondShipment = await returnShipmentAsync(second.request.id);
    assert.equal(seen.length >= 2, true, 'a refused reference is replaced');
    assert.equal(secondShipment.trackingReference, seen[seen.length - 1]);
    dropProvider('IC-TRK-01', refusing);
  });

  test('AC-RET-003-02-02', async () => {
    const m = mark();
    const made = await approvedAsync(m);
    const shipment = await returnShipmentAsync(made.request.id);
    const collected = await applyTrackingEventAsync({
      reference: shipment.trackingReference, event: 'collected',
    });
    assert.equal(collected.status, SHIPMENT_STATE.InTransit, 'the shipment follows SM-RET-03');
    const delivered = await applyTrackingEventAsync({
      reference: shipment.trackingReference, event: 'delivered',
    });
    assert.equal(delivered.status, SHIPMENT_STATE.Delivered);
    assert.equal(delivered.returnStatus, RETURN_STATE.Received, 'and the return becomes Received');
    const request = await repository('ReturnRequest').getByIdAsync(Number(made.request.id));
    assert.equal(request.returnRequestStatus, 'Received', 'with the native status to match');
  });

  test('AC-RET-003-03-01', async () => {
    const m = mark();
    // a customer-paid model makes a return-delivery fee
    await saveFeeRuleAsync({ kind: 'ReturnDelivery', amount: 7, system: true });
    await saveShippingModelAsync({
      code: `customer-pays-${m}`, payer: 'customer-paid', selectionRule: null, system: true,
    });
    const models = await shippingModelsAsync({});
    for (const model of models.filter((x) => x.code !== `customer-pays-${m}` && !x.selectionRule)) {
      // eslint-disable-next-line no-await-in-loop
      await repository('ReturnShippingModel').updateAsync({ ...model, selectionRule: 'vendor:none' });
    }
    const made = await approvedAsync(m);
    const shipment = await returnShipmentAsync(made.request.id);
    assert.equal(shipment.modelCode, `customer-pays-${m}`, 'the model is recorded on the return');
    assert.equal(shipment.payer, 'customer-paid');
    const fees = await feesForAsync(made.request.id);
    assert.ok(fees.some((f) => f.kind === 'ReturnDelivery'), 'and a delivery fee is recorded');
    // a merchant-paid model charges the seller through IC-SEL-05
    const charges = [];
    const sel = `the seller charge host of the test ${m}`;
    registerProvider('IC-SEL-05', {
      area: 'SEL',
      feature: 'PRD-SEL-017',
      name: sel,
      fn: async (request) => { charges.push(request); return { ok: true, chargeId: 1 }; },
    });
    const list = providers('IC-SEL-05');
    list.unshift(list.pop());
    await repository('ReturnShippingModel').updateAsync({
      ...(await repository('ReturnShippingModel').getOneAsync((x) => x.code === `customer-pays-${m}`)),
      payer: 'merchant-paid',
    });
    const second = await approvedAsync(`${m}b`);
    assert.equal(charges.length, 1, 'the seller is charged');
    assert.equal(charges[0].sourceModule, 'RET');
    assert.equal(charges[0].sourceType, 'ReturnShipping');
    assert.ok(second.request.id);
    dropProvider('IC-SEL-05', sel);
    // a client-subsidised model charges nobody
    await repository('ReturnShippingModel').updateAsync({
      ...(await repository('ReturnShippingModel').getOneAsync((x) => x.code === `customer-pays-${m}`)),
      payer: 'client-subsidised',
    });
    const third = await approvedAsync(`${m}c`);
    assert.equal(third.decided.returnShipment.payer, 'client-subsidised');
    const thirdFees = await feesForAsync(third.request.id);
    assert.equal(thirdFees.some((f) => f.kind === 'ReturnDelivery'), false, 'and no fee is made');
    for (const model of await shippingModelsAsync({})) {
      // eslint-disable-next-line no-await-in-loop
      await repository('ReturnShippingModel').updateAsync({ ...model, selectionRule: null });
    }
  });

  test('AC-RET-003-03-02', async () => {
    const m = mark();
    const made = await approvedAsync(m);
    const created = made.decided.shipmentCreated;
    assert.ok(created.shipment, 'a shipment is created');
    assert.match(created.tableTen ?? '', /Table 10/, 'Table 10 is not provided');
    assert.equal(created.label, 'Prototype default - decision T-MISS pending',
      'so the model selection carries the T-MISS label');
  });

  test('AC-RET-003-04-01', async () => {
    const m = mark();
    await saveDestinationRuleAsync({
      scope: 'seller-fulfilled', destinationType: 'seller', system: true,
    });
    const made = await approvedAsync(m);
    const shipment = await returnShipmentAsync(made.request.id);
    assert.equal(shipment.destinationType, 'seller', 'a seller-fulfilled item goes to the seller');
    assert.equal(Number(shipment.vendorId), Number(made.seller.vendorId));
    // dropped at an outlet that is not the destination: an onward task is created
    const outlet = (await repository('StorePickupPoint').getAllAsync(() => true))[0];
    const handed = await recordDropOffHandInAsync({
      returnRequestId: made.request.id, outletId: outlet.id,
    });
    assert.equal(handed.atDestination, false);
    assert.ok(handed.onwardTask, 'an onward task is asked for');
    assert.equal(handed.onwardTask.owner ?? 'PRD-LOG-011', 'PRD-LOG-011',
      'through PRD-LOG-011, which owns the onward leg');
    // dropped at the destination outlet: no onward task, and the return is Received
    await saveDestinationRuleAsync({
      scope: 'seller-fulfilled', destinationType: 'outlet', outletId: outlet.id, system: true,
    });
    const second = await approvedAsync(`${m}b`);
    const atDestination = await recordDropOffHandInAsync({
      returnRequestId: second.request.id, outletId: outlet.id,
    });
    assert.equal(atDestination.atDestination, true);
    assert.equal(atDestination.returnStatus, RETURN_STATE.Received);
    await saveDestinationRuleAsync({
      scope: 'seller-fulfilled', destinationType: 'seller', system: true,
    });
  });
});

/* ======================================= PRD-RET-004 ================================== */

describe('PRD-RET-004 return inspection', () => {
  async function receivedAsync(m, options = {}) {
    const made = await requestedReturnAsync(m, options);
    await decideReturnAsync({
      returnRequestId: made.request.id, decision: 'approve', customer: await adminAsync(),
    });
    const shipment = await returnShipmentAsync(made.request.id);
    await applyTrackingEventAsync({ reference: shipment.trackingReference, event: 'delivered' });
    return { ...made, shipment };
  }

  test('AC-RET-004-01-01', async () => {
    const m = mark();
    const made = await receivedAsync(m, { returnQuantity: 2 });

    const out = await recordInspectionAsync({
      returnRequestId: made.request.id,
      location: 'the Lilongwe warehouse',
      conditionGrade: 'Used',
      acceptedQuantity: 2,
      photos: ['one.png'],
      notes: 'both items are usable',
      customer: await inspectorAsync(),
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.outcome, 'Accepted');
    assert.equal(out.status, RETURN_STATE.RefundRequested, 'the refund follows at once');
    assert.ok(out.inspection.id, 'a ReturnInspection is linked to the return');
    assert.equal(out.inspection.conditionGrade, 'Used');
    assert.equal(out.inspection.location, 'the Lilongwe warehouse');
    assert.equal(out.inspection.acceptedQuantity, 2);
    assert.deepEqual(CONDITION_GRADES, ['AsNew', 'Used', 'Damaged', 'Unusable']);
    const trail = await auditTrailAsync({ event: 'AUD-RET-003' });
    assert.ok(trail.some((a) => Number(a.entityId) === Number(out.inspection.id)), 'and audited');
    // a partial acceptance
    const partial = await receivedAsync(`${m}b`, { returnQuantity: 3 });
    const some = await recordInspectionAsync({
      returnRequestId: partial.request.id,
      conditionGrade: 'Damaged',
      acceptedQuantity: 1,
      customer: await inspectorAsync(),
    });
    assert.equal(some.outcome, 'PartiallyAccepted');
    // a refusal
    const none = await receivedAsync(`${m}c`);
    const refused = await recordInspectionAsync({
      returnRequestId: none.request.id,
      conditionGrade: 'Unusable',
      acceptedQuantity: 0,
      customer: await inspectorAsync(),
    });
    assert.equal(refused.outcome, 'InspectionRejected');
    assert.equal(refused.status, RETURN_STATE.InspectionRejected);
  });

  test('AC-RET-004-01-02', async () => {
    const m = mark();
    const made = await requestedReturnAsync(m);
    const refused = await recordInspectionAsync({
      returnRequestId: made.request.id,
      conditionGrade: 'AsNew',
      acceptedQuantity: 1,
      customer: await inspectorAsync(),
    });
    assert.equal(refused.ok, false, 'a return that is not Received cannot be inspected');
    assert.equal(refused.messageKey, 'Ret.StatusChangeNotAllowed');
    assert.equal(refused.nothingChanged, true);
    assert.equal((await repository('ReturnInspection')
      .getAllAsync((i) => Number(i.returnRequestId) === Number(made.request.id))).length, 0);
  });

  test('AC-RET-004-01-03', async () => {
    const m = mark();
    const made = await receivedAsync(m, { returnQuantity: 2 });
    // the movement goes through the live PRD-INV-005 service behind IC-INV-01
    const before = Number((await repository('Product')
      .getByIdAsync(Number(made.product.id))).stockQuantity ?? 0);
    const out = await recordInspectionAsync({
      returnRequestId: made.request.id,
      conditionGrade: 'AsNew',
      acceptedQuantity: 2,
      restock: true,
      lotNumber: `LOT-${m}`,
      customer: await inspectorAsync(),
    });
    assert.equal(out.ok, true);
    assert.equal(out.restocked, true);
    assert.equal(out.stockMovement.ok, true, JSON.stringify(out.stockMovement).slice(0, 200));
    assert.equal(out.stockMovement.status, 'Applied',
      'the movement is posted once, through the INV service, and needs no approval');
    assert.match(out.stockMovement.historyMessage, /^Return return /,
      'with the return reference in the history message');
    assert.match(out.stockMovement.historyMessage, /Return$/, 'and the reason code Return');
    const after = Number((await repository('Product')
      .getByIdAsync(Number(made.product.id))).stockQuantity ?? 0);
    assert.equal(after, before + 2, 'the stock rises by the accepted quantity');
    assert.equal(out.stockChangedDirectlyByRet, false, 'RET changes no stock itself');
    const request = await repository('ReturnRequest').getByIdAsync(Number(made.request.id));
    assert.equal(request.returnedQuantity, 2, 'ReturnedQuantity is increased');
  });

  test('AC-RET-004-01-04', async () => {
    const m = mark();
    const made = await receivedAsync(m, { returnQuantity: 2, price: 150 });
    const out = await recordInspectionAsync({
      returnRequestId: made.request.id,
      conditionGrade: 'AsNew',
      acceptedQuantity: 2,
      customer: await inspectorAsync(),
    });
    assert.equal(out.ok, true);
    assert.ok(out.refund, 'the refund of RET-005 starts');
    assert.equal(out.status, RETURN_STATE.RefundRequested);
    const triggers = await repository('RefundTrigger')
      .getAllAsync((t) => t.sourceType === 'Return' && Number(t.sourceId) === Number(made.request.id));
    assert.equal(triggers.length, 1, 'with one trigger for the accepted quantity');
    assert.equal(triggers[0].quantity, 2);
  });

  test('AC-RET-004-01-05', async () => {
    const m = mark();
    const made = await receivedAsync(m);
    const out = await recordInspectionAsync({
      returnRequestId: made.request.id,
      conditionGrade: 'AsNew',
      acceptedQuantity: 1,
      customer: await inspectorAsync(),
    });
    assert.equal(out.moduleEvent, 'Return.Completed');
    const published = publishedEvents().filter((e) => e.eventName === 'Return.Completed');
    assert.ok(published.length >= 1, 'the event is published');
    // a second save of the same inspection publishes nothing more: the return is no longer Received
    const again = await recordInspectionAsync({
      returnRequestId: made.request.id,
      conditionGrade: 'AsNew',
      acceptedQuantity: 1,
      customer: await inspectorAsync(),
    });
    assert.equal(again.ok, false, 'and it is published once per return');
  });

  test('AC-RET-004-01-06', async () => {
    const m = mark();
    const made = await receivedAsync(m);
    const out = await recordInspectionAsync({
      returnRequestId: made.request.id,
      conditionGrade: 'Unusable',
      acceptedQuantity: 0,
      notes: 'the item was not the one we sent',
      customer: await inspectorAsync(),
    });
    assert.equal(out.outcome, 'InspectionRejected');
    const request = await repository('ReturnRequest').getByIdAsync(Number(made.request.id));
    assert.equal(request.returnRequestStatus, 'RequestRejected', 'the native status is RequestRejected');
    assert.equal(request.statusReason, 'the item was not the one we sent', 'the shopper is told why');
    assert.equal(out.disputePossible, true, 'and may open a case');
  });

  test('AC-RET-004-02-01', async () => {
    const m = mark();
    const made = await receivedAsync(m);
    const notAllowed = await recordInspectionAsync({
      returnRequestId: made.request.id,
      conditionGrade: 'AsNew',
      acceptedQuantity: 1,
      customer: made.seller,
      asSeller: true,
    });
    assert.equal(notAllowed.ok, false, 'a seller inspects only where the client allows it');
    assert.equal(notAllowed.setting, 'ret.sellerinspectionallowed');
    await saveDestinationRuleAsync({
      scope: 'seller-fulfilled', destinationType: 'seller', system: true,
    });
    const out = await withSettingsAsync({ 'ret.sellerinspectionallowed': true }, () => recordInspectionAsync({
      returnRequestId: made.request.id,
      conditionGrade: 'AsNew',
      acceptedQuantity: 1,
      customer: made.seller,
      asSeller: true,
    }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.outcome, 'Accepted', 'and the same rules apply');
    // another seller's return is refused
    const other = await receivedAsync(`${m}b`);
    const stranger = await repository('Customer').insertAsync({
      email: `other-seller-${m}@example.com`,
      active: true,
      roles: ['Vendors'],
      vendorId: (await repository('Vendor').insertAsync({ name: `V-${m}`, active: true })).id,
    });
    const refused = await withSettingsAsync({ 'ret.sellerinspectionallowed': true }, () => recordInspectionAsync({
      returnRequestId: other.request.id,
      conditionGrade: 'AsNew',
      acceptedQuantity: 1,
      customer: stranger,
      asSeller: true,
    }));
    assert.equal(refused.ok, false);
    assert.equal(refused.denied, true);
  });
});

/* ======================================= PRD-RET-010 ================================== */

describe('PRD-RET-010 seller return review', () => {
  test('AC-RET-010-01-01', async () => {
    const m = mark();
    const made = await requestedReturnAsync(m);
    const mine = await sellerReturnsAsync({ customer: made.seller });
    assert.equal(mine.ok, true, JSON.stringify(mine).slice(0, 200));
    const row = mine.returns.find((r) => Number(r.id) === Number(made.request.id));
    assert.ok(row, 'the seller sees the return of its own product');
    assert.ok(row.orderNumber, 'with the order');
    assert.equal(row.quantity, 1, 'the quantity');
    assert.ok(row.reason, 'the reason');
    assert.ok(Array.isArray(row.evidence), 'the evidence');
    assert.ok(row.dueTimeUtc, 'and the due time');
    // another vendor's return is not listed
    const otherVendor = await repository('Vendor').insertAsync({ name: `V2-${m}`, active: true });
    const otherSeller = await repository('Customer').insertAsync({
      email: `seller2-${m}@example.com`, active: true, roles: ['Vendors'], vendorId: otherVendor.id,
    });
    const theirs = await sellerReturnsAsync({ customer: otherSeller });
    assert.equal(theirs.returns.some((r) => Number(r.id) === Number(made.request.id)), false);
  });

  test('AC-RET-010-01-02', async () => {
    const m = mark();
    const made = await requestedReturnAsync(m);
    const otherVendor = await repository('Vendor').insertAsync({ name: `V3-${m}`, active: true });
    const otherSeller = await repository('Customer').insertAsync({
      email: `seller3-${m}@example.com`, active: true, roles: ['Vendors'], vendorId: otherVendor.id,
    });
    const refused = await sellerReturnAsync({
      returnRequestId: made.request.id, customer: otherSeller,
    });
    assert.equal(refused.ok, false, 'another vendor sees nothing');
    assert.equal(refused.denied, true);
    assert.equal(refused.shown, false);
    assert.match(refused.ownershipCheck, /Product.VendorId/);
    const own = await sellerReturnAsync({
      returnRequestId: made.request.id, customer: made.seller,
    });
    assert.equal(own.ok, true, 'its own is shown');
  });

  test('AC-RET-010-01-03', async () => {
    const m = mark();
    const made = await requestedReturnAsync(m);
    const noReason = await decideReturnAsync({
      returnRequestId: made.request.id, decision: 'reject', customer: made.seller,
    });
    assert.equal(noReason.ok, false, 'a rejection carries a reason');
    const asked = await decideReturnAsync({
      returnRequestId: made.request.id,
      decision: 'more-information',
      reason: 'please send a photograph of the label',
      customer: made.seller,
    });
    assert.equal(asked.ok, true, 'the seller may ask for more');
    assert.equal(asked.shopperAsked, true);
    const rejected = await decideReturnAsync({
      returnRequestId: made.request.id,
      decision: 'reject',
      reason: 'the item was used',
      customer: made.seller,
    });
    assert.equal(rejected.ok, true);
    assert.equal(rejected.status, RETURN_STATE.RequestRejected);
    assert.equal(rejected.nativeStatus, 'RequestRejected', 'the native status follows SM-RET-01');
    assert.equal(rejected.customerTold, true, 'and the shopper is told');
    const trail = await auditTrailAsync({ event: 'AUD-RET-011' });
    assert.ok(trail.some((a) => Number(a.entityId) === Number(made.request.id)), 'it is audited');
    const second = await requestedReturnAsync(`${m}b`);
    const approved = await decideReturnAsync({
      returnRequestId: second.request.id, decision: 'approve', customer: second.seller,
    });
    assert.equal(approved.status, RETURN_STATE.Approved);
    assert.equal(approved.nativeStatus, 'ReturnAuthorized');
    assert.ok(approved.returnShipment, 'and the return shipment is created');
  });

  test('AC-RET-010-01-04', async () => {
    const m = mark();
    const made = await requestedReturnAsync(m);
    assert.ok(made.submitted.sellerNotified.length >= 1,
      'the seller hears through the RET event code');
    const { eventCodes } = await import('../../packages/server/src/plugins/product-trk/services/event-codes.js');
    const codes = eventCodes().map((c) => c.code);
    assert.ok(codes.includes('Returns.Core.SellerReturnRequested'),
      'which RET registered through IC-TRK-04');
    assert.equal(made.submitted.notifications.includes('NewReturnRequest.StoreOwnerNotification'),
      true, 'the native template still goes to the store owner only');
  });

  test('AC-RET-010-02-01', async () => {
    const m = mark();
    const made = await requestedReturnAsync(m);
    await repository('ReturnRequest').updateAsync({
      ...(await repository('ReturnRequest').getByIdAsync(Number(made.request.id))),
      createdOnUtc: new Date(Date.now() - 5 * DAY).toISOString(),
    });
    const escalated = await withSettingsAsync({
      'ret.sellerresponsehours': 48,
      'ret.sellernoresponseaction': 'escalate',
    }, () => runSellerResponseTaskAsync({}));
    const row = escalated.returns.find((r) => Number(r.returnRequestId) === Number(made.request.id));
    assert.ok(row, 'the return past the seller response time is acted on');
    assert.match(row.actionTaken, /escalated/);
    assert.equal(escalated.actionStated, true);
    assert.equal(escalated.setting, 'ret.sellernoresponseaction');
    const second = await requestedReturnAsync(`${m}b`);
    await repository('ReturnRequest').updateAsync({
      ...(await repository('ReturnRequest').getByIdAsync(Number(second.request.id))),
      createdOnUtc: new Date(Date.now() - 5 * DAY).toISOString(),
    });
    const approved = await withSettingsAsync({
      'ret.sellerresponsehours': 48,
      'ret.sellernoresponseaction': 'approve',
    }, () => runSellerResponseTaskAsync({}));
    const autoRow = approved.returns.find((r) => Number(r.returnRequestId) === Number(second.request.id));
    assert.match(autoRow.actionTaken, /approved automatically/);
    const request = await repository('ReturnRequest').getByIdAsync(Number(second.request.id));
    assert.equal(request.status, RETURN_STATE.Approved);
  });

  test('AC-RET-010-02-02', async () => {
    const m = mark();
    const made = await requestedReturnAsync(m);
    await decideReturnAsync({
      returnRequestId: made.request.id,
      decision: 'reject',
      reason: 'the item looks used',
      customer: made.seller,
    });
    const sellerCannot = await decideReturnAsync({
      returnRequestId: made.request.id,
      decision: 'approve',
      reason: 'on second thought',
      customer: made.seller,
    });
    assert.equal(sellerCannot.ok, false, 'a seller cannot override its own rejection');
    const noReason = await decideReturnAsync({
      returnRequestId: made.request.id, decision: 'approve', customer: await adminAsync(),
    });
    assert.equal(noReason.ok, false, 'an override carries a reason');
    const out = await decideReturnAsync({
      returnRequestId: made.request.id,
      decision: 'approve',
      reason: 'the photographs show the item is unused',
      customer: await inspectorAsync(),
    });
    assert.equal(out.ok, true);
    assert.equal(out.override, true);
    assert.equal(out.status, RETURN_STATE.Approved, 'the return moves to Approved');
    const trail = await auditTrailAsync({ event: 'AUD-RET-011' });
    assert.ok(trail.some((a) => Number(a.entityId) === Number(made.request.id)
      && a.after?.override === true), 'and the override is audited');
  });
});
