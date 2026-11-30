// PRD-CAT-018 product questions and answers, PRD-CAT-019 regulatory metadata and certificates,
// PRD-CAT-020 origin and provenance content, PRD-CAT-029 product reviews and ratings,
// PRD-CAT-033 promoted placements with fees and PRD-CAT-035 listing syndication and feeds.
//
// BR-CAT-011: question and answer text goes through the prohibited rules, like a listing.
// BR-CAT-019 and BR-CAT-022: a placement is approved only while a free slot remains for every day
// of its period, checked under ILocker key 'cat-placement-{PlacementTypeId}'.
// The reviews themselves are native: the settings decide who may write one, how many, and whether
// a review waits for approval.

import { repository } from '../../../core/repository.js';
import { withLockAsync } from '../../../core/locker.js';
import { auditAsync } from '../../../core/audit.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { getSettingAsync } from '../../../core/settings.js';
import { resource, sendAsync } from '../../../core/messages.js';
import { publishAsync } from '../../../core/events.js';
import { providers, registerProvider } from '../../../core/providers.js';
import { listingStateAsync, LISTING_STATE } from './products.js';
import { LISTING_PAUSE_REASON, pauseListingAsync } from './moderation.js';
import { checkProhibitedAsync } from './policy.js';

const now = () => new Date().toISOString();
const questionRepo = () => repository('ProductQuestion');
const answerRepo = () => repository('ProductAnswer');
const regulatoryFieldRepo = () => repository('RegulatoryField');
const regulatoryValueRepo = () => repository('ProductRegulatoryValue');
const certificateRepo = () => repository('ProductCertificate');
const complianceRepo = () => repository('ComplianceStatus');
const documentRepo = () => repository('ProvenanceDocument');
const reviewRepo = () => repository('ProductReview');
const helpfulRepo = () => repository('ProductReviewHelpfulness');
const placementTypeRepo = () => repository('PlacementType');
const placementRepo = () => repository('PromotedPlacement');
const feedTargetRepo = () => repository('FeedTarget');
const feedRunRepo = () => repository('FeedRun');
const productRepo = () => repository('Product');

/** SM-CAT-07, for a question or an answer. */
export const QA_STATE = { Submitted: 'Submitted', Published: 'Published', Rejected: 'Rejected' };
/** SM-CAT-09, for a certificate. */
export const CERTIFICATE_STATE = { Valid: 'Valid', ExpiringSoon: 'ExpiringSoon', Expired: 'Expired' };
/** SM-CAT-03, for the compliance status of a regulated listing. */
export const COMPLIANCE_STATE = {
  Pending: 'Pending',
  Validated: 'Validated',
  Flagged: 'Flagged',
  Escalated: 'Escalated',
  Barred: 'Barred',
};
/** SM-CAT-06, for a promoted placement. */
export const PLACEMENT_STATE = {
  Requested: 'Requested',
  Approved: 'Approved',
  Rejected: 'Rejected',
  Active: 'Active',
  Ended: 'Ended',
  Suspended: 'Suspended',
};

export const placementLockKey = (placementTypeId) => `cat-placement-${placementTypeId}`;

/* ============================================== CAT-018 questions and answers === */

/**
 * AC-CAT-018-01-01 and 01-03: a registered shopper's question waits for a moderator; a guest is
 * asked to sign in.
 */
export async function askQuestionAsync({
  productId, text, customer = null, storeId = 1,
}) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const enabled = await getSettingAsync('cat.questions.enabled', storeId);
  if (enabled === false) {
    return {
      ok: false, refused: true, message: 'questions are not switched on for this shop', setting: 'cat.questions.enabled',
    };
  }
  if (!customer?.id) {
    return {
      ok: false,
      signInNeeded: true,
      message: 'Please sign in to ask a question.',
      stored: false,
    };
  }
  if (!text || String(text).trim() === '') return { ok: false, message: 'a question carries its text' };
  // the shop's prohibited rules read question text too (BR-CAT-011)
  const policy = await checkProhibitedAsync({ product: { name: text, fullDescription: text }, storeId });
  if (policy.block === true) {
    return {
      ok: false,
      refused: true,
      messageKey: 'Cat.ProhibitedContent',
      message: policy.blocked[0].message,
      stored: false,
      rule: 'BR-CAT-011',
    };
  }
  const question = await questionRepo().insertAsync({
    productId: Number(productId),
    customerId: customer.id,
    customerEmail: customer.email ?? null,
    text: String(text),
    status: QA_STATE.Submitted,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    question,
    state: QA_STATE.Submitted,
    public: false,
    messageKey: 'Cat.QuestionSubmitted',
    message: resource('Cat.QuestionSubmitted'),
  };
}

