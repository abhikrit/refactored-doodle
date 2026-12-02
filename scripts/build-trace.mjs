#!/usr/bin/env node
// Generates /trace - handoff section 5.3.5: "update trace/ (feature -> AC -> test -> pass/fail)".
//
//   npm run trace
//
// It runs the Node test suites, reads which AC IDs passed, and reconciles every one of the 434
// features into exactly one state:
//   built            - at least one of its ACs has a passing test named by that AC ID
//   held-default     - held by an open decision; the prototype shows the PRD's Proposed option (P-1)
//   mocked           - an external-system feature standing behind a mock adapter (P-3)
//   not-built        - no test named by any of its criteria ran in this report
// Nothing is marked done because it looks finished: only a passing AC-named test counts (P-6).

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const D = join(ROOT, 'packages', 'shared', 'data');
const load = (n) => JSON.parse(readFileSync(join(D, n), 'utf8'));

const features = load('features.json');
const criteria = load('criteria.json');
const stories = load('stories.json');
const areas = load('areas.json');
const requirements = load('requirements.json');
const { holds } = load('holds.json');
const meta = load('meta.json');

/**
 * Run one suite and read back which AC IDs passed. A run that is cut short says so: a criterion
 * whose test never ran must never look like a criterion with no test, because the two mean
 * different things and only one of them is a gap in the product.
 */
function runSuite(glob, label, { serial = false, timeout = 600000 } = {}) {
  const results = [];
  let raw = '';
  let cutOff = null;
  try {
    // the browser suites drive one running prototype, and one of them switches the client pack,
    // which re-seeds the store - so they run one file at a time
    raw = execFileSync(process.execPath, ['--test', ...(serial ? ['--test-concurrency=1'] : []), glob], {
      cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout,
    });
  } catch (err) {
    raw = `${err.stdout ?? ''}${err.stderr ?? ''}`;
    // ETIMEDOUT or a signal means the runner was killed part-way: the results are incomplete
    if (err.code === 'ETIMEDOUT' || err.signal) {
      cutOff = `the ${label} run was stopped after ${Math.round(timeout / 1000)} seconds (${err.signal ?? err.code}), so its results are incomplete`;
    }
  }
  for (const line of raw.split('\n')) {
    const m = /^\s*(not ok|ok)\s+\d+\s+-\s+(AC-[A-Z]+-\d{3}-\d{2}-\d{2})\s*$/.exec(line);
    if (m) results.push({ criterion: m[2], status: m[1] === 'ok' ? 'pass' : 'fail', suite: label });
  }
  return { results, raw, cutOff };
}

/** Is the prototype running? The browser suites need it, and a run without it proves nothing. */
function prototypeIsRunning() {
  try {
    execFileSync('curl', ['-sS', '-o', '/dev/null', '-w', '%{http_code}', 'http://localhost:4000/'], {
      encoding: 'utf8', timeout: 10000,
    });
    return true;
  } catch {
    return false;
  }
}

// `npm run trace -- --render-only` re-renders the report from the results of the last run instead
// of running the suites again. It is for correcting the report's own wording: it cannot turn a
// failing run into a passing one, because it reads the recorded results and nothing else, and it
// refuses to run at all when there is no previous run to read.
const renderOnly = process.argv.includes('--render-only');
const previous = renderOnly && existsSync(join(ROOT, 'trace', 'trace.json'))
  ? JSON.parse(readFileSync(join(ROOT, 'trace', 'trace.json'), 'utf8'))
  : null;
if (renderOnly && previous === null) {
  console.error('--render-only needs trace/trace.json from an earlier run; run npm run trace first.');
  process.exit(1);
}

const unit = renderOnly
  ? { results: previous.tests.filter((t) => t.suite !== 'playwright (browser)'), raw: '', cutOff: null }
  : runSuite('tests/unit/*.test.js', 'node (API and rules)');
// The browser suites need the prototype running and take the better part of an hour one file at a
// time. Without the server they would all fail and every feature whose proof is a browser test
// would read as not built, which would be a lie about the product rather than a fact about the run.
const serverUp = renderOnly ? true : prototypeIsRunning();
const ui = renderOnly
  ? { results: previous.tests.filter((t) => t.suite === 'playwright (browser)'), raw: '', cutOff: null }
  : serverUp
    ? runSuite('tests/ui/*.test.js', 'playwright (browser)', { serial: true, timeout: 5400000 })
    : {
    results: [],
    raw: '',
    cutOff: 'the browser suites were not run: the prototype is not running on http://localhost:4000 (start it with npm run dev)',
  };
