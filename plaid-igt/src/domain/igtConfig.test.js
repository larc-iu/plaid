import { describe, it, expect } from 'vitest';
import { regexTester } from '@ui/domain/javaRegex.js';
import { ROLES } from '@larc-iu/plaid-client';
import { ZERO_MORPH } from './zeroMorph.js';
import {
  findBaselineTextLayer,
  findWordTokenLayer,
  findSentenceTokenLayer,
  findMorphemeTokenLayer,
  findAlignmentTokenLayer,
  readScope,
  readOrthographies,
  readIgnoredTokens,
  readDocumentMetadata,
  readInitialized,
  readVocabFields,
  isTokenIgnored,
  wordValueSpec,
  trimIgnoredEdges,
  readLanguages,
  hasLanguageIdentity,
  markImportStarted,
  recordImportVocab,
  recordImportEntries,
  vocabImporting,
  withLiveMarks,
  markProjectState,
  markImportFinished,
  readImportState,
  IGNORED_TOKEN_MODES,
  DEFAULT_IGNORED_TOKENS,
  defaultIgnoredTokensSetup,
  ignoredTokensSetup,
  storedIgnoredTokens,
  readShowMorphemes,
  SHOW_MORPHEMES_KEY,
  morphemesEnabled,
  hasMorphemeFields,
} from './igtConfig.js';
import { getIgtLayerInfo } from './layerInfo.js';
import { refusal } from '../../../plaid-client-js/src/testing.js';
import { buildRawDoc } from './test-helpers.js';

describe('igtConfig substrate finders (by shared role)', () => {
  const raw = buildRawDoc();
  const textLayers = raw.textLayers;
  const tokenLayers = textLayers[0].tokenLayers;

  it('finds the baseline text layer by role', () => {
    expect(findBaselineTextLayer(textLayers)?.id).toBe('tl-1');
  });

  it('finds sentence / word / morpheme / alignment token layers by role', () => {
    expect(findSentenceTokenLayer(tokenLayers)?.id).toBe('sentL');
    expect(findWordTokenLayer(tokenLayers)?.id).toBe('wordL');
    expect(findMorphemeTokenLayer(tokenLayers)?.id).toBe('morphL');
    expect(findAlignmentTokenLayer(tokenLayers)?.id).toBe('alignL');
  });

  it('returns null when no layer carries the role', () => {
    expect(findWordTokenLayer([{ config: { plaid: { role: ROLES.SENTENCE } } }])).toBeNull();
    expect(findBaselineTextLayer([])).toBeNull();
    expect(findBaselineTextLayer(undefined)).toBeNull();
  });
});

describe('igtConfig private readers (igt namespace only)', () => {
  it('reads its private config from the igt namespace', () => {
    expect(readScope({ igt: { scope: 'Word' } })).toBe('Word');
    expect(readOrthographies({ igt: { orthographies: [{ name: 'IPA' }] } })).toEqual([
      { name: 'IPA' },
    ]);
    expect(readDocumentMetadata({ igt: { documentMetadata: [{ name: 'Date' }] } })).toEqual([
      { name: 'Date' },
    ]);
    expect(readInitialized({ igt: { initialized: true } })).toBe(true);
    expect(readVocabFields({ igt: { fields: { Gloss: { inline: true } } } })).toEqual({
      Gloss: { inline: true },
    });
  });

  it('does NOT fall back to the legacy plaid namespace (clean break)', () => {
    expect(readScope({ plaid: { scope: 'Word' } })).toBeNull();
    expect(readInitialized({ plaid: { initialized: true } })).toBe(false);
    expect(readOrthographies({ plaid: { orthographies: [{ name: 'IPA' }] } })).toBeNull();
  });

  it('reads the ignored-tokens rule from the plaid namespace only', () => {
    expect(readIgnoredTokens({ plaid: { ignoredTokens: { type: 'blacklist' } } })).toEqual({
      type: 'blacklist',
    });
    expect(readIgnoredTokens({ igt: { ignoredTokens: { type: 'blacklist' } } })).toBeNull();
  });

  it('returns null / false on missing config', () => {
    expect(readScope(undefined)).toBeNull();
    expect(readInitialized(undefined)).toBe(false);
    expect(readOrthographies(null)).toBeNull();
  });
});

