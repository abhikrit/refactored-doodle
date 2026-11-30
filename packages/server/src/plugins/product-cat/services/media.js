// PRD-CAT-016 product media: several pictures, videos, zoom, a 360-degree set, PDF brochures and
// one 3D model per product.
//
// BR-CAT-003: the file types and byte sizes are the ADM-008 upload policy's, in the contexts the
// native actions post to - product-picture, admin-download for a brochure and product-3d-object
// for a model. Native behaviour kept: an image larger than mediasettings.maximumimagesize pixels
// is resized, not refused.

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { getSettingAsync } from '../../../core/settings.js';
import { checkUploadAsync } from '../../product-adm/services/uploads.js';

const now = () => new Date().toISOString();
const pictureRepo = () => repository('Picture');
const productPictureRepo = () => repository('ProductPicture');
const videoRepo = () => repository('ProductVideo');
const spinRepo = () => repository('Product360Set');
const brochureRepo = () => repository('ProductBrochure');
const objectRepo = () => repository('Product3dObject');

export const MEDIA_CONTEXT = {
  picture: 'product-picture',
  download: 'admin-download',
  object3d: 'product-3d-object',
};

/**
 * AC-CAT-016-02-01: an image above mediasettings.maximumimagesize pixels is resized to that
 * maximum, which is the native ValidatePictureAsync behaviour, not a refusal.
 */
export async function addPictureAsync({
  productId, fileName, contentType = null, bytes = null, widthPixels = null, heightPixels = null,
  altAttribute = null, customer = null, storeId = 1,
}) {
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const checked = await checkUploadAsync({
    contextCode: MEDIA_CONTEXT.picture,
    fileName,
    contentType,
    bytes: bytes ?? Buffer.alloc(0),
    actor: customer?.email ?? 'catalogue staff',
  });
  if (checked.ok !== true) {
    return {
      ok: false,
      refused: true,
      refusedByUploadPolicy: true,
      messageKey: checked.messageKey,
      message: checked.message,
      pictureCreated: false,
      owner: 'PRD-ADM-008',
      rule: 'BR-CAT-003',
    };
  }
  const maximum = await getSettingAsync('mediasettings.maximumimagesize', storeId);
  let width = widthPixels === null ? null : Number(widthPixels);
  let height = heightPixels === null ? null : Number(heightPixels);
  let resized = false;
  if (maximum !== undefined && maximum !== null && width !== null && height !== null) {
    const largest = Math.max(width, height);
    if (largest > Number(maximum)) {
      const factor = Number(maximum) / largest;
      width = Math.round(width * factor);
      height = Math.round(height * factor);
      resized = true;
    }
  }
  const picture = await pictureRepo().insertAsync({
    mimeType: contentType,
    seoFilename: fileName,
    altAttribute: altAttribute ?? product.name,
    widthPixels: width,
    heightPixels: height,
    isNew: false,
    createdOnUtc: now(),
  });
  const existing = await productPictureRepo()
    .getAllAsync((p) => Number(p.productId) === Number(productId));
  const link = await productPictureRepo().insertAsync({
    productId: Number(productId),
    pictureId: picture.id,
    displayOrder: existing.length,
  });
  return {
    ok: true,
    picture,
    productPicture: link,
    pictureCreated: true,
    resized,
    maximumImageSize: maximum ?? null,
    maximumStated: maximum !== undefined && maximum !== null,
    refusedForSize: false,
    note: resized ? 'the picture was resized to the maximum, as nopCommerce does' : null,
  };
}

export async function addVideoAsync({
  productId, embedHtml, displayOrder = 0, storeId = 1,
}) {
  if (!embedHtml) return { ok: false, message: 'a video carries its embed code' };
  const saved = await videoRepo().insertAsync({
    productId: Number(productId),
    videoUrl: embedHtml,
    displayOrder: Number(displayOrder),
    storeId: Number(storeId),
    createdOnUtc: now(),
  });
  return { ok: true, video: saved };
}