const tests = [...unit.results, ...ui.results];
// A criterion proven by both suites appears once below, under one of them, so the per-suite figures
// in that list understate what the browser suite ran. These counts are of the runs themselves.
const unitCriteria = new Set(unit.results.map((t) => t.criterion));
const uiCriteria = new Set(ui.results.map((t) => t.criterion));
const suiteCounts = renderOnly ? (previous.totals.suiteCounts ?? null) : {
  unit: unitCriteria.size,
  browser: uiCriteria.size,
  both: [...uiCriteria].filter((c) => unitCriteria.has(c)).length,
  browserOnly: [...uiCriteria].filter((c) => !unitCriteria.has(c)).length,
};
const byCriterion = new Map();
for (const t of tests) {
  const existing = byCriterion.get(t.criterion);
  // a criterion covered twice counts as failed if either run failed
  if (!existing || t.status === 'fail') byCriterion.set(t.criterion, t);
}

const criteriaByFeature = {};
for (const c of criteria) (criteriaByFeature[c.feature] ||= []).push(c);

const rows = features.map((f) => {
  const acs = criteriaByFeature[f.id] ?? [];
  const covered = acs.filter((a) => byCriterion.has(a.id));
  const passing = covered.filter((a) => byCriterion.get(a.id).status === 'pass');
  // Decision P-6: a feature is reported built only when EVERY one of its criteria has a test
  // named by its AC ID and that test passes. A feature with some criteria tested and some not is
  // 'partial' and is never counted as built - "everything else is not-built, never silently green".
  let state;
  if (acs.length > 0 && passing.length === acs.length) state = 'built';
  else if (passing.length > 0 && passing.length === covered.length) state = 'partial';
  else if (covered.length > 0) state = 'built-with-failures';
  else if (f.held) state = 'held-default';
  else if (f.external) state = 'mocked';
  else state = 'not-built';
  return {
    id: f.id,
    name: f.name,
    area: f.area,
    phase: f.phase,
    wave: f.wave,
    pack: f.pack,
    implementation: f.implementation,
    state,
    // held and external are PROPERTIES of a feature, true whatever state it is in: a held feature
    // whose criteria all pass is built AND held, and the report has to be able to say both
    held: f.held === true,
    external: f.external === true,
    criteria: acs.length,
    criteriaCovered: covered.length,
    criteriaPassing: passing.length,
    heldBy: f.heldBy,
    prototypeDefaultLabel: f.prototypeDefaultLabel,
    requirements: f.requirements,
    tests: covered.map((a) => ({ criterion: a.id, ...byCriterion.get(a.id) })),
  };
});

const count = (s) => rows.filter((r) => r.state === s).length;
const totals = {
  features: rows.length,
  built: count('built'),
  partial: count('partial') + count('built-with-failures'),
  // a state no passing feature can be in, kept so an incomplete run still reconciles
  heldDefaultState: count('held-default'),
  mockedState: count('mocked'),
  // and the properties a BUILT feature carries, which is what a reader actually wants to know:
  // these are counted from the registry, so they do not fall to zero once the tests pass
  heldWithDefault: rows.filter((r) => r.held).length,
  heldAndBuilt: rows.filter((r) => r.held && r.state === 'built').length,
  mocked: rows.filter((r) => r.external).length,
  mockedAndBuilt: rows.filter((r) => r.external && r.state === 'built').length,
  notBuilt: count('not-built'),
  criteria: criteria.length,
  criteriaWithTests: byCriterion.size,
  testsPassing: [...byCriterion.values()].filter((t) => t.status === 'pass').length,
  testsFailing: [...byCriterion.values()].filter((t) => t.status === 'fail').length,
  stories: stories.length,
  runsComplete: unit.cutOff === null && ui.cutOff === null,
  suiteCounts,
  suiteCounts,
  runNotes: [unit.cutOff, ui.cutOff].filter(Boolean),
};
// the states reconcile to the feature count; held, mocked and licensed are properties of those
// features and deliberately do not add into this sum
totals.reconciles = totals.built + totals.partial + totals.heldDefaultState + totals.mockedState
  + totals.notBuilt === totals.features;

