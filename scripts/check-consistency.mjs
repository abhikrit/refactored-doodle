#!/usr/bin/env node
// Gate from PROTOTYPE_HANDOFF.md section 5.5: check_consistency of IDs.
// Asserts the counts the PRD states and that every ID cross-reference resolves.
//
//   npm run check

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkKitProps } from './check-kit-props.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const D = join(ROOT, 'packages', 'shared', 'data');
const load = (n) => JSON.parse(readFileSync(join(D, n), 'utf8'));

const areas = load('areas.json');
const features = load('features.json');
const stories = load('stories.json');
const criteria = load('criteria.json');
const screens = load('screens.json');
const rules = load('rules.json');
const requirements = load('requirements.json');
const { holds, readiness } = load('holds.json');
const { decisions, gaps } = load('decisions.json');
const packs = load('packs.json');
const external = load('external-systems.json');
const contracts = load('contracts.json');
const licensed = load('licensed-plugins.json');
const coreMods = load('core-modifications.json');

const fails = [];
const ok = [];
function expect(label, actual, wanted, citation) {
  if (actual === wanted) ok.push(`${label}: ${actual}`);
  else fails.push(`${label}: got ${actual}, PRD states ${wanted}  (${citation})`);
}
function expectEmpty(label, list, citation) {
  if (list.length === 0) ok.push(`${label}: none`);
  else fails.push(`${label}: ${list.length} unresolved, e.g. ${list.slice(0, 5).join(', ')}  (${citation})`);
}

// ---- counts stated in the PRD ----------------------------------------------
expect('areas', areas.length, 24, 'L1 section 3.1 / section 7');
expect('features', features.length, 434, 'L1 section 3.1');
expect('user stories', stories.length, 1160, 'Compliance section 5.1');
expect('acceptance criteria', criteria.length, 2850, 'Compliance section 5.1');
expect('screens', screens.length, 274, 'module chapters section 11.1 (24 modules)');
expect('business rules', rules.length, 497, 'module chapters section 8.1');
expect('client requirements', requirements.length, 506, 'Compliance section 5.1');
expect('KTDA requirements', requirements.filter((r) => r.client === 'KTDA').length, 95, 'Compliance section 4.1');
expect('Malawi Post requirements', requirements.filter((r) => r.client === 'MPC').length, 411, 'Compliance section 4.2');
expect('features on hold', features.filter((f) => f.held).length, 100, 'L1 section 3.3');
expect('holding decisions', holds.length, 24, 'L1 section 3.3 table 1');
expect('readiness conditions', readiness.length, 32, 'L1 section 3.3 table 2');
expect('decision log', decisions.length, 75, 'Register section 1.1');
expect('gap register', gaps.length, 40, 'Register section 5.1');
expect('external systems', external.length, 45, 'L1 section 6.9');
expect('licensed plugins', licensed.length, 11, 'L1 section 6.8');
expect('core modifications', coreMods.length, 6, 'L1 section 6.3');

// Malawi Post Lot 1 catalogue (the client's own annex)
const mpcLot1 = requirements.filter((r) => r.frId);
expect('MPC Lot 1 requirements', mpcLot1.length, 350, 'MPC Requirements Catalogue Annex, Deliverable 2');
expect('MPC Lot 1 domains', new Set(mpcLot1.map((r) => r.domain)).size, 14, 'the annex groups them 25 per domain');
expectEmpty('MPC domain holds 25', [...new Set(mpcLot1.map((r) => r.domain))]
  .filter((d) => mpcLot1.filter((r) => r.domain === d).length !== 25), 'the annex groups them 25 per domain');
