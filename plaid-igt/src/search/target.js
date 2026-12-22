// The project as a search pattern sees it: layer ids, the fields of each unit
// by the names the project shows, and whether there is a lexicon.

import { getIgtLayerInfo } from '../../../plaid-convert/src/igt/domain/layerInfo.js';
import {
  readDocumentMetadata,
  readIgnoredTokens,
  wordValueSpec,
} from '../../../plaid-convert/src/igt/domain/igtConfig.js';

/**
 * { projectId, layers: {s, w, m}, fields: {s, w, m}, wordValue, lexicon,
 *   documentFields }. A layer the project lacks is null, a field is {id, name},
 * and `wordValue` is the query value a word's surface has and an ignored
 * token's has not, or null.
 */
export function searchTarget(project, layerInfo = getIgtLayerInfo(project)) {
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
    wordValue: wordValueSpec(readIgnoredTokens(layerInfo.primaryTokenLayer?.config)),
    lexicon: (project.vocabs || []).length > 0,
    documentFields: (readDocumentMetadata(project.config) || []).map((f) => f.name),
  };
}
