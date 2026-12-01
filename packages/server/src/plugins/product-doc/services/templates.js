// PRD-DOC-001 document generation: the template library, the token registry (IC-DOC-02), the
// render contract (IC-DOC-01), the formats, the language and right-to-left layout, the branding,
// the watermark and the QR code, and the one override of IPdfService (BR-DOC-001).
//
// PRD-DOC-001 is held by decision DOC-LIB: which rendering library (HTML to PDF, DOCX, images)
// and which QR library to use is not stated in source. The PRD's Proposed option is built: one
// renderer behind IC-DOC-01 that produces the document from the template and the tokens, with the
// bytes of the chosen format. The prototype's renderer writes the laid-out text of the document
// rather than a binary from a PDF library, and every answer carries the label
// "Prototype default - decision DOC-LIB pending".
//
// BR-DOC-002: every template token must exist in a registered token provider; a required token
// without a value stops generation; what is generated is stored in DOC-002.

import { createHash } from 'node:crypto';
import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { providers, registerProvider } from '../../../core/providers.js';
import { NATIVE_TOKENS, TRK_TOKENS } from '../../product-trk/services/email-templates.js';

const now = () => new Date().toISOString();
const templateRepo = () => repository('DocumentTemplate');

export const DOC_LIB_LABEL = 'Prototype default - decision DOC-LIB pending';
export const TEMPLATES_VIEW = 'Documents.Core.Templates.View';
export const TEMPLATES_EDIT = 'Documents.Core.Templates.CreateEditDelete';

/** SM-DOC-05 */
export const TEMPLATE_STATE = { Draft: 'Draft', Active: 'Active', Retired: 'Retired' };

export const FORMATS = ['PDF', 'DOCX', 'PNG', 'HTML'];

/**
 * The document types nopCommerce renders itself through IPdfService. For these, and only these,
 * a missing template means the native rendering is used unchanged (AC-DOC-001-05-04).
 */
export const NATIVELY_RENDERED_TYPES = ['Invoice', 'PackingSlip', 'Order', 'OrderDetails'];

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/* ============================================ IC-DOC-02 the token providers ============= */

/**
 * The native IMessageTokenProvider groups. A template may use any token of these groups without
 * a module provider (AC-DOC-001-01-01).
 */
export const NATIVE_TOKEN_GROUPS = {
  store: ['%Store.Name%', '%Store.URL%', '%Store.Email%', '%Store.CompanyName%', '%Store.CompanyAddress%'],
  order: ['%Order.OrderNumber%', '%Order.OrderId%', '%Order.Total%', '%Order.CreatedOn%', '%Order.Product(s)%', '%Order.BillingAddress%', '%Order.ShippingAddress%', '%Order.PaymentMethod%', '%Order.ShippingMethod%', '%Order.VatNumber%'],
  shipment: ['%Shipment.ShipmentNumber%', '%Shipment.TrackingNumber%', '%Shipment.Product(s)%'],
  customer: ['%Customer.FullName%', '%Customer.Email%', '%Customer.Company%', '%Customer.VatNumber%'],
  vendor: ['%Vendor.Name%', '%Vendor.Email%'],
  product: ['%Product.Name%', '%Product.Sku%', '%Product.ShortDescription%'],
  giftcard: ['%GiftCard.SenderName%', '%GiftCard.RecipientName%', '%GiftCard.Amount%'],
  returnrequest: ['%ReturnRequest.CustomNumber%', '%ReturnRequest.Product.Quantity%', '%ReturnRequest.Reason%'],
};

export const nativeTokens = () => [
  ...new Set([
    ...Object.values(NATIVE_TOKEN_GROUPS).flat(),
    ...NATIVE_TOKENS,
    ...TRK_TOKENS,
  ]),
];

const registeredProviders = new Map(); // token name -> { area, feature, name }

/**
 * IC-DOC-02 Register token provider: a module names the tokens it supplies and the callback that
 * returns their values. A duplicate token name is refused.
 */
