// The project as a search pattern sees it: layer ids, the fields of each unit
// by the names the project shows, and whether there is a lexicon.

import { getIgtLayerInfo } from '../../../plaid-convert/src/igt/domain/layerInfo.js';
import {
  readDocumentMetadata,
  readIgnoredTokens,
  wordValueSpec,
} from '../../../plaid-convert/src/igt/domain/igtConfig.js';

const sameText = (a, b) => a.normalize('NFC') === b.normalize('NFC');
const fold = (s) => s.normalize('NFC').toLowerCase();

/** One of `list` ([{name}]) by the name typed, as { field, many }: the one
 * spelled so, else the one spelled so but for case. Two that fit equally is
 * `many`. */
export const fieldNamed = (list, name) => {
  const exact = list.filter((f) => sameText(f.name, name));
  const found = exact.length ? exact : list.filter((f) => fold(f.name) === fold(name));
  return { field: found.length === 1 ? found[0] : null, many: found.length > 1 };
};

/**
 * { projectId, layers: {s, w, m}, fields: {s, w, m}, wordValue, ignored,
 *   lexicon, documentFields }. A layer the project lacks is null, a field is
 * {id, name}, `wordValue` is the query value a word's surface has and an
 * ignored token's has not, or null, and `ignored` is the same rule as
 * isTokenIgnored reads it.
 *
 * compileSearch also takes `entries`, the entries the pattern names by id that
 * the project has (entries.js), which whoever runs a pattern reads first.
 */
export function searchTarget(project, layerInfo = getIgtLayerInfo(project)) {
  const ignored = readIgnoredTokens(layerInfo.primaryTokenLayer?.config);
  const fields = (scope) =>
    (layerInfo.spanLayers?.[scope] || []).map((sl) => ({ id: sl.id, name: sl.name }));
  return {
    projectId: project.id,
    layers: {
      s: layerInfo.sentenceTokenLayer?.id ?? null,
      w: layerInfo.primaryTokenLayer?.id ?? null,
      m: layerInfo.morphemeTokenLayer?.id ?? null,
    },
    fields: { s: fields('sentence'), w: fields('word'), m: fields('morpheme') },
    wordValue: wordValueSpec(ignored),
    ignored,
    lexicon: (project.vocabs || []).length > 0,
    documentFields: (readDocumentMetadata(project.config) || []).map((f) => f.name),
  };
}
