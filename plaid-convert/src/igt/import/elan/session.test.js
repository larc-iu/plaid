import { describe, expect, it } from 'vitest';
import {
  adoptBatch,
  emptySession,
  readAnnotationFile,
  removeFile,
  sessionBuild,
  sessionProblems,
} from './session.js';
import { setRole } from '../../../../test/elanRoles.js';
import { readEaf } from './readEaf.js';
import { english } from '../../../../test/english.js';
import { ROLES } from './schema.js';
import { headerPropertiesOf, matchMediaFiles } from './buildDocuments.js';

// What the import's session holds of the files, and what it builds once the
// rows are set (the roles here as the table gives them, test/elanRoles.js).

const eaf = (tiers, { types = '' } = {}) => {
  const slots = [];
  const body = tiers
    .map((t) => {
      const anns = t.anns
        .map(([id, value, begin, end]) => {
          slots.push([`ts${slots.length + 1}`, begin], [`ts${slots.length + 2}`, end]);
          const [s1, s2] = [slots[slots.length - 2][0], slots[slots.length - 1][0]];
          return `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="${s1}" TIME_SLOT_REF2="${s2}"><ANNOTATION_VALUE>${value}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
        })
        .join('');
      return `<TIER TIER_ID="${t.id}" LINGUISTIC_TYPE_REF="u">${anns}</TIER>`;
    })
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${slots.map(([id, v]) => `<TIME_SLOT TIME_SLOT_ID="${id}" TIME_VALUE="${v}"/>`).join('')}</TIME_ORDER>
${body}<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="u" TIME_ALIGNABLE="true"/>${types}
</ANNOTATION_DOCUMENT>`;
};

// A transcription with a translation and a word tier under it, in the shape
// ELAN's own templates give.
const TREE = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="ts1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="ts2" TIME_VALUE="1000"/></TIME_ORDER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="ts1" TIME_SLOT_REF2="ts2"><ANNOTATION_VALUE>los perros</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="ft" LINGUISTIC_TYPE_REF="free" PARENT_REF="tx"><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="a2" ANNOTATION_REF="a1"><ANNOTATION_VALUE>the dogs</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="note" LINGUISTIC_TYPE_REF="free" PARENT_REF="tx"></TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="free" CONSTRAINTS="Symbolic_Association" TIME_ALIGNABLE="false"/>
<CONSTRAINT STEREOTYPE="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`;

const keyOf = (s, baseName) => s.comparison.nodes.find((n) => n.baseName === baseName)?.key;
const nameOf = (s, baseName) => s.fieldNames[keyOf(s, baseName)];
const deepFreeze = (o) => {
  if (o && typeof o === 'object' && !Object.isFrozen(o) && !(o instanceof Set)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
};

describe('adopting a batch', () => {
  it('names each field after its tier', () => {
    const s = adoptBatch(emptySession(), [readEaf(TREE, 'story.eaf')]);
    expect([nameOf(s, 'tx'), nameOf(s, 'ft'), nameOf(s, 'note')]).toEqual(['tx', 'ft', 'note']);
  });

  it('gives files whose sentence tiers are named differently a row each, and builds both', () => {
    const one = readEaf(eaf([{ id: 'A', anns: [['a1', 'x', 0, 100]] }]), 'one.eaf');
    // The sentences are tier A in one file and tier B in the other.
    const two = readEaf(eaf([{ id: 'B', anns: [['b1', 'y', 0, 100]] }]), 'two.eaf');
    let s = adoptBatch(emptySession(), [one, two]);
    s = setRole(setRole(s, 'A:u', ROLES.UTTERANCE), 'B:u', ROLES.UTTERANCE);
    expect(s.comparison.nodes.map((n) => [n.key, n.files, s.roles[n.key]])).toEqual([
      ['A:u', ['one.eaf'], ROLES.UTTERANCE],
      ['B:u', ['two.eaf'], ROLES.UTTERANCE],
    ]);
    expect(sessionProblems(s)).toEqual([]);
    const build = sessionBuild(s, { media: matchMediaFiles(s.files, []) });
    expect(build.documents.map((d) => d.body)).toEqual(['x', 'y']);
    // Leaving one out leaves its file with no sentences, which is said of it.
    s = setRole(s, 'B:u', ROLES.OFF);
    expect(english(sessionProblems(s))).toEqual([
      '1 of 2 files has no tier set to Sentences: two.eaf.',
    ]);
    expect(sessionBuild(s, { media: matchMediaFiles(s.files, []) })).toBeNull();
  });

  it('reads the rows again from the files left when one is taken out, and none when the last goes', () => {
    const one = readEaf(eaf([{ id: 'A', anns: [['a1', 'x', 0, 100]] }]), 'one.eaf');
    const two = readEaf(eaf([{ id: 'B', anns: [['b1', 'y', 0, 100]] }]), 'two.eaf');
    let s = adoptBatch(emptySession(), [one, two]);
    s = removeFile(s, 'two.eaf');
    expect(s.comparison.nodes.map((n) => n.key)).toEqual(['A:u']);
    expect(removeFile(s, 'one.eaf')).toEqual(emptySession());
  });

  it('leaves the session it was given as it was', () => {
    const start = deepFreeze(adoptBatch(emptySession(), [readEaf(TREE, 'story.eaf')]));
    const before = JSON.stringify(start);
    adoptBatch(start, [readEaf(TREE, 'again.eaf')]);
    removeFile(start, 'story.eaf');
    expect(JSON.stringify(start)).toBe(before);
  });
});

describe('the build', () => {
  it('writes the recording name only when asked', () => {
    let s = adoptBatch(emptySession(), [
      readEaf(
        TREE.replace(
          '<HEADER TIME_UNITS="milliseconds"/>',
          '<HEADER TIME_UNITS="milliseconds"><MEDIA_DESCRIPTOR MEDIA_URL="file:///x/story.wav" MIME_TYPE="audio/x-wav"/></HEADER>',
        ),
        'story.eaf',
      ),
    ]);
    s = setRole(s, keyOf(s, 'tx'), ROLES.UTTERANCE);
    const media = matchMediaFiles(s.files, [new File([new Uint8Array(4)], 'story.wav')]);
    const name = (b) => JSON.stringify(b.documents[0].metadata ?? {});
    const on = sessionBuild(s, { media });
    const off = sessionBuild(s, { media, recordMediaName: false });
    expect(name(on)).toContain('story.wav');
    expect(name(off)).not.toContain('story.wav');
  });

  it('finds the words of a time subdivision whose inner slots TIME_ORDER lists last', () => {
    // ELAN's FLEx import writes each word on a Time_Subdivision of its
    // phrase: the first word starts on the phrase's start slot, each next
    // one on the slot the one before ends on, the last ends on the phrase's
    // end slot, and the inner slots, with no time, come after the phrase's
    // end slot in TIME_ORDER.
    const ann = (id, s1, s2, v) =>
      `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="${s1}" TIME_SLOT_REF2="${s2}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="3.0" FORMAT="3.0">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="ts1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="ts2" TIME_VALUE="100"/><TIME_SLOT TIME_SLOT_ID="ts3"/><TIME_SLOT TIME_SLOT_ID="ts4"/><TIME_SLOT TIME_SLOT_ID="ts5" TIME_VALUE="100"/><TIME_SLOT TIME_SLOT_ID="ts6" TIME_VALUE="200"/><TIME_SLOT TIME_SLOT_ID="ts7"/></TIME_ORDER>
<TIER TIER_ID="phrase" LINGUISTIC_TYPE_REF="phrase">${ann('p1', 'ts1', 'ts2', '1')}${ann('p2', 'ts5', 'ts6', '2')}</TIER>
<TIER TIER_ID="word" LINGUISTIC_TYPE_REF="word" PARENT_REF="phrase">${ann('w1', 'ts1', 'ts3', 'los')}${ann('w2', 'ts3', 'ts4', 'perros')}${ann('w3', 'ts4', 'ts2', 'corren')}${ann('w4', 'ts5', 'ts7', 'ya')}${ann('w5', 'ts7', 'ts6', 'no')}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="phrase" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="word" CONSTRAINTS="Time_Subdivision" TIME_ALIGNABLE="true"/>
<CONSTRAINT STEREOTYPE="Time_Subdivision"/>
</ANNOTATION_DOCUMENT>`;
    let s = adoptBatch(emptySession(), [readEaf(xml, 'flex.eaf')]);
    s = setRole(s, keyOf(s, 'phrase'), ROLES.UTTERANCE);
    s = setRole(s, keyOf(s, 'word'), ROLES.WORD);
    const build = sessionBuild(s, { media: matchMediaFiles(s.files, []) });
    const [doc] = build.documents;
    expect(doc.words.map((w) => doc.body.slice(w.begin, w.end))).toEqual([
      'los',
      'perros',
      'corren',
      'ya',
      'no',
    ]);
    expect(english(build.warnings)).toEqual([]);
  });

  it('says which files took a recording by their own name', () => {
    const eaf = (name, media) => ({ fileName: name, media, tiers: [] });
    const m = matchMediaFiles(
      [
        eaf('a.eaf', [{ url: 'file:///x/a-cam.wav' }]),
        eaf('b.eaf', [{ url: 'file:///x/gone.wav' }]),
      ],
      [new File([''], 'a-cam.wav'), new File([''], 'b.wav')],
    );
    expect(m.byFile.get('a.eaf').name).toBe('a-cam.wav');
    expect(m.byFile.get('b.eaf').name).toBe('b.wav');
    expect([...m.byOwnName]).toEqual(['b.eaf']);
  });

  it('keeps the header properties as document fields, or leaves them out when asked', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"><PROPERTY NAME="lastUsedAnnotationId">1</PROPERTY><PROPERTY NAME="fr">Times New Roman</PROPERTY></HEADER>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="ts1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="ts2" TIME_VALUE="100"/></TIME_ORDER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="u1" TIME_SLOT_REF1="ts1" TIME_SLOT_REF2="ts2"><ANNOTATION_VALUE>hola</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
</ANNOTATION_DOCUMENT>`;
    let s = adoptBatch(emptySession(), [readEaf(xml, 'p.eaf')]);
    s = setRole(s, keyOf(s, 'tx'), ROLES.UTTERANCE);
    expect(headerPropertiesOf(s.files)).toEqual(['fr']);
    const media = matchMediaFiles(s.files, []);
    expect(sessionBuild(s, { media }).documents[0].metadata).toMatchObject({
      fr: 'Times New Roman',
    });
    expect(sessionBuild(s, { media, keepProperties: false }).documents[0].metadata.fr).toBe(
      undefined,
    );
  });

  it('finds a word in its sentence only as a whole word, else takes the text from the words', () => {
    const ann = (id, s1, s2, v) =>
      `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="${s1}" TIME_SLOT_REF2="${s2}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
    const word = (id, of, prev, v) =>
      `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${of}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
    // "cat" is in "catalog" only as part of a word: not found. "the cat" holds
    // both its words whole.
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="ts1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="ts2" TIME_VALUE="100"/><TIME_SLOT TIME_SLOT_ID="ts3" TIME_VALUE="200"/></TIME_ORDER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt">${ann('u1', 'ts1', 'ts2', 'the catalog')}${ann('u2', 'ts2', 'ts3', 'the cat')}</TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="wd" PARENT_REF="tx">${word('w1', 'u1', null, 'the')}${word('w2', 'u1', 'w1', 'cat')}${word('w3', 'u2', null, 'the')}${word('w4', 'u2', 'w3', 'cat')}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="wd" CONSTRAINTS="Symbolic_Subdivision" TIME_ALIGNABLE="false"/>
<CONSTRAINT STEREOTYPE="Symbolic_Subdivision"/>
</ANNOTATION_DOCUMENT>`;
    let s = adoptBatch(emptySession(), [readEaf(xml, 'cat.eaf')]);
    s = setRole(s, keyOf(s, 'tx'), ROLES.UTTERANCE);
    s = setRole(s, keyOf(s, 'wd'), ROLES.WORD);
    const build = sessionBuild(s, { media: matchMediaFiles(s.files, []) });
    const [doc] = build.documents;
    expect(doc.body.split('\n')).toEqual(['the cat', 'the cat']);
    expect(doc.sentences.map((x) => x.fields.tx ?? null)).toEqual(['the catalog', null]);
    expect(build.textFrom[keyOf(s, 'tx')]).toMatchObject({ sentences: 2, fromWords: 1 });
  });

  it('is null while the mapping is refused', () => {
    let s = adoptBatch(emptySession(), [readEaf(TREE, 'story.eaf')]);
    s = setRole(s, keyOf(s, 'tx'), ROLES.OFF);
    expect(sessionProblems(s).length).toBeGreaterThan(0);
    expect(sessionBuild(s, { media: matchMediaFiles(s.files, []) })).toBeNull();
  });
});

describe('reading a file', () => {
  it('reads each kind by its extension', async () => {
    const srt = await readAnnotationFile(
      new File(['1\n00:00:00,000 --> 00:00:01,000\nhola\n'], 'a.srt'),
    );
    const parsed = await readAnnotationFile(new File([TREE], 'b.eaf'));
    expect(srt.fileName).toBe('a.srt');
    expect(parsed.tiers.map((t) => t.id)).toEqual(['tx', 'ft', 'note']);
  });
});