export function registerTokenProvider({
  area, feature, name, tokens = [], fn, entityType = null,
}) {
  for (const token of tokens) {
    const existing = registeredProviders.get(token);
    if (existing && existing.feature !== feature) {
      return {
        ok: false,
        duplicate: token,
        message: `IC-DOC-02: the token ${token} is already supplied by ${existing.feature}`,
      };
    }
  }
  for (const token of tokens) {
    registeredProviders.set(token, {
      area, feature, name, entityType,
    });
  }
  const registration = registerProvider('IC-DOC-02', {
    area, feature, name, fn, tokens, entityType,
  });
  return { ok: true, registered: tokens.length, provider: registration };
}

export const tokenProvidersAsync = async () => [...registeredProviders.entries()]
  .map(([token, who]) => ({ token, ...who }));

export const knownTokens = () => [...nativeTokens(), ...registeredProviders.keys()];

const TOKEN_PATTERN = /%[A-Za-z0-9_.()\s-]+%/g;

export function unknownTokensIn(text) {
  const used = String(text ?? '').match(TOKEN_PATTERN) ?? [];
  const known = new Set(knownTokens());
  return [...new Set(used.filter((t) => !known.has(t)))];
}

/* ================================================ the template library ================== */

/**
 * AC-DOC-001-01-01: a template is saved only when every token it uses is known. The save does not
 * activate it: SM-DOC-05 activates, and activating retires the previous active template.
 */