export async function save360SetAsync({
  productId, pictureIds = [], storeId = 1,
}) {
  if (pictureIds.length < 2) return { ok: false, message: 'a 360-degree view needs at least two pictures' };
  const existing = await spinRepo().getOneAsync((s) => Number(s.productId) === Number(productId));
  const row = {
    productId: Number(productId),
    pictureIds: pictureIds.map(Number),
    widgetZone: 'productdetails_after_pictures',
    storeId: Number(storeId),
  };
  const saved = existing
    ? await spinRepo().updateAsync({ ...existing, ...row })
    : await spinRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, set: saved, widgetZone: row.widgetZone };
}

/**
 * AC-CAT-016-02-02: a brochure is an admin download, so a file of the wrong type or above the
 * size is refused by the ADM-008 policy and no Download row is written.
 */
export async function addBrochureAsync({
  productId, title, fileName, contentType = null, bytes = null, customer = null, storeId = 1,
}) {
  const checked = await checkUploadAsync({
    contextCode: MEDIA_CONTEXT.download,
    fileName,
    contentType,
    bytes: bytes ?? Buffer.alloc(0),
    actor: customer?.email ?? 'catalogue staff',
  });
  if (checked.ok !== true) {
    return {
      ok: false,
      refused: true,
      refusedByUploadPolicy: true,
      messageKey: checked.messageKey,
      message: checked.message,
      downloadCreated: false,
      owner: 'PRD-ADM-008',
      rule: 'BR-CAT-003',
    };
  }
  const download = await repository('Download').insertAsync({
    downloadGuid: `brochure-${productId}-${Date.now()}`,
    contentType,
    filename: fileName,
    extension: fileName.includes('.') ? `.${fileName.split('.').pop()}` : null,
    bytes: bytes ? Buffer.byteLength(bytes) : 0,
    isNew: false,
    createdOnUtc: now(),
  });
  const saved = await brochureRepo().insertAsync({
    productId: Number(productId),
    title: title ?? fileName,
    downloadId: download.id,
    storeId: Number(storeId),
    createdOnUtc: now(),
  });
  return {
    ok: true, brochure: saved, download, downloadCreated: true,
  };
}

/**
 * AC-CAT-016-01-05 and 02-03: one 3D model per product, .glb only and inside the native size
 * limit; a seller may upload one only where the native vendor setting allows it and the product is
 * the seller's own. The ADM-008 policy applies to this action too.
 */
