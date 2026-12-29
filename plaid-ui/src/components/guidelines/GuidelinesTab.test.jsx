import { describe, it, expect, vi } from 'vitest';
import { StrictMode } from 'react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { renderComponent, all, texts, byText } from '../../test/renderComponent.jsx';
import { GuidelinesTab } from './GuidelinesTab.jsx';
import { hasUnsavedDraft } from '../../hooks/useUnsavedDraft.js';
import { ConfirmProvider } from '../shared/ConfirmProvider.jsx';

// What the screen is for, in four properties:
//
//   1. A READER sees the manual and none of the controls that would 403.
//   2. The list is in READING ORDER, pinned first then by title, which is the
//      order the assistant is given them in too.
//   3. Opening one fetches its BODY. The list deliberately does not carry
//      bodies, so a screen that forgot to fetch would render every guideline
//      as empty and look like a data problem.
//   4. The editor is LAZY, so a reader never pays for Tiptap.

const INDEX = [
  { id: 'g1', title: 'Zeta', pinned: false, bodyChars: 5 },
  {
    id: 'g2',
    title: 'Alpha',
    pinned: false,
    bodyChars: 2,
    updatedAt: '2026-09-01T00:00:00Z',
  },
  {
    id: 'g3',
    title: 'Translations',
    pinned: true,
    bodyChars: 9,
  },
];

const BODIES = {
  g1: 'The zeta body.',
  g2: 'The alpha body.',
  g3: 'Free translations are **idiomatic**.',
};

const fakeClient = (overrides = {}) => ({
  guidelines: {
    list: vi.fn().mockResolvedValue(INDEX),
    get: vi.fn(async (id) => ({
      ...INDEX.find((g) => g.id === id),
      body: BODIES[id],
    })),
    create: vi.fn().mockResolvedValue({ id: 'new' }),
    update: vi.fn(async (id, changes) => ({ ...INDEX.find((g) => g.id === id), ...changes })),
    delete: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  },
});

const mount = ({ client = fakeClient(), ...props } = {}) =>
  renderComponent(
    <MemoryRouter>
      <GuidelinesTab client={client} projectId="p1" canWrite={false} {...props} />
    </MemoryRouter>,
  ).then((r) => ({ ...r, client }));

// Typing into a controlled input. React keeps its own record of the value and
// skips onChange when the DOM value is assigned directly, so the change has to
// go through the native setter first.
const typeInto = (el, value) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};

/** The titles in the list, in the order they are drawn. */
const rowTitles = (container) => texts(container, 'a[class*="border-b"] span.font-medium');

