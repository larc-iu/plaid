// Parser tests against the real sample backups. The samples are large local
// files outside the repo, so every suite is skipped when they're absent
// (CI won't have them) — same convention as the bugbash harness. They live in
// the fixtures folder (src/test/fixturesDir.js).
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { readFwbackup } from './fwbackup.js';
import { parseFwdata, pickEn } from './fwdataParser.js';
import { fixture, haveFixture } from '../../test/fixturesDir.js';
import { tm } from '@ui/lib/i18n.js';

const LEZGI = fixture('lezgi.fwbackup');
const SENA = fixture('fwsamples', 'Sena 3 2026-06-09 1645.fwbackup');

const load = (path) => {
  const { name, xml } = readFwbackup(new Uint8Array(readFileSync(path)));
  return { name, ir: parseFwdata(xml) };
};

describe.skipIf(!haveFixture(LEZGI))('parseFwdata — Lezgi sample', () => {
  let name, ir;
  beforeAll(() => ({ name, ir } = load(LEZGI)));

  it('identifies the project and format version', () => {
    expect(name).toBe('Lezgi-Qusar dialect');
    expect(ir.version).toBe('7000070');
  });

  it('finds the writing systems', () => {
    expect(ir.writingSystems.vernacular).toEqual(['lez-Cyrl-AZ-x-qusar', 'lez-Qaaa-AZ-x-Tran-lat']);
    expect(ir.writingSystems.analysis[0]).toBe('en');
  });

  it('extracts all 21 texts with 1200 segments total', () => {
    expect(ir.texts).toHaveLength(21);
    const segs = ir.texts.flatMap((t) => t.paragraphs.flatMap((p) => p.segments));
    expect(segs).toHaveLength(1200);
  });

  it('extracts the Sea Princess first sentence faithfully', () => {
    const t = ir.texts.find((x) => x.names?.en === 'The Sea Princess');
    expect(t).toBeDefined();
    expect(t.names['lez-Cyrl-AZ-x-qusar']).toBe('07 Гьуьлун рушакайни');
    expect(t.source?.en).toMatch(/Rosa/);
    const p = t.paragraphs[0];
    expect(p.content).toBe('За квез са хъсан са мах ахъайин гьуьлуьн рушакай. ');
    const s = p.segments[0];
    expect(s.beginOffset).toBe(0);
    expect(s.freeTranslation.en).toMatch(/Sea Princess/);
    // 9 words + final period
    const words = s.analyses.filter((a) => a.kind === 'word');
    const puncts = s.analyses.filter((a) => a.kind === 'punct');
    expect(words).toHaveLength(9);
    expect(puncts.map((x) => x.form)).toEqual(['.']);
    // first word: за "I-ERG", pronoun, one morpheme linked to the lexicon
    const w = words[0];
    expect(w.forms['lez-Cyrl-AZ-x-qusar']).toBe('за');
    expect(w.forms['lez-Qaaa-AZ-x-Tran-lat']).toBe('za');
    expect(w.gloss.en).toBe('I-ERG');
    expect(w.morphemes).toHaveLength(1);
    expect(w.morphemes[0].gloss.en).toBe('1sg-ERG');
    expect(w.morphemes[0].morphType).toBe('stem');
    expect(w.morphemes[0].entryGuid).toBe('124a092a-2d42-4162-b16f-1c7d99e5e717');
    expect(w.morphemes[0].senseGuid).toBe('0896fce4-959a-4cec-966a-b4b099c38825');
  });

  it('counts word/punct instances as audited', () => {
    const items = ir.texts.flatMap((t) =>
      t.paragraphs.flatMap((p) => p.segments.flatMap((s) => s.analyses)),
    );
    expect(items.filter((a) => a.kind === 'word')).toHaveLength(10594);
    expect(items.filter((a) => a.kind === 'punct')).toHaveLength(3376);
    const bundles = items.flatMap((a) => a.morphemes ?? []);
    expect(bundles).toHaveLength(15724);
  });

  it('extracts the full lexicon with senses', () => {
    expect(ir.lexicon).toHaveLength(4117);
    const senses = ir.lexicon.flatMap((e) => e.senses);
    expect(senses.length).toBeGreaterThanOrEqual(4590 - 10); // few orphans tolerated
    const za = ir.lexicon.find((e) => e.guid === '124a092a-2d42-4162-b16f-1c7d99e5e717');
    expect(za.forms['lez-Cyrl-AZ-x-qusar']).toBe('за');
    expect(za.morphType).toBe('stem');
    expect(za.senses[0].gloss.en).toBe('1sg-ERG');
  });

  it('keeps glosses in every analysis ws and lists the other lexicon fields with counts', () => {
    const senses = ir.lexicon.flatMap((e) => e.senses);
    // 201 senses carry a <AUni ws="ru"> gloss element, but only 18 have text.
    expect(senses.filter((s) => s.gloss?.ru)).toHaveLength(18);
    expect(ir.wsUsage.lexGloss).toEqual(expect.arrayContaining(['en', 'ru']));
    const byName = Object.fromEntries(ir.lexiconFields.map((f) => [f.name, f]));
    expect(byName.SocioLinguisticsNote).toMatchObject({ entries: 0, senses: 54, wss: ['en'] });
    expect(byName.Comment).toMatchObject({ entries: 16, senses: 0 });
    expect(byName.GeneralNote).toMatchObject({ senses: 2 });
    // Handled fields never show up as extras.
    expect(byName.Gloss).toBeUndefined();
    expect(byName.Definition).toBeUndefined();
    expect(byName.CitationForm).toBeUndefined();
    // Sorted by how many objects carry a value.
    expect(ir.lexiconFields[0].name).toBe('SocioLinguisticsNote');
    const note = senses.find((s) => s.extra?.SocioLinguisticsNote);
    expect(typeof note.extra.SocioLinguisticsNote.en).toBe('string');
  });

  it('maps FLEx human approval onto word analyses', () => {
    const words = ir.texts
      .flatMap((t) => t.paragraphs.flatMap((p) => p.segments.flatMap((s) => s.analyses)))
      .filter((a) => a.kind === 'word');
    const approved = words.filter((w) => w.approved).length;
    // 6,862 analyses are human-approved, 1,473 parser-only, plus bare
    // wordforms (never approved) — both kinds must be present.
    expect(approved).toBeGreaterThan(5000);
    expect(words.length - approved).toBeGreaterThan(1000);
  });

  it('tracks ws usage for field planning', () => {
    expect(ir.wsUsage.wordGloss).toContain('en');
    expect(ir.wsUsage.morphGloss).toContain('en');
    expect(ir.wsUsage.freeTranslation).toContain('en');
    expect(ir.wsUsage.wordForms).toEqual(
      expect.arrayContaining(['lez-Cyrl-AZ-x-qusar', 'lez-Qaaa-AZ-x-Tran-lat']),
    );
  });

  it('produces NFC output', () => {
    for (const t of ir.texts) {
      for (const p of t.paragraphs) {
        expect(p.content === p.content.normalize('NFC')).toBe(true);
      }
    }
  });
});

