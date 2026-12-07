// Joins the feature registry, the requirement registry, the role registry, the automated-test trace
// and the probe of the deployed site into the plain-language rows of the compliance matrix.
// Every column is derived; nothing here is hand-written per row.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { LOGIN_FOR } from './lib/login-for.mjs';

const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
const list = (x, k) => (Array.isArray(x) ? x : (x?.[k] ?? []));

const features = list(read('packages/shared/data/features.json'), 'features');
const requirements = list(read('packages/shared/data/requirements.json'), 'requirements');
const areas = list(read('packages/shared/data/areas.json'), 'areas');
const roles = list(read('trace/test-roles.json'), 'roles');
const logins = read('trace/test-logins.json');
const trace = read('trace/trace.json');
const holds = existsSync('packages/shared/data/holds.json') ? read('packages/shared/data/holds.json') : {};

const areaName = Object.fromEntries(areas.map((a) => [a.code, a.name]));
const traceById = Object.fromEntries(list(trace, 'features').map((f) => [f.id, f]));
const featById = Object.fromEntries(features.map((f) => [f.id, f]));
const depLogins = existsSync('/tmp/claude-0/dep-logins.json') ? read('/tmp/claude-0/dep-logins.json') : [];
const depByEmail = Object.fromEntries(depLogins.map((d) => [d.email, d]));

/* ---- plain-language helpers ------------------------------------------------------------- */

// "Reporting and analytics" -> keep; strip the parenthetical tails that read as spec notes
const plainArea = (code) => (areaName[code] ?? code).replace(/\s*\([^)]*\)\s*$/, '').trim();

const sentence = (s) => {
  if (!s) return '';
  const t = String(s).trim().replace(/\s+/g, ' ');
  return /[.!?]$/.test(t) ? t : `${t}.`;
};

// How we comply, in words a non-technical reader can check against the screen in front of them.
function howComplied(f) {
  const t = traceById[f.id] ?? {};
  const parts = [];
  const does = (f.whatItDoes ?? []).filter(Boolean);
  if (does.length) parts.push(`Built. The system does this: ${does.map((d) => sentence(d).replace(/\.$/, '')).join('; ')}.`);
  else parts.push(`Built. ${sentence(f.summary ?? f.description ?? f.name)}`);
  if (f.external) parts.push('The outside service it talks to (for example a mobile-money or courier service) is represented by a stand-in that behaves like the real one, so the feature can be shown end to end before the real service is connected.');
  if (f.held) parts.push(`Built the way the written specification recommends. One business decision is still open with the client${(t.heldBy ?? f.heldBy ?? []).length ? ` (reference ${(t.heldBy ?? f.heldBy).join(', ')})` : ''}, and the screen says so in plain words.`);
  return parts.join(' ');
}

function howChecked(f) {
  const t = traceById[f.id] ?? {};
  const total = t.criteria ?? 0;
  const pass = t.criteriaPassing ?? 0;
  if (!total) return 'No written pass-or-fail conditions were listed for this feature in the specification.';
  if (pass === total) return `Every one of the ${total} pass-or-fail conditions written for this feature has an automatic check, and all ${total} pass.`;
  return `${pass} of the ${total} pass-or-fail conditions written for this feature pass their automatic check; ${total - pass} do not yet.`;
}

const verdict = (f) => {
  const t = traceById[f.id] ?? {};
  if (t.state !== 'built') return 'Not finished';
  if ((t.criteria ?? 0) === 0) return 'Built';
  if ((t.criteriaPassing ?? 0) < (t.criteria ?? 0)) return 'Partly finished';
  return f.held ? 'Built — awaiting a client decision' : 'Built and checked';
};

/* ---- what the deployed demo site actually shows today ------------------------------------ */
// A feature can be fully built and still show an empty screen: the demo site is loaded with a
// product catalogue, staff, roles and configuration, but with no orders, payments, deliveries,
// tickets, discounts or returns. Being built and having example data to show are two different
// things, and a compliance record that reports only the first misleads the reader. This reads the
// probe of the deployed site and reports, per business area, how many of that area's pages showed
// real content as opposed to answering correctly with nothing in them.
const contentByArea = existsSync('/tmp/claude-0/dep-content-by-area.json')
  ? read('/tmp/claude-0/dep-content-by-area.json') : null;

