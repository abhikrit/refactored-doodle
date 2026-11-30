// Batch I of PRD-CAT, what people add to a listing and where it is shown: PRD-CAT-018 product
// questions and answers (5 ACs), PRD-CAT-019 regulatory metadata and certificates (5),
// PRD-CAT-020 origin and provenance content (4), PRD-CAT-029 product reviews and ratings (7),
// PRD-CAT-033 promoted listings with fees (5) and PRD-CAT-035 listing syndication and product
// feeds (3). One test per AC, named by AC ID.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import {
  getSettingAsync, saveSettingAsync, deleteSettingAsync,
} from '../../packages/server/src/core/settings.js';
import { registerProvider } from '../../packages/server/src/core/providers.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { insertProductAsync } from '../../packages/server/src/plugins/product-cat/services/products.js';
import {
  submitListingAsync, decideStepAsync, publishListingAsync, saveQueueAsync, rulesAsync,
  pauseListingAsync, LISTING_PAUSE_REASON,
} from '../../packages/server/src/plugins/product-cat/services/moderation.js';
import {
  LISTING_STATE, listingStateAsync,
} from '../../packages/server/src/plugins/product-cat/services/products.js';
import {
  askQuestionAsync, answerQuestionAsync, moderateQaAsync, productQuestionsAsync,
  saveRegulatoryFieldAsync, saveRegulatoryValuesAsync, regulatoryValuesAsync,
  saveCertificateAsync, certificatesAsync, runCertificateTaskAsync, setComplianceStatusAsync,
  complianceStatusAsync, provenanceViewAsync, saveProvenanceDocumentAsync, writeReviewAsync,
  approveReviewAsync, markReviewHelpfulAsync, replyToReviewAsync, reviewsAsync,
  savePlacementTypeAsync, requestPlacementAsync, decidePlacementAsync, runPlacementTaskAsync,
  saveFeedTargetAsync, runFeedAsync, feedRunsAsync,
  QA_STATE, CERTIFICATE_STATE, COMPLIANCE_STATE, PLACEMENT_STATE, placementLockKey,
} from '../../packages/server/src/plugins/product-cat/services/content.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const catalogueAsync = () => byEmail('catalogue@example.com');
const complianceAsync = () => byEmail('compliance@example.com');
const marketingAsync = () => byEmail('marketing@example.com');
const buyerAsync = () => byEmail('buyer@example.com');
const sellerAsync = () => byEmail('seller@example.com');

async function withSettingsAsync(values, fn, storeId = 1) {
  const kept = {};
  for (const [key, value] of Object.entries(values)) {
    kept[key] = await getSettingAsync(key, storeId);
    await saveSettingAsync(key, value, storeId);
  }
  try { return await fn(); } finally {
    for (const [key, value] of Object.entries(kept)) {
      if (value === undefined) await deleteSettingAsync(key, storeId);
      else await saveSettingAsync(key, value, storeId);
    }
  }
}

async function productAsync(label, extra = {}, customer = null) {
  n += 1;
  const saved = await insertProductAsync({
    product: {
      name: `${label} ${n}`, fullDescription: 'Sold here.', price: 100, stockQuantity: 20, ...extra,
    },
    customer: customer ?? await catalogueAsync(),
  });
  assert.equal(saved.ok, true, saved.message);
  return saved.product;
}

const jpeg = () => Buffer.concat([
  Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00]),
  Buffer.from('a picture', 'utf8'),
]);

/** One default queue with one step, and no assignment rule left over from another test. */
async function ensureQueueAsync() {
  for (const rule of await rulesAsync({})) {
    if (rule.isActive !== true) continue;
    // eslint-disable-next-line no-await-in-loop
    await repository('AssignmentRule').updateAsync({ ...rule, isActive: false });
  }
  const existing = (await repository('ModerationQueue').getAllAsync((q) => q.isDefault === true))[0];
  if (existing) return existing;
  n += 1;
  const created = await saveQueueAsync({
    name: `Content review ${n}`,
    isDefault: true,
    steps: [{ order: 1, role: 'Administrators' }],
    customer: await adminAsync(),
  });
  assert.equal(created.ok, true, created.message);
  return created.queue;
}

/** A listing taken all the way to on sale, the way batches C and G do it. */
async function onSaleAsync(label, extra = {}, beforeSubmitAsync = null) {
  await ensureQueueAsync();
  const product = await productAsync(label, extra);
  const { addPictureAsync } = await import('../../packages/server/src/plugins/product-cat/services/media.js');
  await addPictureAsync({
    productId: product.id,
    fileName: `content-${product.id}.jpg`,
    contentType: 'image/jpeg',
    bytes: jpeg(),
    customer: await catalogueAsync(),
  });
  if (beforeSubmitAsync) await beforeSubmitAsync(product);
  const submitted = await submitListingAsync({ productId: product.id, customer: await catalogueAsync() });
  assert.equal(submitted.ok, true, JSON.stringify(submitted.missing ?? submitted.message));
  const decided = await decideStepAsync({
    productId: product.id, decision: 'approve', customer: await adminAsync(),
  });
  assert.equal(decided.state, LISTING_STATE.Approved, decided.message);
  const published = await publishListingAsync({ productId: product.id, customer: await adminAsync() });
  assert.equal(published.ok, true, published.message);
  return repository('Product').getByIdAsync(Number(product.id));
}

/** A question taken to Published, so an answer can be written against it. */
async function publishedQuestionAsync(productId, text = 'Does this come with a warranty?') {
  const asked = await askQuestionAsync({
    productId, text, customer: await buyerAsync(),
  });
  assert.equal(asked.ok, true, asked.message);
  const moderated = await moderateQaAsync({
    kind: 'question', id: asked.question.id, decision: 'approve', customer: await adminAsync(),
  });
  assert.equal(moderated.ok, true, moderated.message);
  return moderated.question;
}

const messagesTo = (address) => repository('NotificationMessage')
  .getAllAsync((m) => String(m.to ?? '').toLowerCase() === String(address).toLowerCase());

/* ================================================================= PRD-CAT-018 === */

