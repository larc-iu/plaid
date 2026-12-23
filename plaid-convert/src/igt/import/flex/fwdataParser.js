// FLEx .fwdata parser — streaming pass over the FieldWorks LCM XML that keeps
// only the object classes the IGT import needs, then assembles a neutral IR.
//
// The fwdata format is a flat list of <rt class="..." guid="..."> elements
// cross-referenced by guid (ownership via ownerguid + <objsur t="o">, plain
// references via <objsur t="r">). A 60MB file is mostly scripture-checking
// noise (ChkRef etc.), so we filter by class during the stream and never
// hold the full document tree.
//
// All strings are normalized to NFC here (FieldWorks historically stores NFD;
// plaid projects want NFC so later hand-typed text matches imported forms).
// Segment BeginOffsets are translated into NFC space and remain UTF-16 code
// units relative to their paragraph; buildDocuments converts to code points.

import { byCodePoint, byFolded } from '../../view/order.js';
import { SaxesParser } from 'saxes';
import { FormatError, message } from '../../../messages.js';

/** rt classes retained during the streaming pass. */
const KEEP_CLASSES = new Set([
  'LangProject',
  'Text',
  'CmMediaURI',
  'StText',
  'StTxtPara',
  'Segment',
  'Note',
  'WfiWordform',
  'WfiAnalysis',
  'WfiGloss',
  'WfiMorphBundle',
  'PunctuationForm',
  'LexEntry',
  'LexEntryRef',
  'LexEntryType',
  'LexEntryInflType',
  'LexSense',
  'LexExampleSentence',
  'CmTranslation',
  'MoStemAllomorph',
  'MoAffixAllomorph',
  'MoStemMsa',
  'MoInflAffMsa',
  'MoDerivAffMsa',
  'MoUnclassifiedAffixMsa',
  'PartOfSpeech',
  'MoMorphType',
  'CmPossibility',
  'CmAgent',
  'CmAgentEvaluation',
  // The notebook record behind a text's Info tab, and the people, places and
  // categories its fields point at.
  'RnGenericRec',
  'RnRoledPartic',
  'CmPerson',
  'CmLocation',
  'CmAnthroItem',
]);

const nfc = (s) => (s == null ? s : s.normalize('NFC'));

// --- lightweight tree helpers (nodes: {tag, attrs, children, text}) ---------

const child = (n, tag) => n?.children.find((c) => c.tag === tag) ?? null;
const refGuids = (n, tag) =>
  child(n, tag)
    ?.children.filter((c) => c.tag === 'objsur')
    .map((c) => c.attrs.guid) ?? [];
const refGuid = (n, tag) => refGuids(n, tag)[0] ?? null;
const valAttr = (n, tag) => child(n, tag)?.attrs.val ?? null;

/** <X><AUni ws="en">text</AUni>…</X> → {en: 'text', …} (NFC), or null. */
function multiUni(n, tag) {
  const el = child(n, tag);
  if (!el) return null;
  const out = {};
  for (const a of el.children) {
    if (a.tag === 'AUni' && a.text.trim() !== '') out[a.attrs.ws] = nfc(a.text);
  }
  return Object.keys(out).length ? out : null;
}

const runText = (el) =>
  el.children
    .filter((c) => c.tag === 'Run')
    .map((c) => c.text)
    .join('');

