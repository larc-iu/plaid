import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { renderComponent, all } from '../../test/renderComponent.jsx';

// The Import and export tab plaid-ud and plaid-umr share. The format is the
// app's and is stood in by plain functions here: what is under test is the
// loop around them, the zip names and what the page shows.

const auth = vi.hoisted(() => ({ getClient: vi.fn(), logout: vi.fn(), user: null }));
vi.mock('../../contexts/useAuth.js', () => ({ useAuth: () => auth }));
const notify = vi.hoisted(() => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyWarning: vi.fn(),
}));
vi.mock('../../lib/notify.js', () => notify);

const { ProjectImportExportPage } = await import('./ProjectImportExportPage.jsx');
const { hasUnsavedDraft } = await import('../../hooks/useUnsavedDraft.js');
const { anyWriteInFlight } = await import('../../hooks/useSavingGuard.js');

const PROJECT = { id: 'p1', name: 'Ay/Bee', maintainers: ['u'], writers: [], readers: [] };

const baseFormat = () => ({
  app: 'XY',
  extension: '.xy',
  importTitle: 'Import XY files',
  exportWhat: 'XY files',
  layerInfo: (p) => ({ isConfigured: !!p }),
  prepareImport: vi.fn(async () => async ({ index, name, push }) => {
    push({ key: `${index}`, name, status: 'imported', warnings: [] });
  }),
  exportDocuments: vi.fn(async () => ({ documents: 0, entries: [], skipped: [] })),
  zip: vi.fn(async () => new Blob(['zip'])),
});

const mount = async (format) => {
  const view = await renderComponent(
    <MemoryRouter initialEntries={['/projects/p1/io']}>
      <Routes>
        <Route
          path="/projects/:projectId/io"
          element={
            <ProjectImportExportPage
              tabs={() => null}
              setupHref={(id) => `/setup/${id}`}
              format={format}
            />
          }
        />
      </Routes>
    </MemoryRouter>,
  );
  await view.step(settle);
  return view;
};

const settle = () => new Promise((r) => setTimeout(r, 0));
const button = (container, text) =>
  all(container, 'button').find((b) => b.textContent.trim().startsWith(text));

const drop = async (view, files) => {
  const input = view.container.querySelector('input[type="file"]');
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  await view.step(() => input.dispatchEvent(new Event('change', { bubbles: true })));
};

const file = (name, text) => new File([text], name);

