import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  buildRawDoc,
  makeFakeClient,
  resetIds,
  makeIgtDoc,
  mountIsland,
  settle,
} from '@/domain/test-helpers.js';

// A sentence's play button (editor/sentencePlay.js): there only when the
// document has a recording and a segment overlaps the sentence, and it plays
// the stretch those segments cover, once. The player's element is faked, and
// its frames are run by hand.

vi.mock('@/utils/feedback', () => ({
  notifyWarning: vi.fn(),
  humanizeError: (e) => String(e),
  notifyInfo: vi.fn(),
  notifyError: vi.fn(),
}));

// Whether the recording is an MP3 of variable bitrate is read from its link
// (mp3Seekable.js, tested on its own). Here it is none.
vi.mock('@/domain/media/mp3Seekable.js', async (importOriginal) => ({
  ...(await importOriginal()),
  isVariableMp3At: async () => false,
}));
// The audio elements the player makes, newest last.
const elements = [];
const fakeElement = () => {
  const el = {
    paused: true,
    currentTime: 0,
    src: '',
    error: null,
    listeners: {},
    play: vi.fn(() => {
      el.paused = false;
      return Promise.resolve();
    }),
    pause: vi.fn(() => {
      el.paused = true;
    }),
    addEventListener: (type, fn) => {
      el.listeners[type] = fn;
    },
    removeEventListener: () => {},
    removeAttribute: () => {},
    load: () => {},
  };
  elements.push(el);
  return el;
};
vi.mock('@/components/documents/media/stretchPlayer.js', async (importOriginal) => {
  const real = await importOriginal();
  return {
    createStretchPlayer: (opts) => real.createStretchPlayer({ ...opts, makeElement: fakeElement }),
  };
});

// Frames run when the test says.
let frames = [];
const runFrames = () => {
  const now = frames;
  frames = [];
  for (const fn of now) fn();
};

// "the cat sat down": sentence 1 "the cat" (0-7), sentence 2 "sat down"
// (8-16). Segments: "the" 1-2 s, "cat sat" over both sentences 3-5 s.
const BODY = 'the cat sat down';
const WORDS = [
  { id: 'w-1', begin: 0, end: 3 },
  { id: 'w-2', begin: 4, end: 7 },
  { id: 'w-3', begin: 8, end: 11 },
  { id: 'w-4', begin: 12, end: 16 },
];
const SENTENCES = [
  { id: 's-1', begin: 0, end: 7 },
  { id: 's-2', begin: 8, end: 16 },
];
const segment = (id, begin, end, timeBegin, timeEnd) => ({
  id,
  text: 'text-1',
  begin,
  end,
  metadata: { timeBegin, timeEnd },
});

let host;
let editor;
let client;

const mount = ({
  segments,
  recording = true,
  readOnly = false,
  sentences = SENTENCES,
  lexicon = false,
} = {}) => {
  client = makeFakeClient();
  client.query = async () => ({ results: [] });
  client.documents.mediaLink = vi.fn(async () => ({
    url: 'https://core.test/media/doc-1?link=abc',
    expiresAt: new Date(Date.now() + 6 * 3600_000).toISOString(),
  }));
  const raw = buildRawDoc({
    body: BODY,
    words: WORDS,
    sentences,
    alignmentTokens: segments ?? [segment('a-1', 0, 3, 1, 2), segment('a-2', 4, 11, 3, 5)],
  });
  if (recording) raw.mediaUrl = '/api/v1/documents/doc-1/media?v=1';
  // `lexicon`: a vocabulary, which multi-word expressions are linked to.
  const doc = makeIgtDoc({
    raw,
    client,
    ...(lexicon
      ? {
          project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {} } },
          vocabularies: {
            v1: {
              id: 'v1',
              name: 'Lexicon',
              items: [{ id: 'i-cat', form: 'cat', metadata: { morphType: 'stem' } }],
              vocabLinks: [],
            },
          },
        }
      : {}),
  });
  ({ host, editor } = mountIsland(doc, { readOnly }));
  return doc;
};

const buttons = () => [...host.querySelectorAll('.igt-play')];
const buttonOf = (sentenceId) =>
  host.querySelector(`.igt-sentence[data-sentence-id="${sentenceId}"] .igt-play`);

beforeEach(() => {
  resetIds();
  elements.length = 0;
  frames = [];
  vi.stubGlobal('requestAnimationFrame', (fn) => {
    frames.push(fn);
    return frames.length;
  });
  vi.stubGlobal('cancelAnimationFrame', () => {});
});
afterEach(() => {
  editor?.destroy();
  host?.remove();
  editor = null;
  host = null;
  vi.unstubAllGlobals();
});

