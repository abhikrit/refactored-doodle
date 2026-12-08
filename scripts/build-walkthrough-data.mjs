// Builds the module-by-module walkthrough: for each of the 24 business areas, who signs in, what
// screens they land on, what each feature does in plain words, and which Malawi Post requirements
// that module answers. Every field is derived from the registries.
import { readFileSync, writeFileSync } from 'node:fs';
import { LOGIN_FOR } from './lib/login-for.mjs';

const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
const list = (x, k) => (Array.isArray(x) ? x : (x?.[k] ?? []));
const features = list(read('packages/shared/data/features.json'), 'features');
const requirements = list(read('packages/shared/data/requirements.json'), 'requirements');
const areas = list(read('packages/shared/data/areas.json'), 'areas');
const screens = list(read('packages/shared/data/screens.json'), 'screens');
const trace = read('trace/trace.json');
const logins = read('trace/test-logins.json').filter((l) => l.signsIn !== false);
const traceById = Object.fromEntries(list(trace, 'features').map((f) => [f.id, f]));
const content = read('/tmp/claude-0/dep-content-by-area.json');

const slug = (x) => String(x).toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const nameOf = Object.fromEntries(logins.map((l) => [l.email, l.name || l.email.split('@')[0]]));
const sentence = (s) => { const t = String(s ?? '').trim().replace(/\s+/g, ' '); return t && !/[.!?]$/.test(t) ? `${t}.` : t; };

// requirement -> features, inverted, so a module can name the requirements it answers
const mpc = requirements.filter((r) => r.client === 'MPC');
const reqsForFeature = {};
for (const r of mpc) for (const id of r.features ?? []) (reqsForFeature[id] ??= []).push(r);

const out = areas.map((a) => {
  const mine = features.filter((f) => f.area === a.code);
  const myScreens = screens.filter((s) => s.area === a.code);

  // who signs in to use this module, from the specification's own "who uses it" wording
  const emails = new Set();
  for (const f of mine) {
    for (const part of String(f.whoUsesIt ?? '').split(/;|,| and /)) {
      const e = LOGIN_FOR[slug(part)];
      if (e && e.includes('@')) emails.add(e);
    }
  }

  const reqSet = new Map();
  for (const f of mine) for (const r of reqsForFeature[f.id] ?? []) reqSet.set(r.id, r);
  const reqs = [...reqSet.values()];
  const frNumbers = reqs.map((r) => r.frId).filter((x) => /^FR-/.test(x)).sort();

  const cv = content[a.code] ?? {};
  return {
    code: a.code,
    wave: a.wave,
    waveName: a.waveName ?? '',
    name: a.name.replace(/\s*\([^)]*\)\s*$/, '').trim(),
    fullName: a.name,
    featureCount: mine.length,
    p1: mine.filter((f) => f.phase === 'P1').length,
    held: mine.filter((f) => f.held).length,
    external: mine.filter((f) => f.external).length,
    conditions: mine.reduce((n, f) => n + (traceById[f.id]?.criteria ?? 0), 0),
    conditionsPassing: mine.reduce((n, f) => n + (traceById[f.id]?.criteriaPassing ?? 0), 0),
    liveContent: cv.content ?? null,
    livePages: cv.n ?? null,
    logins: [...emails].sort().map((e) => ({ email: e, name: nameOf[e] ?? e })),
    surfaces: [...new Set(myScreens.map((s) => s.surfaceLabel))],
    screens: myScreens.map((s) => ({
      id: s.id, surface: s.surfaceLabel, screen: s.screen,
      nativeOrNew: s.nativeOrNew, features: s.features ?? [],
    })),
    features: mine.map((f) => ({
      id: f.id,
      name: f.clientName || f.name,
      what: sentence(f.summary ?? f.description ?? ''),
      why: sentence(f.whyItMatters ?? ''),
      who: f.whoUsesIt || f.whoBenefits || '',
      does: (f.whatItDoes ?? []).filter(Boolean),
      phase: f.phase,
      held: !!f.held,
      external: !!f.external,
      conditions: traceById[f.id]?.criteria ?? 0,
      passing: traceById[f.id]?.criteriaPassing ?? 0,
      reqs: (reqsForFeature[f.id] ?? []).map((r) => r.frId).sort(),
    })),
    requirementCount: reqs.length,
    frCount: frNumbers.length,
    frNumbers,
    mustCount: reqs.filter((r) => r.clientPriority === 'Must').length,
    domains: [...new Set(reqs.map((r) => r.domain ?? r.area).filter(Boolean))],
  };
});