describe('the guidelines list', () => {
  it('reads the index without bodies and shows pinned first, then by title', async () => {
    const { container, client, unmount } = await mount();

    expect(client.guidelines.list).toHaveBeenCalledWith('p1');
    expect(rowTitles(container)).toEqual(['Translations', 'Alpha', 'Zeta']);
    await unmount();
  });

  it('fetches the body only when a guideline is opened', async () => {
    const { container, client, step, unmount } = await mount();

    expect(client.guidelines.get).not.toHaveBeenCalled();

    const alpha = byText(container, 'a', 'Alpha');
    await step(() => alpha.click());

    expect(client.guidelines.get).toHaveBeenCalledWith('g2');
    expect(container.textContent).toContain('The alpha body.');
    await unmount();
  });

  it('finds words in the text of a guideline, read once a search is typed', async () => {
    const list = vi.fn(async (_p, { includeBodies } = {}) =>
      includeBodies ? INDEX.map((g) => ({ ...g, body: BODIES[g.id] })) : INDEX,
    );
    const { container, step, unmount } = await mount({ client: fakeClient({ list }) });
    const box = container.querySelector('input[placeholder^="Search guidelines"]');
    await step(() => typeInto(box, 'idiomatic'));
    expect(rowTitles(container)).toEqual(['Translations']);
    // A space after the word is no part of it.
    await step(() => typeInto(box, 'zeta '));
    expect(rowTitles(container)).toEqual(['Zeta']);
    expect(list.mock.calls).toEqual([['p1'], ['p1', { includeBodies: true }]]);
    await unmount();
  });

  it('finds a word however its text is stored', async () => {
    const stored = {
      g1: 'Write DEM\\_SG, or a &lt;b&gt;.',
      g2: 'The form kitab<strong>-ta</strong>.',
    };
    const list = vi.fn(async () => INDEX.map((g) => ({ ...g, body: stored[g.id] ?? '' })));
    const { container, step, unmount } = await mount({ client: fakeClient({ list }) });
    const box = container.querySelector('input[placeholder^="Search guidelines"]');
    for (const [typed, found] of [
      ['DEM_SG', 'Zeta'],
      ['<b>', 'Zeta'],
      ['kitab-ta', 'Alpha'],
    ]) {
      await step(() => typeInto(box, typed));
      expect(rowTitles(container)).toEqual([found]);
    }
    await unmount();
  });

  it('shows the list again once a search whose read failed is cleared', async () => {
    const list = vi.fn(async (_p, { includeBodies } = {}) => {
      if (includeBodies) throw new Error('HTTP 500');
      return INDEX;
    });
    const { container, step, unmount } = await mount({ client: fakeClient({ list }) });
    const box = container.querySelector('input[placeholder^="Search guidelines"]');
    await step(() => typeInto(box, 'idiomatic'));
    expect(rowTitles(container)).toEqual([]);
    await step(() => typeInto(box, ''));
    expect(rowTitles(container)).toEqual(['Translations', 'Alpha', 'Zeta']);
    await unmount();
  });

  it('renders a body as Markdown rather than as its source', async () => {
    const { container, step, unmount } = await mount();
    await step(() => byText(container, 'a', 'Translations').click());

    expect(all(container, 'strong').map((n) => n.textContent)).toContain('idiomatic');
    expect(container.textContent).not.toContain('**idiomatic**');
    await unmount();
  });

  // A title is the project's own words, so it reads in its own direction: an
  // Arabic guideline title in a left-to-right list, and the other way round.
  it('lets a title choose its own direction, in the list and in the read pane', async () => {
    const { container, step, unmount } = await mount();
    expect(all(container, 'a[class*="border-b"] span.font-medium').map((n) => n.dir)).toEqual([
      'auto',
      'auto',
      'auto',
    ]);

    await step(() => byText(container, 'a', 'Alpha').click());
    expect(container.querySelector('h2').dir).toBe('auto');
    await unmount();
  });

  // Luke, 2026-10-08: a row that opens something is a link, so middle-click
  // and cmd-click open the guideline in a new tab.
  it('draws each row as a link to the guideline, keeping the other params', async () => {
    const { container, unmount } = await renderComponent(
      <MemoryRouter initialEntries={['/p?tab=guidelines']}>
        <GuidelinesTab client={fakeClient()} projectId="p1" canWrite={false} />
      </MemoryRouter>,
    );
    const alpha = byText(container, 'a', 'Alpha');
    expect(alpha.getAttribute('href')).toBe('/p?tab=guidelines&guideline=g2');
    await unmount();
  });

  it('opens the guideline the address names', async () => {
    const client = fakeClient();
    const { container, unmount } = await renderComponent(
      <MemoryRouter initialEntries={['/p?tab=guidelines&guideline=g2']}>
        <GuidelinesTab client={client} projectId="p1" canWrite={false} />
      </MemoryRouter>,
    );
    expect(client.guidelines.get).toHaveBeenCalledWith('g2');
    expect(container.textContent).toContain('The alpha body.');
    await unmount();
  });

  // A8-4: each guideline opened is a history entry, so Back steps through
  // them, as it does through entries, accounts and conversations.
  it('opens one guideline after another as history entries, so Back steps through them', async () => {
    let navigate = null;
    const Nav = () => {
      navigate = useNavigate();
      return null;
    };
    const { container, step, unmount } = await renderComponent(
      <MemoryRouter initialEntries={['/p?tab=guidelines']}>
        <Nav />
        <GuidelinesTab client={fakeClient()} projectId="p1" canWrite={false} />
      </MemoryRouter>,
    );
    await step(() => byText(container, 'a', 'Alpha').click());
    await step(() => byText(container, 'a', 'Zeta').click());
    expect(container.querySelector('h2').textContent).toBe('Zeta');
    await step(() => navigate(-1));
    expect(container.querySelector('h2').textContent).toBe('Alpha');
    await unmount();
  });

  it('says so across the tab when the project has no guidelines yet', async () => {
    const client = fakeClient({ list: vi.fn().mockResolvedValue([]) });
    const { container, unmount } = await mount({ client });
    expect(container.querySelector('[data-testid="empty-state"]')?.textContent).toBe(
      'No guidelines yet.',
    );
    // No list to search, and nothing for a reader to press.
    expect(container.querySelector('input')).toBeNull();
    expect(all(container, 'button')).toHaveLength(0);
    await unmount();
  });

  it('offers a writer the first guideline from the empty state', async () => {
    const client = fakeClient({ list: vi.fn().mockResolvedValue([]) });
    const { container, step, unmount } = await mount({ client, canWrite: true });
    const labels = all(container, 'button').map((b) => b.textContent.trim());
    expect(labels).toEqual(['New guideline']);
    await step(() => all(container, 'button')[0].click());
    expect(container.querySelector('#guideline-title')).not.toBeNull();
    await unmount();
  });
});