describe('which sentences have a play button', () => {
  it('gives one to each sentence a segment overlaps, under its number', () => {
    mount();
    expect(buttons()).toHaveLength(2);
    const btn = buttonOf('s-1');
    expect(btn.getAttribute('aria-label')).toBe('Play sentence');
    expect(btn.getAttribute('title')).toBe('Play sentence');
    // Beside the number, not among the hover tools.
    expect(btn.previousElementSibling.classList.contains('igt-sentence__num')).toBe(true);
  });

  it('gives none without a recording', () => {
    mount({ recording: false });
    expect(buttons()).toHaveLength(0);
  });

  it('gives none to a sentence no segment overlaps', () => {
    mount({ segments: [segment('a-1', 0, 3, 1, 2)] });
    expect(buttonOf('s-1')).not.toBeNull();
    expect(buttonOf('s-2')).toBeNull();
  });

  it('gives one to a reader too', () => {
    mount({ readOnly: true });
    expect(buttons()).toHaveLength(2);
  });

  it('links each of them to its first segment in Align, a reader’s too', () => {
    mount({ readOnly: true, segments: [segment('a-2', 4, 11, 3, 5)] });
    const links = [...host.querySelectorAll('.igt-align')].map((a) => a.getAttribute('href'));
    const to = '#/projects/proj-1/documents/doc-1?tab=media&view=align&segment=a-2';
    expect(links).toEqual([to, to]);
  });

  it('links nothing without a recording', () => {
    mount({ recording: false });
    expect(host.querySelectorAll('.igt-align')).toHaveLength(0);
  });

  it('is never one of the grid keys’ stops', () => {
    mount();
    expect(buttonOf('s-1').classList.contains('igt-field')).toBe(false);
    expect(editor._navFields().some((el) => el.classList.contains('igt-play'))).toBe(false);
  });

  it('does not read the recording until it is pressed', () => {
    mount();
    expect(client.documents.mediaLink).not.toHaveBeenCalled();
    expect(elements).toHaveLength(0);
  });
});

describe('playing a sentence', () => {
  it('plays from the first overlapping segment’s start to the last one’s end', async () => {
    mount();
    buttonOf('s-1').click();
    await settle();
    expect(client.documents.mediaLink).toHaveBeenCalledWith('doc-1');
    const [el] = elements;
    expect(el.src).toBe('https://core.test/media/doc-1?link=abc');
    // Sentence 1 has "the" (1-2 s) and, partly, "cat sat" (3-5 s), whole.
    expect(el.currentTime).toBe(1);
    expect(el.play).toHaveBeenCalledTimes(1);
    expect(buttonOf('s-1').classList.contains('is-playing')).toBe(true);
    expect(buttonOf('s-1').getAttribute('aria-label')).toBe('Stop');
  });

  it('stops by itself at the stretch’s end', async () => {
    mount();
    buttonOf('s-1').click();
    await settle();
    const [el] = elements;
    el.currentTime = 4.9;
    runFrames();
    expect(el.paused).toBe(false);
    el.currentTime = 5.02;
    runFrames();
    expect(el.paused).toBe(true);
    expect(el.currentTime).toBe(5);
    expect(buttonOf('s-1').classList.contains('is-playing')).toBe(false);
    expect(buttonOf('s-1').getAttribute('aria-label')).toBe('Play sentence');
    // Nothing loops.
    expect(el.play).toHaveBeenCalledTimes(1);
  });

  it('stops when pressed again while it plays', async () => {
    mount();
    buttonOf('s-1').click();
    await settle();
    const [el] = elements;
    buttonOf('s-1').click();
    expect(el.pause).toHaveBeenCalled();
    expect(el.paused).toBe(true);
    expect(buttonOf('s-1').classList.contains('is-playing')).toBe(false);
  });

  it('stops the sentence playing when another starts', async () => {
    mount();
    buttonOf('s-1').click();
    await settle();
    buttonOf('s-2').click();
    await settle();
    const [el] = elements;
    // One element, the link asked for once, sentence 2's stretch: "cat sat"
    // only, 3-5 s.
    expect(elements).toHaveLength(1);
    expect(client.documents.mediaLink).toHaveBeenCalledTimes(1);
    expect(el.currentTime).toBe(3);
    expect(buttonOf('s-1').classList.contains('is-playing')).toBe(false);
    expect(buttonOf('s-2').classList.contains('is-playing')).toBe(true);
  });

  it('draws again only the sentence that starts and the one that stops', async () => {
    mount();
    // The island's own first renders (its reads as it opens) go first.
    await settle(5);
    const render = vi.spyOn(editor, '_render');
    buttonOf('s-1').click();
    await settle();
    expect(render).toHaveBeenCalledWith(true, ['s-1']);
    buttonOf('s-2').click();
    await settle();
    expect(render).toHaveBeenCalledWith(true, ['s-1', 's-2']);
    buttonOf('s-2').click();
    expect(render).toHaveBeenCalledWith(true, ['s-2']);
    expect(render.mock.calls.some(([, scope]) => scope == null)).toBe(false);
  });

  it('leaves an open popover and a multi-word selection under way as they were, and plays', async () => {
    mount({ lexicon: true });
    await settle(5);
    const click = (el, init = {}) =>
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
    const form = (wordId) => host.querySelector(`[data-word-col="${wordId}"] .igt-token-form`);
    const selected = () =>
      [...host.querySelectorAll('.igt-token-form.is-selected')].map(
        (el) => el.closest('[data-word-col]').dataset.wordCol,
      );
    // Words being gathered in sentence 2.
    click(form('w-3'), { shiftKey: true });
    click(form('w-4'), { shiftKey: true });
    expect(selected()).toEqual(['w-3', 'w-4']);
    buttonOf('s-2').click();
    await settle();
    expect(selected()).toEqual(['w-3', 'w-4']);
    expect(buttonOf('s-2').classList.contains('is-playing')).toBe(true);
    // A word's popover open in sentence 1.
    editor._openPopover('w-1', 'word', form('w-1'));
    const open = editor._popover;
    expect(open).not.toBeNull();
    buttonOf('s-1').click();
    await settle();
    expect(editor._popover).toBe(open);
    expect(buttonOf('s-1').classList.contains('is-playing')).toBe(true);
  });

  it('stops when the tab goes', async () => {
    mount();
    buttonOf('s-1').click();
    await settle();
    const [el] = elements;
    editor.destroy();
    expect(el.paused).toBe(true);
  });
});