// A compact index so the page can also be read backwards: give it a requirement number and it
// names the module and features that answer it. The status wording is the plain-language form used
// in the compliance matrix, so the two artefacts agree.
const plainStatus = {
  'Compliant': 'Yes — fully met',
  'Partially compliant': 'Partly met',
  'Compliant subject to client content': 'Met, once Malawi Post supplies its own wording and artwork',
  'Compliant subject to decision': 'Met, once one business decision is confirmed',
  'Project service — not a product feature': 'Delivered as a project service, not as software',
  'Project service — subject to decision (C-SIZE)': 'Project service, once one business decision is confirmed',
  'Project service — subject to decision (K-02 / M-18)': 'Project service, once one business decision is confirmed',
};
const areaOfFeature = Object.fromEntries(features.map((f) => [f.id, f.area]));
const requirementIndex = mpc.map((r) => ({
  id: r.id,
  ref: r.frId ?? r.id,
  domain: r.domain ?? r.area ?? '',
  priority: r.clientPriority === 'Must' ? 'Must have' : (r.clientPriority ?? ''),
  actor: r.actor ?? '',
  asked: sentence(r.shall ?? r.text ?? ''),
  answer: plainStatus[r.status] ?? r.status ?? '',
  features: r.features ?? [],
  areas: [...new Set((r.features ?? []).map((id) => areaOfFeature[id]).filter(Boolean))],
}));

const totals = {
  features: features.length,
  areas: out.length,
  screens: screens.length,
  logins: logins.length,
  mpcTotal: mpc.length,
  frTotal: mpc.filter((r) => /^FR-/.test(r.frId ?? '')).length,
  mpcOther: mpc.filter((r) => !/^FR-/.test(r.frId ?? '')).length,
  mustTotal: mpc.filter((r) => r.clientPriority === 'Must').length,
  conditions: features.reduce((n, f) => n + (traceById[f.id]?.criteria ?? 0), 0),
  conditionsPassing: features.reduce((n, f) => n + (traceById[f.id]?.criteriaPassing ?? 0), 0),
  held: features.filter((f) => f.held).length,
  external: features.filter((f) => f.external).length,
  liveContent: Object.values(content).reduce((n, v) => n + (v.content ?? 0), 0),
  livePages: Object.values(content).reduce((n, v) => n + (v.n ?? 0), 0),
  mpcCovered: new Set(mpc.filter((r) => (r.features ?? []).length).map((r) => r.id)).size,
};

writeFileSync('/tmp/claude-0/walkthrough.json', JSON.stringify({ totals, areas: out, requirements: requirementIndex }));
console.log(`requirement index rows: ${requirementIndex.length}`);
console.log(`areas ${out.length} | features ${totals.features} | screens ${totals.screens} | logins ${totals.logins}`);
console.log(`Malawi Post: ${totals.frTotal} numbered FRs + ${totals.mpcOther} other refs = ${totals.mpcTotal}; ${totals.mustTotal} Must-have`);
console.log(`requirements with at least one feature behind them: ${totals.mpcCovered} of ${totals.mpcTotal}`);
console.log('\narea  features  screens  logins  FRs answered  Must');
for (const a of out) {
  console.log(`  ${a.code.padEnd(4)} ${String(a.featureCount).padStart(3)}      ${String(a.screens.length).padStart(3)}     ${String(a.logins.length).padStart(3)}      ${String(a.frCount).padStart(3)}      ${String(a.mustCount).padStart(3)}`);
}
const unmapped = out.filter((a) => a.frCount === 0);
if (unmapped.length) console.log('\nareas answering no numbered Malawi Post FR:', unmapped.map((a) => a.code).join(' '));
