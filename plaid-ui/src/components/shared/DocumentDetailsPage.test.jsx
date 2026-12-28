// The document's own tab, and the two things it does that take the reader off
// it. A copy and a delete are router pushes, which is none of the three ways
// out the unsaved-draft hook watches, so the screen has to ask (and to take
// its history entry back out) itself.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { MemoryRouter, Routes, Route, useLocation, useNavigationType } from 'react-router-dom';
import { renderComponent, all } from '../../test/renderComponent.jsx';
import { configureUi } from '../../lib/uiConfig.js';
import { DocumentModel } from '../../domain/DocumentModel.js';

const { confirm } = vi.hoisted(() => ({ confirm: vi.fn(async () => false) }));
vi.mock('./ConfirmProvider.jsx', () => ({ useConfirm: () => confirm }));

const { auth, editor } = vi.hoisted(() => ({ auth: {}, editor: {} }));
vi.mock('../../contexts/useAuth.js', () => ({ useAuth: () => auth }));
// Subscribed to the document, as the real hook is, so the screen follows what
// the document does.
vi.mock('../../hooks/useDocumentEditor.js', async () => {
  const { useSyncExternalStore } = await import('react');
  return {
    useDocumentEditor: () => {
      useSyncExternalStore(editor.doc.subscribe, editor.doc.getSnapshot);
      return editor;
    },
  };
});
vi.mock('../../lib/notify.js', () => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyWarning: vi.fn(),
}));

const { DocumentDetailsPage } = await import('./DocumentDetailsPage.jsx');
const { hasUnsavedDraft } = await import('../../hooks/useUnsavedDraft.js');

const ROUTES = {
  projects: '/projects',
  login: '/login',
  profile: '/profile',
  documents: (p) => `/projects/${p}/documents`,
  document: (p, d) => `/projects/${p}/documents/${d}/annotate`,
  sentence: (p, d, s) => `/projects/${p}/documents/${d}/annotate?sent=${s}`,
  at: { project: () => true, document: () => true, assistant: () => false },
};
// The suite runs under plaid-igt's vitest, whose setup file configures the
// package for the whole run. This screen links into the app that mounts it, so
// the test names that app's routes and puts back what the setup left.
const RESTORE = { appPrefix: 'plaid_igt', configNamespace: 'igt', appName: 'Plaid IGT' };

let copied = [];
// What the server said of the recording, as a copy's answer carries it.
let mediaError = null;
// Names another document holds, which a copy is refused.
let takenNames = [];
// The project's names the dialog reads when it opens.
let projectNames = ['One'];

class Doc extends DocumentModel {
  constructor(raw) {
    super({ raw, client: { withOperation: (_, fn) => fn(), documents: {} } });
  }
  get body() {
    return 'the cat sat';
  }
  async copyTo(name, { onNameTaken } = {}) {
    copied.push(name);
    if (takenNames.includes(name)) {
      onNameTaken?.(`A document named “${name}” already exists in this project.`);
      return null;
    }
    return { id: 'd2', name, ...(mediaError ? { mediaError } : {}) };
  }
  async rename() {
    return true;
  }
}

const deleteDocument = vi.fn(async () => true);

let path = null;
let how = null;
const Probe = () => {
  path = useLocation().pathname;
  how = useNavigationType();
  return null;
};

const flush = () => act(async () => {});

// Past the end of this task, where an approved exit stops counting as one.
const tick = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

// The screen stays mounted only for the test that mounted it: a draft left
// registered by a failing assertion would follow the next test into its own
// history.
let view = null;

// On its own route, so a copy or a delete takes the screen away as it does in
// the app: what ends a draft is the screen holding it going.
const mount = async (props = {}) => {
  view = await renderComponent(
    <MemoryRouter initialEntries={['/projects/p1/documents/d1/details']}>
      <Routes>
        <Route
          path="/projects/:p/documents/:d/details"
          element={<DocumentDetailsPage {...props} />}
        />
        <Route path="*" element={<p>somewhere else</p>} />
      </Routes>
      <Probe />
    </MemoryRouter>,
  );
  return view;
};

const button = (root, text) => all(root, 'button').find((b) => b.textContent.trim() === text);

// Typing into a controlled input: React skips onChange when the DOM value is
// assigned directly, so it goes through the native setter first.
const typeInto = (el, value) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};

const click = (el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true }));

// Where in the browser's history this test stands. The hook puts ONE extra
// entry in front of the page while a draft exists, so `idx` says whether it is
// still there.
const idx = () => window.history.state?.idx;

