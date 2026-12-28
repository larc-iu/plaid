import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyMetadataOps } from '@larc-iu/plaid-client';
import { IgtDocument } from '../../domain/IgtDocument.js';
import {
  buildProjectFile,
  serializeVocabularyNative,
  serializeDocumentNative,
} from '../../export/nativeJson.js';
import {
  makeNativeRaw,
  makeNativeProject,
  makeOtherAppRaw,
  makeOtherAppProject,
} from '../../export/testFixtures.js';
import { REFERENCE_KINDS } from './references.js';
import { checkPlan } from '../planShape.js';
import { deriveSetupData, planNativeProject, planVocabRelink } from './plan.js';
import { DEFAULT_LINK_LABELS, linkLayerIds } from '../../domain/sentenceLinks.js';
import { __test as i18nTest, tm } from '@ui/lib/i18n.js';
import fr from '../../locales/fr.js';
import { english } from '../../../../plaid-convert/test/english.js';

const VOCAB = {
  id: 'vocab1',
  name: 'Lex',
  config: { igt: { fields: { gloss: { inline: true } } } },
  items: [
    { id: 'item1', form: 'perro', metadata: { gloss: 'dog' } },
    { id: 'item2', form: 'perro', metadata: { gloss: 'dog2' } },
    { id: 'item3', form: 'np', metadata: {} },
  ],
};

function buildArchive() {
  const project = makeNativeProject();
  const igtDoc = new IgtDocument({ raw: makeNativeRaw(), project, vocabularies: {} });
  const docData = serializeDocumentNative(igtDoc, { mediaFile: 'media/Doc One.wav' });
  return {
    manifest: buildProjectFile({
      project,
      documents: [
        {
          id: 'doc1',
          name: 'Doc One',
          file: 'documents/Doc One.json',
          mediaFile: 'media/Doc One.wav',
        },
      ],
      vocabularies: [{ id: 'vocab1', name: 'Lex', file: 'vocabularies/Lex.json' }],
      exportedAt: '2026-06-12T00:00:00.000Z',
    }),
    vocabularies: [
      {
        id: 'vocab1',
        name: 'Lex',
        file: 'vocabularies/Lex.json',
        data: serializeVocabularyNative(VOCAB),
      },
    ],
    documents: [
      {
        id: 'doc1',
        name: 'Doc One',
        file: 'documents/Doc One.json',
        mediaFile: 'media/Doc One.wav',
        data: serializeDocumentNative(igtDoc, { mediaFile: 'media/Doc One.wav' }),
        mediaBytes: new Uint8Array([1, 2, 3]),
      },
    ],
    docData,
  };
}

const applied = (meta, archiveId, ops) =>
  applyMetadataOps({ ...meta, nativeImportId: archiveId }, ops);

// A metadata op setting, or deleting, one top-level key.
const set = (key, value) => ({ op: 'set', path: [key], value });
const del = (key) => ({ op: 'delete', path: [key] });

const CORE_REFERENCE_KINDS_JSON = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../plaid-core/src/test/plaid/sql/metadata_reference_kinds.json',
);
const CORE_KIND_NAMES = {
  document: 'document',
  texts: 'text',
  tokens: 'token',
  spans: 'span',
  relations: 'relation',
  'vocab-links': 'link',
};
function coreReferenceKinds() {
  return JSON.parse(readFileSync(CORE_REFERENCE_KINDS_JSON, 'utf8')).kinds;
}

