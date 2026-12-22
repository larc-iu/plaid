import { morphemesEnabled, readOrthographies } from './igtConfig.js';
import { translationFieldsOf } from './sentenceRole.js';

/**
 * The rows a sentence shown as interlinear text has: every field of the
 * project by scope, each in the project's order, as names. They are the ones
 * Analyze draws. `morphemes` is whether the project shows morphemes, and
 * `translationFields` the sentence fields whose role is translation.
 */
export function interlinearFields(layerInfo) {
  const names = (list) => (list || []).map((x) => x.name);
  const { word, morpheme, sentence } = layerInfo.spanLayers;
  const morphemes = morphemesEnabled(layerInfo.morphemeTokenLayer);
  return {
    orthographies: names(readOrthographies(layerInfo.primaryTokenLayer?.config)),
    morphemes,
    morphFields: morphemes ? names(morpheme) : [],
    wordFields: names(word),
    sentFields: names(sentence),
    translationFields: translationFieldsOf(sentence),
  };
}