describe('PRD-CAT-018 product questions and answers', () => {
  test('AC-CAT-018-01-01', async () => {
    const product = await productAsync('Thermos flask');
    await withSettingsAsync({ 'cat.questions.enabled': true }, async () => {
      const buyer = await buyerAsync();
      const asked = await askQuestionAsync({ productId: product.id, text: 'How much does it hold?', customer: buyer });
      assert.equal(asked.ok, true, asked.message);
      assert.equal(asked.state, QA_STATE.Submitted);
      assert.equal(asked.public, false);
      assert.equal(asked.messageKey, 'Cat.QuestionSubmitted');
      assert.equal(asked.message, 'Your question has been sent. It will appear after review.');
      // not public yet: a shopper's view of the product shows nothing
      const shown = await productQuestionsAsync({ productId: product.id });
      assert.equal(shown.questions.length, 0);
      // the moderator sees it
      const queue = await productQuestionsAsync({ productId: product.id, forStaff: true });
      assert.equal(queue.questions.length, 1);
      assert.equal(queue.questions[0].status, QA_STATE.Submitted);
    });
  });

  test('AC-CAT-018-01-02', async () => {
    const product = await productAsync('Kettle', { vendorId: 201 });
    const question = await publishedQuestionAsync(product.id, 'Is the handle wooden?');
    const seller = await sellerAsync();
    const answered = await answerQuestionAsync({
      questionId: question.id, text: 'Yes, the handle is wood.', customer: seller,
    });
    assert.equal(answered.ok, true, answered.message);
    const buyer = await buyerAsync();
    const before = (await messagesTo(buyer.email)).length;
    const published = await moderateQaAsync({
      kind: 'answer', id: answered.answer.id, decision: 'approve', customer: await adminAsync(),
    });
    assert.equal(published.ok, true, published.message);
    // the question author has an email address, so the author is told
    assert.deepEqual(published.authorTold, { to: buyer.email });
    const after = await messagesTo(buyer.email);
    assert.equal(after.length, before + 1);
    assert.equal(after.at(-1).event, 'Catalogue.QuestionAnswered.CustomerNotification');
  });

  test('AC-CAT-018-01-03', async () => {
    const product = await productAsync('Lantern');
    await withSettingsAsync({ 'cat.questions.enabled': true }, async () => {
      const guest = await askQuestionAsync({
        productId: product.id, text: 'Does it take batteries?', customer: null,
      });
      assert.equal(guest.ok, false);
      assert.equal(guest.signInNeeded, true);
      assert.equal(guest.stored, false);
      assert.match(guest.message, /sign in/i);
      const stored = await repository('ProductQuestion')
        .getAllAsync((q) => Number(q.productId) === Number(product.id));
      assert.equal(stored.length, 0);
    });
  });

  test('AC-CAT-018-02-01', async () => {
    const product = await productAsync('Garden hose', { vendorId: 201 });
    const question = await publishedQuestionAsync(product.id, 'How long is it?');
    const answered = await answerQuestionAsync({
      questionId: question.id, text: 'Twenty metres.', customer: await sellerAsync(),
    });
    assert.equal(answered.ok, true, answered.message);
    assert.equal(answered.state, QA_STATE.Submitted);
    assert.equal(answered.goesToModeration, true);
    // and it is not shown to shoppers until it is moderated
    const shown = await productQuestionsAsync({ productId: product.id });
    assert.equal(shown.questions.length, 1);
    assert.equal(shown.questions[0].answers.length, 0);
  });

  test('AC-CAT-018-03-01', async () => {
    const product = await productAsync('Rain jacket');
    const buyer = await buyerAsync();
    const asked = await askQuestionAsync({
      productId: product.id, text: 'Is it fully waterproof?', customer: buyer,
    });
    assert.equal(asked.ok, true, asked.message);
    // a user without the permission changes nothing
    const denied = await moderateQaAsync({
      kind: 'question', id: asked.question.id, decision: 'approve', customer: await buyerAsync(),
    });
    assert.equal(denied.denied, true);
    assert.equal(denied.permission, 'Misc.Catalogue.Questions.CreateEditDelete');
    assert.equal(denied.nothingChanged, true);
    // with it, the question is published and every shopper sees it
    const approved = await moderateQaAsync({
      kind: 'question', id: asked.question.id, decision: 'approve', customer: await adminAsync(),
    });
    assert.equal(approved.state, QA_STATE.Published);
    assert.equal(approved.visibleToShoppers, true);
    const shown = await productQuestionsAsync({ productId: product.id });
    assert.equal(shown.questions.length, 1);
    // a second question is rejected, hidden, and its author is told
    const second = await askQuestionAsync({
      productId: product.id, text: 'Where do you live?', customer: buyer,
    });
    const rejected = await moderateQaAsync({
      kind: 'question', id: second.question.id, decision: 'reject', customer: await adminAsync(),
    });
    assert.equal(rejected.state, QA_STATE.Rejected);
    assert.equal(rejected.visibleToShoppers, false);
    assert.deepEqual(rejected.authorTold, { to: buyer.email, outcome: QA_STATE.Rejected });
    const after = await productQuestionsAsync({ productId: product.id });
    assert.equal(after.questions.length, 1);
    // the decision is audited (AUD-CAT-015)
    const trail = await auditTrailAsync({ entity: 'ProductQuestion', entityId: second.question.id });
    const entry = trail.find((e) => e.event === 'AUD-CAT-015');
    assert.ok(entry, JSON.stringify(trail));
    assert.equal(entry.after.status, QA_STATE.Rejected);
    assert.equal(entry.actor, 'admin@example.com');
  });
});

/* ================================================================= PRD-CAT-019 === */

