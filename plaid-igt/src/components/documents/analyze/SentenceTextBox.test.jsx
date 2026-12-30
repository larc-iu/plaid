// The box Edit text opens on a sentence in Analyze: where it opens and what
// it holds, the keys that save and cancel, where focus goes, what it refuses,
// who is offered it, and what becomes of typed text when something else
// happens to the document or the page meanwhile.
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hasUnsavedDraft } from '@ui/hooks/useUnsavedDraft.js';
import { buildRawDoc, resetIds } from '@/domain/test-helpers.js';
import { segmentServer } from '@/test/segmentServer.js';
import {
  click,
  mountTab,
  openDocument,
  press,
  typeOver,
  untilSaved,
} from '@/test/sentenceTextPage.jsx';

const toasts = vi.hoisted(() => ({ list: [] }));
vi.mock('@/utils/feedback', async (orig) => ({
  ...(await orig()),
  notifyInfo: (m) => toasts.list.push(m),
  notifyWarning: (m) => toasts.list.push(m),
  notifySuccess: (m) => toasts.list.push(m),
}));
vi.mock('./AutoAnalyzeDialog.jsx', () => ({ AutoAnalyzeDialog: () => null }));

// `lines` joined by `between`, each a sentence that ends with it, and a word
// per run of letters.
function serverOf(lines, between = '\n') {
  const body = lines.join(between);
  const words = [...body.matchAll(/\p{L}+/gu)].map((m, i) => ({
    id: `w-${i + 1}`,
    begin: m.index,
    end: m.index + m[0].length,
  }));
  let at = 0;
  const sentences = lines.map((line, i) => {
    const begin = at;
    at += line.length + (i < lines.length - 1 ? between.length : 0);
    return { id: `s-${i + 1}`, begin, end: at };
  });
  return segmentServer(buildRawDoc({ body, words, sentences }));
}

let view;
let doc;
let server;
const open = async (lines = ['uno dos', 'tres cuatro', 'cinco'], { between, ctx } = {}) => {
  server = serverOf(lines, between);
  doc = openDocument(server);
  view = await mountTab('analyze', doc, ctx);
};
const $ = (sel) => view.container.querySelector(sel);
const box = () => $('.igt-sentence-text__box');
const sentence = (n) => $(`.igt-sentence[data-sentence-id="s-${n}"]`);
const editButton = (n) => sentence(n).querySelector('.igt-text-edit');
const cell = (wordId) => $(`[data-word-col="${wordId}"] .igt-morph-field`);
const type = (text) => typeOver(box(), box().selectionStart, box().selectionEnd, text);
const alertText = () => $('.igt-sentence-text [role="alert"]')?.textContent ?? null;

beforeEach(() => {
  resetIds();
  localStorage.clear();
  toasts.list = [];
});