expect('MPC actor: Admin', mpcLot1.filter((r) => r.actor === 'Admin').length, 87, 'annex Actor/Role column');
expect('MPC priority: Must', mpcLot1.filter((r) => r.clientPriority === 'Must').length, 148, 'annex Priority column');
expect('MPC priority: Should', mpcLot1.filter((r) => r.clientPriority === 'Should').length, 138, 'annex Priority column');
expect('MPC priority: Could', mpcLot1.filter((r) => r.clientPriority === 'Could').length, 64, 'annex Priority column');
expectEmpty('MPC requirement -> client AC', mpcLot1.filter((r) => r.clientAcceptanceCriteria.length === 0).map((r) => r.id), 'every annex row states acceptance criteria');
expectEmpty('MPC requirement -> feature', mpcLot1.filter((r) => r.features.length === 0).map((r) => r.id), 'Compliance section 4.2 maps every FR to a feature');

// MoSCoW priority and category, from the Product Feature List workbook
expect('priority: Must Have', features.filter((f) => f.priority === 'Must Have').length, 297, 'Product Feature List, Priority View');
expect('priority: Should Have', features.filter((f) => f.priority === 'Should Have').length, 106, 'Product Feature List, Priority View');
expect('priority: Could Have', features.filter((f) => f.priority === 'Could Have').length, 31, 'Product Feature List, Priority View');
expect('category: Commerce', features.filter((f) => f.category === 'Commerce').length, 217, 'Product Feature List, Priority View');
expect('category: Platform & Administration', features.filter((f) => f.category === 'Platform & Administration').length, 100, 'Product Feature List, Priority View');
expect('category: Fulfilment & Customer Service', features.filter((f) => f.category === 'Fulfilment & Customer Service').length, 70, 'Product Feature List, Priority View');
expect('category: Channels, Reporting & AI', features.filter((f) => f.category === 'Channels, Reporting & AI').length, 35, 'Product Feature List, Priority View');
expect('category: Vertical Packs', features.filter((f) => f.category === 'Vertical Packs').length, 12, 'Product Feature List, Priority View');
expect('Phase 3 capability types', features.filter((f) => f.capabilityType).length, 21, 'Product Feature List, Phase 3 Features');
expectEmpty('feature -> priority', features.filter((f) => !f.priority).map((f) => f.id), 'every feature carries a MoSCoW priority');

expect('phase P1', features.filter((f) => f.phase === 'P1').length, 337, 'L1 section 3.1');
expect('phase P2', features.filter((f) => f.phase === 'P2').length, 76, 'L1 section 3.1');
expect('phase P3', features.filter((f) => f.phase === 'P3').length, 21, 'L1 section 3.1');

expect('fit: configuration', features.filter((f) => f.configuration).length, 70, 'L1 section 0 / 6.7');
expect('fit: licensed plugin', features.filter((f) => f.licensed).length, 11, 'L1 section 0 / 6.7');
expect('fit: code-level', features.filter((f) => f.codeLevel).length, 308, 'L1 section 0 / 6.7');
expect('fit: external system', features.filter((f) => f.external).length, 45, 'L1 section 0 / 6.7');

expect('pack feature total', packs.packs.reduce((s, p) => s + p.features, 0), 434, 'L1 section 6.6');
expect('reuse tier total', packs.tiers.reduce((s, t) => s + t.features, 0), 434, 'L1 section 6.6');

// per-area feature counts must match the L1 section 7 table
for (const a of areas) {
  const n = features.filter((f) => f.area === a.code).length;
  expect(`area ${a.code} features`, n, a.features, 'L1 section 7');
}

// ---- referential integrity -------------------------------------------------
const featureIds = new Set(features.map((f) => f.id));
const storyIds = new Set(stories.map((s) => s.id));
const criterionIds = new Set(criteria.map((c) => c.id));