describe.skipIf(!haveFixture(SENA))('parseFwdata — Sena 3 sample (newer format)', () => {
  let ir;
  beforeAll(() => ({ ir } = load(SENA)));

  it('parses the newer 7000072 format', () => {
    expect(ir.version).toBe('7000072');
    expect(ir.texts.length).toBeGreaterThan(0);
    expect(ir.lexicon.length).toBeGreaterThan(0);
  });

  it('surfaces custom field definitions', () => {
    expect(ir.customFields.length).toBeGreaterThan(0);
    expect(ir.customFields.map((f) => f.name)).toEqual(
      expect.arrayContaining(['Plural', 'Singular', 'Parsing Note']),
    );
  });

  it('extracts custom field VALUES on entries and senses', () => {
    const withPlural = ir.lexicon.filter((e) => e.custom?.Plural);
    expect(withPlural.length).toBeGreaterThan(500); // 520 in the sample
    expect(ir.lexicon.some((e) => e.custom?.Plural === 'pibubu')).toBe(true);
    const senseNotes = ir.lexicon
      .flatMap((e) => e.senses)
      .filter((s) => s.custom?.['Parsing Note']);
    expect(senseNotes.length).toBeGreaterThan(50); // 60 in the sample
  });

  // A monolingual field is a single <Str> whose writing system lives on its
  // runs, not on the field. multiAnyOf only read AUni/AStr, so these were
  // invisible: not a <Custom>, not a handled tag, and nothing extraFields
  // could read. A fidelity census found 138 such values across the samples.
  it('extracts monolingual <Str> lexicon fields, not just AUni/AStr ones', () => {
    const senses = ir.lexicon.flatMap((e) => e.senses);
    const sci = senses.filter((s) => s.extra?.ScientificName);
    expect(sci.length).toBeGreaterThan(10); // 15 in the sample
    expect(typeof Object.values(sci[0].extra.ScientificName)[0]).toBe('string');
    // The writing system comes off the <Run>, so it must not be blank.
    expect(Object.keys(sci[0].extra.ScientificName)[0]).toBeTruthy();
    expect(senses.filter((s) => s.extra?.Source).length).toBeGreaterThan(20); // 31 here, 93 corpus-wide
    expect(ir.lexiconFields.map((f) => f.name)).toEqual(
      expect.arrayContaining(['ScientificName', 'Source']),
    );
  });

  it('extracts citation forms (most Sena entries cite differently from the lexeme)', () => {
    const cited = ir.lexicon.filter((e) => e.citationForm);
    expect(cited.length).toBeGreaterThan(800); // 887 in the sample
    const bubu = ir.lexicon.find((e) => Object.values(e.citationForm ?? {}).includes('cibubu'));
    expect(bubu).toBeDefined();
    expect(Object.values(bubu.forms)).toContain('bubu bubu');
  });

  it('extracts example sentences with translations, skipping empty shells', () => {
    const examples = ir.lexicon.flatMap((e) => e.senses).flatMap((s) => s.examples ?? []);
    expect(examples.length).toBeGreaterThan(150); // 210 non-empty of 1,297 shells
    const withTr = examples.filter((ex) => ex.translations.length > 0);
    expect(withTr.length).toBeGreaterThan(100);
    for (const ex of examples) expect(Object.values(ex.text)[0]).toBeTruthy();
  });

  it('extracts variants and complex forms with the type FLEx names them by', () => {
    const withRefs = ir.lexicon.filter((e) => e.entryRefs.length);
    expect(withRefs).toHaveLength(19);
    const byGuid = new Map(ir.lexicon.map((e) => [e.guid, e]));
    const cite = (e) => Object.values(e.citationForm ?? e.forms ?? {})[0];
    const sia = withRefs.find((e) => cite(e) === 'sia');
    expect(sia.entryRefs).toHaveLength(1);
    expect(sia.entryRefs[0].variant).toBe(true);
    expect(sia.entryRefs[0].types).toEqual(['Spelling Variant']);
    expect(sia.entryRefs[0].components.map((g) => cite(byGuid.get(g)))).toEqual(['siya']);
    // A complex form points at every part it is built from.
    const compound = withRefs.find((e) => cite(e) === 'mwana-cinthu');
    expect(compound.entryRefs[0].variant).toBe(false);
    expect(compound.entryRefs[0].types).toEqual(['Compound']);
    expect(compound.entryRefs[0].components.map((g) => cite(byGuid.get(g)))).toEqual([
      'mwana',
      'cinthu',
    ]);
    // Every component resolves to an entry or a sense of one.
    for (const e of withRefs) {
      for (const ref of e.entryRefs) {
        for (const g of ref.components) {
          expect(
            byGuid.has(g) || ir.lexicon.some((x) => x.senses.some((sn) => sn.guid === g)),
          ).toBe(true);
        }
      }
    }
  });

  it('extracts coherent segments with words', () => {
    const segs = ir.texts.flatMap((t) => t.paragraphs.flatMap((p) => p.segments));
    expect(segs.length).toBeGreaterThan(0);
    const words = segs.flatMap((s) => s.analyses.filter((a) => a.kind === 'word'));
    expect(words.length).toBeGreaterThan(0);
    // every word has at least one vernacular form
    for (const w of words) expect(pickEn(w.forms) ?? Object.values(w.forms ?? {})[0]).toBeTruthy();
  });
});