beforeEach(() => {
  auth.user = { id: 'u', isAdmin: false };
  auth.getClient.mockReturnValue({ projects: { get: async () => PROJECT } });
  Object.values(notify).forEach((f) => f.mockClear());
  vi.spyOn(console, 'error').mockImplementation(() => {});
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => vi.restoreAllMocks());

describe('import', () => {
  it("names each document after its file without the format's extension", async () => {
    const format = baseFormat();
    const view = await mount(format);
    await drop(view, [file('one.xy', 'a'), file('two.txt', 'b'), file('three.other', 'c')]);
    await view.step(async () => {
      button(view.container, 'Import').click();
      await settle();
    });
    const importFile = await format.prepareImport.mock.results[0].value;
    expect(importFile).toBeTypeOf('function');
    expect(view.container.textContent).toContain('Imported 3 of 3');
    const names = all(view.container, 'span.font-medium').map((s) => s.textContent);
    expect(names).toEqual(['three.other', 'two', 'one']);
    await view.unmount();
  });

  it('turns a file its importer throws on into a rejected row, and goes on to the next', async () => {
    const format = baseFormat();
    format.prepareImport = vi.fn(async () => async ({ index, name, push }) => {
      if (index === 0) throw new Error('Bad graph in sentence 2.');
      push({ key: `${index}`, name, status: 'imported', warnings: ['Kept as is.'] });
    });
    const view = await mount(format);
    await drop(view, [file('bad.xy', 'a'), file('good.xy', 'b')]);
    await view.step(async () => {
      button(view.container, 'Import').click();
      await settle();
    });
    expect(view.container.textContent).toContain('Imported 1 of 2, 1 rejected');
    expect(view.container.textContent).toContain('Bad graph in sentence 2.');
    expect(view.container.textContent).toContain('Kept as is.');
    // The blocking dialog is gone.
    expect(document.body.textContent).not.toContain('Importing documents');
    await view.unmount();
  });

  it('closes the blocking dialog when the import cannot start', async () => {
    const format = baseFormat();
    format.prepareImport = vi.fn(async () => {
      throw new Error('boom');
    });
    const view = await mount(format);
    await drop(view, [file('one.xy', 'a')]);
    await view.step(async () => {
      button(view.container, 'Import').click();
      await settle();
    });
    expect(notify.notifyError).toHaveBeenCalled();
    expect(document.body.textContent).not.toContain('Importing documents');
    expect(button(view.container, 'Import').disabled).toBe(false);
    await view.unmount();
  });

  // LP2-7: a zip's later files are still importing when the first is done,
  // and the line read "Imported 1 of 1" as though that were all.
  it('says it is still importing while later files are', async () => {
    let release;
    const held = new Promise((r) => (release = r));
    const format = baseFormat();
    format.prepareImport = vi.fn(async () => async ({ index, name, push }) => {
      if (index === 1) await held;
      push({ key: `${index}`, name, status: 'imported', warnings: [] });
    });
    const view = await mount(format);
    await drop(view, [file('one.xy', 'a'), file('two.xy', 'b')]);
    await view.step(async () => {
      button(view.container, 'Import').click();
      await settle();
    });
    expect(view.container.textContent).toContain('Importing, 1 imported');
    expect(view.container.textContent).not.toContain('Imported 1 of 1');
    // The app's one leave guard holds while it runs, which the new-version
    // dialog waits for too.
    expect(anyWriteInFlight()).toBe(true);
    await view.step(async () => {
      release();
      await settle();
    });
    expect(view.container.textContent).toContain('Imported 2 of 2');
    expect(anyWriteInFlight()).toBe(false);
    await view.unmount();
  });

  // ud-conllu-r4#1: Back took the page away, and with it the closing-tab
  // question, while the loop went on writing documents.
  it('holds the run until it ends, also once the page is gone, and asks before Back', async () => {
    let release;
    const held = new Promise((r) => (release = r));
    const format = baseFormat();
    format.prepareImport = vi.fn(async () => async ({ index, name, push }) => {
      await held;
      push({ key: `${index}`, name, status: 'imported', warnings: [] });
    });
    const view = await mount(format);
    await drop(view, [file('one.xy', 'a')]);
    await view.step(async () => {
      button(view.container, 'Import').click();
      await settle();
    });
    expect(hasUnsavedDraft()).not.toBe(null);
    await view.unmount();
    expect(hasUnsavedDraft()).toBe(null);
    expect(anyWriteInFlight()).toBe(true);
    release();
    await settle();
    await settle();
    expect(anyWriteInFlight()).toBe(false);
  });

  it('says on a row that it went onto an existing document', async () => {
    const format = baseFormat();
    format.prepareImport = vi.fn(async () => async ({ index, name, push }) => {
      push({ key: `${index}`, name, status: 'imported', attached: true, warnings: [] });
    });
    const view = await mount(format);
    await drop(view, [file('one.xy', 'a')]);
    await view.step(async () => {
      button(view.container, 'Import').click();
      await settle();
    });
    expect(view.container.textContent).toContain('onto the existing document');
    await view.unmount();
  });

  // The bar moved only between files, so one large file sat still for
  // minutes while the server wrote it. The app now says which of a file's
  // documents is importing and how much of it is written.
  it('moves the bar inside a file, across its documents and within each', async () => {
    // The importer waits after each report until the test has looked.
    let next;
    const look = () => new Promise((r) => (next = r));
    const format = baseFormat();
    format.prepareImport = vi.fn(async () => async ({ index, name, push, progress }) => {
      if (index === 0) {
        // Two documents in the first file, each written in two parts.
        for (const [c, doc] of ['alpha', 'beta'].entries()) {
          for (const within of [0, 0.5, 1]) {
            progress({ index: c, total: 2, name: doc, within });
            await look();
          }
          push({ key: `${index}-${c}`, name: doc, status: 'imported', warnings: [] });
        }
      } else {
        // One document: no document line, the file's own share of the bar.
        progress({ index: 0, total: 1, name, within: 0.5 });
        await look();
        push({ key: `${index}`, name, status: 'imported', warnings: [] });
      }
    });
    const view = await mount(format);
    await drop(view, [file('one.xy', 'a'), file('two.xy', 'b')]);
    const shown = [];
    const read = () =>
      shown.push([
        Number(document.querySelector('[role="progressbar"]').getAttribute('aria-valuenow')),
        all(document.body, 'p').find((p) => p.textContent.startsWith('Document '))?.textContent ??
          null,
      ]);
    await view.step(async () => {
      button(view.container, 'Import').click();
      await settle();
    });
    for (let k = 0; k < 7; k++) {
      read();
      await view.step(async () => {
        next();
        await settle();
      });
    }
    expect(shown).toEqual([
      [0, 'Document 1 of 2: alpha'],
      [13, 'Document 1 of 2: alpha'],
      [25, 'Document 1 of 2: alpha'],
      [25, 'Document 2 of 2: beta'],
      [38, 'Document 2 of 2: beta'],
      [50, 'Document 2 of 2: beta'],
      [75, null],
    ]);
    expect(view.container.textContent).toContain('Imported 3 of 3');
    await view.unmount();
  });

  // An app that reports nothing inside a file (plaid-umr) keeps the count of
  // files.
  it('counts files when the app reports nothing inside one', async () => {
    let release;
    const held = new Promise((r) => (release = r));
    const format = baseFormat();
    format.prepareImport = vi.fn(async () => async ({ index, name, push }) => {
      if (index === 1) await held;
      push({ key: `${index}`, name, status: 'imported', warnings: [] });
    });
    const view = await mount(format);
    await drop(view, [file('one.xy', 'a'), file('two.xy', 'b')]);
    await view.step(async () => {
      button(view.container, 'Import').click();
      await settle();
    });
    const bar = document.querySelector('[role="progressbar"]');
    expect(bar.getAttribute('aria-valuenow')).toBe('50');
    expect(document.body.textContent).toContain('2 of 2: two.xy');
    expect(document.body.textContent).not.toMatch(/Document \d of \d/);
    await view.step(async () => {
      release();
      await settle();
    });
    await view.unmount();
  });
});

// The drop zone was a div with a click handler: Tab never reached it, and
// after an import focus fell to the page with the new documents' names plain
// text.
describe('import from the keyboard', () => {
  const zone = (view) => view.container.querySelector('[role="button"]');

  it('is a stop in the tab order that Enter and Space open the file picker from', async () => {
    const view = await mount(baseFormat());
    expect(zone(view)).not.toBeNull();
    expect(zone(view).tabIndex).toBe(0);
    const input = view.container.querySelector('input[type="file"]');
    const clicked = vi.spyOn(input, 'click').mockImplementation(() => {});
    for (const key of ['Enter', ' ']) {
      await view.step(() =>
        zone(view).dispatchEvent(
          new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
        ),
      );
    }
    expect(clicked).toHaveBeenCalledTimes(2);
    await view.unmount();
  });

  it('puts focus on the result after an import, each new document a link to it', async () => {
    const format = baseFormat();
    format.prepareImport = vi.fn(async () => async ({ index, name, push }) => {
      if (index === 0) push({ key: '0', name, status: 'imported', documentId: 'd9', warnings: [] });
      else push({ key: '1', name, status: 'rejected', reason: 'Bad.' });
    });
    const view = await mount(format);
    await drop(view, [file('one.xy', 'a'), file('two.xy', 'b')]);
    await view.step(async () => {
      button(view.container, 'Import').focus();
      button(view.container, 'Import').click();
      await settle();
    });
    await view.step(settle);
    expect(document.activeElement?.textContent).toContain('Imported 1 of 2');
    const links = all(view.container, 'a').filter((a) => a.textContent === 'one');
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['/projects/p1/documents/d9']);
    expect(all(view.container, 'a').some((a) => a.textContent === 'two')).toBe(false);
    await view.unmount();
  });
});

