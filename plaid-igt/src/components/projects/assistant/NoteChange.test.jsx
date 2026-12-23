import { expect, it } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { AuthContext } from '@ui/contexts/useAuth.js';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { NoteChange } from './NoteChange.jsx';

it('names the entry an id in a planned search stands for', async () => {
  const items = ['e2', 'e1'].map((id, i) => ({ id, form: 'ka', metadata: { homograph: i + 1 } }));
  const client = {
    projects: { get: async (id) => ({ id, vocabs: [{ id: 'V' }] }) },
    vocabLayers: { get: async (id) => ({ id, name: 'Lexicon', items }) },
  };
  const search = {
    handle: 'q1',
    role: 'counter',
    pattern: 'm[entry="ka" & entry.id="e1"]',
    found: { hits: 2, sentences: 2, documents: 1 },
  };
  const v = await renderComponent(
    <AuthContext.Provider value={{ client }}>
      <MemoryRouter>
        <NoteChange detail={{ number: 1, claim: 'A.', searches: [search] }} projectId="p1" />
      </MemoryRouter>
    </AuthContext.Provider>,
  );
  await v.step(() => new Promise((r) => setTimeout(r, 0)));
  expect(v.container.querySelector('[data-pattern-entries]').textContent).toBe('Entry: ka2');
});
