// What the screen of the ELAN import (ElanScreen.jsx) shares with the
// shells that mount it: the card's look, whether the action may run, and
// the changes on import as the card says them.

import { useMemo } from 'react';
import { importChanges } from '@/import/elan/changes';
import { tierLabels } from './tierLabels.js';

/** A card of the screen. */
export const CARD = 'rounded-lg border bg-card p-4';

/** Whether `tbl` builds documents with every tier set, which the action waits for. */
export const screenReady = (tbl) =>
  !!tbl.build &&
  !tbl.building &&
  !tbl.unchosen.length &&
  !tbl.withoutSentences.length &&
  !tbl.twice.length;

/**
 * The changes on import of `tbl`'s build, each tier by its label: the
 * action card says them, and a shell may say them again when it is done.
 */
export const useImportChanges = (tbl) =>
  useMemo(() => {
    const all = importChanges(tbl.build);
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
  }, [tbl.build, tbl.summary]);