describe('deriveSetupData', () => {
  // Ruling 11.5: the archive of a project that linked a vocabulary of another
  // project brings it back as a vocabulary of the new project, made by setup
  // like every other one, never linked to what the exported id named.
  it('makes every archived vocabulary in the new project, a borrowed one included', () => {
    const manifest = {
      schema: { fields: {} },
      vocabularies: [
        { id: 'v-own', name: 'Lexicon' },
        { id: 'v-borrowed', name: 'Shared roots' },
      ],
    };
    const rows = deriveSetupData(manifest, 'x').vocabulary.vocabularies;
    expect(rows.map((r) => [r.id, r.name, r.enabled, r.isCustom])).toEqual([
      ['new-v-own', 'Lexicon', true, true],
      ['new-v-borrowed', 'Shared roots', true, true],
    ]);
  });

  it("proposes an old archive's language-suffixed glosses their Lexicon field from its lexicon (HUNT-recent 10)", () => {
    const manifest = {
      schema: {
        fields: {
          morpheme: [
            { name: 'Gloss (en)', lang: 'en' },
            { name: 'Gloss (ru)', lang: 'ru' },
          ],
        },
      },
    };
    const vocabularies = [
      {
        data: {
          fields: [
            { name: 'gloss', inline: true, lang: 'en', role: 'gloss' },
            { name: 'gloss (ru)', inline: false, lang: 'ru', role: 'gloss' },
          ],
        },
      },
    ];
    const lexiconFields = (setup) =>
      setup.fields.fields.map((f) => [f.name, f.lexiconField ?? null]);
    expect(lexiconFields(deriveSetupData(manifest, 'x', vocabularies))).toEqual([
      ['Gloss (en)', 'gloss'],
      ['Gloss (ru)', 'gloss (ru)'],
    ]);
  });

  it('maps the archive schema onto the setup wizard input', () => {
    const { manifest } = buildArchive();
    // An archive made before fields recorded a Lexicon field or a role.
    for (const rows of Object.values(manifest.schema.fields)) {
      for (const row of rows) {
        delete row.lexiconField;
        delete row.sentenceRole;
      }
    }
    const setup = deriveSetupData(manifest, 'Reimported');
    expect(setup.basicInfo).toEqual({ projectName: 'Reimported' });
    expect(setup.orthographies.orthographies).toEqual([
      { name: 'Baseline', isBaseline: true },
      { name: 'Translit' },
    ]);
    expect(setup.fields.fields).toEqual(
      expect.arrayContaining([
        { name: 'Translation', scope: 'Sentence', lang: null, lexiconField: null, isCustom: true },
        // A field record without the key (an archive made before it existed)
        // is given the one its name proposes, as the import makes the field.
        { name: 'POS', scope: 'Word', lang: null, lexiconField: 'pos', isCustom: true },
        { name: 'Phrase', scope: 'Word', lang: null, lexiconField: null, isCustom: true },
        { name: 'Gloss', scope: 'Morpheme', lang: null, lexiconField: 'gloss', isCustom: true },
      ]),
    );
    // A field's recorded language comes back with it, for setup to stamp.
    const labelled = {
      ...manifest,
      schema: {
        ...manifest.schema,
        fields: {
          ...manifest.schema.fields,
          sentence: [
            { name: 'Translation', lang: 'pmy', sentenceRole: null },
            { name: 'Libre', sentenceRole: 'translation' },
          ],
          morpheme: [
            { name: 'Glosa', lexiconField: 'gloss' },
            { name: 'Gloss', lexiconField: null },
          ],
        },
      },
    };
    expect(deriveSetupData(labelled, 'x').fields.fields).toContainEqual({
      name: 'Translation',
      scope: 'Sentence',
      lang: 'pmy',
      lexiconField: null,
      sentenceRole: null,
      isCustom: true,
    });
    // And a sentence field's role, a recorded none staying none.
    expect(deriveSetupData(labelled, 'x').fields.fields).toContainEqual({
      name: 'Libre',
      scope: 'Sentence',
      lang: null,
      lexiconField: null,
      sentenceRole: 'translation',
      isCustom: true,
    });
    // And so does its Lexicon field.
    expect(deriveSetupData(labelled, 'x').fields.fields).toContainEqual({
      name: 'Glosa',
      scope: 'Morpheme',
      lang: null,
      lexiconField: 'gloss',
      isCustom: true,
    });
    // A recorded none stays none, whatever the name.
    expect(deriveSetupData(labelled, 'x').fields.fields).toContainEqual({
      name: 'Gloss',
      scope: 'Morpheme',
      lang: null,
      lexiconField: null,
      isCustom: true,
    });
    expect(setup.fields.ignoredTokens).toBeUndefined(); // archive has null
    expect(setup.vocabulary.vocabularies).toEqual([
      { id: 'new-vocab1', name: 'Lex', enabled: true, isCustom: true },
    ]);
    expect(setup.documentMetadata.enabledFields).toEqual([
      { name: 'Source', enabled: true, isCustom: true },
    ]);
  });

  it('sets up only the shared layers a project igt never set up had (R37)', () => {
    const base = buildArchive().manifest;
    const other = {
      ...base,
      project: { ...base.project, igt: false },
      layers: { ...base.layers, morpheme: null, timeAlignment: null },
    };
    const data = deriveSetupData(other, 'x');
    expect(data.substrateOnly).toEqual({ roles: ['sentence', 'word'] });
    expect(data.fields).toBeUndefined();
    expect(data.documentMetadata).toBeUndefined();
    // An archive that says nothing is igt's.
    expect(deriveSetupData(base, 'x').substrateOnly).toBeUndefined();
  });

  it('hands setup no ignored-tokens rule, which the engine writes as stored', () => {
    const base = buildArchive().manifest;
    const withBl = {
      ...base,
      schema: { ...base.schema, ignoredTokens: { type: 'blacklist', blacklist: ['.'] } },
    };
    expect(deriveSetupData(withBl, 'x').fields.ignoredTokens).toBeUndefined();
  });

  it('hands setup no link layers for null, the archive’s labels, or nothing for an archive from before', () => {
    const base = buildArchive().manifest;
    const withLinks = (sentenceLinks) => ({ ...base, schema: { ...base.schema, sentenceLinks } });
    expect(deriveSetupData(withLinks(null), 'x').sentenceLinks).toBe(false);
    expect(deriveSetupData(withLinks({ labels: ['a'] }), 'x').sentenceLinks).toEqual({
      labels: ['a'],
    });
    const { sentenceLinks: _gone, ...before } = base.schema;
    expect('sentenceLinks' in deriveSetupData({ ...base, schema: before }, 'x')).toBe(false);
  });
});