describe('a reader is shown no control that would be refused', () => {
  it('offers no New, Edit, Delete or pin', async () => {
    const { container, step, unmount } = await mount({ canWrite: false });
    await step(() => byText(container, 'a', 'Alpha').click());

    const labels = all(container, 'button').map((b) => b.textContent.trim());
    expect(labels).not.toContain('New');
    expect(labels).not.toContain('Edit');
    expect(all(container, '[aria-label="Delete"]')).toHaveLength(0);
    expect(all(container, '[aria-label="Pin"]')).toHaveLength(0);
    await unmount();
  });

  it('never loads the editor, which is the only thing that pulls in Tiptap', async () => {
    const { container, unmount } = await mount({ canWrite: false });
    // The editor mounts only from the draft state, which a reader cannot enter.
    expect(all(container, '.guideline-editor__doc')).toHaveLength(0);
    await unmount();
  });
});

describe('a writer', () => {
  it('is offered New, and Edit on what is open', async () => {
    const { container, step, unmount } = await mount({ canWrite: true });
    const labels = () => all(container, 'button').map((b) => b.textContent.trim());

    expect(labels()).toContain('New');
    await step(() => byText(container, 'a', 'Alpha').click());
    expect(labels()).toContain('Edit');
    await unmount();
  });

  it('notes a title already in use while typing, and still saves it', async () => {
    // Titles are not unique and the server does not police them. The note has
    // to appear before there is any work to lose, and must not block the save.
    const { container, client, step, unmount } = await mount({ canWrite: true });
    await step(() => byText(container, 'button', 'New').click());
    const title = container.querySelector('#guideline-title');
    await step(() => typeInto(title, 'Alpha'));
    expect(container.querySelector('#guideline-title-taken')?.textContent).toBe(
      'Another guideline has this title.',
    );

    await step(() => byText(container, 'button', 'Save').click());
    expect(client.guidelines.create).toHaveBeenCalledWith('p1', 'Alpha', {
      body: '',
      pinned: false,
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    await unmount();
  });

  it('gives the keyboard to the title of a new guideline, over another draft too', async () => {
    const { container, step, unmount } = await mount({ canWrite: true });
    const title = () => container.querySelector('#guideline-title');
    await step(() => byText(container, 'a', 'Alpha').click());
    await step(() => byText(container, 'button', 'Edit').click());
    expect(document.activeElement).not.toBe(title());
    await step(() => byText(container, 'button', 'New').click());
    expect(title().value).toBe('');
    expect(document.activeElement).toBe(title());
    await unmount();
  });

  it('opens New with an empty body while another guideline is being edited', async () => {
    const { container, step, unmount } = await mount({ canWrite: true });
    const body = () => container.querySelector('.guideline-editor__doc').textContent;
    const settled = () => step(() => new Promise((r) => setTimeout(r, 50)));
    // The editor is loaded on first use, which can take seconds on a busy
    // machine: waitFor gives up after one unless told otherwise.
    const patient = { timeout: 10_000 };
    await step(() => byText(container, 'a', 'Alpha').click());
    await step(() => byText(container, 'button', 'Edit').click());
    await vi.waitFor(async () => {
      await settled();
      expect(body()).toBe('The alpha body.');
    }, patient);
    await step(() => byText(container, 'button', 'New').click());
    await vi.waitFor(async () => {
      await settled();
      expect(body()).toBe('');
    }, patient);
    await unmount();
  }, 30_000);

  // A create whose answer was lost may have made the guideline. The list is
  // read again, and the one it made is opened, so Save cannot make a second.
  it('names the same id on a second Save after a lost answer, and opens what the first made', async () => {
    const lost = Object.assign(new Error('Request timed out at http://x/api/v1/guidelines'), {
      status: 0,
      method: 'POST',
    });
    const taken = (id) =>
      Object.assign(new Error('HTTP 409 id-taken'), {
        status: 409,
        method: 'POST',
        responseData: { error: 'id-taken', 'id-taken': true, id },
      });
    const create = vi
      .fn()
      .mockRejectedValueOnce(lost)
      .mockImplementationOnce(async (_p, _t, { id }) => Promise.reject(taken(id)));
    const client = fakeClient({ create });
    const { container, step, unmount } = await mount({ canWrite: true, client });
    await step(() => byText(container, 'button', 'New').click());
    await step(() => typeInto(container.querySelector('#guideline-title'), 'Glossing'));
    await step(() => byText(container, 'button', 'Save').click());
    expect(container.querySelector('#guideline-title')).not.toBe(null);
    const id = create.mock.calls[0][2].id;
    const made = { id, title: 'Glossing', pinned: false, bodyChars: 0 };
    client.guidelines.list.mockResolvedValue([...INDEX, made]);
    // The title typed since the first press is stored too.
    await step(() => typeInto(container.querySelector('#guideline-title'), 'Glossing rules'));
    await step(() => byText(container, 'button', 'Save').click());

    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1][2].id).toBe(id);
    expect(client.guidelines.update.mock.calls).toEqual([
      [id, { title: 'Glossing rules', body: '', pinned: false }],
    ]);
    expect(container.querySelector('#guideline-title')).toBe(null);
    expect(rowTitles(container)).toContain('Glossing');
    expect(client.guidelines.get).toHaveBeenCalledWith(id);
    await unmount();
  });

  it('sends what the draft was opened against, so a second writer cannot overwrite blind', async () => {
    const { container, client, step, unmount } = await mount({ canWrite: true });
    await step(() => byText(container, 'a', 'Alpha').click());
    await step(() => byText(container, 'button', 'Edit').click());
    await step(() => byText(container, 'button', 'Save').click());

    expect(client.guidelines.update).toHaveBeenCalledWith(
      'g2',
      expect.objectContaining({ expectedUpdatedAt: '2026-09-01T00:00:00Z' }),
    );
    await unmount();
  });

  it('keeps the text on a conflict, and the next save overwrites', async () => {
    // humanizeError's 409 says the view was refreshed and the edit should be
    // redone. For a body somebody typed that would mean discarding a document,
    // so this keeps every word and lets them decide.
    const conflict = Object.assign(new Error('HTTP 409 changed'), { status: 409 });
    const client = fakeClient({ update: vi.fn().mockRejectedValueOnce(conflict) });
    const { container, step, unmount } = await mount({ canWrite: true, client });
    await step(() => byText(container, 'a', 'Alpha').click());
    await step(() => byText(container, 'button', 'Edit').click());
    await step(() => byText(container, 'button', 'Save').click());

    // Still editing, with the draft intact.
    expect(container.querySelector('#guideline-title')?.value).toBe('Alpha');

    client.guidelines.update.mockResolvedValueOnce({});
    await step(() => byText(container, 'button', 'Save').click());
    const second = client.guidelines.update.mock.calls[1][1];
    expect(second.expectedUpdatedAt).toBeUndefined();
    await unmount();
  });

  it("shows the other person's text when a refused save is cancelled", async () => {
    const conflict = Object.assign(new Error('HTTP 409 changed'), { status: 409 });
    const client = fakeClient({ update: vi.fn().mockRejectedValueOnce(conflict) });
    const { container, step, unmount } = await mount({ canWrite: true, client });
    await step(() => byText(container, 'a', 'Alpha').click());
    await step(() => byText(container, 'button', 'Edit').click());
    const theirs = { ...INDEX[1], body: 'Theirs.', updatedAt: '2026-09-02T00:00:00Z' };
    client.guidelines.get.mockResolvedValue(theirs);
    await step(() => byText(container, 'button', 'Save').click());
    await step(() => byText(container, 'button', 'Cancel').click());
    expect(container.textContent).toContain('Theirs.');

    await step(() => byText(container, 'button', 'Edit').click());
    await step(() => byText(container, 'button', 'Save').click());
    expect(client.guidelines.update.mock.lastCall[1].expectedUpdatedAt).toBe(theirs.updatedAt);
    await unmount();
  });

  // The server caps a body at 20,000 characters and answers a longer one with
  // a 400. Saying so where it was typed keeps the text on screen with the
  // count beside it, instead of after a round trip.
  it('refuses a body over the cap before the save, and counts it', async () => {
    const long = 'x'.repeat(20001);
    const client = fakeClient({
      get: vi.fn(async (id) => ({ ...INDEX.find((g) => g.id === id), body: long })),
    });
    const { container, step, unmount } = await mount({ canWrite: true, client });
    await step(() => byText(container, 'a', 'Alpha').click());
    await step(() => byText(container, 'button', 'Edit').click());

    expect(container.textContent).toContain('20,001 of 20,000 characters');
    await step(() => byText(container, 'button', 'Save').click());
    expect(client.guidelines.update).not.toHaveBeenCalled();

    // Still editing, with every word still there.
    expect(container.querySelector('#guideline-title')?.value).toBe('Alpha');
    await unmount();
  });

  // The caps are the server's, published on GET /info. A deployment that
  // raised or lowered them must be believed: the alternative is a screen that
  // refuses text the server would take, or takes text the server will refuse.
  it('counts against the cap the server publishes, not the built-in one', async () => {
    const long = 'x'.repeat(95);
    const client = {
      ...fakeClient({
        get: vi.fn(async (id) => ({ ...INDEX.find((g) => g.id === id), body: long })),
      }),
      server: { limits: vi.fn().mockResolvedValue({ guidelineBodyLength: 90 }) },
    };
    const { container, step, unmount } = await mount({ canWrite: true, client });
    await step(() => byText(container, 'a', 'Alpha').click());
    await step(() => byText(container, 'button', 'Edit').click());

    expect(container.textContent).toContain('95 of 90 characters');
    await step(() => byText(container, 'button', 'Save').click());
    expect(client.guidelines.update).not.toHaveBeenCalled();
    await unmount();
  });

  it('pins a guideline without restating the rest of it', async () => {
    const { container, client, step, unmount } = await mount({ canWrite: true });
    await step(() => byText(container, 'a', 'Alpha').click());

    const pin = container.querySelector('[aria-label="Pin"]');
    await step(() => pin.click());

    // A patch that named the title as well would be the one that can 409 on a
    // title someone else took in the meantime.
    expect(client.guidelines.update).toHaveBeenCalledWith('g2', { pinned: true });
    await unmount();
  });

  it('shows a pin before the server answers, and takes it back when refused', async () => {
    let refuse;
    const client = fakeClient({
      update: vi.fn(
        () =>
          new Promise((_, reject) => {
            refuse = () => reject(Object.assign(new Error('HTTP 403'), { status: 403 }));
          }),
      ),
    });
    const { container, step, unmount } = await mount({ client, canWrite: true });
    await step(() => byText(container, 'a', 'Alpha').click());
    await step(() => container.querySelector('[aria-label="Pin"]').click());
    expect(container.querySelector('[aria-label="Unpin"]')).not.toBeNull();
    expect(rowTitles(container)).toEqual(['Alpha', 'Translations', 'Zeta']);
    await step(() => refuse());
    await step(async () => {});
    expect(container.querySelector('[aria-label="Pin"]')).not.toBeNull();
    expect(rowTitles(container)).toEqual(['Translations', 'Alpha', 'Zeta']);
    await unmount();
  });

  it('takes a deleted guideline off the list before the server answers', async () => {
    let answer;
    const client = fakeClient({
      delete: vi.fn(() => new Promise((resolve) => (answer = resolve))),
    });
    const { container, step, unmount } = await renderComponent(
      <ConfirmProvider>
        <MemoryRouter>
          <GuidelinesTab client={client} projectId="p1" canWrite />
        </MemoryRouter>
      </ConfirmProvider>,
    );
    await step(() => byText(container, 'a', 'Alpha').click());
    await step(() => container.querySelector('[aria-label="Delete"]').click());
    await step(async () => {});
    const confirmDelete = all(document.body, '[role="alertdialog"] button').find(
      (b) => b.textContent.trim() === 'Delete',
    );
    await step(() => confirmDelete.click());
    expect(rowTitles(container)).toEqual(['Translations', 'Zeta']);
    expect(client.guidelines.delete).toHaveBeenCalledWith('g2');
    await step(() => answer());
    expect(rowTitles(container)).toEqual(['Translations', 'Zeta']);
    await unmount();
  });
});