// The Info tab: the text's own Abbreviation, and the notebook record that
// holds the rest of what FLEx shows there. Hand-written rather than sample-
// backed, because a notebook record is rare in a shipped sample project.
const INFO_TAB_FWDATA = `<?xml version="1.0" encoding="utf-8"?>
<languageproject version="7000072">
<rt class="LangProject" guid="lp1">
  <CurVernWss><Uni>tst</Uni></CurVernWss>
  <CurAnalysisWss><Uni>en</Uni></CurAnalysisWss>
</rt>
<rt class="Text" guid="t1">
  <Abbreviation><AUni ws="tst">TN01</AUni><AUni ws="en">Story 1</AUni></Abbreviation>
  <Name><AUni ws="tst">Мах</AUni><AUni ws="en">The Story</AUni></Name>
</rt>
<rt class="Text" guid="t2">
  <Name><AUni ws="en">No Record</AUni></Name>
</rt>
<rt class="RnGenericRec" guid="r1" ownerguid="nb1">
  <AnthroCodes><objsur guid="ac1" t="r" /></AnthroCodes>
  <Locations><objsur guid="loc1" t="r" /></Locations>
  <Participants><objsur guid="rp1" t="o" /><objsur guid="rp2" t="o" /></Participants>
  <Researchers><objsur guid="p1" t="r" /></Researchers>
  <Sources><objsur guid="p2" t="r" /></Sources>
  <Text><objsur guid="t1" t="r" /></Text>
</rt>
<rt class="RnRoledPartic" guid="rp1" ownerguid="r1">
  <Participants><objsur guid="p2" t="r" /><objsur guid="p3" t="r" /></Participants>
</rt>
<rt class="RnRoledPartic" guid="rp2" ownerguid="r1">
  <Participants><objsur guid="p1" t="r" /></Participants>
  <Role><objsur guid="role1" t="r" /></Role>
</rt>
<rt class="CmPerson" guid="p1"><Name><AUni ws="en">Ana Ruiz</AUni></Name></rt>
<rt class="CmPerson" guid="p2"><Name><AUni ws="en">Bo Vega</AUni></Name></rt>
<rt class="CmPerson" guid="p3"><Name><AUni ws="en">Cy Nam</AUni></Name></rt>
<rt class="CmPossibility" guid="role1"><Name><AUni ws="en">Narrator</AUni></Name></rt>
<rt class="CmLocation" guid="loc1"><Name><AUni ws="en">Qusar</AUni></Name></rt>
<rt class="CmAnthroItem" guid="ac1">
  <Abbreviation><AUni ws="en">533</AUni></Abbreviation>
  <Name><AUni ws="en">Folklore</AUni></Name>
</rt>
</languageproject>`;

