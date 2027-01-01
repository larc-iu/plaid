// What an importer plans of the project it fills, whatever its format: the
// setup wizard's input it implies (setupDataFor), the layers it writes to
// (resolveIgtTargets), the fields and orthographies it adds to a project that
// has them not (planNewFields, planOrthographies), and the project's layers
// with them (withFields, additionLayers). Pure: the writers that send a plan are
// in project.js.

import { requireMint } from './mint.js';
import { FormatError, message } from '../../messages.js';
import {
  IGT_NAMESPACE,
  LEXICON_FIELD_KEY,
  defaultIgnoredTokensSetup,
  findAlignmentTokenLayer,
  findBaselineTextLayer,
  findMorphemeTokenLayer,
  findSentenceTokenLayer,
  findWordTokenLayer,
  readLexiconField,
  readOrthographies,
  readScope,
} from '../domain/igtConfig.js';
import { newFieldLayer } from '../domain/igtLayerRules.js';
import { lexiconFieldChoices, withLexiconFields } from '../domain/lexiconField.js';
import { withSentenceRoles } from '../domain/sentenceRole.js';

/**
 * The setup-wizard input an importer implies, in the shape
 * `executeProjectSetup` reads.
 *
 * - `orthographies` are names; Baseline is added here and is always first.
 * - `fields` are `{name, scope, lang, lexiconField?, sentenceRole?, language?}`.
 *   `lang` is the language the field's VALUES are in, recorded on the span layer. A format that calls
 *   it a writing system (FLEx) translates at its own call: `lang` is the word
 *   everything outside that importer uses. `lexiconField` is the entry field
 *   the field pairs with (domain/lexiconField.js), null for none. A field that
 *   leaves it out gets the one its name proposes among `entryFields` (as
 *   lexiconFieldChoices gives them), by default a new vocabulary's fields.
 *   A sentence field's `sentenceRole` is its role (domain/sentenceRole.js),
 *   null for none. One that leaves it out gets the one its name proposes when
 *   setup makes it. A sentence field's `language` is the translation language
 *   a person confirmed for it (igtConfig.js), left out for none.
 * - `ignoredTokens` is the wizard-shaped rule (see igtConfig). Left out, a
 *   project gets the default rule; passed `null`, setup writes none, which is
 *   what an archive that names no rule wants — the project keeps whatever it
 *   has rather than being told the default.
 * - `vocabularies` are wizard rows; a row setup should CREATE carries an id
 *   starting `new-`. `enabled` and `isCustom` default to true.
 * - `documentMetadata` are names.
 */
export function setupDataFor({
  projectName,
  orthographies = [],
  fields = [],
  ignoredTokens = defaultIgnoredTokensSetup(),
  vocabularies = [],
  documentMetadata = [],
  entryFields = lexiconFieldChoices([]),
  serviceFieldDefaults = true,
}) {
  return {
    basicInfo: { projectName },
    serviceFieldDefaults,
    orthographies: {
      orthographies: [
        { name: 'Baseline', isBaseline: true },
        ...orthographies.map((name) => ({ name })),
      ],
    },
    fields: {
      fields: withLexiconFields(fields, entryFields).map((f) => ({
        name: f.name,
        scope: f.scope,
        lang: f.lang ?? null,
        lexiconField: f.lexiconField,
        ...(f.scope === 'Sentence' ? { sentenceRole: f.sentenceRole } : {}),
        ...(f.scope === 'Sentence' && f.language ? { language: f.language } : {}),
        ...(f.inList ? { inList: true } : {}),
        isCustom: true,
      })),
      ignoredTokens: ignoredTokens ?? undefined,
    },
    vocabulary: {
      vocabularies: vocabularies.map((v) => ({
        enabled: true,
        isCustom: true,
        ...v,
      })),
    },
    documentMetadata: {
      enabledFields: documentMetadata.map((name) => ({ name, enabled: true, isCustom: true })),
    },
  };
}

/**
 * The ids an import engine writes to, off a project setup has run against.
 * `fields` is the flat list of `{name, scope}` the import needs; every one of
 * them must have a span layer or the project is not set up for this file.
 *
 * Throws when the substrate or a field is missing. The alignment layer is not
 * substrate: a project without one simply carries no time alignment, which the
 * engines report as a warning per document.
 */
export function resolveIgtTargets(project, fields = [], { substrateOnly = false } = {}) {
  const textLayer = findBaselineTextLayer(project.textLayers || []);
  if (!textLayer)
    throw new FormatError(message('No baseline text layer. Project setup incomplete'));
  const tokenLayers = textLayer.tokenLayers || [];
  const sentenceLayer = findSentenceTokenLayer(tokenLayers);
  const wordLayer = findWordTokenLayer(tokenLayers);
  const morphemeLayer = findMorphemeTokenLayer(tokenLayers);
  // A project igt never set up (a native archive's, `substrateOnly`) has only
  // the shared layers it had, and nothing is written to one it lacks.
  if (!substrateOnly && (!sentenceLayer || !wordLayer || !morphemeLayer)) {
    throw new FormatError(message('Substrate token layers missing. Project setup incomplete'));
  }
  const spanLayerByScopeName = new Map();
  for (const tl of tokenLayers) {
    for (const sl of tl.spanLayers || []) {
      spanLayerByScopeName.set(`${readScope(sl.config)}:${sl.name}`, sl.id);
    }
  }
  for (const f of fields) {
    if (!spanLayerByScopeName.has(`${f.scope}:${f.name}`)) {
      throw new FormatError(
        message('Annotation field "{name}" ({scope}) missing. Project setup incomplete', {
          name: f.name,
          scope: f.scope,
        }),
      );
    }
  }
  return {
    textLayerId: textLayer.id,
    sentenceLayerId: sentenceLayer?.id ?? null,
    wordLayerId: wordLayer?.id ?? null,
    morphemeLayerId: morphemeLayer?.id ?? null,
    alignmentLayerId: findAlignmentTokenLayer(tokenLayers)?.id ?? null,
    spanLayerByScopeName,
  };
}

