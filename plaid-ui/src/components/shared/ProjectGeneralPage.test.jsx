// A project's General settings, one page for every app. Every Save on it is the
// default button and stays disabled until its own section differs from what is
// stored (the Language Save used to be enabled with nothing changed).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent, all } from '../../test/renderComponent.jsx';
import { configureUi } from '../../lib/uiConfig.js';

const { auth, notify } = vi.hoisted(() => ({
  auth: {},
  notify: { notifySuccess: vi.fn(), notifyError: vi.fn() },
}));
vi.mock('../../contexts/useAuth.js', () => ({ useAuth: () => auth }));
vi.mock('../../lib/notify.js', () => notify);

const { hasUnsavedDraft } = await import('../../hooks/useUnsavedDraft.js');
const { ProjectGeneralPage } = await import('./ProjectGeneralPage.jsx');

const RESTORE = { appPrefix: 'plaid_igt', configNamespace: 'igt', appName: 'Plaid IGT' };

const typeInto = (el, value) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const saves = (root) => all(root, 'button').filter((b) => b.textContent.trim() === 'Save');
const cards = (root) =>
  all(root, '[data-slot="card"]').map((c) => c.querySelector('div').textContent);

let client;
let view;
const project = () => ({ id: 'p1', name: 'Texts' });
const mount = async (props = {}) => {
  view = await renderComponent(
    <MemoryRouter>
      <ProjectGeneralPage project={project()} onSaved={vi.fn()} {...props} />
    </MemoryRouter>,
  );
  return view;
};

beforeEach(() => {
  client = {
    projects: {
      update: vi.fn(async () => {}),
      setConfig: vi.fn(async () => {}),
      deleteConfig: vi.fn(async () => {}),
      delete: vi.fn(async () => {}),
    },
  };
  auth.getClient = () => client;
  notify.notifySuccess.mockClear();
  notify.notifyError.mockClear();
  configureUi({ ...RESTORE, appRoutes: { projects: '/projects' } });
});

afterEach(async () => {
  if (view) await view.unmount();
  view = null;
  configureUi(RESTORE);
});

