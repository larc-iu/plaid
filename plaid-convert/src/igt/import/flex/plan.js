// The FLEx import (.fwbackup and .flextext) as a function: what a read of the
// files and the review's answers make in a new project, as an import plan
// (docs PLAN-SHAPE, import/projectPlan.js), with nothing written.
//
//   planFlexProject(source, choices, {mint})   a new project from the files
//
// `source` is what the screen read (`{format, ir, build}`: readFlexFiles and
// buildFlexDocuments, choices.js) and `choices` its answers. Every decision
// the old engine made against the server's answers (the layers setup made,
// the items it created, the senses already in a lexicon, the morpheme ids a
// link names) is made here over the planned project, the lexicon as read
// before the import, and ids minted by `mint`, so the same files and answers
// with the same id source give the same plan.

import { confirmedInferred, stampInferred } from '../../../client/provenance.js';
import { requireMint } from '../mint.js';
import { sameConfig } from '../../../ui/domain/configCells.js';
import { IGT_NAMESPACE, orthographyKey, readVocabFields } from '../../domain/igtConfig.js';
import { languagesToRecord } from '../projectLanguages.js';
import { resolveIgtTargets } from '../projectSetup.js';
import { planNewProject } from '../projectPlan.js';
import {
  FLEX_FORMATS,
  buildFlexDocuments,
  flexDefaults,
  flexSetupData,
  runConfig,
  selectedBuild,
} from './choices.js';
import {
  deriveImportConfig,
  documentMetadataOf,
  flexSource,
  senseMorphTypes,
  unapprovedStamp,
} from './config.js';
import { planFlexLexicon, seededVocabConfig } from './lexiconPlan.js';
import { readAffixMarkers } from '../../domain/affixMarkers.js';
import { PIECE_GAPS_KEY } from '../../../ui/domain/pieces.js';
import { pickEn, posName } from './fwdataParser.js';
import { FormatError, message } from '../../../messages.js';

/** The audit label and reference a FLEx import of `format` is filed under. */
export const flexOperation = (format) => ({
  label: FLEX_FORMATS[format].operation,
  kind: 'import',
  ref: `format:${format}`,
});

/**
 * The answers a plan is made from, with the screen's defaults (flexDefaults)
 * for any left out: `{projectName, baselineWs, texts, analysisWss, posWs,
 * lexiconFields, orthographyNames, variants, recordings, lexicon}`. `texts` are guids,
 * `recordings` what matchRecordings answers (null: none chosen), and
 * `lexicon` where a backup's lexicon goes: `{name}` for a new one, or
 * `{existing}` with the vocabulary as `vocabLayers.get(id, true)` reads it.
 * A .flextext has no lexicon. `baselineWs` is the main writing system, which
 * has no default for texts whose paragraphs are in several (mainWsChoices).
 */
export function flexAnswers(source, choices = {}) {
  const defaults = flexDefaults(source.ir, source.build);
  return {
    projectName: choices.projectName ?? '',
    texts: new Set(choices.texts ?? defaults.texts),
    analysisWss: [...(choices.analysisWss ?? defaults.analysisWss)],
    posWs: choices.posWs !== undefined ? choices.posWs : defaults.posWs,
    lexiconFields: [...(choices.lexiconFields ?? defaults.lexiconFields)],
    orthographyNames: choices.orthographyNames ?? defaults.orthographyNames,
    variants: choices.variants ?? defaults.variants,
    recordings: choices.recordings ?? null,
    lexicon: source.format === 'flextext' ? null : (choices.lexicon ?? null),
  };
}

// The source with its documents built in the main writing system the choices
// name, where it was read in another or in none.
function inMainWs(source, baselineWs) {
  if (baselineWs != null && baselineWs !== source.build.baselineWs) {
    const build = buildFlexDocuments(source.format, source.ir, baselineWs);
    return { ...source, ir: build.ir, build };
  }
  if (source.build.baselineWs !== null) return source;
  throw new FormatError(
    message('Paragraphs are in {wss}. Choose the main writing system.', {
      wss: flexDefaults(source.ir, source.build)
        .mainWss.map(({ ws }) => ws)
        .join(', '),
    }),
  );
}

/**
 * The build narrowed to the chosen texts with their recordings, and the
 * config the import runs with (deriveImportConfig with the orthographies'
 * names and the variants answer), as the review screen shows them.
 */
