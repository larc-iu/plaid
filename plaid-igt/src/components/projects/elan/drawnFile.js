// What the drawing of a file needs to know of it.

import { BECOMES, tierKey } from '@/import/elan/settings';

// The file's annotation `id` and its times, or null.
export const annotationOf = (file, id) => {
  for (const tier of file.tiers) {
    const a = tier.annotations.find((x) => x.id === id);
    if (a) return a;
  }
  return null;
};

/** The ids of a file's sentence tiers: those set to Sentences, else its top tiers. */
export const sentenceTiersOf = (file, settings) => {
  const set = file.tiers
    .filter((x) => settings.get(tierKey(file, x))?.becomes === BECOMES.SENTENCES)
    .map((x) => x.id);
  return set.length ? set : file.tiers.filter((x) => !x.parentRef).map((x) => x.id);
};

const pad = (n, w = 2) => String(Math.floor(n)).padStart(w, '0');

/** A time as ELAN writes it: 00:00:02.140. */
export const clock = (ms) => {
  const s = ms / 1000;
  return `${pad(s / 3600)}:${pad((s % 3600) / 60)}:${pad(s % 60)}.${pad(ms % 1000, 3)}`;
};
