import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';
import { AnnotationEditor } from './AnnotationEditor.jsx';

// What Annotate draws again when the document changes. The document builds its
// rows and its layer info anew on every change to its data, as ConlluDocument
// does, and the grid has to draw again what changed and only that.

vi.mock('../../utils/feedback.jsx', () => ({ notifyWarning: vi.fn(), notifyError: vi.fn() }));

const state = vi.hoisted(() => ({ editor: null, renders: [] }));
vi.mock('@ui/hooks/useDocumentEditor.js', () => ({ useDocumentEditor: () => state.editor }));

const client = vi.hoisted(() => ({ enterStrictMode: () => {}, exitStrictMode: () => {} }));
vi.mock('../../contexts/AuthContext.jsx', () => ({
  useAuth: () => ({ getClient: () => client, user: { id: 'u1' } }),
}));
vi.mock('../../../../plaid-convert/src/ui/domain/permissions.js', async (original) => ({
  ...(await original()),
  canEditProject: () => true,
}));
// The project is taken as set up for UD: what is under test is the grid.
vi.mock('../../utils/udLayerUtils.js', async (original) => ({
  ...(await original()),
  getUdLayerInfo: () => ({ isConfigured: true }),
}));
// Every draw of a sentence row, by sentence. The count sits in a memoized
// wrapper that reads the session as the row does, so it is drawn exactly when
// the row is.
vi.mock('./annotation/SentenceRow.jsx', async (original) => {
  const real = await original();
  const { useEditorSession } = await import('./annotation/editorSession.js');
  const Counted = React.memo((props) => {
    useEditorSession();
    state.renders.push(props.sentenceData.id);
    return <real.SentenceRow {...props} />;
  });
  return { SentenceRow: Counted };
});

const word = (id, form, lemma) => ({
  token: { id, begin: 0, end: form.length, metadata: {} },
  tokenForm: form,
  wordForm: form,
  word: null,
  form: { id: `${id}-f`, metadata: {} },
  lemma: { id: `${id}-l`, value: lemma, metadata: {} },
  xpos: null,
  upos: null,
  feats: [],
  spanIds: { form: `${id}-f`, lemma: `${id}-l`, upos: null, xpos: null, features: [] },
  tokenIndex: 1,
});

// A document whose rows, layer info and direction are rebuilt per data
// version, every one of them a new object.
class FakeDocument {
  constructor() {
    this.id = 'd1';
    this.name = 'Doc';
    this.raw = { id: 'd1', name: 'Doc' };
    this.dataVersion = 0;
    this.lemmas = { t1: 'a', t2: 'b', t3: 'c' };
    this.direction = 'ltr';
    this.writer = { reviewable: () => false };
  }
  // No other app's morphemes, so no vocabulary to read (ConlluDocument).
  loadEntryTypes() {
    return Promise.resolve(null);
  }
  get sentences() {
    return ['s1', 's2', 's3'].map((id, i) => ({
      id,
      text: `w${i}`,
      sentenceToken: null,
      tokens: [word(`t${i + 1}`, `w${i}`, this.lemmas[`t${i + 1}`])],
      relations: [],
      enhancedRelations: [],
      lemmaSpans: [],
    }));
  }
  get layerInfo() {
    return { vocab: { upos: ['NOUN'] }, modes: {}, colors: {}, descriptions: {} };
  }
  get textDirection() {
    return this.direction;
  }
  change(fn) {
    fn(this);
    this.dataVersion++;
  }
}

let doc;
const editor = () => (
  <MemoryRouter>
    <AnnotationEditor />
  </MemoryRouter>
);

beforeEach(() => {
  doc = new FakeDocument();
  state.renders = [];
  state.editor = {
    projectId: 'p1',
    documentId: 'd1',
    doc,
    liveDoc: doc,
    pastEntry: null,
    project: { id: 'p1', name: 'P', config: {} },
    comments: null,
    canComment: false,
    canDeleteAnyComment: false,
    services: {},
    writeLockHeld: null,
    assistantAvailable: false,
    askAssistant: () => {},
    focusNonce: 0,
  };
});

describe('AnnotationEditor', () => {
  it('draws the sentences once each', async () => {
    await renderComponent(editor());
    expect([...new Set(state.renders)].sort()).toEqual(['s1', 's2', 's3']);
  });

  it('draws again only the sentence an edit changed', async () => {
    const view = await renderComponent(editor());
    state.renders = [];
    doc.change((d) => {
      d.lemmas.t2 = 'changed';
    });
    await view.rerender(editor());
    expect(state.renders).toEqual(['s2']);
  });

  it('draws nothing again for a new version that changed nothing it shows', async () => {
    const view = await renderComponent(editor());
    state.renders = [];
    doc.change(() => {});
    await view.rerender(editor());
    expect(state.renders).toEqual([]);
  });

  it('takes a direction the document changed to into every row', async () => {
    const view = await renderComponent(editor());
    expect(all(view.container, '.sentence-scroll').map((el) => el.dir)).toEqual([
      'ltr',
      'ltr',
      'ltr',
    ]);
    doc.change((d) => {
      d.direction = 'rtl';
    });
    await view.rerender(editor());
    expect(all(view.container, '.sentence-scroll').map((el) => el.dir)).toEqual([
      'rtl',
      'rtl',
      'rtl',
    ]);
  });
});

describe('AnnotationEditor over a document with no sentences', () => {
  const line = async () => {
    vi.spyOn(doc, 'sentences', 'get').mockReturnValue([]);
    const view = await renderComponent(editor());
    return view.container.textContent;
  };

  it('says how to make them only where they can be made', async () => {
    expect(await line()).toContain('No sentences. Parse, or tokenize in the Text Editor.');
    state.editor.writeLockHeld = { label: 'Parse' };
    const readOnly = await line();
    expect(readOnly).toContain('No sentences.');
    expect(readOnly).not.toContain('Parse, or');
  });
});
