/*
 * Which row of the specification a screen replicates.
 *
 * Section 11.1 of each module chapter lists the screens of its area: the surface, the screen, the
 * features it serves and whether it is a native nopCommerce page or a new one. A prototype screen
 * says which of those rows it is, so the shell around it can tell the reader what the registries
 * know about it - above all the "Prototype default - decision <ID> pending" label that decision
 * P-1 requires wherever a held feature is served.
 *
 * The row is declared where the routes are declared, beside the path, because that is the one
 * place every screen of the prototype appears. The identifier is never rendered: it is the key the
 * shell looks the row up by, and what the reader sees is a sentence.
 */
import React, { createContext, useContext, useMemo } from 'react';
import { useLocation } from 'react-router-dom';
import { useProduct } from '../../lib/store.jsx';
import { screenRowsFor } from './screen-map.js';

const ScreenRowContext = createContext(null);

/** Declares the §11.1 row (or rows) a route's page replicates. */
export function ScreenRow({ id, children }) {
  const value = useMemo(() => (Array.isArray(id) ? id : [id]).filter(Boolean), [id]);
  return <ScreenRowContext.Provider value={value}>{children}</ScreenRowContext.Provider>;
}

/** The §11.1 row ids of the screen being rendered, or an empty list where none is declared. */
export function useScreenRow() {
  return useContext(ScreenRowContext) ?? [];
}

/**
 * The "Prototype default - decision <ID> pending" label for a screen, from the registries.
 *
 * Decision P-1: a feature held by an open client decision is built as the PRD's Proposed option
 * and says so where it is used. A screen names the row of the specification it replicates through
 * its `screen` prop; the features of that row come from the screen registry and the open decisions
 * from the feature registry, so the label appears wherever a held feature is served and says which
 * decision holds it. The identifiers themselves are never shown: the reader sees the sentence, the
 * decision id and nothing else.
 */
export function PrototypeDefaults({ screen = null }) {
  const { screens, features } = useProduct();
  const { pathname } = useLocation();
  const declared = useScreenRow();
  // what the screen states about itself, else what the route declares, else the §11.1 row the
  // route is paired with in the screen map
  const ids = screen === null || screen === undefined
    ? (declared.length > 0 ? declared : screenRowsFor(pathname))
    : (Array.isArray(screen) ? screen : [screen]);
  if (ids.length === 0 || !Array.isArray(screens) || !Array.isArray(features)) return null;

  const featureIds = new Set();
  for (const row of screens.filter((s) => ids.includes(s.id))) {
    for (const f of row.features ?? []) featureIds.add(f);
  }
  const held = features.filter((f) => featureIds.has(f.id) && f.held === true);
  if (held.length === 0) return null;

  const decisions = [...new Set(held.flatMap((f) => f.heldBy ?? []))].sort();
  if (decisions.length === 0) return null;
  const what = held.length === 1 ? 'One thing on this page is' : `${held.length} things on this page are`;
  return (
    <div
      data-prototype-default={decisions.join(' ')}
      className="mb-4 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-[13px] text-amber-900"
    >
      <b>
        Prototype default - decision
        {decisions.length === 1 ? ' ' : 's '}
        {decisions.join(', ')}
        {' '}
        pending
      </b>
      {'. '}
      {what} built the way the specification proposes, because the client has not yet decided.
      What you see here can change once that decision is made.
    </div>
  );
}