// The server answers a writer 403 `unresolved` for a guideline that is gone.
describe('a guideline someone else has deleted', () => {
  const gone = (method) =>
    Object.assign(new Error('HTTP 403'), {
      status: 403,
      method,
      responseData: { error: 'lacks access', unresolved: true },
    });
  const others = INDEX.filter((g) => g.id !== 'g2');
  const openAlpha = async (client) => {
    const view = await renderComponent(
      <ConfirmProvider>
        <MemoryRouter>
          <GuidelinesTab client={client} projectId="p1" canWrite />
        </MemoryRouter>
      </ConfirmProvider>,
    );
    await view.step(() => byText(view.container, 'a', 'Alpha').click());
    client.guidelines.list.mockResolvedValue(others);
    client.guidelines.get.mockRejectedValue(gone('GET'));
    return view;
  };

  it('is deleted without an error', async () => {
    const client = fakeClient({ delete: vi.fn().mockRejectedValue(gone('DELETE')) });
    const { container, step, unmount } = await openAlpha(client);
    await step(() => container.querySelector('[aria-label="Delete"]').click());
    await step(async () => {});
    await step(() =>
      all(document.body, '[role="alertdialog"] button')
        .find((b) => b.textContent.trim() === 'Delete')
        .click(),
    );
    await step(async () => {});
    expect(rowTitles(container)).toEqual(['Translations', 'Zeta']);
    expect(client.guidelines.list).toHaveBeenCalledTimes(1);
    await unmount();
  });

  it('closes when a pin of it is refused', async () => {
    const client = fakeClient({ update: vi.fn().mockRejectedValue(gone('PATCH')) });
    const { container, step, unmount } = await openAlpha(client);
    await step(() => container.querySelector('[aria-label="Pin"]').click());
    await step(async () => {});
    await step(async () => {});
    expect(rowTitles(container)).toEqual(['Translations', 'Zeta']);
    expect(container.textContent).toContain('Open a guideline to read it.');
    await unmount();
  });
});

