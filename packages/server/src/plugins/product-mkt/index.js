// Product.MKT - Marketing, promotions, loyalty, content and SEO
// Spec: docs/prd/modules/PRD-MKT.md (wave 5 Engage and run)
// 14 features, 106 acceptance criteria.
//
// Built so far: PRD-MKT-008 Content approval and policy versioning (held by WF-ENG, so the
// PRD's Proposed option is built and every answer carries the label). It owns IC-MKT-02 (the
// content revision handler per type) and IC-MKT-03 (GetEffectivePolicyVersion and the
// Policy.VersionPublished event that IAM-016 and SEL-006 read).
//
// The remaining MKT features are built in the later batches of this wave.

import { Router } from 'express';
import { definePlugin } from '../../core/plugin-host.js';
import { declareSettingKeys } from '../../core/pack-loader.js';
import { currentCustomerAsync } from '../product-iam/services/identity.js';
import { registerEventCode } from '../product-trk/services/event-codes.js';
import {
  submitRevisionAsync, decideRevisionAsync, revisionsAsync, revisionAsync,
  approvalEnabledAsync, policyTopicsAsync, effectivePolicyVersionAsync, policyHistoryAsync,
  editPolicyVersionAsync, makeEffectiveAsync, runPolicyScheduleTaskAsync,
  registerContracts, registerApprovalGate, REVISION_STATE, POLICY_STATE, CONTENT_TYPES, LABEL,
} from './services/revisions.js';

export default definePlugin({
  area: 'MKT',
  startupOrder: 3400,
  async install(ctx) {
    // IC-MKT-02 the revision handler, IC-MKT-03 the effective policy version
    registerContracts();
    // BR-MKT-007: the gate is an action filter on the admin create and edit POST actions
    registerApprovalGate();

    // the values the PRD does not state are pack settings with no hidden default
    declareSettingKeys({
      owner: 'Product.MKT',
      prefixes: ['mkt.'],
      keys: [],
    });

    // the notifications of MKT-008 go out through PRD-TRK-005 (IC-TRK-04)
    for (const [code, content] of [
      ['Content.RevisionPending', 'A %Content.Type% change is waiting for approval (revision %Content.Revision%).'],
      ['Content.RevisionDecided', 'Your %Content.Type% change was %Content.Decision%. %Content.Reason%'],
      ['Policy.VersionPublished', 'Policy %Policy.SystemName% version %Policy.VersionNo% is now effective.'],
    ]) {
      registerEventCode({
        code,
        owner: 'Product.MKT',
        feature: 'PRD-MKT-008',
        category: 'Content',
        defaultChannels: ['email'],
        content: { email: content },
      });
    }

    const send = (fn) => async (req, res, next) => {
      try {
        const out = await fn(req);
        res.status(out?.ok === false ? (out.denied ? 403 : 400) : 200).json(out);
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

    ctx.addRouter('/api/marketing', r);
    ctx.declare({
      built: ['PRD-MKT-008'],
      note: 'the remaining MKT features are built in the later batches of wave 5',
      features: ctx.features.length,
      screens: ctx.screens.length,
    });
  },
});
