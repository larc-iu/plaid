import { describe, it, expect } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { useFillWindow, FILL_BOTTOM_GAP } from './useFillWindow.js';

// The Media tab runs from where it starts to the window's bottom edge, and
// never under its floor, where the page scrolls again.
const Box = ({ floor }) => {
  const fill = useFillWindow(floor);
  return <div ref={fill} data-box="" />;
};

describe('useFillWindow', () => {
  it('measures again when a box it sits in changes height, as when a banner above it leaves', async () => {
    const watched = [];
    let changed = null;
    const was = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(fn) {
        changed = fn;
      }
      observe(el) {
        watched.push(el);
      }
      disconnect() {}
    };
    try {
      const view = await renderComponent(
        <div data-holder="">
          <Box floor={10} />
        </div>,
      );
      const box = view.container.querySelector('[data-box]');
      // The box's own holder and the body are both watched, and the box
      // itself is not: its height is the one this sets.
      expect(watched).toContain(view.container.querySelector('[data-holder]'));
      expect(watched).toContain(document.body);
      expect(watched).not.toContain(box);
      const height = window.innerHeight;
      window.innerHeight = height + 40;
      await view.step(() => changed());
      expect(box.style.height).toBe(`${height + 40 - FILL_BOTTOM_GAP}px`);
      window.innerHeight = height;
    } finally {
      globalThis.ResizeObserver = was;
    }
  });

  it('fills the window under the box', async () => {
    const view = await renderComponent(<Box floor={100} />);
    const box = view.container.querySelector('[data-box]');
    // jsdom lays nothing out: the box starts at the top.
    expect(box.style.height).toBe(`${window.innerHeight - FILL_BOTTOM_GAP}px`);
  });

  it('is never shorter than its floor', async () => {
    const view = await renderComponent(<Box floor={window.innerHeight * 2} />);
    const box = view.container.querySelector('[data-box]');
    expect(box.style.height).toBe(`${window.innerHeight * 2}px`);
  });

  it('measures again when the window is resized', async () => {
    const view = await renderComponent(<Box floor={10} />);
    const box = view.container.querySelector('[data-box]');
    const was = window.innerHeight;
    await view.step(() => {
      window.innerHeight = was + 50;
      window.dispatchEvent(new Event('resize'));
    });
    expect(box.style.height).toBe(`${was + 50 - FILL_BOTTOM_GAP}px`);
    window.innerHeight = was;
  });
});
