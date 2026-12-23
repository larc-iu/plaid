import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';
import { hasUnsavedDraft } from '@ui/hooks/useUnsavedDraft.js';
import { TagsetsManager } from './TagsetsManager.jsx';
import { notifySuccess } from '@/utils/feedback';

vi.mock('@/utils/feedback', () => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyInfo: vi.fn(),
  humanizeError: (e) => String(e),
}));

const typeInto = (input, value) => {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
};
const settle = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
};
const T = {
  delimiters: '',
  mode: 'suggest',
  values: [{ value: 'NOM', description: 'old' }, { value: 'ZOO' }],
};

const mount = async ({ refuse = false, onLoadAttested } = {}) => {
  const server = { stored: { T, Other: { delimiters: '', mode: 'suggest', values: [] } } };
  let read;
  const Page = () => {
    const [data, setData] = useState(server.stored);
    read = () => setData(structuredClone(server.stored));
    const save = async (next) => {
      await new Promise((r) => setTimeout(r, 0));
      if (refuse) throw new Error('Refused');
      server.stored = next;
      read();
    };
    return (
      <MemoryRouter>
        <TagsetsManager
          tagsets={data}
          usage={{ T: [{ field: 'Gloss', scope: 'word' }] }}
          onSaveChanges={save}
          onLoadAttested={onLoadAttested}
        />
      </MemoryRouter>
    );
  };
  const view = await renderComponent(<Page />);
  await view.step(async () => view.container.querySelector('button[title="Expand"]').click());
  const input = (label) => view.container.querySelector(`input[aria-label="${label}"]`);
  const nameBox = () =>
    all(view.container, 'p')
      .find((p) => p.textContent === 'Name')
      .parentElement.querySelector('input');
  // A person's edit: the box is typed in with the focus, then left.
  const edit = async (box, text, then = async () => {}) => {
    await view.step(async () => {
      box.focus();
      typeInto(box, text);
    });
    await view.step(async () => {
      box.blur();
      await then();
    });
  };
  const button = (label) =>
    all(view.container, 'button').find((b) => b.textContent.trim() === label);
  const step = (fn) =>
    view.step(async () => {
      await fn();
      await settle();
    });
  return { ...view, step, server, read: () => read(), input, nameBox, edit, button };
};

beforeEach(() => vi.clearAllMocks());

describe('the values used in the project, added', () => {
  it('leave a change made while they are read', async () => {
    let answer;
    const page = await mount({ onLoadAttested: () => new Promise((r) => (answer = r)) });
    await page.step(() => page.button('Add values used in this project').click());
    await page.edit(page.input('Description of NOM'), 'nominative', settle);
    await page.step(() => answer([['ACC', 2]]));
    expect(page.server.stored.T.values).toEqual([
      { value: 'NOM', description: 'nominative' },
      { value: 'ZOO' },
      { value: 'ACC' },
    ]);
    await page.unmount();
  });

  it('are not added to a tagset renamed while they are read', async () => {
    let answer;
    const page = await mount({ onLoadAttested: () => new Promise((r) => (answer = r)) });
    await page.step(() => page.button('Add values used in this project').click());
    await page.edit(page.nameBox(), 'Cases', settle);
    await page.step(() => answer([['ACC', 2]]));
    expect(Object.keys(page.server.stored)).toEqual(['Cases', 'Other']);
    expect(page.server.stored.Cases.values).toHaveLength(2);
    await page.unmount();
  });
});

describe('a pasted list', () => {
  it('adds a repeated value once, and counts it once', async () => {
    const page = await mount();
    await page.step(() => page.button('Paste a list').click());
    await page.step(() => typeInto(page.container.querySelector('textarea'), 'ERG, ERG, ACC, NOM'));
    expect(hasUnsavedDraft()).toBe('Typed text here');
    await page.step(() => page.button('Add values').click());
    expect(page.server.stored.T.values.map((v) => v.value)).toEqual(['NOM', 'ZOO', 'ERG', 'ACC']);
    expect(notifySuccess).toHaveBeenCalledWith('Added 2 values');
    expect(hasUnsavedDraft()).toBe(null);
    await page.unmount();
  });
});

describe('a rename', () => {
  it('of a value keeps its row, so the focus lands where it was going', async () => {
    const page = await mount();
    const description = page.input('Description of NOM');
    await page.edit(page.input('Value NOM'), 'ZZZ', async () => description.focus());
    expect(description.isConnected).toBe(true);
    expect(page.input('Description of ZZZ')).toBe(description);
    await page.unmount();
  });

  it('of a tagset keeps its panel open and its controls in place', async () => {
    const page = await mount();
    const radio = page.container.querySelectorAll('input[type="radio"]')[1];
    await page.edit(page.nameBox(), 'Cases');
    expect(radio.isConnected).toBe(true);
    await page.step(() => radio.click());
    await page.step(() => {});
    expect(page.server.stored.Cases.mode).toBe('closed');
    await page.unmount();
  });

  it('that is blank, taken or refused puts the stored name back in the box', async () => {
    const page = await mount();
    for (const name of ['', 'Other']) {
      await page.edit(page.nameBox(), name);
      expect(page.nameBox().value).toBe('T');
    }
    await page.unmount();
    const refused = await mount({ refuse: true });
    await refused.edit(refused.nameBox(), 'Cases', settle);
    await refused.step(() => {});
    expect(refused.nameBox().value).toBe('T');
    await refused.unmount();
  });
});

describe('a description changed elsewhere', () => {
  it('is shown, and not written over by leaving the box', async () => {
    const page = await mount();
    page.server.stored = structuredClone(page.server.stored);
    page.server.stored.T.values[0].description = 'new';
    await page.step(() => page.read());
    const box = page.input('Description of NOM');
    expect(box.value).toBe('new');
    await page.step(() => {
      box.focus();
      box.blur();
    });
    expect(page.server.stored.T.values[0].description).toBe('new');
    await page.unmount();
  });
});