beforeEach(() => {
  copied = [];
  mediaError = null;
  takenNames = [];
  projectNames = ['One'];
  path = null;
  confirm.mockReset();
  confirm.mockResolvedValue(true);
  deleteDocument.mockClear();
  auth.user = { id: 'u', isAdmin: true };
  auth.getClient = () => ({
    documents: { delete: deleteDocument },
    projects: { listDocuments: async () => projectNames.map((name) => ({ name })) },
  });
  editor.projectId = 'p1';
  editor.documentId = 'd1';
  editor.project = { id: 'p1', name: 'Ay', maintainers: ['u'], writers: [], readers: [] };
  editor.doc = new Doc({ id: 'd1', name: 'One', metadata: {} });
  configureUi({ ...RESTORE, appRoutes: ROUTES });
  window.history.pushState({ idx: 0, key: 'page' }, '');
});

afterEach(async () => {
  if (view) await view.unmount();
  view = null;
  await flush();
  await tick();
  configureUi(RESTORE);
});

const typeAName = async (view) => {
  await view.step(() => typeInto(view.container.querySelector('#document-name'), 'Two'));
  expect(hasUnsavedDraft()).toBe('The name you have typed');
};

// A rename the server refuses: shown at once, then taken back by the reload
// that follows the refusal, as the write queue does it. `renaming` is the
// rename in flight, so a test waits for its answer rather than for a clock:
// under a loaded run a fixed wait ended between the reload and the refusal.
// `gate` holds the answer back until it resolves.
class RefusingDoc extends Doc {
  renaming = null;
  gate = null;

  rename(name) {
    this.renaming = (async () => {
      this._applyRawPatch((raw) => {
        raw.name = name;
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      await this.gate;
      this._swapRaw({ ...this.raw, name: 'One' });
      await new Promise((resolve) => setTimeout(resolve, 0));
      return false;
    })();
    return this.renaming;
  }
}

describe('the document details screen', () => {
  it('keeps the typed name in the field when the rename is refused', async () => {
    editor.doc = new RefusingDoc({ id: 'd1', name: 'One', metadata: {} });
    const view = await mount();
    await typeAName(view);
    await view.step(async () => {
      click(button(view.container, 'Save'));
      // The screen awaited this same promise first, so its handling of the
      // refusal has run by the time this await returns.
      await editor.doc.renaming;
    });
    expect(editor.doc.name).toBe('One');
    expect(view.container.querySelector('#document-name').value).toBe('Two');
    expect(hasUnsavedDraft()).toBe('The name you have typed');
  });

  it('keeps what was typed after the save when the rename is refused', async () => {
    editor.doc = new RefusingDoc({ id: 'd1', name: 'One', metadata: {} });
    const view = await mount();
    await typeAName(view);
    const input = view.container.querySelector('#document-name');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    await view.step(async () => {
      click(button(view.container, 'Save'));
      setter.call(input, 'Two and more');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await editor.doc.renaming;
    });
    expect(input.value).toBe('Two and more');
  });

  it('shows the document’s name, its id and what it can do', async () => {
    const view = await mount();
    expect(view.container.querySelector('#document-name').value).toBe('One');
    expect(view.container.querySelector('#document-id').value).toBe('d1');
    expect(view.container.textContent).toContain('Copy document');
    expect(view.container.textContent).toContain('Delete document');
  });

  it('says a copy takes the recording, and a delete deletes it, when the document has one', async () => {
    let view = await mount();
    expect(view.container.textContent).toContain(
      'Copies the text and annotations into this project. Comments are not copied.',
    );
    expect(view.container.textContent).toContain('Deletes the document and its annotations.');
    await view.unmount();
    editor.doc = new Doc({ id: 'd1', name: 'One', metadata: {}, mediaUrl: '/media/d1' });
    view = await mount();
    expect(view.container.textContent).toContain(
      'Copies the text, annotations and recording into this project. Comments are not copied.',
    );
    expect(view.container.textContent).toContain(
      'Deletes the document, its recording and its annotations.',
    );
  });

  it('asks before a copy takes the reader to it, and stays put on no', async () => {
    const view = await mount();
    await typeAName(view);
    confirm.mockResolvedValue(false);

    await view.step(() => click(button(view.container, 'Copy document')));
    await view.step(async () => click(button(document.body, 'Copy')));
    await flush();

    expect(copied).toEqual(['One (2)']);
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        description: 'The name you have typed is not saved. Leaving loses it.',
      }),
    );
    // Nothing navigated behind the question, and the name is still typed.
    expect(path).toBe('/projects/p1/documents/d1/details');
    expect(hasUnsavedDraft()).toBe('The name you have typed');
  });

