// The real corpora on larc under ~/.plaid_fixtures/realdata (read only,
// never copied into the repository) and, for each, the plain setup a
// linguist would choose: one setting per tier (expect.js tierKeyOf) for the
// whole upload, the tables naming tiers by their row names.
//
// One corpus is one upload: a DoReCo language in one format, a repository,
// a folder of a Zenodo set. Each has a hand-made table of the tiers that
// carry its structure. Every other name gets the presets of REBUILD.md
// (empty: left out, linked under a left-out tier: left out, linked under
// another tier: a field on that tier's level) and, for a top tier, the
// corpus's own `top` choice. Tests may go by names; the import may not.
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { BECOMES as B, tierKeyOf, tierNameOf } from './expect.js';

const S = B.SENTENCES;
const W = B.WORDS;
const M = B.MORPHEMES;
const G = B.GLOSSES;
const OS = B.ON_SENTENCE;
const OW = B.ON_WORD;
const OM = B.ON_MORPHEME;
const OD = B.ON_DOCUMENT;
const OUT = B.LEAVE_OUT;

export const REALDATA = '/home/lgessler/.plaid_fixtures/realdata';

// DoReCo's tiers are each speaker's, "tx@PKZ", so on the rows "tx@" and
// the rest (the tier name rule): a plain "mb" beside them (Kamas's INEL
// tiers) is a row of its own, which the presets set.
const DORECO = {
  'ref@': OUT,
  'tx@': S,
  'ft@': OS,
  'wd@': W,
  'mb@': M,
  'gl@': G,
  'ph@': OUT,
  'doreco-mb-algn@': OUT,
};