describe('Edit text', () => {
  it('opens on the sentence pressed, with its own text and the caret at its end', async () => {
    await open();
    await click(editButton(2));
    expect(sentence(2).contains(box())).toBe(true);
    expect(box().value).toBe('tres cuatro');
    expect(document.activeElement).toBe(box());
    expect([box().selectionStart, box().selectionEnd]).toEqual([11, 11]);
    expect(box().getAttribute('dir')).toBe('auto');
    expect(box().getAttribute('aria-label')).toBe('Text of sentence 2');
  });

  it('puts the rest of its sentence out of reach while open, and no other sentence', async () => {
    await open();
    await click(editButton(2));
    expect(sentence(2).querySelector('.igt-grid').inert).toBe(true);
    expect(sentence(2).querySelector('.igt-sentence__tools').closest('[inert]')).toBe(null);
    expect(editButton(2).getAttribute('aria-expanded')).toBe('true');
    expect(sentence(1).querySelector('[inert]')).toBe(null);
    await press(box(), 'Escape');
    expect(sentence(2).querySelector('[inert]')).toBe(null);
    expect(editButton(2).getAttribute('aria-expanded')).toBe('false');
  });

  it('closes on a press outside, and stays while text in it is not saved', async () => {
    const pressAt = (el) =>
      act(async () => void el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })));
    await open();
    await click(editButton(2));
    await pressAt(box());
    await pressAt(editButton(2));
    expect(box()).not.toBe(null);
    await type('x');
    await pressAt(document.body);
    expect(box().value).toBe('tres cuatrox');
    await press(box(), 'Escape');
    await click(editButton(2));
    await pressAt(document.body);
    expect(box()).toBe(null);
    expect(server.sent).toEqual([]);
  });

  it('is drawn and focused before the press is over', async () => {
    await open();
    const button = editButton(1);
    let focused;
    await act(async () => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      focused = document.activeElement === box() && box() != null;
    });
    expect(focused).toBe(true);
  });

  it('opens on Shift+F2 from a cell, and Escape goes back to the cell with nothing sent', async () => {
    await open();
    cell('w-3').focus();
    await press(cell('w-3'), 'F2', { shiftKey: true });
    expect(box().value).toBe('tres cuatro');
    await type('x');
    await press(box(), 'Escape');
    expect(box()).toBe(null);
    expect(document.activeElement).toBe(cell('w-3'));
    expect(server.sent).toEqual([]);
    expect(hasUnsavedDraft()).toBe(null);
  });

  it('goes back to its own button when the button was pressed', async () => {
    await open();
    editButton(3).focus();
    await click(editButton(3));
    await press(box(), 'Escape');
    expect(document.activeElement).toBe(editButton(3));
  });

  it('saves on Enter, closes, and goes back to the cell it was opened from', async () => {
    await open();
    cell('w-4').focus();
    await press(cell('w-4'), 'F2', { shiftKey: true });
    await type('s ya');
    await press(box(), 'Enter');
    await untilSaved(doc);
    expect(server.body).toBe('uno dos\ntres cuatros ya\ncinco');
    expect(box()).toBe(null);
    expect(document.activeElement).toBe(cell('w-4'));
    expect(cell('w-4').disabled).toBe(false);
    // The status of the grid says it is saved, no toast does.
    expect(toasts.list).toEqual([]);
  });

  // A save held on its way: `land` lets it go.
  const heldSave = () => {
    const held = { land: null };
    const { edit } = server.client.texts;
    server.client.texts.edit = async (...args) => {
      server.client.texts.edit = edit;
      await new Promise((r) => {
        held.land = r;
      });
      return edit(...args);
    };
    return held;
  };
  const pressAll = async (typed) => {
    for (const key of typed) await press(document.activeElement, key);
  };

  it('takes no typing while a save is on its way, and gives the keys to the cell it was opened from', async () => {
    await open();
    cell('w-4').focus();
    await press(cell('w-4'), 'F2', { shiftKey: true });
    await type('s');
    const held = heldSave();
    // Enter pressed twice is no key of the cell's.
    await pressAll(['Enter', 'Enter']);
    await vi.waitFor(() => expect(held.land).toBeTypeOf('function'));
    expect(document.activeElement).toBe(box());
    expect(box().readOnly).toBe(true);
    await pressAll(['d', 'o', 'g']);
    expect(box().value).toBe('tres cuatros');
    await act(async () => held.land());
    await untilSaved(doc);
    expect(server.body).toBe('uno dos\ntres cuatros\ncinco');
    expect(box()).toBe(null);
    expect(document.activeElement).toBe(cell('w-4'));
    expect(cell('w-4').value).toContain('dog');
  });

  it('takes none either while the document is read before a save that deletes', async () => {
    await open();
    cell('w-4').focus();
    await press(cell('w-4'), 'F2', { shiftKey: true });
    await typeOver(box(), 10, 11, '');
    let read;
    const reload = doc.reload.bind(doc);
    doc.reload = async () => {
      await new Promise((r) => {
        read = r;
      });
      return reload();
    };
    await press(box(), 'Enter');
    await vi.waitFor(() => expect(read).toBeTypeOf('function'));
    expect(box().readOnly).toBe(true);
    await act(async () => read());
    await untilSaved(doc);
    expect(server.body).toBe('uno dos\ntres cuatr\ncinco');
    expect(box()).toBe(null);
  });

  it('gives a key pressed during a save that is refused to no cell', async () => {
    await open();
    cell('w-4').focus();
    await press(cell('w-4'), 'F2', { shiftKey: true });
    await type('s');
    const held = heldSave();
    await press(box(), 'Enter');
    await vi.waitFor(() => expect(held.land).toBeTypeOf('function'));
    await pressAll(['d']);
    server.otherSaves([{ type: 'insert', index: 19, value: 'z' }]);
    await act(async () => held.land());
    await untilSaved(doc);
    expect(box().value).toBe('tres cuatros');
    expect(box().readOnly).toBe(false);
    await press(box(), 'Escape');
    expect(document.activeElement).toBe(cell('w-4'));
    expect(cell('w-4').value).not.toContain('d');
  });

  it('saves nothing for a text left as it was', async () => {
    await open();
    await click(editButton(1));
    await press(box(), 'Enter');
    await untilSaved(doc);
    expect(box()).toBe(null);
    expect(server.sent).toEqual([]);
  });

  it('refuses an emptied box and a line break, and says why until something is typed', async () => {
    await open();
    await click(editButton(2));
    await typeOver(box(), 0, 11, '');
    await press(box(), 'Enter');
    await untilSaved(doc);
    expect(alertText()).toBe('Type at least one character.');
    await type('  ');
    expect(alertText()).toBe(null);
    await press(box(), 'Enter');
    await untilSaved(doc);
    expect(alertText()).toBe('Type at least one character.');
    await typeOver(box(), 0, 2, 'tres\ncuatro');
    await press(box(), 'Enter');
    await untilSaved(doc);
    expect(alertText()).toBe('No line breaks. Use Tokenize to split a sentence.');
    expect(server.sent).toEqual([]);
    expect(document.activeElement).toBe(box());
  });

  it('leaves an Enter of an input method to it', async () => {
    await open();
    await click(editButton(1));
    await type('x');
    await press(box(), 'Enter', { isComposing: true });
    await untilSaved(doc);
    expect(server.sent).toEqual([]);
    expect(box()).not.toBe(null);
  });

  it('is not offered to a reader or while the document is read-only', async () => {
    await open(undefined, { ctx: { readOnly: true, canWrite: false } });
    expect($('.igt-text-edit')).toBe(null);
    await act(async () => cell('w-1').dispatchEvent(new FocusEvent('focus')));
    await press(sentence(1), 'F2', { shiftKey: true });
    expect(box()).toBe(null);
  });

  // Typed there, the text would join the first word of the next sentence.
  it('is not offered on a sentence of whitespace only', async () => {
    await open(['uno', ' ', 'dos']);
    expect(editButton(1)).toBeTruthy();
    expect(editButton(2)).toBe(null);
    expect(editButton(3)).toBeTruthy();
    view.container.querySelector('.igt-sentence[data-sentence-id="s-2"]').tabIndex = -1;
    sentence(2).focus();
    await press(sentence(2), 'F2', { shiftKey: true });
    expect(box()).toBe(null);
  });

  it('keeps an open box and its text while a run holds the document, and saves nothing', async () => {
    await open();
    await click(editButton(1));
    await type('x');
    await view.setContext({ readOnly: true });
    expect(box().value).toBe('uno dosx');
    expect(box().readOnly).toBe(true);
    await press(box(), 'Enter');
    await untilSaved(doc);
    expect(server.sent).toEqual([]);
    await view.setContext({ readOnly: false });
    expect(box().value).toBe('uno dosx');
  });

  it('goes to another sentence when nothing is typed, and back to the open box when something is', async () => {
    await open();
    await click(editButton(1));
    await click(editButton(2));
    expect(box().value).toBe('tres cuatro');
    expect(view.container.querySelectorAll('.igt-sentence-text__box').length).toBe(1);
    await type('x');
    editButton(3).focus();
    await click(editButton(3));
    expect(box().value).toBe('tres cuatrox');
    expect(document.activeElement).toBe(box());
    expect(toasts.list).toEqual(['The text of sentence 2 is not saved.']);
  });

  it('keeps typed text through a page turn, and leaving the document asks first', async () => {
    localStorage.setItem('plaid_igt_analyze_page_size', '5');
    await open(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
    await click(editButton(2));
    await type('x');
    expect(hasUnsavedDraft()).not.toBe(null);
    const turn = (label) => click($(`.igt-pager__btn[aria-label="${label}"]`));
    await turn('Next page');
    expect(box()).toBe(null);
    // Its own page again when another sentence is asked for.
    await click(editButton(7));
    expect(sentence(2).contains(box())).toBe(true);
    expect(box().value).toBe('bx');
    expect(document.activeElement).toBe(box());
    await press(box(), 'Enter');
    await untilSaved(doc);
    expect(server.body).toBe('a\nbx\nc\nd\ne\nf\ng');
  });
});

