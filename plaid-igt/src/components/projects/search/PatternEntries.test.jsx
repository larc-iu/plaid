import { afterEach, expect, it, vi } from 'vitest';
import { AuthContext } from '@ui/contexts/useAuth.js';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { PatternEntries } from './PatternEntries.jsx';

const client = () => ({
  projects: { get: vi.fn(async (id) => ({ id, vocabs: [{ id: 'A' }] })) },
  vocabLayers: {
    get: vi.fn(async () => ({
      id: 'A',
      name: 'Main',
      items: [
        { id: 'k1', form: 'ka', metadata: { homograph: 2 } },
        { id: 'k2', form: 'ka', metadata: { homograph: 1 } },
      ],
    })),
  },
});
const ONE = 'm[entry="ka" & entry.id="k1"]';
const settled = () => new Promise((r) => setTimeout(r, 0));
const show = async (ui) => {
  const view = await renderComponent(ui);
  await view.step(settled);
  return view;
};
const lines = () => [...document.querySelectorAll('[data-pattern-entries]')];
afterEach(() => vi.restoreAllMocks());

it('names each entry with the number it has now, as a subscript', async () => {
  const project = { id: 'p', vocabs: [{ id: 'A' }] };
  const several = 'm[entry.id="k1" | entry.id="k2" | entry.id="gone"]';
  const view = await show(
    <>
      <PatternEntries pattern={ONE} project={project} client={client()} />
      <PatternEntries pattern={several} project={project} client={client()} />
    </>,
  );
  expect(lines().map((l) => l.textContent)).toEqual([
    'Entry: ka2',
    'Entries: ka2 · ka1 · Unknown entry',
  ]);
  expect(lines()[0].querySelector('sub').textContent).toBe('2');
  await view.unmount();
});

it('reads them again with a new result, and when the person comes back', async () => {
  const items = [
    { id: 'k1', form: 'ka' },
    { id: 'k2', form: 'ka' },
  ];
  const own = client();
  own.vocabLayers.get = vi.fn(async () => ({ id: 'A', name: 'Main', items: [...items] }));
  const project = { id: 'p', vocabs: [{ id: 'A' }] };
  const line = (since) => (
    <PatternEntries pattern={ONE} project={project} client={own} since={since} />
  );
  const view = await show(line(null));
  expect(lines()[0].textContent).toBe('Entry: ka1');
  items.reverse();
  await view.rerender(line({}));
  await view.step(settled);
  expect(lines()[0].textContent).toBe('Entry: ka2');
  items[1] = { id: 'k1', form: 'kai' };
  await view.step(async () => document.dispatchEvent(new Event('visibilitychange')));
  await view.step(settled);
  expect(lines()[0].textContent).toBe('Entry: kai');
  await view.unmount();
});

it('reads the project of an id once for several patterns, as the signed-in person', async () => {
  const own = client();
  const view = await show(
    <AuthContext.Provider value={{ client: own }}>
      <PatternEntries pattern={ONE} projectId="p" />
      <PatternEntries pattern={ONE} projectId="p" />
    </AuthContext.Provider>,
  );
  expect(lines()).toHaveLength(2);
  expect(own.projects.get).toHaveBeenCalledTimes(1);
  await view.unmount();
});

it('says and reads nothing for a pattern that names no entry, or with nobody signed in', async () => {
  const own = client();
  const view = await show(
    <>
      <PatternEntries pattern='m[entry="ka"]' projectId="p" client={own} />
      <PatternEntries pattern={ONE} projectId="p" />
    </>,
  );
  expect(lines()).toHaveLength(0);
  expect(own.vocabLayers.get).not.toHaveBeenCalled();
  await view.unmount();
});
