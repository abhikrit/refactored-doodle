// Product.DOC - Documents and records
// Spec: docs/prd/modules/PRD-DOC.md (wave 4 Fulfil)
// 6 features, 45 acceptance criteria. PRD-DOC-001 and PRD-DOC-006 are held by decision DOC-LIB
// (which rendering and QR library to use is not stated in source), so the PRD's Proposed option is
// built and every answer carries the label.
//
// BR-DOC-001: DOC-001 is the only product plugin that overrides IPdfService. BR-DOC-011: the
// binaries are native Download rows and the ownership rule is a provider on the one SEC-002
// download filter. BR-DOC-060: every upload is checked by ADM-008.

import { Router } from 'express';
import { answerFor, statusFor } from '../../core/answer.js';
import { definePlugin } from '../../core/plugin-host.js';
import { declareSettingKeys } from '../../core/pack-loader.js';
import { currentCustomerAsync } from '../product-iam/services/identity.js';
import { registerEventCode } from '../product-trk/services/event-codes.js';
import {
  saveTemplateAsync, activateTemplateAsync, retireTemplateAsync, templatesAsync,
  activeTemplateAsync, generateAsync, registerRenderer, registerTokenProvider,
  tokenProvidersAsync, knownTokens, nativeTokens, NATIVE_TOKEN_GROUPS, FORMATS,
  printOrderToPdfAsync, printOrdersToPdfAsync, saveOrderPdfToDiskAsync,
  printPackagingSlipToPdfAsync, printPackagingSlipsToPdfAsync, pdfServiceEntryPoints,
  TEMPLATE_STATE, DOC_LIB_LABEL,
} from './services/templates.js';
import {
  storeDocumentAsync, documentsAsync, versionsAsync, currentVersionAsync, searchDocumentsAsync,
  placeLegalHoldAsync, releaseLegalHoldAsync, legalHoldsAsync, deleteDocumentAsync,
  registerRetentionRecordTypes, registerUploadContextsAsync, uploadToVaultAsync, vaultAsync,
  runVaultExpiryTaskAsync, registerDownloadRule, RECORD_STATE, HOLD_STATE,
  VAULT_CONTEXT, REPOSITORY_CONTEXT,
} from './services/storage.js';
import {
  verifyVersionAsync, registerHashVerifier, runIntegrityTaskAsync, verificationPageAsync,
  signDocumentAsync, verifySignatureAsync, saveWatermarkRuleAsync, watermarkRulesAsync,
  watermarkForAsync, downloadWithWatermarkAsync, saveServiceCredentialAsync,
  signingSecretKeyNames, registerSigningService, signingServiceAsync,
} from './services/integrity.js';
import {
  submitForReviewAsync, registerReviewCallbacks, mayBeIssuedAsync, approveDraftAsync,
  runComplianceExportAsync, runExportExpiryTaskAsync, downloadExportAsync, exportsAsync,
  reviewQueueAsync, EXPORT_STATE,
} from './services/review.js';
import {
  saveRequirementAsync, requirementsAsync, checkSubmissionAsync,
  submitRequirementDocumentAsync, registerValidationCallbacks, attachFromVaultAsync,
  validationsAsync, VALIDATION_STATE,
} from './services/requirements.js';
import {
  generateCommercialInvoiceAsync, generatePackingListAsync, certificateOfOriginAsync,
  recordPhytosanitaryAsync, exportSetAsync, exportSetsAsync, SET_DOCUMENTS,
} from './services/export-set.js';