describe('readShowMorphemes', () => {
  it('shows morphemes unless the morpheme layer says false', () => {
    expect(SHOW_MORPHEMES_KEY).toBe('showInAnalyze');
    expect(readShowMorphemes(undefined)).toBe(true);
    expect(readShowMorphemes({})).toBe(true);
    expect(readShowMorphemes({ igt: { showInAnalyze: true } })).toBe(true);
    expect(readShowMorphemes({ igt: { showInAnalyze: false } })).toBe(false);
  });

  it('reads the igt namespace only', () => {
    expect(readShowMorphemes({ plaid: { showInAnalyze: false } })).toBe(true);
  });
});

describe('morphemesEnabled', () => {
  const off = { igt: { showInAnalyze: false } };
  const field = (scope) => ({ config: { igt: { scope } } });

  it('needs a morpheme layer', () => {
    expect(morphemesEnabled(null)).toBe(false);
    expect(morphemesEnabled(undefined)).toBe(false);
  });

  it('follows the stored value when there is no morpheme field', () => {
    expect(morphemesEnabled({ config: {} })).toBe(true);
    expect(morphemesEnabled({ config: off, spanLayers: [] })).toBe(false);
  });

  it('is forced on by a morpheme-scope field, whatever is stored', () => {
    expect(hasMorphemeFields({ spanLayers: [field('Morpheme')] })).toBe(true);
    expect(morphemesEnabled({ config: off, spanLayers: [field('Morpheme')] })).toBe(true);
    // A layer under it without a morpheme scope is no morpheme field.
    expect(morphemesEnabled({ config: off, spanLayers: [field(undefined)] })).toBe(false);
  });
});

describe('getIgtLayerInfo binds the new shape', () => {
  it('resolves all substrate layers and buckets spans by igt scope', () => {
    const info = getIgtLayerInfo(buildRawDoc());
    expect(info.primaryTextLayer?.id).toBe('tl-1');
    expect(info.primaryTokenLayer?.id).toBe('wordL');
    expect(info.sentenceTokenLayer?.id).toBe('sentL');
    expect(info.morphemeTokenLayer?.id).toBe('morphL');
    expect(info.alignmentTokenLayer?.id).toBe('alignL');
    expect(info.spanLayers.word.map((l) => l.name)).toEqual(['POS']);
    expect(info.spanLayers.morpheme.map((l) => l.name)).toEqual(['Gloss']);
    expect(info.spanLayers.sentence.map((l) => l.name)).toEqual(['Translation']);
  });
});

