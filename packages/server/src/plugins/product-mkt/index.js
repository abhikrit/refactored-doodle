// Product.MKT - Marketing, promotions, loyalty, content and SEO
// Spec: docs/prd/modules/PRD-MKT.md (wave 5 Engage and run)
// 14 features, 106 acceptance criteria.
//
// BR-MKT-001: the native discount evaluation is used unchanged and MKT registers no price or
// order-total override - CAT-042 owns those (OVR-REG). What MKT plugs into the CHK-003 override
// is the buy-X-get-Y line subtotal (IC-MKT-01 as IC-CHK-05) and the limited-use discount
// participant (IC-MKT-04 as IC-CHK-06).
// BR-MKT-008: a policy version is immutable; MKT-008 is held by WF-ENG, so its answers carry the
// label. BR-MKT-012: consent gating of a widget is the SEC-007 override's, not MKT's.
// BR-MKT-015: every MKT setting key is in the key catalogue below, the credentials of the bundled
// plugins are flagged secret, and the MKT event codes go out through IC-TRK-04.

import { Router } from 'express';
import { answerFor, statusFor } from '../../core/answer.js';
import { definePlugin } from '../../core/plugin-host.js';
import { declareSettingKeys } from '../../core/pack-loader.js';
import { currentCustomerAsync } from '../product-iam/services/identity.js';
import { registerEventCode } from '../product-trk/services/event-codes.js';
import {
  registerSubtotalAdjuster, registerPlacementParticipant,
} from '../product-chk/services/validation.js';
import {
  submitRevisionAsync, decideRevisionAsync, revisionsAsync, revisionAsync,
  approvalEnabledAsync, policyTopicsAsync, effectivePolicyVersionAsync, policyHistoryAsync,
  editPolicyVersionAsync, makeEffectiveAsync, runPolicyScheduleTaskAsync,
  registerContracts, registerApprovalGate, REVISION_STATE, POLICY_STATE, CONTENT_TYPES, LABEL,
} from './services/revisions.js';
import {
  saveDiscountAsync, deleteDiscountAsync, discountsAsync, saveRequirementAsync,
  requirementsAsync, applicableDiscountsAsync, limitationCheckAsync, applyCouponAsync,
  cartCouponsAsync, removeCouponAsync, recordUsageAsync, usageHistoryAsync, usageReportAsync,
  saveBuyXGetYAsync, buyXGetYRulesAsync, lineSubtotalAsync, placementParticipantAsync,
  runReservationExpiryAsync, reservationsAsync, saveSellerPriceAsync, sellerPriceForAsync,
  registerRequirementRules, discountLockKey, DISCOUNT_TYPE, LIMITATION, REQUIREMENT_RULES,
  RESERVATION_STATE,
} from './services/discounts.js';
import {
  rewardPointsSettingsAsync, awardPointsAsync, reducePointsAsync, pointsBalanceAsync,
  redeemPointsAsync, usePointsAsync, myPointsAsync, saveRewardPointsSettingsAsync,
  issueForOrderAsync, activateForOrderAsync, saveGiftCardAsync, giftCardsAsync,
  remainingAmountAsync, applyGiftCardAsync, recordGiftCardUseAsync, cancelGiftCardUseAsync,
  giftCardReportAsync, GIFT_CARD_TYPE, GC_CONC_NOTE,
} from './services/loyalty.js';
import {
  saveSubscriptionTypeAsync, subscriptionTypesAsync, subscribeAsync, activateSubscriptionAsync,
  requestUnsubscribeAsync, subscribersAsync, saveCampaignAsync, campaignsAsync, sendCampaignAsync,
  sendTestEmailAsync, queuedEmailsAsync, registerOmnisendConsumers, syncContactsAsync,
  omnisendContactsAsync, brevoStateAsync, omnisendConfigureAsync, reminderSettingsAsync,
  saveReminderSettingsAsync, runAbandonedCartTaskAsync, remindersSentAsync, consentRuleAsync,
  FOLLOW_UP_TEMPLATES,
} from './services/campaigns.js';
import {
  savePopupAsync, setPopupStateAsync, popupsAsync, runPopupScheduleTaskAsync, popupForPageAsync,
  closePopupAsync, popupSubscribeAsync, popupReportAsync, widgetConsentAsync,
  POPUP_STATE, PAGE_RULES, WIDGET_SYSTEM_NAME, WIDGET_ZONE,
} from './services/popups.js';
import {
  saveTopicAsync, topicForStorefrontAsync, saveBlogPostAsync, blogAsync, saveNewsItemAsync,
  newsAsync, saveMenuAsync, menuAsync, savePollAsync, voteAsync, saveSlideAsync, deleteSlideAsync,
  sliderAsync, policyLinksAsync, helpPagesAsync, onboardingContentAsync, seoSettingsAsync,
  pageHeadAsync, generateMetaTextAsync, sitemapAsync, canonicalAsync, languageUrlAsync,
  tagWidgetsAsync, customHeadTagsAsync, saveCustomHeadTagAsync, socialAsync, attributeOrderAsync,
  attributionsAsync, NATIVE_POLICY_TOPICS,
} from './services/content.js';
import {
  captureProfileAsync, saveCustomerAttributeAsync, setCustomerAttributeAsync,
  saveVendorAttributeAsync, setVendorAttributeAsync, saveSegmentRuleAsync, segmentRulesAsync,
  runSegmentTaskAsync, segmentMembersAsync, saveAffiliateAsync, affiliatesAsync,
  arriveFromAffiliateAsync, affiliateOrdersAsync, notifyAffiliateAsync, referralCodeAsync,
  recordReferralAsync, qualifyReferralAsync, referralsAsync, myReferralsAsync,
  saveCommissionRuleAsync, commissionRulesAsync, accrueCommissionAsync,
  runCommissionHoldTaskAsync, reverseCommissionAsync, payCommissionAsync, commissionsAsync,
  referralReportAsync, registerReferralConsumers, segmentLockKey,
  REFERRAL_STATE, COMMISSION_STATE,
} from './services/segments.js';