expectEmpty('story -> feature', stories.filter((s) => !featureIds.has(s.feature)).map((s) => s.id), 'traceability rule 2');
expectEmpty('criterion -> story', criteria.filter((c) => !storyIds.has(c.story)).map((c) => c.id), 'traceability rule 2');
expectEmpty('criterion -> feature', criteria.filter((c) => !featureIds.has(c.feature)).map((c) => c.id), 'traceability rule 2');
expectEmpty('feature -> depends on', features.flatMap((f) => f.dependsOn.filter((d) => !featureIds.has(d)).map((d) => `${f.id}->${d}`)), 'workbook "Depends on"');
expectEmpty('screen -> feature', screens.flatMap((s) => s.features.filter((f) => !featureIds.has(f)).map((f) => `${s.id}->${f}`)), 'module chapters section 11.1');
expectEmpty('hold -> feature', holds.flatMap((h) => h.features.filter((f) => !featureIds.has(f)).map((f) => `${h.decision}->${f}`)), 'L1 section 3.3');
expectEmpty('requirement -> feature', requirements.flatMap((r) => r.features.filter((f) => !featureIds.has(f)).map((f) => `${r.id}->${f}`)), 'Compliance section 4');
expectEmpty('feature -> criteria present', features.filter((f) => f.criteria.length === 0).map((f) => f.id), 'every feature has at least one AC');

// every feature belongs to exactly one of the 24 areas
const areaCodes = new Set(areas.map((a) => a.code));
expectEmpty('feature -> area', features.filter((f) => !areaCodes.has(f.area)).map((f) => f.id), 'L1 section 7');

// ---- tests must be named by AC ID (Definition of Done / handoff 5.3.4) -----
// Read the test files in Node rather than shelling out: grep and "|| true" need a POSIX shell,
// which Windows does not have, and an unquoted path breaks on any directory with a space.
function testFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return testFiles(full);
    return /\.(test|spec)\.(m|c)?js$/.test(entry.name) ? [full] : [];
  });
}

const TEST_NAME = /\b(?:test|it)\s*\(\s*['"`](AC-[A-Z]+-\d{3}-\d{2}-\d{2})['"`]/g;
const testNames = testFiles(join(ROOT, 'tests'))
  .flatMap((file) => [...readFileSync(file, 'utf8').matchAll(TEST_NAME)].map((m) => m[1]));

expectEmpty('test name -> AC ID', testNames.filter((t) => !criterionIds.has(t)), 'CLAUDE.md: test name = AC ID');
ok.push(`tests named by an AC ID: ${new Set(testNames).size}`);

// ---- every contract a plugin registers or asks for exists in the kit -------
// A provider key that looks like a contract id must be one the module chapters state (the
// contract register of section 11 / IC-...). A seam the kit does not name is registered under
// its feature or its rule instead, never under an id of our own invention.
function jsFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return jsFiles(full);
    return /\.(m|c)?jsx?$/.test(entry.name) ? [full] : [];
  });
}

const contractIds = new Set(contracts.map((c) => c.id ?? c.Contract));
const PROVIDER_KEY = /\b(?:registerProvider|providers)\s*\(\s*['"`](IC-[A-Z]{2,4}-\d{2})['"`]/g;
const invented = [];
for (const file of [...jsFiles(join(ROOT, 'packages')), ...jsFiles(join(ROOT, 'tests'))]) {
  const text = readFileSync(file, 'utf8');
  for (const match of text.matchAll(PROVIDER_KEY)) {
    if (!contractIds.has(match[1])) invented.push(`${file.replace(`${ROOT}/`, '')} -> ${match[1]}`);
  }
}
expectEmpty('provider key -> contract register', invented, 'module chapters: the IC contract tables');
ok.push(`contract ids used by providers: ${contractIds.size} known`);

// ---- no PRD identifier reaches a screen (the user asked for none) ----------
// Feature, story, criterion, rule, contract, state and audit ids belong in the code and in
// /trace, never in what a person reads on a page. Comments and the registries the explorer
// renders from are exempt; the check reads the JSX a screen is written in.
function screenFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return screenFiles(full);
    return entry.name.endsWith('.jsx') ? [full] : [];
  });
}

