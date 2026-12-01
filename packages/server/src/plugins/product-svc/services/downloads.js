// PRD-SVC-007 Digital products and downloads (held by PO-REC-v8). Implementation: Configuration -
// no code change. Every rule here is the native 5.00.1 one (BR-SVC-050), so this module reads the
// native Product and OrderItem fields and adds nothing of its own:
//   activation when paid or manually, maximum count, expiry from the paid date (when paid) or the
//   order date (manual), the user agreement, and the owner check when
//   CustomerSettings.DownloadableProductsValidateUser is on.
//
// The file itself is served by the one SEC-002 download filter; SVC supplies the access rule as a
// provider (IC-SEC-05) rather than registering a filter of its own.

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { getSettingAsync } from '../../../core/settings.js';
import { registerProvider } from '../../../core/providers.js';

const now = () => new Date().toISOString();
const orderRepo = () => repository('Order');
const itemRepo = () => repository('OrderItem');
const productRepo = () => repository('Product');
const agreementRepo = () => repository('UserAgreementAcceptance');

export const HELD_LABEL = 'Prototype default - decision PO-REC-v8 pending';

/** The native activation types. */
export const ACTIVATION = { WhenOrderIsPaid: 'WhenOrderIsPaid', Manually: 'Manually' };

/** The native resource keys this feature shows, so no text is matched. */
export const NATIVE_KEYS = {
  reachedMaximum: 'DownloadableProducts.ReachedMaximumNumber',
  expired: 'DownloadableProducts.Expired',
  notAllowed: 'DownloadableProducts.NotAllowed',
  userAgreement: 'DownloadableProducts.UserAgreement',
};

/**
 * OrderService.IsDownloadAllowedAsync as 5.00.1 writes it: the order must be Paid (or the item
 * activated manually), the maximum must not be reached and the expiry must not have passed.
 */
export async function downloadAllowedAsync({
  orderItemId, requesterCustomerId = null, storeId = 1,
}) {
  const item = await itemRepo().getByIdAsync(Number(orderItemId));
  if (!item) return { allowed: false, reason: 'no such order line' };
  const order = await orderRepo().getByIdAsync(Number(item.orderId));
  const product = await productRepo().getByIdAsync(Number(item.productId));
  if (!order || !product) return { allowed: false, reason: 'no such order or product' };
  if (product.isDownload !== true) {
    return { allowed: false, reason: 'that product is not downloadable', native: true };
  }
  const activation = product.downloadActivationType ?? ACTIVATION.WhenOrderIsPaid;

  // AC-SVC-007-02-04: the owner check, when the native setting is on
  const validateUser = await getSettingAsync('customersettings.downloadableproductsvalidateuser', storeId, false);
  if (validateUser === true && requesterCustomerId !== null
    && Number(order.customerId) !== Number(requesterCustomerId)) {
    return {
      allowed: false,
      reason: 'the download belongs to another customer',
      key: NATIVE_KEYS.notAllowed,
      setting: 'customersettings.downloadableproductsvalidateuser',
      native: true,
    };
  }

  // AC-SVC-007-01-01 and 01-02: activation
  if (activation === ACTIVATION.WhenOrderIsPaid && order.paymentStatus !== 'Paid') {
    return { allowed: false, reason: 'the order is not paid yet', activation, native: true };
  }
  if (activation === ACTIVATION.Manually && item.isDownloadActivated !== true) {
    return {
      allowed: false, reason: 'an administrator has not activated this item', activation, native: true,
    };
  }

  // AC-SVC-007-02-01: the maximum
  if (product.unlimitedDownloads !== true) {
    const max = Number(product.maxNumberOfDownloads ?? 0);
    if (max > 0 && Number(item.downloadCount ?? 0) >= max) {
      return {
        allowed: false,
        reason: `the maximum of ${max} downloads has been reached`,
        key: NATIVE_KEYS.reachedMaximum,
        downloadCount: Number(item.downloadCount ?? 0),
        maxNumberOfDownloads: max,
        native: true,
      };
    }
  }

  // AC-SVC-007-02-02: the expiry, counted from the paid date or the order date
  const days = product.downloadExpirationDays ?? null;
  if (days !== null && days !== undefined) {
    const from = activation === ACTIVATION.WhenOrderIsPaid
      ? (order.paidDateUtc ?? order.createdOnUtc)
      : order.createdOnUtc;
    const expiresOn = new Date(new Date(from).getTime() + Number(days) * 86400000);
    if (expiresOn < new Date()) {
      return {
        allowed: false,
        reason: 'the download period has ended',
        key: NATIVE_KEYS.expired,
        countedFrom: activation === ACTIVATION.WhenOrderIsPaid ? 'the paid date' : 'the order date',
        expiresOnUtc: expiresOn.toISOString(),
        native: true,
      };
    }
  }

  // AC-SVC-007-02-03: the user agreement must be accepted first
  if (product.hasUserAgreement === true) {
    const accepted = await agreementRepo().getOneAsync((a) => Number(a.orderItemId) === Number(orderItemId)
      && Number(a.customerId) === Number(order.customerId));
    if (!accepted) {
      return {
        allowed: false,
        agreementRequired: true,
        reason: 'the user agreement has not been accepted',
        key: NATIVE_KEYS.userAgreement,
        agreementText: product.userAgreementText ?? null,
        native: true,
      };
    }
  }
  return {
    allowed: true,
    activation,
    downloadId: product.downloadId ?? null,
    native: 'OrderService.IsDownloadAllowedAsync',
    rule: 'BR-SVC-050',
  };
}