export default definePlugin({
  area: 'MKT',
  startupOrder: 3400,
  async install(ctx) {
    // IC-MKT-02 the revision handler, IC-MKT-03 the effective policy version
    registerContracts();
    // BR-MKT-007: the gate is an action filter on the admin create and edit POST actions
    registerApprovalGate();
    // IC-MKT-01 the spend-band and bundle requirement rules
    registerRequirementRules();
    // IC-MKT-01 as IC-CHK-05: the buy-X-get-Y line subtotal, inside the one GetSubTotalAsync
    registerSubtotalAdjuster({
      area: 'MKT',
      feature: 'PRD-MKT-002',
      name: 'buy-X-get-Y line subtotal',
      fn: async (args) => lineSubtotalAsync(args),
    });
    // IC-MKT-04 as IC-CHK-06: the limited-use discount participant (BR-MKT-014, SM-MKT-08)
    registerPlacementParticipant({
      area: 'MKT',
      feature: 'PRD-MKT-001',
      name: 'limited-use discount reservation',
      lockKey: (context) => discountLockKey((context?.discountIds ?? [0])[0] ?? 0),
      fn: async (args) => placementParticipantAsync(args),
    });
    // the consumers of section 12.3: each only records or enqueues
    registerOmnisendConsumers();
    registerReferralConsumers();

    // BR-MKT-015 b and c: every MKT setting key is in the key catalogue, and the credentials of
    // the bundled plugins MKT configures are flagged secret, so a pack that states one is refused
    declareSettingKeys({
      owner: 'Product.MKT',
      prefixes: ['mkt.'],
      keys: [
        'rewardpointssettings.minordertotaltoawardpoints',
        'remindersettings.processingstartdateutc',
        'sitemapxmlsettings.includedentitytypes',
        'robotstxtsettings.additionsrules',
        'googleanalyticssettings.googleid',
        'googleanalyticssettings.enableecommerce',
        'omnisendsettings.usetracking',
        'artificialintelligencesettings.allowmetatitlegeneration',
        'artificialintelligencesettings.allowmetadescriptiongeneration',
        'artificialintelligencesettings.allowmetakeywordsgeneration',
      ],
      secretKeys: [
        'googleanalyticssettings.apisecret',
        'omnisendsettings.apikey',
        'mkt.facebookpixel.accesstoken',
      ],
    });

    // the notifications of MKT-008 and MKT-013 go out through PRD-TRK-005 (IC-TRK-04)
    for (const [code, feature, content] of [
      ['Content.RevisionPending', 'PRD-MKT-008', 'A %Content.Type% change is waiting for approval (revision %Content.Revision%).'],
      ['Content.RevisionDecided', 'PRD-MKT-008', 'Your %Content.Type% change was %Content.Decision%. %Content.Reason%'],
      ['Policy.VersionPublished', 'PRD-MKT-008', 'Policy %Policy.SystemName% version %Policy.VersionNo% is now effective.'],
      ['Mkt.Core.ReferralRewarded', 'PRD-MKT-013', 'Thank you - %Points% reward points were added for the customer you referred.'],
    ]) {
      registerEventCode({
        code,
        owner: 'Product.MKT',
        feature,
        category: 'Content',
        defaultChannels: ['email'],
        content: { email: content },
      });
    }
    // the native templates MKT-004, MKT-005 and MKT-012 send through, so the engine knows them
    for (const [code, feature, content] of [
      ['GiftCard.Notification', 'PRD-MKT-004', 'You have received a gift card worth %Amount%. The code is %Code%.'],
      ['NewsLetterSubscription.ActivationMessage', 'PRD-MKT-005', 'Please confirm your newsletter subscription: %Link%'],
      ['NewsLetterSubscription.DeactivationMessage', 'PRD-MKT-005', 'Follow this link to stop receiving the newsletter: %Link%'],
      ['OrderPlaced.AffiliateNotification', 'PRD-MKT-013', 'An order you brought was placed: %OrderNumber%.'],
      ['OrderPaid.AffiliateNotification', 'PRD-MKT-013', 'An order you brought was paid: %OrderNumber%.'],
      ...FOLLOW_UP_TEMPLATES.map((name, index) => [name, 'PRD-MKT-012', `You left items in your basket (reminder ${index + 1}).`]),
    ]) {
      registerEventCode({
        code,
        owner: 'Product.MKT',
        feature,
        category: 'Marketing',
        defaultChannels: ['email'],
        content: { email: content },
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
    /* ------------------------------------ PRD-MKT-008 content approval --------------- */
    r.get('/content/revisions', send(async (req) => ({
      ok: true,
      revisions: await revisionsAsync({ state: req.query.state ?? null, storeId: req.storeId }),
      states: Object.values(REVISION_STATE),
      contentTypes: CONTENT_TYPES,
      label: LABEL,
    })));
    r.get('/content/revisions/:id', send(async (req) => ({
      ok: true, revision: await revisionAsync(req.params.id),
    })));
    r.get('/content/approval-enabled', send((req) => approvalEnabledAsync({
      objectType: req.query.objectType ?? 'Topic', storeId: req.storeId,
    })));
    r.post('/content/revisions', send(async (req) => submitRevisionAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/content/revisions/:id/decide', send(async (req) => decideRevisionAsync({
      ...req.body, revisionId: req.params.id, customer: await who(req), storeId: req.storeId,
    })));

    /* ------------------------------------ PRD-MKT-008 policy versions ---------------- */
    r.get('/policies', send(async (req) => ({
      ok: true, policyTopics: await policyTopicsAsync(req.storeId), states: Object.values(POLICY_STATE),
    })));
    r.get('/policies/history', send(async (req) => policyHistoryAsync({
      policySystemName: req.query.policySystemName ?? null,
      customer: await who(req),
      storeId: req.storeId,
    })));
    r.get('/policies/effective', send((req) => effectivePolicyVersionAsync({
      policySystemName: req.query.policySystemName, at: req.query.at ?? null, storeId: req.storeId,
    })));
    r.post('/policies/versions/:id/edit', send(async (req) => editPolicyVersionAsync({
      versionId: req.params.id, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/policies/versions/:id/effective', send((req) => makeEffectiveAsync({
      versionId: req.params.id, storeId: req.storeId,
    })));
    r.post('/tasks/policy-schedule', send((req) => runPolicyScheduleTaskAsync({
      storeId: req.storeId,
    })));

    /* ------------------------------------ PRD-MKT-001 discounts and coupons ---------- */
    r.get('/discounts', send(async (req) => ({
      ok: true,
      discounts: await discountsAsync({ customer: await who(req), storeId: req.storeId }),
      types: Object.values(DISCOUNT_TYPE),
      limitations: Object.values(LIMITATION),
      requirementRules: Object.values(REQUIREMENT_RULES),
    })));
    r.post('/discounts', send(async (req) => saveDiscountAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/discounts/:id/delete', send(async (req) => deleteDiscountAsync({
      id: Number(req.params.id), customer: await who(req), storeId: req.storeId,
    })));
    r.get('/discounts/:id/requirements', send(async (req) => ({
      ok: true, requirements: await requirementsAsync(req.params.id),
    })));
    r.post('/discounts/:id/requirements', send(async (req) => saveRequirementAsync({
      ...req.body, discountId: req.params.id, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/discounts/applicable', send((req) => applicableDiscountsAsync({
      ...req.body, storeId: req.storeId,
    })));
    r.post('/discounts/limitation', send(async (req) => {
      const discount = await discountsAsync({ storeId: req.storeId })
        .then((rows) => rows.find((d) => Number(d.id) === Number(req.body.discountId)));
      if (!discount) return { ok: false, message: 'no such discount' };
      return { ok: true, ...await limitationCheckAsync({ discount, customer: await who(req) }) };
    }));
    r.post('/cart/coupon', send(async (req) => applyCouponAsync({
      ...req.body, sessionId: req.body.sessionId ?? req.sessionId, customer: await who(req), storeId: req.storeId,
    })));
    r.get('/cart/coupons', send(async (req) => ({
      ok: true, coupons: await cartCouponsAsync(req.query.sessionId ?? req.sessionId),
    })));
    r.post('/cart/coupon/remove', send((req) => removeCouponAsync({
      sessionId: req.body.sessionId ?? req.sessionId, code: req.body.code,
    })));
    r.get('/discounts/usage', send(async (req) => ({
      ok: true, usage: await usageHistoryAsync({ discountId: req.query.discountId ?? null }),
    })));
    r.get('/discounts/report', send(async (req) => usageReportAsync({ customer: await who(req) })));
    r.post('/discounts/usage', send((req) => recordUsageAsync({ ...req.body, storeId: req.storeId })));
    r.get('/discounts/reservations', send(async (req) => ({
      ok: true,
      reservations: await reservationsAsync({ discountId: req.query.discountId ?? null }),
      states: Object.values(RESERVATION_STATE),
    })));
    r.post('/discounts/reservations/expire', send(() => runReservationExpiryAsync({})));
    r.post('/placement/participant', send(async (req) => placementParticipantAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));

    /* ------------------------------------ PRD-MKT-002 advanced promotions ----------- */
    r.get('/buy-x-get-y', send(async () => ({ ok: true, rules: await buyXGetYRulesAsync() })));
    r.post('/buy-x-get-y', send(async (req) => saveBuyXGetYAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/line-subtotal', send(async (req) => ({
      ok: true,
      ...await lineSubtotalAsync({
        item: req.body.item,
        native: req.body.native ?? {
          subTotal: Number(req.body.item?.unitPrice ?? 0) * Number(req.body.item?.quantity ?? 1),
          discountAmount: 0,
          appliedDiscounts: [],
          maximumDiscountQty: null,
        },
        customer: await who(req),
        storeId: req.storeId,
      }),
    })));

    /* ------------------------------------ PRD-MKT-003 reward points ---------------- */
    r.get('/reward-points/settings', send(async (req) => ({
      ok: true, settings: await rewardPointsSettingsAsync({ storeId: req.storeId }),
    })));
    r.post('/reward-points/settings', send(async (req) => saveRewardPointsSettingsAsync({
      values: req.body.values ?? req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/reward-points/award', send((req) => awardPointsAsync({
      orderId: req.body.orderId, storeId: req.storeId,
    })));
    r.post('/reward-points/reduce', send((req) => reducePointsAsync({
      orderId: req.body.orderId, storeId: req.storeId,
    })));
    r.get('/reward-points/balance', send(async (req) => ({
      ok: true,
      ...await pointsBalanceAsync({
        customerId: req.query.customerId ?? (await who(req))?.id, storeId: req.storeId,
      }),
    })));
    r.post('/reward-points/redeem', send(async (req) => redeemPointsAsync({
      ...req.body, customerId: req.body.customerId ?? (await who(req))?.id, storeId: req.storeId,
    })));
    r.post('/reward-points/use', send((req) => usePointsAsync({ ...req.body, storeId: req.storeId })));
    r.get('/my/reward-points', send(async (req) => ({
      ok: true, ...await myPointsAsync({ customer: await who(req), storeId: req.storeId }),
    })));

    /* ------------------------------------ PRD-MKT-004 gift cards ------------------- */
    r.get('/gift-cards', send(async (req) => ({
      ok: true,
      giftCards: await giftCardsAsync({ customer: await who(req), storeId: req.storeId }),
      types: Object.values(GIFT_CARD_TYPE),
      concurrency: GC_CONC_NOTE,
    })));
    r.post('/gift-cards', send(async (req) => saveGiftCardAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/gift-cards/issue', send((req) => issueForOrderAsync({
      orderId: req.body.orderId, storeId: req.storeId,
    })));
    r.post('/gift-cards/activate', send(async (req) => activateForOrderAsync({
      orderId: req.body.orderId,
      trigger: req.body.trigger ?? 'order Complete',
      customer: req.body.byStaff === true ? await who(req) : null,
      storeId: req.storeId,
    })));
    r.post('/cart/gift-card', send((req) => applyGiftCardAsync({
      ...req.body, sessionId: req.body.sessionId ?? req.sessionId, storeId: req.storeId,
    })));
    r.post('/gift-cards/use', send((req) => recordGiftCardUseAsync({ ...req.body, storeId: req.storeId })));
    r.post('/gift-cards/cancel-use', send((req) => cancelGiftCardUseAsync({
      orderId: req.body.orderId, storeId: req.storeId,
    })));
    r.get('/gift-cards/:id/remaining', send(async (req) => ({
      ok: true, remaining: await remainingAmountAsync(Number(req.params.id)),
    })));
    r.get('/gift-cards/report', send(async (req) => giftCardReportAsync({ customer: await who(req) })));

    /* ------------------------------------ PRD-MKT-005 newsletter and campaigns ----- */
    r.get('/newsletter/types', send(async (req) => ({
      ok: true, types: await subscriptionTypesAsync({ storeId: req.storeId }),
    })));
    r.post('/newsletter/types', send(async (req) => saveSubscriptionTypeAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/newsletter/subscribe', send((req) => subscribeAsync({ ...req.body, storeId: req.storeId })));
    r.post('/newsletter/activation', send((req) => activateSubscriptionAsync({
      ...req.body, storeId: req.storeId,
    })));
    r.post('/newsletter/unsubscribe', send((req) => requestUnsubscribeAsync({
      ...req.body, storeId: req.storeId,
    })));
    r.get('/newsletter/subscribers', send(async (req) => ({
      ok: true, subscribers: await subscribersAsync({ customer: await who(req), storeId: req.storeId }),
    })));
    r.get('/campaigns', send(async (req) => ({
      ok: true, campaigns: await campaignsAsync({ customer: await who(req) }),
    })));
    r.post('/campaigns', send(async (req) => saveCampaignAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/campaigns/:id/send', send(async (req) => sendCampaignAsync({
      id: Number(req.params.id), customer: await who(req), storeId: req.storeId,
    })));
    r.post('/campaigns/:id/test', send(async (req) => sendTestEmailAsync({
      id: Number(req.params.id), email: req.body.email, customer: await who(req), storeId: req.storeId,
    })));
    r.get('/campaigns/queued', send(async (req) => ({
      ok: true, queued: await queuedEmailsAsync({ campaignId: req.query.campaignId ?? null }),
    })));
    r.post('/omnisend/sync-contacts', send(async (req) => syncContactsAsync({
      customer: await who(req), storeId: req.storeId,
    })));
    r.get('/omnisend/contacts', send(async () => ({ ok: true, contacts: await omnisendContactsAsync() })));
    r.post('/omnisend/configure', send(async (req) => omnisendConfigureAsync({
      action: req.body.action ?? 'Configure', customer: await who(req), storeId: req.storeId,
    })));
    r.get('/brevo', send(() => brevoStateAsync().then((state) => ({ ok: true, ...state }))));

    /* ------------------------------------ PRD-MKT-006 pop-ups --------------------- */
    r.get('/popups', send(async (req) => ({
      ok: true,
      popups: await popupsAsync({ customer: await who(req), storeId: req.storeId }),
      states: Object.values(POPUP_STATE),
      pageRules: PAGE_RULES,
      widget: WIDGET_SYSTEM_NAME,
      zone: WIDGET_ZONE,
    })));
    r.post('/popups', send(async (req) => savePopupAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/popups/:id/state', send(async (req) => setPopupStateAsync({
      id: Number(req.params.id), state: req.body.state, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/popups/for-page', send(async (req) => ({
      ok: true,
      ...await popupForPageAsync({ ...req.body, customer: await who(req), storeId: req.storeId }),
    })));
    r.post('/popups/:id/close', send((req) => closePopupAsync({
      popupId: Number(req.params.id), visitorId: req.body.visitorId, storeId: req.storeId,
    })));
    r.post('/popups/:id/subscribe', send((req) => popupSubscribeAsync({
      popupId: Number(req.params.id), ...req.body, storeId: req.storeId,
    })));
    r.get('/popups/report', send(async (req) => popupReportAsync({ customer: await who(req) })));
    r.get('/popups/consent', send(async (req) => ({
      ok: true, ...await widgetConsentAsync({ storeId: req.storeId }),
    })));
    r.post('/tasks/popup-schedule', send(() => runPopupScheduleTaskAsync({})));

    /* ------------------------------------ PRD-MKT-007 content -------------------- */
    r.post('/topics', send(async (req) => saveTopicAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.get('/topics/:systemName', send(async (req) => ({
      ok: true,
      ...await topicForStorefrontAsync({
        systemName: req.params.systemName, customer: await who(req), storeId: req.storeId,
      }),
    })));
    r.post('/blog', send(async (req) => saveBlogPostAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.get('/blog', send(async (req) => ({ ok: true, ...await blogAsync({ storeId: req.storeId }) })));
    r.post('/news', send(async (req) => saveNewsItemAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.get('/news', send(async (req) => ({ ok: true, ...await newsAsync({ storeId: req.storeId }) })));
    r.post('/menus', send(async (req) => saveMenuAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.get('/menus/:name', send(async (req) => ({
      ok: true, ...await menuAsync({ name: req.params.name, storeId: req.storeId }),
    })));
    r.post('/polls', send(async (req) => savePollAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/polls/:id/vote', send(async (req) => voteAsync({
      pollId: Number(req.params.id), answerId: req.body.answerId, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/slides', send(async (req) => saveSlideAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/slides/:id/delete', send(async (req) => deleteSlideAsync({
      id: Number(req.params.id), customer: await who(req),
    })));
    r.get('/slides', send(async (req) => ({ ok: true, slides: await sliderAsync({ storeId: req.storeId }) })));
    r.get('/policy-links', send(async (req) => ({
      ok: true, ...await policyLinksAsync({ storeId: req.storeId }), nativeTopics: NATIVE_POLICY_TOPICS,
    })));
    r.get('/help-pages', send(async (req) => ({ ok: true, ...await helpPagesAsync({ storeId: req.storeId }) })));
    r.get('/onboarding', send(async (req) => ({
      ok: true, ...await onboardingContentAsync({ customer: await who(req), storeId: req.storeId }),
    })));

    /* ------------------------------------ PRD-MKT-009 SEO ---------------------- */
    r.get('/seo/settings', send(async (req) => ({
      ok: true, settings: await seoSettingsAsync({ storeId: req.storeId }),
    })));
    r.get('/seo/page-head', send((req) => pageHeadAsync({
      entityName: req.query.entityName, entityId: req.query.entityId, storeId: req.storeId,
    })));
    r.post('/seo/generate-meta', send(async (req) => generateMetaTextAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.get('/seo/sitemap', send((req) => sitemapAsync({ storeId: req.storeId })));
    r.get('/seo/canonical', send((req) => canonicalAsync({
      requestHost: req.query.host, path: req.query.path ?? '/', storeId: req.storeId,
    })));
    r.get('/seo/language-url', send((req) => languageUrlAsync({
      path: req.query.path ?? '/', languageCode: req.query.language ?? 'en', storeId: req.storeId,
    })));

    /* ------------------------------------ PRD-MKT-010 tags and social --------- */
    r.get('/tags/widgets', send(async (req) => ({
      ok: true, ...await tagWidgetsAsync({ storeId: req.storeId }),
    })));
    r.get('/tags/custom-head', send(async (req) => ({
      ok: true, ...await customHeadTagsAsync({ storeId: req.storeId }),
    })));
    r.post('/tags/custom-head', send(async (req) => saveCustomHeadTagAsync({
      tag: req.body.tag, customer: await who(req), storeId: req.storeId,
    })));
    r.get('/social', send(async (req) => ({ ok: true, ...await socialAsync({ storeId: req.storeId }) })));
    r.post('/campaign-attribution', send((req) => attributeOrderAsync({
      ...req.body, storeId: req.storeId,
    })));
    r.get('/campaign-attribution', send(async () => ({ ok: true, rows: await attributionsAsync() })));

    /* ------------------------------------ PRD-MKT-011 segments -------------- */
    r.post('/profile', send((req) => captureProfileAsync({ ...req.body, storeId: req.storeId })));
    r.post('/customer-attributes', send(async (req) => saveCustomerAttributeAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/customer-attributes/set', send((req) => setCustomerAttributeAsync({
      ...req.body, storeId: req.storeId,
    })));
    r.post('/vendor-attributes', send(async (req) => saveVendorAttributeAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/vendor-attributes/set', send((req) => setVendorAttributeAsync(req.body)));
    r.get('/segments', send(async (req) => ({
      ok: true, rules: await segmentRulesAsync({ customer: await who(req) }),
    })));
    r.post('/segments', send(async (req) => saveSegmentRuleAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/tasks/segment', send((req) => runSegmentTaskAsync({
      ruleId: req.body?.ruleId ?? null, storeId: req.storeId,
    })));
    r.get('/segments/members', send((req) => segmentMembersAsync({
      targetRoleSystemName: req.query.role,
    }).then((out) => ({ ok: true, ...out }))));

    /* ------------------------------------ PRD-MKT-013 affiliates and referrals -- */
    r.get('/affiliates', send(async (req) => ({
      ok: true, affiliates: await affiliatesAsync({ customer: await who(req) }),
    })));
    r.post('/affiliates', send(async (req) => saveAffiliateAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/affiliates/arrive', send((req) => arriveFromAffiliateAsync({
      ...req.body, storeId: req.storeId,
    })));
    r.get('/affiliates/:id/orders', send(async (req) => ({
      ok: true,
      ...await affiliateOrdersAsync({ affiliateId: Number(req.params.id), customer: await who(req) }),
    })));
    r.post('/affiliates/notify', send((req) => notifyAffiliateAsync({ ...req.body, storeId: req.storeId })));
    r.get('/referrals', send(async (req) => ({
      ok: true,
      referrals: await referralsAsync({ customer: await who(req) }),
      states: Object.values(REFERRAL_STATE),
    })));
    r.post('/referrals', send((req) => recordReferralAsync({ ...req.body, storeId: req.storeId })));
    r.post('/referrals/qualify', send((req) => qualifyReferralAsync({
      orderId: req.body.orderId, storeId: req.storeId,
    })));
    r.get('/my/referrals', send(async (req) => ({
      ok: true, ...await myReferralsAsync({ customer: await who(req), storeId: req.storeId }),
    })));
    r.get('/my/referral-code', send(async (req) => ({
      ok: true, code: await referralCodeAsync({ customerId: (await who(req))?.id }),
    })));
    r.get('/commission-rules', send(async () => ({ ok: true, rules: await commissionRulesAsync() })));
    r.post('/commission-rules', send(async (req) => saveCommissionRuleAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.get('/commissions', send(async (req) => ({
      ok: true,
      commissions: await commissionsAsync({ customer: await who(req) }),
      states: Object.values(COMMISSION_STATE),
    })));
    r.post('/commissions/accrue', send((req) => accrueCommissionAsync({
      orderId: req.body.orderId, storeId: req.storeId,
    })));
    r.post('/commissions/:id/pay', send(async (req) => payCommissionAsync({
      id: Number(req.params.id), ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/tasks/commission-hold', send((req) => runCommissionHoldTaskAsync({ storeId: req.storeId })));
    r.get('/referrals/report', send(async (req) => referralReportAsync({ customer: await who(req) })));

    /* ------------------------------------ PRD-MKT-012 abandoned carts --------- */
    r.get('/reminders', send(async (req) => reminderSettingsAsync({
      customer: await who(req), storeId: req.storeId,
    })));
    r.post('/reminders', send(async (req) => saveReminderSettingsAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/tasks/abandoned-cart', send((req) => runAbandonedCartTaskAsync({ storeId: req.storeId })));
    r.get('/reminders/sent', send(async (req) => ({
      ok: true, sent: await remindersSentAsync({ customerId: req.query.customerId ?? null }),
    })));
    r.get('/reminders/consent', send(async (req) => ({
      ok: true, ...await consentRuleAsync({ storeId: req.storeId }),
    })));

    /* ------------------------------------ PRD-MKT-014 seller prices --------- */
    r.post('/seller/price', send(async (req) => saveSellerPriceAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.get('/seller/price', send(async (req) => sellerPriceForAsync({
      productId: req.query.productId,
      customer: await who(req),
      quantity: Number(req.query.quantity ?? 1),
      storeId: req.storeId,
    })));

    ctx.addRouter('/api/marketing', r);
    ctx.declare({
      built: true,
      builtFeatures: [
        'PRD-MKT-001', 'PRD-MKT-002', 'PRD-MKT-003', 'PRD-MKT-004', 'PRD-MKT-005',
        'PRD-MKT-006', 'PRD-MKT-007', 'PRD-MKT-008', 'PRD-MKT-009', 'PRD-MKT-010',
        'PRD-MKT-011', 'PRD-MKT-012', 'PRD-MKT-013', 'PRD-MKT-014',
      ],
      note: 'discounts and coupons, buy-X-get-Y, spend bands and bundles, reward points, gift cards, the newsletter and campaigns, pop-ups, content, content approval (held by WF-ENG), SEO, marketing tags, segments, abandoned-cart reminders, affiliates and referrals, and seller-managed prices.',
      features: ctx.features.length,
      screens: ctx.screens.length,
      states: {
        revision: Object.values(REVISION_STATE),
        policyVersion: Object.values(POLICY_STATE),
        popup: Object.values(POPUP_STATE),
        referral: Object.values(REFERRAL_STATE),
        affiliateCommission: Object.values(COMMISSION_STATE),
        discountReservation: Object.values(RESERVATION_STATE),
      },
      helpers: { segmentLockKey, discountLockKey, applicableDiscountsAsync },
    });
  },
});