// The tables, by corpus id prefix. `top` is the choice for a top tier the
// table does not name. `ps` for a DoReCo TextGrid follows whether the
// language has morphemes, since a TextGrid states no parent.
const TABLES = [
  ['doreco', { table: DORECO, top: OS, dorecoPs: true }],
  [
    'github-eaf/cidles__poio-api',
    {
      table: {
        'W-Spch': S,
        'K-Spch': S,
        'P-Spch': S,
        'W-Words': W,
        'P-Word': W,
        'P-Morph': M,
        'P-Gloss': G,
      },
      top: OS,
    },
  ],
  [
    'raw/github/cidles_poio-api',
    {
      table: {
        'W-Spch': S,
        'K-Spch': S,
        'P-Spch': S,
        'W-Words': W,
        'P-Word': W,
        'P-Morph': M,
        'P-Gloss': G,
      },
      top: OS,
    },
  ],
  [
    'github-eaf/CoEDL__elan-helpers',
    { table: { Phrase: S, phrase: S, transcription: S }, top: OS },
  ],
  [
    'github-eaf/CoEDL__make-multicast',
    {
      table: {
        utterance_id: OUT,
        utterance: S,
        grammatical_words: W,
        gloss: OW,
        'DDD_Transcription-txt-qaa-fonipa-x-eib': S,
        'DDD_Words-txt-qaa-fonipa-x-eib': W,
        'A_morph-txt-qaa-fonipa-x-eib': M,
        'A_morph-gls-en': G,
      },
      top: OS,
    },
  ],
  [
    'github-eaf/gisly__evenki_tsakorpus2',
    {
      table: {
        sentFon: S,
        ev: OS,
        fonWord: W,
        fon: M,
        gl: G,
        fonConcat: OUT,
        glConcat: OUT,
        fon_old: OUT,
        gl_old: OUT,
      },
      top: OS,
    },
  ],
  [
    'raw/github/lalsnivts_evenki_corpus',
    {
      table: {
        ev: S,
        ev1: S,
        fonWord: W,
        fon: M,
        gl: G,
        fon_old: OUT,
        gl_old: OUT,
        pos: OM,
        morph_type: B.MORPHEME_TYPE,
        linguist: OD,
      },
      top: OS,
    },
  ],
  [
    'github-eaf/LAAC-LSCP__ChildProject',
    { table: { code_num_periodic: OUT, 'Remember-me': OUT }, top: S },
  ],
  ['github-eaf/LingViewOrg__AAOH_LV_edit', { table: { Features: OD, default: OUT }, top: S }],
  [
    'github-eaf/MichinoriShimoji__eaftox',
    {
      table: {
        text: S,
        text0: S,
        text1: S,
        morph: W,
        gloss: OW,
        pos: OW,
        trans: OS,
        translation: OS,
      },
      top: OS,
    },
  ],
  [
    'github-eaf/necrose99__Myaamia',
    {
      table: {
        ref: S,
        orth: W,
        morph: M,
        gloss: G,
        'Transcription-MIA': S,
        'Phoneme-MIA': OS,
        'Gloss-EN': OS,
        psych: OUT,
      },
      top: OS,
    },
  ],
  [
    'github-eaf/olesar__lingdata',
    { table: { text: S, token: W, pos: OW, transl: OS, gestType: OUT, gestComment: OUT }, top: OS },
  ],
  ['github-eaf/paul-shannon__slexil2', { table: { utterance: S, italianSpeech: S }, top: OS }],
  [
    'github-eaf/robertostling__ud-swl',
    {
      table: {
        'Översättning S1': S,
        'Översättning S2': S,
        'Glosa_DH S1': W,
        'Glosa_DH S2': W,
      },
      top: OS,
    },
  ],
  [
    'github-eaf/RobotsMali-AI__jeli-asr',
    {
      table: {
        transcribe: S,
        trancrip: S,
        'Trancrip 2': S,
        transcribe2: S,
        '@Ref': OUT,
        '@Ref 2': OUT,
        default: OUT,
      },
      top: OS,
    },
  ],
  [
    'raw/github/dopefishh_pympi',
    {
      table: {
        text: S,
        'words-symsub': W,
        'words-timesub': OUT,
        gestures: OS,
        gest_included: OS,
        'words-pos': OW,
      },
      top: OS,
    },
  ],
  [
    'raw/github/neocl_speach',
    {
      table: { 'Person1 (Utterance)': S, 'R004 (Utterance)': S, Story: S },
      top: OS,
    },
  ],
  ['raw/github/ropensci_phonfieldwork (eaf)', { table: { intervals: S }, top: OS }],
  ['raw/github/ropensci_phonfieldwork (TextGrid)', { table: { labels: S }, top: OS }],
  ['raw/github/kylebgorman_textgrid', { table: { word: S, phone: W, mute: OUT }, top: OS }],
  [
    'raw/github/timmahrt_praatIO',
    {
      table: {
        phrase: S,
        bob: S,
        mary: S,
        sarah: S,
        word: W,
        '"word"': W,
        words: W,
        phone: M,
        phons: M,
      },
      top: OS,
    },
  ],
  ['raw/zenodo/10670864-lse-radis', { table: { Ref: S, MD_Glosa: W, MI_Glosa: W }, top: OS }],
  ['raw/zenodo/8432340-luganda', { table: { ref: OUT, tx: S, mb: M, ge: G, nt: OS }, top: OS }],
  [
    'raw/zenodo/8119302-rinco',
    {
      table: {
        ID: OUT,
        Text: S,
        Words: W,
        Paragraph: OUT,
        Utterance: S,
        Word: W,
        'Full-text': OD,
        'Full Text': OD,
        'ID-low': OUT,
        Transcribe: OS,
        Voice: OS,
        Accent: OS,
        Type1: OS,
        Type2: OS,
        Comments: OS,
      },
      top: OS,
    },
  ],
  // No utterance tier: each word a sentence, each phoneme a word, the only
  // setup that imports anything from a word and phone alignment.
  [
    'raw/zenodo/7499098-ljspeech-grids',
    { table: { words: S, phonemes: W, transcription: M }, top: OS },
  ],
];

const filesUnder = (dir, re) => {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (re.test(name)) out.push(p);
    }
  };
  walk(dir);
  return out;
};
const EAF = /\.eaf$/i;
const TG = /\.textgrid$/i;