describe('planVocabRelink: a dictionary survives the round trip', () => {
  const vocabData = {
    name: 'Lex',
    fields: [
      { name: 'gloss', inline: true },
      { name: 'variantOf', inline: false, type: 'item' },
      { name: 'seeAlso', inline: false, type: 'item', many: true },
    ],
    items: [
      { id: 'old-head', form: 'kat', metadata: { gloss: 'cat' } },
      {
        id: 'old-sense',
        form: 'kat',
        metadata: { gloss: 'lion', parent: 'old-head', senseOrder: 1 },
      },
      {
        id: 'old-run',
        form: 'run',
        metadata: {
          gloss: 'run',
          variantOf: 'old-head',
          seeAlso: ['old-sense', 'gone'],
          examples: [
            { document: 'old-doc', token: 'old-tok' },
            { document: 'old-doc', token: 'lost-tok' },
            { text: 'imported text', translation: 'stays' },
          ],
        },
      },
      { id: 'old-orphan', form: 'x', metadata: { parent: 'gone' } },
    ],
  };
  const itemIdMap = new Map([
    ['old-head', 'new-head'],
    ['old-sense', 'new-sense'],
    ['old-run', 'new-run'],
    ['old-orphan', 'new-orphan'],
  ]);
  const docMaps = new Map([
    ['old-doc', { docId: 'new-doc', tokenIdMap: new Map([['old-tok', 'new-tok']]) }],
  ]);

  it('maps parents, Entry fields and example references onto the new ids', () => {
    const { patches, dropped } = planVocabRelink(vocabData, itemIdMap, docMaps);
    const byId = Object.fromEntries(patches.map((p) => [p.id, p.metadata]));
    const meta = Object.fromEntries(vocabData.items.map((it) => [it.id, it.metadata]));
    // The patch names what the relink CHANGED and nothing else.
    expect(byId['new-sense']).toEqual([set('parent', 'new-head')]);
    expect(byId['new-run']).toEqual([
      set('variantOf', 'new-head'),
      set('seeAlso', ['new-sense']),
      set('examples', [
        { document: 'new-doc', token: 'new-tok' },
        { text: 'imported text', translation: 'stays' },
      ]),
    ]);
    // A parent that did not survive is DELETED, which makes the item a
    // headword. Absent, it would have stayed dangling.
    expect(byId['new-orphan']).toEqual([del('parent')]);
    expect(byId['new-head']).toBeUndefined(); // nothing to relink
    expect(english(dropped)).toEqual(['run: seeAlso', 'run: example', 'x: parent']);
    // And where each one ends up, which is where the whole-map write left it.
    expect(applied(meta['old-sense'], 'old-sense', byId['new-sense'])).toEqual({
      gloss: 'lion',
      parent: 'new-head',
      senseOrder: 1,
      nativeImportId: 'old-sense',
    });
    expect(applied(meta['old-run'], 'old-run', byId['new-run'])).toEqual({
      gloss: 'run',
      variantOf: 'new-head',
      seeAlso: ['new-sense'],
      examples: [
        { document: 'new-doc', token: 'new-tok' },
        { text: 'imported text', translation: 'stays' },
      ],
      nativeImportId: 'old-run',
    });
    expect(applied(meta['old-orphan'], 'old-orphan', byId['new-orphan'])).toEqual({
      nativeImportId: 'old-orphan',
    });
  });

  it('never writes back the stale stamp an older archive carries', () => {
    // An archive exported from a project that was itself imported carries
    // somebody else's stamp. The create already overwrote it with this run's,
    // so the relink must not put the stale one back. A patch cannot,
    // because both sides of its diff carry this run's.
    const stale = {
      ...vocabData,
      items: [
        { id: 'old-head', form: 'lion', metadata: { gloss: 'lion' } },
        {
          id: 'old-sense',
          form: 'lion',
          metadata: { parent: 'old-head', senseOrder: 1, nativeImportId: 'from-an-older-archive' },
        },
      ],
    };
    const { patches } = planVocabRelink(stale, itemIdMap, docMaps);
    expect(patches).toEqual([{ id: 'new-sense', metadata: [set('parent', 'new-head')] }]);
    // Which leaves the item stamped with its source id, as provenance.
    expect(applied(stale.items[1].metadata, 'old-sense', patches[0].metadata).nativeImportId).toBe(
      'old-sense',
    );
  });
});

describe('the kinds of row a reference in metadata can name', () => {
  it('is the list core rewrites on a copy, in this import s own words', () => {
    const core = coreReferenceKinds();
    expect(core.length).toBeGreaterThan(0);
    expect(core.filter((k) => !(k in CORE_KIND_NAMES))).toEqual([]);
    expect(REFERENCE_KINDS).toEqual(core.map((k) => CORE_KIND_NAMES[k]));
  });
});