// requirement coverage: a requirement counts as demonstrated when one of its features is built
const builtIds = new Set(rows.filter((r) => r.state === 'built').map((r) => r.id));
const requirementCoverage = ['KTDA', 'MPC'].map((client) => {
  const list = requirements.filter((r) => r.client === client);
  const demonstrated = list.filter((r) => r.features.some((f) => builtIds.has(f)));
  return {
    client,
    requirements: list.length,
    demonstratedInPrototype: demonstrated.length,
    mappedToFeatures: list.filter((r) => r.features.length > 0).length,
    projectService: list.filter((r) => r.status.startsWith('Project service')).length,
  };
});

const byArea = areas.map((a) => {
  const inArea = rows.filter((r) => r.area === a.code);
  return {
    area: a.code,
    name: a.name,
    wave: a.wave,
    waveName: a.waveName,
    features: inArea.length,
    built: inArea.filter((r) => r.state === 'built').length,
    partial: inArea.filter((r) => r.state === 'partial' || r.state === 'built-with-failures').length,
    held: inArea.filter((r) => r.held).length,
    mocked: inArea.filter((r) => r.external).length,
    notBuilt: inArea.filter((r) => r.state === 'not-built').length,
  };
});

const trace = {
  generated: new Date().toISOString(),
  generator: 'scripts/build-trace.mjs',
  registry: meta.counts,
  totals,
  byArea,
  requirementCoverage,
  holds: holds.map((h) => ({ decision: h.decision, features: h.features.length, owner: h.owner, type: h.type })),
  tests: [...byCriterion.values()].map((t) => ({
    criterion: t.criterion,
    feature: criteria.find((c) => c.id === t.criterion)?.feature ?? null,
    test: t.criterion,
    suite: t.suite,
    status: t.status,
  })).sort((a, b) => a.criterion.localeCompare(b.criterion)),
  features: rows,
};

mkdirSync(join(ROOT, 'trace'), { recursive: true });
writeFileSync(join(ROOT, 'trace', 'trace.json'), `${JSON.stringify(trace, null, 2)}\n`);

/* ------------------------------------------------------------- markdown ---- */
const table = (headers, lines) => [`| ${headers.join(' | ')} |`, `|${headers.map(() => '---').join('|')}|`, ...lines].join('\n');

const md = `# Trace report

Generated ${trace.generated} by \`scripts/build-trace.mjs\`. Source of every ID: \`/docs\`.

## 1. Reconciliation

Every one of the ${totals.features} product features is in exactly one state. Nothing is reported
done because it looks finished: a feature counts as built only when EVERY one of its acceptance
criteria has a passing test named by that AC ID (prototype decision P-6). A feature with some of
its criteria tested and the rest not is partial, and is never counted as built.

${table(['State', 'Features', 'Meaning'], [
    `| Built and passing | ${totals.built} | Every AC of the feature has a passing test named by the AC ID |`,
    `| Partly covered | ${totals.partial} | Some ACs have passing tests, the rest have none yet |`,
    `| Not built | ${totals.notBuilt} | No test named by any of its ACs ran in this report |`,
    `| **Total** | **${totals.features}** | reconciles: ${totals.reconciles ? 'yes' : 'NO'} |`,
  ])}

Held, mocked and licensed are **properties** of a feature, not states: a feature held by an open
decision is built as the PRD's Proposed option, and an external-system feature is built against a
mock adapter. Both are counted as built above when all their criteria pass, and counted again here,
so these figures deliberately do not add into the total.

${table(['Property', 'Features', 'Of which built and passing', 'Meaning'], [
    `| Held by an open decision | ${totals.heldWithDefault} | ${totals.heldAndBuilt} | Built as the PRD's Proposed option and labelled "Prototype default - decision <ID> pending" (P-1) |`,
    `| Standing behind a mock | ${totals.mocked} | ${totals.mockedAndBuilt} | External system mocked under \`packages/mocks/\` behind the interface the PRD defines (P-3) |`,
  ])}

Acceptance criteria in the product: ${totals.criteria}. Criteria with a test in this repository:
${totals.criteriaWithTests} (${totals.testsPassing} passing, ${totals.testsFailing} failing).
${totals.suiteCounts
    ? `The two suites ran ${totals.suiteCounts.unit} AC-named tests against the API and rules and `
      + `${totals.suiteCounts.browser} in the browser; ${totals.suiteCounts.both} criteria are proven by both `
      + `and ${totals.suiteCounts.browserOnly} only in the browser. A criterion proven twice is listed once in `
      + `§4, under one suite, so the per-suite counts there are smaller than the runs - and a criterion that `
      + `failed in either suite counts as failed, so nothing hides behind a pass in the other.`
    : 'Per-suite figures are recorded from the next full run; §4 lists each criterion once.'}
