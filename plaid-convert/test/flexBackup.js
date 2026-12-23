// A small FLEx backup for the FLEx import's tests: `rts` (the objects a test
// is about, as fwdata XML) with one text of one sentence, `words` of
// `{form, forms, bundles, category}`, each bundle the inside of a WfiMorphBundle, and the
// plan the import makes of it.

import { parseFwdata } from '../src/igt/import/flex/fwdataParser.js';
import { buildFlexDocuments } from '../src/igt/import/flex/choices.js';
import { planFlexProject } from '../src/igt/import/flex/plan.js';

export const uni = (texts) =>
  Object.entries(texts)
    .map(([ws, text]) => `<AUni ws="${ws}">${text}</AUni>`)
    .join('');
export const str = (texts) =>
  Object.entries(texts)
    .map(([ws, text]) => `<AStr ws="${ws}"><Run ws="${ws}">${text}</Run></AStr>`)
    .join('');
export const ref = (guid, t = 'r') => `<objsur guid="${guid}" t="${t}" />`;
export const rt = (cls, guid, inside = '', owner = null) =>
  `<rt class="${cls}" guid="${guid}"${owner ? ` ownerguid="${owner}"` : ''}>${inside}</rt>`;

/** An entry of `senses` ({guid: inside}), with its lexeme form. */
export const entry = (guid, forms, senses, { type = null, inside = '' } = {}) =>
  [
    rt(
      'LexEntry',
      guid,
      `<LexemeForm>${ref(`${guid}-form`, 'o')}</LexemeForm>${inside}<Senses>${Object.keys(senses)
        .map((s) => ref(s, 'o'))
        .join('')}</Senses>`,
    ),
    rt(
      'MoStemAllomorph',
      `${guid}-form`,
      `<Form>${uni(forms)}</Form>${type ? `<MorphType>${ref(`type-${type}`)}</MorphType>` : ''}`,
      guid,
    ),
    ...(type ? [rt('MoMorphType', `type-${type}`, `<Name>${uni({ en: type })}</Name>`)] : []),
    ...Object.entries(senses).map(([s, i]) => rt('LexSense', s, i, guid)),
  ].join('\n');

/** The backup's fwdata XML. */
export function backupXml({
  rts = [],
  words = [],
  vernacular = 'qaa',
  analysis = 'en',
  customFields = '',
  text = '',
  segment = '',
  paragraph = words.map((w) => w.form).join(' '),
} = {}) {
  const made = words.flatMap(({ form, forms = {}, bundles = [], category = '' }, i) => [
    rt('WfiWordform', `w${i}`, `<Form>${uni({ qaa: form, ...forms })}</Form>`),
    rt(
      'WfiAnalysis',
      `a${i}`,
      `${category}<MorphBundles>${bundles.map((_, j) => ref(`b${i}-${j}`, 'o')).join('')}</MorphBundles>`,
      `w${i}`,
    ),
    ...bundles.map((inside, j) => rt('WfiMorphBundle', `b${i}-${j}`, inside, `a${i}`)),
  ]);
  return `<?xml version="1.0" encoding="utf-8"?>
<languageproject version="7000072">
<AdditionalFields>${customFields}</AdditionalFields>
${rt(
  'LangProject',
  'lp',
  `<CurVernWss><Uni>${vernacular}</Uni></CurVernWss><CurAnalysisWss><Uni>${analysis}</Uni></CurAnalysisWss>`,
)}
${rt('Text', 't1', `<Contents>${ref('st1', 'o')}</Contents><Name>${uni({ en: 'Story' })}</Name>${text}`)}
${rt('StText', 'st1', `<Paragraphs>${ref('p1', 'o')}</Paragraphs>`, 't1')}
${rt(
  'StTxtPara',
  'p1',
  `<Contents><Str><Run ws="qaa">${paragraph}</Run></Str></Contents><Segments>${ref('s1', 'o')}</Segments>`,
  'st1',
)}
${rt(
  'Segment',
  's1',
  `<Analyses>${words.map((_, i) => ref(`a${i}`)).join('')}</Analyses><BeginOffset val="0" />${segment}`,
  'p1',
)}
${rts.join('\n')}
${made.join('\n')}
</languageproject>`;
}

/** The backup as its reader answers it. */
export const backup = (options) => parseFwdata(backupXml(options));

/**
 * The plan of a read backup, with what tests ask of it: `morphemes` the
 * stored metadata of the morpheme tokens, `values(scope, field)` the values
 * of a field, `items` the lexicon's entries, `linked` the entry each link names.
 */
export function planned(ir, choices = {}) {
  let n = 0;
  const plan = planFlexProject(
    { format: 'fwbackup', ir, build: buildFlexDocuments('fwbackup', ir) },
    { projectName: 'P', lexicon: { name: 'L' }, ...choices },
    { mint: () => `i${(n += 1)}` },
  );
  const [doc] = plan.documents;
  const layers = plan.project.textLayers[0].tokenLayers;
  const rows = (id) => doc.textLayers[0].tokenLayers.find((l) => l.id === id)?.tokens ?? [];
  const items = plan.project.vocabs[0].items;
  return {
    plan,
    items,
    fields:
      plan.project.vocabs[0].config?.igt.fields ?? plan.project.vocabs[0].setConfig?.[0].value,
    document: doc,
    morphemes: rows(layers.find((l) => l.config.plaid?.role === 'morpheme').id).map(
      (t) => t.metadata,
    ),
    values: (scope, field) => {
      const layer = layers
        .flatMap((l) => l.spanLayers)
        .find((s) => s.name === field && s.config.igt.scope === scope);
      if (!layer) return null;
      return doc.textLayers[0].tokenLayers
        .flatMap((l) => l.spanLayers)
        .filter((s) => s.id === layer.id)
        .flatMap((s) => s.spans.map((x) => x.value));
    },
    linked: (doc.vocabLinks ?? []).map((l) => l.vocabItem),
  };
}
