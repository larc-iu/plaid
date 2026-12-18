import { describe, it, expect, afterEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { AdditionStatus } from './ElanAdditionRun.jsx';

// The run under the Import card: its changes on import are the card's, said
// once, and only what failed is listed here.

let view;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const show = async (log) => {
  const run = { running: true, progress: { pct: 40, label: 'Importing' }, runError: null, log };
  view = await renderComponent(
    <MemoryRouter>
      <AdditionStatus run={run} />
    </MemoryRouter>,
  );
  return document.body.textContent;
};

describe('the run while it goes', () => {
  it('never says the changes on import a second time', async () => {
    const text = await show([{ text: 'Skipped 2 empty annotations.', document: 'a' }]);
    expect(text).not.toContain('Changes on import');
    expect(text).toContain('Importing');
  });

  it('lists a document that failed', async () => {
    const text = await show([{ text: 'b could not be imported.', failed: true }]);
    expect(text).toContain('b could not be imported.');
  });
});
