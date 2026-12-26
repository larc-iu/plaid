import { describe, it, expect, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { strToU8, zipSync } from 'fflate';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { backupXml, entry, ref, rt } from '../../../../plaid-convert/test/flexBackup.js';

const auth = vi.hoisted(() => ({
  client: { server: { limits: async () => ({ mediaFileBytes: 1000 }) } },
  user: { id: 'u', isAdmin: true },
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('@/hooks/useClientApart', () => ({ useClientApart: (c) => c }));
// Reading a chosen recording, held until a test lets it through.
const reading = vi.hoisted(() => ({ held: null }));
vi.mock('@/utils/readyRecordings', () => ({
  readyRecordings: async (files) => {
    await reading.held;
    return files;
  },
}));

const { ImportFlexProject, NotImported, RecordingsSummary } = await import(
  './ImportFlexProject.jsx'
);
const { matchRecordings } = await import('../../import/flex/recordings.js');

describe('NotImported', () => {
  const show = async (props) => (await renderComponent(<NotImported {...props} />)).container;

  it('names what a backup holds that is not read, and the word spellings left out', async () => {
    const shown = await show({
      unread: { pictures: 3, etymologies: 0, semanticDomains: 118 },
      spellings: [{ ws: 'qaa-x-new', count: 8939 }],
    });
    expect(shown.textContent).toBe(
      'Not imported: Pictures (3), Semantic domains of senses (118), Word spellings in qaa-x-new (8,939).',
    );
  });

  it('follows what a .flextext holds that is not read, and says nothing of nothing', async () => {
    const shown = await show({
      unread: [{ label: 'Speakers', count: 2 }],
      spellings: [{ ws: 'ipa', count: 1 }],
    });
    expect(shown.textContent).toBe('Not imported: Speakers (2), Word spellings in ipa (1).');
    expect((await show({ unread: [], spellings: [] })).textContent).toBe('');
  });
});

// FLEx names the recording each text's sentences were timed against.
describe('matchRecordings and RecordingsSummary', () => {
  const text = (guid, mediaName, extra = {}) => ({ guid, mediaName, ...extra });
  const media = (name, size = 10) => ({ name, size });
  const all = (docs) => new Set(docs.map((d) => d.guid));
  const show = async (recordings) =>
    (await renderComponent(<RecordingsSummary recordings={recordings} locked={false} />)).container
      .textContent;

  it('gives a recording two texts were timed against to both', async () => {
    const docs = [text('a', 'session.wav'), text('b', 'session.wav')];
    const wav = media('session.wav');
    const r = matchRecordings({ documents: docs, selected: all(docs), mediaFiles: [wav] });
    expect(r.byFile.get('a')).toBe(wav);
    expect(r.byFile.get('b')).toBe(wav);
    const shown = await show(r);
    expect(shown).toContain('Recordings: 2 of 2 texts with sentence times');
    expect(shown).not.toContain('Not chosen');
  });

  it('matches a name macOS wrote in another Unicode normalization', () => {
    const docs = [text('a', 'Narración_ñandú.wav'.normalize('NFC'))];
    const nfd = media('Narración_ñandú.wav'.normalize('NFD'));
    const r = matchRecordings({ documents: docs, selected: all(docs), mediaFiles: [nfd] });
    expect(r.byFile.get('a')).toBe(nfd);
    expect(r.missing).toEqual([]);
    expect(r.unmatched).toEqual([]);
  });

  it('counts only the texts chosen for import', async () => {
    const docs = [text('a', 'a.wav'), text('b', 'b.wav'), text('c', 'c.wav')];
    const r = matchRecordings({
      documents: docs,
      selected: new Set(['a']),
      mediaFiles: [media('a.wav')],
    });
    expect(await show(r)).toContain('Recordings: 1 of 1 text with sentence times');
  });

  it('refuses a recording over the server limit when it is chosen, and takes a smaller copy', async () => {
    const docs = [text('a', 'big.mov')];
    const big = media('big.mov', 2000);
    let r = matchRecordings({
      documents: docs,
      selected: all(docs),
      mediaFiles: [big],
      maxBytes: 1000,
    });
    expect(r.byFile.size).toBe(0);
    expect(r.tooLarge).toEqual([big]);
    expect(r.missing).toEqual([]);
    const shown = await show(r);
    expect(shown).toContain('Over the 1.0 KB limit: big.mov.');
    expect(shown).not.toContain('Not chosen');
    expect(shown).toContain('Add recordings');
    const mp3 = media('big.mp3', 500);
    r = matchRecordings({
      documents: docs,
      selected: all(docs),
      mediaFiles: [big, mp3],
      maxBytes: 1000,
    });
    expect(r.byFile.get('a')).toBe(mp3);
    expect(r.tooLarge).toEqual([]);
  });

  it('counts sentences timed against a second recording', async () => {
    const docs = [
      text('a', 'story.wav', {
        otherRecording: [
          { n: 2, mediaName: 'story.MOV' },
          { n: 5, mediaName: 'story.MOV' },
        ],
      }),
    ];
    const r = matchRecordings({ documents: docs, selected: all(docs), mediaFiles: [] });
    expect(await show(r)).toContain(
      '2 sentences timed against a second recording (story.MOV) are left untimed.',
    );
  });

  it('agrees with one sentence timed elsewhere or overlapping', async () => {
    const docs = [
      text('a', 'story.wav', {
        otherRecording: [{ n: 2, mediaName: 'story.MOV' }],
        timeWarnings: ['Utterance 3 overlaps'],
      }),
    ];
    const r = matchRecordings({ documents: docs, selected: all(docs), mediaFiles: [] });
    const shown = await show(r);
    expect(shown).toContain(
      '1 sentence timed against a second recording (story.MOV) is left untimed.',
    );
    expect(shown).toContain('1 sentence overlaps an earlier one in time and is left untimed.');
  });

  it('names recordings chosen with a backup whose texts have no times', async () => {
    const r = matchRecordings({
      documents: [text('a', null)],
      selected: new Set(['a']),
      mediaFiles: [media('x.wav')],
    });
    const shown = await show(r);
    expect(shown).toContain('No text uses: x.wav.');
    expect(shown).not.toContain('0 of');
  });

  it('removes a recording no text uses', async () => {
    const x = media('x.wav');
    const r = matchRecordings({
      documents: [text('a', 'a.wav')],
      selected: new Set(['a']),
      mediaFiles: [x],
    });
    const onRemove = vi.fn();
    const view = await renderComponent(
      <RecordingsSummary recordings={r} locked={false} onRemove={onRemove} />,
    );
    const remove = view.container.querySelector('button[aria-label="Remove x.wav"]');
    await view.step(() => remove.click());
    expect(onRemove).toHaveBeenCalledWith(x);
    await view.unmount();
    const locked = await renderComponent(
      <RecordingsSummary recordings={r} locked onRemove={onRemove} />,
    );
    expect(locked.container.querySelector('button[aria-label="Remove x.wav"]')).toBeNull();
    await locked.unmount();
  });

  it('says which recording it is converting', async () => {
    const r = matchRecordings({ documents: [], selected: new Set(), mediaFiles: [] });
    const view = await renderComponent(
      <RecordingsSummary recordings={r} locked={false} decoding="story.wav" />,
    );
    expect(view.container.textContent).toContain('Converting story.wav to PCM WAV.');
    await view.unmount();
  });
});

// The review screen of a small backup (test/flexBackup.js), its project named.
async function reviewBackup(options, auth_ = {}) {
  Object.assign(auth.client, {
    vocabLayers: { list: async () => [] },
    projects: { list: async () => [] },
    ...auth_,
  });
  const zip = zipSync({ 'Lake.fwdata': strToU8(backupXml(options)) });
  const view = await renderComponent(
    <MemoryRouter>
      <ImportFlexProject format="fwbackup" />
    </MemoryRouter>,
  );
  const choose = async (input, files) => {
    Object.defineProperty(input, 'files', { value: files, configurable: true });
    await view.step(() => input.dispatchEvent(new Event('change', { bubbles: true })));
  };
  await choose(view.container.querySelector('input[type="file"]'), [
    new File([zip], 'Lake.fwbackup'),
  ]);
  for (let i = 0; i < 60 && !view.container.querySelector('#flex-project-name'); i += 1) {
    await view.step(() => new Promise((r) => setTimeout(r, 50)));
  }
  const button = (name) =>
    [...view.container.querySelectorAll('button')].find((el) => el.textContent.trim().match(name));
  const type = (input, text) =>
    view.step(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, text);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  return { view, choose, button, type, text: () => view.container.textContent };
}
const timed = {
  words: [{ form: 'kai' }],
  rts: ['<rt class="CmMediaURI" guid="m1"><MediaURI><Uni>file:///story.wav</Uni></MediaURI></rt>'],
  segment:
    '<BeginTimeOffset><Uni>0</Uni></BeginTimeOffset><EndTimeOffset><Uni>900</Uni></EndTimeOffset><MediaURI><objsur guid="m1" t="r" /></MediaURI>',
};

describe('the review screen of a backup', () => {
  it('says that your lexicons are being read, that they could not be, and reads them again', async () => {
    const answers = [];
    const list = () => new Promise((resolve, reject) => answers.push({ resolve, reject }));
    const { view, button, text } = await reviewBackup(
      { words: [{ form: 'kai' }] },
      { vocabLayers: { list } },
    );
    expect(text()).toContain('Add to a lexicon you maintainLoading…');
    expect(text()).not.toContain('(none available)');
    await view.step(async () => answers[0].reject(new Error('no connection')));
    expect(text()).toContain('Could not load your lexicons.');
    expect(text()).not.toContain('(none available)');
    await view.step(async () => button(/^Retry$/).click());
    await view.step(async () => answers[1].resolve([]));
    expect(text()).not.toContain('Could not load your lexicons.');
    expect(text()).toContain('(none available)');
    await view.unmount();
  });

  // Every count its reader makes has a label.
  it('says what is not imported', async () => {
    const { view, text } = await reviewBackup({
      words: [{ form: 'kai' }],
      rts: [
        rt('LexSense', 'k1', `<Status>${ref('tentative')}</Status>`),
        ...[
          'LexPronunciation',
          'LexEtymology',
          'ReversalIndexEntry',
          'CmPicture',
          'LexReference',
          'DsConstChart',
          'CmFile',
        ].map((cls) => rt(cls, `u-${cls}`)),
      ],
    });
    expect(text()).toContain(
      'Not imported: Status of senses (1), Pronunciations (1), Etymologies (1), Reversal entries (1), Pictures (1), Lexical relations (1), Constituent charts (1), Media files (1).',
    );
    await view.unmount();
  });

  it('names the custom fields it leaves out', async () => {
    const custom = (name, guid) => `<Custom name="${name}">${ref(guid)}</Custom>`;
    const texts = [
      rt('StText', 'st-filled', `<Paragraphs>${ref('p-filled', 'o')}</Paragraphs>`),
      rt('StTxtPara', 'p-filled', '<Contents><Str><Run ws="en">Long.</Run></Str></Contents>'),
      rt('StText', 'st-empty', `<Paragraphs>${ref('p-empty', 'o')}</Paragraphs>`),
      rt('StTxtPara', 'p-empty', '<Contents><Str /></Contents>'),
    ];
    const { view, text } = await reviewBackup({
      words: [{ form: 'kai' }],
      rts: [
        ...texts,
        entry(
          'e1',
          { qaa: 'a' },
          { k1: '' },
          { inside: custom('Kin', 'l1') + custom('Story', 'st-filled') },
        ),
        entry(
          'e2',
          { qaa: 'b' },
          { k2: custom('Kin', 'l2') },
          { inside: custom('Story', 'st-empty') },
        ),
      ],
    });
    expect(text()).toContain('Not imported: Custom field “Kin” (2), Custom field “Story” (1).');
    await view.unmount();
  });

  it('waits for a recording being read before it imports or lets the file go', async () => {
    const { view, choose, button, text } = await reviewBackup(timed);
    expect(text()).toContain('Not chosen: story.wav');
    let release;
    reading.held = new Promise((r) => (release = r));
    const waiting = () =>
      [/^Import \d/, /^Add recordings/, /^Choose another file/].map((b) => button(b).disabled);
    expect(waiting()).toEqual([false, false, false]);
    await choose(view.container.querySelector('input[accept="audio/*,video/*"]'), [
      new File(['x'], 'story.wav', { type: 'audio/wav' }),
    ]);
    expect(waiting()).toEqual([true, true, true]);
    await view.step(() => release());
    reading.held = null;
    expect(button(/^Import \d/).disabled).toBe(false);
    expect(text()).toContain('Recordings: 1 of 1 text');
    await view.unmount();
  });
});

describe('the warnings of the review screen', () => {
  // A word that is not in its paragraph.
  it('are counted as warnings, whatever each is about', async () => {
    const { view, text } = await reviewBackup({
      words: [{ form: 'kai' }],
      paragraph: 'mo',
    });
    expect(text()).toMatch(/1 warning:Story: /);
    expect(text()).not.toContain('skipped');
    await view.unmount();
  });
});

describe('the orthographies of the review screen', () => {
  it('cannot share a name', async () => {
    const { view, button, type, text } = await reviewBackup({
      vernacular: 'qaa ipa new',
      words: [{ form: 'kai', forms: { ipa: 'kʰai', new: 'kay' } }],
    });
    const box = (ws) => view.container.querySelector(`input[aria-label="${ws}"]`);
    const said = 'An orthography with this name already exists';
    await type(box('ipa'), 'Other');
    expect(text()).not.toContain(said);
    expect(button(/^Import \d/).disabled).toBe(false);
    await type(box('new'), 'other ');
    expect(text()).toContain(said);
    expect(button(/^Import \d/).disabled).toBe(true);
    // An empty box keeps the writing system's tag.
    await type(box('new'), '');
    expect(button(/^Import \d/).disabled).toBe(false);
    await type(box('ipa'), 'new');
    expect(button(/^Import \d/).disabled).toBe(true);
    await view.unmount();
  });
});

describe('the main writing system on the review screen', () => {
  const word = (ka, ipa) =>
    `<word><item type="txt" lang="ka">${ka}</item><item type="txt" lang="ipa">${ipa}</item></word>`;
  const file = (name, langs, words) =>
    new File(
      [
        `<document version="2"><interlinear-text guid="${name}"><item type="title" lang="en">${name}</item>
        <paragraphs><paragraph><phrases><phrase><words>${words}</words></phrase></phrases></paragraph></paragraphs>
        <languages>${langs.map((l) => `<language lang="${l}" vernacular="true"/>`).join('')}</languages>
        </interlinear-text></document>`,
      ],
      name,
    );
  const review = async (files) => {
    const view = await renderComponent(
      <MemoryRouter>
        <ImportFlexProject format="flextext" />
      </MemoryRouter>,
    );
    const input = view.container.querySelector('input[type="file"]');
    Object.defineProperty(input, 'files', { value: files });
    await view.step(() => input.dispatchEvent(new Event('change', { bubbles: true })));
    for (let i = 0; i < 40 && !view.container.querySelector('#flex-project-name'); i += 1) {
      await view.step(() => new Promise((r) => setTimeout(r, 50)));
    }
    const importButton = () =>
      [...view.container.querySelectorAll('button')].find((el) =>
        /^Import \d/.test(el.textContent.trim()),
      );
    return { view, importButton, text: () => view.container.textContent };
  };
  const a = () => file('a.flextext', ['ka', 'ipa'], word('chalu', 'tʃalu'));
  const b = () => file('b.flextext', ['ipa', 'ka'], word('shipi', 'ʃipi'));

  it('is asked of texts in two, nothing picked, and Import waits for it', async () => {
    const { view, importButton, text } = await review([a(), b()]);
    const name = view.container.querySelector('#flex-project-name');
    await view.step(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(name, 'P');
      name.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const radios = [...view.container.querySelectorAll('input[name="flex-main-ws"]')];
    expect(radios.map((r) => [r.getAttribute('aria-label'), r.checked])).toEqual([
      ['ka', false],
      ['ipa', false],
    ]);
    expect(text()).toContain('· 1 paragraphSentence: chalu');
    expect(text()).toContain('· 1 paragraphSentence: ʃipi');
    expect(text()).not.toContain('Orthographies');
    expect(importButton().disabled).toBe(true);
    await view.step(() => radios[1].click());
    expect(importButton().disabled).toBe(false);
    expect(text()).toContain('The baseline text is in ipa.');
    await view.unmount();
  });

  it('is not asked of texts in one', async () => {
    const { view, text } = await review([a()]);
    expect(text()).not.toContain('Main writing system');
    expect(text()).toContain('The baseline text is in ka.');
    await view.unmount();
  });
});