// Stated as what was measured, not as a judgement of whether a client would accept the feature.
// The measure: each page of this area was requested from the live site as an administrator, and
// counted as showing information if its answer carried any record or populated setting. It is a
// generous measure - a page of configuration counts even where the feature is about listing
// transactions - and pages that hold one person's own records read as empty to an administrator.
function liveShows(area) {
  if (!contentByArea || !contentByArea[area]) return 'Not measured';
  const v = contentByArea[area];
  const pct = v.n ? Math.round((v.content / v.n) * 100) : 0;
  const head = pct >= 60 ? 'Mostly' : v.content === 0 ? 'No' : 'Partly';
  return `${head} — ${v.content} of this area's ${v.n} pages showed information when asked as an administrator; ${v.empty} answered correctly with nothing in them.`;
}

/* ---- which Malawi Post requirements each feature serves ---------------------------------- */
// Taken by inverting the requirement registry's own feature mapping, so this column and the
// Malawi Post sheet cannot disagree. The feature registry's own requirement list is narrower.
const mpcForFeature = {};
for (const r of requirements.filter((x) => x.client === 'MPC')) {
  for (const id of r.features ?? []) (mpcForFeature[id] ??= []).push(r.frId ?? r.id);
}

/* ---- sheet 2: the 434 features ---------------------------------------------------------- */
const featureRows = features.map((f) => {
  const t = traceById[f.id] ?? {};
  return {
    id: f.id,
    area: plainArea(f.area),
    name: f.clientName || f.name,
    whatItIs: sentence(f.summary ?? f.description ?? ''),
    whyItMatters: sentence(f.whyItMatters ?? ''),
    whoUsesIt: f.whoUsesIt || f.whoBenefits || '',
    howComplied: howComplied(f),
    verdict: verdict(f),
    howChecked: howChecked(f),
    conditions: t.criteria ?? 0,
    conditionsPassing: t.criteriaPassing ?? 0,
    standIn: f.external ? 'Yes — outside service represented by a stand-in' : 'No',
    openDecision: f.held ? ((t.heldBy ?? f.heldBy ?? []).join(', ') || 'yes') : '',
    whenDelivered: f.phase === 'P1' ? 'First release' : f.phase === 'P2' ? 'Second release' : f.phase === 'P3' ? 'Third release' : (f.phase ?? ''),
    liveDemo: liveShows(f.area),
    malawiRequirements: (mpcForFeature[f.id] ?? []).length,
    malawiRequirementList: (mpcForFeature[f.id] ?? []).join(', '),
  };
});

/* ---- sheet 3: Malawi Post requirements -------------------------------------------------- */
const plainStatus = {
  'Compliant': 'Yes — fully met',
  'Partially compliant': 'Partly met',
  'Compliant subject to client content': 'Yes — met, once Malawi Post supplies its own wording and artwork',
  'Compliant subject to decision': 'Yes — met, once one business decision is confirmed',
  'Project service — not a product feature': 'Delivered as a project service, not as software',
  'Project service — subject to decision (C-SIZE)': 'Delivered as a project service, once one business decision is confirmed',
  'Project service — subject to decision (K-02 / M-18)': 'Delivered as a project service, once one business decision is confirmed',
};

// What each answer rests on. The status in "Our answer" is the claim the compliance document
// itself makes and is reproduced unchanged; this column reports, separately and factually, whether
// anything behind that claim is still outstanding and WHO it waits on. The owner of each open
// decision is stated in the source (L1 section 3.3 Table 1, carried into holds.json), so it is
// quoted, not guessed. Reporting the claim without this would overstate; changing the claim would
// be rewriting the client document. Both are given, side by side.
const holdOwner = {};
for (const h of list(holds, 'holds')) if (h.decision) holdOwner[h.decision] = h.owner ?? '';
const waitsOnClient = (owner) => /malawi post|client|mpc/i.test(owner ?? '');

