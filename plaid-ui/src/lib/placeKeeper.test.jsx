import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { useMemo } from 'react';
import { renderComponent } from '../test/renderComponent.jsx';
import { KeepPlace } from '../components/shared/KeepPlace.jsx';
import { useKeptPlace } from '../hooks/useKeptPlace.js';
import { createPlaceKeeper } from './placeKeeper.js';

// The reader's place while the page changes what it shows. The DOM here has no
// layout, so each sentence says how tall it is and the window scrolls over
// their sum.

const HEADER = 100;
let y;

const rowsOf = () => [...document.querySelectorAll('[data-place]')];
const topOf = (el) => {
  const rows = rowsOf();
  return rows.slice(0, rows.indexOf(el)).reduce((n, r) => n + Number(r.dataset.h), HEADER) - y;
};

beforeEach(() => {
  y = 0;
  document.documentElement.style.scrollPaddingTop = `${HEADER}px`;
  vi.spyOn(window, 'scrollBy').mockImplementation((_, by) => {
    y = Math.max(0, y + by);
  });
  vi.spyOn(window, 'scrollTo').mockImplementation((_, to) => {
    y = to;
  });
  vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => y);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function rect() {
    if (!this.dataset?.place) return { top: 0, bottom: 0, height: 0 };
    const height = Number(this.dataset.h);
    const top = topOf(this);
    return { top, bottom: top + height, height };
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  document.documentElement.style.scrollPaddingTop = '';
});

const Sentences = ({ keeper, list, view, page }) => {
  const items = useMemo(() => list.map(({ id, at }) => ({ id, at })), [list]);
  useKeptPlace(keeper, { items, view, page });
  const drawn = page
    ? list.slice(page.page * page.pageSize, (page.page + 1) * page.pageSize)
    : list;
  return drawn.map((s) => <p key={s.id} data-place={s.id} data-place-at={s.at} data-h={s.h} />);
};

const list = (n, h, keep = () => true) =>
  Array.from({ length: n }, (_, at) => ({ id: `s${at}`, at, h })).filter(keep);

const screen = (keeper, { showing, name = 'grid', view = 'document', ...rest }) => (
  <KeepPlace keeper={keeper} showing={showing} screen={name} view={view}>
    {rest.list ? <Sentences key={showing} keeper={keeper} view={view} {...rest} /> : <p>text</p>}
  </KeepPlace>
);
const at = (id) => topOf(document.querySelector(`[data-place="${id}"]`));

describe('a kept place', () => {
  it('is the sentence, at its height in the window, whatever stands above it', async () => {
    const keeper = createPlaceKeeper();
    const m = await renderComponent(screen(keeper, { showing: 'now', list: list(20, 50) }));
    y = 510;
    expect(at('s10')).toBe(90);
    await m.rerender(screen(keeper, { showing: 'then', list: list(20, 80) }));
    expect(at('s10')).toBe(90);
    await m.unmount();
  });

  it('is the nearest sentence where that one is not there, and the first again on the way back', async () => {
    const keeper = createPlaceKeeper();
    const doc = { showing: 'then', list: list(20, 50) };
    const m = await renderComponent(screen(keeper, doc));
    y = 510;
    const changed = list(20, 300, (s) => s.at === 2 || s.at === 12);
    await m.rerender(
      screen(keeper, { showing: 'e1', name: 'changes', view: 'changes', list: changed }),
    );
    // Its start shows, under the header.
    expect(at('s12')).toBe(HEADER);
    await m.rerender(screen(keeper, doc));
    expect(at('s10')).toBe(90);
    // Having read on in the changes, the reader is taken there.
    await m.rerender(
      screen(keeper, { showing: 'e1', name: 'changes', view: 'changes', list: changed }),
    );
    y = 0;
    await m.rerender(screen(keeper, doc));
    expect(at('s2')).toBe(HEADER);
    await m.unmount();
  });

  it('turns to the page of the sentence, in place, and lands once it is drawn', async () => {
    const keeper = createPlaceKeeper();
    const m = await renderComponent(screen(keeper, { showing: 'now', list: list(20, 50) }));
    y = 510;
    const setPage = vi.fn();
    const paged = (page) =>
      screen(keeper, {
        showing: 'then',
        list: list(20, 50),
        page: { page, pageSize: 5, setPage },
      });
    await m.rerender(paged(0));
    expect(setPage).toHaveBeenCalledWith(2, { replace: true });
    await m.rerender(paged(2));
    expect(at('s10')).toBe(90);
    setPage.mockClear();
    // Landed, a page turned by the reader stays turned.
    await m.rerender(paged(0));
    expect(setPage).not.toHaveBeenCalled();
    await m.unmount();
  });

  it('is the scroll offset on a screen with no sentences', async () => {
    const keeper = createPlaceKeeper();
    const text = { showing: 'then', name: 'baseline' };
    const m = await renderComponent(screen(keeper, text));
    y = 700;
    await m.rerender(
      screen(keeper, { showing: 'e1', name: 'changes', view: 'changes', list: list(9, 90) }),
    );
    y = 0;
    await m.rerender(screen(keeper, text));
    expect(y).toBe(700);
    await m.unmount();
  });

  it('is dropped when the reader goes to another tab', async () => {
    const keeper = createPlaceKeeper();
    const m = await renderComponent(screen(keeper, { showing: 'now', list: list(20, 50) }));
    y = 510;
    await m.rerender(screen(keeper, { showing: 'now', name: 'other', list: list(20, 80) }));
    expect(window.scrollBy).not.toHaveBeenCalled();
    await m.unmount();
  });
});
