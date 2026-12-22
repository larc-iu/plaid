// A transcript row's text is saved as the Baseline tab saves it, and asks
// first as that save asks when it deletes glossed words (H10-3). Retyping a
// row whole deleted its words with their glosses and said nothing, where the
// same edit on the Baseline tab asked "Save baseline changes? Deletes 3 words
// and 3 annotations.". The document is the real one, against a server that
// keeps what it stores (test/segmentServer.js).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { ConfirmProvider, useConfirm } from '@ui/components/shared/ConfirmProvider';
import { useState } from 'react';
import { DocumentProvider } from '../contexts/DocumentContext.jsx';
import { TranscriptList } from './TranscriptList.jsx';
import { buildRawDoc, resetIds, makeIgtDoc, settle } from '@/domain/test-helpers.js';
import { segmentServer } from '@/test/segmentServer.js';
import { notifyWarning } from '@/utils/feedback';
import { createPlaybackClock } from './playbackClock.js';

const clockAt = (time) => {
  const clock = createPlaybackClock();
  clock.set(time);
  return clock;
};

vi.mock('@/utils/feedback', () => ({
  notifyWarning: vi.fn(),
  notifyError: () => {},
}));

const seg = (id, begin, end, timeBegin, timeEnd) => ({
  id,
  text: 'text-1',
  begin,
  end,
  metadata: { timeBegin, timeEnd },
});

//            0         1         2         3
//            0123456789012345678901234567890123
const BODY = 'uno dos tres\ncuatro cinco seis';
const WORDS = [...BODY.matchAll(/\S+/g)].map((m, i) => ({
  id: `w-${i + 1}`,
  begin: m.index,
  end: m.index + m[0].length,
}));

// Two lines, a segment and a sentence each, every morpheme of the second
// glossed when `glossed`.
const RAW = (glossed = true) => {
  const raw = buildRawDoc({
    body: BODY,
    words: WORDS,
    sentences: [
      { id: 's-1', begin: 0, end: 13 },
      { id: 's-2', begin: 13, end: 30 },
    ],
    alignmentTokens: [seg('a-1', 0, 12, 1, 3), seg('a-2', 13, 30, 4, 6)],
  });
  const morphs = raw.textLayers[0].tokenLayers.find((l) => l.id === 'morphL');
  morphs.spanLayers[0].spans = glossed
    ? morphs.tokens
        .filter((m) => m.begin >= 13)
        .map((m) => ({ id: `g-${m.id}`, tokens: [m.id], value: `g.${BODY.slice(m.begin, m.end)}` }))
    : [];
  return raw;
};

const setValue = (el, value) => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const press = (el, key) =>
  el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
const row = (root, n) => root.querySelector(`textarea[aria-label="Segment ${n} text"]`);
const dialog = () => document.querySelector('[role="alertdialog"]');
const button = (label) =>
  [...(dialog()?.querySelectorAll('button') ?? [])].find((b) => b.textContent === label);

const makeOps = () => ({
  mediaReady: true,
  clock: clockAt(0),
  duration: 10,
  getCurrentTime: () => null,
  segmentFocusRequest: null,
  isPlaying: false,
  playingNow: () => false,
  playingSelection: null,
  selection: null,
  setSelection: vi.fn(),
  setPopoverOpened: vi.fn(),
  playRange: vi.fn(),
  playRangeFromHere: vi.fn(),
  pausePlayback: vi.fn(),
  togglePlayback: vi.fn(),
  autoPlayOnFocus: false,
  setAutoPlayOnFocus: vi.fn(),
  handleDeleteAlignment: vi.fn(),
  playbackRate: 1,
  handlePlaybackRateChange: vi.fn(),
});

// The transcript, which `show(false)` takes away as a click on another tab
// does, and a button that asks a question of its own, as another part of the
// page may while the row's question is open.
const host = {};
function Host({ doc, ops }) {
  const [shown, setShown] = useState(true);
  host.show = setShown;
  const confirm = useConfirm();
  return (
    <DocumentProvider value={{ doc, readOnly: false }}>
      <button type="button" onClick={() => confirm({ title: 'Other question?' })}>
        Other
      </button>
      {shown && <TranscriptList mediaOps={{ ...makeOps(), ...ops }} />}
    </DocumentProvider>
  );
}

