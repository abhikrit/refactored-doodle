// PRD-PLT-017 Responsive storefront, PRD-PLT-018 Accessibility.
//
// Spec: docs/prd/modules/PRD-PLT.md sections 7.17 and 7.18; BR-PLT-041 (admin view fixes are a
// registered core modification); section 11.2 (Plt.Accessibility.HighContrast and .LargerText);
// Definition of Done criterion 9.
//
// The two viewport features are proved in the browser suite; this service holds what the product
// has to keep: the test plan, the audit register with its Increment gate, and the accessibility
// choice - kept as a native GenericAttribute for a customer and in the browser session for a
// guest.

import { registry } from '@product/shared';
import { repository, plainRepository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { resource } from '../../../core/messages.js';

const now = () => new Date().toISOString();
const findingRepo = () => repository('AccessibilityFinding');
const attributeRepo = () => repository('GenericAttribute');
const sessionRepo = () => plainRepository('GuestAccessibilityChoice');

export const MANAGE_SETTINGS = 'Configuration.ManageSettings';

/** AC-PLT-017-01-01: the viewport widths of the test plan, Proposed in the criterion. */
export const TEST_VIEWPORTS = [
  { width: 360, label: 'phone' },
  { width: 768, label: 'tablet' },
  { width: 1280, label: 'desktop' },
];

/** AC-PLT-017-01-02: the browsers the criterion names. */
export const MOBILE_BROWSERS = ['the current Android default browser', 'the current iOS default browser'];

/** AC-PLT-018-01-01: the standard and the levels that must have no open failure. */
export const STANDARD = 'WCAG 2.1 AA';
export const BLOCKING_LEVELS = ['A', 'AA'];

/** AC-PLT-018-02-01: the two choices, by their locale resource keys. */
export const ACCESSIBILITY_CHOICES = {
  highContrast: 'Plt.Accessibility.HighContrast',
  largerText: 'Plt.Accessibility.LargerText',
};
export const ATTRIBUTE_KEY = 'Plt.Accessibility';

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/* --------------------------------------------- PRD-PLT-017 the responsive test plan -------- */

export const responsiveTestPlanAsync = async () => ({
  ok: true,
  viewports: TEST_VIEWPORTS,
  rule: 'no horizontal scroll bar: the document width is not greater than the viewport width',
  reachability: 'every menu entry, button and form field present at desktop width can be reached and used',
  mobileBrowsers: MOBILE_BROWSERS,
  journey: ['browse', 'search', 'add to cart', 'check out'],
  label: 'Proposed in AC-PLT-017-01-01',
});

/* ------------------------------------------- PRD-PLT-018 the audit register ---------------- */

/**
 * AC-PLT-018-01-01: a finding from the automated WCAG 2.1 AA tool or from the manual keyboard and
 * screen-reader check, recorded against the screen and the Increment.
 */
export async function recordFindingAsync({
  screen, surface = 'storefront', increment, level, rule, description = null,
  foundBy = 'automated tool', status = 'open', customer = null,
}) {
  if (!await authorizeAsync(MANAGE_SETTINGS, customer)) return denied(MANAGE_SETTINGS);
  if (!screen || !increment || !level) return { ok: false, message: 'the screen, the Increment and the level are required' };
  if (!['A', 'AA', 'AAA'].includes(level)) return { ok: false, message: 'the level is A, AA or AAA' };
  if (!['automated tool', 'keyboard check', 'screen-reader check'].includes(foundBy)) {
    return { ok: false, message: 'a finding comes from the automated tool, the keyboard check or the screen-reader check' };
  }
  const row = await findingRepo().insertAsync({
    screen,
    surface,
    increment,
    level,
    rule,
    description,
    foundBy,
    status,
    standard: STANDARD,
    createdOnUtc: now(),
  });
  return { ok: true, finding: row };
}

export async function closeFindingAsync({
  findingId, fixedIn = null, customer = null,
}) {
  if (!await authorizeAsync(MANAGE_SETTINGS, customer)) return denied(MANAGE_SETTINGS);
  const row = await findingRepo().getByIdAsync(findingId);
  if (!row) return { ok: false, message: `no finding ${findingId}` };
  const saved = await findingRepo().updateAsync({
    ...row, status: 'closed', fixedIn, closedOnUtc: now(),
  });
  return { ok: true, finding: saved };
}

export const findingsAsync = (filter = {}) => findingRepo().getAllAsync(
  (f) => (filter.increment ? f.increment === filter.increment : true)
    && (filter.status ? f.status === filter.status : true),
);

/**
 * AC-PLT-018-01-01, Definition of Done 9: the Increment cannot be closed while a level A or AA
 * failure is open.
 */
export async function incrementGateAsync({ increment, customer = null }) {
  if (!await authorizeAsync(MANAGE_SETTINGS, customer)) return denied(MANAGE_SETTINGS);
  const all = await findingRepo().getAllAsync((f) => f.increment === increment);
  const open = all.filter((f) => f.status === 'open' && BLOCKING_LEVELS.includes(f.level));
  const definitionOfDone = (registry.definitionOfDone ?? [])
    .find((d) => /accessib/i.test(JSON.stringify(d))) ?? null;
  return {
    ok: open.length === 0,
    increment,
    standard: STANDARD,
    checks: ['an automated WCAG 2.1 AA tool', 'a manual keyboard check', 'a manual screen-reader check'],
    findings: all.length,
    openBlockingFindings: open.map((f) => ({
      screen: f.screen, level: f.level, rule: f.rule, foundBy: f.foundBy,
    })),
    canClose: open.length === 0,
    definitionOfDone: definitionOfDone ? 'criterion 9' : 'criterion 9 (Definition of Done)',
    message: open.length === 0
      ? 'No level A or AA failure is open: the Increment can close.'
      : `${open.length} level A or AA failures are open and must be fixed before the Increment closes.`,
  };
}

/**
 * AC-PLT-018-01-02, BR-PLT-041: a fix to an admin view is a registered core modification,
 * committed separately and tagged with the PRD ID.
 */
export const adminViewChangeAsync = async ({ views = [] } = {}) => {
  const register = (registry.coreModifications ?? []);
  const entry = register.find((r) => r['PRD ID'] === 'PRD-PLT-018') ?? null;
  return {
    ok: Boolean(entry),
    prdId: 'PRD-PLT-018',
    views,
    registerEntry: entry,
    registeredCoreModification: Boolean(entry),
    commit: {
      separate: true,
      tag: 'PRD-PLT-018',
      note: 'each admin-view change is its own commit tagged with the PRD ID on the product fork',
    },
    rule: 'BR-PLT-041 / L1 section 6.3',
  };
};

/* ---------------------------------------- PRD-PLT-018 the accessibility toggle ------------- */

const emptyChoice = () => ({ highContrast: false, largerText: false });

/**
 * AC-PLT-018-02-01: the choice is kept for the customer in a GenericAttribute, or for a guest in
 * the browser session, and every page uses the style until it is switched off.
 */
export async function setAccessibilityChoiceAsync({
  customerId = null, sessionId = null, highContrast = undefined, largerText = undefined,
}) {
  if (!customerId && !sessionId) return { ok: false, message: 'a customer or a guest session is required' };
  const current = (await accessibilityChoiceAsync({ customerId, sessionId })).choice ?? emptyChoice();
  const next = {
    highContrast: highContrast === undefined ? current.highContrast : highContrast === true,
    largerText: largerText === undefined ? current.largerText : largerText === true,
  };
  if (customerId) {
    const existing = await attributeRepo().getOneAsync(
      (a) => Number(a.entityId) === Number(customerId) && a.keyGroup === 'Customer' && a.key === ATTRIBUTE_KEY,
    );
    const row = existing
      ? await attributeRepo().updateAsync({ ...existing, value: JSON.stringify(next) })
      : await attributeRepo().insertAsync({
        entityId: customerId, keyGroup: 'Customer', key: ATTRIBUTE_KEY, value: JSON.stringify(next), storeId: 0,
      });
    return {
      ok: true, choice: next, keptIn: 'GenericAttribute', attributeId: row.id, styles: stylesFor(next),
    };
  }
  const existing = await sessionRepo().getOneAsync((r) => r.sessionId === sessionId);
  if (existing) await sessionRepo().updateAsync({ ...existing, ...next });
  else await sessionRepo().insertAsync({ sessionId, ...next, createdOnUtc: now() });
  return {
    ok: true, choice: next, keptIn: 'the browser session', styles: stylesFor(next),
  };
}

const stylesFor = (choice) => [
  ...(choice.highContrast ? ['plt-high-contrast'] : []),
  ...(choice.largerText ? ['plt-larger-text'] : []),
];

export async function accessibilityChoiceAsync({ customerId = null, sessionId = null } = {}) {
  if (customerId) {
    const row = await attributeRepo().getOneAsync(
      (a) => Number(a.entityId) === Number(customerId) && a.keyGroup === 'Customer' && a.key === ATTRIBUTE_KEY,
    );
    const choice = row ? { ...emptyChoice(), ...JSON.parse(row.value) } : emptyChoice();
    return {
      ok: true, choice, keptIn: 'GenericAttribute', styles: stylesFor(choice), appliesTo: 'all pages',
    };
  }
  if (sessionId) {
    const row = await sessionRepo().getOneAsync((r) => r.sessionId === sessionId);
    const choice = row ? { highContrast: row.highContrast === true, largerText: row.largerText === true } : emptyChoice();
    return {
      ok: true, choice, keptIn: 'the browser session', styles: stylesFor(choice), appliesTo: 'all pages',
    };
  }
  return {
    ok: true, choice: emptyChoice(), keptIn: null, styles: [], appliesTo: 'all pages',
  };
}

/** The toggle as the storefront renders it: the two locale resources and their state. */
export async function accessibilityToggleAsync({ customerId = null, sessionId = null } = {}) {
  const state = await accessibilityChoiceAsync({ customerId, sessionId });
  return {
    ok: true,
    options: [
      { key: ACCESSIBILITY_CHOICES.highContrast, text: resource(ACCESSIBILITY_CHOICES.highContrast), on: state.choice.highContrast },
      { key: ACCESSIBILITY_CHOICES.largerText, text: resource(ACCESSIBILITY_CHOICES.largerText), on: state.choice.largerText },
    ],
    styles: state.styles,
    keptIn: state.keptIn,
  };
}
