// Builds the demonstration manual: one chapter per person who signs in, their pages in the order
// a demonstration follows, and for every page the screenshot, what the page is, the specification
// row it replicates, the features on it and the Malawi Post requirements those features answer.
//
// Nothing here is written by hand. Every sentence is assembled from the generated registries, the
// hand-verified route-to-screen map in packages/web/src/ui/nop/screen-map.js, and the capture log
// the screenshot run wrote. A page whose specification row has not been verified says so rather
// than borrowing its module's row.
import { readFileSync, writeFileSync } from 'node:fs';
import { SCREEN_ROWS } from '../packages/web/src/ui/nop/screen-map.js';

const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
const list = (x, k) => (Array.isArray(x) ? x : (x?.[k] ?? []));

const plan = read('/tmp/claude-0/manual-plan.json');
const capture = read(process.env.CAPTURE ?? '/tmp/claude-0/manual/capture-log.json');
const screens = list(read('packages/shared/data/screens.json'), 'screens');
const features = list(read('packages/shared/data/features.json'), 'features');
const requirements = list(read('packages/shared/data/requirements.json'), 'requirements');
const areas = list(read('packages/shared/data/areas.json'), 'areas');
const logins = read('trace/test-logins.json').filter((l) => l.signsIn !== false);
const walk = read('/tmp/claude-0/walkthrough.json');

const screenById = Object.fromEntries(screens.map((s) => [s.id, s]));
const featureById = Object.fromEntries(features.map((f) => [f.id, f]));
const loginBy = Object.fromEntries(logins.map((l) => [l.email, l]));
const areaBy = Object.fromEntries(areas.map((a) => [a.code, a]));
const walkBy = Object.fromEntries(walk.areas.map((a) => [a.code, a]));
// the capture ran before the pages were put in demonstration order, so a page is matched to its
// screenshot by its route, not by its number
const capBy = Object.fromEntries(capture.pages.map((p) => [p.route, p]));

// Malawi Post requirements, indexed by the feature that answers them
const mpc = requirements.filter((r) => r.client === 'MPC');
const reqsForFeature = {};
for (const r of mpc) for (const id of r.features ?? []) (reqsForFeature[id] ??= []).push(r);

const sentence = (s) => {
  const t = String(s ?? '').trim().replace(/\s+/g, ' ');
  return t && !/[.!?]$/.test(t) ? `${t}.` : t;
};

function featureCard(id) {
  const f = featureById[id];
  if (!f) return null;
  return {
    id,
    name: f.clientName || f.name,
    area: f.area,
    phase: f.phase,
    does: (f.whatItDoes ?? []).map(sentence).filter(Boolean),
    summary: sentence(f.summary || f.description),
    whoUsesIt: sentence(f.whoUsesIt),
    benefit: sentence(f.benefit || f.whyItMatters),
    held: !!f.held,
    holdLabel: f.held ? (f.prototypeDefaultLabel || `Prototype default — decision ${f.heldBy || ''} pending`.trim()) : '',
    external: !!f.external,
    pack: f.pack,
  };
}

function reqCard(r) {
  return {
    frId: r.frId || r.id,
    text: sentence(r.shall || r.text),
    priority: r.clientPriority || '',
    actor: r.actor || '',
    domain: r.domain || '',
    status: r.status || '',
    acceptance: sentence(r.clientAcceptanceCriteria),
  };
}

const pages = plan.map((p) => {
  const cap = capBy[p.route] ?? {};
  const rows = (SCREEN_ROWS[p.route] ?? []).map((id) => screenById[id]).filter(Boolean);
  const verified = rows.length > 0;

  const featureIds = verified
    ? [...new Set(rows.flatMap((r) => r.features ?? []))]
    : [];
  const cards = featureIds.map(featureCard).filter(Boolean);

  // the requirements demonstrated here: only through a verified row, never borrowed from the module
  const reqSet = new Map();
  for (const id of featureIds) for (const r of reqsForFeature[id] ?? []) reqSet.set(r.frId || r.id, r);
  const frs = [...reqSet.values()].sort((a, b) => String(a.frId).localeCompare(String(b.frId))).map(reqCard);

  const a = walkBy[p.area];
  return {
    order: p.order,
    route: p.route,
    url: cap.url ?? p.route,
    surface: p.surface,
    area: p.area,
    areaName: p.areaName || (a?.name ?? ''),
    stage: p.stage,
    stageName: p.stageName,
    email: p.email,
    person: p.person,
    whoBasis: p.whoBasis ?? '',
    shot: cap.shot ?? null,
    captured: !!cap.shot,
    notCapturedWhy: cap.shot ? '' : (cap.why ?? 'not reached in the capture run'),
    httpStatus: typeof cap.status === 'number' ? cap.status : null,
    chars: cap.chars ?? null,
    rows: rows.map((r) => ({ id: r.id, screen: r.screen, nativeOrNew: r.nativeOrNew, native: r.native })),
    rowVerified: verified,
    features: cards,
    frs,
    heldLabels: [...new Set(cards.filter((c) => c.held).map((c) => c.holdLabel))],
    moduleAbout: a ? sentence(a.about ?? '') : '',
    moduleFeatureCount: a?.featureCount ?? null,
  };
});

