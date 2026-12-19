import { describe, it, expect, afterEach, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { ElanFiles } from './ElanFiles.jsx';
import { ElanPreview } from './ElanPreview.jsx';
import { UnreadFiles } from './RefusedFiles.jsx';

let view;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const wav = { name: 'story.wav', size: 1000, type: 'audio/wav' };
const stray = { name: 'other.wav', size: 2000, type: 'audio/wav' };
const FILES = [
  { fileName: 'story.eaf', tiers: [1, 2], media: [{ url: 'story.wav' }] },
  { fileName: 'song.eaf', tiers: [1, 2], media: [{ url: 'song.wav' }] },
];
const DOCS = [
  { id: 'story.eaf', name: 'Story', sentences: [{}, {}] },
  { id: 'song.eaf', name: 'Song', sentences: [{}] },
];
const base = {
  files: FILES,
  mediaFiles: [wav, stray],
  media: { byFile: new Map([['story.eaf', wav]]) },
  durations: new Map(),
  documents: DOCS,
};
const rowOf = (name) =>
  [...view.container.querySelectorAll('li')]
    .filter((li) => !li.querySelector('ul') && li.textContent.includes(name))
    .map((li) => li.textContent.replace(/\s+/g, ' ').trim())[0];

describe('ElanFiles', () => {
  it('says on each file what it becomes, and nests its recording under it', async () => {
    view = await renderComponent(
      <MemoryRouter>
        <ElanFiles {...base} />
      </MemoryRouter>,
    );
    expect(rowOf('story.eaf')).toBe('story.eaf2 sentences');
    expect(rowOf('song.eaf')).toBe('song.eaf1 sentencerecording not chosen');
    expect(rowOf('other.wav')).toContain('no annotation file names this file');
    // With no project to compare against, nothing claims to be new.
    expect(view.container.textContent).not.toContain('new');
    expect(view.container.querySelector('[role="radiogroup"]')).toBeNull();
  });

  it('marks what the project has, asks once, and says where a kept recording goes', async () => {
    const imported = new Map([['story.eaf', { id: 'd1', name: 'Story', mediaUrl: null }]]);
    const picked = [];
    view = await renderComponent(
      <MemoryRouter>
        <ElanFiles
          {...base}
          imported={imported}
          projectId="p1"
          priorMode="skip"
          onPriorMode={(m) => picked.push(m)}
        />
      </MemoryRouter>,
    );
    expect(rowOf('story.eaf')).toContain('in this project as Story');
    expect(view.container.querySelector('a[href="/projects/p1/documents/d1"]')).not.toBeNull();
    expect(rowOf('song.eaf')).not.toContain('in this project');
    expect(rowOf('story.wav')).toContain('added to the document');
    expect(view.container.textContent).toContain('1 of these files was imported before');
    await view.step(() => view.container.querySelector('input[value="copy"]').click());
    expect(picked).toEqual(['copy']);
  });
});

describe('ElanPreview', () => {
  const build = {
    documents: [
      {
        name: 'Story',
        body: 'again fesan\nyai',
        sentences: [
          { begin: 0, end: 12, fields: { Translation: 'he takes it' } },
          { begin: 12, end: 15, fields: {} },
        ],
        words: [
          {
            begin: 0,
            end: 5,
            sentenceIndex: 0,
            fields: {},
            morphemes: [
              { form: 'a', morphType: null, fields: { Gloss: '3' } },
              { form: 'gain', morphType: null, fields: { Gloss: 'take' } },
            ],
          },
          { begin: 6, end: 11, sentenceIndex: 0, fields: {}, morphemes: [] },
          { begin: 12, end: 15, sentenceIndex: 1, fields: {}, morphemes: [] },
        ],
      },
    ],
  };

  it('draws the sentence as lines and steps to the next', async () => {
    view = await renderComponent(<ElanPreview build={build} />);
    const text = () => view.container.textContent;
    expect(text()).toContain('Sentence 1 of 2');
    expect(text()).toContain('a-gain');
    expect(text()).toContain('3-take');
    expect(text()).toContain('he takes it');
    await view.step(() => view.container.querySelector('[aria-label="Next sentence"]').click());
    expect(text()).toContain('Sentence 2 of 2');
    expect(text()).toContain('yai');
    expect(text()).not.toContain('a-gain');
  });

  it('draws nothing until the mapping builds a document', async () => {
    view = await renderComponent(<ElanPreview build={null} />);
    expect(view.container.textContent).toBe('');
  });
});

// A file naming several recordings lists each under it, chosen or not, and
// the quality of the mix is asked once for the batch.
describe('ElanFiles with several recordings on one file', () => {
  const ana = { name: 'ana.wav', size: 1000, type: 'audio/wav' };
  const ben = { name: 'ben.wav', size: 1000, type: 'audio/wav' };
  const twoFile = {
    fileName: 'talk.eaf',
    tiers: [1, 2],
    media: [{ url: 'ana.wav' }, { url: 'ben.wav' }, { url: 'cam.mp4' }],
  };
  const doc = {
    id: 'talk.eaf',
    name: 'Talk',
    sentences: [{}],
    mediaTracks: [
      { file: ana, name: 'ana.wav', offset: 0, speaker: 'Ana' },
      { file: ben, name: 'ben.wav', offset: -1.5, speaker: '' },
    ],
  };
  const props = {
    files: [twoFile],
    mediaFiles: [ana, ben],
    media: {
      byFile: new Map([['talk.eaf', ana]]),
      tracks: new Map([
        [
          'talk.eaf',
          [
            { name: 'ana.wav', timeOrigin: null, file: ana },
            { name: 'ben.wav', timeOrigin: 1500, file: ben },
            { name: 'cam.mp4', timeOrigin: null, file: null },
          ],
        ],
      ]),
    },
    durations: new Map([
      [ana, 10],
      [ben, 8],
    ]),
    sampleRates: new Map([
      [ana, 48000],
      [ben, 44100],
    ]),
    documents: [doc],
  };

  it('nests a row per recording, says which was not chosen, and asks the quality with sizes', async () => {
    view = await renderComponent(
      <MemoryRouter>
        <ElanFiles {...props} mixQuality="full" onMixQuality={() => {}} />
      </MemoryRouter>,
    );
    expect(rowOf('talk.eaf')).toContain('2 recordings, mixed into one');
    expect(rowOf('ana.wav')).toContain('Ana');
    expect(rowOf('ben.wav')).toContain('first 1.5 s skipped');
    expect(rowOf('cam.mp4')).toContain('recording not chosen');
    expect(view.container.textContent).not.toContain('no annotation file names this file');
    const radios = [...view.container.querySelectorAll('input[name="mix-quality"]')];
    expect(radios.map((r) => r.value)).toEqual(['full', 'small']);
    expect(radios[0].checked).toBe(true);
    // 10 s (ana runs longest) at 48 kHz and 16 kHz, two channels, 16-bit.
    expect(view.container.textContent).toContain('Full quality (48 kHz)· 1.9 MB');
    expect(view.container.textContent).toContain('Smaller (16 kHz)· 640 KB');
  });

  it('with a video chosen, names the one used and the rest as not used', async () => {
    const cam = { name: 'cam.mp4', size: 1000, type: 'video/mp4' };
    view = await renderComponent(
      <MemoryRouter>
        <ElanFiles
          {...props}
          mediaFiles={[cam, ben]}
          media={{
            byFile: new Map([['talk.eaf', cam]]),
            tracks: new Map([
              [
                'talk.eaf',
                [
                  { name: 'cam.mp4', mimeType: 'video/mp4', timeOrigin: null, file: cam },
                  { name: 'ben.wav', mimeType: 'audio/x-wav', timeOrigin: null, file: ben },
                ],
              ],
            ]),
          }}
          documents={[{ ...doc, mediaTracks: null, mediaFile: cam }]}
          maxBytes={10}
        />
      </MemoryRouter>,
    );
    expect(rowOf('talk.eaf')).not.toContain('mixed');
    expect(rowOf('cam.mp4')).not.toContain('not used');
    expect(rowOf('ben.wav')).toContain('not used');
    expect(rowOf('ben.wav')).not.toContain('MP3');
    expect(view.container.querySelector('input[name="mix-quality"]')).toBeNull();
  });

  it('lists two recordings of one name from two folders with no key clash', async () => {
    const left = { name: 'take.wav', size: 1000, type: 'audio/wav' };
    const right = { name: 'take.wav', size: 1000, type: 'audio/wav' };
    const stray1 = { name: 'x.wav', size: 1, type: 'audio/wav' };
    const stray2 = { name: 'x.wav', size: 1, type: 'audio/wav' };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    view = await renderComponent(
      <MemoryRouter>
        <ElanFiles
          {...props}
          mediaFiles={[left, right, stray1, stray2]}
          media={{
            byFile: new Map([['talk.eaf', left]]),
            tracks: new Map([
              [
                'talk.eaf',
                [
                  { name: 'a/take.wav', mimeType: 'audio/x-wav', timeOrigin: null, file: left },
                  { name: 'b/take.wav', mimeType: 'audio/x-wav', timeOrigin: null, file: right },
                ],
              ],
            ]),
          }}
          documents={[{ ...doc, mediaTracks: null }]}
        />
      </MemoryRouter>,
    );
    const said = spy.mock.calls.map((c) => c.join(' ')).join('\n');
    spy.mockRestore();
    expect(said).not.toMatch(/same key/);
  });

  it('says when the mix is over the server limit', async () => {
    view = await renderComponent(
      <MemoryRouter>
        <ElanFiles {...props} mixQuality="full" maxBytes={1000 * 1000} />
      </MemoryRouter>,
    );
    expect(view.container.textContent).toContain(
      'This server accepts 1.0 MB. The mix for Talk is 1.9 MB.',
    );
  });
});

// A whole folder's other files: counted with their kinds, the names folded
// (RP12 F13). A few are named in the line.
describe('UnreadFiles', () => {
  it('counts many files not read, by kind, and names a few', async () => {
    const many = ['a.PitchTier', 'b.PitchTier', 'a_tsconf.xml', 'b_tsconf.xml', 's.pfsx', 't.pfsx'];
    view = await renderComponent(
      <MemoryRouter>
        <UnreadFiles files={many.map((name) => ({ name }))} />
      </MemoryRouter>,
    );
    expect(view.container.textContent).toContain('Not read: 6 files (PitchTier, xml, pfsx)');
    expect(view.container.querySelector('details').textContent).toContain(
      'a.PitchTier, b.PitchTier',
    );
    await view.unmount();
    view = await renderComponent(
      <MemoryRouter>
        <UnreadFiles files={[{ name: 'README.md' }, { name: 's.pfsx' }]} />
      </MemoryRouter>,
    );
    expect(view.container.textContent).toContain('Not read: README.md, s.pfsx');
    expect(view.container.querySelector('details')).toBeNull();
  });
});