describe('PRD-CAT-019 regulatory metadata and certificates', () => {
  /** A regulated category with the fields it asks for and auto-hide on expiry. */
  async function regulatedCategoryAsync(fields = ['registrationNumber'], autoHide = true) {
    n += 1;
    const category = await repository('Category').insertAsync({
      name: `Regulated goods ${n}`,
      published: true,
      isRegulated: true,
      certificateAutoHide: autoHide,
      createdOnUtc: new Date().toISOString(),
    });
    for (const name of fields) {
      // eslint-disable-next-line no-await-in-loop
      const saved = await saveRegulatoryFieldAsync({
        categoryId: category.id, name, isRequired: true, customer: await complianceAsync(),
      });
      assert.equal(saved.ok, true, JSON.stringify(saved));
    }
    return category;
  }

  const days = (count) => new Date(Date.now() + count * 86400000).toISOString();

  test('AC-CAT-019-01-01', async () => {
    await ensureQueueAsync();
    const category = await regulatedCategoryAsync(['registrationNumber']);
    const product = await productAsync('Veterinary medicine', { categoryIds: [category.id] });
    const { addPictureAsync } = await import('../../packages/server/src/plugins/product-cat/services/media.js');
    await addPictureAsync({
      productId: product.id,
      fileName: `reg-${product.id}.jpg`,
      contentType: 'image/jpeg',
      bytes: jpeg(),
      customer: await catalogueAsync(),
    });
    const refused = await submitListingAsync({ productId: product.id, customer: await catalogueAsync() });
    assert.equal(refused.ok, false);
    assert.equal(refused.messageKey, 'Cat.MandatoryFieldMissing');
    assert.ok(refused.missing.includes('registrationNumber'), JSON.stringify(refused.missing));
    assert.ok(refused.missing.includes('a valid certificate'), JSON.stringify(refused.missing));
    // with the field and a valid certificate the same submission is accepted
    const filled = await saveRegulatoryValuesAsync({
      productId: product.id,
      values: { registrationNumber: 'VET-2026-0001' },
      customer: await complianceAsync(),
    });
    assert.equal(filled.stored, 1, JSON.stringify(filled));
    assert.equal((await regulatoryValuesAsync({ productId: product.id }))[0].value, 'VET-2026-0001');
    const certificate = await saveCertificateAsync({
      productId: product.id,
      type: 'Veterinary licence',
      number: 'VL-99',
      issuer: 'Directorate of Veterinary Services',
      validFromUtc: days(-10),
      validToUtc: days(200),
      customer: await complianceAsync(),
    });
    assert.equal(certificate.ok, true, certificate.message);
    const accepted = await submitListingAsync({ productId: product.id, customer: await catalogueAsync() });
    assert.equal(accepted.ok, true, JSON.stringify(accepted.missing ?? accepted.message));
  });

  test('AC-CAT-019-01-02', async () => {
    const product = await productAsync('Fertiliser');
    const saved = await saveCertificateAsync({
      productId: product.id,
      type: 'Import permit',
      number: 'IP-2026-14',
      issuer: 'Pest Control Products Board',
      validFromUtc: days(-5),
      validToUtc: days(360),
      file: { fileName: 'permit.pdf', contentType: 'application/pdf', bytes: Buffer.from('%PDF-1.4 permit') },
      customer: await complianceAsync(),
    });
    assert.equal(saved.ok, true, saved.message);
    assert.equal(saved.certificate.type, 'Import permit');
    assert.equal(saved.certificate.number, 'IP-2026-14');
    assert.equal(saved.certificate.issuer, 'Pest Control Products Board');
    assert.equal(saved.certificate.validFromUtc, days(-5).slice(0, 4) + saved.certificate.validFromUtc.slice(4));
    assert.ok(saved.certificate.validToUtc);
    assert.equal(saved.fileKept, true);
    const download = await repository('Download').getByIdAsync(Number(saved.certificate.downloadId));
    assert.equal(download.filename, 'permit.pdf');
    // valid-to before valid-from is refused and nothing is stored
    const before = (await certificatesAsync({ productId: product.id })).length;
    const refused = await saveCertificateAsync({
      productId: product.id,
      type: 'Import permit',
      number: 'IP-BAD',
      issuer: 'Pest Control Products Board',
      validFromUtc: days(30),
      validToUtc: days(10),
      customer: await complianceAsync(),
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.refused, true);
    assert.equal(refused.nothingSaved, true);
    assert.equal((await certificatesAsync({ productId: product.id })).length, before);
    // the change is audited (AUD-CAT-008)
    const trail = await auditTrailAsync({ entity: 'ProductCertificate', entityId: saved.certificate.id });
    assert.ok(trail.some((e) => e.event === 'AUD-CAT-008'), JSON.stringify(trail));
  });

  test('AC-CAT-019-02-01', async () => {
    const product = await productAsync('Seed treatment', { vendorId: 201 });
    const certificate = await saveCertificateAsync({
      productId: product.id,
      type: 'Phytosanitary certificate',
      number: 'PH-7',
      issuer: 'KEPHIS',
      validFromUtc: days(-100),
      validToUtc: days(10),
      customer: await complianceAsync(),
    });
    assert.equal(certificate.ok, true, certificate.message);
    const vendor = await repository('Vendor').getByIdAsync(201);
    const compliance = await complianceAsync();
    const sellerBefore = (await messagesTo(vendor.email)).length;
    const staffBefore = (await messagesTo(compliance.email)).length;
    // with no warning period stated, the task says so and warns nobody
    const silent = await runCertificateTaskAsync({ storeId: 1 });
    assert.equal(silent.warningDaysStated, false);
    assert.match(silent.note, /no default/);
    assert.equal(silent.warned.length, 0);
    await withSettingsAsync({ 'cat.certificates.warningdays': 30 }, async () => {
      const first = await runCertificateTaskAsync({ storeId: 1 });
      const warned = first.warned.find((w) => Number(w.certificateId) === Number(certificate.certificate.id));
      assert.ok(warned, JSON.stringify(first.warned));
      assert.equal(warned.days, 10);
      assert.ok(warned.told.to.includes(vendor.email), JSON.stringify(warned.told));
      assert.ok(warned.told.to.includes(compliance.email), JSON.stringify(warned.told));
      const row = await repository('ProductCertificate').getByIdAsync(Number(certificate.certificate.id));
      assert.equal(row.status, CERTIFICATE_STATE.ExpiringSoon);
      assert.equal((await messagesTo(vendor.email)).length, sellerBefore + 1);
      assert.equal((await messagesTo(compliance.email)).length, staffBefore + 1);
      // once per certificate: a second run warns nobody again
      const second = await runCertificateTaskAsync({ storeId: 1 });
      assert.equal(
        second.warned.some((w) => Number(w.certificateId) === Number(certificate.certificate.id)),
        false,
      );
      assert.equal((await messagesTo(vendor.email)).length, sellerBefore + 1);
    });
  });

  test('AC-CAT-019-02-02', async () => {
    const category = await regulatedCategoryAsync(['registrationNumber'], true);
    let certificate = null;
    const product = await onSaleAsync('Pressure cooker', { categoryIds: [category.id] }, async (row) => {
      const filled = await saveRegulatoryValuesAsync({
        productId: row.id, values: { registrationNumber: 'KEBS-1' }, customer: await complianceAsync(),
      });
      assert.equal(filled.stored, 1, JSON.stringify(filled));
      // a certificate that is already valid, so the listing can go on sale, and expires today
      certificate = await saveCertificateAsync({
        productId: row.id,
        type: 'Standards mark',
        number: 'SM-3',
        issuer: 'KEBS',
        validFromUtc: days(-400),
        validToUtc: days(1),
        customer: await complianceAsync(),
      });
      assert.equal(certificate.ok, true, certificate.message);
    });
    // the certificate has now expired
    const stored = await repository('ProductCertificate').getByIdAsync(Number(certificate.certificate.id));
    await repository('ProductCertificate').updateAsync({ ...stored, validToUtc: days(-1) });
    const ran = await runCertificateTaskAsync({ storeId: 1 });
    assert.ok(ran.expired.includes(certificate.certificate.id), JSON.stringify(ran.expired));
    assert.ok(ran.paused.includes(product.id), JSON.stringify(ran.paused));
    const state = await listingStateAsync(product.id);
    assert.equal(state.state, LISTING_STATE.Paused);
    assert.ok((state.pauseReasons ?? []).includes(LISTING_PAUSE_REASON.CertificateExpired),
      JSON.stringify(state.pauseReasons));
    const row = await repository('Product').getByIdAsync(Number(product.id));
    assert.equal(row.published, false);
    const trail = await auditTrailAsync({
      entity: 'ProductCertificate', entityId: certificate.certificate.id,
    });
    const entry = trail.find((e) => e.event === 'AUD-CAT-008' && e.actor === 'system (certificates)');
    assert.ok(entry, JSON.stringify(trail));
    assert.equal(entry.after.listingPaused, product.id);
  });

  test('AC-CAT-019-03-01', async () => {
    const category = await regulatedCategoryAsync(['registrationNumber'], false);
    const product = await onSaleAsync('Hand sanitiser', { categoryIds: [category.id] }, async (row) => {
      await saveRegulatoryValuesAsync({
        productId: row.id, values: { registrationNumber: 'PPB-55' }, customer: await complianceAsync(),
      });
      const certificate = await saveCertificateAsync({
        productId: row.id,
        type: 'Retention licence',
        number: 'RL-8',
        issuer: 'Pharmacy and Poisons Board',
        validFromUtc: days(-10),
        validToUtc: days(300),
        customer: await complianceAsync(),
      });
      assert.equal(certificate.ok, true, certificate.message);
    });
    // a user without the permission changes nothing
    const denied = await setComplianceStatusAsync({
      productId: product.id, status: COMPLIANCE_STATE.Validated, customer: await catalogueAsync(),
    });
    assert.equal(denied.denied, true);
    assert.equal(denied.permission, 'Misc.Catalogue.Compliance.CreateEditDelete');
    assert.equal(denied.nothingChanged, true);
    const compliance = await complianceAsync();
    // Pending -> Validated
    const validated = await setComplianceStatusAsync({
      productId: product.id, status: COMPLIANCE_STATE.Validated, customer: compliance,
    });
    assert.equal(validated.state, COMPLIANCE_STATE.Validated);
    // Validated -> Escalated is not a transition SM-CAT-03 allows
    const wrong = await setComplianceStatusAsync({
      productId: product.id, status: COMPLIANCE_STATE.Escalated, customer: compliance,
    });
    assert.equal(wrong.ok, false);
    assert.equal(wrong.nothingChanged, true);
    // Flagged needs a reason
    const noReason = await setComplianceStatusAsync({
      productId: product.id, status: COMPLIANCE_STATE.Flagged, customer: compliance,
    });
    assert.equal(noReason.messageKey, 'Cat.ReasonRequired');
    const flagged = await setComplianceStatusAsync({
      productId: product.id,
      status: COMPLIANCE_STATE.Flagged,
      reason: 'The registration number does not match the register.',
      customer: compliance,
    });
    assert.equal(flagged.state, COMPLIANCE_STATE.Flagged);
    const escalated = await setComplianceStatusAsync({
      productId: product.id, status: COMPLIANCE_STATE.Escalated, customer: compliance,
    });
    assert.equal(escalated.state, COMPLIANCE_STATE.Escalated);
    // Barred: the listing is withdrawn and cannot be submitted again
    const barred = await setComplianceStatusAsync({
      productId: product.id,
      status: COMPLIANCE_STATE.Barred,
      reason: 'The product is not registered.',
      customer: compliance,
    });
    assert.equal(barred.state, COMPLIANCE_STATE.Barred);
    assert.equal(barred.maySubmit, false);
    assert.equal(barred.withdrawn.ok, true, JSON.stringify(barred.withdrawn));
    assert.equal((await listingStateAsync(product.id)).state, LISTING_STATE.Withdrawn);
    const stored = await complianceStatusAsync({ productId: product.id });
    assert.equal(stored.status, COMPLIANCE_STATE.Barred);
    const refused = await submitListingAsync({ productId: product.id, customer: await catalogueAsync() });
    assert.equal(refused.ok, false);
    assert.ok((refused.missing ?? []).includes('a compliance status that is not barred')
      || /barred|withdrawn/i.test(refused.message ?? ''), JSON.stringify(refused));
  });
});

/* ================================================================= PRD-CAT-020 === */

describe('PRD-CAT-020 origin and provenance content', () => {
  async function producerAsync(label, extra = {}) {
    n += 1;
    return repository('Manufacturer').insertAsync({
      name: `${label} ${n}`,
      description: 'A smallholder factory in the highlands.',
      pictureId: 7,
      published: true,
      createdOnUtc: new Date().toISOString(),
      ...extra,
    });
  }

  test('AC-CAT-020-01-01', async () => {
    const producer = await producerAsync('Kangaita Factory');
    const product = await productAsync('Single-origin black tea', { manufacturerId: producer.id });
    // the producer page lists the producer's products that are on sale (native Manufacturer page)
    const sibling = await onSaleAsync('Single-origin green tea', { manufacturerId: producer.id });
    const view = await provenanceViewAsync({ productId: product.id });
    assert.equal(view.ok, true, view.message);
    assert.equal(view.producer.id, producer.id);
    assert.equal(view.producer.name, producer.name);
    assert.equal(view.producer.description, 'A smallholder factory in the highlands.');
    assert.equal(view.producer.pictureId, 7);
    assert.equal(view.producer.link, `/manufacturer/${producer.id}`);
    assert.ok(view.producer.products.some((p) => Number(p.id) === Number(sibling.id)),
      JSON.stringify(view.producer.products));
  });

  test('AC-CAT-020-01-02', async () => {
    n += 1;
    const systemName = `factory-story-${n}`;
    await repository('Topic').insertAsync({
      systemName,
      title: 'The story of the Kangaita factory',
      body: 'Picked by hand, 2 100 metres above sea level.',
      published: true,
    });
    const producer = await producerAsync('Michimikuru Factory', { storyTopicSystemName: systemName });
    const product = await productAsync('Hand-picked tea', { manufacturerId: producer.id });
    const view = await provenanceViewAsync({ productId: product.id });
    assert.equal(view.story.systemName, systemName);
    assert.equal(view.story.title, 'The story of the Kangaita factory');
    assert.equal(view.story.url, `/t/${systemName}`);
    // an unpublished story is not offered
    const topic = await repository('Topic').getOneAsync((t) => t.systemName === systemName);
    await repository('Topic').updateAsync({ ...topic, published: false });
    const hidden = await provenanceViewAsync({ productId: product.id });
    assert.equal(hidden.story, null);
    await repository('Topic').updateAsync({ ...topic, published: true });
  });

  test('AC-CAT-020-02-01', async () => {
    const producer = await producerAsync('Chikondi Crafts');
    const product = await productAsync('Carved soapstone bowl', { manufacturerId: producer.id });
    const shown = await saveProvenanceDocumentAsync({
      productId: product.id,
      title: 'Certificate of origin',
      kind: 'proof of origin',
      file: { fileName: 'origin.pdf', contentType: 'application/pdf', bytes: Buffer.from('%PDF-1.4 origin') },
      customer: await catalogueAsync(),
    });
    assert.equal(shown.ok, true, shown.message);
    assert.equal(shown.shownToShoppers, true);
    const internal = await saveProvenanceDocumentAsync({
      productId: product.id,
      title: 'Internal supplier audit',
      internal: true,
      customer: await catalogueAsync(),
    });
    assert.equal(internal.shownToShoppers, false);
    const view = await provenanceViewAsync({ productId: product.id });
    const titles = view.documents.map((d) => d.title);
    assert.ok(titles.includes('Certificate of origin'), JSON.stringify(titles));
    assert.equal(titles.includes('Internal supplier audit'), false);
    assert.ok(view.documents[0].downloadId);
  });

  test('AC-CAT-020-02-02', async () => {
    const product = await productAsync('Woven basket');
    const refused = await saveProvenanceDocumentAsync({
      productId: product.id,
      title: 'Proof of origin',
      file: { fileName: 'origin.exe', contentType: 'application/octet-stream', bytes: Buffer.from('MZ not a document') },
      customer: await catalogueAsync(),
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.refusedByUploadPolicy, true);
    assert.equal(refused.downloadCreated, false);
    assert.equal(refused.owner, 'PRD-ADM-008');
    assert.equal(refused.rule, 'BR-CAT-003');
    assert.ok(refused.messageKey, JSON.stringify(refused));
    const view = await provenanceViewAsync({ productId: product.id });
    assert.equal(view.documents.length, 0);
  });
});

/* ================================================================= PRD-CAT-029 === */

describe('PRD-CAT-029 product reviews and ratings', () => {
  /** A completed order for the buyer, so the after-purchase rule is satisfied. */
  async function boughtAsync(productId, customerId) {
    const order = await repository('Order').insertAsync({
      customerId: Number(customerId),
      orderStatus: 'Complete',
      orderTotal: 100,
      createdOnUtc: new Date().toISOString(),
    });
    await repository('OrderItem').insertAsync({
      orderId: order.id, productId: Number(productId), quantity: 1, priceInclTax: 100,
    });
    return order;
  }

  test('AC-CAT-029-01-01', async () => {
    const product = await productAsync('Charcoal stove');
    const buyer = await buyerAsync();
    await withSettingsAsync({
      'catalogsettings.productreviewpossibleonlyafterpurchasing': true,
    }, async () => {
      const refused = await writeReviewAsync({
        productId: product.id, title: 'Good', reviewText: 'Works well.', rating: 5, customer: buyer,
      });
      assert.equal(refused.ok, false);
      assert.equal(refused.messageKey, 'Reviews.ProductReviewPossibleOnlyAfterPurchasing');
      assert.equal(refused.native, true);
      assert.equal((await reviewsAsync({ productId: product.id, approvedOnly: false })).length, 0);
      await boughtAsync(product.id, buyer.id);
      const accepted = await writeReviewAsync({
        productId: product.id, title: 'Good', reviewText: 'Works well.', rating: 5, customer: buyer,
      });
      assert.equal(accepted.ok, true, accepted.message);
    });
  });

  test('AC-CAT-029-01-02', async () => {
    const product = await productAsync('Solar lamp');
    const buyer = await buyerAsync();
    await boughtAsync(product.id, buyer.id);
    await withSettingsAsync({
      'catalogsettings.productreviewpossibleonlyafterpurchasing': true,
      'catalogsettings.productreviewsmustbeapproved': true,
      'catalogsettings.onereviewperproductfromcustomer': false,
    }, async () => {
      const written = await writeReviewAsync({
        productId: product.id,
        title: 'Bright enough to read by',
        reviewText: 'Four hours of light from a day in the sun.',
        rating: 4,
        customer: buyer,
      });
      assert.equal(written.ok, true, written.message);
      assert.equal(written.review.title, 'Bright enough to read by');
      assert.equal(written.review.reviewText, 'Four hours of light from a day in the sun.');
      assert.equal(written.review.rating, 4);
      assert.equal(written.shown, false);
      assert.equal(written.waitsForApproval, true);
      // nothing is shown to shoppers before approval
      assert.equal((await reviewsAsync({ productId: product.id })).length, 0);
      const approved = await approveReviewAsync({
        reviewId: written.review.id, customer: await adminAsync(),
      });
      assert.equal(approved.ok, true, approved.message);
      const shown = await reviewsAsync({ productId: product.id });
      assert.equal(shown.length, 1);
      assert.equal(shown[0].rating, 4);
    });
  });

  test('AC-CAT-029-01-03', async () => {
    const product = await productAsync('Water filter');
    const buyer = await buyerAsync();
    await boughtAsync(product.id, buyer.id);
    await withSettingsAsync({
      'catalogsettings.onereviewperproductfromcustomer': true,
      'catalogsettings.productreviewpossibleonlyafterpurchasing': false,
      'catalogsettings.productreviewsmustbeapproved': false,
    }, async () => {
      const first = await writeReviewAsync({
        productId: product.id, title: 'Clean water', reviewText: 'No taste of chlorine.', rating: 5, customer: buyer,
      });
      assert.equal(first.ok, true, first.message);
      const second = await writeReviewAsync({
        productId: product.id, title: 'Again', reviewText: 'Still good.', rating: 4, customer: buyer,
      });
      assert.equal(second.ok, false);
      assert.equal(second.onePerCustomer, true);
      assert.equal(second.native, true);
      assert.equal((await reviewsAsync({ productId: product.id, approvedOnly: false })).length, 1);
    });
  });

  test('AC-CAT-029-01-04', async () => {
    const product = await productAsync('Bicycle pump');
    const buyer = await buyerAsync();
    await withSettingsAsync({
      'captchasettings.enabled': true,
      'captchasettings.showonproductreviewpage': true,
      'catalogsettings.productreviewpossibleonlyafterpurchasing': false,
      'catalogsettings.onereviewperproductfromcustomer': false,
    }, async () => {
      const refused = await writeReviewAsync({
        productId: product.id, title: 'Fine', reviewText: 'Pumps air.', rating: 4, customer: buyer,
      });
      assert.equal(refused.ok, false);
      assert.equal(refused.captchaRequired, true);
      assert.equal(refused.native, true);
      assert.equal((await reviewsAsync({ productId: product.id, approvedOnly: false })).length, 0);
      const accepted = await writeReviewAsync({
        productId: product.id,
        title: 'Fine',
        reviewText: 'Pumps air.',
        rating: 4,
        customer: buyer,
        captchaValid: true,
      });
      assert.equal(accepted.ok, true, accepted.message);
    });
  });

  test('AC-CAT-029-01-05', async () => {
    const product = await productAsync('Rain gauge');
    const buyer = await buyerAsync();
    const other = await byEmail('export.buyer@example.com');
    const written = await withSettingsAsync({
      'catalogsettings.productreviewsmustbeapproved': false,
      'catalogsettings.productreviewpossibleonlyafterpurchasing': false,
      'catalogsettings.onereviewperproductfromcustomer': false,
    }, () => writeReviewAsync({
      productId: product.id, title: 'Accurate', reviewText: 'Matches the forecast.', rating: 5, customer: buyer,
    }));
    assert.equal(written.ok, true, written.message);
    const yes = await markReviewHelpfulAsync({
      reviewId: written.review.id, helpful: true, customer: other,
    });
    assert.equal(yes.ok, true, yes.message);
    assert.equal(yes.helpfulYesTotal, 1);
    assert.equal(yes.helpfulNoTotal, 0);
    assert.equal(yes.native, 'ProductReviewHelpfulness');
    const no = await markReviewHelpfulAsync({
      reviewId: written.review.id, helpful: false, customer: buyer,
    });
    assert.equal(no.helpfulNoTotal, 1);
    // the same person does not count twice
    const again = await markReviewHelpfulAsync({
      reviewId: written.review.id, helpful: true, customer: other,
    });
    assert.equal(again.alreadyMarked, true);
    const row = await repository('ProductReview').getByIdAsync(Number(written.review.id));
    assert.equal(row.helpfulYesTotal, 1);
    assert.equal(row.helpfulNoTotal, 1);
  });

  test('AC-CAT-029-02-01', async () => {
    const product = await productAsync('Maize sheller');
    const buyer = await buyerAsync();
    const { subscribe } = await import('../../packages/server/src/core/events.js');
    const seen = [];
    subscribe('ProductReviewApprovedEvent', {
      area: 'CAT',
      feature: 'PRD-CAT-029',
      name: 'test listener',
      fn: async (payload) => { seen.push(payload); },
    });
    await withSettingsAsync({
      'catalogsettings.productreviewsmustbeapproved': true,
      'catalogsettings.productreviewpossibleonlyafterpurchasing': false,
      'catalogsettings.onereviewperproductfromcustomer': false,
    }, async () => {
      const written = await writeReviewAsync({
        productId: product.id, title: 'Fast', reviewText: 'A bag a minute.', rating: 5, customer: buyer,
      });
      assert.equal(written.waitsForApproval, true);
      assert.equal(written.shown, false);
      assert.equal((await reviewsAsync({ productId: product.id })).length, 0);
      // a user without the permission changes nothing
      const denied = await approveReviewAsync({ reviewId: written.review.id, customer: buyer });
      assert.equal(denied.denied, true);
      assert.equal(denied.permission, 'Catalog.ProductReviewsCreateEditDelete');
      assert.equal(denied.nothingChanged, true);
      const approved = await approveReviewAsync({
        reviewId: written.review.id, customer: await adminAsync(),
      });
      assert.equal(approved.shown, true);
      assert.equal(approved.event, 'ProductReviewApprovedEvent');
      assert.equal((await reviewsAsync({ productId: product.id })).length, 1);
      assert.ok(seen.some((p) => Number(p.reviewId) === Number(written.review.id)), JSON.stringify(seen));
    });
  });

  test('AC-CAT-029-02-02', async () => {
    const product = await productAsync('Knapsack sprayer');
    const buyer = await buyerAsync();
    const written = await withSettingsAsync({
      'catalogsettings.productreviewsmustbeapproved': false,
      'catalogsettings.productreviewpossibleonlyafterpurchasing': false,
      'catalogsettings.onereviewperproductfromcustomer': false,
    }, () => writeReviewAsync({
      productId: product.id, title: 'Leaks', reviewText: 'The seal gave way.', rating: 2, customer: buyer,
    }));
    assert.equal(written.ok, true, written.message);
    const admin = await adminAsync();
    // the setting off: the reply is shown but nobody is told
    const quiet = await withSettingsAsync({
      'catalogsettings.notifycustomeraboutproductreviewreply': false,
    }, () => replyToReviewAsync({
      reviewId: written.review.id,
      replyText: 'We are sending a replacement seal.',
      customer: admin,
    }));
    assert.equal(quiet.replyShown, true);
    assert.equal(quiet.reviewerTold, null);
    const before = (await messagesTo(buyer.email)).length;
    const told = await withSettingsAsync({
      'catalogsettings.notifycustomeraboutproductreviewreply': true,
    }, () => replyToReviewAsync({
      reviewId: written.review.id,
      replyText: 'The replacement seal is on its way.',
      customer: admin,
    }));
    assert.equal(told.review.replyText, 'The replacement seal is on its way.');
    assert.deepEqual(told.reviewerTold, { to: buyer.email });
    const after = await messagesTo(buyer.email);
    assert.equal(after.length, before + 1);
    assert.equal(after.at(-1).event, 'Catalogue.ReviewReply.CustomerNotification');
  });
});

/* ================================================================= PRD-CAT-033 === */

describe('PRD-CAT-033 promoted listings with fees', () => {
  const day = (count) => new Date(Date.now() + count * 86400000).toISOString();

  async function typeAsync(extra = {}) {
    n += 1;
    const saved = await savePlacementTypeAsync({
      name: `Home page ${n}`,
      feePerPeriod: 5000,
      periodDays: 7,
      maximumSlots: null,
      nativeFlag: 'ShowOnHomepage',
      customer: await marketingAsync(),
      ...extra,
    });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    return saved.placementType;
  }

  test('AC-CAT-033-01-01', async () => {
    const type = await typeAsync();
    const product = await onSaleAsync('Woven mat', { vendorId: 201 });
    const seller = await sellerAsync();
    const asked = await requestPlacementAsync({
      productId: product.id,
      placementTypeId: type.id,
      fromUtc: day(1),
      toUtc: day(14),
      customer: seller,
    });
    assert.equal(asked.ok, true, asked.message);
    assert.equal(asked.state, PLACEMENT_STATE.Requested);
    assert.equal(asked.days, 13);
    assert.equal(asked.periods, 2);
    assert.equal(asked.fee, 10000);
    // a listing that is not on sale cannot be promoted
    const draft = await productAsync('Unsold mat', { vendorId: 201 });
    const refused = await requestPlacementAsync({
      productId: draft.id,
      placementTypeId: type.id,
      fromUtc: day(1),
      toUtc: day(7),
      customer: seller,
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.nothingCreated, true);
  });

  test('AC-CAT-033-01-02', async () => {
    const type = await typeAsync({ feePerPeriod: 2500, periodDays: 7 });
    const product = await onSaleAsync('Clay pot', { vendorId: 201 });
    const charges = [];
    registerProvider('IC-SEL-05', {
      area: 'SEL',
      feature: 'PRD-SEL-017',
      name: 'test seller charge ledger',
      fn: async (charge) => { charges.push(charge); return { ok: true, recorded: true, charge }; },
    });
    const asked = await requestPlacementAsync({
      productId: product.id,
      placementTypeId: type.id,
      fromUtc: day(2),
      toUtc: day(8),
      customer: await sellerAsync(),
    });
    assert.equal(asked.fee, 2500);
    const approved = await decidePlacementAsync({
      placementId: asked.placement.id, decision: 'approve', customer: await marketingAsync(),
    });
    assert.equal(approved.ok, true, JSON.stringify(approved));
    assert.equal(approved.fee, 2500);
    // the fee is recorded as a charge against the seller for the SEL settlement
    assert.ok(charges.length >= 1 || approved.charge?.owner === 'PRD-SEL-017', JSON.stringify(approved.charge));
    if (charges.length >= 1) {
      const charge = charges.at(-1);
      assert.equal(charge.kind, 'PlacementFee');
      assert.equal(charge.amount, 2500);
      assert.equal(Number(charge.vendorId), 201);
      assert.equal(charge.reference, `placement-${asked.placement.id}`);
    }
  });

  test('AC-CAT-033-02-01', async () => {
    const type = await typeAsync();
    const product = await onSaleAsync('Sisal bag', { vendorId: 201 });
    const asked = await requestPlacementAsync({
      productId: product.id,
      placementTypeId: type.id,
      fromUtc: day(-1),
      toUtc: day(3),
      customer: await sellerAsync(),
    });
    assert.equal(asked.state, PLACEMENT_STATE.Requested);
    // a user without the permission changes nothing
    const denied = await decidePlacementAsync({
      placementId: asked.placement.id, decision: 'approve', customer: await sellerAsync(),
    });
    assert.equal(denied.denied, true);
    assert.equal(denied.permission, 'Misc.Catalogue.Promotions.CreateEditDelete');
    assert.equal(denied.nothingChanged, true);
    const approved = await decidePlacementAsync({
      placementId: asked.placement.id, decision: 'approve', customer: await marketingAsync(),
    });
    assert.equal(approved.state, PLACEMENT_STATE.Approved);
    assert.equal((await repository('Product').getByIdAsync(Number(product.id))).showOnHomepage ?? false, false);
    // on the start date the task sets the native flag and the placement becomes Active
    const started = await runPlacementTaskAsync({ storeId: 1 });
    assert.ok(started.started.includes(asked.placement.id), JSON.stringify(started));
    assert.equal((await repository('Product').getByIdAsync(Number(product.id))).showOnHomepage, true);
    // on the end date the flag is cleared and the placement becomes Ended
    const live = await repository('PromotedPlacement').getByIdAsync(Number(asked.placement.id));
    await repository('PromotedPlacement').updateAsync({ ...live, toUtc: day(-1) });
    const ended = await runPlacementTaskAsync({ storeId: 1 });
    assert.ok(ended.ended.includes(asked.placement.id), JSON.stringify(ended));
    assert.equal((await repository('Product').getByIdAsync(Number(product.id))).showOnHomepage, false);
    assert.equal(
      (await repository('PromotedPlacement').getByIdAsync(Number(asked.placement.id))).status,
      PLACEMENT_STATE.Ended,
    );
  });

  test('AC-CAT-033-02-02', async () => {
    const type = await typeAsync({ maximumSlots: 1 });
    const first = await onSaleAsync('Beaded necklace', { vendorId: 201 });
    const second = await onSaleAsync('Beaded bracelet', { vendorId: 202 });
    const seller = await sellerAsync();
    const one = await requestPlacementAsync({
      productId: first.id,
      placementTypeId: type.id,
      fromUtc: day(1),
      toUtc: day(5),
      customer: seller,
    });
    const two = await requestPlacementAsync({
      productId: second.id,
      placementTypeId: type.id,
      fromUtc: day(3),
      toUtc: day(9),
      customer: null,
    });
    const marketing = await marketingAsync();
    const approved = await decidePlacementAsync({
      placementId: one.placement.id, decision: 'approve', customer: marketing,
    });
    assert.equal(approved.state, PLACEMENT_STATE.Approved);
    assert.equal(approved.lockKey, placementLockKey(type.id));
    const refused = await decidePlacementAsync({
      placementId: two.placement.id, decision: 'approve', customer: marketing,
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.messageKey, 'Cat.PlacementFull');
    assert.equal(refused.message, 'No placement slot is free for these dates.');
    assert.equal(refused.maximumSlots, 1);
    assert.equal(refused.lockKey, `cat-placement-${type.id}`);
    assert.equal(refused.nothingChanged, true);
    assert.equal(refused.rule, 'BR-CAT-022');
    assert.equal(
      (await repository('PromotedPlacement').getByIdAsync(Number(two.placement.id))).status,
      PLACEMENT_STATE.Requested,
    );
    // dates after the first placement ends are free
    const later = await repository('PromotedPlacement').getByIdAsync(Number(two.placement.id));
    await repository('PromotedPlacement').updateAsync({ ...later, fromUtc: day(6), toUtc: day(9) });
    const fits = await decidePlacementAsync({
      placementId: two.placement.id, decision: 'approve', customer: marketing,
    });
    assert.equal(fits.state, PLACEMENT_STATE.Approved, JSON.stringify(fits));
  });

  test('AC-CAT-033-02-03', async () => {
    const type = await typeAsync();
    const product = await onSaleAsync('Carved stool', { vendorId: 201 });
    const asked = await requestPlacementAsync({
      productId: product.id,
      placementTypeId: type.id,
      fromUtc: day(-1),
      toUtc: day(10),
      customer: await sellerAsync(),
    });
    await decidePlacementAsync({
      placementId: asked.placement.id, decision: 'approve', customer: await marketingAsync(),
    });
    await runPlacementTaskAsync({ storeId: 1 });
    assert.equal(
      (await repository('PromotedPlacement').getByIdAsync(Number(asked.placement.id))).status,
      PLACEMENT_STATE.Active,
    );
    assert.equal((await repository('Product').getByIdAsync(Number(product.id))).showOnHomepage, true);
    // the listing leaves Published: the placement is suspended and the flag is cleared
    const paused = await pauseListingAsync({
      productId: product.id,
      reason: LISTING_PAUSE_REASON.SellerRequest,
      customer: await adminAsync(),
    });
    assert.equal(paused.ok, true, paused.message);
    assert.equal(
      (await repository('PromotedPlacement').getByIdAsync(Number(asked.placement.id))).status,
      PLACEMENT_STATE.Suspended,
    );
    assert.equal((await repository('Product').getByIdAsync(Number(product.id))).showOnHomepage, false);
  });
});

/* ================================================================= PRD-CAT-035 === */

describe('PRD-CAT-035 listing syndication and product feeds', () => {
  test('AC-CAT-035-01-01', async () => {
    const inStock = await onSaleAsync('Tea caddy', { stockQuantity: 12, manageInventoryMethod: 1 });
    const outOfStock = await onSaleAsync('Tea strainer', {
      stockQuantity: 0, manageInventoryMethod: 1, allowBackInStockSubscriptions: false,
    });
    const backorderable = await onSaleAsync('Tea scoop', {
      stockQuantity: 0, manageInventoryMethod: 1, allowBackInStockSubscriptions: true,
    });
    const sent = [];
    const target = await saveFeedTargetAsync({
      name: `Comparison site ${n += 1}`,
      format: 'xml',
      filter: {},
      scheduleCron: '0 2 * * *',
      adapterId: 'test-comparison-adapter',
      customer: await marketingAsync(),
    });
    assert.equal(target.ok, true, JSON.stringify(target));
    const ran = await runFeedAsync({
      targetId: target.target.id,
      adapter: {
        adapterId: 'test-comparison-adapter',
        fn: async ({ rows, format }) => {
          sent.push({ rows, format });
          return { ok: true, location: 'https://example.invalid/feed.xml', items: rows.length };
        },
      },
    });
    assert.equal(ran.ok, true, ran.error);
    assert.equal(ran.status, 'Completed');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].format, 'xml');
    const ids = sent[0].rows.map((row) => Number(row.id));
    assert.ok(ids.includes(inStock.id), 'an in-stock listing on sale is in the feed');
    assert.ok(ids.includes(backorderable.id), 'a backorderable listing is in the feed');
    assert.equal(ids.includes(outOfStock.id), false, 'an out-of-stock listing is not in the feed');
    assert.equal(ran.run.itemCount, sent[0].rows.length);
    assert.ok(ran.run.startedUtc);
  });

  test('AC-CAT-035-01-02', async () => {
    const stays = await onSaleAsync('Tea tin', { stockQuantity: 9, manageInventoryMethod: 1 });
    const goes = await onSaleAsync('Tea tray', { stockQuantity: 9, manageInventoryMethod: 1 });
    const target = await saveFeedTargetAsync({
      name: `Marketplace ${n += 1}`,
      format: 'csv',
      filter: {},
      adapterId: 'test-marketplace-adapter',
      customer: await marketingAsync(),
    });
    const rowsOf = async () => {
      const ran = await runFeedAsync({
        targetId: target.target.id,
        adapter: { fn: async ({ rows }) => ({ ok: true, items: rows.length }) },
      });
      assert.equal(ran.ok, true, ran.error);
      return ran.rows.map((row) => Number(row.id));
    };
    const first = await rowsOf();
    assert.ok(first.includes(stays.id));
    assert.ok(first.includes(goes.id));
    const paused = await pauseListingAsync({
      productId: goes.id,
      reason: LISTING_PAUSE_REASON.SellerRequest,
      customer: await adminAsync(),
    });
    assert.equal(paused.ok, true, paused.message);
    const second = await rowsOf();
    assert.ok(second.includes(stays.id));
    assert.equal(second.includes(goes.id), false, 'the paused listing is gone at the next run');
  });

  test('AC-CAT-035-01-03', async () => {
    const target = await saveFeedTargetAsync({
      name: `Failing target ${n += 1}`,
      format: 'xml',
      filter: {},
      adapterId: 'test-failing-adapter',
      customer: await marketingAsync(),
    });
    const marketing = await marketingAsync();
    const admin = await adminAsync();
    const before = (await messagesTo(marketing.email)).length;
    const ran = await runFeedAsync({
      targetId: target.target.id,
      adapter: { fn: async () => { throw new Error('the target refused the upload (503)'); } },
    });
    assert.equal(ran.ok, false);
    assert.equal(ran.status, 'Failed');
    assert.equal(ran.error, 'the target refused the upload (503)');
    assert.ok(ran.staffNotified.includes(marketing.email), JSON.stringify(ran.staffNotified));
    assert.ok(ran.staffNotified.includes(admin.email), JSON.stringify(ran.staffNotified));
    const after = await messagesTo(marketing.email);
    assert.equal(after.length, before + 1);
    assert.equal(after.at(-1).event, 'Catalogue.FeedRunFailed.StaffNotification');
    const runs = await feedRunsAsync({ targetId: target.target.id });
    assert.equal(runs.at(-1).status, 'Failed');
    assert.equal(runs.at(-1).error, 'the target refused the upload (503)');
  });
});