/** AC-SVC-007-02-03: the shopper accepts the agreement before the file is served. */
export async function acceptUserAgreementAsync({ orderItemId, customer = null }) {
  const item = await itemRepo().getByIdAsync(Number(orderItemId));
  if (!item) return { ok: false, message: 'no such order line' };
  const order = await orderRepo().getByIdAsync(Number(item.orderId));
  if (customer?.id && Number(order?.customerId) !== Number(customer.id)) {
    return { ok: false, denied: true, message: 'that order belongs to another customer' };
  }
  const saved = await agreementRepo().insertAsync({
    orderItemId: Number(orderItemId),
    customerId: order.customerId,
    acceptedOnUtc: now(),
  });
  return { ok: true, acceptance: saved, native: 'Product.HasUserAgreement' };
}

/** The native download, which counts one use. */
export async function recordDownloadAsync({
  orderItemId, requesterCustomerId = null, storeId = 1,
}) {
  const allowed = await downloadAllowedAsync({ orderItemId, requesterCustomerId, storeId });
  if (allowed.allowed !== true) return { ok: false, ...allowed };
  const item = await itemRepo().getByIdAsync(Number(orderItemId));
  const saved = await itemRepo().updateAsync({
    ...item, downloadCount: Number(item.downloadCount ?? 0) + 1,
  });
  return {
    ok: true, downloadCount: saved.downloadCount, served: true, downloadId: allowed.downloadId,
  };
}

/**
 * AC-SVC-007-01-02: an administrator activates a manually activated item, and only that order line
 * becomes downloadable (native Admin OrderController.ActivateDownloadItem).
 */
export async function activateDownloadAsync({
  orderItemId, activate = true, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync('Orders.OrdersCreateEditDelete', customer)) {
    return {
      ok: false, denied: true, permission: 'Orders.OrdersCreateEditDelete', nothingChanged: true,
    };
  }
  const item = await itemRepo().getByIdAsync(Number(orderItemId));
  if (!item) return { ok: false, message: 'no such order line' };
  const saved = await itemRepo().updateAsync({ ...item, isDownloadActivated: activate === true });
  return {
    ok: true,
    orderItemId: saved.id,
    isDownloadActivated: saved.isDownloadActivated,
    thisLineOnly: true,
    native: 'OrderItem.IsDownloadActivated',
  };
}

/**
 * AC-SVC-007-03-01: a licence file uploaded for an order line is available for that line only,
 * under the same rules (native OrderItem.LicenseDownloadId).
 */
export async function attachLicenceAsync({
  orderItemId, licenseDownloadId, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync('Orders.OrdersCreateEditDelete', customer)) {
    return {
      ok: false, denied: true, permission: 'Orders.OrdersCreateEditDelete', nothingChanged: true,
    };
  }
  const item = await itemRepo().getByIdAsync(Number(orderItemId));
  if (!item) return { ok: false, message: 'no such order line' };
  const saved = await itemRepo().updateAsync({
    ...item, licenseDownloadId: Number(licenseDownloadId),
  });
  return {
    ok: true, orderItemId: saved.id, licenseDownloadId: saved.licenseDownloadId, thisLineOnly: true,
  };
}

