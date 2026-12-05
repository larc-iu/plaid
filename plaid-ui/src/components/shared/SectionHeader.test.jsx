import { describe, it, expect } from 'vitest';
import { renderComponent } from '../../test/renderComponent.jsx';
import { SectionHeader } from './SectionHeader.jsx';

// The selected tab names the tab, so its heading is said to a screen reader
// and not drawn a second time under it.
describe('SectionHeader', () => {
  it('keeps the tab’s name as an h2 for screen readers only, and draws no row for it alone', async () => {
    const { container, unmount } = await renderComponent(<SectionHeader title="Search" />);
    const h2 = container.querySelector('h2');
    expect(h2.textContent).toBe('Search');
    expect(h2.className).toBe('sr-only');
    expect(container.firstElementChild).toBe(h2);
    await unmount();
  });

  it('draws the line and the actions beside the hidden name', async () => {
    const { container, unmount } = await renderComponent(
      <SectionHeader
        title="Jobs"
        description="A line."
        actions={<button type="button">Act</button>}
      />,
    );
    expect(container.querySelector('h2').className).toBe('sr-only');
    expect(container.querySelector('p').textContent).toBe('A line.');
    expect(container.querySelector('button').textContent).toBe('Act');
    await unmount();
  });

  it('draws the heading where it names something other than the tab', async () => {
    const { container, unmount } = await renderComponent(<SectionHeader title="Job" showTitle />);
    expect(container.querySelector('h2').className).not.toContain('sr-only');
    await unmount();
  });
});
