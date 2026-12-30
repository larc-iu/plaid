// The Link popover on the Analyze tab: the sentence it is open on is out of
// reach while it is, and let go however it closes.
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildRawDoc, resetIds } from '@/domain/test-helpers.js';
import { segmentServer } from '@/test/segmentServer.js';
import { click, mountTab, openDocument } from '@/test/sentenceTextPage.jsx';

vi.mock('./AutoAnalyzeDialog.jsx', () => ({ AutoAnalyzeDialog: () => null }));

const raw = () =>
  buildRawDoc({
    body: 'uno dos tres',
    words: [
      { id: 'w-1', begin: 0, end: 3 },
      { id: 'w-2', begin: 4, end: 7 },
      { id: 'w-3', begin: 8, end: 12 },
    ],
    sentences: [
      { id: 's-1', begin: 0, end: 4 },
      { id: 's-2', begin: 4, end: 8 },
      { id: 's-3', begin: 8, end: 12 },
    ],
    links: {
      labels: ['paraphrase of'],
      ends: [
        { id: 'e-1', sentence: 's-1' },
        { id: 'e-2', sentence: 's-2' },
      ],
      relations: [{ id: 'r-1', source: 'e-2', target: 'e-1', value: 'paraphrase of' }],
    },
  });

let view;
let doc;
beforeEach(async () => {
  resetIds();
  localStorage.clear();
  doc = openDocument(segmentServer(raw()));
  view = await mountTab('analyze', doc);
});

const $ = (sel) => view.container.querySelector(sel);
const sentence = (n) => $(`.igt-sentence[data-sentence-id="s-${n}"]`);
const linkButton = (n) => sentence(n).querySelector('.igt-slink-add');
const popover = () => document.querySelector('[data-sentence-link-popover]');
const held = () => view.container.querySelectorAll('[inert], .igt-sentence--held').length > 0;
const open = async () => {
  await click(linkButton(2));
  expect(popover()).not.toBe(null);
  expect(held()).toBe(true);
};
const closed = () => {
  expect(popover()).toBe(null);
  expect(held()).toBe(false);
};

describe('the sentence of an open Link popover is let go', () => {
  it('when a run or a lost right takes the document read-only', async () => {
    await open();
    await view.setContext({ readOnly: true });
    closed();
    await view.setContext({ readOnly: false });
    closed();
  });

  it('when a past version comes on screen, and on the way back', async () => {
    await open();
    const past = openDocument(segmentServer(raw()));
    Object.defineProperty(past, 'asOf', { value: '2026-01-01T00:00:00Z' });
    await view.setContext({ doc: past, readOnly: true, asOf: past.asOf });
    closed();
    await view.setContext({ doc, readOnly: false, asOf: null });
    closed();
  });

  it('when someone else removes the sentence', async () => {
    await open();
    await act(async () => {
      doc._applyRawPatch((next, info) => {
        const [first, , last] = info.sentenceTokenLayer.tokens;
        info.sentenceTokenLayer.tokens = [{ ...first, end: last.begin }, last];
      });
    });
    closed();
  });

  it('when its button is pressed again', async () => {
    await open();
    await click(linkButton(2));
    closed();
  });

  it('when Edit text is pressed, which opens its own bubble', async () => {
    await open();
    await click(sentence(2).querySelector('.igt-text-edit'));
    expect(popover()).toBe(null);
    expect($('.igt-sentence-text__box')).not.toBe(null);
  });
});

it('shows its button as open for its own popover, and not for a chip’s', async () => {
  await open();
  const title = document.getElementById(popover().getAttribute('aria-labelledby'));
  expect(title.textContent).toBe('Link sentence 2');
  expect(linkButton(2).getAttribute('aria-expanded')).toBe('true');
  await click(linkButton(2));
  await click(sentence(2).querySelector('.igt-slink__edit'));
  expect(popover()).not.toBe(null);
  expect(held()).toBe(true);
  expect(linkButton(2).getAttribute('aria-expanded')).toBe('false');
  // Its chip goes with the link.
  await click(
    [...popover().querySelectorAll('button')].find((b) => b.textContent === 'Remove link'),
  );
  closed();
  expect(document.activeElement).toBe(linkButton(2));
});