function dependsOn(fs_, ts) {
  if (!fs_.length) return 'Not a software feature, so nothing in the build is outstanding.';
  const codes = [...new Set(fs_.flatMap((f, i) => ts[i]?.heldBy ?? f.heldBy ?? []))];
  const everyHeld = fs_.every((f) => f.held);
  const everyExternal = fs_.every((f) => f.external);
  const anyLicensed = fs_.some((f) => f.implementation === 'Licensed plugin');
  const parts = [];
  if (codes.length) {
    const ours = codes.filter((c) => !waitsOnClient(holdOwner[c]));
    const theirs = codes.filter((c) => waitsOnClient(holdOwner[c]));
    if (theirs.length) parts.push(`Waiting on Malawi Post to confirm ${theirs.map((c) => `${c} (${holdOwner[c]})`).join(' and ')}.`);
    if (ours.length) parts.push(`Waiting on a decision that is ours, not Malawi Post's: ${ours.map((c) => `${c} (${holdOwner[c] || 'owner not stated'})`).join(' and ')}.`);
    parts.push(everyHeld
      ? 'Every feature behind this answer is waiting on that decision; each is built the way the specification recommends in the meantime.'
      : 'Some of the features behind this answer are waiting on that decision; the others are finished.');
  }
  if (everyExternal) parts.push('This answer rests entirely on a stand-in for an outside service, so it can be shown but not yet proved against the real one.');
  else if (fs_.some((f) => f.external)) parts.push('Part of this answer rests on a stand-in for an outside service.');
  if (anyLicensed) parts.push('One of the features behind it is a third-party product that has not been bought yet.');
  if (!parts.length) return 'Nothing outstanding — the features behind this answer are finished and wait on no one.';
  return parts.join(' ');
}

const mpc = requirements.filter((r) => r.client === 'MPC');
const requirementRows = mpc.map((r) => {
  const fs_ = (r.features ?? []).map((id) => featById[id]).filter(Boolean);
  const ts = (r.features ?? []).map((id) => traceById[id]).filter(Boolean);
  const names = fs_.map((f) => `${f.id} ${f.clientName || f.name}`);
  const conditions = ts.reduce((n, t) => n + (t.criteria ?? 0), 0);
  const passing = ts.reduce((n, t) => n + (t.criteriaPassing ?? 0), 0);
  const allBuilt = ts.length > 0 && ts.every((t) => t.state === 'built');
  const anyHeld = fs_.some((f) => f.held);
  const anyExternal = fs_.some((f) => f.external);

  let how;
  if (!fs_.length) {
    how = 'Met by the way the project is run rather than by a screen in the software — for example training, data loading or a service agreement.';
  } else {
    const what = fs_.map((f) => sentence(f.summary ?? f.name).replace(/\.$/, '')).join('; ');
    how = `The system meets this through ${fs_.length === 1 ? 'the feature' : `${fs_.length} features`} listed in the next column: ${what}.`;
    if (anyExternal) how += ' Where an outside service is involved, a stand-in that behaves like the real one is used until the live service is connected.';
    if (anyHeld) how += ' One of these features is built the way the specification recommends while a business decision is still open with Malawi Post.';
  }

  let checked;
  if (!ts.length) checked = 'Not a software feature, so there is nothing to check automatically.';
  else if (conditions === 0) checked = 'The features behind this are built; the specification listed no pass-or-fail conditions for them.';
  else if (passing === conditions) checked = `All ${conditions} pass-or-fail conditions behind this requirement pass their automatic check.`;
  else checked = `${passing} of ${conditions} pass-or-fail conditions behind this requirement pass their automatic check.`;

  return {
    id: r.id,
    frId: r.frId ?? r.id,
    domain: r.domain ?? r.area ?? '',
    askedFor: sentence(r.shall ?? r.text ?? ''),
    priority: r.clientPriority === 'Must' ? 'Must have' : (r.clientPriority ?? ''),
    whoFor: r.actor ?? '',
    ourAnswer: plainStatus[r.status] ?? r.status ?? '',
    dependsOn: dependsOn(fs_, ts),
    how,
    features: names.join('\n'),
    featureCount: fs_.length,
    checked,
    conditions,
    conditionsPassing: passing,
    allBuilt: fs_.length ? (allBuilt ? 'Yes' : 'No') : 'Not software',
    acceptance: (r.clientAcceptanceCriteria ?? []).join('\n'),
    whyAsked: sentence(r.rationale ?? ''),
  };
});

/* ---- sheet 1: the logins ---------------------------------------------------------------- */
// The specification states who uses each feature ("Shoppers", "Finance staff"); it does not state
// a login. scripts/lib/login-for.mjs pairs each of those stated role names with one seeded demo
// account, and that pairing is a prototype convenience, not something the specification says.
// Inverting it tells us which features each demo login stands for.
const slug = (x) => String(x).toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const actorsFor = {};
for (const [actor, email] of Object.entries(LOGIN_FOR)) (actorsFor[email] ??= []).push(actor);