export default definePlugin({
  area: 'DOC',
  // BR-DOC-001: the IPdfService override needs INopStartup Order >= 3000
  startupOrder: 3300,
  async install(ctx) {
    // BR-DOC-001: the one override of IPdfService in the product
    ctx.providers.claimOverride('IPdfService', {
      owner: 'Product.DOC',
      feature: 'PRD-DOC-001',
      startupOrder: 3300,
      note: 'Renders every document from the active DOC-001 template, keeping the native entry points and the vendor parameter (BR-DOC-001).',
    });
    // IC-DOC-01 the renderer, IC-DOC-05 the hash check
    registerRenderer();
    registerHashVerifier();
    // IC-DOC-04 the external signing service, over its mock; it answers "not configured" until a
    // credential has been stored (BR-DOC-050)
    registerSigningService(ctx.mocks ?? null);
    // IC-PLT-08 the retention classes, IC-SEC-05 the ownership rule of a document download
    registerRetentionRecordTypes();
    registerDownloadRule();
    // IC-ADM-03 the review and the validation callbacks
    registerReviewCallbacks();
    registerValidationCallbacks();
    // BR-DOC-060 the upload contexts of the vault and the repository
    await registerUploadContextsAsync();
    // DOC's own document tokens, so a template may use them (IC-DOC-02)
    registerTokenProvider({
      area: 'DOC',
      feature: 'PRD-DOC-001',
      name: 'the document tokens of DOC itself',
      tokens: ['%Document.Number%', '%Document.Type%', '%Document.IssueDate%', '%Document.VerificationUrl%'],
      fn: async ({ recordId = null }) => {
        if (recordId === null) return { tokens: {} };
        const record = await ctx.repository('DocumentRecord').getByIdAsync(Number(recordId));
        if (!record) return { tokens: {} };
        const current = await currentVersionAsync(record.id);
        return {
          tokens: {
            '%Document.Number%': record.number ?? null,
            '%Document.Type%': record.documentType,
            '%Document.IssueDate%': current?.createdOnUtc ?? record.createdOnUtc,
            '%Document.VerificationUrl%': current
              ? `/documents/verify/${current.verificationCode}`
              : null,
          },
        };
      },
    });
    // BR-DOC-060 / BR-DOC-050: the signing and reading service credentials are secret, so a pack
    // that states one is refused and an export omits it
    declareSettingKeys({
      owner: 'Product.DOC',
      prefixes: ['doc.'],
      keys: [
        'pdfsettings.logopictureid',
        'pdfsettings.ltrfontname',
        'pdfsettings.rtlfontname',
        'pdfsettings.invoicefootertextcolumn1',
        'pdfsettings.invoicefootertextcolumn2',
        'pdfsettings.letterpagesizeenabled',
        'ordersettings.generatepdfinvoiceincustomerlanguage',
      ],
      secretKeys: signingSecretKeyNames(),
    });
    // BR-DOC-060: the event codes DOC sends through PRD-TRK-005 (IC-TRK-04)
    for (const code of [
      'Documents.Ready', 'Documents.ReviewRequested', 'Documents.ReviewDecided',
      'Documents.IntegrityMismatch', 'Documents.RequirementAlert', 'Documents.VaultExpiring',
    ]) {
      registerEventCode({
        code,
        owner: 'Product.DOC',
        feature: 'PRD-DOC-001',
        category: 'Documents',
        defaultChannels: ['email'],
        content: {
          email: `${code}: %Document.Type% %Document.Number%.`,
        },
      });
    }

    const send = (fn) => async (req, res, next) => {
      try {
        const out = answerFor(await fn(req));
        res.status(statusFor(out)).json(out);
      } catch (err) { next(err); }
    };
    const who = (req) => currentCustomerAsync(req.sessionId);
    const r = Router();

    /* ---- PRD-DOC-001 the templates and the generation ----------------------------------- */
    r.get('/templates', send(async (req) => ({
      templates: await templatesAsync({
        storeId: req.storeId ?? 1, documentType: req.query.documentType ?? null,
      }),
      states: TEMPLATE_STATE,
      formats: FORMATS,
      label: DOC_LIB_LABEL,
    })));
    r.post('/templates', send(async (req) => saveTemplateAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/templates/activate', send(async (req) => activateTemplateAsync({
      ...(req.body ?? {}), customer: await who(req),
    })));
    r.post('/templates/retire', send(async (req) => retireTemplateAsync({
      ...(req.body ?? {}), customer: await who(req),
    })));
    r.get('/tokens', send(async () => ({
      native: nativeTokens(),
      groups: NATIVE_TOKEN_GROUPS,
      providers: await tokenProvidersAsync(),
      all: knownTokens(),
    })));
    r.post('/generate', send(async (req) => generateAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.get('/active-template/:documentType', send(async (req) => ({
      template: await activeTemplateAsync({
        documentType: req.params.documentType,
        storeId: req.storeId ?? 1,
        language: req.query.language ?? null,
      }),
    })));
    r.get('/pdf-service', send(async () => ({
      override: 'IPdfService',
      owner: 'PRD-DOC-001',
      entryPoints: pdfServiceEntryPoints(),
      rule: 'BR-DOC-001',
    })));
    r.post('/print/order', send(async (req) => printOrderToPdfAsync({
      ...(req.body ?? {}), storeId: req.storeId ?? 1,
    })));
    r.post('/print/orders', send(async (req) => printOrdersToPdfAsync({
      ...(req.body ?? {}), storeId: req.storeId ?? 1,
    })));
    r.post('/print/order-email', send(async (req) => saveOrderPdfToDiskAsync({
      ...(req.body ?? {}), storeId: req.storeId ?? 1,
    })));
    r.post('/print/packing-slip', send(async (req) => printPackagingSlipToPdfAsync({
      ...(req.body ?? {}), storeId: req.storeId ?? 1,
    })));
    r.post('/print/packing-slips', send(async (req) => printPackagingSlipsToPdfAsync({
      ...(req.body ?? {}), storeId: req.storeId ?? 1,
    })));

    /* ---- PRD-DOC-002 the repository, the holds and the vault ---------------------------- */
    r.get('/documents', send(async (req) => searchDocumentsAsync({
      documentType: req.query.documentType ?? null,
      number: req.query.number ?? null,
      ownerEmail: req.query.ownerEmail ?? null,
      entityType: req.query.entityType ?? null,
      entityId: req.query.entityId ?? null,
      language: req.query.language ?? null,
      dateFrom: req.query.dateFrom ?? null,
      dateTo: req.query.dateTo ?? null,
      contentText: req.query.contentText ?? null,
      status: req.query.status ?? null,
      customer: await who(req),
      storeId: req.storeId ?? 1,
    })));
    r.get('/documents/:id/versions', send(async (req) => ({
      versions: await versionsAsync(req.params.id),
      current: await currentVersionAsync(req.params.id),
    })));
    r.post('/documents', send(async (req) => storeDocumentAsync({
      ...(req.body ?? {}),
      bytes: Buffer.from(String((req.body ?? {}).content ?? ''), 'utf8'),
      uploadContext: (req.body ?? {}).uploadContext ?? REPOSITORY_CONTEXT,
      customer: await who(req),
      storeId: req.storeId ?? 1,
    })));
    r.post('/documents/delete', send(async (req) => deleteDocumentAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.get('/legal-holds', send(async (req) => ({
      holds: await legalHoldsAsync({ storeId: req.storeId ?? 1 }),
      states: HOLD_STATE,
    })));
    r.post('/legal-holds', send(async (req) => placeLegalHoldAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/legal-holds/release', send(async (req) => releaseLegalHoldAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.get('/vault', send(async (req) => {
      const customer = await who(req);
      return {
        documents: await vaultAsync({
          customerId: customer?.id ?? null, vendorId: customer?.vendorId ?? null, storeId: req.storeId ?? 1,
        }),
        context: VAULT_CONTEXT,
      };
    }));
    r.post('/vault', send(async (req) => uploadToVaultAsync({
      ...(req.body ?? {}),
      bytes: Buffer.from(String((req.body ?? {}).content ?? 'a document'), 'utf8'),
      customer: await who(req),
      storeId: req.storeId ?? 1,
    })));
    r.post('/vault/expiry-task', send(async (req) => runVaultExpiryTaskAsync({
      storeId: req.storeId ?? 1,
    })));

    /* ---- PRD-DOC-003 the integrity, the signing and the watermarks ---------------------- */
    r.post('/verify-version', send(async (req) => verifyVersionAsync({
      ...(req.body ?? {}), storeId: req.storeId ?? 1,
    })));
    r.post('/integrity-task', send(async (req) => runIntegrityTaskAsync({
      storeId: req.storeId ?? 1,
    })));
    r.get('/verify/:verificationCode', send(async (req) => verificationPageAsync({
      verificationCode: req.params.verificationCode, storeId: req.storeId ?? 1,
    })));
    r.post('/sign', send(async (req) => signDocumentAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/verify-signature', send(async (req) => verifySignatureAsync({
      ...(req.body ?? {}), storeId: req.storeId ?? 1,
    })));
    r.get('/watermark-rules', send(async (req) => ({
      rules: await watermarkRulesAsync({ storeId: req.storeId ?? 1 }),
    })));
    r.post('/watermark-rules', send(async (req) => saveWatermarkRuleAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/download', send(async (req) => {
      const customer = await who(req);
      return downloadWithWatermarkAsync({
        ...(req.body ?? {}), actor: customer?.email ?? 'staff', storeId: req.storeId ?? 1,
      });
    }));
    r.get('/signing-service', send(async (req) => signingServiceAsync({ storeId: req.storeId ?? 1 })));
    r.post('/service-credential', send(async (req) => saveServiceCredentialAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));

    /* ---- PRD-DOC-004 the review and the compliance export ------------------------------- */
    r.get('/review-queue', send(async (req) => ({
      documents: await reviewQueueAsync({ storeId: req.storeId ?? 1 }),
      states: RECORD_STATE,
    })));
    r.post('/review/submit', send(async (req) => submitForReviewAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/review/approve-draft', send(async (req) => approveDraftAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.get('/may-be-issued/:id', send(async (req) => mayBeIssuedAsync({
      documentRecordId: req.params.id,
    })));
    r.get('/exports', send(async (req) => ({
      exports: await exportsAsync({ storeId: req.storeId ?? 1 }),
      states: EXPORT_STATE,
    })));
    r.post('/exports', send(async (req) => runComplianceExportAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/exports/download', send(async (req) => downloadExportAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/exports/expiry-task', send(async (req) => runExportExpiryTaskAsync({
      storeId: req.storeId ?? 1,
    })));

    /* ---- PRD-DOC-005 the requirements --------------------------------------------------- */
    r.get('/requirements', send(async (req) => ({
      requirements: await requirementsAsync({
        processCode: req.query.processCode ?? null, storeId: req.storeId ?? 1,
      }),
    })));
    r.post('/requirements', send(async (req) => saveRequirementAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/requirements/check', send(async (req) => checkSubmissionAsync({
      ...(req.body ?? {}), storeId: req.storeId ?? 1,
    })));
    r.post('/requirements/submit', send(async (req) => submitRequirementDocumentAsync({
      ...(req.body ?? {}),
      bytes: Buffer.from(String((req.body ?? {}).content ?? 'a document'), 'utf8'),
      customer: await who(req),
      storeId: req.storeId ?? 1,
    })));
    r.post('/requirements/from-vault', send(async (req) => attachFromVaultAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.get('/validations', send(async (req) => ({
      validations: await validationsAsync({
        processCode: req.query.processCode ?? null, storeId: req.storeId ?? 1,
      }),
      states: VALIDATION_STATE,
    })));

    /* ---- PRD-DOC-006 the export document set -------------------------------------------- */
    r.get('/export-sets', send(async (req) => ({
      sets: await exportSetsAsync({ storeId: req.storeId ?? 1 }),
      documents: SET_DOCUMENTS,
      label: DOC_LIB_LABEL,
    })));
    r.get('/export-set/:orderId', send(async (req) => exportSetAsync({
      orderId: req.params.orderId, storeId: req.storeId ?? 1,
    })));
    r.post('/export-set/commercial-invoice', send(async (req) => generateCommercialInvoiceAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/export-set/packing-list', send(async (req) => generatePackingListAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/export-set/certificate-of-origin', send(async (req) => certificateOfOriginAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/export-set/phytosanitary', send(async (req) => recordPhytosanitaryAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));

    ctx.addRouter('/api/documents', r);
    ctx.declare({
      built: true,
      owns: [
        'PRD-DOC-001', 'PRD-DOC-002', 'PRD-DOC-003', 'PRD-DOC-004', 'PRD-DOC-005',
        'PRD-DOC-006',
      ],
      note: 'the template library and the one IPdfService override, the document repository with its versions, hashes, legal holds and vault, the review chain and the compliance export, the document requirements and the export document set',
    });
  },
});