  it('opens the copy once the reader says the typed name may go', async () => {
    const view = await mount();
    await typeAName(view);
    expect(idx()).toBe(1); // the extra entry is in front of the page

    await view.step(() => click(button(view.container, 'Copy document')));
    await view.step(async () => click(button(document.body, 'Copy')));
    await flush();

    expect(path).toBe('/projects/p1/documents/d2/annotate');
    // And the extra entry came out on the way, so Back is not spent on it.
    await tick();
    expect(idx()).toBe(0);
    expect(hasUnsavedDraft()).toBe(null);
  });

  it('says the recording was not copied when the server could not copy it (H2-6-1)', async () => {
    const { notifySuccess, notifyWarning } = await import('../../lib/notify.js');
    notifySuccess.mockClear();
    notifyWarning.mockClear();
    mediaError = 'Could not copy the media file.';
    const view = await mount();
    await view.step(() => click(button(view.container, 'Copy document')));
    await view.step(async () => click(button(document.body, 'Copy')));
    await flush();
    expect(notifyWarning).toHaveBeenCalledWith(
      'The recording was not copied.',
      'Copied to “One (2)”',
    );
    expect(notifySuccess).not.toHaveBeenCalled();
    expect(path).toBe('/projects/p1/documents/d2/annotate');
  });

  it('offers the first free name after the document’s', async () => {
    projectNames = ['One', 'One (2)', 'One (4)'];
    const view = await mount();
    await view.step(() => click(button(view.container, 'Copy document')));
    await flush();
    expect(document.body.querySelector('#copy-name').value).toBe('One (3)');
  });

  // A name filled in after the field could be typed in landed between a
  // select of the field and the typing that followed it (Playwright's fill
  // does both, as a reader might), and the typed name went in after it.
  it('opens with the free name already in the field, so typing over it replaces it', async () => {
    let answer;
    auth.getClient = () => ({
      documents: { delete: deleteDocument },
      projects: { listDocuments: () => new Promise((resolve) => (answer = resolve)) },
    });
    const view = await mount();
    await view.step(() => click(button(view.container, 'Copy document')));
    // No field to type in while the names are read, and no second read asked.
    expect(document.body.querySelector('#copy-name')).toBeNull();
    expect(button(view.container, 'Copy document').disabled).toBe(true);
    await view.step(async () => answer([{ name: 'One' }]));
    await flush();
    const field = document.body.querySelector('#copy-name');
    expect(field.value).toBe('One (2)');
    // Typed over its whole value, as a fill does: select, then insert at the
    // selection.
    field.focus();
    field.select();
    const typed =
      field.value.slice(0, field.selectionStart) + 'Mine' + field.value.slice(field.selectionEnd);
    await view.step(() => typeInto(field, typed));
    await flush();
    expect(field.value).toBe('Mine');
    expect(button(view.container, 'Copy document').disabled).toBe(false);
  });

  it('opens with a blank name when the project’s names cannot be read', async () => {
    auth.getClient = () => ({
      documents: { delete: deleteDocument },
      projects: {
        listDocuments: async () => {
          throw new Error('offline');
        },
      },
    });
    const view = await mount();
    await view.step(() => click(button(view.container, 'Copy document')));
    await flush();
    expect(document.body.querySelector('#copy-name').value).toBe('');
    expect(button(document.body, 'Copy').disabled).toBe(true);
  });

  it('says a taken name under the field and keeps the dialog open', async () => {
    takenNames = ['Two'];
    const view = await mount();
    await view.step(() => click(button(view.container, 'Copy document')));
    await view.step(() => typeInto(document.body.querySelector('#copy-name'), 'Two'));
    await view.step(async () => click(button(document.body, 'Copy')));
    await flush();
    const said = document.body.querySelector('#copy-name-taken');
    expect(said?.textContent).toBe('A document named “Two” already exists in this project.');
    expect(button(document.body, 'Copy')).toBeDefined();
    expect(path).toBe('/projects/p1/documents/d1/details');
    // Typing again clears it.
    await view.step(() => typeInto(document.body.querySelector('#copy-name'), 'Three'));
    expect(document.body.querySelector('#copy-name-taken')).toBeNull();
  });

