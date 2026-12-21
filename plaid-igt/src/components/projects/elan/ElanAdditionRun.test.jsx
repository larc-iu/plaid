import { describe, it, expect, afterEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { AdditionDone, AdditionStatus } from './ElanAdditionRun.jsx';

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

describe('the run stopped', () => {
  it('says a stop plainly, never as an error (H-SHELL-6)', async () => {
    const run = {
      running: false,
      runError: { message: 'Import cancelled', written: ['first'], stopped: true },
      log: [],
    };
    view = await renderComponent(
      <MemoryRouter>
        <AdditionStatus run={run} />
      </MemoryRouter>,
    );
    const text = document.body.textContent;
    expect(text).toContain('Import stopped');
    expect(text).toContain('1 document imported before the stop: first.');
    expect(text).not.toMatch(/failed|error|cancelled/i);
    expect(view.container.querySelector('[class*="destructive"]')).toBeNull();
  });
});

describe('the run when it is done', () => {
  const SKIPPED =
    '"A": 3 aligned segments were skipped. This project is not set up for time alignment.';
  const SAID = 'Annotator names not kept';
  const done = async (changes, said) => {
    const run = {
      results: { imported: 1, done: 0, warnings: [SAID, SKIPPED] },
      log: [
        { text: SAID, document: null, failed: false },
        { text: SKIPPED, document: 'A', failed: false },
      ],
    };
    view = await renderComponent(
      <MemoryRouter>
        <AdditionDone run={run} projectHref="/p" changes={changes} said={said} />
      </MemoryRouter>,
    );
    // Every fold opened.
    for (let i = 0; i < 3; i += 1) {
      for (const b of view.container.querySelectorAll('button[aria-expanded="false"]'))
        await view.step(async () => b.click());
    }
    return document.body.textContent;
  };

  it('says the run’s own lines after the changes the screen said, never those twice (H17)', async () => {
    const text = await done([], [SAID]);
    expect(text).toContain('aligned segments were skipped');
    expect(text).not.toContain(SAID);
  });
});
