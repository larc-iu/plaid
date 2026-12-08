import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  buildRawDoc,
  makeFakeClient,
  makeIgtDoc,
  mountIsland,
  resetIds,
  settle,
} from '@/domain/test-helpers.js';
import { __test as i18nTest } from '@ui/lib/i18n.js';
import documentsFr from '@/locales/fr/documents.json';
import commonFr from '@ui/locales/fr/common.json';

// Links between sentences in the Analyze grid (editor/sentenceLinks.js): a
// chip on each of the two sentences, stating the link and linking to the
// other sentence by the number the grid shows, and the Link action among a
// sentence's tools. The popover that makes and changes links is the page's.

vi.mock('@/utils/feedback', () => ({
  notifyWarning: vi.fn(),
  humanizeError: (e) => String(e),
  notifyInfo: vi.fn(),
  notifyError: vi.fn(),
}));

const BODY = 'a. b. c.';
const SENTENCES = [
  { id: 's-1', begin: 0, end: 3 },
  { id: 's-2', begin: 3, end: 6 },
  { id: 's-3', begin: 6, end: 8 },
];
const WORDS = [
  { id: 'w-1', begin: 0, end: 1 },
  { id: 'w-2', begin: 3, end: 4 },
  { id: 'w-3', begin: 6, end: 7 },
];
// Sentence 3 is an ungrammatical form of sentence 1.
const LINKED = {
  ends: [
    { id: 'e-1', sentence: 's-1' },
    { id: 'e-3', sentence: 's-3' },
  ],
  relations: [{ id: 'r-1', source: 'e-3', target: 'e-1', value: 'ungrammatical form of' }],
};

let mounted;
const mount = ({
  links = LINKED,
  body = BODY,
  sentences = SENTENCES,
  words = WORDS,
  ...opts
} = {}) => {
  const client = makeFakeClient();
  client.query = async () => ({ results: [] });
  const doc = makeIgtDoc({
    raw: buildRawDoc({ body, sentences, words, links }),
    project: { id: 'proj-1', vocabs: [], config: {}, maintainers: [], writers: [] },
    client,
    user: null,
    asOf: opts.asOf ?? null,
  });
  const onSentenceLink = vi.fn();
  mounted = mountIsland(doc, { onSentenceLink, readOnly: !!opts.readOnly });
  return { doc, host: mounted.host, editor: mounted.editor, onSentenceLink };
};

const sentenceEl = (host, id) => host.querySelector(`.igt-sentence[data-sentence-id="${id}"]`);
const chips = (host, id) =>
  [...(sentenceEl(host, id)?.querySelectorAll('.igt-slink') || [])].map((c) => ({
    text: c.querySelector('.igt-slink__go').textContent.replace(/\s+/g, ' ').trim(),
    said: c.querySelector('.igt-slink__go').getAttribute('aria-label'),
    href: c.querySelector('.igt-slink__go').getAttribute('href'),
    edit: !!c.querySelector('.igt-slink__edit'),
  }));

beforeEach(() => {
  resetIds();
  window.location.hash = '';
});
afterEach(async () => {
  mounted?.destroy();
  mounted = null;
  await i18nTest.switchLanguage('en');
});

describe('a link shows on both of its sentences', () => {
  it('reads from the linked sentence and to it, by the numbers the grid shows', () => {
    const { host } = mount();
    expect(chips(host, 's-3')).toEqual([
      {
        text: 'ungrammatical form of 1',
        said: 'This sentence → sentence 1: “ungrammatical form of”',
        href: '#/projects/proj-1/documents/doc-1?tab=analyze&focusSentence=s-1',
        edit: true,
      },
    ]);
    expect(chips(host, 's-1')).toEqual([
      {
        text: '3 ungrammatical form of',
        said: 'Sentence 3 → this sentence: “ungrammatical form of”',
        href: '#/projects/proj-1/documents/doc-1?tab=analyze&focusSentence=s-3',
        edit: true,
      },
    ]);
    expect(sentenceEl(host, 's-2').querySelector('.igt-sentence-links')).toBeNull();
    expect(sentenceEl(host, 's-1').querySelector('.igt-sentence-links__label').textContent).toBe(
      'Links',
    );
  });

  it('links to the other sentence in the view the page is at, a past one included', () => {
    window.location.hash =
      '#/projects/proj-1/documents/doc-1?tab=analyze&asOf=2026-11-01T00%3A00%3A00Z&focusWord=4';
    const { host } = mount();
    expect(chips(host, 's-3')[0].href).toBe(
      '#/projects/proj-1/documents/doc-1?tab=analyze&asOf=2026-11-01T00%3A00%3A00Z&focusSentence=s-1',
    );
  });

  it('puts the sentence in view on a second click of the chip the page is at already', () => {
    const { host, editor } = mount();
    const spy = vi.spyOn(editor, 'focusSentence').mockImplementation(() => {});
    const go = sentenceEl(host, 's-3').querySelector('.igt-slink__go');
    window.location.hash = go.getAttribute('href');
    go.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    expect(spy).toHaveBeenCalledWith({ documentId: 'doc-1', focus: 's-1' });
  });

  it('shows the new numbers after a split moves them, and the label a relabel gives', async () => {
    const { host, doc } = mount();
    expect(await doc.splitSentence(5)).toBe(true);
    await settle();
    expect(chips(host, 's-3')[0].text).toBe('ungrammatical form of 1');
    expect(chips(host, 's-1')[0].text).toBe('4 ungrammatical form of');
    expect(await doc.relabelSentenceLink('r-1', 'paraphrase of')).toBe(true);
    await settle();
    expect(chips(host, 's-3')[0].text).toBe('paraphrase of 1');
  });

  it('shows a link as it is made, before the server answers', async () => {
    const { host, doc } = mount({ links: {} });
    doc.linkSentences('s-2', 's-1', 'paraphrase of');
    await settle();
    expect(chips(host, 's-2').map((c) => c.text)).toEqual(['paraphrase of 1']);
    expect(chips(host, 's-1').map((c) => c.text)).toEqual(['2 paraphrase of']);
  });
});