describe('parseFwdata — the Info tab', () => {
  const ir = parseFwdata(INFO_TAB_FWDATA);
  const [story, plain] = ir.texts;

  it('reads the abbreviation in every writing system', () => {
    expect(story.abbreviations).toEqual({ tst: 'TN01', en: 'Story 1' });
    expect(plain.abbreviations).toBeNull();
  });

  it('reads the notebook record of the text that names it', () => {
    expect(story.notebook).toEqual({
      researchers: ['Ana Ruiz'],
      // The record's own people, not the text's Source string.
      sources: ['Bo Vega'],
      participants: [
        // The group nobody was given a role in comes through as a plain list.
        { role: null, people: ['Bo Vega', 'Cy Nam'] },
        { role: 'Narrator', people: ['Ana Ruiz'] },
      ],
      locations: ['Qusar'],
      anthroCodes: ['Folklore'],
    });
    expect(plain.notebook).toBeNull();
    expect(ir.warnings).toEqual([]);
  });
});

// A text FLEx took from ELAN: each segment keeps its place in the recording
// (milliseconds) and points to the recording by a path on the machine the
// project was made on. One segment was never timed.
const TIMED_FWDATA = `<?xml version="1.0" encoding="utf-8"?>
<languageproject version="7000072">
<rt class="LangProject" guid="lp1">
  <CurVernWss><Uni>tst</Uni></CurVernWss>
  <CurAnalysisWss><Uni>en</Uni></CurAnalysisWss>
</rt>
<rt class="Text" guid="t1">
  <Contents><objsur guid="st1" t="o" /></Contents>
  <Name><AUni ws="tst">Story</AUni></Name>
</rt>
<rt class="StText" guid="st1" ownerguid="t1">
  <Paragraphs><objsur guid="p1" t="o" /></Paragraphs>
</rt>
<rt class="StTxtPara" guid="p1" ownerguid="st1">
  <Contents><Str><Run ws="tst">ab cd. ef gh. ij.</Run></Str></Contents>
  <Segments><objsur guid="s1" t="o" /><objsur guid="s2" t="o" /><objsur guid="s3" t="o" /></Segments>
</rt>
<rt class="Segment" guid="s1" ownerguid="p1">
  <BeginOffset val="0" />
  <BeginTimeOffset><Uni>0</Uni></BeginTimeOffset>
  <EndTimeOffset><Uni>1500</Uni></EndTimeOffset>
  <MediaURI><objsur guid="m2" t="r" /></MediaURI>
</rt>
<rt class="Segment" guid="s2" ownerguid="p1">
  <BeginOffset val="7" />
  <BeginTimeOffset><Uni>1500</Uni></BeginTimeOffset>
  <EndTimeOffset><Uni>4250</Uni></EndTimeOffset>
  <MediaURI><objsur guid="m2" t="r" /></MediaURI>
</rt>
<rt class="Segment" guid="s3" ownerguid="p1">
  <BeginOffset val="14" />
</rt>
<rt class="CmMediaURI" guid="m1" ownerguid="mc1">
  <MediaURI><Uni>S:\\Sessions\\story\\story_Source.MOV</Uni></MediaURI>
</rt>
<rt class="CmMediaURI" guid="m2" ownerguid="mc1">
  <MediaURI><Uni>S:\\Sessions\\story\\story_Source_StandardAudio.wav</Uni></MediaURI>
</rt>
</languageproject>`;