describe('ignored-tokens rule', () => {
  const cfg = { type: 'unicodePunctuation', whitelist: ['?'] };
  it('ignores pure punctuation/symbol tokens, honoring the whitelist', () => {
    expect(isTokenIgnored('.', cfg)).toBe(true);
    expect(isTokenIgnored('...', cfg)).toBe(true);
    expect(isTokenIgnored('$', cfg)).toBe(true);
    expect(isTokenIgnored('?', cfg)).toBe(false); // whitelisted
    expect(isTokenIgnored('word', cfg)).toBe(false);
    expect(isTokenIgnored('word.', cfg)).toBe(false);
  });
  it('never ignores the zero morph, spelled as zeroMorph.js spells it', () => {
    expect(isTokenIgnored(ZERO_MORPH, cfg)).toBe(false);
    expect(trimIgnoredEdges(`ta${ZERO_MORPH}.`, cfg)).toBe(`ta${ZERO_MORPH}`);
  });
  it('does NOT ignore emoji / pictographs (they are annotatable word-like units)', () => {
    expect(isTokenIgnored('😀', cfg)).toBe(false);
    expect(isTokenIgnored('👍🏽', cfg)).toBe(false);
  });
  it('blacklist type matches whole tokens only', () => {
    expect(isTokenIgnored('um', { type: 'blacklist', blacklist: ['um'] })).toBe(true);
    expect(isTokenIgnored('umm', { type: 'blacklist', blacklist: ['um'] })).toBe(false);
  });
  it('treats a letter-like character as a letter, however many of them', () => {
    // The list is characters, not whole tokens: a word spelled with a glottal
    // mark is a word, and so is the mark on its own.
    expect(isTokenIgnored("'", cfg)).toBe(true); // not listed here
    const glottal = { type: 'unicodePunctuation', whitelist: ["'"] };
    expect(isTokenIgnored("'", glottal)).toBe(false);
    expect(isTokenIgnored("''", glottal)).toBe(false);
    expect(isTokenIgnored("k'", glottal)).toBe(false);
    // One letter-like character does not rescue the punctuation beside it.
    expect(isTokenIgnored("'.", glottal)).toBe(false);
    expect(isTokenIgnored('.', glottal)).toBe(true);
  });
  it('needs no entry for a mark Unicode already calls a letter', () => {
    // U+02BC MODIFIER LETTER APOSTROPHE is Lm, so it is not punctuation to
    // either rule and never had to be listed. A project that types the ASCII
    // apostrophe does have to list it.
    expect(isTokenIgnored('kʼ', cfg)).toBe(false);
    expect(isTokenIgnored('ʼ', cfg)).toBe(false);
  });
  // H16-7 (owner ruling 2026-11-17): the modifier tone letters and the
  // skin-tone modifiers are letters for every project, listed or not.
  it('reads tone letters and skin-tone modifiers as letters', () => {
    expect(isTokenIgnored('˥˩', cfg)).toBe(false);
    expect(isTokenIgnored('˧', cfg)).toBe(false);
    expect(isTokenIgnored('꜒', cfg)).toBe(false);
    expect(isTokenIgnored('🏽', cfg)).toBe(false);
    expect(isTokenIgnored('˥.', cfg)).toBe(false);
    // A project's own letter-like list still works beside them.
    const glottal = { type: 'unicodePunctuation', whitelist: ["'"] };
    expect(isTokenIgnored("'˥", glottal)).toBe(false);
    expect(isTokenIgnored("'", glottal)).toBe(false);
    expect(isTokenIgnored('.', glottal)).toBe(true);
  });
  it('ignores an entry that is more than one character', () => {
    // A real project had ["-ab"]. Nothing compares a whole string to a
    // character, so it does nothing rather than quietly meaning something.
    const multi = { type: 'unicodePunctuation', whitelist: ['-ab'] };
    expect(isTokenIgnored('-', multi)).toBe(true);
    expect(isTokenIgnored('--', multi)).toBe(true);
  });
});

describe('trimIgnoredEdges', () => {
  const cfg = { type: 'unicodePunctuation', whitelist: [] };
  it('strips edge punctuation by the same rule, keeping interior punctuation', () => {
    expect(trimIgnoredEdges('derechos.', cfg)).toBe('derechos');
    expect(trimIgnoredEdges('¿Qué?', cfg)).toBe('Qué');
    expect(trimIgnoredEdges('"hello,"', cfg)).toBe('hello');
    expect(trimIgnoredEdges("dog's", cfg)).toBe("dog's");
    expect(trimIgnoredEdges('ngo-ko', cfg)).toBe('ngo-ko');
  });
  it('never trims to empty and leaves emoji alone', () => {
    expect(trimIgnoredEdges('...', cfg)).toBe('...');
    expect(trimIgnoredEdges('😀!', cfg)).toBe('😀');
    expect(trimIgnoredEdges('', cfg)).toBe('');
  });
  it('keeps tone letters and a skin-tone modifier, the form + Create proposes', () => {
    expect(trimIgnoredEdges('ma˥˩', cfg)).toBe('ma˥˩');
    expect(trimIgnoredEdges('ma˥˩.', cfg)).toBe('ma˥˩');
    expect(trimIgnoredEdges('˧ma', cfg)).toBe('˧ma');
    expect(trimIgnoredEdges('pa꜒꜖,', cfg)).toBe('pa꜒꜖');
    expect(trimIgnoredEdges('👍🏽', cfg)).toBe('👍🏽');
    expect(trimIgnoredEdges('«👍🏽»', cfg)).toBe('👍🏽');
    const glottal = { type: 'unicodePunctuation', whitelist: ["'"] };
    expect(trimIgnoredEdges("'ma˥'.", glottal)).toBe("'ma˥'");
  });
  it('is a no-op without a unicodePunctuation config', () => {
    expect(trimIgnoredEdges('derechos.', null)).toBe('derechos.');
    expect(trimIgnoredEdges('derechos.', { type: 'blacklist', blacklist: [] })).toBe('derechos.');
  });
  it('never trims a letter-like character, at either edge', () => {
    // The character joins the word in the tokenizer, so shaving it off here
    // would hand the lexicon a form the text does not contain. This is the
    // half that used to disagree: `'abc` tokenized whole, then entered the
    // lexicon as `abc`.
    const glottal = { type: 'unicodePunctuation', whitelist: ["'"] };
    expect(trimIgnoredEdges("'abc", glottal)).toBe("'abc");
    expect(trimIgnoredEdges("abc'", glottal)).toBe("abc'");
    expect(trimIgnoredEdges("'abc'", glottal)).toBe("'abc'");
    // Still trimmed where the project has not claimed it.
    expect(trimIgnoredEdges("'abc", cfg)).toBe('abc');
    // And ordinary punctuation outside it still goes.
    expect(trimIgnoredEdges("“'abc'”", glottal)).toBe("'abc'");
  });
});