const AREA_CODES = [...areaCodes].join('|');
const VISIBLE_ID = new RegExp(`\\b(?:AC|US|BR|IC|SM|AUD|OVR|PRD)-(?:${AREA_CODES})-|\\b(?:${AREA_CODES})-\\d{3}\\b`);
const stripComments = (line) => line.replace(/\{?\s*\/\*[\s\S]*?\*\/\s*\}?/g, '').replace(/^\s*(\/\/|\*).*$/, '');
const leaks = [];
for (const file of screenFiles(join(ROOT, 'packages/web/src'))) {
  // the feature explorer and the area pages render the registries, where the ids are the data
  if (/areas|explorer|features/.test(file)) continue;
  const lines = readFileSync(file, 'utf8').split('\n');
  let inBlockComment = false;
  lines.forEach((raw, i) => {
    let line = raw;
    if (inBlockComment) {
      if (!line.includes('*/')) return;
      line = line.slice(line.indexOf('*/') + 2);
      inBlockComment = false;
    }
    const opened = line.lastIndexOf('/*');
    if (opened !== -1 && !line.slice(opened).includes('*/')) {
      inBlockComment = true;
      line = line.slice(0, opened);
    }
    const code = stripComments(line);
    if (VISIBLE_ID.test(code)) leaks.push(`${file.replace(`${ROOT}/`, '')}:${i + 1}`);
  });
}
expectEmpty('screen text -> no PRD identifier', leaks, 'no PRD, AC, BR, IC, SM or AUD id on any screen');

// A prop a kit component does not read falls through onto the DOM: the author's intent (a small
// button, a panel footer, a tab that switches) is silently lost and React warns in the console.
expectEmpty('screen props -> read by the kit', checkKitProps(), 'every prop passed to a UI-kit component is one it reads');

// ---- the §11.1 screen rows the prototype's routes are paired with -----------
// A pairing is written by hand, only where the row and the route have both been read: a guessed
// pairing would put a prototype-default label on the wrong screen and would make a coverage figure
// that is not true. This check holds the map to the router and the registry, and reports how much
// of §11.1 is paired so the figure is never mistaken for the whole.
const screenMapSrc = readFileSync(join(ROOT, 'packages/web/src/ui/nop/screen-map.js'), 'utf8');
const routerSrc = readFileSync(join(ROOT, 'packages/web/src/app.jsx'), 'utf8');
const routerPaths = new Set([...routerSrc.matchAll(/<Route path="([^"]+)"/g)].map((m) => m[1]));
const mapEntries = [...screenMapSrc.matchAll(/^ {2}'([^']+)':\s*\[([^\]]+)\],$/gm)]
  .map(([, path, ids]) => ({ path, ids: [...ids.matchAll(/'([^']+)'/g)].map((m) => m[1]) }));
const screenIds = new Set(screens.map((s) => s.id));
const mapProblems = [];
for (const entry of mapEntries) {
  if (!routerPaths.has(entry.path)) mapProblems.push(`${entry.path} is not a route of the app`);
  for (const id of entry.ids) {
    if (!screenIds.has(id)) mapProblems.push(`${id} (paired with ${entry.path}) is not a screen in §11.1`);
  }
}
expectEmpty('screen map -> router and §11.1', mapProblems, 'every paired route and screen row exists');
const pairedRows = new Set(mapEntries.flatMap((e) => e.ids));
console.log(`screen map: ${mapEntries.length} routes paired with ${pairedRows.size} of the ${screens.length} screen rows in §11.1 (${screens.length - pairedRows.size} rows unpaired, reported as unmapped and never as served)`);

// ---- report ----------------------------------------------------------------
console.log(`check-consistency: ${ok.length} checks passed`);
if (fails.length) {
  console.error(`\n${fails.length} FAILED:`);
  for (const f of fails) console.error(`  x ${f}`);
  process.exit(1);
}
console.log('all ID counts and cross-references resolve against /docs');