export async function saveTemplateAsync({
  id = null, code, documentType, language = null, storeId = 1, transactionType = null,
  businessModel = null, vertical = null, subject = null, body = '', lineTable = null,
  formats = ['PDF'], requiredTokens = [], logoPictureId = null, sealPictureId = null,
  signingOfficerDesignation = null, footerColumn1 = null, footerColumn2 = null,
  watermarkText = null, watermarkWhen = null, qrEnabled = false, signRequired = false,
  reviewRequired = false, retentionClass = null, defaultTerms = null, owner = 'PRD-DOC-001',
  customer = null, system = false,
}) {
  if (!system && !await authorizeAsync(TEMPLATES_EDIT, customer)) return denied(TEMPLATES_EDIT);
  if (!code || !documentType) {
    return { ok: false, message: 'a template needs a code and a document type', nothingChanged: true };
  }
  const unknown = [
    ...unknownTokensIn(subject),
    ...unknownTokensIn(body),
    ...unknownTokensIn(JSON.stringify(lineTable ?? '')),
  ];
  if (unknown.length > 0) {
    return {
      ok: false,
      messageKey: 'Doc.TemplateTokenUnknown',
      message: resource('Doc.TemplateTokenUnknown').replace('{0}', unknown.join(', ')),
      unknownTokens: unknown,
      nothingChanged: true,
      rule: 'BR-DOC-002',
    };
  }
  const existing = id !== null
    ? await templateRepo().getByIdAsync(Number(id))
    : await templateRepo().getOneAsync((t) => t.code === code
      && Number(t.storeId ?? storeId) === Number(storeId));
  const row = {
    code,
    documentType,
    language,
    transactionType,
    businessModel,
    vertical,
    subject,
    body,
    lineTable,
    formats: [...new Set(['PDF', ...formats])],
    requiredTokens,
    logoPictureId,
    sealPictureId,
    signingOfficerDesignation,
    footerColumn1,
    footerColumn2,
    watermarkText,
    watermarkWhen,
    qrEnabled: qrEnabled === true,
    signRequired: signRequired === true,
    reviewRequired: reviewRequired === true,
    retentionClass,
    defaultTerms,
    owner,
    status: existing?.status ?? TEMPLATE_STATE.Draft,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await templateRepo().updateAsync({ ...existing, ...row })
    : await templateRepo().insertAsync(row);
  return {
    ok: true,
    template: saved,
    status: saved.status,
    everyTokenKnown: true,
    pdfAlwaysAvailable: saved.formats.includes('PDF'),
    label: DOC_LIB_LABEL,
  };
}

const contentHash = (template) => createHash('sha256')
  .update(JSON.stringify({ subject: template.subject, body: template.body, lineTable: template.lineTable }))
  .digest('hex');

/** SM-DOC-05: activating a template retires the one it replaces. */
export async function activateTemplateAsync({ templateId, customer = null, system = false }) {
  if (!system && !await authorizeAsync(TEMPLATES_EDIT, customer)) return denied(TEMPLATES_EDIT);
  const template = await templateRepo().getByIdAsync(Number(templateId));
  if (!template) return { ok: false, message: 'no such template' };
  const unknown = [...unknownTokensIn(template.subject), ...unknownTokensIn(template.body)];
  if (unknown.length > 0) {
    return {
      ok: false,
      messageKey: 'Doc.TemplateTokenUnknown',
      message: resource('Doc.TemplateTokenUnknown').replace('{0}', unknown.join(', ')),
      nothingChanged: true,
      rule: 'BR-DOC-002',
    };
  }
  // the previous active template of the same purpose: the same document type, transaction type,
  // business model and language. A contract template for bulk never retires the one for retail
  // (AC-ORD-016-05-01), and the formats are a property of the template, not of its purpose.
  const previous = await templateRepo().getOneAsync((t) => t.documentType === template.documentType
    && Number(t.storeId ?? 1) === Number(template.storeId ?? 1)
    && (t.language ?? null) === (template.language ?? null)
    && (t.transactionType ?? null) === (template.transactionType ?? null)
    && (t.businessModel ?? null) === (template.businessModel ?? null)
    && t.status === TEMPLATE_STATE.Active
    && Number(t.id) !== Number(template.id));
  let retired = null;
  if (previous) {
    retired = await templateRepo().updateAsync({
      ...previous, status: TEMPLATE_STATE.Retired, retiredOnUtc: now(),
    });
  }
  const saved = await templateRepo().updateAsync({
    ...template, status: TEMPLATE_STATE.Active, activatedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-DOC-005',
    area: 'DOC',
    feature: 'PRD-DOC-001',
    entity: 'DocumentTemplate',
    entityId: saved.id,
    actor: customer?.email ?? 'the system',
    storeId: saved.storeId,
    before: previous ? { code: previous.code, contentHash: contentHash(previous) } : null,
    after: { code: saved.code, contentHash: contentHash(saved), status: TEMPLATE_STATE.Active },
  });
  return {
    ok: true, template: saved, retired: retired?.code ?? null, status: TEMPLATE_STATE.Active,
  };
}

export async function retireTemplateAsync({ templateId, customer = null, system = false }) {
  if (!system && !await authorizeAsync(TEMPLATES_EDIT, customer)) return denied(TEMPLATES_EDIT);
  const template = await templateRepo().getByIdAsync(Number(templateId));
  if (!template) return { ok: false, message: 'no such template' };
  const saved = await templateRepo().updateAsync({
    ...template, status: TEMPLATE_STATE.Retired, retiredOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-DOC-005',
    area: 'DOC',
    feature: 'PRD-DOC-001',
    entity: 'DocumentTemplate',
    entityId: saved.id,
    actor: customer?.email ?? 'the system',
    storeId: saved.storeId,
    after: { code: saved.code, status: TEMPLATE_STATE.Retired, contentHash: contentHash(saved) },
  });
  const stillActive = await activeTemplateAsync({
    documentType: template.documentType, storeId: template.storeId,
  });
  return {
    ok: true,
    template: saved,
    status: TEMPLATE_STATE.Retired,
    nativeRenderingUsed: stillActive === null,
  };
}

export const templatesAsync = ({ storeId = 1, documentType = null, status = null } = {}) => templateRepo()
  .getAllAsync((t) => Number(t.storeId ?? storeId) === Number(storeId)
    && (documentType === null || t.documentType === documentType)
    && (status === null || t.status === status));

/**
 * AC-DOC-001-03-01: the template in the customer's language, else the one for the store's default
 * language, else one with no language.
 */
export async function activeTemplateAsync({
  documentType, storeId = 1, languageId = null, language = null,
}) {
  const rows = await templateRepo().getAllAsync((t) => t.documentType === documentType
    && Number(t.storeId ?? storeId) === Number(storeId)
    && t.status === TEMPLATE_STATE.Active);
  if (rows.length === 0) return null;
  let code = language;
  if (code === null && languageId !== null) {
    const lang = await repository('Language').getByIdAsync(Number(languageId));
    code = lang?.culture ?? lang?.name ?? null;
  }
  const match = (want) => rows.find((t) => t.language === want) ?? null;
  if (code) {
    const exact = match(code);
    if (exact) return exact;
  }
  const defaultLanguage = (await repository('Language').getAllAsync((l) => l.published !== false))[0] ?? null;
  const storeDefault = defaultLanguage
    ? match(defaultLanguage.culture) ?? match(defaultLanguage.name)
    : null;
  if (storeDefault) return storeDefault;
  return rows.find((t) => t.language === null || t.language === undefined) ?? rows[0];
}

/* ================================================ the tokens of one document =========== */

async function collectTokensAsync({
  documentType, entityType = null, orderId = null, shipmentId = null, customerId = null,
  recordId = null, storeId = 1, extra = {},
}) {
  const collected = {};
  const contributors = [];
  for (const provider of providers('IC-DOC-02')) {
    // eslint-disable-next-line no-await-in-loop
    const answer = await provider.fn({
      documentType, entityType, orderId, shipmentId, customerId, recordId, storeId, ...extra,
    }).catch(() => null);
    if (!answer?.tokens) continue;
    contributors.push({
      area: provider.area ?? null,
      feature: provider.feature ?? null,
      tokens: Object.keys(answer.tokens),
    });
    Object.assign(collected, answer.tokens);
  }
  return { collected, contributors };
}

/** The native token values, as IMessageTokenProvider would produce them. */
async function nativeTokenValuesAsync({ orderId = null, shipmentId = null, customerId = null, storeId = 1 }) {
  const values = {};
  const store = await repository('Store').getByIdAsync(Number(storeId));
  if (store) {
    values['%Store.Name%'] = store.name ?? null;
    values['%Store.URL%'] = store.url ?? null;
  }
  values['%Store.CompanyName%'] = await getSettingAsync('storeinformationsettings.storename', storeId) ?? store?.name ?? null;
  values['%Store.Email%'] = await getSettingAsync('storeinformationsettings.storeowneremail', storeId) ?? null;
  if (orderId !== null) {
    const order = await repository('Order').getByIdAsync(Number(orderId));
    if (order) {
      values['%Order.OrderNumber%'] = order.orderNumber ?? null;
      values['%Order.OrderId%'] = String(order.id);
      values['%Order.Total%'] = order.total ?? null;
      values['%Order.CreatedOn%'] = order.createdOnUtc ?? null;
      values['%Order.PaymentMethod%'] = order.paymentMethodSystemName ?? null;
      values['%Order.ShippingMethod%'] = order.shippingMethod ?? null;
      const items = await repository('OrderItem')
        .getAllAsync((i) => Number(i.orderId) === Number(order.id));
      values['%Order.Product(s)%'] = items.map((i) => ({
        productId: i.productId, quantity: i.quantity, unitPrice: i.unitPrice,
      }));
      if (order.customerId) {
        const buyer = await repository('Customer').getByIdAsync(Number(order.customerId));
        values['%Customer.FullName%'] = buyer
          ? [buyer.firstName, buyer.lastName].filter(Boolean).join(' ') || buyer.email
          : null;
        values['%Customer.Email%'] = buyer?.email ?? order.customerEmail ?? null;
      }
    }
  }
  if (shipmentId !== null) {
    const shipment = await repository('Shipment').getByIdAsync(Number(shipmentId));
    if (shipment) {
      values['%Shipment.ShipmentNumber%'] = String(shipment.id);
      values['%Shipment.TrackingNumber%'] = shipment.trackingNumber ?? null;
      const items = await repository('ShipmentItem')
        .getAllAsync((i) => Number(i.shipmentId) === Number(shipment.id));
      values['%Shipment.Product(s)%'] = items.map((i) => ({
        orderItemId: i.orderItemId, quantity: i.quantity,
      }));
    }
  }
  if (customerId !== null && values['%Customer.Email%'] === undefined) {
    const person = await repository('Customer').getByIdAsync(Number(customerId));
    if (person) {
      values['%Customer.FullName%'] = [person.firstName, person.lastName].filter(Boolean).join(' ') || person.email;
      values['%Customer.Email%'] = person.email;
      values['%Customer.Company%'] = person.company ?? null;
    }
  }
  return values;
}

/* ================================================ IC-DOC-01 Generate =================== */

/** ITokenizer.Replace: every token that has a value is replaced in place. */
function replaceTokens(text, values) {
  let out = String(text ?? '');
  for (const [token, value] of Object.entries(values)) {
    if (value === null || value === undefined) continue;
    const printed = typeof value === 'object' ? JSON.stringify(value) : String(value);
    out = out.split(token).join(printed);
  }
  return out;
}

/**
 * The renderer of the prototype. Held by DOC-LIB: no PDF, DOCX or image library is named in the
 * source, so this lays the document out as text and records the format asked for. The bytes are
 * what a reader of the document would see, which is what a prototype can honestly produce.
 */
function layOutDocument({
  template, values, format, rtl, watermark, qr, branding, lines,
}) {
  const header = [
    branding.logo ? `[logo ${branding.logo}]` : null,
    branding.seal ? `[seal ${branding.seal}]` : null,
  ].filter(Boolean).join(' ');
  const bodyText = replaceTokens(template.body, values);
  const lineText = (lines ?? []).map((line) => Object.entries(line)
    .map(([k, v]) => `${k}: ${v}`).join('  ')).join('\n');
  const footer = [branding.footerColumn1, branding.footerColumn2].filter(Boolean).join(' | ');
  const parts = [
    header || null,
    replaceTokens(template.subject ?? '', values) || null,
    bodyText,
    lineText || null,
    branding.signingOfficerDesignation ? `\n${branding.signingOfficerDesignation}` : null,
    qr ? `[QR ${qr.url}]` : null,
    footer || null,
  ].filter(Boolean);
  const text = parts.join('\n\n');
  const page = watermark ? `${text}\n\n[watermark on every page: ${watermark}]` : text;
  return {
    format,
    rightToLeft: rtl,
    text: rtl ? page : page,
    bytes: Buffer.from(page, 'utf8'),
  };
}

/**
 * IC-DOC-01 Generate. AC-DOC-001-01-02, 01-03, 02-01, 03-01, 04-01, 04-02 and 04-03.
 * The result is stored in DOC-002 as a new document or a new version.
 */
export async function generateAsync({
  documentType, templateCode = null, format = 'PDF', language = null, languageId = null,
  storeId = 1, orderId = null, shipmentId = null, customerId = null, vendorId = null,
  entityType = null, entityId = null, number = null, tokens = {}, lines = null,
  retentionClass = null, owner = null, actor = 'the system', state = null, aiGenerated = false,
  reviewRequired = null, customer = null,
}) {
  const template = templateCode !== null
    ? await templateRepo().getOneAsync((t) => t.code === templateCode
      && Number(t.storeId ?? storeId) === Number(storeId))
    : await activeTemplateAsync({
      documentType, storeId, language, languageId,
    });
  if (!template) {
    // AC-DOC-001-05-04: with no active template the native rendering is used, unchanged - but
    // only for the document types nopCommerce renders itself. For a type the product defined
    // there is nothing native to fall back to, so the answer says no template is configured.
    if (NATIVELY_RENDERED_TYPES.includes(documentType)) {
      return {
        ok: true,
        rendered: true,
        nativeRendering: true,
        documentRecordId: null,
        note: 'no active template for this document type and store, so the native nopCommerce rendering is used unchanged',
        label: DOC_LIB_LABEL,
      };
    }
    return {
      ok: false,
      rendered: false,
      noTemplate: true,
      documentType,
      message: `no active template is configured for ${documentType}`,
      nativeRendering: false,
      label: DOC_LIB_LABEL,
    };
  }
  if (!template.formats.includes(format)) {
    return {
      ok: false,
      message: `the template does not offer ${format}`,
      formats: template.formats,
      nothingChanged: true,
    };
  }
  const { collected, contributors } = await collectTokensAsync({
    documentType, entityType, orderId, shipmentId, customerId, recordId: entityId, storeId,
  });
  const native = await nativeTokenValuesAsync({
    orderId, shipmentId, customerId, storeId,
  });
  const values = { ...native, ...collected, ...tokens };

  // AC-DOC-001-01-02: a required token with no value stops generation and stores nothing
  const missing = (template.requiredTokens ?? [])
    .filter((t) => values[t] === undefined || values[t] === null || values[t] === '');
  if (missing.length > 0) {
    return {
      ok: false,
      messageKey: 'Doc.GenerationDataMissing',
      message: resource('Doc.GenerationDataMissing').replace('{0}', missing.join(', ')),
      missingTokens: missing,
      stored: false,
      nothingChanged: true,
      rule: 'BR-DOC-002',
    };
  }

  // AC-DOC-001-03-01: the layout follows the language of the template
  const languageRow = template.language
    ? await repository('Language').getOneAsync((l) => l.culture === template.language
      || l.name === template.language)
    : null;
  const rtl = languageRow?.rtl === true;
  const rtlFont = rtl ? await getSettingAsync('pdfsettings.rtlfontname', storeId) ?? null : null;

  // AC-DOC-001-04-01: the branding
  const branding = {
    logo: template.logoPictureId ?? await getSettingAsync('pdfsettings.logopictureid', storeId) ?? null,
    seal: template.sealPictureId ?? null,
    signingOfficerDesignation: template.signingOfficerDesignation ?? null,
    footerColumn1: documentType === 'Invoice'
      ? template.footerColumn1 ?? await getSettingAsync('pdfsettings.invoicefootertextcolumn1', storeId) ?? null
      : template.footerColumn1 ?? null,
    footerColumn2: documentType === 'Invoice'
      ? template.footerColumn2 ?? await getSettingAsync('pdfsettings.invoicefootertextcolumn2', storeId) ?? null
      : template.footerColumn2 ?? null,
  };

  // AC-DOC-001-04-02: the watermark rule of DOC-003 for this type or state
  const { watermarkForAsync } = await import('./integrity.js');
  const watermark = await watermarkForAsync({
    documentType, state: state ?? (template.reviewRequired ? 'Draft' : 'Final'), storeId, at: 'render',
  });

  const { storeDocumentAsync } = await import('./storage.js');
  // the QR code encodes the verification URL of the document, so the record exists first
  const stored = await storeDocumentAsync({
    documentType,
    number,
    language: template.language ?? null,
    customerId,
    vendorId,
    entityType,
    entityId,
    retentionClass: retentionClass ?? template.retentionClass ?? null,
    reviewRequired: reviewRequired ?? template.reviewRequired === true,
    aiGenerated,
    owner: owner ?? 'PRD-DOC-001',
    actor,
    format,
    bytes: Buffer.from('placeholder', 'utf8'),
    templateCode: template.code,
    storeId,
    customer,
    system: true,
  });
  if (stored.ok !== true) return stored;

  const qr = template.qrEnabled === true
    ? {
      enabled: true,
      url: `/documents/verify/${stored.version.verificationCode}`,
      library: 'not named in source (decision DOC-LIB)',
    }
    : null;

  const laid = layOutDocument({
    template, values, format, rtl, watermark: watermark.text, qr, branding, lines,
  });
  const { replaceVersionContentAsync } = await import('./storage.js');
  const finished = await replaceVersionContentAsync({
    versionId: stored.version.id, bytes: laid.bytes, format, actor,
  });

  return {
    ok: true,
    rendered: true,
    documentRecordId: stored.record.id,
    documentVersionId: stored.version.id,
    versionNumber: stored.version.number,
    templateCode: template.code,
    format,
    formatsOffered: template.formats,
    pdfAlwaysAvailable: template.formats.includes('PDF'),
    language: template.language ?? 'the store default',
    rightToLeft: rtl,
    rtlFontName: rtlFont,
    branding,
    watermark: watermark.text,
    qr,
    tokenProviders: contributors,
    tokensUsed: values,
    text: laid.text,
    hash: finished.version?.hash ?? null,
    storedIn: 'PRD-DOC-002',
    state: stored.record.status,
    label: DOC_LIB_LABEL,
  };
}

/** The renderer every other module reaches through IC-DOC-01. */
export function registerRenderer() {
  return registerProvider('IC-DOC-01', {
    area: 'DOC',
    feature: 'PRD-DOC-001',
    name: 'the document renderer of PRD-DOC-001',
    fn: async (request) => {
      const answer = await generateAsync({
        documentType: request.documentType,
        templateCode: request.templateCode ?? null,
        format: request.format ?? 'PDF',
        language: request.language ?? null,
        storeId: request.storeId ?? 1,
        orderId: request.orderId ?? null,
        shipmentId: request.shipmentId ?? null,
        customerId: request.customerId ?? null,
        entityType: request.entityType ?? null,
        entityId: request.entityId ?? null,
        number: request.number ?? null,
        tokens: request.tokens ?? {},
        lines: request.lines ?? null,
        actor: request.actor ?? 'the calling module',
      });
      return answer;
    },
  });
}

/* ============================================ the IPdfService override (BR-DOC-001) ===== */

/**
 * AC-DOC-001-05-01 and 05-03: the one override of IPdfService. The native entry points keep their
 * shape - PrintOrderToPdfAsync(order, vendor), PrintOrdersToPdfAsync, SaveOrderPdfToDiskAsync,
 * PrintPackagingSlipToPdfAsync - and each renders from the active template, or natively where
 * there is none.
 */
export async function printOrderToPdfAsync({
  orderId, vendorId = null, languageId = null, storeId = 1, documentType = 'Invoice',
  actor = 'the admin order page',
}) {
  const answer = await generateAsync({
    documentType,
    orderId,
    vendorId,
    languageId,
    storeId,
    entityType: 'Order',
    entityId: orderId,
    actor,
  });
  return {
    ...answer,
    vendorParameterKept: true,
    vendorId,
    entryPoint: 'PrintOrderToPdfAsync(order, vendor)',
    override: 'IPdfService',
    owner: 'PRD-DOC-001',
    rule: 'BR-DOC-001',
  };
}

export async function printOrdersToPdfAsync({
  orderIds = [], vendorId = null, storeId = 1,
}) {
  const produced = [];
  for (const orderId of orderIds) {
    // eslint-disable-next-line no-await-in-loop
    produced.push(await printOrderToPdfAsync({ orderId, vendorId, storeId }));
  }
  return {
    ok: produced.every((p) => p.ok === true),
    documents: produced.length,
    entryPoint: 'PrintOrdersToPdfAsync',
    override: 'IPdfService',
  };
}

export async function saveOrderPdfToDiskAsync({ orderId, storeId = 1, event = 'OrderPaid' }) {
  const inCustomerLanguage = await getSettingAsync('ordersettings.generatepdfinvoiceincustomerlanguage', storeId);
  const order = await repository('Order').getByIdAsync(Number(orderId));
  const answer = await printOrderToPdfAsync({
    orderId,
    languageId: inCustomerLanguage === true ? order?.customerLanguageId ?? null : null,
    storeId,
    actor: 'the order e-mail',
  });
  return {
    ...answer,
    attachedTo: `${event} e-mail`,
    entryPoint: 'SaveOrderPdfToDiskAsync',
    inCustomerLanguage: inCustomerLanguage === true,
  };
}

export async function printPackagingSlipToPdfAsync({ shipmentId, storeId = 1 }) {
  const answer = await generateAsync({
    documentType: 'PackingSlip',
    shipmentId,
    storeId,
    entityType: 'Shipment',
    entityId: shipmentId,
    actor: 'the admin shipment page',
  });
  return {
    ...answer,
    entryPoint: 'PrintPackagingSlipToPdfAsync',
    override: 'IPdfService',
    owner: 'PRD-DOC-001',
  };
}

export async function printPackagingSlipsToPdfAsync({ shipmentIds = [], storeId = 1 }) {
  const produced = [];
  for (const shipmentId of shipmentIds) {
    // eslint-disable-next-line no-await-in-loop
    produced.push(await printPackagingSlipToPdfAsync({ shipmentId, storeId }));
  }
  return {
    ok: produced.every((p) => p.ok === true),
    documents: produced.length,
    entryPoint: 'PrintPackagingSlipsToPdfAsync',
  };
}

export const pdfServiceEntryPoints = () => [
  'PrintOrderToPdfAsync', 'PrintOrdersToPdfAsync', 'SaveOrderPdfToDiskAsync',
  'PrintPackagingSlipToPdfAsync', 'PrintPackagingSlipsToPdfAsync',
];