describe('readLanguages', () => {
  it('reads both languages and coerces coordinates to numbers', () => {
    const config = {
      igt: {
        languages: {
          object: {
            name: ' Lezgian ',
            glottocode: 'lezg1247',
            iso639P3: 'lez',
            latitude: '41.5',
            longitude: 48,
          },
          meta: { name: 'English', iso639P3: 'eng' },
        },
      },
    };
    expect(readLanguages(config)).toEqual({
      object: {
        name: 'Lezgian',
        glottocode: 'lezg1247',
        iso639P3: 'lez',
        tag: '',
        latitude: 41.5,
        longitude: 48,
      },
      meta: {
        name: 'English',
        glottocode: '',
        iso639P3: 'eng',
        tag: '',
        latitude: null,
        longitude: null,
      },
    });
  });

  it('returns a fully shaped pair when nothing is configured', () => {
    const empty = {
      name: '',
      glottocode: '',
      iso639P3: '',
      tag: '',
      latitude: null,
      longitude: null,
    };
    expect(readLanguages({})).toEqual({ object: empty, meta: empty });
    expect(readLanguages(undefined)).toEqual({ object: empty, meta: empty });
  });

  it('nulls a coordinate that is not a finite number', () => {
    const config = { igt: { languages: { object: { latitude: 'north', longitude: '' } } } };
    expect(readLanguages(config).object).toMatchObject({ latitude: null, longitude: null });
  });
});

describe('hasLanguageIdentity', () => {
  it('is true when any identifying field is filled in', () => {
    expect(hasLanguageIdentity({ name: 'Lezgian' })).toBe(true);
    expect(hasLanguageIdentity({ glottocode: 'lezg1247' })).toBe(true);
    expect(hasLanguageIdentity({ iso639P3: 'lez' })).toBe(true);
  });
  it('is false for an empty language, coordinates alone included', () => {
    expect(hasLanguageIdentity({})).toBe(false);
    expect(hasLanguageIdentity(null)).toBe(false);
    expect(hasLanguageIdentity({ latitude: 41.5 })).toBe(false);
  });
});