/** The corpora, each `{id, files}`: every .eaf and TextGrid of realdata but `runs` and `repros`. */
export function corpora(root = REALDATA) {
  const list = [];
  const both = (id, dir) => {
    const eafs = filesUnder(dir, EAF);
    const tgs = filesUnder(dir, TG);
    if (eafs.length && tgs.length) {
      list.push({ id: `${id} (eaf)`, files: eafs });
      list.push({ id: `${id} (TextGrid)`, files: tgs });
    } else if (eafs.length) list.push({ id, files: eafs });
    else if (tgs.length) list.push({ id, files: tgs });
  };
  // DoReCo samples: one upload per language (doreco_<glottocode>_...).
  const byLanguage = new Map();
  for (const p of filesUnder(join(root, 'doreco-eaf'), EAF)) {
    const lang = p.split('/').pop().split('_')[1];
    if (!byLanguage.has(lang)) byLanguage.set(lang, []);
    byLanguage.get(lang).push(p);
  }
  for (const [lang, files] of byLanguage) list.push({ id: `doreco-eaf/${lang}`, files });
  for (const lang of readdirSync(join(root, 'raw/doreco-more')).sort()) {
    both(`doreco-more/${lang}`, join(root, 'raw/doreco-more', lang));
  }
  both('doreco-sout2856-core', join(root, 'raw/local/doreco-sout2856-core'));
  for (const repo of readdirSync(join(root, 'github-eaf')).sort()) {
    const dir = join(root, 'github-eaf', repo);
    if (statSync(dir).isDirectory()) both(`github-eaf/${repo}`, dir);
  }
  for (const repo of readdirSync(join(root, 'raw/github')).sort()) {
    both(`raw/github/${repo}`, join(root, 'raw/github', repo));
  }
  for (const set of ['10670864-lse-radis', '8432340-luganda', '7499098-ljspeech-grids']) {
    both(`raw/zenodo/${set}`, join(root, 'raw/zenodo', set));
  }
  const rinco = join(root, 'raw/zenodo/8119302-rinco/x/INTON-EAF');
  for (const part of readdirSync(rinco).sort()) {
    if (statSync(join(rinco, part)).isDirectory())
      both(`raw/zenodo/8119302-rinco/${part}`, join(rinco, part));
  }
  return list.filter((c) => c.files.length);
}

const tableOf = (id) => {
  const hit = TABLES.find(([prefix]) => id === prefix || id.startsWith(prefix));
  if (hit) return hit[1];
  return { table: {}, top: OS };
};

const LEVEL_FIELD = {
  [S]: OS,
  [OS]: OS,
  [W]: OW,
  [OW]: OW,
  [B.SPELLING]: OW,
  [M]: OM,
  [G]: OM,
  [OM]: OM,
  [B.ONCE_PER_ENTRY]: OM,
  [B.MORPHEME_TYPE]: OM,
  [OD]: OD,
};

/**
 * The settings of one corpus from its parsed files: Map<tier key, {becomes, field}>.
 * Every tier of every file has a setting.
 */
export function naturalSettings(corpusId, files) {
  const { table, top, dorecoPs } = tableOf(corpusId);
  // Per key: its row name, whether it has a value, and its parents' keys
  // by count.
  const names = new Map();
  for (const f of files) {
    const byId = new Map();
    for (const t of f.tiers) if (!byId.has(t.id)) byId.set(t.id, t);
    for (const t of f.tiers) {
      const key = tierKeyOf(f, t);
      if (!names.has(key))
        names.set(key, { name: tierNameOf(t).name, filled: false, parents: new Map() });
      const n = names.get(key);
      if (t.annotations.some((a) => String(a.value ?? '').trim())) n.filled = true;
      const p = t.parentRef ? byId.get(t.parentRef) : null;
      const pn = p ? tierKeyOf(f, p) : '';
      n.parents.set(pn, (n.parents.get(pn) ?? 0) + 1);
    }
  }
  const hasMorphemes = [...names.values()].some((n) => n.name === 'mb@' && n.filled);
  // A table names a tier as its files name it: the row "x@" of the tiers
  // "x@speaker" by "x" where the table has no "x@".
  const entry = (name) =>
    Object.prototype.hasOwnProperty.call(table, name)
      ? name
      : name.endsWith('@') && Object.prototype.hasOwnProperty.call(table, name.slice(0, -1))
        ? name.slice(0, -1)
        : null;
  const chosen = new Map();
  const choose = (key, depth = 0) => {
    if (chosen.has(key)) return chosen.get(key);
    const name = names.get(key)?.name ?? key;
    let becomes;
    if (entry(name) != null) becomes = table[entry(name)];
    else if (dorecoPs && name === 'ps@' && files.every((f) => f.textGrid)) {
      becomes = hasMorphemes ? OM : OW;
    } else {
      const n = names.get(key);
      if (!n || !n.filled) becomes = OUT;
      else {
        const [parent] = [...n.parents].sort((x, y) => y[1] - x[1])[0];
        if (!parent || depth > 20) becomes = top;
        else {
          const pb = choose(parent, depth + 1);
          becomes = pb === OUT ? OUT : LEVEL_FIELD[pb];
        }
      }
    }
    chosen.set(key, becomes);
    return becomes;
  };
  const settings = new Map();
  for (const [key, n] of names) settings.set(key, { becomes: choose(key), field: n.name });
  return settings;
}