export function flexRunConfig(source, answers) {
  const recordings = answers.recordings ?? { byFile: new Map() };
  const build = selectedBuild(source.build, answers.texts, recordings);
  const live = deriveImportConfig(source.ir, build, {
    analysisWss: answers.analysisWss,
    posWs: answers.posWs,
    lexiconFields: answers.lexiconFields,
    lexiconGlossWs: readVocabFields(answers.lexicon?.existing?.config)?.gloss?.lang,
  });
  return { build, config: runConfig(live, answers.orthographyNames, answers.variants) };
}

/**
 * A new project from a FLEx read: the project setup makes for the derived
 * fields, its lexicon (a new vocabulary, or items added to an existing one
 * the project borrows), and every chosen text, as an import plan with
 * `media` (each text's chosen recording), `warnings` (`{text, document}`),
 * `results` (`{imported, entriesAdded}`) and `rulesAfter`. `sentenceLinks`
 * is planNewProject's.
 */
export function planFlexProject(given, choices = {}, { mint, sentenceLinks } = {}) {
  requireMint(mint, 'planFlexProject');
  const source = inMainWs(given, choices.baselineWs);
  const answers = flexAnswers(source, choices);
  const { build, config } = flexRunConfig(source, answers);
  const { ir } = source;
  const lexiconChoice = answers.lexicon;
  if (source.format !== 'flextext' && !lexiconChoice) {
    throw new Error('A backup import needs a lexicon to write into.');
  }

  const project = planNewProject(flexSetupData({ projectName: answers.projectName, config }), {
    mint,
    sentenceLinks,
  });
  const languages = languagesToRecord(project.config, {
    object: config.baselineWs,
    meta: config.primaryAnalysisWs,
  });
  if (languages) project.config[IGT_NAMESPACE].languages = languages;

  const results = { imported: 0, entriesAdded: {} };
  let itemOf = () => undefined;
  if (lexiconChoice) {
    const existing = lexiconChoice.existing ?? null;
    const vocabId = existing ? existing.id : mint();
    const lexicon = planFlexLexicon(ir.lexicon, {
      existing,
      baselineWs: config.baselineWs,
      primaryAnalysisWs: config.primaryAnalysisWs,
      posWs: config.posWs,
      customFieldWs: config.customFieldWs ?? {},
      leftOutWss: flexDefaults(ir, source.build).analysisWss.filter(
        (ws) => !answers.analysisWss.includes(ws),
      ),
      lexiconFields: config.lexiconFields ?? [],
      variants: config.variants === true,
      mint,
    });
    // The entry a morpheme names: by its sense, or, where FLEx names no
    // sense, by the entry its allomorph is of.
    itemOf = ({ senseGuid, entryGuid }) =>
      lexicon.senseToItem.get(senseGuid) ?? lexicon.entryToItem.get(entryGuid);
    if (existing) {
      // Planned from the lexicon as read: one changed since refuses the
      // import, as an addition to a project does, rather than merging.
      const vocab = {
        id: vocabId,
        link: true,
        ...(existing.timeModified ? { expected: { timeModified: existing.timeModified } } : {}),
      };
      if (!sameConfig(lexicon.fieldsBefore, lexicon.fields)) {
        vocab.setConfig = [
          {
            namespace: IGT_NAMESPACE,
            key: 'fields',
            value: lexicon.fields,
            expected: lexicon.fieldsBefore ?? null,
          },
        ];
      }
      vocab.items = lexicon.items;
      project.vocabs = [vocab];
      if (lexicon.items.length) results.entriesAdded[vocabId] = lexicon.items.length;
    } else {
      const { tagsets } = seededVocabConfig();
      project.vocabs = [
        {
          id: vocabId,
          name: lexiconChoice.name,
          config: { [IGT_NAMESPACE]: { tagsets, fields: lexicon.fields } },
          items: lexicon.items,
        },
      ];
    }
  }

  const targets = resolveIgtTargets(project, config.fields);
  // A field's spans go by the config row it came from, since two rows can
  // name one field at two scopes.
  const fieldLayers = new Map(
    config.fields.map((f) => [f, targets.spanLayerByScopeName.get(`${f.scope}:${f.name}`)]),
  );
  const orthographyNames = Object.fromEntries(
    (config.orthographies ?? []).map((o) => [o.ws ?? o.name, o.name]),
  );
  const vocabId = project.vocabs?.[0]?.id ?? null;
  const out = {
    project,
    documents: [],
    media: [],
    warnings: [],
    results,
    rulesAfter: { igt: { repair: true } },
  };
  const ctx = {
    config,
    targets,
    fieldLayers,
    orthographyNames,
    itemOf,
    senseTypes: senseMorphTypes(ir.lexicon),
    vocabId,
    mint,
  };
  for (const doc of build.documents) {
    const document = planFlexDocument(doc, ctx);
    out.documents.push(document);
    if (doc.mediaFile)
      out.media.push({ documentId: document.id, name: doc.name, file: doc.mediaFile });
    results.imported += 1;
  }
  // The entries of a lexicon being added to that the links name, for a
  // reader of the plan with no server (PLAN-SHAPE's `knownItems`).
  const existing = lexiconChoice?.existing;
  if (existing) {
    const named = new Set(
      out.documents.flatMap((d) => (d.vocabLinks || []).map((l) => l.vocabItem)),
    );
    const known = (existing.items || []).filter((it) => named.has(it.id));
    if (known.length) {
      out.knownItems = known.map((it) => ({
        id: it.id,
        form: it.form,
        vocab: existing.id,
        ...(it.metadata ? { metadata: it.metadata } : {}),
      }));
    }
  }
  return out;
}

