import { describe, it, expect } from 'vitest';
import { renderComponent } from '../../test/renderComponent.jsx';
import { RunBar, RunBarPager } from './RunBar.jsx';

// The row over an annotation surface: what it carries first, then the run
// and the help together at its end, the help's panel under the row only while
// it is open.
describe('RunBar', () => {
  it('puts what it carries first and the run beside the help toggle at the end, closed', async () => {
    const view = await renderComponent(
      <RunBar run={<button>Parse</button>} helpLabel="Gestures and marks" help={<p>Rows</p>}>
        <button>Next page</button>
      </RunBar>,
    );
    const buttons = [...view.container.querySelectorAll('button')];
    expect(buttons.map((b) => b.textContent)).toEqual([
      'Next page',
      'Parse',
      '?Gestures and marks',
    ]);
    // The run and the toggle share the group pushed to the row's end.
    expect(buttons[1].parentElement).toBe(buttons[2].parentElement);
    expect(buttons[1].parentElement.className).toContain('ms-auto');
    expect(buttons[0].parentElement).not.toBe(buttons[1].parentElement);
    expect(buttons[2].getAttribute('aria-expanded')).toBe('false');
    expect(view.container.textContent).not.toContain('Rows');
    await view.unmount();
  });

  it('opens the help under the row and closes it again', async () => {
    const view = await renderComponent(<RunBar helpLabel="Keys and marks" help={<p>Rows</p>} />);
    const toggle = view.container.querySelector('button');
    await view.step(() => toggle.click());
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const panel = view.container.querySelector(`[id="${toggle.getAttribute('aria-controls')}"]`);
    expect(panel.textContent).toBe('Rows');
    await view.step(() => toggle.click());
    expect(view.container.textContent).not.toContain('Rows');
    await view.unmount();
  });

  it('draws nothing with nothing to carry', async () => {
    const view = await renderComponent(<RunBar helpLabel="Keys and marks" />);
    expect(view.container.innerHTML).toBe('');
    await view.unmount();
  });
});

// The sentences' place in the row: a count on one page, the pager past it.
describe('RunBarPager', () => {
  const paged = (over) => ({
    page: 0,
    pageCount: 1,
    rangeStart: 1,
    rangeEnd: 3,
    total: 3,
    onPage: () => {},
    ...over,
  });

  it('counts the sentences on one page, and draws no bottom pager', async () => {
    const top = await renderComponent(<RunBarPager {...paged()} />);
    expect(top.container.textContent).toBe('3 sentences');
    expect(top.container.querySelector('button')).toBeNull();
    await top.unmount();
    const one = await renderComponent(<RunBarPager {...paged({ total: 1, rangeEnd: 1 })} />);
    expect(one.container.textContent).toBe('1 sentence');
    await one.unmount();
    const bottom = await renderComponent(<RunBarPager {...paged()} position="bottom" />);
    expect(bottom.container.innerHTML).toBe('');
    await bottom.unmount();
  });

  it('draws nothing without sentences', async () => {
    const view = await renderComponent(<RunBarPager {...paged({ total: 0, rangeStart: 0 })} />);
    expect(view.container.innerHTML).toBe('');
    await view.unmount();
  });

  it('pages past one page, its ends disabled where they lead nowhere', async () => {
    const pages = [];
    const view = await renderComponent(
      <RunBarPager
        {...paged({ pageCount: 4, rangeEnd: 25, total: 86, onPage: (p) => pages.push(p) })}
      />,
    );
    const buttons = [...view.container.querySelectorAll('button')];
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual([
      'First page',
      'Previous page',
      'Next page',
      'Last page',
    ]);
    expect(buttons.map((b) => b.disabled)).toEqual([true, true, false, false]);
    expect(view.container.textContent).toBe('1–25 of 86');
    await view.step(() => buttons[2].click());
    await view.step(() => buttons[3].click());
    expect(pages).toEqual([1, 3]);
    await view.unmount();
  });
});
