import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { doneForRetry } from '@/import/elan/plan';
import { RENAMES } from '@/import/elan/settings';
import { BY } from '@/import/elan/tableTurn';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { personsKept, readingsOf, useElanImport } from './useElanImport.js';

describe('the files a retry compares', () => {
  it('never skips a file read again under the same name (H16)', () => {
    const a = { fileName: 'A.eaf' };
    const b = { fileName: 'B.eaf' };
    const corrected = { fileName: 'A.eaf' };
    const mapping = (files) => ({ files: readingsOf(files), settings: [] });
    const sent = { mapping: mapping([a, b]), documents: [{ source: 'A.eaf', id: 'd-a' }] };
    expect(doneForRetry(sent, mapping([a, b]))).toEqual(sent.documents);
    expect(doneForRetry(sent, mapping([corrected, b]))).toEqual([]);
  });
});

describe('what a new round keeps of the speakers', () => {
  it('keeps a rename a person cleared as theirs, with the assistant asked again (H-SETTINGS-5)', () => {
    // The assistant renamed SPK1 and SPK2. The person emptied SPK1's box.
    const chosen = new Map([[RENAMES, { SPK2: 'Ben' }]]);
    const by = new Map([[RENAMES, { SPK1: BY.PERSON, SPK2: BY.ASSISTANT }]]);
    const kept = personsKept([], chosen, by, true);
    expect(kept.by.get(RENAMES)).toEqual({ SPK1: BY.PERSON });
    expect(kept.chosen.get(RENAMES)).toBeUndefined();
  });
});

describe('a recording two files name', () => {
  const eaf = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"><MEDIA_DESCRIPTOR MEDIA_URL="file:///x/session.wav" MIME_TYPE="audio/x-wav" RELATIVE_MEDIA_URL="./session.wav"/></HEADER>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/></TIME_ORDER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>kala miru</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
</ANNOTATION_DOCUMENT>`;

  it('goes to each file that names it, picked once (H-SHELL-4)', async () => {
    const hook = { current: null };
    const Probe = () => {
      hook.current = useElanImport({
        options: { fields: {}, entryFields: [], glossField: null },
        readRecordings: async (files) => files,
      });
      return null;
    };
    const view = await renderComponent(createElement(Probe));
    const rec = new File(['RIFF'], 'session.wav', { type: 'audio/wav' });
    await view.step(() =>
      hook.current.readFiles([
        new File([eaf], 'session-part1.eaf'),
        new File([eaf], 'session-part2.eaf'),
        rec,
      ]),
    );
    const { media } = hook.current;
    expect(media.byFile.get('session-part1.eaf')).toBe(rec);
    expect(media.byFile.get('session-part2.eaf')).toBe(rec);
    expect(media.missing).toEqual([]);
    await view.unmount();
  });
});