const withMetadata = (row, metadata) =>
  metadata && Object.keys(metadata).length ? { ...row, metadata } : row;

/**
 * One built FLEx document as a planned document, with its ids minted in the
 * order the engine minted them: the document, its text, its sentences, words
 * and morphemes, its spans a layer at a time (each layer first met on a
 * sentence, then a word, then a morpheme), its links, its alignment tokens.
 *
 * - a text FLEx left unsegmented still partitions: one sentence over the
 *   whole body,
 * - a word FLEx never analyzed has no morpheme row,
 * - a word's orthographies ride in its metadata, every other value is a span,
 *   stamped as machine work where only FLEx's parser approved the analysis,
 * - a morpheme carries its form, and its morph type unless it links to an
 *   entry that has one,
 * - a morpheme whose sense or entry is in the lexicon links to that item,
 *   confirmed where a person approved the analysis.
 *
 * The project a plan makes always has an alignment layer, so a text's
 * sentence times always have somewhere to go (the engine, which wrote into
 * whatever setup had made, warned when they had none).
 */
function planFlexDocument(doc, ctx) {
  const { config, targets, fieldLayers, orthographyNames, itemOf, senseTypes, vocabId, mint } = ctx;
  const documentId = mint();
  const document = {
    id: documentId,
    name: doc.name,
    metadata: documentMetadataOf(doc),
    freeName: true,
  };
  if (!doc.body?.length) return document;

  const textId = mint();
  const layer = (id) => ({ id, tokens: [], spanLayers: [] });
  const sentenceLayer = layer(targets.sentenceLayerId);
  const sentences = doc.sentences.length
    ? doc.sentences
    : [{ begin: 0, end: [...doc.body].length }];
  sentenceLayer.tokens = sentences.map((s) => ({ id: mint(), begin: s.begin, end: s.end }));

  const wordLayer = layer(targets.wordLayerId);
  wordLayer.tokens = doc.words.map((w) =>
    withMetadata(
      { id: mint(), begin: w.begin, end: w.end },
      Object.fromEntries(
        Object.entries(orthographyNames)
          .filter(([ws]) => w.forms?.[ws] != null)
          .map(([ws, name]) => [orthographyKey(name), w.forms[ws]]),
      ),
    ),
  );

  const morphemeLayer = layer(targets.morphemeLayerId);
  // A word FLEx never analyzed gets NO morpheme row: its morpheme is the
  // word, which derive synthesizes without storing it.
  const morphemes = doc.words.flatMap((w, wi) =>
    (w.morphemes || []).map((m, mi) => ({ w, wi, m, mi })),
  );
  morphemeLayer.tokens = morphemes.map(({ w, m, mi }) => {
    const metadata = { ...unapprovedStamp(w) };
    // Stored without affix or clitic markers, as an entry's form is. A marker
    // gives the type where FLEx names none.
    const { form, morphType } = readAffixMarkers(
      m.morphType,
      m.forms?.[config.baselineWs] ?? pickEn(m.forms),
    );
    if (form != null) metadata.form = form;
    if (m.pieceGaps) metadata[PIECE_GAPS_KEY] = m.pieceGaps;
    // A morpheme linked to a typed entry goes by the entry's type and
    // stores none. The interlinear's own type is kept for a morpheme whose
    // entry has none, and for one linked to no entry.
    const entryType = itemOf(m)
      ? (senseTypes?.get(m.senseGuid) ?? senseTypes?.get(m.entryGuid))
      : null;
    const type = m.morphType ?? morphType;
    if (!entryType && type != null) metadata.morphType = type;
    return withMetadata({ id: mint(), begin: w.begin, end: w.end, precedence: mi + 1 }, metadata);
  });
  const morphemeIdOf = new Map();
  morphemes.forEach(({ wi, mi }, i) => morphemeIdOf.set(`${wi}:${mi}`, morphemeLayer.tokens[i].id));

  // The spans, by layer, in the order the engine sent them.
  const fieldsBy = (kind) => config.fields.filter((f) => f.kind === kind);
  const span = (f, value, word = null) =>
    value == null ? [] : [{ layerId: fieldLayers.get(f), value, metadata: unapprovedStamp(word) }];
  const spansOf = (prefix, unit, word) => [
    ...fieldsBy(`${prefix}Gloss`).flatMap((f) => span(f, unit.gloss?.[f.ws], word)),
    ...fieldsBy(`${prefix}Pos`).flatMap((f) => span(f, posName(unit.pos, f.ws), word)),
  ];
  const byLayer = new Map();
  const add = (owner, tokenId, spans) => {
    for (const { layerId, value, metadata } of spans) {
      if (!layerId || !tokenId) continue;
      if (!byLayer.has(layerId)) byLayer.set(layerId, { owner, rows: [] });
      byLayer.get(layerId).rows.push(withMetadata({ tokens: [tokenId], value }, metadata));
    }
  };
  doc.sentences.forEach((s, si) =>
    add(sentenceLayer, sentenceLayer.tokens[si]?.id, [
      ...fieldsBy('freeTranslation').flatMap((f) => span(f, s.freeTranslation?.[f.ws])),
      ...fieldsBy('literalTranslation').flatMap((f) => span(f, s.literalTranslation?.[f.ws])),
      ...fieldsBy('note').flatMap((f) => {
        const notes = s.notes.map((n) => n[f.ws]).filter(Boolean);
        return notes.length ? span(f, notes.join('\n')) : [];
      }),
    ]),
  );
  doc.words.forEach((w, wi) => add(wordLayer, wordLayer.tokens[wi].id, spansOf('word', w, w)));
  morphemes.forEach(({ w, m }, i) =>
    add(morphemeLayer, morphemeLayer.tokens[i].id, spansOf('morph', m, w)),
  );
  for (const [spanLayerId, { owner, rows }] of byLayer) {
    owner.spanLayers.push({ id: spanLayerId, spans: rows.map((r) => ({ id: mint(), ...r })) });
  }

  // Vocab links morpheme → lexicon item. FLEx's human-approved analyses
  // import as confirmed. Analyses only its morphological parser guessed
  // (never confirmed by the user) keep the unconfirmed-inferred shape, so
  // they render in the needs-review style and confirm-on-touch applies.
  const vocabLinks = [];
  if (vocabId) {
    doc.words.forEach((w, wi) =>
      (w.morphemes || []).forEach((m, mi) => {
        const itemId = itemOf(m);
        const tokenId = morphemeIdOf.get(`${wi}:${mi}`);
        if (!itemId || !tokenId) return;
        vocabLinks.push({
          id: mint(),
          vocabItem: itemId,
          tokens: [tokenId],
          metadata:
            w.approved === true
              ? // OUR linker made this link, from the sense FLEx names, and
                // FLEx's own human approval is what confirms it.
                confirmedInferred('flex-import')
              : stampInferred(flexSource(w)),
        });
      }),
    );
  }

  // Where each sentence sits in its recording, for a text FLEx kept times
  // for: one token per timed sentence.
  const alignmentLayer = layer(targets.alignmentLayerId);
  alignmentLayer.tokens = (doc.alignments || []).map((a) => ({
    id: mint(),
    begin: a.begin,
    end: a.end,
    metadata: {
      timeBegin: a.timeBegin,
      timeEnd: a.timeEnd,
      ...(a.speaker ? { speaker: a.speaker } : {}),
    },
  }));

  document.textLayers = [
    {
      id: targets.textLayerId,
      text: {
        id: textId,
        body: doc.body,
        ...(doc.tokenEdges?.length ? { tokenEdges: doc.tokenEdges } : {}),
      },
      tokenLayers: [sentenceLayer, wordLayer, morphemeLayer, alignmentLayer].filter(
        (l) => l.id && (l.tokens.length || l.spanLayers.length),
      ),
    },
  ];
  if (vocabLinks.length) document.vocabLinks = vocabLinks;
  return document;
}