const roleHolders = {};
for (const l of logins.filter((x) => x.signsIn !== false)) for (const r of (l.roles ?? [])) (roleHolders[r] ??= []).push(l.email);

const featuresForLogin = {};
for (const f of features) {
  const names = String(f.whoUsesIt ?? '').split(/;|,| and /).map(slug).filter(Boolean);
  for (const n of names) {
    const email = LOGIN_FOR[n];
    if (email) (featuresForLogin[email] ??= new Set()).add(f.id);
  }
}

const loginRows = logins.filter((l) => l.signsIn !== false).map((l) => {
  const ids = [...(featuresForLogin[l.email] ?? [])];
  const mine = ids.map((id) => featById[id]).filter(Boolean);
  const byArea = {};
  for (const f of mine) (byArea[f.area] ??= []).push(f);
  const ranked = Object.entries(byArea).sort((a, b) => b[1].length - a[1].length);
  const topAreas = ranked.slice(0, 4).map(([code, fs_]) => `${plainArea(code)} (${fs_.length})`);
  const examples = ranked.slice(0, 5).map(([, fs_]) => (fs_[0].clientName || fs_[0].name).toLowerCase());

  const dep = depByEmail[l.email];
  const reach = dep?.reach ?? {};
  const answers = Object.values(reach).filter((v) => v === 'answers').length;
  const refused = Object.values(reach).filter((v) => v === 'refused').length;

  // Where the specification's "who uses it" wording never names this account's role, no feature list
  // can be derived for it. Say that plainly rather than guessing what the person does.
  const shared = (l.roles ?? []).filter((r) => roleHolders[r] && roleHolders[r].length > 1);
  const whatTheyDo = mine.length
    ? `Works mainly in ${topAreas.join(', ')}. Typical things this person does: ${examples.join('; ')}.`
    : `Signs in with the system role ${(l.roles ?? []).join(' and ') || '(none)'}. The specification lists who uses each feature in words that never name this role, so no feature list could be worked out for this account from the specification.${shared.length ? ` It shares the role ${shared.join(' and ')} with ${roleHolders[shared[0]].length - 1} other demo account${roleHolders[shared[0]].length - 1 === 1 ? '' : 's'}, which is what lets a two-person approval step be demonstrated: one account sends, the other approves.` : ''} On the deployed site it signs in and the system opens the areas it is entitled to and refuses the rest, as the next two columns show.`;

  return {
    email: l.email,
    password: l.password ?? 'demo',
    name: l.name || l.email.split('@')[0].replace(/[.\-]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
    systemRoles: (l.roles ?? []).join(', '),
    standsFor: (actorsFor[l.email] ?? []).map((a) => a.replace(/-/g, ' ')).join(', '),
    whatTheyDo,
    featureCount: mine.length,
    areaCount: Object.keys(byArea).length,
    deployedSignIn: dep ? (dep.signedIn ? 'Yes' : 'No') : 'Not tested',
    deployedAreasOpen: dep ? answers : '',
    deployedAreasRefused: dep ? refused : '',
  };
});

const out = { featureRows, requirementRows, loginRows, areas: areas.map((a) => ({ code: a.code, name: plainArea(a.code), features: a.features })) };
writeFileSync('/tmp/claude-0/compliance-matrix-data.json', JSON.stringify(out, null, 1));

console.log(`features: ${featureRows.length}`);
console.log(`  verdicts: ${Object.entries(featureRows.reduce((m, r) => ({ ...m, [r.verdict]: (m[r.verdict] ?? 0) + 1 }), {})).map(([k, v]) => `${k} ${v}`).join(' | ')}`);
console.log(`Malawi Post requirements: ${requirementRows.length}`);
console.log(`  answers: ${Object.entries(requirementRows.reduce((m, r) => ({ ...m, [r.ourAnswer]: (m[r.ourAnswer] ?? 0) + 1 }), {})).map(([k, v]) => `${v} ${k}`).join(' | ')}`);
console.log(`  with no feature behind them: ${requirementRows.filter((r) => r.featureCount === 0).length}`);
console.log(`logins: ${loginRows.length}`);
console.log(`  signed in on the deployed site: ${loginRows.filter((r) => r.deployedSignIn === 'Yes').length}`);
console.log(`  with no role recognised in the role registry: ${loginRows.filter((r) => !r.roles).length}`);