// A History entry puts another document on the same tab, and the way back
// from it puts this one there again. The question before it says that leaving
// loses the typed text.
it('drops typed text when a past version is put on screen', async () => {
  await open();
  await click(editButton(2));
  await type('x');
  const past = openDocument(serverOf(['uno', 'dos']));
  Object.defineProperty(past, 'asOf', { value: '2026-01-01T00:00:00Z' });
  await view.setContext({ doc: past, readOnly: true, asOf: past.asOf });
  expect(box()).toBe(null);
  expect($('.igt-sentence')).not.toBe(null);
  expect(hasUnsavedDraft()).toBe(null);
  await view.setContext({ doc, readOnly: false, asOf: null });
  expect(box()).toBe(null);
  await click(editButton(2));
  expect(box().value).toBe('tres cuatro');
  expect(toasts.list).toEqual([]);
});

describe('a text changed by someone else meanwhile', () => {
  it('takes an edit elsewhere in it', async () => {
    await open();
    await click(editButton(2));
    await type('s');
    server.otherSaves([{ type: 'insert', index: 0, value: 'hoy ' }]);
    await press(box(), 'Enter');
    await untilSaved(doc);
    expect(server.body).toBe('hoy uno dos\ntres cuatros\ncinco');
    expect(box()).toBe(null);
  });

  it('refuses an edit of the same passage and keeps the box', async () => {
    await open();
    await click(editButton(2));
    await type('s');
    server.otherSaves([{ type: 'insert', index: 19, value: 'z' }]);
    await press(box(), 'Enter');
    await untilSaved(doc);
    expect(server.body).toBe('uno dos\ntres cuatroz\ncinco');
    expect(box().value).toBe('tres cuatros');
    expect(alertText()).toContain('Changed elsewhere in the same passage.');
    await press(box(), 'Escape');
    await click(editButton(2));
    expect(box().value).toBe('tres cuatroz');
  });

  it('closes when the sentence is gone, and says the text is not saved', async () => {
    await open();
    await click(editButton(2));
    await type('x');
    await act(async () => {
      doc._applyRawPatch((next, info) => {
        const [first, , last] = info.sentenceTokenLayer.tokens;
        info.sentenceTokenLayer.tokens = [{ ...first, end: last.begin }, last];
      });
    });
    expect(box()).toBe(null);
    expect(toasts.list).toEqual(['Sentence 2 was removed elsewhere. The typed text is not saved.']);
    expect(hasUnsavedDraft()).toBe(null);
  });
});