async function mount(raw, ops) {
  const server = segmentServer(raw);
  const doc = makeIgtDoc({
    raw: structuredClone(server.stored),
    client: server.client,
    user: { id: 'a' },
  });
  const r = await renderComponent(
    <ConfirmProvider>
      <Host doc={doc} ops={ops} />
    </ConfirmProvider>,
  );
  const drain = () =>
    r.step(async () => {
      for (let i = 0; i < 5 || doc.isSaving; i += 1) await settle();
    });
  return { server, doc, r, drain };
}

// Type `value` over row `n` and press Enter, without waiting for the answer.
const retype = async (r, n, value) => {
  await r.step(() => row(r.container, n).focus());
  await r.step(() => setValue(row(r.container, n), value));
  await r.step(async () => {
    press(row(r.container, n), 'Enter');
    await settle();
  });
};

const blur = (el) => el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
const click = (el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
const notSaved = (root) =>
  [...root.querySelectorAll('ul[aria-label="Not saved"] li')].map((li) => li.textContent);

// Type `value` over row `n` and leave the row by blur, as a click elsewhere.
const retypeAndBlur = async (r, n, value) => {
  await r.step(() => row(r.container, n).focus());
  await r.step(() => setValue(row(r.container, n), value));
  await r.step(async () => {
    blur(row(r.container, n));
    await settle();
  });
};

const glosses = (doc) =>
  doc.layerInfo.primaryTextLayer.tokenLayers
    .find((l) => l.id === 'morphL')
    .spanLayers[0].spans.map((s) => s.value)
    .sort();

beforeEach(() => {
  resetIds();
  notifyWarning.mockClear();
});

describe('a transcript row retyped over glossed words (H10-3)', () => {
  it('asks first, with the counts the Baseline tab gives, and Cancel writes nothing', async () => {
    const { server, doc, r, drain } = await mount(RAW());
    await retype(r, 2, 'nueve diez once');
    await drain();
    expect(dialog()?.textContent).toContain('Save text of segment at 0:04.000?');
    expect(dialog()?.textContent).toContain('Deletes 3 words and 3 annotations.');
    await r.step(async () => {
      button('Cancel').click();
      await settle();
    });
    await drain();
    expect(server.body).toBe(BODY);
    expect(glosses(doc)).toEqual(['g.cinco', 'g.cuatro', 'g.seis']);
    // T2 M2: the row shows what is stored, and the typing is under Not saved.
    // It stayed in the row with no mark, and the question came back on the
    // next blur, over whatever tab was open by then.
    expect(row(r.container, 2).value).toBe('cuatro cinco seis');
    expect(notSaved(r.container)).toEqual(['Not saved, 0:04.000 to 0:06.000: nueve diez once']);
    expect(notifyWarning).not.toHaveBeenCalled();
    await r.step(async () => {
      blur(row(r.container, 2));
      await settle();
    });
    await drain();
    expect(dialog()).toBeNull();
    expect(notSaved(r.container)).toHaveLength(1);
    await r.unmount();
  });

  it('saves a speaker typed with the text on Cancel, which is no part of the question', async () => {
    const { server, r, drain } = await mount(RAW());
    const speaker = r.container.querySelector('input[aria-label="Segment 2 speaker"]');
    await r.step(() => setValue(speaker, 'Ana'));
    await retype(r, 2, 'nueve diez once');
    await drain();
    await r.step(async () => {
      button('Cancel').click();
      await settle();
    });
    await drain();
    expect(server.body).toBe(BODY);
    expect(server.segments().find((t) => t.id === 'a-2').metadata.speaker).toBe('Ana');
    await r.unmount();
  });

  it('saves on Save anyway', async () => {
    const { server, r, drain } = await mount(RAW());
    await retype(r, 2, 'nueve diez once');
    await drain();
    await r.step(async () => {
      button('Save anyway').click();
      await settle();
    });
    await drain();
    expect(server.body).toBe('uno dos tres\nnueve diez once');
    await r.unmount();
  });

  // REV-HFM-2: the row counts what the Baseline tab counts, a person's
  // confirmed segmentation included.
  it("asks over morphemes that hold a person's work and no gloss", async () => {
    const raw = RAW(false);
    const morphs = raw.textLayers[0].tokenLayers.find((l) => l.id === 'morphL');
    for (const m of morphs.tokens.filter((t) => t.begin >= 13)) {
      m.metadata = { prov: 'inferred', provConfirmed: true };
    }
    const { r, drain } = await mount(raw);
    await retype(r, 2, 'nueve diez once');
    await drain();
    expect(dialog()?.textContent).toContain('Deletes 3 words and 3 annotations.');
    await r.unmount();
  });

  it('asks nothing when no annotation goes: a word corrected, or unglossed words retyped', async () => {
    const glossed = await mount(RAW());
    await retype(glossed.r, 2, 'cuatro cinko seis');
    await glossed.drain();
    expect(dialog()).toBeNull();
    expect(glossed.server.body).toBe('uno dos tres\ncuatro cinko seis');
    await glossed.r.unmount();

    const plain = await mount(RAW(false));
    await retype(plain.r, 2, 'nueve diez once');
    await plain.drain();
    expect(dialog()).toBeNull();
    expect(plain.server.body).toBe('uno dos tres\nnueve diez once');
    await plain.r.unmount();
  });
});

// REV-HFM-1, -3, -4: the question asked on every way a row is saved, typing
// never dropped, and the segment written as it is when the answer comes.
describe("a row's question, however the row is left", () => {
  it('asks on blur as on Enter', async () => {
    const { server, r, drain } = await mount(RAW());
    await retypeAndBlur(r, 2, 'nueve diez once');
    await drain();
    expect(dialog()?.textContent).toContain('Deletes 3 words and 3 annotations.');
    await r.step(async () => {
      button('Save anyway').click();
      await settle();
    });
    await drain();
    expect(server.body).toBe('uno dos tres\nnueve diez once');
    await r.unmount();
  });

  it('keeps the typing under Not saved when Cancel comes after the tab was left', async () => {
    const { server, doc, r, drain } = await mount(RAW());
    await retypeAndBlur(r, 2, 'nueve diez once');
    await drain();
    expect(dialog()).not.toBeNull();
    // A click on another tab: the transcript goes while the question is open.
    await r.step(() => host.show(false));
    await drain();
    await r.step(async () => {
      button('Cancel').click();
      await settle();
    });
    await drain();
    expect(server.body).toBe(BODY);
    expect(doc.unsavedRows).toMatchObject([{ typed: 'nueve diez once', timeBegin: 4, timeEnd: 6 }]);
    // Said where the person is, since the list is not on screen there.
    expect(notifyWarning).toHaveBeenCalledWith('Not saved, 0:04.000 to 0:06.000: nueve diez once');
    await r.step(() => host.show(true));
    expect(notSaved(r.container).join(' ')).toContain('nueve diez once');
    await r.unmount();
  });

  it('keeps it too when a second question answers the first as Cancel', async () => {
    const { server, doc, r, drain } = await mount(RAW());
    await retype(r, 2, 'nueve diez once');
    await drain();
    // The transcript goes, saving on leaving and asking again, and another
    // question then replaces this one.
    await r.step(() => host.show(false));
    await drain();
    const other = [...r.container.querySelectorAll('button')].find(
      (b) => b.textContent === 'Other',
    );
    await r.step(async () => {
      click(other);
      await settle();
    });
    await drain();
    expect(dialog()?.textContent).toContain('Other question?');
    expect(server.body).toBe(BODY);
    expect(doc.unsavedRows).toMatchObject([{ typed: 'nueve diez once' }]);
    await r.step(async () => {
      button('Cancel').click();
      await settle();
    });
    await r.unmount();
  });

  it('writes the times the segment has when the answer comes, not the ones it had', async () => {
    const { server, doc, r, drain } = await mount(RAW());
    await retype(r, 2, 'nueve diez once');
    await drain();
    // Another writer moves the segment's start while the question is open,
    // and this page has read it.
    server.otherRelabels('a-2', { timeBegin: 4.5 });
    await r.step(async () => {
      await doc.reload();
      await settle();
    });
    expect(doc.alignmentTokens.find((t) => t.id === 'a-2').metadata.timeBegin).toBe(4.5);
    await r.step(async () => {
      button('Save anyway').click();
      await settle();
    });
    await drain();
    expect(server.body).toBe('uno dos tres\nnueve diez once');
    expect(server.segments().find((t) => t.id === 'a-2').metadata.timeBegin).toBe(4.5);
    await r.unmount();
  });

  it('asks once for a save the server refused for a change elsewhere, sent again by Enter', async () => {
    const { server, r, drain } = await mount(RAW());
    // Another user changed this very segment's text meanwhile.
    server.otherRetypes('a-2', 'cuatro cinco seis!');
    await retype(r, 2, 'nueve diez once');
    await drain();
    expect(dialog()).not.toBeNull();
    await r.step(async () => {
      button('Save anyway').click();
      await settle();
    });
    await drain();
    // Refused: the row shows their text with this one under it, and Enter
    // keeps this one, with no second question.
    expect(row(r.container, 2).value).toBe('cuatro cinco seis!');
    await r.step(() => row(r.container, 2).focus());
    await r.step(async () => {
      press(row(r.container, 2), 'Enter');
      await settle();
    });
    await drain();
    expect(dialog()).toBeNull();
    expect(server.body).toBe('uno dos tres\nnueve diez once');
    await r.unmount();
  });

  // RV-MEDIA L1: the list went on saying so once the text was saved, and
  // leaving asked about it.
  it('is no longer listed under Not saved once the same text is saved', async () => {
    const { server, r, drain } = await mount(RAW());
    const answer = async (typed, label) => {
      await retype(r, 2, typed);
      await drain();
      await r.step(async () => {
        button(label).click();
        await settle();
      });
      await drain();
    };
    await answer('nueve diez once', 'Cancel');
    await answer('doce', 'Cancel');
    expect(notSaved(r.container)).toHaveLength(2);
    await answer('nueve diez once', 'Save anyway');
    expect(server.body).toBe('uno dos tres\nnueve diez once');
    // Only what was saved goes.
    expect(notSaved(r.container)).toEqual(['Not saved, 0:04.000 to 0:06.000: doce']);
    await r.unmount();
  });

  // REV-HFM-R2-1: the answer covers the loss it was given for, no more.
  it('asks again on Enter when a word was glossed between the two saves', async () => {
    const raw = RAW();
    const morphs = raw.textLayers[0].tokenLayers.find((l) => l.id === 'morphL');
    // Only "cuatro" glossed when the question is asked.
    morphs.spanLayers[0].spans = morphs.spanLayers[0].spans.filter((sp) => sp.value === 'g.cuatro');
    const { server, r, drain } = await mount(raw);
    await retype(r, 2, 'nueve diez once');
    await drain();
    expect(dialog()?.textContent).toContain('Deletes 3 words and 1 annotation.');
    // Meanwhile another user changes the row's text and glosses "cinco".
    server.otherSaves([{ type: 'insert', index: 19, value: ' y' }]);
    const stored = server.stored.textLayers[0].tokenLayers.find((l) => l.id === 'morphL');
    stored.spanLayers[0].spans.push({ id: 'g-other', tokens: ['m-5'], value: 'g.cinco' });
    await r.step(async () => {
      button('Save anyway').click();
      await settle();
    });
    await drain();
    expect(row(r.container, 2).value).toBe('cuatro y cinco seis');
    await r.step(() => row(r.container, 2).focus());
    await r.step(async () => {
      press(row(r.container, 2), 'Enter');
      await settle();
    });
    await drain();
    expect(dialog()?.textContent).toContain('2 annotations');
    expect(server.body).toBe('uno dos tres\ncuatro y cinco seis');
    await r.step(async () => {
      button('Cancel').click();
      await settle();
    });
    await r.unmount();
  });

  it('asks again after a save refused before it showed', async () => {
    // The row's segment starts before the one whose text comes first: an
    // edit of it is refused as out of order before anything shows.
    const raw = RAW();
    raw.textLayers[0].tokenLayers.find((l) => l.id === 'alignL').tokens = [
      seg('a-1', 0, 12, 4, 5),
      seg('a-2', 13, 30, 1, 3),
    ];
    const { server, r, drain } = await mount(raw);
    // Row 1 in time order is "cuatro cinco seis".
    await retype(r, 1, 'nueve diez once');
    await drain();
    expect(dialog()?.textContent).toContain('Deletes 3 words and 3 annotations.');
    await r.step(async () => {
      button('Save anyway').click();
      await settle();
    });
    await drain();
    expect(server.body).toBe(BODY);
    expect(row(r.container, 1).value).toBe('nueve diez once');
    await r.step(() => row(r.container, 1).focus());
    await r.step(async () => {
      press(row(r.container, 1), 'Enter');
      await settle();
    });
    await drain();
    expect(dialog()?.textContent).toContain('Deletes 3 words and 3 annotations.');
    await r.step(async () => {
      button('Cancel').click();
      await settle();
    });
    await r.unmount();
  });
});

// RV-MEDIA L4: the text arrives whole as the speaker before it is being saved.
describe('text typed while the row saves its speaker', () => {
  it.each([0, 1, 2, 3, 4])('stays and is saved, %i steps into the save', async (steps) => {
    const { server, r, drain } = await mount(RAW(false));
    const speaker = r.container.querySelector('input[aria-label="Segment 2 speaker"]');
    await r.step(() => setValue(speaker, 'Ana'));
    await r.step(async () => {
      blur(speaker);
      for (let i = 0; i < steps; i += 1) await Promise.resolve();
      setValue(row(r.container, 2), 'cuatro cinco siete');
      await settle();
    });
    await drain();
    expect(row(r.container, 2).value).toBe('cuatro cinco siete');
    await r.step(async () => {
      blur(row(r.container, 2));
      await settle();
    });
    await drain();
    expect(server.body).toBe('uno dos tres\ncuatro cinco siete');
    expect(server.segments().find((t) => t.id === 'a-2').metadata.speaker).toBe('Ana');
    await r.unmount();
  });
});

// RV-MEDIA L3: a segment shows, and its row empties, before the server
// answers. Refused, its text was gone with it.
describe('a segment the server refuses after it shows', () => {
  it('typed into a proposal, is listed under Not saved until it is saved', async () => {
    const proposals = [{ id: 'vad-7.000-9.000', timeBegin: 7, timeEnd: 9 }];
    const { server, r, drain } = await mount(RAW(false), { vad: { proposals } });
    const type = async () => {
      const box = r.container.querySelector('[data-vad-proposal-row] textarea');
      await r.step(() => box.focus());
      await r.step(() => setValue(box, 'siete'));
      await r.step(async () => {
        press(box, 'Enter');
        await settle();
      });
      await drain();
    };
    server.refuseNext(400, 'refused');
    await type();
    expect(server.body).toBe(BODY);
    expect(notSaved(r.container)).toEqual(['Not saved, 0:07.000 to 0:09.000: siete']);
    await type();
    expect(server.body).toContain('siete');
    expect(notSaved(r.container)).toEqual([]);
    await r.unmount();
  });

  it('typed over a stretch, is listed under Not saved', async () => {
    const { server, r, drain } = await mount(RAW(false), {
      selection: { start: 7, end: 9, free: true },
    });
    const box = r.container.querySelector('textarea[aria-label="New segment text"]');
    server.refuseNext(400, 'refused');
    await r.step(() => setValue(box, 'siete'));
    await r.step(async () => {
      press(box, 'Enter');
      await settle();
    });
    await drain();
    expect(server.body).toBe(BODY);
    expect(notSaved(r.container)).toEqual(['Not saved, 0:07.000 to 0:09.000: siete']);
    await r.unmount();
  });
});
