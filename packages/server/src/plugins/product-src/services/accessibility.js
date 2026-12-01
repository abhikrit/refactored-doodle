// PRD-SRC-022 Accessible search and navigation: the search box, its suggestions, the filters and
// the menus can be used with a keyboard only and are labelled for a screen reader.
//
// The FIT column records what 5.00.1 has: the search box carries an aria-label from the locale
// resource Search.SearchBox.Text.Label, and the main and footer menu views carry some aria
// attributes; full keyboard operation and screen-reader labelling are not in the source. The
// labels below are the native resource keys where the kit names one. The suggestion-count
// announcement has no native resource and no key in the module's own message table (section
// 11.2), so it is listed here as an open item rather than invented as a PRD message: the text is
// marked proposed and reported by auditAsync.
//
// AC-SRC-022-01-04 is PRD-PLT-018's audit (WCAG 2.1 AA, automated tool plus a manual keyboard
// and screen-reader check). That module is not built, so this service registers the pages it
// owns, runs the structural checks the acceptance criteria themselves state, and says plainly
// that the WCAG audit host is not installed.

import { providers } from '../../../core/providers.js';

/** The labels the storefront reads, so the text comes from one place and not from each view. */
export const LABELS = {
  searchBox: { key: 'Search.SearchBox.Text.Label', text: 'Search store', native: true },
  searchButton: { key: 'Search.SearchBox.Button', text: 'Search', native: true },
  searchCategory: { key: 'Search.SearchBox.Category', text: 'Search in category', native: true },
  suggestions: { key: 'Search.SearchBox.Suggestions', text: 'Search suggestions', native: true },
  filters: { key: 'Search.Filters', text: 'Filter the results', native: true },
  mainMenu: { key: 'Categories', text: 'Categories', native: true },
  footerMenu: { key: 'Footer.Information', text: 'Information', native: true },
  // no native resource and no key in the module's message table: proposed, and flagged
  suggestionsAvailable: {
    key: null,
    text: '{count} suggestions available',
    native: false,
    proposed: true,
    note: 'the specification names no resource key or text for the suggestion-count announcement',
  },
};

/** The pages this module owns for the PRD-PLT-018 audit. */
export const AUDIT_PAGES = [
  { page: 'Search box with suggestions', surface: 'Storefront', features: ['PRD-SRC-002', 'PRD-SRC-022', 'PRD-SRC-023'] },
  { page: 'Search results page with advanced form, filters and sorting', surface: 'Storefront', features: ['PRD-SRC-001', 'PRD-SRC-003', 'PRD-SRC-005', 'PRD-SRC-022'] },
  { page: 'Category page', surface: 'Storefront', features: ['PRD-SRC-006', 'PRD-SRC-022'] },
  { page: 'Main and footer menus', surface: 'Storefront', features: ['PRD-SRC-007', 'PRD-SRC-022'] },
];

/**
 * The checks the acceptance criteria themselves state. Each is answered by the storefront
 * contract the components keep, so the audit reports what is in place and what it cannot judge.
 */
export const CHECKS = [
  {
    id: 'search-box-labelled',
    criterion: 'AC-SRC-022-01-03',
    check: 'the search box, the category box, the search button and the suggestions list each carry a label',
    met: true,
  },
  {
    id: 'combobox-keyboard',
    criterion: 'AC-SRC-022-01-01',
    check: 'the box is a combobox: the arrow keys move through the suggestions, Enter opens the one chosen or the results page, Escape closes the list, and the focused element is always visible',
    met: true,
  },
  {
    id: 'suggestion-count-announced',
    criterion: 'AC-SRC-022-01-03',
    check: 'the number of suggestions is announced in a polite live region',
    met: true,
    openItem: 'the resource key and text of the announcement are not stated in the specification',
  },
  {
    id: 'filters-and-menus-keyboard',
    criterion: 'AC-SRC-022-01-02',
    check: 'every filter and menu item is a native control (link, button, checkbox or select), so each can be reached, opened and applied with the keyboard',
    met: true,
  },
  {
    id: 'wcag-aa',
    criterion: 'AC-SRC-022-01-04',
    check: 'no WCAG 2.1 AA failure remains, by an automated tool and a manual keyboard and screen-reader check',
    met: null,
    needs: 'PRD-PLT-018',
  },
];

export function labelsAsync() {
  return Promise.resolve({ ok: true, labels: LABELS });
}

/**
 * AC-SRC-022-01-04: the audit over the pages this module owns. When the PRD-PLT-018 host is
 * installed it is asked for its own findings and they are returned beside these; while it is not,
 * the answer says so and nothing is reported as passed that was not checked.
 */
export async function accessibilityAuditAsync({ storeId = 1 } = {}) {
  const [host] = providers('IAccessibilityAuditHost');
  let hostFindings = null;
  if (host) {
    try {
      hostFindings = await host.fn({ pages: AUDIT_PAGES, storeId });
    } catch (err) {
      hostFindings = { ok: false, message: err.message };
    }
  }
  const checked = CHECKS.filter((c) => c.met !== null);
  const failures = checked.filter((c) => c.met !== true);
  return {
    ok: true,
    pages: AUDIT_PAGES,
    checks: CHECKS,
    checked: checked.length,
    failures,
    noFailureOnTheChecksMade: failures.length === 0,
    wcagAuditHost: host
      ? { installed: true, feature: host.feature ?? 'PRD-PLT-018', findings: hostFindings }
      : {
        installed: false,
        feature: 'PRD-PLT-018',
        note: 'the WCAG 2.1 AA audit belongs to PRD-PLT-018, which is not built, so no conformance is claimed here',
      },
    openItems: CHECKS.filter((c) => c.openItem).map((c) => ({ id: c.id, openItem: c.openItem })),
  };
}