describe('planVocabRelink, references in metadata', () => {
  it('maps any value naming an entry or a document, but never its own stamp', () => {
    const vocabData = {
      name: 'Lex',
      fields: [{ name: 'gloss', inline: true }],
      items: [
        { id: 'old-a', form: 'a', metadata: {} },
        {
          id: 'old-b',
          form: 'b',
          metadata: {
            cognate: 'old-a',
            source: { document: 'old-doc' },
            note: 'old-a is related',
            nativeImportId: 'old-a',
          },
        },
      ],
    };
    const itemIdMap = new Map([
      ['old-a', 'new-a'],
      ['old-b', 'new-b'],
    ]);
    const { patches } = planVocabRelink(
      vocabData,
      itemIdMap,
      new Map(),
      new Map([['old-doc', 'new-doc']]),
    );
    // The stamp is not rewritten, and not even named: the create wrote it.
    // `note` merely CONTAINS an archive id, so it is not a reference and is
    // absent from the patch too.
    expect(patches).toEqual([
      {
        id: 'new-b',
        metadata: [set('cognate', 'new-a'), set('source', { document: 'new-doc' })],
      },
    ]);
    expect(applied(vocabData.items[1].metadata, 'old-b', patches[0].metadata)).toEqual({
      cognate: 'new-a',
      source: { document: 'new-doc' },
      note: 'old-a is related',
      nativeImportId: 'old-b',
    });
  });
});

// ---- the plan of an archive -------------------------------------------------

// Ids minted in order, so the tests can say which was made first.
const counter = () => {
  let n = 0;
  return () => `01900000-0000-7000-8000-${String((n += 1)).padStart(12, '0')}`;
};
const plan = (archive, opts = {}) =>
  planNativeProject(archive, { projectName: 'Copy', mint: counter(), ...opts });
const docTokens = (doc) =>
  doc.textLayers.flatMap((tl) => (tl.tokenLayers || []).flatMap((l) => l.tokens || []));
const docSpans = (doc) =>
  doc.textLayers.flatMap((tl) =>
    (tl.tokenLayers || []).flatMap((l) => (l.spanLayers || []).flatMap((sl) => sl.spans || [])),
  );