describe('parseFwdata and buildDocuments — sentence times', () => {
  const ir = parseFwdata(TIMED_FWDATA);
  const segments = ir.texts[0].paragraphs[0].segments;

  it('reads each segment’s times and the name of the recording, not its path', () => {
    expect(segments[0]).toMatchObject({
      timeBeginMs: 0,
      timeEndMs: 1500,
      mediaName: 'story_Source_StandardAudio.wav',
    });
    expect(segments[2].timeBeginMs).toBeUndefined();
    expect(segments[2].mediaName).toBeUndefined();
  });

  it('gives the document the recording its sentences point to, and seconds per timed sentence', async () => {
    const { buildDocuments } = await import('./buildDocuments.js');
    const [doc] = buildDocuments(ir).documents;
    // The text's container also lists the video; the sentences were timed
    // against the audio, so the audio is the text's recording.
    expect(doc.mediaName).toBe('story_Source_StandardAudio.wav');
    expect(doc.alignments.map((a) => [a.timeBegin, a.timeEnd])).toEqual([
      [0, 1.5],
      [1.5, 4.25],
    ]);
    // Each timed sentence's own extent.
    expect(doc.alignments.map((a) => [a.begin, a.end])).toEqual(
      doc.sentences.slice(0, 2).map((s) => [s.begin, s.end]),
    );
  });
});

describe('buildDocuments — overlapping sentence times', () => {
  it('keeps the first of two sentences timed over the same stretch', async () => {
    const { buildDocuments } = await import('./buildDocuments.js');
    const overlapping = TIMED_FWDATA.replace(
      '<BeginOffset val="14" />',
      '<BeginOffset val="14" /><BeginTimeOffset><Uni>4000</Uni></BeginTimeOffset><EndTimeOffset><Uni>5000</Uni></EndTimeOffset>',
    );
    const [doc] = buildDocuments(parseFwdata(overlapping)).documents;
    expect(doc.alignments.map((a) => a.timeBegin)).toEqual([0, 1.5]);
    expect(doc.timeWarnings).toHaveLength(1);
    expect(tm(doc.timeWarnings[0])).toContain('Utterance 3');
  });
});