describe('export', () => {
  const run = async (view) =>
    view.step(async () => {
      button(view.container, 'Export').click();
      await settle();
      await settle();
    });

  it('zips one file per document, a repeated name numbered', async () => {
    const format = baseFormat();
    format.exportDocuments = vi.fn(async ({ onProgress }) => {
      onProgress(2, 2);
      return {
        documents: 2,
        entries: [
          { name: 'Story', text: '1' },
          { name: 'Story', text: '2' },
        ],
        skipped: [],
      };
    });
    const view = await mount(format);
    await run(view);
    const files = format.zip.mock.calls[0][0];
    expect(files.slice(0, 2)).toEqual([
      { path: 'Story.xy', text: '1' },
      { path: 'Story (2).xy', text: '2' },
    ]);
    expect(files[2].path).toBe('plaid-documents.json');
    expect(notify.notifySuccess).toHaveBeenCalledWith('Exported 2 documents.');
    await view.unmount();
  });

  it('says so when the project has no documents, and zips nothing', async () => {
    const format = baseFormat();
    const view = await mount(format);
    await run(view);
    expect(notify.notifyError).toHaveBeenCalledWith('This project has no documents to export.');
    expect(format.zip).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('lists what was skipped in the warning tone', async () => {
    const format = baseFormat();
    format.exportDocuments = vi.fn(async () => ({
      documents: 2,
      entries: [{ name: 'One', text: '1' }],
      skipped: [{ name: 'Two', reason: 'No tokenized content available' }],
    }));
    const view = await mount(format);
    await run(view);
    const box = view.container.querySelector('[data-tone="warning"]');
    expect(box.textContent).toContain('1 document skipped');
    expect(box.querySelector('li').textContent).toBe('Two: No tokenized content available');
    // H18-3: the toast gives no reason of its own. The list says why each was
    // skipped, and 'empty' was wrong for a document holding untokenized text.
    expect(notify.notifyWarning).toHaveBeenCalledWith('Exported 1 document. 1 skipped.');
    await view.unmount();
  });

  it('says none could be exported, with no reason of its own, when every one is skipped', async () => {
    const format = baseFormat();
    format.exportDocuments = vi.fn(async () => ({
      documents: 1,
      entries: [],
      skipped: [{ name: 'Notes', reason: 'No tokens' }],
    }));
    const view = await mount(format);
    await run(view);
    expect(notify.notifyError).toHaveBeenCalledWith('No documents could be exported.');
    expect(view.container.querySelector('[data-tone="warning"] li').textContent).toBe(
      'Notes: No tokens',
    );
    expect(format.zip).not.toHaveBeenCalled();
    await view.unmount();
  });

  it("shows the app's account of a refused export in place of a toast", async () => {
    const format = baseFormat();
    const refusal = new Error('refused');
    format.exportDocuments = vi.fn(async () => {
      throw refusal;
    });
    format.exportFailure = (err) => (err === refusal ? <p role="alert">Cannot write it.</p> : null);
    const view = await mount(format);
    await run(view);
    expect(view.container.querySelector('[role="alert"]').textContent).toBe('Cannot write it.');
    expect(notify.notifyError).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('reports any other failure as a toast', async () => {
    const format = baseFormat();
    format.exportDocuments = vi.fn(async () => {
      throw new Error('boom');
    });
    format.exportFailure = () => null;
    const view = await mount(format);
    await run(view);
    expect(notify.notifyError).toHaveBeenCalled();
    await view.unmount();
  });
});

describe('a zip the export made, imported again', () => {
  // H15-REVIEW-2: an entry's name is a safe spelling of the document's, so
  // the import reads the exact name from the zip's own record.
  const NAMES = ['Interview with Mr.', 'U.S.', '.notes', 'a  b', 'a b', '...', 'Ali: story 1'];

  it("names every document exactly as the project did, though two share an entry's spelling", async () => {
    const format = baseFormat();
    format.exportDocuments = vi.fn(async () => ({
      documents: NAMES.length,
      entries: NAMES.map((name, i) => ({ name, text: `${i}` })),
      skipped: [],
    }));
    let zipped;
    format.zip = vi.fn(async (files) => {
      zipped = files;
      return new Blob(['zip']);
    });
    format.unzip = vi.fn(async () =>
      zipped.map((f) => ({ path: f.path, bytes: new TextEncoder().encode(f.text) })),
    );
    const seen = [];
    format.prepareImport = vi.fn(async () => async ({ text, index, name, push }) => {
      seen.push([text, name]);
      push({ key: `${index}`, name, status: 'imported', warnings: [] });
    });
    const view = await mount(format);
    await view.step(async () => {
      button(view.container, 'Export').click();
      await settle();
      await settle();
    });
    await drop(view, [file('Ay Bee.zip', 'zip')]);
    await view.step(async () => {
      button(view.container, 'Import').click();
      await settle();
      await settle();
    });
    expect(seen).toEqual(NAMES.map((name, i) => [`${i}`, name]));
    expect(view.container.textContent).toContain(`Imported ${NAMES.length} of ${NAMES.length}`);
    await view.unmount();
  });

  it('names loose files by a record dropped beside them, and imports no record', async () => {
    const format = baseFormat();
    const seen = [];
    format.prepareImport = vi.fn(async () => async ({ index, name, push }) => {
      seen.push(name);
      push({ key: `${index}`, name, status: 'imported', warnings: [] });
    });
    const view = await mount(format);
    const record = JSON.stringify({
      documents: [{ file: 'Interview with Mr.xy', name: 'Interview with Mr.' }],
    });
    await drop(view, [
      file('Interview with Mr.xy', 'a'),
      file('other.xy', 'b'),
      file('plaid-documents.json', record),
    ]);
    await view.step(async () => {
      button(view.container, 'Import').click();
      await settle();
    });
    expect(seen).toEqual(['Interview with Mr.', 'other']);
    await view.unmount();
  });
});

describe('a zip made by an operating system', () => {
  // H3-5-8: Finder's __MACOSX copies and .DS_Store were imported as
  // documents, each refused as not UTF-8: files the person never made.
  it("skips the system's own files, and imports the rest", async () => {
    const format = baseFormat();
    const bytes = (t) => new TextEncoder().encode(t);
    format.unzip = vi.fn(async () => [
      { path: 'corpus/alpha.xy', bytes: bytes('a') },
      { path: 'corpus/.DS_Store', bytes: new Uint8Array([0, 0, 0, 1, 0xff]) },
      { path: '__MACOSX/corpus/._alpha.xy', bytes: new Uint8Array([0, 5, 0x16, 0x07, 0xff]) },
      { path: 'corpus/beta.xy', bytes: bytes('b') },
      { path: 'corpus/README.txt', bytes: bytes('read me') },
    ]);
    const seen = [];
    format.prepareImport = vi.fn(async () => async ({ index, name, push }) => {
      seen.push(name);
      push({ key: `${index}`, name, status: 'imported', warnings: [] });
    });
    const view = await mount(format);
    await drop(view, [file('corpus.zip', 'zip')]);
    await view.step(async () => {
      button(view.container, 'Import').click();
      await settle();
    });
    expect(seen).toEqual(['alpha', 'beta', 'README']);
    expect(view.container.textContent).toContain('Imported 3 of 3');
    await view.unmount();
  });
});

describe('a project the app has no layers in', () => {
  // Not set up is a plain fact, never drawn as if something were broken.
  it('offers a maintainer the way to set it up, as plain information', async () => {
    const format = baseFormat();
    format.layerInfo = () => ({ isConfigured: false });
    const view = await mount(format);
    expect(view.container.querySelector('[data-tone="warning"]')).toBe(null);
    const box = view.container.querySelector('[data-tone="info"]');
    expect(box.textContent).toContain('This project is not set up for XY.');
    expect(box.querySelector('a').getAttribute('href')).toBe('/setup/p1');
    await view.unmount();
  });
});