describe('planNativeProject', () => {
  it('is a well-formed plan of the whole archive', () => {
    const p = plan(buildArchive());
    expect(checkPlan(p)).toEqual([]);
    expect(p.project.name).toBe('Copy');
    expect(p.documents.map((d) => d.name)).toEqual(['Doc One']);
    expect(p.results).toEqual({ imported: 1 });
    expect(p.rulesAfter).toEqual({ igt: { repair: false } });
  });

  it('marks a document a copy hands a source for as made from that file, under its new id', () => {
    const archive = buildArchive();
    archive.documents[0].importSource = 'story.eaf';
    const [doc] = plan(archive).documents;
    expect(doc.metadata.importSource).toBe(`${doc.id}:story.eaf`);
    expect(plan(buildArchive()).documents[0].metadata?.importSource).toBeUndefined();
  });

  it('makes the entries in array order, each stamped with its archive id', () => {
    const p = plan(buildArchive());
    const lex = p.project.vocabs.find((v) => v.name === 'Lex');
    expect(lex.items.map((it) => [it.form, it.metadata.nativeImportId])).toEqual([
      ['perro', 'item1'],
      ['perro', 'item2'],
      ['np', 'item3'],
    ]);
    expect(lex.config.igt.fields).toEqual({ gloss: { inline: true } });
  });

  // REV-PKGMSG S1: the references a relink dropped are listed by what they
  // say, in the interface's language, never as [object Object].
  it('lists the references it dropped, in English and in French', async () => {
    const archive = buildArchive();
    archive.vocabularies[0].data.items.push(
      { id: 'item8', form: 'gato', metadata: { parent: 'gone' } },
      { id: 'item9', form: 'loro', metadata: { parent: 'gone' } },
    );
    const said = () =>
      plan(archive)
        .warnings.map((w) => tm(w.text))
        .filter((w) => w.includes('gato'));
    try {
      expect(said()).toEqual([
        '"Lex": 2 references pointed at something not in the archive and were dropped (gato: parent; loro: parent)',
      ]);
      await i18nTest.switchLanguage('fr', fr);
      expect(said()).toEqual([
        '«\u00a0Lex\u00a0»\u00a0: 2 références pointaient vers des éléments absents de l’archive et ont été retirées (gato\u00a0: parent; loro\u00a0: parent)',
      ]);
    } finally {
      await i18nTest.switchLanguage('en');
    }
  });

  it('links name the entries the plan makes, and come after every annotation in id order', () => {
    const p = plan(buildArchive());
    const items = new Set(p.project.vocabs.flatMap((v) => v.items || []).map((it) => it.id));
    const [doc] = p.documents;
    expect(doc.vocabLinks?.length).toBeGreaterThan(0);
    for (const l of doc.vocabLinks) expect(items.has(l.vocabItem)).toBe(true);
    const lastSpan = docSpans(doc)
      .map((s) => s.id)
      .sort()
      .at(-1);
    expect(doc.vocabLinks.every((l) => l.id > lastSpan)).toBe(true);
  });

  it('gives each field no rule while the documents go in, and names IGT’s for after', () => {
    const p = plan(buildArchive());
    const fields = p.project.textLayers[0].tokenLayers.flatMap((tl) => tl.spanLayers || []);
    expect(fields.length).toBeGreaterThan(0);
    for (const f of fields) expect(f.constraints?.igt ?? []).toEqual([]);
    expect(p.rulesAfter.igt).toEqual({ repair: false });
  });

  it('sends each recording to be made playable, read from the archive', () => {
    const p = plan(buildArchive());
    expect(p.media).toHaveLength(1);
    expect(p.media[0]).toMatchObject({
      documentId: p.documents[0].id,
      name: 'Doc One',
      prepare: true,
    });
    expect(p.media[0].file.name).toBe('Doc One.wav');
  });

  it('sends a recording under the name it was stored by, unless that name hides its kind', () => {
    const sent = (mediaName) => {
      const archive = buildArchive();
      archive.documents[0].mediaName = mediaName;
      const [m] = plan(archive).media;
      return [m.file.name, m.storedName];
    };
    expect(sent('Interview 1.WAV')).toEqual(['Interview 1.WAV', 'Interview 1.WAV']);
    // Without its ending the server could not tell every kind of recording.
    expect(sent('Interview')).toEqual(['Doc One.wav', 'Interview']);
    expect(sent('../../x.wav')).toEqual(['x.wav', 'x.wav']);
    expect(sent(' ')).toEqual(['Doc One.wav', undefined]);
  });

  describe("the project's files", () => {
    const file = (id, name, extra = {}) => ({
      id,
      name,
      type: 'text/plain',
      file: `files/${id}.txt`,
      bytes: new Uint8Array([1]),
      ...extra,
    });

    it('go up under new ids in the order of the archive, two of one name both kept', () => {
      const p = plan({ ...buildArchive(), files: [file('f1', 'a.txt'), file('f2', 'a.txt')] });
      expect(p.files.map((f) => [f.name, f.type, [...f.bytes]])).toEqual([
        ['a.txt', 'text/plain', [1]],
        ['a.txt', 'text/plain', [1]],
      ]);
      const ids = p.files.map((f) => f.id);
      expect(ids).toEqual([...new Set(ids)].sort());
      expect(ids).not.toContain('f1');
      expect(p.warnings).toEqual([]);
    });

    it('lose any folder in the name, and one with no name takes its file’s in the archive', () => {
      const p = plan({
        ...buildArchive(),
        files: [
          file('f1', '../../etc/passwd'),
          file('f2', 'C:\\notes\\one\u0007.txt'),
          file('f3', '..'),
          file('f4', '  '),
          file('f5', undefined, { file: undefined, type: 7 }),
        ],
      });
      expect(p.files.map((f) => f.name)).toEqual(['passwd', 'one_.txt', '..', 'f4.txt', 'file']);
      expect(p.files.at(-1).type).toBe('');
    });

    it('that the archive lists and does not hold are left out, and said', () => {
      const p = plan({
        ...buildArchive(),
        files: [file('f1', 'gone.txt', { bytes: null }), file('f2', 'here.txt')],
      });
      expect(p.files.map((f) => f.name)).toEqual(['here.txt']);
      expect(p.warnings.map((w) => english([w.text])[0])).toEqual([
        '"gone.txt" is listed in the archive but is not in it.',
      ]);
    });

    it('leave the plan of an archive made before them as it was', () => {
      expect(plan(buildArchive())).not.toHaveProperty('files');
      expect(plan({ ...buildArchive(), files: [] })).not.toHaveProperty('files');
      expect(plan(buildArchive()).media[0]).not.toHaveProperty('storedName');
    });
  });

  it('keeps "Tokenize new text" off and the ignored-token rule as stored', () => {
    const archive = buildArchive();
    archive.manifest.schema.tokenizeNewText = false;
    archive.manifest.schema.ignoredTokens = { ignoreAll: true };
    const p = plan(archive);
    const word = p.project.textLayers[0].tokenLayers.find(
      (tl) => tl.config?.plaid?.role === 'word',
    );
    expect(word.config.igt.tokenizeNewText).toBe(false);
    expect(word.config.plaid.ignoredTokens).toEqual({ ignoreAll: true });
  });

  it('names a dictionary address another vocabulary holds, and leaves it out', () => {
    const archive = buildArchive();
    archive.vocabularies[0].data.config = { dict: { slug: 'lex', title: 'Lex' } };
    const p = plan(archive, { takenSlugs: ['lex'] });
    const lex = p.project.vocabs.find((v) => v.name === 'Lex');
    expect(lex.config.dict).toEqual({ title: 'Lex' });
    expect(p.warnings.map((w) => tm(w.text))).toEqual([
      '"Lex": dictionary address /lex is already in use. Imported with no address.',
    ]);
    expect(plan(archive).project.vocabs.find((v) => v.name === 'Lex').config.dict.slug).toBe('lex');
  });

  it('writes a reference to something made later in the document as its new id', () => {
    const archive = buildArchive();
    const data = archive.documents[0].data;
    const span = data.sentences[0].fields && Object.values(data.sentences[0].fields)[0];
    const word = data.sentences[0].words[0];
    word.metadata = { ...(word.metadata || {}), names: span.id };
    data.metadata = { ...(data.metadata || {}), self: data.id };
    const p = plan(archive);
    const [doc] = p.documents;
    const spanIds = new Set(docSpans(doc).map((s) => s.id));
    const named = docTokens(doc).find((tk) => tk.metadata?.names)?.metadata.names;
    expect(spanIds.has(named)).toBe(true);
    expect(doc.metadata.self).toBe(doc.id);
  });

  it('carries comments with their attribution in the body and their record beside', () => {
    const archive = buildArchive();
    const data = archive.documents[0].data;
    data.comments = [
      {
        id: 'c1',
        anchor: { type: 'document', id: data.id },
        author: { id: 'ana@example.com', name: 'Ana' },
        body: 'Check the second line.',
        createdAt: '2026-01-02T03:04:05Z',
        updatedAt: '2026-01-02T03:04:05Z',
      },
      { id: 'c2', anchor: { type: 'token', id: 'gone' }, body: 'lost' },
    ];
    const p = plan(archive);
    const [doc] = p.documents;
    expect(doc.comments).toHaveLength(1);
    expect(doc.comments[0]).toMatchObject({ entityType: 'document', entityId: doc.id });
    expect(doc.comments[0].body).toMatch(/Originally posted by .*Ana.* on 2026-01-02\./);
    expect(doc.comments[0].body.endsWith('\n\nCheck the second line.')).toBe(true);
    expect(p.commentSources[doc.comments[0].id]).toEqual({
      author: { id: 'ana@example.com', name: 'Ana' },
      createdAt: '2026-01-02T03:04:05Z',
      updatedAt: '2026-01-02T03:04:05Z',
    });
    expect(p.warnings.map((w) => tm(w.text))).toContain(
      '"Doc One": a comment was skipped (its token did not survive the import)',
    );
  });

  it("makes other apps' layers in the project part and their rows in the document", () => {
    const archive = buildArchive();
    const project = makeOtherAppProject();
    const igtDoc = new IgtDocument({ raw: makeOtherAppRaw(), project, vocabularies: {} });
    archive.manifest = buildProjectFile({
      project,
      documents: archive.manifest.documents,
      vocabularies: archive.manifest.vocabularies,
      exportedAt: '2026-09-19T00:00:00.000Z',
    });
    archive.documents[0].data = serializeDocumentNative(igtDoc, { mediaFile: 'media/Doc One.wav' });
    const p = plan(archive);
    expect(checkPlan(p)).toEqual([]);
    const layers = p.project.textLayers[0].tokenLayers;
    expect(layers.map((l) => l.name)).toEqual(expect.arrayContaining(['Nodes', 'Words', 'Parts']));
    expect(p.project.config.other).toEqual({ setting: 'x', nested: { a: [1, 2] } });
    const otherIds = new Set(
      layers
        .filter((l) => !l.config?.plaid?.role || l.config.plaid.role === 'other-word')
        .map((l) => l.id),
    );
    const rows = p.documents[0].textLayers[0].tokenLayers.filter((l) => otherIds.has(l.id));
    expect(rows.some((l) => l.tokens?.length)).toBe(true);
  });

  it('makes a translation field with the language a person confirmed for it', () => {
    const archive = buildArchive();
    const project = makeNativeProject();
    const sentenceFields = (proj) =>
      proj.textLayers[0].tokenLayers
        .find((tl) => tl.config?.plaid?.role === 'sentence')
        .spanLayers.filter((sl) => sl.config?.igt?.scope === 'Sentence');
    const translation = sentenceFields(project).find((sl) => sl.name === 'Translation');
    translation.config.igt.language = 'en';
    archive.manifest = buildProjectFile({
      project,
      documents: archive.manifest.documents,
      vocabularies: archive.manifest.vocabularies,
      exportedAt: '2026-12-13T00:00:00.000Z',
    });
    const p = plan(archive);
    expect(checkPlan(p)).toEqual([]);
    const made = sentenceFields(p.project).find((sl) => sl.name === 'Translation');
    expect(made.config.igt.language).toBe('en');
    // A field with none confirmed is made with none.
    expect(
      plan(buildArchive())
        .project.textLayers[0].tokenLayers.flatMap((tl) => tl.spanLayers || [])
        .some((sl) => 'language' in (sl.config?.igt || {})),
    ).toBe(false);
  });
});