// REV-BUGS-2 and REV-BUGS-3: the queue a pin and a delete go through.
describe('the queue behind a pin and a delete', () => {
  it('reads the list again after a refused delete under StrictMode', async () => {
    // StrictMode runs an effect, its cleanup and the effect again, so a queue
    // let go in the cleanup and never held again skipped every refetch.
    const client = fakeClient({
      delete: vi.fn().mockRejectedValue(Object.assign(new Error('HTTP 403'), { status: 403 })),
    });
    const { container, step, unmount } = await renderComponent(
      <StrictMode>
        <ConfirmProvider>
          <MemoryRouter>
            <GuidelinesTab client={client} projectId="p1" canWrite />
          </MemoryRouter>
        </ConfirmProvider>
      </StrictMode>,
    );
    await step(() => byText(container, 'a', 'Alpha').click());
    await step(() => container.querySelector('[aria-label="Delete"]').click());
    await step(async () => {});
    const confirmDelete = all(document.body, '[role="alertdialog"] button').find(
      (b) => b.textContent.trim() === 'Delete',
    );
    await step(() => confirmDelete.click());
    await step(async () => {});
    await step(async () => {});
    expect(rowTitles(container)).toEqual(['Translations', 'Alpha', 'Zeta']);
    await unmount();
  });

  it('saves an edit made before a pin was answered against what the pin left', async () => {
    let answerPin;
    const update = vi.fn(async (id, changes) => ({
      ...INDEX.find((g) => g.id === id),
      ...changes,
    }));
    update.mockImplementationOnce(
      (id, changes) =>
        new Promise((resolve) => {
          answerPin = () =>
            resolve({
              ...INDEX.find((g) => g.id === id),
              body: BODIES[id],
              ...changes,
              updatedAt: '2026-10-24T00:00:00Z',
            });
        }),
    );
    const client = fakeClient({ update });
    const { container, step, unmount } = await mount({ canWrite: true, client });
    await step(() => byText(container, 'a', 'Alpha').click());
    await step(() => container.querySelector('[aria-label="Pin"]').click());
    await step(() => byText(container, 'button', 'Edit').click());
    await step(() => byText(container, 'button', 'Save').click());
    // The save waits for the pin, and is checked against the pin's answer.
    expect(update).toHaveBeenCalledTimes(1);
    await step(() => answerPin());
    await step(async () => {});
    expect(update).toHaveBeenCalledTimes(2);
    expect(update.mock.calls[1][1]).toEqual(
      expect.objectContaining({ pinned: true, expectedUpdatedAt: '2026-10-24T00:00:00Z' }),
    );
    await unmount();
  });

  // REV-R1-1: the pin's answer can carry someone else's save, made after Edit.
  it("still refuses a save over another person's save that a pin carried in", async () => {
    let answerPin;
    const update = vi.fn(async (id, changes) => ({
      ...INDEX.find((g) => g.id === id),
      ...changes,
    }));
    update.mockImplementationOnce(
      (id, changes) =>
        new Promise((resolve) => {
          answerPin = () =>
            resolve({
              ...INDEX.find((g) => g.id === id),
              ...changes,
              body: 'Someone else body.',
              updatedAt: '2026-10-24T09:00:00Z',
            });
        }),
    );
    const client = fakeClient({ update });
    const { container, step, unmount } = await mount({ canWrite: true, client });
    await step(() => byText(container, 'a', 'Alpha').click());
    await step(() => container.querySelector('[aria-label="Pin"]').click());
    await step(() => byText(container, 'button', 'Edit').click());
    await step(() => byText(container, 'button', 'Save').click());
    await step(() => answerPin());
    await step(async () => {});
    expect(update).toHaveBeenCalledTimes(2);
    expect(update.mock.calls[1][1]).toEqual(
      expect.objectContaining({ expectedUpdatedAt: '2026-09-01T00:00:00Z' }),
    );
    await unmount();
  });
});

