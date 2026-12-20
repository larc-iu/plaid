// How a tier is named on screen. A tier is its row name, such as `ft@`.
// Where two tiers of one name are in the same list, each is its name and
// "under" its parent's name, such as "ft under tx". The key (settings.js
// tierKeys), with its path and ELAN type, is never shown.

import { t } from '@ui/lib/i18n.js';

/**
 * The label of each of `keys`, by key, from the upload's `summary`
 * (settings.js tierSummary). `keys` is the list shown, the whole upload
 * where none is given.
 */
export function tierLabels(summary, keys = summary.map((s) => s.key)) {
  const rows = new Map(summary.map((s) => [s.key, s]));
  const shown = [...new Set(keys)];
  const nameOf = (key) => rows.get(key)?.name ?? key;
  const times = new Map();
  for (const key of shown) times.set(nameOf(key), (times.get(nameOf(key)) ?? 0) + 1);
  return new Map(
    shown.map((key) => {
      const tier = nameOf(key);
      const parent = rows.get(key)?.parent;
      return [
        key,
        times.get(tier) > 1 && parent ? t('{tier} under {parent}', { tier, parent }) : tier,
      ];
    }),
  );
}