  it('asks for a name only when the app offers no kinds of copy', async () => {
    const view = await mount();
    await view.step(() => click(button(view.container, 'Copy document')));
    expect(document.body.querySelector('[data-testid="copy-choices"]')).toBeNull();
  });

  it('makes the kind of copy chosen, the first one unless another is picked', async () => {
    const own = vi.fn(async ({ doc, name, client }) => {
      expect(doc).toBe(editor.doc);
      expect(client.documents.delete).toBe(deleteDocument);
      return { id: 'd3', name, notified: true };
    });
    const copyChoices = [
      { value: 'all', label: 'Everything' },
      { value: 'text', label: 'Text only', hint: 'Words and glosses.', copy: own },
    ];
    const view = await mount({ copyChoices });
    await view.step(() => click(button(view.container, 'Copy document')));
    const radios = all(document.body, '[data-testid="copy-choices"] input[type="radio"]');
    expect(radios.map((r) => r.checked)).toEqual([true, false]);
    expect(document.body.textContent).toContain('Words and glosses.');

    const { notifySuccess } = await import('../../lib/notify.js');
    notifySuccess.mockClear();
    await view.step(() => click(radios[1]));
    await view.step(async () => click(button(document.body, 'Copy')));
    await flush();

    expect(own).toHaveBeenCalledTimes(1);
    expect(copied).toEqual([]);
    expect(path).toBe('/projects/p1/documents/d3/annotate');
    // The choice said how the copy went, so the screen does not say it again.
    expect(notifySuccess).not.toHaveBeenCalled();
  });

  // A copy the app could neither finish nor take back (plaid-umr's text-only
  // copy left with its graphs): the screen stays on Details, the dialog shut.
  it('stays put when the kind of copy says so', async () => {
    const own = vi.fn(async ({ name }) => ({ id: 'd3', name, notified: true, stay: true }));
    const view = await mount({
      copyChoices: [
        { value: 'all', label: 'Everything' },
        { value: 'text', label: 'Text only', copy: own },
      ],
    });
    await view.step(() => click(button(view.container, 'Copy document')));
    const radios = all(document.body, '[data-testid="copy-choices"] input[type="radio"]');
    await view.step(() => click(radios[1]));
    await view.step(async () => click(button(document.body, 'Copy')));
    await flush();
    expect(own).toHaveBeenCalledTimes(1);
    expect(path).toBe('/projects/p1/documents/d1/details');
    expect(button(document.body, 'Copy')).toBeUndefined();
  });

  it('makes the plain copy when the first kind is kept', async () => {
    const own = vi.fn();
    const view = await mount({
      copyChoices: [
        { value: 'all', label: 'Everything' },
        { value: 'text', label: 'Text only', copy: own },
      ],
    });
    await view.step(() => click(button(view.container, 'Copy document')));
    await view.step(async () => click(button(document.body, 'Copy')));
    await flush();
    expect(own).not.toHaveBeenCalled();
    expect(copied).toEqual(['One (2)']);
  });

  it('deletes only after the edits queued before it are sent', async () => {
    const view = await mount();
    let release;
    editor.doc.whenSaved = () => new Promise((r) => (release = r));
    await view.step(async () => {
      click(button(view.container, 'Delete document'));
    });
    await flush();
    expect(deleteDocument).not.toHaveBeenCalled();
    await view.step(async () => release());
    await flush();
    expect(deleteDocument).toHaveBeenCalledWith('d1');
  });

  it('deletes without a second question, and takes its history entry with it', async () => {
    const view = await mount();
    await typeAName(view);
    expect(idx()).toBe(1);

    await view.step(async () => {
      click(button(view.container, 'Delete document'));
    });
    await flush();

    expect(deleteDocument).toHaveBeenCalledWith('d1');
    // One question, the delete's own: there is nothing left to rename.
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0][0].title).toBe('Delete “One”?');
    expect(path).toBe('/projects/p1/documents');
    await tick();
    expect(idx()).toBe(0);
    expect(hasUnsavedDraft()).toBe(null);
  });

  // H1 S5: Back after a delete went to the deleted document.
  it('leaves for the list in place of the deleted document, so Back skips it', async () => {
    const view = await mount();
    await view.step(async () => {
      click(button(view.container, 'Delete document'));
    });
    await flush();
    expect(path).toBe('/projects/p1/documents');
    expect(how).toBe('REPLACE');
  });
});