/** AC-CAT-018-02-01: the seller's answer, which also waits for a moderator. */
export async function answerQuestionAsync({
  questionId, text, customer = null, storeId = 1,
}) {
  const question = await questionRepo().getByIdAsync(Number(questionId));
  if (!question) return { ok: false, message: 'no such question' };
  if (question.status !== QA_STATE.Published) {
    return { ok: false, message: 'only a published question may be answered', state: question.status };
  }
  const product = await productRepo().getByIdAsync(Number(question.productId));
  if (customer?.vendorId && Number(product.vendorId) !== Number(customer.vendorId)) {
    return { ok: false, denied: true, message: 'a seller answers only questions on its own products' };
  }
  const answer = await answerRepo().insertAsync({
    questionId: Number(questionId),
    productId: Number(question.productId),
    answeredBy: customer?.email ?? 'the seller',
    vendorId: customer?.vendorId ?? null,
    text: String(text),
    status: QA_STATE.Submitted,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true, answer, state: QA_STATE.Submitted, goesToModeration: true,
  };
}

/**
 * AC-CAT-018-03-01 and 01-02: the moderator decides; a published answer tells the person who
 * asked, where there is an address to tell.
 */
export async function moderateQaAsync({
  kind = 'question', id, decision, customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync('Misc.Catalogue.Questions.CreateEditDelete', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Misc.Catalogue.Questions.CreateEditDelete',
      message: 'Access denied: Misc.Catalogue.Questions.CreateEditDelete is required.',
      nothingChanged: true,
    };
  }
  const repo = kind === 'answer' ? answerRepo() : questionRepo();
  const row = await repo.getByIdAsync(Number(id));
  if (!row) return { ok: false, message: `no such ${kind}` };
  if (row.status !== QA_STATE.Submitted) return { ok: false, message: `this ${kind} is ${row.status}` };
  const by = actor ?? customer?.email ?? 'moderator';
  const approved = decision === 'approve';
  const saved = await repo.updateAsync({
    ...row,
    status: approved ? QA_STATE.Published : QA_STATE.Rejected,
    moderatedBy: by,
    moderatedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-CAT-015',
    area: 'CAT',
    feature: 'PRD-CAT-018',
    entity: kind === 'answer' ? 'ProductAnswer' : 'ProductQuestion',
    entityId: saved.id,
    actor: by,
    storeId,
    before: { status: row.status },
    after: { status: saved.status },
  });
  let authorTold = null;
  let sellerTold = null;
  if (kind === 'question' && approved) {
    const product = await productRepo().getByIdAsync(Number(row.productId));
    const vendor = product?.vendorId
      ? await repository('Vendor').getByIdAsync(Number(product.vendorId))
      : null;
    if (vendor?.email) {
      await sendAsync({
        event: 'Catalogue.QuestionPublished.VendorNotification',
        to: vendor.email,
        tokens: { 'Product.Name': product.name, 'Question.Text': row.text },
        feature: 'PRD-CAT-018',
        storeId,
      });
      sellerTold = { to: vendor.email };
    }
  }
  if (kind === 'answer' && approved) {
    const question = await questionRepo().getByIdAsync(Number(row.questionId));
    if (question?.customerEmail) {
      await sendAsync({
        event: 'Catalogue.QuestionAnswered.CustomerNotification',
        to: question.customerEmail,
        tokens: { 'Question.Text': question.text, 'Answer.Text': saved.text },
        feature: 'PRD-CAT-018',
        storeId,
      });
      authorTold = { to: question.customerEmail };
    }
  }
  if (!approved && row.customerEmail) {
    authorTold = { to: row.customerEmail, outcome: QA_STATE.Rejected };
  }
  return {
    ok: true,
    [kind]: saved,
    state: saved.status,
    visibleToShoppers: approved,
    authorTold,
    sellerTold,
    auditEvent: 'AUD-CAT-015',
  };
}

/** What a shopper sees under a product: the published questions with their published answers. */
export async function productQuestionsAsync({ productId, forStaff = false }) {
  const questions = (await questionRepo().getAllAsync((q) => Number(q.productId) === Number(productId)))
    .filter((q) => forStaff === true || q.status === QA_STATE.Published);
  const rows = [];
  for (const question of questions) {
    // eslint-disable-next-line no-await-in-loop
    const answers = (await answerRepo().getAllAsync((a) => Number(a.questionId) === Number(question.id)))
      .filter((a) => forStaff === true || a.status === QA_STATE.Published);
    rows.push({ ...question, answers });
  }
  return { ok: true, questions: rows };
}

export const submittedQaAsync = async ({ storeId = 1 } = {}) => ({
  questions: await questionRepo().getAllAsync((q) => q.status === QA_STATE.Submitted
    && Number(q.storeId) === Number(storeId)),
  answers: await answerRepo().getAllAsync((a) => a.status === QA_STATE.Submitted
    && Number(a.storeId) === Number(storeId)),
});

/* ============================================== CAT-019 the certificates ======= */

/**
 * The regulatory fields a category asks for (register section 6.3: RegulatoryField - CategoryId,
 * Name, IsRequired). They are rows, not product columns, because the product record is the native
 * one and CAT adds nothing to it (BR-CAT-031).
 */
export async function saveRegulatoryFieldAsync({
  id = null, categoryId, name, isRequired = true, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync('Misc.Catalogue.Compliance.CreateEditDelete', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Misc.Catalogue.Compliance.CreateEditDelete',
      message: 'Access denied: Misc.Catalogue.Compliance.CreateEditDelete is required.',
      nothingChanged: true,
    };
  }
  const category = await repository('Category').getByIdAsync(Number(categoryId));
  if (!category) return { ok: false, message: 'no such category' };
  if (!name || String(name).trim() === '') return { ok: false, message: 'a regulatory field carries a name' };
  const existing = id ? await regulatoryFieldRepo().getByIdAsync(Number(id)) : null;
  const row = {
    categoryId: Number(categoryId),
    name: String(name),
    isRequired: isRequired !== false,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await regulatoryFieldRepo().updateAsync({ ...existing, ...row })
    : await regulatoryFieldRepo().insertAsync({ ...row, createdOnUtc: now() });
  // the category carries the mark, the fields carry the detail
  if (category.isRegulated !== true) {
    await repository('Category').updateAsync({ ...category, isRegulated: true });
  }
  return { ok: true, field: saved };
}

export const regulatoryFieldsAsync = ({ categoryId = null } = {}) => regulatoryFieldRepo()
  .getAllAsync((f) => categoryId === null || Number(f.categoryId) === Number(categoryId));

/** The values a listing holds for those fields (register: ProductRegulatoryValue). */
export async function saveRegulatoryValuesAsync({
  productId, values = {}, customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync('Catalog.ProductsCreateEditDelete', customer)
    && !await authorizeAsync('Misc.Catalogue.Compliance.CreateEditDelete', customer)) {
    return { ok: false, denied: true, permission: 'Catalog.ProductsCreateEditDelete' };
  }
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const saved = [];
  for (const [fieldKey, value] of Object.entries(values)) {
    // the key is a field id or a field name
    // eslint-disable-next-line no-await-in-loop
    const field = Number.isNaN(Number(fieldKey))
      ? await regulatoryFieldRepo().getOneAsync((f) => f.name === fieldKey
        && (product.categoryIds ?? []).map(Number).includes(Number(f.categoryId)))
      : await regulatoryFieldRepo().getByIdAsync(Number(fieldKey));
    if (!field) continue;
    // eslint-disable-next-line no-await-in-loop
    const existing = await regulatoryValueRepo().getOneAsync((v) => Number(v.productId) === Number(productId)
      && Number(v.fieldId) === Number(field.id));
    const row = {
      productId: Number(productId), fieldId: Number(field.id), name: field.name, value: String(value),
    };
    // eslint-disable-next-line no-await-in-loop
    const written = existing
      ? await regulatoryValueRepo().updateAsync({ ...existing, ...row })
      : await regulatoryValueRepo().insertAsync({ ...row, createdOnUtc: now() });
    saved.push(written);
  }
  await auditAsync({
    event: 'AUD-CAT-008',
    area: 'CAT',
    feature: 'PRD-CAT-019',
    entity: 'ProductRegulatoryValue',
    entityId: Number(productId),
    actor: actor ?? customer?.email ?? 'catalogue staff',
    storeId,
    after: Object.fromEntries(saved.map((v) => [v.name, v.value])),
  });
  return { ok: true, values: saved, stored: saved.length };
}

export const regulatoryValuesAsync = ({ productId }) => regulatoryValueRepo()
  .getAllAsync((v) => Number(v.productId) === Number(productId));

/**
 * AC-CAT-019-01-02: a certificate with its type, number, issuer, dates and file. A valid-to before
 * the valid-from is refused.
 */
export async function saveCertificateAsync({
  productId, type, number: certificateNumber, issuer, validFromUtc, validToUtc, file = null,
  customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync('Misc.Catalogue.Compliance.CreateEditDelete', customer)
    && !await authorizeAsync('Catalog.ProductsCreateEditDelete', customer)) {
    return { ok: false, denied: true, permission: 'Misc.Catalogue.Compliance.CreateEditDelete' };
  }
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  if (!type || !certificateNumber || !issuer) {
    return { ok: false, message: 'a certificate carries a type, a number and an issuer' };
  }
  if (new Date(validToUtc) < new Date(validFromUtc)) {
    return {
      ok: false,
      refused: true,
      message: 'a certificate cannot stop being valid before it starts',
      nothingSaved: true,
    };
  }
  let downloadId = null;
  if (file) {
    const { checkUploadAsync } = await import('../../product-adm/services/uploads.js');
    const checked = await checkUploadAsync({
      contextCode: 'admin-download',
      fileName: file.fileName,
      contentType: file.contentType ?? null,
      bytes: file.bytes ?? Buffer.alloc(0),
      actor: actor ?? customer?.email ?? 'compliance staff',
    });
    if (checked.ok !== true) {
      return {
        ok: false,
        refused: true,
        refusedByUploadPolicy: true,
        messageKey: checked.messageKey,
        message: checked.message,
        owner: 'PRD-ADM-008',
        rule: 'BR-CAT-003',
      };
    }
    const download = await repository('Download').insertAsync({
      downloadGuid: `certificate-${productId}-${Date.now()}`,
      contentType: file.contentType ?? null,
      filename: file.fileName,
      bytes: file.bytes ? Buffer.byteLength(file.bytes) : 0,
      isNew: false,
      createdOnUtc: now(),
    });
    downloadId = download.id;
  }
  const saved = await certificateRepo().insertAsync({
    productId: Number(productId),
    type,
    number: certificateNumber,
    issuer,
    validFromUtc,
    validToUtc,
    downloadId,
    status: new Date(validToUtc) < new Date() ? CERTIFICATE_STATE.Expired : CERTIFICATE_STATE.Valid,
    warnedOnUtc: null,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  await auditAsync({
    event: 'AUD-CAT-008',
    area: 'CAT',
    feature: 'PRD-CAT-019',
    entity: 'ProductCertificate',
    entityId: saved.id,
    actor: actor ?? customer?.email ?? 'compliance staff',
    storeId,
    after: {
      type, number: certificateNumber, issuer, validToUtc, downloadId,
    },
  });
  return { ok: true, certificate: saved, fileKept: downloadId !== null };
}

export const certificatesAsync = ({ productId }) => certificateRepo()
  .getAllAsync((c) => Number(c.productId) === Number(productId));

/**
 * AC-CAT-019-01-01: what a regulated category asks of a listing. CAT-019 answers the host, so the
 * fields and a valid certificate are part of the mandatory set (BR-CAT-002).
 */
export function registerRegulatoryProvider() {
  return registerProvider('IC-CAT-04', {
    area: 'CAT',
    feature: 'PRD-CAT-019',
    name: 'regulatory fields and certificates',
    kind: 'mandatory-fields',
    fn: async ({ product, storeId = 1 }) => {
      const missing = [];
      const held = product.id ? await regulatoryValuesAsync({ productId: product.id }) : [];
      for (const categoryId of product?.categoryIds ?? []) {
        // eslint-disable-next-line no-await-in-loop
        const category = await repository('Category').getByIdAsync(Number(categoryId));
        if (!category || category.isRegulated !== true) continue;
        // eslint-disable-next-line no-await-in-loop
        const fields = await regulatoryFieldsAsync({ categoryId });
        for (const field of fields) {
          if (field.isRequired !== true) continue;
          const value = held.find((v) => Number(v.fieldId) === Number(field.id))?.value;
          if (value === undefined || value === null || String(value).trim() === '') missing.push(field.name);
        }
        // eslint-disable-next-line no-await-in-loop
        const certificates = product.id ? await certificatesAsync({ productId: product.id }) : [];
        const valid = certificates.some((c) => c.status !== CERTIFICATE_STATE.Expired
          && new Date(c.validToUtc) >= new Date());
        if (!valid) missing.push('a valid certificate');
      }
      // a barred listing may not be submitted at all (SM-CAT-03)
      const compliance = product.id
        ? await complianceRepo().getOneAsync((c) => Number(c.productId) === Number(product.id))
        : null;
      if (compliance?.status === COMPLIANCE_STATE.Barred) missing.push('a compliance status that is not barred');
      return { missing, storeId };
    },
  });
}

/** Who hears about a certificate: its seller and the shop's compliance staff (§13). */
async function tellAboutCertificateAsync({
  certificate, event, days, storeId = 1,
}) {
  const product = await productRepo().getByIdAsync(Number(certificate.productId));
  const to = [];
  if (product?.vendorId) {
    const vendor = await repository('Vendor').getByIdAsync(Number(product.vendorId));
    if (vendor?.email) to.push(vendor.email);
  }
  const staff = (await repository('Customer').getAllAsync((c) => c.deleted !== true))
    .filter((c) => (c.roles ?? []).some((r) => ['Compliance', 'Administrators'].includes(String(r))));
  for (const member of staff) if (member.email) to.push(member.email);
  for (const address of [...new Set(to)]) {
    // eslint-disable-next-line no-await-in-loop
    await sendAsync({
      event: `${event}.Notification`,
      to: address,
      tokens: {
        'Product.Name': product?.name ?? '',
        'Certificate.Type': certificate.type,
        'Certificate.Number': certificate.number,
        'Certificate.ValidTo': String(certificate.validToUtc).slice(0, 10),
        'Certificate.Days': String(days),
      },
      feature: 'PRD-CAT-019',
      storeId,
    });
  }
  return { to: [...new Set(to)], event: `${event}.Notification` };
}

/**
 * AC-CAT-019-02-01 and 02-02: the daily task. A certificate inside the warning period tells its
 * seller and compliance staff once; an expired one pauses the listing where the category says so.
 */
export async function runCertificateTaskAsync({ storeId = 1, at = new Date() }) {
  const warningDays = await getSettingAsync('cat.certificates.warningdays', storeId);
  const certificates = await certificateRepo().getAllAsync((c) => Number(c.storeId) === Number(storeId));
  const warned = [];
  const expired = [];
  const paused = [];
  for (const certificate of certificates) {
    const validTo = new Date(certificate.validToUtc);
    if (validTo < at) {
      // eslint-disable-next-line no-await-in-loop
      const saved = await certificateRepo().updateAsync({
        ...certificate, status: CERTIFICATE_STATE.Expired,
      });
      expired.push(saved.id);
      // eslint-disable-next-line no-await-in-loop
      await tellAboutCertificateAsync({
        certificate: saved, event: 'Catalogue.CertificateExpired', days: 0, storeId,
      });
      // eslint-disable-next-line no-await-in-loop
      const product = await productRepo().getByIdAsync(Number(certificate.productId));
      if (!product) continue;
      let autoHide = false;
      for (const categoryId of product.categoryIds ?? []) {
        // eslint-disable-next-line no-await-in-loop
        const category = await repository('Category').getByIdAsync(Number(categoryId));
        if (category?.certificateAutoHide === true) autoHide = true;
      }
      // eslint-disable-next-line no-await-in-loop
      const state = await listingStateAsync(product.id);
      if (autoHide && (state?.state === LISTING_STATE.Published)) {
        // eslint-disable-next-line no-await-in-loop
        const stopped = await pauseListingAsync({
          productId: product.id,
          reason: LISTING_PAUSE_REASON.CertificateExpired,
          actor: 'system (certificates)',
          storeId,
          system: true,
        });
        if (stopped.ok === true) {
          paused.push(product.id);
          // eslint-disable-next-line no-await-in-loop
          await auditAsync({
            event: 'AUD-CAT-008',
            area: 'CAT',
            feature: 'PRD-CAT-019',
            entity: 'ProductCertificate',
            entityId: certificate.id,
            actor: 'system (certificates)',
            storeId,
            before: { status: certificate.status },
            after: { status: CERTIFICATE_STATE.Expired, listingPaused: product.id },
          });
        }
      }
      continue;
    }
    if (warningDays === undefined || warningDays === null) continue;
    const days = Math.ceil((validTo - at) / 86400000);
    if (days > Number(warningDays)) continue;
    if (certificate.warnedOnUtc) continue; // once per certificate
    // eslint-disable-next-line no-await-in-loop
    await certificateRepo().updateAsync({
      ...certificate, status: CERTIFICATE_STATE.ExpiringSoon, warnedOnUtc: now(),
    });
    // eslint-disable-next-line no-await-in-loop
    const told = await tellAboutCertificateAsync({
      certificate, event: 'Catalogue.CertificateExpiring', days, storeId,
    });
    warned.push({ certificateId: certificate.id, days, told });
  }
  return {
    ok: true,
    warned,
    expired,
    paused,
    warningDaysStated: warningDays !== undefined && warningDays !== null,
    note: warningDays === undefined || warningDays === null
      ? 'how long before a certificate expires the shop warns is a client value with no default (cat.certificates.warningdays)'
      : null,
  };
}

/** AC-CAT-019-03-01: the compliance status of a regulated listing (SM-CAT-03). */
export async function setComplianceStatusAsync({
  productId, status, reason = null, customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync('Misc.Catalogue.Compliance.CreateEditDelete', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Misc.Catalogue.Compliance.CreateEditDelete',
      message: 'Access denied: Misc.Catalogue.Compliance.CreateEditDelete is required.',
      nothingChanged: true,
    };
  }
  if (!Object.values(COMPLIANCE_STATE).includes(status)) {
    return { ok: false, message: `${status} is not a compliance status` };
  }
  const allowed = {
    [COMPLIANCE_STATE.Pending]: [COMPLIANCE_STATE.Validated, COMPLIANCE_STATE.Flagged],
    [COMPLIANCE_STATE.Validated]: [COMPLIANCE_STATE.Flagged],
    [COMPLIANCE_STATE.Flagged]: [COMPLIANCE_STATE.Escalated, COMPLIANCE_STATE.Validated, COMPLIANCE_STATE.Barred],
    [COMPLIANCE_STATE.Escalated]: [COMPLIANCE_STATE.Validated, COMPLIANCE_STATE.Barred],
    [COMPLIANCE_STATE.Barred]: [],
  };
  const existing = await complianceRepo().getOneAsync((c) => Number(c.productId) === Number(productId));
  const from = existing?.status ?? COMPLIANCE_STATE.Pending;
  if (existing && !allowed[from].includes(status)) {
    return {
      ok: false,
      refused: true,
      message: `a listing does not go from ${from} to ${status}`,
      state: from,
      nothingChanged: true,
    };
  }
  if ([COMPLIANCE_STATE.Flagged, COMPLIANCE_STATE.Barred].includes(status)
    && (reason === null || String(reason).trim() === '')) {
    return {
      ok: false,
      refused: true,
      messageKey: 'Cat.ReasonRequired',
      message: resource('Cat.ReasonRequired'),
      nothingChanged: true,
    };
  }
  const by = actor ?? customer?.email ?? 'compliance staff';
  const row = {
    productId: Number(productId),
    status,
    reason,
    changedBy: by,
    changedOnUtc: now(),
    storeId: Number(storeId),
  };
  const saved = existing
    ? await complianceRepo().updateAsync({ ...existing, ...row })
    : await complianceRepo().insertAsync({ ...row, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-CAT-008',
    area: 'CAT',
    feature: 'PRD-CAT-019',
    entity: 'ComplianceStatus',
    entityId: saved.id,
    actor: by,
    storeId,
    before: existing ? { status: from } : null,
    after: { status, reason },
  });
  let withdrawn = null;
  if (status === COMPLIANCE_STATE.Barred) {
    const { withdrawListingAsync } = await import('./policy.js');
    const state = await listingStateAsync(productId);
    if ([LISTING_STATE.Published, LISTING_STATE.Paused].includes(state?.state)) {
      withdrawn = await withdrawListingAsync({
        productId, reason, customer, actor: by, storeId, source: 'a barred compliance status',
      });
    }
  }
  return {
    ok: true,
    complianceStatus: saved,
    state: status,
    maySubmit: status !== COMPLIANCE_STATE.Barred,
    withdrawn,
  };
}

export const complianceStatusAsync = ({ productId }) => complianceRepo()
  .getOneAsync((c) => Number(c.productId) === Number(productId));

/* ============================================== CAT-020 the provenance ======== */

/**
 * AC-CAT-020-01-01 and 01-02: the producer behind a product, with its page and its story.
 */
export async function provenanceViewAsync({ productId, storeId = 1 }) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const producer = product.manufacturerId
    ? await repository('Manufacturer').getByIdAsync(Number(product.manufacturerId))
    : null;
  const story = producer?.storyTopicSystemName
    ? await repository('Topic').getOneAsync((t) => t.systemName === producer.storyTopicSystemName
      && t.published === true)
    : null;
  const documents = (await documentRepo().getAllAsync((d) => Number(d.productId) === Number(productId)
    || (producer && Number(d.manufacturerId) === Number(producer.id))))
    .filter((d) => d.internal !== true);
  const products = producer
    ? (await productRepo().getAllAsync((p) => Number(p.manufacturerId) === Number(producer.id)
      && p.published === true)).map((p) => ({ id: p.id, name: p.name }))
    : [];
  return {
    ok: true,
    producer: producer
      ? {
        id: producer.id,
        name: producer.name,
        description: producer.description ?? null,
        pictureId: producer.pictureId ?? null,
        link: `/manufacturer/${producer.id}`,
        products,
      }
      : null,
    story: story ? { systemName: story.systemName, title: story.title, url: `/t/${story.systemName}` } : null,
    documents: documents.map((d) => ({
      id: d.id, title: d.title, downloadId: d.downloadId, kind: d.kind ?? 'proof of origin',
    })),
    origin: product.origin ?? null,
    storeId: Number(storeId),
  };
}

/** AC-CAT-020-02-01 and 02-02: a document of origin, checked by the upload policy (BR-CAT-003). */
export async function saveProvenanceDocumentAsync({
  productId = null, manufacturerId = null, title, kind = 'proof of origin', internal = false,
  file = null, customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync('Catalog.ProductsCreateEditDelete', customer)) {
    return { ok: false, denied: true, permission: 'Catalog.ProductsCreateEditDelete' };
  }
  if (!title) return { ok: false, message: 'a document carries a title' };
  let downloadId = null;
  if (file) {
    const { checkUploadAsync } = await import('../../product-adm/services/uploads.js');
    const checked = await checkUploadAsync({
      contextCode: 'admin-download',
      fileName: file.fileName,
      contentType: file.contentType ?? null,
      bytes: file.bytes ?? Buffer.alloc(0),
      actor: actor ?? customer?.email ?? 'catalogue staff',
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
      downloadGuid: `provenance-${productId ?? manufacturerId}-${Date.now()}`,
      contentType: file.contentType ?? null,
      filename: file.fileName,
      bytes: file.bytes ? Buffer.byteLength(file.bytes) : 0,
      isNew: false,
      createdOnUtc: now(),
    });
    downloadId = download.id;
  }
  const saved = await documentRepo().insertAsync({
    productId: productId === null ? null : Number(productId),
    manufacturerId: manufacturerId === null ? null : Number(manufacturerId),
    title,
    kind,
    internal: internal === true,
    downloadId,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true, document: saved, downloadCreated: downloadId !== null, shownToShoppers: internal !== true,
  };
}

/* ============================================== CAT-029 the reviews =========== */

/**
 * AC-CAT-029-01-01 to 01-04: who may write a review, how many, and the captcha. All four are the
 * native settings; CAT only asks them.
 */
export async function writeReviewAsync({
  productId, title, reviewText, rating, customer = null, captchaValid = null, storeId = 1,
}) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  if (!customer?.id) {
    return { ok: false, signInNeeded: true, message: 'Please sign in to write a review.' };
  }
  const onlyAfterPurchase = await getSettingAsync('catalogsettings.productreviewpossibleonlyafterpurchasing', storeId);
  if (onlyAfterPurchase === true) {
    const orders = await repository('Order')
      .getAllAsync((o) => Number(o.customerId) === Number(customer.id)
        && ['Complete', 'Completed'].includes(String(o.orderStatus ?? o.stage ?? '')));
    let bought = false;
    for (const order of orders) {
      // eslint-disable-next-line no-await-in-loop
      const items = await repository('OrderItem')
        .getAllAsync((i) => Number(i.orderId) === Number(order.id)
          && Number(i.productId) === Number(productId));
      if (items.length > 0) { bought = true; break; }
    }
    if (!bought) {
      return {
        ok: false,
        refused: true,
        messageKey: 'Reviews.ProductReviewPossibleOnlyAfterPurchasing',
        message: 'Only customers who have bought this product may review it.',
        native: true,
      };
    }
  }
  const oneOnly = await getSettingAsync('catalogsettings.onereviewperproductfromcustomer', storeId);
  if (oneOnly === true) {
    const existing = await reviewRepo().getOneAsync((r) => Number(r.productId) === Number(productId)
      && Number(r.customerId) === Number(customer.id));
    if (existing) {
      return {
        ok: false,
        refused: true,
        message: 'You have already reviewed this product.',
        native: true,
        onePerCustomer: true,
      };
    }
  }
  const captchaOn = await getSettingAsync('captchasettings.enabled', storeId);
  const captchaOnReviews = await getSettingAsync('captchasettings.showonproductreviewpage', storeId);
  if (captchaOn === true && captchaOnReviews === true && captchaValid !== true) {
    return {
      ok: false,
      refused: true,
      message: 'The captcha was not answered correctly.',
      native: true,
      captchaRequired: true,
    };
  }
  const mustApprove = await getSettingAsync('catalogsettings.productreviewsmustbeapproved', storeId);
  const review = await reviewRepo().insertAsync({
    productId: Number(productId),
    customerId: customer.id,
    customerEmail: customer.email ?? null,
    title,
    reviewText,
    rating: Number(rating),
    isApproved: mustApprove === true ? false : true,
    helpfulYesTotal: 0,
    helpfulNoTotal: 0,
    replyText: null,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    review,
    shown: review.isApproved === true,
    waitsForApproval: mustApprove === true,
    rating: Number(rating),
  };
}

/** AC-CAT-029-02-01: the approval, which raises the native event. */
export async function approveReviewAsync({
  reviewId, approved = true, customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync('Catalog.ProductReviewsCreateEditDelete', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Catalog.ProductReviewsCreateEditDelete',
      message: 'Access denied: Catalog.ProductReviewsCreateEditDelete is required.',
      nothingChanged: true,
    };
  }
  const review = await reviewRepo().getByIdAsync(Number(reviewId));
  if (!review) return { ok: false, message: 'no such review' };
  const saved = await reviewRepo().updateAsync({
    ...review,
    isApproved: approved === true,
    approvedBy: actor ?? customer?.email ?? 'moderator',
    approvedOnUtc: now(),
  });
  if (approved === true) {
    await publishAsync('ProductReviewApprovedEvent', { reviewId: saved.id, productId: saved.productId });
  }
  return {
    ok: true,
    review: saved,
    shown: approved === true,
    event: approved === true ? 'ProductReviewApprovedEvent' : null,
    storeId: Number(storeId),
  };
}

/** AC-CAT-029-01-05: marking a review helpful (native ProductReviewHelpfulness). */
export async function markReviewHelpfulAsync({
  reviewId, helpful, customer = null,
}) {
  const review = await reviewRepo().getByIdAsync(Number(reviewId));
  if (!review) return { ok: false, message: 'no such review' };
  if (review.isApproved !== true) return { ok: false, message: 'that review is not published' };
  const existing = customer?.id
    ? await helpfulRepo().getOneAsync((h) => Number(h.productReviewId) === Number(reviewId)
      && Number(h.customerId) === Number(customer.id))
    : null;
  if (existing) {
    return { ok: false, message: 'you have already said what you think of this review', alreadyMarked: true };
  }
  await helpfulRepo().insertAsync({
    productReviewId: Number(reviewId),
    customerId: customer?.id ?? null,
    wasHelpful: helpful === true,
    createdOnUtc: now(),
  });
  const saved = await reviewRepo().updateAsync({
    ...review,
    helpfulYesTotal: Number(review.helpfulYesTotal ?? 0) + (helpful === true ? 1 : 0),
    helpfulNoTotal: Number(review.helpfulNoTotal ?? 0) + (helpful === true ? 0 : 1),
  });
  return {
    ok: true,
    helpfulYesTotal: saved.helpfulYesTotal,
    helpfulNoTotal: saved.helpfulNoTotal,
    native: 'ProductReviewHelpfulness',
  };
}

/** AC-CAT-029-02-02: the shop's reply, and the reviewer told where the setting says so. */
export async function replyToReviewAsync({
  reviewId, replyText, customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync('Catalog.ProductReviewsCreateEditDelete', customer)) {
    return { ok: false, denied: true, permission: 'Catalog.ProductReviewsCreateEditDelete' };
  }
  const review = await reviewRepo().getByIdAsync(Number(reviewId));
  if (!review) return { ok: false, message: 'no such review' };
  const saved = await reviewRepo().updateAsync({
    ...review, replyText, repliedBy: actor ?? customer?.email ?? 'staff', repliedOnUtc: now(),
  });
  const notify = await getSettingAsync('catalogsettings.notifycustomeraboutproductreviewreply', storeId);
  let told = null;
  if (notify === true && review.customerEmail) {
    await sendAsync({
      event: 'Catalogue.ReviewReply.CustomerNotification',
      to: review.customerEmail,
      tokens: { 'Review.Title': review.title ?? '', 'Review.Reply': replyText },
      feature: 'PRD-CAT-029',
      storeId,
    });
    told = { to: review.customerEmail };
  }
  return {
    ok: true,
    review: saved,
    replyShown: true,
    reviewerTold: told,
    settingStated: notify !== undefined && notify !== null,
  };
}

export const reviewsAsync = ({ productId, approvedOnly = true }) => reviewRepo()
  .getAllAsync((r) => Number(r.productId) === Number(productId)
    && (approvedOnly !== true || r.isApproved === true));

/* ============================================== CAT-033 the placements ======= */

export const PLACEMENT_TARGETS = [
  'ShowOnHomepage',
  'ProductCategory.IsFeaturedProduct',
  'SearchBoost',
  'Banner',
];

export async function savePlacementTypeAsync({
  id = null, name, feePerPeriod, periodDays = 7, maximumSlots = null, nativeFlag = 'ShowOnHomepage',
  customer = null, storeId = 1,
}) {
  if (!await authorizeAsync('Misc.Catalogue.Promotions.CreateEditDelete', customer)) {
    return { ok: false, denied: true, permission: 'Misc.Catalogue.Promotions.CreateEditDelete' };
  }
  if (!PLACEMENT_TARGETS.includes(nativeFlag)) {
    return {
      ok: false,
      message: `${nativeFlag} is not one of the placement targets`,
      targets: PLACEMENT_TARGETS,
    };
  }
  const existing = id ? await placementTypeRepo().getByIdAsync(Number(id)) : null;
  const row = {
    name,
    feePerPeriod: Number(feePerPeriod ?? 0),
    periodDays: Number(periodDays ?? 7),
    maximumSlots: maximumSlots === null ? null : Number(maximumSlots),
    nativeFlag,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await placementTypeRepo().updateAsync({ ...existing, ...row })
    : await placementTypeRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, placementType: saved };
}

export const placementTypesAsync = ({ storeId = 1 } = {}) => placementTypeRepo()
  .getAllAsync((t) => Number(t.storeId) === Number(storeId));

/**
 * AC-CAT-033-01-01: a seller asks for a placement for a published product and a period, and the
 * fee for that period is worked out and shown (SM-CAT-06 Requested).
 */
export async function requestPlacementAsync({
  productId, placementTypeId, fromUtc, toUtc, customer = null, storeId = 1,
}) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const type = await placementTypeRepo().getByIdAsync(Number(placementTypeId));
  if (!type) return { ok: false, message: 'no such placement type' };
  const state = await listingStateAsync(productId);
  if ((state?.state ?? null) !== LISTING_STATE.Published) {
    return {
      ok: false,
      refused: true,
      message: 'only a listing that is on sale may be promoted',
      state: state?.state ?? null,
      nothingCreated: true,
    };
  }
  if (customer?.vendorId && Number(product.vendorId) !== Number(customer.vendorId)) {
    return { ok: false, denied: true, message: 'a seller promotes only its own products' };
  }
  const days = Math.max(1, Math.ceil((new Date(toUtc) - new Date(fromUtc)) / 86400000));
  const periods = Math.ceil(days / Number(type.periodDays));
  const fee = Number(type.feePerPeriod) * periods;
  const placement = await placementRepo().insertAsync({
    productId: Number(productId),
    placementTypeId: Number(placementTypeId),
    vendorId: product.vendorId ?? null,
    fromUtc,
    toUtc,
    days,
    periods,
    fee,
    status: PLACEMENT_STATE.Requested,
    requestedBy: customer?.email ?? 'a seller',
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    placement,
    state: PLACEMENT_STATE.Requested,
    fee,
    periods,
    days,
  };
}

/**
 * AC-CAT-033-02-01, 02-02 and 01-02: the decision. A period with no free slot on any day is
 * refused with Cat.PlacementFull, under the placement lock; an approved placement's fee is
 * recorded as a charge for the seller's settlement.
 */
export async function decidePlacementAsync({
  placementId, decision, customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync('Misc.Catalogue.Promotions.CreateEditDelete', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Misc.Catalogue.Promotions.CreateEditDelete',
      message: 'Access denied: Misc.Catalogue.Promotions.CreateEditDelete is required.',
      nothingChanged: true,
    };
  }
  const placement = await placementRepo().getByIdAsync(Number(placementId));
  if (!placement) return { ok: false, message: 'no such placement' };
  if (placement.status !== PLACEMENT_STATE.Requested) {
    return { ok: false, message: `this placement is ${placement.status}` };
  }
  const by = actor ?? customer?.email ?? 'marketing staff';
  if (decision !== 'approve') {
    const rejected = await placementRepo().updateAsync({
      ...placement, status: PLACEMENT_STATE.Rejected, decidedBy: by, decidedOnUtc: now(),
    });
    await auditAsync({
      event: 'AUD-CAT-010',
      area: 'CAT',
      feature: 'PRD-CAT-033',
      entity: 'PromotedPlacement',
      entityId: rejected.id,
      actor: by,
      storeId,
      after: { status: PLACEMENT_STATE.Rejected, fee: rejected.fee },
    });
    const told = await tellSellerAboutPlacementAsync({ placement: rejected, storeId });
    return {
      ok: true, placement: rejected, state: PLACEMENT_STATE.Rejected, sellerTold: told,
    };
  }
  const type = await placementTypeRepo().getByIdAsync(Number(placement.placementTypeId));
  return withLockAsync(placementLockKey(placement.placementTypeId), async () => {
    if (type.maximumSlots !== null && type.maximumSlots !== undefined) {
      const others = (await placementRepo().getAllAsync((p) => Number(p.placementTypeId) === Number(placement.placementTypeId)
        && [PLACEMENT_STATE.Approved, PLACEMENT_STATE.Active].includes(p.status)));
      const from = new Date(placement.fromUtc);
      const to = new Date(placement.toUtc);
      for (let day = new Date(from); day <= to; day = new Date(day.getTime() + 86400000)) {
        const onThatDay = others.filter((p) => new Date(p.fromUtc) <= day && new Date(p.toUtc) >= day).length;
        if (onThatDay + 1 > Number(type.maximumSlots)) {
          return {
            ok: false,
            refused: true,
            messageKey: 'Cat.PlacementFull',
            message: resource('Cat.PlacementFull'),
            fullOn: day.toISOString().slice(0, 10),
            maximumSlots: Number(type.maximumSlots),
            lockKey: placementLockKey(placement.placementTypeId),
            nothingChanged: true,
            rule: 'BR-CAT-022',
          };
        }
      }
    }
    const approved = await placementRepo().updateAsync({
      ...placement, status: PLACEMENT_STATE.Approved, decidedBy: by, decidedOnUtc: now(),
    });
    // the fee is a charge for the seller's settlement; SEL owns the ledger
    let charge = null;
    const [sel] = providers('IC-SEL-05');
    if (sel && approved.vendorId) {
      try {
        charge = await sel.fn({
          vendorId: approved.vendorId,
          kind: 'PlacementFee',
          amount: approved.fee,
          reference: `placement-${approved.id}`,
          note: `${type.name} from ${String(approved.fromUtc).slice(0, 10)} to ${String(approved.toUtc).slice(0, 10)}`,
          storeId,
        });
      } catch (err) {
        charge = { ok: false, message: err.message };
      }
    }
    await auditAsync({
      event: 'AUD-CAT-010',
      area: 'CAT',
      feature: 'PRD-CAT-033',
      entity: 'PromotedPlacement',
      entityId: approved.id,
      actor: by,
      storeId,
      after: { status: PLACEMENT_STATE.Approved, fee: approved.fee },
    });
    const told = await tellSellerAboutPlacementAsync({ placement: approved, storeId });
    return {
      ok: true,
      placement: approved,
      state: PLACEMENT_STATE.Approved,
      fee: approved.fee,
      sellerTold: told,
      charge: charge ?? {
        recorded: false,
        owner: 'PRD-SEL-017',
        note: 'the seller charge host of PRD-SEL-017 is not installed in this wave, so the fee is kept on the placement only',
      },
      lockKey: placementLockKey(placement.placementTypeId),
    };
  });
}

/** The seller hears about every placement step: approved, rejected, started, ended, suspended. */
async function tellSellerAboutPlacementAsync({ placement, storeId = 1 }) {
  if (!placement.vendorId) return { to: null, note: 'the listing has no seller to tell' };
  const vendor = await repository('Vendor').getByIdAsync(Number(placement.vendorId));
  if (!vendor?.email) return { to: null, note: 'the seller has no email address on record' };
  const product = await productRepo().getByIdAsync(Number(placement.productId));
  await sendAsync({
    event: `Catalogue.Placement${placement.status}.VendorNotification`,
    to: vendor.email,
    tokens: {
      'Product.Name': product?.name ?? '',
      'Placement.From': String(placement.fromUtc).slice(0, 10),
      'Placement.To': String(placement.toUtc).slice(0, 10),
      'Placement.Fee': String(placement.fee),
    },
    feature: 'PRD-CAT-033',
    storeId,
  });
  return { to: vendor.email, event: `Catalogue.Placement${placement.status}.VendorNotification` };
}

/**
 * AC-CAT-033-02-01 and 02-03: the task that starts and ends placements, and the suspension when a
 * promoted listing stops being on sale.
 */
export async function runPlacementTaskAsync({ storeId = 1, at = new Date() }) {
  const placements = await placementRepo().getAllAsync((p) => Number(p.storeId) === Number(storeId));
  const started = [];
  const ended = [];
  const suspended = [];
  for (const placement of placements) {
    const type = await placementTypeRepo().getByIdAsync(Number(placement.placementTypeId));
    const product = await productRepo().getByIdAsync(Number(placement.productId));
    if (!product) continue;
    const state = await listingStateAsync(product.id);
    const onSale = (state?.state ?? null) === LISTING_STATE.Published;
    if (placement.status === PLACEMENT_STATE.Approved
      && new Date(placement.fromUtc) <= at && new Date(placement.toUtc) >= at && onSale) {
      const active = await placementRepo().updateAsync({
        ...placement, status: PLACEMENT_STATE.Active, startedOnUtc: now(),
      });
      await setNativeFlagAsync({ product, flag: type.nativeFlag, on: true });
      await tellSellerAboutPlacementAsync({ placement: active, storeId });
      started.push(placement.id);
      continue;
    }
    if (placement.status === PLACEMENT_STATE.Active && new Date(placement.toUtc) < at) {
      const over = await placementRepo().updateAsync({
        ...placement, status: PLACEMENT_STATE.Ended, endedOnUtc: now(),
      });
      await setNativeFlagAsync({ product, flag: type.nativeFlag, on: false });
      await tellSellerAboutPlacementAsync({ placement: over, storeId });
      ended.push(placement.id);
      continue;
    }
    if (placement.status === PLACEMENT_STATE.Active && !onSale) {
      const held = await placementRepo().updateAsync({
        ...placement, status: PLACEMENT_STATE.Suspended, suspendedOnUtc: now(),
      });
      await setNativeFlagAsync({ product, flag: type.nativeFlag, on: false });
      await tellSellerAboutPlacementAsync({ placement: held, storeId });
      suspended.push(placement.id);
    }
  }
  return {
    ok: true, started, ended, suspended,
  };
}

/**
 * AC-CAT-033-02-01: a placement sets the native flag of its type. The register names four targets
 * (home page, category featured, search boost, banner); nopCommerce has a flag for the first two
 * only, so a search boost or a banner is recorded on the placement and what the shop does with it
 * is a client decision no source states.
 */
async function setNativeFlagAsync({ product, flag, on }) {
  if (!['ShowOnHomepage', 'ProductCategory.IsFeaturedProduct'].includes(flag)) {
    return {
      flag,
      on,
      nativeFlag: false,
      note: `${flag} has no native nopCommerce flag; what the shop shows for it is not stated in source`,
    };
  }
  if (flag === 'ProductCategory.IsFeaturedProduct') {
    for (const categoryId of product.categoryIds ?? []) {
      // eslint-disable-next-line no-await-in-loop
      const mapping = await repository('ProductCategory')
        .getOneAsync((m) => Number(m.productId) === Number(product.id)
          && Number(m.categoryId) === Number(categoryId));
      // eslint-disable-next-line no-await-in-loop
      if (mapping) await repository('ProductCategory').updateAsync({ ...mapping, isFeaturedProduct: on === true });
      // eslint-disable-next-line no-await-in-loop
      else {
        await repository('ProductCategory').insertAsync({
          productId: Number(product.id),
          categoryId: Number(categoryId),
          isFeaturedProduct: on === true,
        });
      }
    }
    return { flag, on, nativeFlag: true };
  }
  await productRepo().updateAsync({ ...product, showOnHomepage: on === true });
  return { flag, on, nativeFlag: true };
}

export const placementsAsync = ({ storeId = 1 } = {}) => placementRepo()
  .getAllAsync((p) => Number(p.storeId) === Number(storeId));

/** The suspension a listing leaving Published causes, called by the lifecycle. */
export async function suspendPlacementsOfAsync({ productId, storeId = 1 }) {
  const placements = await placementRepo().getAllAsync((p) => Number(p.productId) === Number(productId)
    && p.status === PLACEMENT_STATE.Active);
  const suspended = [];
  for (const placement of placements) {
    // eslint-disable-next-line no-await-in-loop
    const type = await placementTypeRepo().getByIdAsync(Number(placement.placementTypeId));
    // eslint-disable-next-line no-await-in-loop
    const product = await productRepo().getByIdAsync(Number(productId));
    // eslint-disable-next-line no-await-in-loop
    const held = await placementRepo().updateAsync({
      ...placement, status: PLACEMENT_STATE.Suspended, suspendedOnUtc: now(),
    });
    // eslint-disable-next-line no-await-in-loop
    await setNativeFlagAsync({ product, flag: type.nativeFlag, on: false });
    // eslint-disable-next-line no-await-in-loop
    await tellSellerAboutPlacementAsync({ placement: held, storeId });
    suspended.push(placement.id);
  }
  return { ok: true, suspended, storeId: Number(storeId) };
}

/* ============================================== CAT-035 the feeds ============ */

export async function saveFeedTargetAsync({
  id = null, name, format, filter = {}, scheduleCron = null, adapterId = null,
  customer = null, storeId = 1,
}) {
  if (!await authorizeAsync('Misc.Catalogue.Feeds.CreateEditDelete', customer)) {
    return { ok: false, denied: true, permission: 'Misc.Catalogue.Feeds.CreateEditDelete' };
  }
  const existing = id ? await feedTargetRepo().getByIdAsync(Number(id)) : null;
  const row = {
    name, format, filter, scheduleCron, adapterId, storeId: Number(storeId),
  };
  const saved = existing
    ? await feedTargetRepo().updateAsync({ ...existing, ...row })
    : await feedTargetRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, target: saved };
}

export const feedTargetsAsync = ({ storeId = 1 } = {}) => feedTargetRepo()
  .getAllAsync((t) => Number(t.storeId) === Number(storeId));
export const feedRunsAsync = ({ targetId = null } = {}) => feedRunRepo()
  .getAllAsync((r) => targetId === null || Number(r.targetId) === Number(targetId));

/**
 * AC-CAT-035-01-01 to 01-03: the feed run. Only listings on sale and sellable go in; a withdrawn
 * or paused listing is gone at the next run; a failure is recorded with its error and staff are
 * told.
 */
export async function runFeedAsync({ targetId, storeId = 1, adapter = null }) {
  const target = await feedTargetRepo().getByIdAsync(Number(targetId));
  if (!target) return { ok: false, message: 'no such feed target' };
  const startedUtc = now();
  const products = await productRepo().getAllAsync((p) => p.deleted !== true && p.published === true);
  const rows = [];
  for (const product of products) {
    const state = await listingStateAsync(product.id);
    if ((state?.state ?? null) !== LISTING_STATE.Published) continue;
    const sellable = Number(product.stockQuantity ?? 0) > 0
      || product.allowBackInStockSubscriptions === true
      || Number(product.manageInventoryMethod ?? 0) === 0;
    if (!sellable) continue;
    if (target.filter?.categoryId
      && !(product.categoryIds ?? []).map(Number).includes(Number(target.filter.categoryId))) continue;
    if (target.filter?.vendorId && Number(product.vendorId) !== Number(target.filter.vendorId)) continue;
    rows.push({
      id: product.id, name: product.name, sku: product.sku, price: product.price,
    });
  }
  const chosen = adapter
    ?? providers('IC-CAT-02').find((p) => p.adapterId === target.adapterId || p.name === target.adapterId)
    ?? null;
  let published = null;
  let error = null;
  if (chosen) {
    try {
      published = await (chosen.fn ?? chosen.buildFeedAsync ?? chosen)({
        target, rows, format: target.format, storeId,
      });
      if (published?.ok === false) error = published.message ?? 'the adapter refused the feed';
    } catch (err) {
      error = err.message;
    }
  } else {
    error = null;
  }
  const run = await feedRunRepo().insertAsync({
    targetId: Number(targetId),
    status: error ? 'Failed' : 'Completed',
    itemCount: rows.length,
    error,
    adapterInstalled: Boolean(chosen),
    startedUtc: startedUtc,
    finishedUtc: now(),
    storeId: Number(storeId),
  });
  if (error) {
    const staff = (await repository('Customer').getAllAsync((c) => c.deleted !== true))
      .filter((c) => (c.roles ?? []).some((r) => ['Marketing', 'Administrators'].includes(String(r))));
    for (const member of staff) {
      // eslint-disable-next-line no-await-in-loop
      await sendAsync({
        event: 'Catalogue.FeedRunFailed.StaffNotification',
        to: member.email,
        tokens: { 'Feed.Name': target.name, 'Feed.Error': error },
        feature: 'PRD-CAT-035',
        storeId,
      });
    }
    return {
      ok: false,
      run,
      status: 'Failed',
      error,
      staffNotified: staff.map((s) => s.email),
    };
  }
  return {
    ok: true,
    run,
    status: 'Completed',
    products: rows.length,
    rows,
    adapterInstalled: Boolean(chosen),
    note: chosen
      ? null
      : 'no feed adapter is installed in this wave, so the file was built but not sent anywhere (IC-CAT-02)',
  };
}
