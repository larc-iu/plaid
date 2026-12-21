import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { serviceCache } from '@ui/components/assistant/jobs.js';
import { ElanDone } from './ElanCleanup.jsx';

// The finished ELAN import with what the wizard's assistant noticed: the lines
// always, Clean up only while the project's assistant is online.

const RUN = {
  results: { imported: 2, redone: 0, entries: 3, warnings: [], documents: ['Story 1', 'Story 2'] },
  log: [],
};
const NOTICED = [
  { files: null, noticed: [{ what: 'Pause marks stand as words', example: '<p:>' }] },
];
const ASSISTANT = {
  serviceId: 'igt:assist:one',
  serviceName: 'Helper',
  online: true,
  extras: { tasks: ['assist'], app: 'igt', record: 4 },
};
const clientWith = (services) => ({
  messages: { discoverServices: async () => services },
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

let view;
beforeEach(() => serviceCache.clear());
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const show = async (services, noticed = NOTICED, run = RUN) => {
  view = await renderComponent(
    <MemoryRouter>
      <ElanDone
        run={run}
        projectHref="/projects/p1"
        client={clientWith(services)}
        projectId="p1"
        noticed={noticed}
      />
    </MemoryRouter>,
  );
  await view.step(settle);
};
const link = (name) =>
  [...view.container.querySelectorAll('a')].find((a) => a.textContent.trim() === name);
const text = () => view.container.textContent;

describe('the finished ELAN import', () => {
  it('says the entries created with the documents added', async () => {
    await show([ASSISTANT], []);
    expect(text()).toContain('2 documents added, 3 vocabulary entries created.');
  });

  it('shows what was noticed without Clean up when no assistant is online', async () => {
    await show([]);
    expect(text()).toContain('To clean up');
    expect(text()).toContain('Pause marks stand as words: “<p:>”');
    expect(link('Clean up')).toBeUndefined();
    expect(link('Open project').className).not.toContain('border');
  });

  it('says a line noticed the same way in several structures once, with their files', async () => {
    await show(
      [],
      [
        {
          files: ['a01.eaf', 'a02.eaf', 'a03.eaf'],
          noticed: [{ what: 'Pause marks stand as words', example: '<p:>' }],
        },
        { files: ['b.eaf'], noticed: [{ what: 'Pause marks stand as words', example: '<p:>' }] },
        { files: ['c.eaf'], noticed: [{ what: 'Odd times', example: '0' }] },
      ],
    );
    expect(view.container.querySelectorAll('h3')).toHaveLength(0);
    const items = [...view.container.querySelectorAll('li')].map((li) => li.textContent);
    expect(items).toEqual([
      'Pause marks stand as words: “<p:>” · a01.eaf and 3 more',
      'Odd times: “0” · c.eaf',
    ]);
    expect(text()).not.toContain('Structure');
  });

  it('offers Clean up, a link to the Assistant tab, when one is online', async () => {
    await show([ASSISTANT]);
    expect(link('Clean up').getAttribute('href')).toBe('/projects/p1?tab=assistant');
  });

  it('has no Clean up when the import made no document', async () => {
    await show([ASSISTANT], NOTICED, {
      ...RUN,
      results: { ...RUN.results, imported: 0, documents: [] },
    });
    expect(text()).not.toContain('To clean up');
    expect(link('Clean up')).toBeUndefined();
  });

  it('is as before with nothing noticed', async () => {
    await show([ASSISTANT], []);
    expect(text()).not.toContain('To clean up');
    expect(link('Clean up')).toBeUndefined();
  });
});