// What an import leaves on the project while it runs.
describe('the import record', () => {
  it('names the format, the file and the vocabularies made, and reads back as written', async () => {
    const written = [];
    const vocabWritten = [];
    const client = {
      projects: { setConfig: async (...args) => written.push(args) },
      vocabLayers: { setConfig: async (...args) => vocabWritten.push(args) },
    };
    const record = await markImportStarted(client, 'p1', 'FLEx', 'lezgi.fwbackup');
    const [projectId, ns, key, value] = written[0];
    expect([projectId, ns, key]).toEqual(['p1', 'igt', 'import']);
    expect(value).toEqual(record);
    expect(value).toMatchObject({ kind: 'FLEx', source: 'lezgi.fwbackup', vocabsMade: [] });
    const next = await recordImportVocab(client, 'p1', record, 'v1');
    expect(written[1][3]).toEqual({ ...record, vocabsMade: ['v1'] });
    expect(readImportState({ igt: { import: next } })).toEqual(next);
    // R58: the vocabulary is marked with the project it is importing into.
    expect(vocabWritten).toEqual([['v1', 'igt', 'import', { projectId: 'p1' }]]);
    expect(vocabImporting({ igt: { import: { projectId: 'p1' } } })).toBe(true);
    expect(vocabImporting({ igt: {} })).toBe(false);
    const more = await recordImportEntries(client, 'p1', next, 'kept', 2);
    expect((await recordImportEntries(client, 'p1', more, 'kept', 3)).entriesAdded).toEqual({
      kept: 5,
    });
  });

  // REV-FX-R57-3 S5: a record write that fails leaves no vocabulary marked
  // and off the record, where nothing would ever take the mark off.
  it('names a vocabulary on the record before it marks it, and marks nothing when that fails', async () => {
    const order = [];
    const client = {
      projects: { setConfig: async () => order.push('record') },
      vocabLayers: { setConfig: async () => order.push('mark') },
    };
    await recordImportVocab(client, 'p1', { kind: 'CLDF', vocabsMade: [] }, 'v1');
    expect(order).toEqual(['record', 'mark']);
    const failing = {
      projects: {
        setConfig: async () => {
          throw new Error('offline');
        },
      },
      vocabLayers: { setConfig: async () => order.push('mark again') },
    };
    await expect(
      recordImportVocab(failing, 'p1', { kind: 'CLDF', vocabsMade: [] }, 'v2'),
    ).rejects.toThrow('offline');
    expect(order).not.toContain('mark again');
  });

  // REV-FX-R57-3-1, CR-IGT-1: what core answers for a deleted project. An
  // admin hears 404 (the project is gone) and the mark reads as no mark. A
  // non-admin hears the gate's 403, as for any project not theirs, and the
  // mark still counts: the vocabulary page offers its maintainer to take it
  // off. A read only, no write.
  const deletedProject = (admin) => ({
    projects: {
      get: async (id) => {
        if (id === 'gone' && admin) throw refusal(404, { error: 'Project not found' });
        if (id === 'gone' || id === 'hidden')
          throw refusal(403, {
            error: `User u@x lacks sufficient privileges to read project ${id}`,
          });
        if (id === 'down') throw new TypeError('Failed to fetch');
        return { id };
      },
    },
  });

  it('reads a mark whose project is gone as no mark for an admin, and writes nothing', async () => {
    const asked = [];
    const admin = deletedProject(true);
    const client = {
      projects: {
        get: async (id) => {
          asked.push(id);
          return admin.projects.get(id);
        },
      },
    };
    const mark = (projectId) => ({ igt: { import: { projectId }, fields: {} } });
    const vocabs = [
      { id: 'a', config: mark('gone') },
      { id: 'b', config: mark('gone') },
      { id: 'c', config: mark('hidden') },
      { id: 'd', config: mark('live') },
      { id: 'e', config: {} },
    ];
    const read = await withLiveMarks(client, vocabs);
    expect(read.map((v) => vocabImporting(v.config))).toEqual([false, false, true, true, false]);
    expect(read[0].config.igt).toEqual({ fields: {} });
    expect(asked.sort()).toEqual(['gone', 'hidden', 'live']);
  });

  it('keeps the mark for anyone else, who reads the deleted project as unreadable', async () => {
    const client = deletedProject(false);
    const [read] = await withLiveMarks(client, [
      { id: 'v', config: { igt: { import: { projectId: 'gone' } } } },
    ]);
    expect(vocabImporting(read.config)).toBe(true);
    expect(await markProjectState(client, 'gone')).toBe('unreadable');
    expect(await markProjectState(deletedProject(true), 'gone')).toBe('gone');
    expect(await markProjectState(client, 'live')).toBe('live');
    expect(await markProjectState(client, 'down')).toBe('live');
  });

  it('takes the mark off every vocabulary the import made before the record goes', async () => {
    const calls = [];
    const client = {
      projects: {
        get: async () => ({ config: { igt: { import: { kind: 'CLDF', vocabsMade: ['v1'] } } } }),
        setConfig: async (id, ns, key, value) => calls.push(['set', id, ns, key, value]),
        deleteConfig: async (...a) => calls.push(['project', ...a]),
      },
      vocabLayers: {
        get: async () => ({ config: { igt: { import: { projectId: 'p1' } } } }),
        deleteConfig: async (...a) => calls.push(['vocab', ...a]),
      },
    };
    expect(await markImportFinished(client, 'p1')).toBe(true);
    // The record says the run was whole before anything else, so a clear
    // that fails leaves a project offered Try again, not Delete (R57).
    expect(calls).toEqual([
      ['set', 'p1', 'igt', 'import', { kind: 'CLDF', vocabsMade: ['v1'], finished: true }],
      ['vocab', 'v1', 'igt', 'import'],
      ['project', 'p1', 'igt', 'import'],
    ]);
  });

  // REV-BL-APPS-4: a vocabulary the record names that is gone since (404) has
  // no mark to take off. Failing on it left a finished import with only a
  // Try again that never worked.
  // Core answers a non-admin 403 `unresolved` for a vocabulary that is gone.
  it.each([
    [404, undefined],
    [403, { unresolved: true }],
  ])('clears the record when a vocabulary it names is gone (%s)', async (status, responseData) => {
    let config = { igt: { import: { kind: 'CLDF', vocabsMade: ['v1', 'v2'] } } };
    const unmarked = [];
    const client = {
      projects: {
        get: async () => ({ config }),
        setConfig: async (_id, ns, key, value) => {
          config = { ...config, [ns]: { ...config[ns], [key]: value } };
        },
        deleteConfig: async () => {
          config = { igt: {} };
        },
      },
      vocabLayers: {
        get: async (id) => {
          if (id === 'v1') throw Object.assign(refusal(status, 'Not found'), { responseData });
          return { config: { igt: { import: { projectId: 'p1' } } } };
        },
        deleteConfig: async (id) => unmarked.push(id),
      },
    };
    expect(await markImportFinished(client, 'p1')).toBe(true);
    expect(unmarked).toEqual(['v2']);
    expect(readImportState(config)).toBe(null);
  });

  it('fails the import when it cannot be written', async () => {
    const client = {
      projects: {
        setConfig: async () => {
          throw new Error('offline');
        },
      },
    };
    await expect(markImportStarted(client, 'p1', 'CLDF', null)).rejects.toThrow('offline');
  });
});