describe('buildDocuments — a sentence timed against a second recording', () => {
  it('leaves it untimed and lists it, so the review screen can count it', async () => {
    const { buildDocuments } = await import('./buildDocuments.js');
    const twoRecordings = TIMED_FWDATA.replace(
      '<BeginTimeOffset><Uni>1500</Uni></BeginTimeOffset>\n  <EndTimeOffset><Uni>4250</Uni></EndTimeOffset>\n  <MediaURI><objsur guid="m2" t="r" /></MediaURI>',
      '<BeginTimeOffset><Uni>1500</Uni></BeginTimeOffset>\n  <EndTimeOffset><Uni>4250</Uni></EndTimeOffset>\n  <MediaURI><objsur guid="m1" t="r" /></MediaURI>',
    );
    expect(twoRecordings).not.toBe(TIMED_FWDATA);
    const [doc] = buildDocuments(parseFwdata(twoRecordings)).documents;
    expect(doc.mediaName).toBe('story_Source_StandardAudio.wav');
    expect(doc.alignments.map((a) => a.timeBegin)).toEqual([0]);
    expect(doc.otherRecording).toEqual([{ n: 2, mediaName: 'story_Source.MOV' }]);
  });

  it('lists nothing when every sentence was timed against one recording', async () => {
    const { buildDocuments } = await import('./buildDocuments.js');
    const [doc] = buildDocuments(parseFwdata(TIMED_FWDATA)).documents;
    expect(doc.otherRecording).toEqual([]);
  });
});

// What the import never reads, counted for a conversion's loss report: two
// allomorphs beyond the lexeme form, one sense of two naming semantic
// domains, and objects of classes the parser keeps nothing of.
const UNREAD_FWDATA = `<?xml version="1.0" encoding="utf-8"?>
<languageproject version="7000072">
<rt class="LangProject" guid="lp1">
  <CurVernWss><Uni>tst</Uni></CurVernWss>
  <CurAnalysisWss><Uni>en</Uni></CurAnalysisWss>
</rt>
<rt class="LexEntry" guid="e1">
  <LexemeForm><objsur guid="a1" t="o" /></LexemeForm>
  <AlternateForms><objsur guid="a2" t="o" /><objsur guid="a3" t="o" /></AlternateForms>
  <Senses><objsur guid="s1" t="o" /><objsur guid="s2" t="o" /></Senses>
  <Pronunciations><objsur guid="pr1" t="o" /></Pronunciations>
</rt>
<rt class="MoStemAllomorph" guid="a1" ownerguid="e1"><Form><AUni ws="tst">ab</AUni></Form></rt>
<rt class="MoStemAllomorph" guid="a2" ownerguid="e1"><Form><AUni ws="tst">aba</AUni></Form></rt>
<rt class="MoStemAllomorph" guid="a3" ownerguid="e1"><Form><AUni ws="tst">abo</AUni></Form></rt>
<rt class="LexSense" guid="s1" ownerguid="e1">
  <Gloss><AUni ws="en">water</AUni></Gloss>
  <SemanticDomains><objsur guid="d1" t="r" /><objsur guid="d2" t="r" /></SemanticDomains>
  <Status><objsur guid="st1" t="r" /></Status>
</rt>
<rt class="LexSense" guid="s2" ownerguid="e1"><Gloss><AUni ws="en">rain</AUni></Gloss></rt>
<rt class="LexPronunciation" guid="pr1" ownerguid="e1"><Form><AUni ws="tst">ab</AUni></Form></rt>
<rt class="LexEtymology" guid="et1" ownerguid="e1" />
<rt class="ReversalIndexEntry" guid="r1" />
<rt class="ReversalIndexEntry" guid="r2" />
<rt class="CmPicture" guid="pic1" />
<rt class="LexReference" guid="lr1" />
<rt class="DsConstChart" guid="ch1" />
<rt class="CmFile" guid="f1" />
<rt class="CmFile" guid="f2" />
</languageproject>`;

describe('parseFwdata — what the import never reads', () => {
  it('counts it, and keeps none of it', () => {
    const ir = parseFwdata(UNREAD_FWDATA);
    expect(ir.unread).toEqual({
      customFields: 0,
      allomorphs: 2,
      semanticDomains: 1,
      senseStatus: 1,
      pronunciations: 1,
      etymologies: 1,
      reversals: 2,
      pictures: 1,
      lexicalRelations: 1,
      charts: 1,
      mediaFiles: 2,
    });
    expect(ir.lexicon).toHaveLength(1);
  });
});
