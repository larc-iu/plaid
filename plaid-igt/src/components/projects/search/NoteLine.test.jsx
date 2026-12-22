import { afterEach, describe, expect, it } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { NoteLine } from './NoteLine.jsx';

let view;
afterEach(() => view?.unmount());

describe('a hit’s notes on one line', () => {
  // REV-G4-R2-1: a value copied from the line is the value itself, with no
  // invisible isolate character.
  it('draw each value in its own direction, and each note once', async () => {
    const value = '\u0630\u0647\u0628 Ahmed';
    const note = ['Translation: ', { isolate: [value] }];
    view = await renderComponent(<NoteLine notes={[note, ['morpheme: ka'], note]} />);
    expect(view.container.textContent).toBe(`Translation: ${value} · morpheme: ka`);
    expect(view.container.querySelector('bdi').textContent).toBe(value);
  });
});