// With no space between two sentences the server gives text typed where they
// meet to one of them by its own rule. The box is of one sentence.
describe('text typed at the very edge of a sentence with no space beside it', () => {
  const lines = ['uno.', 'dos.'];
  const sentOps = () => server.sent.find((r) => r.kind === 'texts.edit').args[1];

  it('joins the sentence before when typed at its end', async () => {
    await open(lines, { between: '' });
    await click(editButton(1));
    await type(' ya');
    await press(box(), 'Enter');
    await untilSaved(doc);
    expect(sentOps()).toEqual([{ type: 'insert', index: 4, value: ' ya', side: 'before' }]);
  });

  it('joins the sentence after when typed at its start', async () => {
    await open(lines, { between: '' });
    await click(editButton(2));
    await typeOver(box(), 0, 0, 'y ');
    await press(box(), 'Enter');
    await untilSaved(doc);
    expect(sentOps()).toEqual([{ type: 'insert', index: 4, value: 'y ', side: 'after' }]);
  });

  // The server keeps what a retyped stretch shares with the old text, so this
  // is text typed at the edge too.
  it('joins its sentence when the character at the edge is deleted and typed again first', async () => {
    await open(lines, { between: '' });
    await click(editButton(1));
    await typeOver(box(), 3, 4, '');
    await typeOver(box(), 3, 3, '. ya');
    await press(box(), 'Enter');
    await untilSaved(doc);
    expect(sentOps()).toEqual([
      { type: 'replace', index: 3, length: 1, value: '. ya', side: 'before' },
    ]);
    await view.unmount();
    await open(lines, { between: '' });
    await click(editButton(2));
    await typeOver(box(), 0, 1, 'y d');
    await press(box(), 'Enter');
    await untilSaved(doc);
    expect(sentOps()).toEqual([
      { type: 'replace', index: 4, length: 1, value: 'y d', side: 'after' },
    ]);
  });
});