// The writing system most of a string is written in, by characters (the first
// of a tie), or null.
function wsOf(el) {
  const sizes = new Map();
  for (const r of el?.children ?? []) {
    if (r.tag !== 'Run' || !r.attrs.ws) continue;
    sizes.set(r.attrs.ws, (sizes.get(r.attrs.ws) ?? 0) + r.text.trim().length);
  }
  return [...sizes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/** <X><AStr ws="en"><Run …>text</Run>…</AStr>…</X> → {en: 'text', …} (NFC), or null. */
function multiStr(n, tag) {
  const el = child(n, tag);
  if (!el) return null;
  const out = {};
  for (const a of el.children) {
    if (a.tag !== 'AStr') continue;
    const t = runText(a);
    if (t.trim() !== '') out[a.attrs.ws] = nfc(t);
  }
  return Object.keys(out).length ? out : null;
}

/** <X><Str><Run …>text</Run>…</Str></X> → 'text' (NFC, runs concatenated), or null. */
function str(n, tag) {
  const el = child(child(n, tag), 'Str');
  return el ? nfc(runText(el)) : null;
}

// A FLEx date (GenDate) as text: the digits YYYYMMDDP, a month or day not
// known 00, and a leading "-" for BC. Null for an empty one. P says how exact
// the date is and is not read: real files show only 1, on whole dates, so
// which digit means before, about or after is not known here.
function dateText(val) {
  const m = /^(-?)(\d{1,5})(\d\d)(\d\d)\d$/.exec(val);
  if (!m || !Number(m[2])) return null;
  const [, bc, year, month, day] = m;
  const known = [year.padStart(4, '0'), month, day];
  while (known.at(-1) === '00') known.pop();
  return `${known.join('-')}${bc ? ' BC' : ''}`;
}

/**
 * <Custom name="Plural"><Str>…</Str></Custom> values on an object →
 * {name: value}, or null: {ws: text} for a field that holds a text in each
 * writing system (AStr / AUni), and a string for one that names none (Str, or
 * the val attribute of a date or number). Reference-typed custom fields
 * (objsur) are skipped. `types` is each field's type by name: FLEx writes 0
 * for a date or a number nobody filled.
 */
function customValues(n, types) {
  let out = null;
  for (const c of n.children) {
    if (c.tag !== 'Custom' || !c.attrs.name) continue;
    let value = null;
    const strEl = child(c, 'Str');
    if (strEl) value = nfc(runText(strEl));
    else if (c.attrs.val != null) {
      const type = types.get(c.attrs.name);
      if (type === 'GenDate') value = dateText(c.attrs.val);
      else if (type !== 'Integer' || c.attrs.val !== '0') value = c.attrs.val;
    } else value = multiAnyOf(c);
    if (value != null && (typeof value !== 'string' || value.trim() !== '')) {
      (out ??= {})[c.attrs.name] = value;
    }
  }
  return out;
}

/** The multilingual value of one element: its <AUni ws=…>/<AStr ws=…> children → {ws: text}, or null. */
function multiAnyOf(el) {
  const out = {};
  for (const a of el.children) {
    let t = null;
    let ws = a.attrs.ws;
    if (a.tag === 'AUni') t = a.text;
    else if (a.tag === 'AStr') t = runText(a);
    else if (a.tag === 'Str') {
      // A MONOLINGUAL field (ScientificName, Source, …): one <Str> whose
      // writing system sits on its runs rather than on the field. Without
      // this branch such a field is invisible: it is not a <Custom> (which
      // customValues() reads, Str included) and not one of the handled tags,
      // so extraFields is its only route in and it found nothing to read.
      t = runText(a);
      ws = a.children.find((r) => r.attrs.ws)?.attrs.ws ?? ws;
    }
    if (t != null && t.trim() !== '' && ws) out[ws] = nfc(t);
  }
  return Object.keys(out).length ? out : null;
}

/**
 * The other multilingual string fields on an object (Comment, GeneralNote,
 * SocioLinguisticsNote, LiteralMeaning, …): {FieldName: {ws: text}} or null.
 * Generic on purpose: anything with AUni/AStr children counts, so a field we
 * never heard of still reaches the import screen. `skip` names the fields
 * handled elsewhere; custom fields go through customValues.
 */
function extraFields(n, skip) {
  let out = null;
  for (const c of n.children) {
    if (c.tag === 'Custom' || skip.has(c.tag)) continue;
    const m = multiAnyOf(c);
    if (m) (out ??= {})[c.tag] = m;
  }
  return out;
}
const ENTRY_HANDLED = new Set(['CitationForm']);
const SENSE_HANDLED = new Set(['Gloss', 'Definition']);

// --- streaming pass ---------------------------------------------------------

// Classes the import never reads, counted (never kept) so that a conversion
// can say how many of each the file held: see `unread` in parseFwdata.
const UNREAD_CLASSES = new Set([
  'LexPronunciation',
  'LexEtymology',
  'ReversalIndexEntry',
  'CmPicture',
  'LexReference',
  'DsConstChart',
  'CmFile',
]);

/**
 * Single pass over the XML. Returns {version, byGuid, byClass, customFields,
 * unreadClasses}. byGuid/byClass hold raw element trees for KEEP_CLASSES rt
 * elements only, and unreadClasses the number of rt elements of each of
 * UNREAD_CLASSES.
 */
function streamCollect(xml) {
  const parser = new SaxesParser();
  const byGuid = new Map();
  const byClass = new Map();
  const customFields = [];
  const unreadClasses = new Map();
  let version = null;
  let depth = 0;
  let capture = null; // root node of the rt currently being captured
  let stack = [];

  parser.on('error', (e) => {
    throw new FormatError(message('fwdata XML parse error: {reason}', { reason: e.message }));
  });
  parser.on('opentag', (node) => {
    depth += 1;
    if (capture) {
      const n = { tag: node.name, attrs: node.attributes, children: [], text: '' };
      stack[stack.length - 1].children.push(n);
      stack.push(n);
      return;
    }
    if (depth === 1) {
      version = node.attributes.version ?? null;
    } else if (depth === 2) {
      if (node.name === 'rt' && UNREAD_CLASSES.has(node.attributes.class)) {
        const cls = node.attributes.class;
        unreadClasses.set(cls, (unreadClasses.get(cls) ?? 0) + 1);
      } else if (node.name === 'rt' && KEEP_CLASSES.has(node.attributes.class)) {
        capture = { tag: 'rt', attrs: node.attributes, children: [], text: '' };
        stack = [capture];
      } else if (node.name === 'AdditionalFields') {
        capture = { tag: 'AdditionalFields', attrs: {}, children: [], text: '' };
        stack = [capture];
      }
    }
  });
  parser.on('text', (t) => {
    if (capture && stack.length) stack[stack.length - 1].text += t;
  });
  parser.on('closetag', () => {
    depth -= 1;
    if (!capture) return;
    stack.pop();
    if (stack.length === 0) {
      if (capture.tag === 'AdditionalFields') {
        for (const c of capture.children) {
          if (c.tag === 'CustomField') customFields.push({ ...c.attrs });
        }
      } else {
        const cls = capture.attrs.class;
        byGuid.set(capture.attrs.guid, capture);
        if (!byClass.has(cls)) byClass.set(cls, []);
        byClass.get(cls).push(capture);
      }
      capture = null;
    }
  });

  parser.write(xml).close();
  return { version, byGuid, byClass, customFields, unreadClasses };
}

// --- IR assembly -------------------------------------------------------------

/** Pick the English value of a multilingual map, else the first value. */
export const pickEn = (m) => (m == null ? null : (m.en ?? Object.values(m)[0] ?? null));

/**
 * A category's name in the writing system the import reads them in, else its
 * first name: one name a category, and none is lost for lacking that one.
 */
export const posName = (pos, posWs) => pos?.[posWs] ?? Object.values(pos ?? {})[0] ?? null;

/**
 * Parse a .fwdata XML string into the neutral FLEx IR.
 *
 * Returns {
 *   version, writingSystems: {vernacular, analysis},
 *   wsUsage: {wordForms, wordGloss, morphGloss, freeTranslation, literalTranslation, note},
 *   posWss, posWs, texts, lexicon, lexiconFields, customFields,
 *   customFieldsLeftOut, warnings, unread
 * }
 */
export function parseFwdata(xml) {
  const { version, byGuid, byClass, customFields, unreadClasses } = streamCollect(xml);
  const warnings = [];
  const cls = (name) => byClass.get(name) ?? [];
  const get = (guid, why) => {
    const n = guid == null ? null : byGuid.get(guid);
    if (guid != null && !n && why)
      warnings.push(message('missing {kind} object {guid}', { kind: why, guid }));
    return n ?? null;
  };

  // A segment FLEx took from ELAN (or that was aligned in FLEx) keeps its
  // place in a recording: times in milliseconds, and the recording as a
  // CmMediaURI holding the path on the machine the project was made on. Only
  // the file's NAME travels: the import matches it to a file the user picks
  // and keeps nothing else of it.
  const uni = (n, tag) => child(child(n, tag), 'Uni')?.text?.trim() || null;
  const segmentTime = (seg) => {
    const begin = Number(uni(seg, 'BeginTimeOffset'));
    const end = Number(uni(seg, 'EndTimeOffset'));
    const uri = uni(get(refGuid(seg, 'MediaURI'), null), 'MediaURI');
    const out = {};
    if (
      Number.isFinite(begin) &&
      Number.isFinite(end) &&
      uni(seg, 'BeginTimeOffset') &&
      end > begin
    ) {
      out.timeBeginMs = begin;
      out.timeEndMs = end;
    }
    if (uri) out.mediaName = uri.split(/[\\/]/).pop();
    return out;
  };

  // Writing systems (space-separated ws-tag lists on the language project)
  const lp = cls('LangProject')[0] ?? null;
  const wsList = (tag, fallbackTag) => {
    const el = child(child(lp, tag), 'Uni') ?? child(child(lp, fallbackTag), 'Uni');
    return el?.text ? el.text.trim().split(/\s+/) : [];
  };
  const writingSystems = {
    vernacular: wsList('CurVernWss', 'VernWss'),
    analysis: wsList('CurAnalysisWss', 'AnalysisWss'),
  };

  const customTypes = (cl) =>
    new Map(customFields.filter((f) => f.class === cl).map((f) => [f.name, f.type]));
  const entryCustom = customTypes('LexEntry');
  const senseCustom = customTypes('LexSense');

  // Shared lookups
  // A category is ONE object with a name in each analysis writing system, so
  // its label is kept per writing system and the import reads the one it is
  // told to, as a .flextext's repeated `pos` items are. FLEx shows the
  // abbreviation in interlinear and the name where there is no abbreviation.
  const posWsSeen = new Set();
  const posAbbrev = (guid) => {
    const p = get(guid, guid && 'PartOfSpeech');
    if (!p) return null;
    const out = {};
    for (const m of [multiUni(p, 'Name'), multiUni(p, 'Abbreviation')]) {
      for (const [ws, v] of Object.entries(m ?? {})) if (v) out[ws] = v;
    }
    if (!Object.keys(out).length) return null;
    for (const ws of Object.keys(out)) posWsSeen.add(ws);
    return out;
  };
  const morphTypeName = (guid) => {
    const m = guid == null ? null : byGuid.get(guid);
    return m ? pickEn(multiUni(m, 'Name')) : null;
  };
  const msaPos = (guid) => {
    const msa = guid == null ? null : byGuid.get(guid);
    if (!msa) return null;
    const own = refGuid(msa, 'PartOfSpeech');
    const from = posAbbrev(refGuid(msa, 'FromPartOfSpeech'));
    const to = posAbbrev(refGuid(msa, 'ToPartOfSpeech'));
    if (own || !from || !to) return own ? posAbbrev(own) : (to ?? from);
    // A derivational affix makes one category of another, which FLEx writes
    // "v>n", in each writing system that names both.
    const both = Object.keys(to).filter((ws) => from[ws]);
    return both.length ? Object.fromEntries(both.map((ws) => [ws, `${from[ws]}>${to[ws]}`])) : to;
  };
  // Human approval: a WfiAnalysis is human-approved when its Evaluations
  // include the "Approves" evaluation of an agent with Human=true (FLEx keeps
  // parser opinions — M3Parser/HCParser — as separate non-human agents).
  // FLEx keeps parser opinions (M3Parser, HCParser, and the "Computer" agent)
  // as separate non-human agents, each owning an Approves evaluation that an
  // analysis references. Both sets are read: the human one says whether a
  // person stands behind the analysis, the machine one says WHICH parser
  // proposed it, which rides along in the provenance source.
  const humanApproves = new Set();
  const machineApproves = new Map(); // evaluation guid -> agent name
  for (const agent of cls('CmAgent')) {
    const ev = refGuid(agent, 'Approves');
    if (!ev) continue;
    if (String(child(agent, 'Human')?.attrs.val).toLowerCase() === 'true') humanApproves.add(ev);
    else machineApproves.set(ev, pickEn(multiUni(agent, 'Name')) ?? null);
  }
  const isHumanApproved = (analysis) =>
    refGuids(analysis, 'Evaluations').some((g) => humanApproves.has(g));
  // Sorted and de-duplicated, so the same project always yields the same
  // source string.
  const machineAgentsOf = (analysis) =>
    [
      ...new Set(
        refGuids(analysis, 'Evaluations')
          .map((g) => machineApproves.get(g))
          .filter(Boolean),
      ),
    ].sort(byCodePoint);

  // Allomorphs: MoStemAllomorph + MoAffixAllomorph, owner is the LexEntry
  const allomorphs = new Map();
  for (const a of [...cls('MoStemAllomorph'), ...cls('MoAffixAllomorph')]) {
    allomorphs.set(a.attrs.guid, {
      forms: multiUni(a, 'Form'),
      morphType: morphTypeName(refGuid(a, 'MorphType')),
      entryGuid: a.attrs.ownerguid ?? null,
    });
  }

  // Variants and complex forms. A LexEntryRef is OWNED by the entry that IS
  // the variant (RefType 0) or the complex form (RefType 1); its
  // ComponentLexemes point at the entries or senses it varies, or is built
  // from. Its type ("Dialectal Variant", "Compound") is a LexEntryType, or a
  // LexEntryInflType for an irregularly inflected form ("Plural", "Past").
  const entryTypeName = (guid) => {
    const t = guid == null ? null : byGuid.get(guid);
    return t ? (pickEn(multiUni(t, 'Name')) ?? pickEn(multiUni(t, 'Abbreviation'))) : null;
  };
  const entryRefsByOwner = new Map();
  for (const r of cls('LexEntryRef')) {
    const owner = r.attrs.ownerguid ?? null;
    const components = refGuids(r, 'ComponentLexemes');
    if (!owner || !components.length) continue;
    const variant = String(valAttr(r, 'RefType') ?? '0') === '0';
    const types = refGuids(r, variant ? 'VariantEntryTypes' : 'ComplexEntryTypes')
      .map(entryTypeName)
      .filter(Boolean);
    if (!entryRefsByOwner.has(owner)) entryRefsByOwner.set(owner, []);
    entryRefsByOwner.get(owner).push({ variant, components, types });
  }

  // ws usage tracking (drives which fields/orthographies the import offers)
  const usage = {
    wordForms: new Set(),
    wordGloss: new Set(),
    morphGloss: new Set(),
    freeTranslation: new Set(),
    literalTranslation: new Set(),
    note: new Set(),
    lexGloss: new Set(),
    lexDefinition: new Set(),
  };
  const track = (set, m) => {
    for (const ws of Object.keys(m ?? {})) set.add(ws);
  };
  // The other lexicon fields that carry values, name → how many entries /
  // senses have one and in which writing systems (the import screen lists
  // these as opt-in fields).
  const lexFieldStats = new Map();
  const noteExtra = (level, extra) => {
    for (const [name, m] of Object.entries(extra ?? {})) {
      let st = lexFieldStats.get(name);
      if (!st) lexFieldStats.set(name, (st = { name, entries: 0, senses: 0, wss: new Set() }));
      st[level] += 1;
      for (const ws of Object.keys(m)) st.wss.add(ws);
    }
  };

  // Senses (entries may own subsenses recursively)
  const exampleOf = (guid) => {
    const ex = get(guid, 'LexExampleSentence');
    if (!ex) return null;
    const text = multiStr(ex, 'Example');
    if (!text) return null; // FLEx keeps empty example shells around
    const translations = refGuids(ex, 'Translations')
      .map((g) => multiStr(get(g, 'CmTranslation'), 'Translation'))
      .filter(Boolean);
    return { text, translations };
  };
  // Memoized: every morph bundle in the texts resolves its sense through here.
  const senseCache = new Map();
  const senseOf = (guid) => {
    if (senseCache.has(guid)) return senseCache.get(guid);
    const s = get(guid, 'LexSense');
    if (!s) return null;
    const examples = refGuids(s, 'Examples').map(exampleOf).filter(Boolean);
    const sense = {
      guid,
      gloss: multiUni(s, 'Gloss'),
      definition: multiStr(s, 'Definition'),
      pos: msaPos(refGuid(s, 'MorphoSyntaxAnalysis')),
      custom: customValues(s, senseCustom),
      extra: extraFields(s, SENSE_HANDLED),
      examples,
    };
    senseCache.set(guid, sense);
    return sense;
  };

  // An irregularly inflected form ("men", a Plural variant of "man") is
  // glossed as its base with what the variant type adds ("man.pl"), in each
  // writing system the type says it in.
  const inflectedGloss = (gloss, typeGuid) => {
    const type = gloss && typeGuid ? byGuid.get(typeGuid) : null;
    if (!type) return gloss;
    const before = multiUni(type, 'GlossPrepend');
    const after = multiUni(type, 'GlossAppend');
    return Object.fromEntries(
      Object.entries(gloss).map(([ws, g]) => [ws, `${before?.[ws] ?? ''}${g}${after?.[ws] ?? ''}`]),
    );
  };

  // Morpheme bundles
  const bundleOf = (guid) => {
    const b = get(guid, 'WfiMorphBundle');
    if (!b) return null;
    const allo = refGuid(b, 'Morph') ? allomorphs.get(refGuid(b, 'Morph')) : null;
    const senseGuid = refGuid(b, 'Sense');
    const sense = senseGuid ? senseOf(senseGuid) : null;
    // The allomorph the bundle points to is the form FLEx shows and exports.
    // The bundle's own string is what was typed once, read where the
    // allomorph has no form in that writing system.
    const typed = multiStr(b, 'Form');
    const forms = typed || allo?.forms ? { ...typed, ...allo?.forms } : null;
    const gloss = inflectedGloss(sense?.gloss ?? null, refGuid(b, 'InflType'));
    track(usage.morphGloss, gloss);
    return {
      forms,
      gloss,
      pos: msaPos(refGuid(b, 'Msa')) ?? sense?.pos ?? null,
      morphType: allo?.morphType ?? null,
      senseGuid,
      entryGuid: allo?.entryGuid ?? null,
    };
  };

  // A segment analysis ref → word or punctuation item. A word's `surface` is
  // its form in the writing system of the paragraph it is in, where it has one:
  // FLEx keeps a word's form in each writing system, and the text holds one.
  const analysisItem = (guid, ws) => {
    const n = get(guid, 'segment analysis');
    if (!n) return null;
    const kind = n.attrs.class;
    if (kind === 'PunctuationForm') return { kind: 'punct', form: str(n, 'Form') ?? '' };
    let gloss = null;
    let analysis = null;
    let wordform;
    if (kind === 'WfiGloss') {
      gloss = multiUni(n, 'Form');
      analysis = get(n.attrs.ownerguid, 'WfiAnalysis');
      wordform = analysis && get(analysis.attrs.ownerguid, 'WfiWordform');
    } else if (kind === 'WfiAnalysis') {
      analysis = n;
      wordform = get(n.attrs.ownerguid, 'WfiWordform');
    } else if (kind === 'WfiWordform') {
      wordform = n;
    } else {
      warnings.push(message('unexpected analysis class {kind} ({guid})', { kind, guid }));
      return null;
    }
    if (!wordform) return null;
    const forms = multiUni(wordform, 'Form');
    track(usage.wordForms, forms);
    track(usage.wordGloss, gloss);
    return {
      kind: 'word',
      forms,
      ...(forms?.[ws] != null && { surface: forms[ws] }),
      gloss,
      pos: analysis ? posAbbrev(refGuid(analysis, 'Category')) : null,
      // human-approved analysis vs a morphological-parser guess the user
      // never confirmed in FLEx — drives provenance on everything the analysis
      // produced (the link, the glosses, the segmentation)
      approved: analysis ? isHumanApproved(analysis) : false,
      // Which FLEx agent proposed it, for the provenance source. Empty when a
      // person entered the analysis by hand, since no parser evaluated it.
      machineAgents: analysis ? machineAgentsOf(analysis) : [],
      morphemes: analysis ? refGuids(analysis, 'MorphBundles').map(bundleOf).filter(Boolean) : null,
    };
  };

  // The lower half of a text's Info tab: a notebook record (RnGenericRec) that
  // names the text it belongs to. FLEx shows five of its fields there —
  // Researchers, Sources, Participants, Locations, Anthropology Categories
  // (Configuration/Parts/Notebook.fwlayout, layout "TextInfoFields") — and a
  // text that has never been given one simply has no record.
  const personName = (guid) => pickEn(multiUni(get(guid, 'CmPerson'), 'Name'));
  const possibilityName = (guid) => {
    const p = get(guid, guid && 'possibility');
    return p ? (pickEn(multiUni(p, 'Name')) ?? pickEn(multiUni(p, 'Abbreviation'))) : null;
  };
  const notebookByText = new Map();
  for (const rec of cls('RnGenericRec')) {
    const textGuid = refGuid(rec, 'Text');
    if (!textGuid) continue;
    // Participants are grouped by role: each RnRoledPartic the record owns
    // holds the people who played one role, and the group with no role is the
    // plain list FLEx shows when nobody has been given one.
    const participants = refGuids(rec, 'Participants')
      .map((g) => get(g, 'RnRoledPartic'))
      .filter(Boolean)
      .map((rp) => ({
        role: possibilityName(refGuid(rp, 'Role')),
        people: refGuids(rp, 'Participants').map(personName).filter(Boolean),
      }))
      .filter((rp) => rp.people.length);
    notebookByText.set(textGuid, {
      researchers: refGuids(rec, 'Researchers').map(personName).filter(Boolean),
      // The record's own Sources: the people the information came from, not
      // the text's Source string.
      sources: refGuids(rec, 'Sources').map(personName).filter(Boolean),
      participants,
      locations: refGuids(rec, 'Locations').map(possibilityName).filter(Boolean),
      anthroCodes: refGuids(rec, 'AnthroCodes').map(possibilityName).filter(Boolean),
    });
  }

  // Texts → paragraphs → segments
  const texts = [];
  for (const t of cls('Text')) {
    const stText = get(refGuid(t, 'Contents'), null);
    const paragraphs = [];
    for (const pGuid of stText ? refGuids(stText, 'Paragraphs') : []) {
      const p = get(pGuid, 'StTxtPara');
      if (!p) continue;
      const rawContent = str(p, 'Contents') ?? '';
      // str() already returns NFC; recover raw for offset translation only if needed
      const contentStr = child(child(p, 'Contents'), 'Str');
      const rawForOffsets = runText(contentStr ?? { children: [] });
      const ws = wsOf(contentStr);
      // Decomposed once a paragraph, not once a segment: a paragraph of a
      // thousand segments otherwise decomposes its whole text a thousand times.
      const decomposedForOffsets = rawForOffsets.normalize('NFD');
      const segments = [];
      for (const sGuid of refGuids(p, 'Segments')) {
        const s = get(sGuid, 'Segment');
        if (!s) continue;
        const rawBegin = Number(valAttr(s, 'BeginOffset') ?? 0);
        // FLEx computes offsets on NFD strings (LCM works in NFD internally)
        // even though fwdata serializes text as NFC — e.g. "й" counts as 2
        // units in BeginOffset but is 1 char in the stored Contents. Take the
        // prefix in NFD space, then measure it in NFC space.
        const beginOffset = nfc(decomposedForOffsets.slice(0, rawBegin)).length;
        const freeTranslation = multiStr(s, 'FreeTranslation');
        const literalTranslation = multiStr(s, 'LiteralTranslation');
        const notes = refGuids(s, 'Notes')
          .map((g) => multiStr(get(g, 'Note'), 'Content'))
          .filter(Boolean);
        track(usage.freeTranslation, freeTranslation);
        track(usage.literalTranslation, literalTranslation);
        for (const note of notes) track(usage.note, note);
        segments.push({
          guid: sGuid,
          beginOffset,
          ...segmentTime(s),
          freeTranslation,
          literalTranslation,
          notes,
          analyses: refGuids(s, 'Analyses')
            .map((g) => analysisItem(g, ws))
            .filter(Boolean),
        });
      }
      paragraphs.push({
        guid: pGuid,
        ws,
        content: rawContent,
        parseIsCurrent: valAttr(p, 'ParseIsCurrent') === 'True',
        segments,
      });
    }
    texts.push({
      guid: t.attrs.guid,
      names: multiUni(t, 'Name'),
      abbreviations: multiUni(t, 'Abbreviation'),
      source: multiStr(t, 'Source'),
      description: multiStr(t, 'Description'),
      genres: refGuids(t, 'Genres')
        .map((g) => pickEn(multiUni(byGuid.get(g), 'Name')))
        .filter(Boolean),
      notebook: notebookByText.get(t.attrs.guid) ?? null,
      paragraphs,
    });
  }

  // Lexicon: every entry, senses flattened (subsenses included, depth-first),
  // plus the variant / complex-form references the entry owns.
  // Each sense keeps the FLEx structure it came from: `parentSense` is the
  // guid of the sense that owns it (null for an entry's own senses) and
  // `senseIndex` its place among its siblings, so an import that wants the
  // sense tree can rebuild it.
  const lexicon = [];
  for (const e of cls('LexEntry')) {
    const lf = allomorphs.get(refGuid(e, 'LexemeForm')) ?? null;
    const senses = [];
    const walkSenses = (owner, parentSense) => {
      refGuids(owner, 'Senses').forEach((sGuid, senseIndex) => {
        const sNode = get(sGuid, 'LexSense');
        if (!sNode) return;
        const s = senseOf(sGuid);
        if (s) {
          senses.push({ ...s, parentSense, senseIndex });
          track(usage.lexGloss, s.gloss);
          track(usage.lexDefinition, s.definition);
          noteExtra('senses', s.extra);
        }
        walkSenses(sNode, sGuid);
      });
    };
    walkSenses(e, null);
    const extra = extraFields(e, ENTRY_HANDLED);
    noteExtra('entries', extra);
    lexicon.push({
      guid: e.attrs.guid,
      forms: lf?.forms ?? null,
      citationForm: multiUni(e, 'CitationForm'),
      morphType: lf?.morphType ?? null,
      homograph: Number(valAttr(e, 'HomographNumber') ?? 0),
      entryRefs: entryRefsByOwner.get(e.attrs.guid) ?? [],
      custom: customValues(e, entryCustom),
      extra,
      senses,
    });
  }
  const lexiconFields = [...lexFieldStats.values()]
    .map((st) => ({ ...st, wss: [...st.wss] }))
    .sort((a, b) => b.entries + b.senses - (a.entries + a.senses) || byFolded(a.name, b.name));

  // The writing systems the categories are named in, the project's own
  // analysis order first. English is the default because a FLEx category's
  // abbreviation is usually written in it, whatever the glosses are in.
  const posWss = [
    ...writingSystems.analysis.filter((ws) => posWsSeen.has(ws)),
    ...[...posWsSeen].filter((ws) => !writingSystems.analysis.includes(ws)),
  ];

  // The custom fields of entries and senses that hold a list choice or whole
  // paragraphs, each with how many hold one: `[{name, count}]`.
  const holds = (guid) => {
    const held = byGuid.get(guid);
    if (held?.attrs.class !== 'StText') return true;
    return refGuids(held, 'Paragraphs').some((p) => {
      const contents = byGuid.has(p) && child(byGuid.get(p), 'Contents');
      const text = contents && child(contents, 'Str');
      return !!text && runText(text).trim() !== '';
    });
  };
  const leftOut = new Map();
  for (const c of [...cls('LexEntry'), ...cls('LexSense')].flatMap((n) => n.children)) {
    if (c.tag !== 'Custom' || !c.attrs.name) continue;
    if (!c.children.some((o) => o.tag === 'objsur' && holds(o.attrs.guid))) continue;
    leftOut.set(c.attrs.name, (leftOut.get(c.attrs.name) ?? 0) + 1);
  }
  const customFieldsLeftOut = [...leftOut].map(([name, count]) => ({ name, count }));

  // What the file holds that nothing here reads, counted for the review and a
  // conversion's report: allomorphs beyond the lexeme form, the senses that
  // name semantic domains or a Status, and the objects of UNREAD_CLASSES
  // (lexical relations, constituent charts, the media files of pictures and
  // pronunciations among them).
  const unread = {
    customFields: customFieldsLeftOut.reduce((n, f) => n + f.count, 0),
    allomorphs: cls('LexEntry').reduce((n, e) => n + refGuids(e, 'AlternateForms').length, 0),
    semanticDomains: cls('LexSense').filter((s) => refGuids(s, 'SemanticDomains').length).length,
    senseStatus: cls('LexSense').filter((s) => refGuid(s, 'Status')).length,
    pronunciations: unreadClasses.get('LexPronunciation') ?? 0,
    etymologies: unreadClasses.get('LexEtymology') ?? 0,
    reversals: unreadClasses.get('ReversalIndexEntry') ?? 0,
    pictures: unreadClasses.get('CmPicture') ?? 0,
    lexicalRelations: unreadClasses.get('LexReference') ?? 0,
    charts: unreadClasses.get('DsConstChart') ?? 0,
    mediaFiles: unreadClasses.get('CmFile') ?? 0,
  };

  return {
    version,
    writingSystems,
    posWss,
    posWs: posWss.includes('en') ? 'en' : (posWss[0] ?? null),
    wsUsage: Object.fromEntries(Object.entries(usage).map(([k, v]) => [k, [...v]])),
    texts,
    lexicon,
    lexiconFields,
    customFields,
    customFieldsLeftOut,
    warnings,
    unread,
  };
}
