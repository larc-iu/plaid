import { act } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { ConfirmProvider } from '@ui/components/shared/ConfirmProvider';
import { AuthContext } from '@ui/contexts/useAuth.js';
import { SubjectContext } from '@ui/components/assistant/subject.js';
import { DocumentProvider } from '../components/documents/contexts/DocumentContext.jsx';
import { DocumentBaseline } from '../components/documents/baseline/DocumentBaseline.jsx';
import { AnalyzeIsland } from '../components/documents/analyze/AnalyzeIsland.jsx';
import { makeIgtDoc } from '../domain/test-helpers.js';

// The Analyze or the Baseline tab of a document on the page, for tests that
// type in a text box as a browser does: the selection, then the key, then the
// value changed and the caret after it.

/** A page's own document of what `server` (segmentServer.js) stores. */
export const openDocument = (server) => {
  const doc = makeIgtDoc({
    raw: structuredClone(server.stored),
    project: { id: 'proj-1', vocabs: [], config: {}, maintainers: ['a'], writers: [] },
    client: server.client,
    user: { id: 'a' },
  });
  doc.onError = (message, err, label) => doc.errors.push(label ?? message ?? err?.message);
  doc.errors = [];
  return doc;
};

/** `tab` ('analyze' or 'baseline') of `doc`, drawn. `ctx` overrides the context. */
export async function mountTab(tab, doc, ctx = {}) {
  const tree = (over) => (
    <MemoryRouter>
      <AuthContext.Provider value={{ user: { id: 'a' } }}>
        <SubjectContext.Provider value={{ ask: () => {} }}>
          <ConfirmProvider>
            <DocumentProvider
              value={{
                doc,
                readOnly: false,
                comments: null,
                canWrite: true,
                canManage: false,
                assistantOnline: false,
                goToTab: () => {},
                ...ctx,
                ...over,
              }}
            >
              {tab === 'baseline' ? <DocumentBaseline /> : <AnalyzeIsland />}
            </DocumentProvider>
          </ConfirmProvider>
        </SubjectContext.Provider>
      </AuthContext.Provider>
    </MemoryRouter>
  );
  const view = await renderComponent(tree({}));
  return { ...view, setContext: (over) => view.rerender(tree(over)) };
}

const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;

export const press = (el, key, init = {}) =>
  act(async () => {
    el.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
    );
  });

/** Type `text` over `box`'s [start, end) (UTF-16), '' to delete it. */
export async function typeOver(box, start, end, text) {
  box.setSelectionRange(start, end);
  await press(box, text || 'Backspace');
  await act(async () => {
    setValue.call(box, box.value.slice(0, start) + text + box.value.slice(end));
    box.setSelectionRange(start + text.length, start + text.length);
    box.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        inputType: text ? 'insertText' : 'deleteContentBackward',
      }),
    );
  });
}

export const click = (el) =>
  act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });

/** Whatever a save asks answered yes, and the wait until nothing is on its way. */
export async function untilSaved(doc, questions = []) {
  for (let quiet = 0; quiet < 3; ) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
    const dialog = document.querySelector('[role="alertdialog"][data-state="open"]');
    if (dialog) {
      questions.push(dialog.textContent);
      await click([...dialog.querySelectorAll('button')].find((b) => /^Save/.test(b.textContent)));
    }
    quiet = dialog || doc.isSaving || doc.savingBaseline ? 0 : quiet + 1;
  }
}