describe('who may change a link', () => {
  it('offers Link among a sentence’s tools, and opens the page’s popover on it', () => {
    const { host, onSentenceLink } = mount();
    const link = sentenceEl(host, 's-2').querySelector('.igt-slink-add');
    expect(link.textContent.trim()).toBe('Link');
    link.click();
    expect(onSentenceLink).toHaveBeenCalledWith({
      mode: 'create',
      sentenceId: 's-2',
      anchor: link,
    });
  });

  it('opens the popover on a chip’s change button for that link', () => {
    const { host, onSentenceLink } = mount();
    const edit = sentenceEl(host, 's-1').querySelector('.igt-slink__edit');
    edit.click();
    expect(onSentenceLink).toHaveBeenCalledWith({
      mode: 'edit',
      sentenceId: 's-1',
      linkId: 'r-1',
      anchor: edit,
    });
  });

  it('shows the chips read-only, with no Link and no change button', () => {
    const { host } = mount({ readOnly: true });
    expect(chips(host, 's-3')).toEqual([expect.objectContaining({ edit: false })]);
    expect(host.querySelector('.igt-slink-add')).toBeNull();
  });

  it('shows them in a past state of the document the same way', () => {
    const { host } = mount({ asOf: '2026-11-01T00:00:00Z', readOnly: true });
    expect(chips(host, 's-1').map((c) => c.text)).toEqual(['3 ungrammatical form of']);
    expect(host.querySelector('.igt-slink__edit')).toBeNull();
  });

  it('offers Link in a project without the link layers, which its first link makes', () => {
    const { host } = mount({ links: null });
    expect(host.querySelector('.igt-slink-add')).not.toBeNull();
    expect(host.querySelector('.igt-sentence-links')).toBeNull();
  });
});

describe('direction and language', () => {
  it('lays the chips out with an Arabic sentence, each chip taking its own direction', () => {
    // "قرأ. الولد." Two sentences.
    const { host } = mount({
      body: 'قرأ. الولد.',
      sentences: [
        { id: 's-1', begin: 0, end: 5 },
        { id: 's-2', begin: 5, end: 11 },
      ],
      words: [
        { id: 'w-1', begin: 0, end: 3 },
        { id: 'w-2', begin: 5, end: 10 },
      ],
      links: {
        ends: [
          { id: 'e-1', sentence: 's-1' },
          { id: 'e-2', sentence: 's-2' },
        ],
        relations: [{ id: 'r-1', source: 'e-2', target: 'e-1', value: 'paraphrase of' }],
      },
    });
    const sentence = sentenceEl(host, 's-2');
    expect(sentence.getAttribute('dir')).toBe('rtl');
    expect(sentence.querySelector('.igt-slink__go').getAttribute('dir')).toBe('auto');
    expect(chips(host, 's-2')[0].text).toBe('paraphrase of 1');
  });

  it('words the chips in French', async () => {
    await i18nTest.switchLanguage('fr', { ...commonFr, ...documentsFr });
    const { host } = mount();
    // The stored label as data, in no French sentence. The full reading is the name.
    expect(chips(host, 's-1')[0].text).toBe('3 ungrammatical form of');
    expect(chips(host, 's-1')[0].said).toBe('Phrase 3 → cette phrase : « ungrammatical form of »');
    expect(sentenceEl(host, 's-2').querySelector('.igt-slink-add').textContent.trim()).toBe('Lier');
  });
});