export async function licenceAllowedAsync({ orderItemId, requesterCustomerId = null, storeId = 1 }) {
  const item = await itemRepo().getByIdAsync(Number(orderItemId));
  if (!item?.licenseDownloadId) return { allowed: false, reason: 'no licence file on that line' };
  const base = await downloadAllowedAsync({ orderItemId, requesterCustomerId, storeId });
  return {
    ...base,
    licenseDownloadId: item.licenseDownloadId,
    sameRules: true,
    native: 'OrderItem.LicenseDownloadId',
  };
}

/**
 * AC-SVC-007-04-01: the native My account, Downloadable products page - every allowed download
 * with its link - shown when CustomerSettings.HideDownloadableProductsTab is off.
 */
export async function downloadablePageAsync({ customer = null, storeId = 1 }) {
  const hidden = await getSettingAsync('customersettings.hidedownloadableproductstab', storeId, false);
  if (hidden === true) {
    return {
      ok: true,
      tabShown: false,
      setting: 'customersettings.hidedownloadableproductstab',
      rows: [],
      native: 'CustomerController.DownloadableProducts',
    };
  }
  if (!customer?.id) return { ok: false, message: 'sign in to see your downloads' };
  const orders = await orderRepo().getAllAsync((o) => Number(o.customerId) === Number(customer.id));
  const rows = [];
  for (const order of orders) {
    // eslint-disable-next-line no-await-in-loop
    const items = await itemRepo().getAllAsync((i) => Number(i.orderId) === Number(order.id));
    for (const item of items) {
      // eslint-disable-next-line no-await-in-loop
      const product = await productRepo().getByIdAsync(Number(item.productId));
      if (product?.isDownload !== true) continue;
      // eslint-disable-next-line no-await-in-loop
      const allowed = await downloadAllowedAsync({
        orderItemId: item.id, requesterCustomerId: customer.id, storeId,
      });
      rows.push({
        orderId: order.id,
        orderItemId: item.id,
        product: product.name,
        orderedOnUtc: order.createdOnUtc,
        allowed: allowed.allowed === true,
        reason: allowed.allowed === true ? null : allowed.reason,
        link: allowed.allowed === true ? `/download/${item.id}` : null,
        licenceLink: item.licenseDownloadId ? `/download/licence/${item.id}` : null,
        downloadCount: Number(item.downloadCount ?? 0),
      });
    }
  }
  return {
    ok: true,
    tabShown: true,
    rows,
    allowed: rows.filter((r) => r.allowed).length,
    native: 'CustomerController.DownloadableProducts',
    held: { decision: 'PO-REC-v8', label: HELD_LABEL },
  };
}

/**
 * The download-access rule SVC supplies to the one SEC-002 filter (IC-SEC-05). SVC registers no
 * download filter of its own (SINGLE-FILTER).
 */
export function registerDownloadRule() {
  return registerProvider('IC-SEC-05', {
    area: 'SVC',
    feature: 'PRD-SVC-007',
    name: 'a downloadable product file or a licence file on an order line',
    fn: async ({ downloadGuid, requester = null }) => {
      const product = await productRepo().getOneAsync((p) => p.isDownload === true
        && p.downloadGuid === downloadGuid);
      const item = product
        ? null
        : await itemRepo().getOneAsync((i) => i.licenseDownloadGuid === downloadGuid);
      if (!product && !item) return { claimed: false };
      if ((requester?.roles ?? []).includes('Administrators')) {
        return { claimed: true, allowed: true, why: 'an administrator may open any order file' };
      }
      const lines = product
        ? await itemRepo().getAllAsync((i) => Number(i.productId) === Number(product.id))
        : [item];
      for (const line of lines) {
        // eslint-disable-next-line no-await-in-loop
        const allowed = await downloadAllowedAsync({
          orderItemId: line.id, requesterCustomerId: requester?.id ?? null,
        });
        if (allowed.allowed === true) {
          return {
            claimed: true, allowed: true, orderItemId: line.id, rule: 'BR-SVC-050',
          };
        }
      }
      return {
        claimed: true,
        allowed: false,
        why: 'the native download rules do not allow this file for this customer',
        rule: 'BR-SVC-050',
      };
    },
  });
}
