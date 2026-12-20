// What the drawing of a file needs to know of it.

import { BECOMES, tierName } from '@/import/elan/settings';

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
    .filter((x) => settings.get(tierName(x).name)?.becomes === BECOMES.SENTENCES)
    .map((x) => x.id);
  return set.length ? set : file.tiers.filter((x) => !x.parentRef).map((x) => x.id);
};