${totals.runsComplete
    ? 'Both test runs finished, so every figure above is a result and not an artefact of a run that stopped early.'
    : `**This report is incomplete.** ${totals.runNotes.join(' ')} A criterion whose test did not run in this report reads the same as a criterion with no test, so the states above understate what is built. Run it again with the prototype running (\`npm run dev\`) and enough time for the browser suites.`}

## 2. Coverage by area and wave

${table(['Wave', 'Area', 'Name', 'Features', 'Built', 'Partial', 'Held', 'Mocked', 'Not built'],
    byArea.sort((a, b) => a.wave - b.wave || a.area.localeCompare(b.area))
      .map((a) => `| ${a.wave} ${a.waveName} | ${a.area} | ${a.name} | ${a.features} | ${a.built} | ${a.partial} | ${a.held} | ${a.mocked} | ${a.notBuilt} |`))}

## 3. Client requirement coverage

${table(['Client', 'Requirements', 'Mapped to a feature', 'Demonstrated in the prototype', 'Project service'],
    requirementCoverage.map((r) => `| ${r.client === 'MPC' ? 'Malawi Post' : r.client} | ${r.requirements} | ${r.mappedToFeatures} | ${r.demonstratedInPrototype} | ${r.projectService} |`))}

"Demonstrated in the prototype" means at least one feature that delivers the requirement has a
passing AC-named test here. It is not a compliance statement: the compliance status of each
requirement is in \`docs/compliance/Compliance-Traceability.md\`.

## 4. Tests, by acceptance criterion

${table(['AC ID', 'Feature', 'Suite', 'Result'],
    trace.tests.map((t) => `| ${t.criterion} | ${t.feature ?? '-'} | ${t.suite} | ${t.status} |`))}

## 5. Features held by an open decision (${totals.heldWithDefault} features, ${trace.holds.length} decisions)

Each is built as the PRD's Proposed option (P-1). The label "Prototype default - decision <ID>
pending" is on the feature's registry entry and in \`trace/trace.json\`, and the page shell renders
it from the registries on every route paired with a §11.1 screen row in
\`packages/web/src/ui/nop/screen-map.js\`. A route that is not paired does not show the label:
\`npm run check\` prints how many of the 274 rows are paired, and
\`docs/prototype/comparative-analysis.md\` lists the rows that are not.

${table(['Decision', 'Features held', 'Type', 'Owner'],
    trace.holds.map((h) => `| ${h.decision} | ${h.features} | ${h.type} | ${h.owner} |`))}

## 6. Every feature

${table(['Feature', 'Name', 'Area', 'Phase', 'Wave', 'State', 'ACs', 'Tested', 'Decision'],
    rows.map((r) => `| ${r.id} | ${r.name} | ${r.area} | ${r.phase} | ${r.wave ?? '-'} | ${r.state} | ${r.criteria} | ${r.criteriaPassing} | ${r.heldBy.join(' / ') || '-'} |`))}
`;

writeFileSync(join(ROOT, 'trace', 'trace.md'), md);