describe('ProjectGeneralPage', () => {
  it('draws Name, Language, the app sections and Delete, in that order', async () => {
    await mount({
      language: { namespace: 'ud', saved: '', description: 'The language.' },
      children: (
        <div data-slot="card">
          <div>Tokenizer locale</div>
        </div>
      ),
    });
    expect(cards(view.container)).toEqual([
      'Name',
      'Language',
      'Tokenizer locale',
      'Project plaid',
      'Delete',
    ]);
  });

  it("draws an app's own card directly above Delete when it gives one", async () => {
    await mount({
      beforeDelete: (
        <div data-slot="card">
          <div>Copy project</div>
        </div>
      ),
    });
    expect(cards(view.container)).toEqual(['Name', 'Project plaid', 'Copy project', 'Delete']);
  });

  it('leaves out Language when the app keeps none', async () => {
    await mount();
    expect(cards(view.container)).toEqual(['Name', 'Project plaid', 'Delete']);
  });

  it('enables the name Save only for a changed, non-empty name', async () => {
    const onSaved = vi.fn();
    await mount({ onSaved });
    const [save] = saves(view.container);
    const field = view.container.querySelector('#project-name');
    expect(save.disabled).toBe(true);
    await view.step(() => typeInto(field, '   '));
    expect(save.disabled).toBe(true);
    expect(view.container.textContent).toContain('Project name cannot be empty');
    await view.step(() => typeInto(field, 'Texts '));
    expect(save.disabled).toBe(true);
    await view.step(() => typeInto(field, 'Lezgian texts'));
    expect(save.disabled).toBe(false);
    expect(save.className).toContain('bg-primary');
    await view.step(() => save.click());
    expect(client.projects.update).toHaveBeenCalledWith('p1', 'Lezgian texts');
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  // ui-shared-r5#3
  it('keeps a typed name when the rename fails, and asks before it is left', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    client.projects.update = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    await mount();
    expect(hasUnsavedDraft()).toBe(null);
    const field = view.container.querySelector('#project-name');
    await view.step(() => typeInto(field, 'Lezgian texts'));
    expect(hasUnsavedDraft()).not.toBe(null);
    await view.step(() => saves(view.container)[0].click());
    expect(notify.notifyError).toHaveBeenCalled();
    expect(field.value).toBe('Lezgian texts');
    expect(saves(view.container)[0].disabled).toBe(false);
    vi.restoreAllMocks();
  });

  it('keeps what is typed while a rename is on its way', async () => {
    let answer;
    client.projects.update = vi.fn(() => new Promise((resolve) => (answer = resolve)));
    await mount();
    const field = view.container.querySelector('#project-name');
    await view.step(() => typeInto(field, 'Lezgian'));
    await view.step(() => saves(view.container)[0].click());
    expect(field.disabled).toBe(false);
    await view.step(() => typeInto(field, 'Lezgian texts'));
    await view.step(() => answer());
    const renamed = (name) => (
      <MemoryRouter>
        <ProjectGeneralPage project={{ id: 'p1', name }} onSaved={vi.fn()} />
      </MemoryRouter>
    );
    await view.rerender(renamed('Lezgian'));
    expect(field.value).toBe('Lezgian texts');
    // A name someone else gives it is still followed.
    await view.rerender(renamed('Kabardian'));
    expect(field.value).toBe('Kabardian');
  });

  it('asks before a typed language tag is left', async () => {
    await mount({ language: { namespace: 'ud', saved: 'lez' } });
    expect(hasUnsavedDraft()).toBe(null);
    const field = view.container.querySelector('[aria-label="Project language"]');
    await view.step(() => typeInto(field, 'kbd'));
    expect(hasUnsavedDraft()).not.toBe(null);
  });

  it('keeps the name Save disabled at rest when the stored name has surrounding space', async () => {
    await mount({ project: { id: 'p1', name: ' Texts  ' } });
    const [save] = saves(view.container);
    const field = view.container.querySelector('#project-name');
    expect(field.value).toBe(' Texts  ');
    expect(save.disabled).toBe(true);
    await view.step(() => typeInto(field, 'Texts'));
    expect(save.disabled).toBe(true);
    await view.step(() => typeInto(field, 'Texts 2'));
    expect(save.disabled).toBe(false);
  });

  it('enables the language Save only once the tag differs, and writes it in the app namespace', async () => {
    const onSaved = vi.fn();
    await mount({
      onSaved,
      project: { id: 'p1', name: 'Texts', config: { ud: { language: 'en' } } },
      language: { namespace: 'ud', saved: 'en', description: 'The language.' },
    });
    const button = saves(view.container)[1];
    const field = view.container.querySelector('[aria-label="Project language"]');
    expect(field.value).toBe('en');
    expect(button.disabled).toBe(true);
    await view.step(() => typeInto(field, ' en '));
    expect(button.disabled).toBe(true);
    await view.step(() => typeInto(field, ' de '));
    expect(button.disabled).toBe(false);
    await view.step(() => button.click());
    expect(client.projects.setConfig).toHaveBeenCalledWith(
      'p1',
      'ud',
      'language',
      'de',
      'Change the project language',
      {
        expected: 'en',
      },
    );
    expect(onSaved).toHaveBeenCalledTimes(1);
    await view.step(() => typeInto(field, ''));
    await view.step(() => button.click());
    expect(client.projects.deleteConfig).toHaveBeenCalledWith(
      'p1',
      'ud',
      'language',
      'Change the project language',
      {
        expected: 'en',
      },
    );
  });

  // REV-U3-1: the card stores any tag as typed, in every app's namespace.
  // Private-use tags and Glottocodes are what an unlisted language has.
  for (const namespace of ['ud', 'umr', 'igt']) {
    it(`stores any tag in ${namespace}, one the browser cannot read too`, async () => {
      await mount({
        project: { id: 'p1', name: 'Texts', config: { [namespace]: { language: 'en' } } },
        language: { namespace, saved: 'en', description: 'The language.' },
      });
      const field = view.container.querySelector('[aria-label="Project language"]');
      const save = field.closest('form').querySelector('button');
      for (const tag of ['x-kukama', 'stan1293', 'en_US', 'zh-yue', 'de']) {
        client.projects.setConfig.mockClear();
        await view.step(() => typeInto(field, tag));
        await view.step(() => save.click());
        expect(client.projects.setConfig).toHaveBeenCalledWith(
          'p1',
          namespace,
          'language',
          tag,
          'Change the project language',
          { expected: 'en' },
        );
      }
      expect(notify.notifyError).not.toHaveBeenCalled();
    });
  }

  it('says what the saved tag does, not the typed one', async () => {
    await mount({
      language: {
        namespace: 'ud',
        saved: 'en',
        description: 'The language.',
        note: (tag) => `Saved: ${tag || 'none'}`,
      },
    });
    const field = view.container.querySelector('[aria-label="Project language"]');
    await view.step(() => typeInto(field, 'de'));
    expect(view.container.textContent).toContain('Saved: en');
  });

  describe('Project plaid', () => {
    const box = (root) =>
      all(root, 'label')
        .find((l) => l.textContent.includes("Show the project's plaid"))
        ?.querySelector('input[type="checkbox"]');

    it('is on when nothing is stored, and shows a stored off', async () => {
      await mount();
      expect(box(view.container).checked).toBe(true);
      await view.unmount();
      await mount({ project: { id: 'p1', name: 'Texts', config: { plaid: { tartan: false } } } });
      expect(box(view.container).checked).toBe(false);
    });

    it('turns off on a click, against what it read, and refreshes the project', async () => {
      const onSaved = vi.fn();
      await mount({ onSaved });
      await view.step(() => box(view.container).click());
      expect(box(view.container).checked).toBe(false);
      expect(client.projects.setConfig).toHaveBeenCalledWith(
        'p1',
        'plaid',
        'tartan',
        false,
        'Turn off “Project plaid”',
        { expected: undefined },
      );
      expect(onSaved).toHaveBeenCalledTimes(1);
    });

    it('puts the switch back when the save fails', async () => {
      client.projects.setConfig = vi.fn(async () => {
        throw new Error('down');
      });
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        await mount();
        await view.step(() => box(view.container).click());
        expect(box(view.container).checked).toBe(true);
        expect(notify.notifyError).toHaveBeenCalled();
      } finally {
        error.mockRestore();
      }
    });
  });

  describe('Research', () => {
    const box = (root) =>
      all(root, 'label')
        .find((l) => l.textContent.includes('Record responses to suggestions'))
        ?.querySelector('input[type="checkbox"]');

    beforeEach(() => {
      client.events = { setEnabled: vi.fn() };
    });

    it('is drawn only for an app that asks for it, after its sections', async () => {
      await mount();
      expect(box(view.container)).toBeUndefined();
      await view.unmount();
      await mount({ research: true });
      expect(cards(view.container)).toEqual(['Name', 'Research', 'Project plaid', 'Delete']);
      expect(view.container.textContent).toContain(
        'Records each suggestion shown to a member, accepted or replaced, and each assistant plan expanded.',
      );
    });

    it('is off by default and shows the stored switch', async () => {
      await mount({ research: true });
      expect(box(view.container).checked).toBe(false);
      await view.unmount();
      await mount({
        research: true,
        project: { id: 'p1', name: 'Texts', config: { plaid: { research: { telemetry: true } } } },
      });
      expect(box(view.container).checked).toBe(true);
    });

    it('saves on a click, tells the recorder and refreshes the project', async () => {
      const onSaved = vi.fn();
      await mount({ research: true, onSaved });
      await view.step(() => box(view.container).click());
      expect(box(view.container).checked).toBe(true);
      expect(client.projects.setConfig).toHaveBeenCalledWith(
        'p1',
        'plaid',
        'research',
        { telemetry: true },
        'Turn on “Record responses to suggestions”',
        // What the page read: nothing stored yet.
        { expected: undefined },
      );
      expect(client.events.setEnabled).toHaveBeenCalledWith('p1', true);
      expect(onSaved).toHaveBeenCalledTimes(1);
    });

    it('turns off the same way', async () => {
      await mount({
        research: true,
        project: { id: 'p1', name: 'Texts', config: { plaid: { research: { telemetry: true } } } },
      });
      await view.step(() => box(view.container).click());
      expect(client.projects.setConfig).toHaveBeenCalledWith(
        'p1',
        'plaid',
        'research',
        { telemetry: false },
        'Turn off “Record responses to suggestions”',
        { expected: { telemetry: true } },
      );
      expect(client.events.setEnabled).toHaveBeenCalledWith('p1', false);
    });

    it('puts the box back and says so when the save fails', async () => {
      client.projects.setConfig = vi.fn(async () => {
        throw new Error('nope');
      });
      await mount({ research: true });
      await view.step(() => box(view.container).click());
      expect(box(view.container).checked).toBe(false);
      expect(client.events.setEnabled).not.toHaveBeenCalled();
      expect(notify.notifyError).toHaveBeenCalledTimes(1);
    });
  });
});