// ---------------------------------------------------------------- chapters, one per person
const order = [...new Set(plan.map((p) => p.email))];
const chapters = order.map((email) => {
  const mine = pages.filter((p) => p.email === email);
  const l = loginBy[email] ?? {};
  const modules = [...new Set(mine.map((p) => p.area).filter(Boolean))];
  const frIds = new Set();
  for (const p of mine) for (const f of p.frs) frIds.add(f.frId);
  return {
    email,
    person: l.name || email.split('@')[0],
    roles: l.roles ?? [],
    password: l.password ?? 'demo',
    surfaces: [...new Set(mine.map((p) => p.surface))],
    whoBasis: mine[0]?.whoBasis ?? '',
    pageCount: mine.length,
    capturedCount: mine.filter((p) => p.captured).length,
    modules,
    moduleNames: modules.map((m) => `${m} — ${walkBy[m]?.name ?? ''}`),
    frCount: frIds.size,
    from: mine[0]?.order ?? null,
    to: mine[mine.length - 1]?.order ?? null,
    pages: mine.map((p) => p.order),
  };
});

// ---------------------------------------------------------------- the requirement extraction
// every Malawi Post requirement, and the pages of this manual that demonstrate it
const byFr = {};
for (const p of pages) {
  for (const f of p.frs) {
    (byFr[f.frId] ??= { ...f, pages: [] }).pages.push({
      order: p.order, route: p.route, person: p.person, email: p.email, surface: p.surface,
      captured: p.captured, shot: p.shot,
    });
  }
}
// where a requirement has no page paired to a verified screen row, the demonstration can still
// reach it through the module that owns its features. That is a weaker statement than a paired
// page, so it is carried in a field of its own and labelled as such wherever it is shown.
const pagesByArea = {};
for (const p of pages) {
  if (!p.area) continue;
  (pagesByArea[p.area] ??= []).push(p);
}
const moduleSpan = {};
for (const [code, ps] of Object.entries(pagesByArea)) {
  const orders = ps.map((x) => x.order).sort((a, b) => a - b);
  moduleSpan[code] = {
    area: code,
    areaName: walkBy[code]?.name ?? '',
    from: orders[0],
    to: orders[orders.length - 1],
    pageCount: ps.length,
    people: [...new Set(ps.map((x) => x.person))],
    firstPage: { order: orders[0], email: ps.find((x) => x.order === orders[0]).email, person: ps.find((x) => x.order === orders[0]).person },
  };
}

const requirementIndex = mpc
  .map((r) => {
    const k = r.frId || r.id;
    const hit = byFr[k];
    const areasOf = [...new Set((r.features ?? []).map((id) => featureById[id]?.area).filter(Boolean))];
    return {
      ...reqCard(r),
      area: r.area,
      features: r.features ?? [],
      demonstratedOn: hit ? hit.pages : [],
      shownBy: hit ? [...new Set(hit.pages.map((x) => x.person))] : [],
      modules: hit ? [] : areasOf.map((c) => moduleSpan[c]).filter(Boolean),
    };
  })
  .sort((a, b) => {
    const na = /^FR-(\d+)/.exec(a.frId); const nb = /^FR-(\d+)/.exec(b.frId);
    if (na && nb) return Number(na[1]) - Number(nb[1]);
    if (na) return -1;
    if (nb) return 1;
    return String(a.frId).localeCompare(String(b.frId));
  });

const demonstrated = requirementIndex.filter((r) => r.demonstratedOn.length > 0);
const numbered = requirementIndex.filter((r) => /^FR-\d+$/.test(r.frId));

const out = {
  builtOn: new Date().toISOString().slice(0, 10),
  base: capture.base,
  pack: 'Malawi Post (MPC)',
  orderNumber: capture.orderNumber,
  trackingNumber: capture.trackingNumber,
  journeyNote: capture.journeyNote ?? '',
  sampleRecords: capture.sampleRecords ?? {},
  totals: {
    pages: pages.length,
    captured: pages.filter((p) => p.captured).length,
    notCaptured: pages.filter((p) => !p.captured).length,
    people: chapters.length,
    rowsVerified: pages.filter((p) => p.rowVerified).length,
    modules: new Set(pages.map((p) => p.area).filter(Boolean)).size,
    features: new Set(pages.flatMap((p) => p.features.map((f) => f.id))).size,
    requirements: requirementIndex.length,
    numberedFrs: numbered.length,
    demonstrated: demonstrated.length,
    viaModule: requirementIndex.filter((r) => r.demonstratedOn.length === 0 && r.modules.length > 0).length,
    nowhere: requirementIndex.filter((r) => r.demonstratedOn.length === 0 && r.modules.length === 0).length,
    demonstratedNumbered: numbered.filter((r) => r.demonstratedOn.length > 0).length,
    must: requirementIndex.filter((r) => r.priority === 'Must').length,
    mustDemonstrated: requirementIndex.filter((r) => r.priority === 'Must' && r.demonstratedOn.length > 0).length,
  },
  chapters,
  pages,
  requirementIndex,
};

writeFileSync('/tmp/claude-0/manual.json', JSON.stringify(out));
console.log(`pages ${out.totals.pages} (captured ${out.totals.captured}) | people ${out.totals.people} | rows verified ${out.totals.rowsVerified}`);
console.log(`reached only through a module ${out.totals.viaModule} | reached nowhere in the manual ${out.totals.nowhere}`);
console.log(`features named on pages ${out.totals.features} | requirements ${out.totals.requirements} | demonstrated ${out.totals.demonstrated} (numbered FRs ${out.totals.demonstratedNumbered} of ${out.totals.numberedFrs}) | Must ${out.totals.mustDemonstrated} of ${out.totals.must}`);
console.log('\nchapters:');
for (const c of chapters) {
  console.log(`  ${String(c.from).padStart(3)}-${String(c.to).padEnd(3)} ${c.person.padEnd(23)} ${String(c.pageCount).padStart(3)} pages, ${String(c.capturedCount).padStart(3)} captured, ${String(c.frCount).padStart(3)} FRs, ${c.modules.length} modules`);
}