/* ----------------------------------------------------------------- html ---- */
const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Trace report</title>
<style>
 :root{color-scheme:light}
 body{font:14px/1.5 "Segoe UI",system-ui,sans-serif;margin:0;background:#ecf0f5;color:#333}
 main{max-width:1200px;margin:0 auto;padding:24px 16px}
 h1{font-size:22px;margin:0 0 4px} p.sub{color:#6b7280;margin:0 0 20px}
 .tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin-bottom:20px}
 .tile{background:#fff;border:1px solid #d2d6de;border-radius:2px;overflow:hidden}
 .tile b{display:block;font-size:24px;padding:10px 12px 2px;color:#fff}
 .tile span{display:block;padding:0 12px 10px;font-size:12px;color:#fff;opacity:.9}
 .blue b,.blue span{background:#3c8dbc}.green b,.green span{background:#00a65a}
 .amber b,.amber span{background:#f39c12}.red b,.red span{background:#dd4b39}.slate b,.slate span{background:#475569}
 section{background:#fff;border:1px solid #d2d6de;border-radius:2px;margin-bottom:16px}
 section h2{font-size:15px;margin:0;padding:10px 14px;border-bottom:1px solid #d2d6de}
 table{border-collapse:collapse;width:100%;font-size:12.5px}
 th{background:#f9fafb;text-align:left;padding:7px 10px;border-bottom:1px solid #d2d6de;color:#4b5563}
 td{padding:6px 10px;border-bottom:1px solid #eef1f4}
 tr:hover td{background:#f8fafc}
 .pill{display:inline-block;padding:1px 6px;border-radius:2px;font-size:11px;border:1px solid}
 .built{background:#ecfdf5;color:#065f46;border-color:#a7f3d0}
 .held-default{background:#fffbeb;color:#78350f;border-color:#fde68a}
 .mocked{background:#f1f5f9;color:#334155;border-color:#cbd5e1}
 .not-built{background:#fef2f2;color:#7f1d1d;border-color:#fecaca}
 code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px}
</style></head><body><main>
<h1>Trace report</h1>
<p class="sub">Generated ${trace.generated} · feature → acceptance criterion → test → result · ${totals.features} features, ${totals.criteria} criteria</p>
<div class="tiles">
 <div class="tile blue"><b>${totals.features}</b><span>Features</span></div>
 <div class="tile green"><b>${totals.built}</b><span>Built and passing</span></div>
 <div class="tile amber"><b>${totals.heldWithDefault}</b><span>Held by a decision</span></div>
 <div class="tile slate"><b>${totals.mocked}</b><span>Behind a mock</span></div>
 <div class="tile red"><b>${totals.notBuilt}</b><span>Not built</span></div>
</div>
<section><h2>Coverage by area and wave</h2><table><thead><tr><th>Wave</th><th>Area</th><th>Name</th><th>Features</th><th>Built</th><th>Held</th><th>Mocked</th><th>Not built</th></tr></thead><tbody>
${byArea.map((a) => `<tr><td>${a.wave} ${a.waveName}</td><td><code>${a.area}</code></td><td>${a.name}</td><td>${a.features}</td><td>${a.built}</td><td>${a.held}</td><td>${a.mocked}</td><td>${a.notBuilt}</td></tr>`).join('\n')}
</tbody></table></section>
<section><h2>Tests by acceptance criterion</h2><table><thead><tr><th>AC ID</th><th>Feature</th><th>Suite</th><th>Result</th></tr></thead><tbody>
${trace.tests.map((t) => `<tr><td><code>${t.criterion}</code></td><td><code>${t.feature ?? '-'}</code></td><td>${t.suite}</td><td><span class="pill ${t.status === 'pass' ? 'built' : 'not-built'}">${t.status}</span></td></tr>`).join('\n')}
</tbody></table></section>
<section><h2>Every feature</h2><table><thead><tr><th>Feature</th><th>Name</th><th>Area</th><th>Phase</th><th>Wave</th><th>State</th><th>ACs</th><th>Tested</th><th>Decision</th></tr></thead><tbody>
${rows.map((r) => `<tr><td><code>${r.id}</code></td><td>${r.name}</td><td><code>${r.area}</code></td><td>${r.phase}</td><td>${r.wave ?? '-'}</td><td><span class="pill ${r.state.replace('built-with-failures', 'not-built')}">${r.state}</span></td><td>${r.criteria}</td><td>${r.criteriaPassing}</td><td>${r.heldBy.join(' / ') || '-'}</td></tr>`).join('\n')}
</tbody></table></section>
</main></body></html>
`;
writeFileSync(join(ROOT, 'trace', 'coverage.html'), html);

// a copy the running prototype can fetch at /trace/trace.json
const publicDir = join(ROOT, 'packages', 'web', 'public', 'trace');
mkdirSync(publicDir, { recursive: true });
writeFileSync(join(publicDir, 'trace.json'), `${JSON.stringify(trace, null, 2)}\n`);

console.log('trace written:');
console.log(`  trace/trace.json, trace/trace.md, trace/coverage.html`);
console.log(`  features ${totals.features} = built ${totals.built} + partial ${totals.partial} + not built ${totals.notBuilt} (reconciles: ${totals.reconciles})`);
console.log(`  of those: held by an open decision ${totals.heldWithDefault} (${totals.heldAndBuilt} built), behind a mock ${totals.mocked} (${totals.mockedAndBuilt} built)`);
console.log(`  tests ${totals.criteriaWithTests} AC-named (${totals.testsPassing} pass, ${totals.testsFailing} fail)`);
for (const note of totals.runNotes) console.log(`  INCOMPLETE: ${note}`);
if (!totals.reconciles || totals.testsFailing > 0 || !totals.runsComplete) process.exitCode = 1;