// ---- what the old engine's tests pinned, asked of the plan -----------------

describe('planNativeProject, what the old engine did one write at a time', () => {
  const lexOf = (p) => p.project.vocabs.find((v) => v.name === 'Lex');
  const wordLayerOf = (p) =>
    p.project.textLayers[0].tokenLayers.find((tl) => tl.config?.plaid?.role === 'word');

  it('stores an entry form without its affix markers, the markers naming its type (R27)', () => {
    const archive = buildArchive();
    archive.vocabularies[0].data.items.push({ id: 'item4', form: '-ka', metadata: {} });
    const made = lexOf(plan(archive)).items.at(-1);
    expect(made.form).toBe('ka');
    expect(made.metadata.morphType).toBe('suffix');
    expect(made.metadata.nativeImportId).toBe('item4');
  });

  it('gives a vocabulary that listed no fields neither the fields nor the tagsets setup seeds', () => {
    const archive = buildArchive();
    archive.vocabularies[0].data.fields = null;
    const lex = lexOf(plan(archive));
    expect(lex.config?.igt?.fields).toBeUndefined();
    expect(lex.config?.igt?.tagsets).toBeUndefined();
  });

  it('makes an entry whose metadata is at the key cap without its stamp', () => {
    const archive = buildArchive();
    const full = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`k${i}`, i]));
    archive.vocabularies[0].data.items[0].metadata = full;
    const [first, second] = lexOf(plan(archive)).items;
    expect(first.metadata.nativeImportId).toBeUndefined();
    expect(Object.keys(first.metadata)).toHaveLength(500);
    expect(second.metadata.nativeImportId).toBe('item2');
  });

  it('turns a guideline core would refuse into a warning and makes the rest', () => {
    const archive = buildArchive();
    archive.manifest.guidelines = [
      { title: '   ', body: 'x' },
      { title: 'Glossing', body: 'Leipzig.', pinned: true },
    ];
    const p = plan(archive);
    expect(p.project.guidelines.map((g) => g.title)).toEqual(['Glossing']);
    expect(p.warnings.map((w) => tm(w.text))).toContainEqual(
      expect.stringMatching(/^Guideline " {3}" could not be created/),
    );
  });

  it("makes an unscoped span layer on the token layer an app's annotations sit on, and puts them there", () => {
    const archive = buildArchive();
    const data = archive.documents[0].data;
    const word = data.sentences[0].words[0];
    archive.manifest.otherLayers = {
      ...(archive.manifest.otherLayers || {}),
      spanLayers: [
        { id: 'old-notes', name: 'Notes', tokenLayer: 'word', config: { ud: { x: 1 } } },
      ],
    };
    data.extraSpans = [
      ...(data.extraSpans || []),
      { id: 'old-note1', layer: { id: 'old-notes', name: 'Notes' }, tokens: [word.id], value: 'n' },
    ];
    const p = plan(archive);
    expect(checkPlan(p)).toEqual([]);
    const notes = wordLayerOf(p).spanLayers.find((sl) => sl.name === 'Notes');
    expect(notes.config).toEqual({ ud: { x: 1 } });
    const wordRows = p.documents[0].textLayers[0].tokenLayers.find(
      (l) => l.id === wordLayerOf(p).id,
    );
    expect(wordRows.spanLayers.find((sl) => sl.id === notes.id).spans.map((s) => s.value)).toEqual([
      'n',
    ]);
  });

  it('skips with a warning the layers whose parent did not come back', () => {
    const archive = buildArchive();
    archive.manifest.otherLayers = {
      ...(archive.manifest.otherLayers || {}),
      tokenLayers: [{ id: 'old-orphan', name: 'Orphans', parent: { id: 'old-gone' } }],
    };
    const p = plan(archive);
    expect(p.project.textLayers[0].tokenLayers.map((l) => l.name)).not.toContain('Orphans');
    expect(p.warnings.map((w) => tm(w.text))).toContain(
      'Another app\'s annotations "Orphans" skipped (the archive gives no place for them)',
    );
  });

  it('makes the token layers parents first and asks core for the archive’s order after', () => {
    const archive = buildArchive();
    archive.manifest.layers.tokenLayerOrder = [
      { role: 'time-alignment' },
      { role: 'morpheme' },
      { role: 'word' },
      { role: 'sentence' },
    ];
    const p = plan(archive);
    expect(checkPlan(p)).toEqual([]);
    const text = p.project.textLayers[0];
    const roleOf = new Map(text.tokenLayers.map((l) => [l.id, l.config?.plaid?.role]));
    expect(text.tokenLayers.map((l) => l.config.plaid.role)).toEqual([
      'sentence',
      'word',
      'morpheme',
      'time-alignment',
    ]);
    expect(text.tokenLayerOrder.map((id) => roleOf.get(id))).toEqual([
      'time-alignment',
      'morpheme',
      'word',
      'sentence',
    ]);
    // An archive ordered as the layers are made needs no moves.
    const made = buildArchive();
    made.manifest.layers.tokenLayerOrder = ['sentence', 'word', 'morpheme', 'time-alignment'].map(
      (role) => ({ role }),
    );
    expect(plan(made).project.textLayers[0].tokenLayerOrder).toBeUndefined();
  });
});