/**
 * The span layers for fields the project does not have yet, under the token
 * layer their scope belongs to, as a planned import describes them:
 * `[{parentLayerId, layer}]`, each layer as `newFieldLayer` makes it.
 *
 * Deliberately NOT the setup executor, which rewrites the word layer's
 * orthographies and the project's document-metadata configuration wholesale:
 * against a project that was set up by a different importer, that would
 * throw away the setup that project already has.
 */
export function planNewFields(project, fields, { mint } = {}) {
  requireMint(mint, 'planNewFields');
  const textLayer = findBaselineTextLayer(project?.textLayers || []);
  const tokenLayers = textLayer?.tokenLayers || [];
  const parentFor = {
    Sentence: findSentenceTokenLayer(tokenLayers)?.id,
    Word: findWordTokenLayer(tokenLayers)?.id,
    Morpheme: findMorphemeTokenLayer(tokenLayers)?.id,
  };
  // A field's name proposes its Lexicon field among the project's
  // vocabularies' fields, and a sentence field's its role, as Settings
  // proposes them for a field it adds.
  const proposed = withSentenceRoles(
    withLexiconFields(fields, lexiconFieldChoices(project?.vocabs)),
  );
  return proposed.map((field) => {
    const parentLayerId = parentFor[field.scope];
    if (!parentLayerId) {
      throw new FormatError(
        message('This project has no {scope} layer to add a field to.', {
          scope: field.scope.toLowerCase(),
        }),
      );
    }
    return { parentLayerId, field, layer: newFieldLayer(field, project?.config, mint()) };
  });
}

/**
 * The orthographies an import would have to add to the project. An orthography
 * is not a layer but a name on the word layer's configuration, and the engine
 * writes its values into token metadata under that name either way: a project
 * that does not list it holds the values without showing them anywhere.
 */
export function missingOrthographies(project, names) {
  const textLayer = findBaselineTextLayer(project?.textLayers || []);
  const wordLayer = findWordTokenLayer(textLayer?.tokenLayers || []);
  const have = new Set((readOrthographies(wordLayer?.config) || []).map((o) => o?.name));
  return [...new Set(names || [])].filter((n) => n && !have.has(n));
}

/**
 * The orthographies to append to the word layer, keeping the ones already
 * there, as a planned import's config cell: `{layerId, value, expected}`,
 * `expected` the list as read, or null when none is missing.
 */
export function planOrthographies(project, names) {
  const missing = missingOrthographies(project, names);
  if (!missing.length) return null;
  const textLayer = findBaselineTextLayer(project?.textLayers || []);
  const wordLayer = findWordTokenLayer(textLayer?.tokenLayers || []);
  if (!wordLayer)
    throw new FormatError(message('This project has no word layer to add an orthography to.'));
  const current = readOrthographies(wordLayer.config);
  return {
    layerId: wordLayer.id,
    value: [...(current || []), ...missing.map((name) => ({ name }))],
    expected: current ?? null,
    missing,
  };
}

/** `project` with each of `added` (`planNewFields`) under its parent. */
export function withFields(project, added) {
  return {
    ...project,
    textLayers: (project.textLayers || []).map((tl) => ({
      ...tl,
      tokenLayers: (tl.tokenLayers || []).map((kl) => ({
        ...kl,
        spanLayers: [
          ...(kl.spanLayers || []),
          ...added.filter((a) => a.parentLayerId === kl.id).map((a) => a.layer),
        ],
      })),
    })),
  };
}

/**
 * The existing layers an addition writes under or on, named by id: the new
 * fields' parents with the fields, the word layer with its orthography list
 * when one is added, and the morpheme fields named in `ties` (a gloss or a
 * part of speech the project has, by name) with their Lexicon field set to
 * the key `ties` gives.
 */
export function additionLayers(project, added, orthographies, ties = new Map()) {
  const out = [];
  for (const tl of project.textLayers || []) {
    const tokenLayers = [];
    for (const kl of tl.tokenLayers || []) {
      const tied = (kl.spanLayers || [])
        .filter((sl) => readScope(sl.config) === 'Morpheme' && ties.has(sl.name))
        .map((sl) => ({
          id: sl.id,
          setConfig: [
            {
              namespace: IGT_NAMESPACE,
              key: LEXICON_FIELD_KEY,
              value: ties.get(sl.name),
              expected: readLexiconField(sl.config),
            },
          ],
        }));
      const spanLayers = [
        ...tied,
        ...added.filter((a) => a.parentLayerId === kl.id).map((a) => a.layer),
      ];
      const orth = orthographies?.layerId === kl.id ? orthographies : null;
      if (!spanLayers.length && !orth) continue;
      tokenLayers.push({
        id: kl.id,
        ...(orth
          ? {
              setConfig: [
                {
                  namespace: IGT_NAMESPACE,
                  key: 'orthographies',
                  value: orth.value,
                  expected: orth.expected,
                },
              ],
            }
          : {}),
        spanLayers,
      });
    }
    if (tokenLayers.length) out.push({ id: tl.id, tokenLayers });
  }
  return out;
}
