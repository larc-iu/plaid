import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';
import { TagsetsManager } from './TagsetsManager.jsx';
import { DocumentMetadataManager } from './DocumentMetadataManager.jsx';
import { OrthographiesManager } from './OrthographiesManager.jsx';
import { notifyError } from '@/utils/feedback';

// A settings list changed again while its last change is still being saved:
// both changes are kept, and what is typed meanwhile stays.

vi.mock('@/utils/feedback', () => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyInfo: vi.fn(),
  humanizeError: (e) => String(e),
}));

const typeInto = (input, value) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
};
const enter = (input) =>
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A settings section: a save takes a moment, and the project read back after
// it is handed down. `refuse(next, stored)` refuses one.
const section = (render, first, refuse = () => false, ms = 10) => {
  const server = { stored: first, saves: 0 };
  const Page = () => {
    const [data, setData] = useState(first);
    const save = async (next) => {
      server.saves += 1;
      await sleep(ms);
      if (refuse(next, server.stored)) throw new Error('Refused');
      server.stored = next;
      const read = structuredClone(next);
      await sleep(ms);
      setData(read);
    };
    return <MemoryRouter>{render(data, save)}</MemoryRouter>;
  };
  return { server, Page };
};

beforeEach(() => vi.clearAllMocks());

describe('a value added to a tagset', () => {
  const tagsets = (values) => ({
    T: { delimiters: '', mode: 'suggest', values: values.map((value) => ({ value })) },
  });
  const mount = async (refuse, ms) => {
    const { server, Page } = section(
      (data, save) => <TagsetsManager tagsets={data} usage={{}} onSaveChanges={save} />,
      tagsets([]),
      refuse,
      ms,
    );
    const view = await renderComponent(<Page />);
    await view.step(async () => view.container.querySelector('button[title="Expand"]').click());
    const box = () => view.container.querySelector('input[placeholder="Add a value"]');
    const stored = () => server.stored.T.values.map((v) => v.value);
    return { ...view, box, stored };
  };

  // H-PROJECT-1
  it('is kept with every other typed while the saves are out', async () => {
    const { box, stored, step, unmount } = await mount();
    const tags = ['NOM', 'ACC', 'ERG', 'DAT', 'LOC'];
    for (const tag of tags) {
      for (const c of tag) {
        await step(async () => typeInto(box(), box().value + c));
        await step(() => sleep(3));
      }
      await step(async () => enter(box()));
      expect(box().value).toBe('');
    }
    await step(() => sleep(250));
    expect(stored()).toEqual(tags);
    expect(box().value).toBe('');
    await unmount();
  });

  it('comes back to the box when refused, and those behind it are not sent', async () => {
    const { container, box, stored, step, unmount } = await mount(() => true, 150);
    await step(async () => typeInto(box(), 'NOM'));
    await step(async () => enter(box()));
    await step(async () => typeInto(box(), 'ACC'));
    await step(async () => enter(box()));
    await step(() => sleep(250));
    expect(stored()).toEqual([]);
    expect(box().value).toBe('NOM');
    expect(container.textContent).toContain('0 values');
    await unmount();
  });
});

describe('a document metadata field', () => {
  const fields = (...on) => ({
    enabledFields: ['Genre', 'Transcriber', 'Region'].map((name) => ({
      name,
      enabled: on.includes(name),
      isCustom: false,
    })),
  });
  const mount = async (refuse, first = fields()) => {
    const { server, Page } = section(
      (data, save) => <DocumentMetadataManager initialData={data} onSaveChanges={save} />,
      first,
      refuse,
    );
    const view = await renderComponent(<Page />);
    const box = (name) => view.container.querySelector(`input[aria-label$="able ${name}"]`);
    const on = () => server.stored.enabledFields.filter((f) => f.enabled).map((f) => f.name);
    return { ...view, server, box, on };
  };

  // H-PROJECT-4
  it('ticked before the last tick is saved undoes neither', async () => {
    const { box, on, step, unmount } = await mount();
    await step(async () => box('Genre').click());
    expect(box('Genre').checked).toBe(true);
    await step(async () => box('Transcriber').click());
    await step(() => sleep(25));
    await step(async () => box('Region').click());
    await step(() => sleep(120));
    expect(on()).toEqual(['Genre', 'Transcriber', 'Region']);
    for (const name of on()) expect(box(name).checked).toBe(true);
    await unmount();
  });

  it('goes back with those behind it when refused, said once', async () => {
    const { box, on, server, step, unmount } = await mount(() => true);
    await step(async () => box('Genre').click());
    await step(async () => box('Transcriber').click());
    await step(() => sleep(80));
    expect(on()).toEqual([]);
    expect(server.saves).toBe(1);
    expect(box('Genre').checked).toBe(false);
    expect(box('Transcriber').checked).toBe(false);
    expect(notifyError).toHaveBeenCalledTimes(1);
    await unmount();
  });

  // H-PROJECT-3: unticked, a custom field was gone from the settings.
  it('of the project’s own has no box to untick, and its row does nothing', async () => {
    const { container, box, server, step, unmount } = await mount(undefined, {
      enabledFields: [{ name: 'Dialect', enabled: true, isCustom: true, tagset: 'Dia' }],
    });
    expect(box('Dialect')).toBe(null);
    await step(async () => container.querySelector('tbody tr').click());
    expect(server.saves).toBe(0);
    expect(container.querySelector('button[aria-label="Remove Dialect"]')).toBeTruthy();
    await unmount();
  });
});

describe('an orthography', () => {
  it('moved down twice at once goes two places', async () => {
    const orthographies = ['Baseline', 'A', 'B', 'C'].map((name, i) => ({
      name,
      isBaseline: i === 0,
    }));
    const { server, Page } = section(
      (data, save) => <OrthographiesManager initialData={data} onSaveChanges={save} />,
      { orthographies },
    );
    const { container, step, unmount } = await renderComponent(<Page />);
    const down = () =>
      all(container, 'button').find((b) => /^Move A down/.test(b.getAttribute('aria-label') || ''));
    await step(async () => down().click());
    await step(async () => down().click());
    await step(() => sleep(80));
    expect(server.stored.orthographies.map((o) => o.name)).toEqual(['Baseline', 'B', 'C', 'A']);
    await unmount();
  });
});
