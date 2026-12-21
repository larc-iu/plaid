// What the screen of the ELAN import (ElanScreen.jsx) shares with the
// shells that mount it: the card's look, whether the action may run, and
// the changes on import as the card says them.

import { useEffect, useMemo, useState } from 'react';
import { CHANGE, importChanges } from '@/import/elan/changes';
import { KIND } from '@/import/elan/settings';
import { tierLabels } from './tierLabels.js';

/** A card of the screen. */
export const CARD = 'rounded-lg border bg-card p-4';

/**
 * Whether every tier of `tbl` is set so that it builds documents, the build
 * caught up with the last setting or not.
 */
export const screenSet = (tbl) =>
  !!tbl.build && !tbl.unchosen.length && !tbl.withoutSentences.length && !tbl.twice.length;

/** Whether `tbl` builds documents with every tier set, which the action waits for. */
export const screenReady = (tbl) => screenSet(tbl) && !tbl.building;

/**
 * The press of an action that needs the build of the last setting: the
 * action at once where the build has caught up, else once it has, if
 * `ready()` still holds then. So a press that first assigns what a box held
 * (its blur) runs on that press. Gives `[press, waiting]`.
 */
export const useOnceBuilt = (tbl, ready, action) => {
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    if (!waiting || tbl.building) return;
    setWaiting(false);
    if (ready()) action();
  }, [waiting, tbl.building, ready, action]);
  const press = () => {
    if (waiting) return;
    if (tbl.building) setWaiting(true);
    else action();
  };
  return [press, waiting];
};

// The kinds of a value not inside its unit, said by the unit's level.
const BY_LEVEL = new Set([CHANGE.NO_UNIT, CHANGE.OVER, CHANGE.OTHER_SPEAKER]);

/**
 * A change of BY_LEVEL as one change for each level its tiers' settings
 * need, `level` on each ('sentence', 'word', 'morpheme'). Each of its items
 * names one tier key (importChanges). Any other change as it is.
 */
const byLevel = (c, settings) => {
  if (!BY_LEVEL.has(c.kind)) return [c];
  const levels = new Map();
  for (const item of c.items) {
    const level = KIND[settings.get(item.names[0])?.becomes]?.needs ?? 'sentence';
    if (!levels.has(level)) levels.set(level, []);
    levels.get(level).push(item);
  }
  return ['sentence', 'word', 'morpheme']
    .filter((level) => levels.has(level))
    .map((level) => {
      const items = levels.get(level);
      return { ...c, level, n: items.reduce((sum, x) => sum + (x.n ?? 0), 0), items };
    });
};

/**
 * The changes on import of `tbl`'s build, each tier by its label: the
 * action card says them, and a shell may say them again when it is done.
 */
export const useImportChanges = (tbl) =>
  useMemo(() => {
    const all = importChanges(tbl.build).flatMap((c) => byLevel(c, tbl.settings));
    return all.map((c) => {
      const labels = tierLabels(
        tbl.summary,
        c.items.flatMap((x) => x.names),
      );
      return {
        ...c,
        items: c.items.map((x) => ({ ...x, names: x.names.map((k) => labels.get(k) ?? k) })),
      };
    });
  }, [tbl.build, tbl.summary, tbl.settings]);