// The ignored-tokens rule has a stored shape and an edited one, and setup, the
// settings screen and the archive importer each translated between them
// themselves. One of them already spelled the explicit mode differently, and a
// third rule would have had to be taught to all three.
describe('the ignored-tokens rule in its two shapes', () => {
  it('reads the punctuation rule and its letter-like exceptions', () => {
    expect(ignoredTokensSetup({ type: 'unicodePunctuation', whitelist: ['\u02bc'] })).toEqual({
      mode: IGNORED_TOKEN_MODES.punctuation,
      unicodePunctuationExceptions: ['\u02bc'],
      explicitIgnoredTokens: [],
    });
  });

  it('reads an explicit list', () => {
    expect(ignoredTokensSetup({ type: 'blacklist', blacklist: ['.', ','] })).toEqual({
      mode: IGNORED_TOKEN_MODES.explicit,
      unicodePunctuationExceptions: [],
      explicitIgnoredTokens: ['.', ','],
    });
  });

  it('is the default rule for a layer that stores none', () => {
    expect(ignoredTokensSetup(null)).toEqual(defaultIgnoredTokensSetup());
    expect(defaultIgnoredTokensSetup().mode).toBe(IGNORED_TOKEN_MODES.punctuation);
  });

  it('hands back a fresh object, since the screen edits what it is given', () => {
    const a = defaultIgnoredTokensSetup();
    a.unicodePunctuationExceptions.push('x');
    expect(defaultIgnoredTokensSetup().unicodePunctuationExceptions).toEqual([]);
    expect(DEFAULT_IGNORED_TOKENS.whitelist).toEqual([]);
  });

  it('goes back to the stored shape either way', () => {
    for (const stored of [
      { type: 'unicodePunctuation', whitelist: ['\u02bc'], blacklist: [] },
      { type: 'blacklist', whitelist: [], blacklist: ['.'] },
    ]) {
      expect(storedIgnoredTokens(ignoredTokensSetup(stored))).toEqual(stored);
    }
    expect(storedIgnoredTokens(defaultIgnoredTokensSetup())).toEqual({
      type: 'unicodePunctuation',
      whitelist: [],
      blacklist: [],
    });
  });

  // Ruling 21: switching mode and saving keeps the other mode's list, so
  // switching back finds it. Only the list `type` names is in force.
  it('stores both lists, and switching back finds the other one', () => {
    const setup = ignoredTokensSetup({ type: 'unicodePunctuation', whitelist: ['\u02bc'] });
    setup.explicitIgnoredTokens = ['.'];
    setup.mode = IGNORED_TOKEN_MODES.explicit;
    const stored = storedIgnoredTokens(setup);
    expect(stored).toEqual({ type: 'blacklist', whitelist: ['\u02bc'], blacklist: ['.'] });
    const back = ignoredTokensSetup(stored);
    back.mode = IGNORED_TOKEN_MODES.punctuation;
    expect(storedIgnoredTokens(back)).toEqual({
      type: 'unicodePunctuation',
      whitelist: ['\u02bc'],
      blacklist: ['.'],
    });
  });

  it('reads only the list in force', () => {
    const both = { whitelist: ["'"], blacklist: ["'", 'x'] };
    const punct = { type: 'unicodePunctuation', ...both };
    const explicit = { type: 'blacklist', ...both };
    // Under the punctuation rule the explicit list ignores nothing.
    expect(isTokenIgnored('x', punct)).toBe(false);
    expect(isTokenIgnored("'", punct)).toBe(false);
    expect(trimIgnoredEdges("'ab.", punct)).toBe("'ab");
    expect(wordValueSpec(punct).regex).toContain('\\p{P}');
    // Under the explicit list the letter-like exceptions do nothing.
    expect(isTokenIgnored("'", explicit)).toBe(true);
    expect(isTokenIgnored('.', explicit)).toBe(false);
    expect(trimIgnoredEdges("'ab.", explicit)).toBe("'ab.");
    expect(wordValueSpec(explicit).regex).toMatch(/^\^\(\?!/);
  });

  it('falls to the punctuation rule for a mode it does not know', () => {
    expect(storedIgnoredTokens({ mode: 'explicit' }).type).toBe('unicodePunctuation');
    expect(storedIgnoredTokens(null).type).toBe('unicodePunctuation');
  });
});

describe('wordValueSpec', () => {
  // The Java pattern read as a JS one: the same classes under JS spellings.
  const asJs = (spec) =>
    new RegExp(
      spec.regex
        .replace(/\\x\{([0-9a-f]+)\}/g, '\\u{$1}')
        .replace('IsExtended_Pictographic', 'Extended_Pictographic')
        .replace('\\z', '$'),
      'u',
    );
  const SAMPLES = [
    '.',
    '...',
    '?!',
    '«',
    '»',
    ',',
    '—',
    '(',
    '=',
    '+',
    '→',
    '©',
    '😀',
    '∅',
    "'",
    'ʼ',
    'a',
    "k'a",
    'a.',
    '¿Qué',
    '1',
    '٣',
    'Ӏ',
    'uh',
    '',
    '-',
    '*',
    '%',
    '§',
    // The symbols that are letters (H16-7), and Sk symbols that are not.
    '˥˩',
    'ma˥˩',
    '˹',
    '꜒',
    '꜠',
    '🏽',
    '👍🏽',
    '^',
    '˄',
    '꞉',
  ];
  for (const cfg of [
    { type: 'unicodePunctuation', whitelist: [] },
    { type: 'unicodePunctuation', whitelist: ["'", '-'] },
    { type: 'blacklist', blacklist: ['uh', '.', '?!'] },
  ]) {
    it(`matches every word and no ignored token under ${JSON.stringify(cfg)}`, () => {
      const re = asJs(wordValueSpec(cfg));
      for (const s of SAMPLES.filter(Boolean)) {
        expect([s, re.test(s)]).toEqual([s, !isTokenIgnored(s, cfg)]);
      }
    });
  }
  // The server matches a pattern that names a mark against the text in NFD too.
  it('matches no listed word with marks, in either spelling', () => {
    const blacklist = ['ọ̀rẹ́', 'á', 'ɛ́', 'uh'].map((w) => w.normalize('NFC'));
    const isWord = regexTester(wordValueSpec({ type: 'blacklist', blacklist }).regex);
    for (const w of blacklist)
      expect([isWord(w), isWord(w.normalize('NFD'))], w).toEqual([false, false]);
    for (const w of ['a', 'à', 'ɛ', 'uhá', 'ọ̀rẹ']) expect(isWord(w.normalize('NFC')), w).toBe(true);
  });
  it('is null when nothing is ignored', () => {
    expect(wordValueSpec(null)).toBe(null);
    expect(wordValueSpec({ type: 'blacklist', blacklist: [] })).toBe(null);
  });
});