describe('planNativeProject, links between sentences', () => {
  // The fixture document with a second sentence after its first, and the
  // archive's `schema.sentenceLinks` as given (deleted when undefined).
  const linkedArchive = (sentenceLinks, links = []) => {
    const archive = buildArchive();
    if (sentenceLinks === undefined) delete archive.manifest.schema.sentenceLinks;
    else archive.manifest.schema.sentenceLinks = sentenceLinks;
    const data = archive.documents[0].data;
    const first = data.sentences[0];
    data.sentences.push({
      id: 'sent-two',
      begin: first.end,
      end: first.end,
      fields: [],
      words: [],
    });
    data.sentenceLinks = links;
    return archive;
  };
  const sentenceLayerOf = (p) =>
    p.project.textLayers[0].tokenLayers.find((tl) => tl.config?.plaid?.role === 'sentence');
  const endsOf = (p) =>
    (sentenceLayerOf(p).spanLayers || []).find((sl) => sl.config?.igt?.sentenceLinks === 'ends');
  const docEnds = (doc, endsId) =>
    doc.textLayers[0].tokenLayers.flatMap((l) => l.spanLayers || []).find((sl) => sl.id === endsId);

  it('makes the two layers with the archive’s labels and each link with an end on each sentence', () => {
    const archive = linkedArchive({ labels: ['variant of', 'response to'] });
    const data = archive.documents[0].data;
    const [first, second] = data.sentences.map((s) => s.id);
    data.sentenceLinks = [{ id: 'link-1', source: second, target: first, label: 'variant of' }];
    data.comments = [{ id: 'c1', anchor: { type: 'relation', id: 'link-1' }, body: 'why?' }];
    const p = plan(archive);
    expect(checkPlan(p)).toEqual([]);
    const ends = endsOf(p);
    const { endsId, linksId } = linkLayerIds(sentenceLayerOf(p).id);
    expect(ends.id).toBe(endsId);
    expect(ends.constraints).toEqual({ igt: [{ type: 'single-span' }] });
    expect(ends.relationLayers[0]).toMatchObject({
      id: linksId,
      config: { igt: { sentenceLinks: 'links', labels: ['variant of', 'response to'] } },
      constraints: { igt: [{ type: 'value-set', values: ['variant of', 'response to'] }] },
    });
    const [doc] = p.documents;
    const sentenceIds = doc.textLayers[0].tokenLayers
      .find((l) => l.id === sentenceLayerOf(p).id)
      .tokens.map((t) => t.id);
    const planted = docEnds(doc, endsId);
    // One end on each sentence, the link's source first.
    expect(planted.spans.map((s) => s.tokens)).toEqual([[sentenceIds[1]], [sentenceIds[0]]]);
    const [relation] = planted.relationLayers[0].relations;
    expect(planted.relationLayers[0].id).toBe(linksId);
    expect(relation).toMatchObject({
      source: planted.spans[0].id,
      target: planted.spans[1].id,
      value: 'variant of',
    });
    // A comment on the link stays on it.
    expect(doc.comments[0]).toMatchObject({ entityType: 'relation', entityId: relation.id });
    expect(p.warnings).toEqual([]);
  });

  it('makes no link layers for an archive that says the project had none (null), and skips its links', () => {
    const archive = linkedArchive(null);
    const data = archive.documents[0].data;
    const [first, second] = data.sentences.map((s) => s.id);
    data.sentenceLinks = [{ id: 'link-1', source: second, target: first, label: 'x' }];
    const p = plan(archive);
    expect(checkPlan(p)).toEqual([]);
    expect(endsOf(p)).toBeUndefined();
    expect(p.warnings.map((w) => tm(w.text))).toEqual([
      '"Doc One": 1 sentence link skipped. This project has no sentence links.',
    ]);
  });

  it('makes the layers with the default labels for an archive from before the key', () => {
    const p = plan(linkedArchive(undefined));
    expect(checkPlan(p)).toEqual([]);
    expect(endsOf(p).relationLayers[0].config.igt.labels).toEqual([...DEFAULT_LINK_LABELS]);
    expect(docEnds(p.documents[0], endsOf(p).id)).toBeUndefined();
  });

  it('keeps a label its list lacks on the link, and the list as the archive has it', () => {
    const archive = linkedArchive({ labels: ['variant of'] });
    const data = archive.documents[0].data;
    const [first, second] = data.sentences.map((s) => s.id);
    data.sentenceLinks = [{ id: 'link-1', source: second, target: first, label: 'echo of' }];
    const p = plan(archive);
    expect(checkPlan(p)).toEqual([]);
    expect(p.warnings).toEqual([]);
    const links = endsOf(p).relationLayers[0];
    expect(links.config.igt.labels).toEqual(['variant of']);
    expect(links.constraints.igt).toEqual([{ type: 'value-set', values: ['variant of'] }]);
    const ends = docEnds(p.documents[0], endsOf(p).id);
    expect(ends.relationLayers[0].relations.map((r) => r.value)).toEqual(['echo of']);
  });

  it('skips a link whose sentence is not in the document, and says so', () => {
    const archive = linkedArchive({ labels: ['variant of'] });
    const [first] = archive.documents[0].data.sentences.map((s) => s.id);
    archive.documents[0].data.sentenceLinks = [
      { id: 'link-1', source: 'elsewhere', target: first, label: 'variant of' },
    ];
    const p = plan(archive);
    expect(checkPlan(p)).toEqual([]);
    expect(docEnds(p.documents[0], endsOf(p).id)).toBeUndefined();
    expect(p.warnings.map((w) => tm(w.text))).toEqual([
      '"Doc One": 1 sentence link skipped (a sentence it joins is not in this document)',
    ]);
  });
});