export async function save3dObjectAsync({
  productId, fileName, contentType = null, bytes = null, previewPictureId = null, altText = null,
  customer = null, storeId = 1,
}) {
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  if (customer?.vendorId) {
    if (Number(product.vendorId) !== Number(customer.vendorId)) {
      return {
        ok: false, denied: true, message: 'a seller may add a model only to its own product', native: true,
      };
    }
    const allowed = await getSettingAsync('vendorsettings.allowvendorstoupload3dobjects', storeId);
    if (allowed !== true) {
      return {
        ok: false,
        refused: true,
        setting: 'vendorsettings.allowvendorstoupload3dobjects',
        message: 'sellers may not add 3D models in this shop',
        native: true,
      };
    }
  }
  const checked = await checkUploadAsync({
    contextCode: MEDIA_CONTEXT.object3d,
    fileName,
    contentType,
    bytes: bytes ?? Buffer.alloc(0),
    actor: customer?.email ?? 'catalogue staff',
  });
  if (checked.ok !== true) {
    return {
      ok: false,
      refused: true,
      refusedByUploadPolicy: true,
      messageKey: checked.messageKey,
      message: checked.message,
      objectCreated: false,
      owner: 'PRD-ADM-008',
      rule: 'BR-CAT-003',
    };
  }
  const existing = await objectRepo().getOneAsync((o) => Number(o.productId) === Number(productId));
  const row = {
    productId: Number(productId),
    fileName,
    previewPictureId: previewPictureId === null ? null : Number(previewPictureId),
    altText,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await objectRepo().updateAsync({ ...existing, ...row })
    : await objectRepo().insertAsync({ ...row, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-CAT-001',
    area: 'CAT',
    feature: 'PRD-CAT-016',
    entity: 'Product3dObject',
    entityId: saved.id,
    actor: customer?.email ?? 'catalogue staff',
    storeId,
    after: { productId: Number(productId), fileName },
  });
  return {
    ok: true, object: saved, objectCreated: true, onePerProduct: true, replaced: existing !== null,
  };
}

/** What the product page shows, with the native media settings that govern it. */
export async function productMediaAsync({ productId, storeId = 1 }) {
  const links = (await productPictureRepo()
    .getAllAsync((p) => Number(p.productId) === Number(productId)))
    .sort((a, b) => Number(a.displayOrder ?? 0) - Number(b.displayOrder ?? 0));
  const pictures = [];
  for (const link of links) {
    // eslint-disable-next-line no-await-in-loop
    const picture = await pictureRepo().getByIdAsync(Number(link.pictureId));
    if (picture) {
      pictures.push({
        pictureId: picture.id,
        displayOrder: link.displayOrder,
        altAttribute: picture.altAttribute,
        widthPixels: picture.widthPixels ?? null,
        heightPixels: picture.heightPixels ?? null,
        filename: picture.seoFilename,
      });
    }
  }
  const videos = (await videoRepo().getAllAsync((v) => Number(v.productId) === Number(productId)))
    .sort((a, b) => Number(a.displayOrder ?? 0) - Number(b.displayOrder ?? 0));
  const spin = await spinRepo().getOneAsync((s) => Number(s.productId) === Number(productId));
  const brochureRows = await brochureRepo()
    .getAllAsync((b) => Number(b.productId) === Number(productId));
  const brochures = [];
  for (const row of brochureRows) {
    // eslint-disable-next-line no-await-in-loop
    const download = await repository('Download').getByIdAsync(Number(row.downloadId));
    brochures.push({ ...row, downloadGuid: download?.downloadGuid ?? null });
  }
  const object3d = await objectRepo().getOneAsync((o) => Number(o.productId) === Number(productId));
  const zoom = await getSettingAsync('mediasettings.defaultpicturezoomenabled', storeId);
  const iframeWidth = await getSettingAsync('mediasettings.videoiframewidth', storeId);
  const iframeHeight = await getSettingAsync('mediasettings.videoiframeheight', storeId);
  return {
    ok: true,
    pictures,
    thumbnails: pictures.length,
    videos: videos.map((v) => ({
      videoId: v.id,
      embed: v.videoUrl,
      width: iframeWidth ?? null,
      height: iframeHeight ?? null,
    })),
    zoomEnabled: zoom === true,
    zoomSettingStated: zoom !== undefined && zoom !== null,
    spin: spin
      ? { pictureIds: spin.pictureIds, widgetZone: spin.widgetZone, frames: (spin.pictureIds ?? []).length }
      : null,
    brochures: brochures.map((b) => ({
      title: b.title, downloadId: b.downloadId, downloadGuid: b.downloadGuid,
    })),
    object3d: object3d
      ? {
        fileName: object3d.fileName,
        altText: object3d.altText,
        previewPictureId: object3d.previewPictureId,
        viewer: {
          cameraControl: await getSettingAsync('mediasettings.object3dcameracontrolenabled', storeId) ?? null,
          zoom: await getSettingAsync('mediasettings.object3dzoomenabled', storeId) ?? null,
          autoRotate: await getSettingAsync('mediasettings.object3dautorotateenabled', storeId) ?? null,
          lazyLoading: await getSettingAsync('mediasettings.object3dlazyloadingenabled', storeId) ?? null,
        },
      }
      : null,
    orderedBy: 'DisplayOrder',
  };
}