// A guideline is a document somebody typed, so leaving it unsaved asks first,
// the same question every other editor asks: through the app's tabs and links
// (the shared guard), and through the list beside it here.
describe('a guideline being written', () => {
  it('counts as unsaved once something is typed, and not before', async () => {
    const { container, step, unmount } = await mount({ canWrite: true });
    await step(() => byText(container, 'button', 'New').click());
    expect(hasUnsavedDraft()).toBe(null);

    await step(() => typeInto(container.querySelector('#guideline-title'), 'Loanwords'));
    expect(hasUnsavedDraft()).toBe('The guideline you have typed');

    // Another guideline in the list is a way out too. With no confirmation
    // given, the draft stays on screen.
    await step(() => byText(container, 'a', 'Alpha').click());
    expect(container.querySelector('#guideline-title').value).toBe('Loanwords');

    await step(() => byText(container, 'button', 'Cancel').click());
    expect(hasUnsavedDraft()).toBe(null);
    await unmount();
  });

  // The page with a Back of its own, as the browser's.
  const withBack = async (client) => {
    const Back = () => {
      const navigate = useNavigate();
      return <button onClick={() => navigate(-1)}>Back</button>;
    };
    const view = await renderComponent(
      <MemoryRouter>
        <Back />
        <GuidelinesTab client={client} projectId="p1" canWrite />
      </MemoryRouter>,
    );
    const press = (tag, name) => view.step(() => byText(view.container, tag, name).click());
    return { ...view, press };
  };

  it('closes when Back leaves for another guideline', async () => {
    const { container, press, unmount } = await withBack(fakeClient());
    await press('a', 'Zeta');
    await press('a', 'Alpha');
    await press('button', 'Edit');
    await press('button', 'Back');
    expect(container.querySelector('#guideline-title')).toBe(null);
    expect(container.textContent).toContain('The zeta body.');
    await unmount();
  });

  it('is not shown over another one opened while it was saved', async () => {
    const client = fakeClient();
    const { container, press, step, unmount } = await withBack(client);
    await press('a', 'Zeta');
    await press('a', 'Alpha');
    await press('button', 'Edit');
    let answer;
    client.guidelines.list.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    await press('button', 'Save');
    await press('button', 'Back');
    await step(() => answer(INDEX));
    expect(container.querySelector('h2').textContent).toBe('Zeta');
    expect(container.textContent).toContain('The zeta body.');
    await unmount();
  });
});
