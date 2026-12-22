import { describe, it, expect } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { AuthContext } from '@ui/contexts/useAuth.js';
import { renderComponent, byText } from '@ui/test/renderComponent.jsx';
import { SearchCard } from './SearchCard.jsx';

const PATTERN = 'w[pos="v"]{ !m[gloss=/PST|PRS/] }';
const card = (fields = {}) => ({
  project: 'p1',
  pattern: PATTERN,
  kind: 'hits',
  hits: 1204,
  sentences: 3,
  documents: 1,
  ...fields,
});
const draw = (c, router = true) => {
  const el = <SearchCard card={c} />;
  return renderComponent(router ? <MemoryRouter>{el}</MemoryRouter> : el);
};

describe('a search the assistant wrote', () => {
  it('shows the pattern, how much it found, and a link that runs it', async () => {
    const v = await draw(card());
    expect(v.container.querySelector('code').textContent).toBe(PATTERN);
    expect(v.container.textContent).toContain('1,204 hits in 3 sentences in 1 document');
    expect(byText(v.container, 'button', 'Copy')).toBeTruthy();
    const href = byText(v.container, 'a', 'Open in Search').getAttribute('href');
    expect(href.startsWith('/projects/p1?tab=search&q=')).toBe(true);
    expect(new URLSearchParams(href.split('?')[1]).get('q')).toBe(PATTERN);
  });

  it('counts sentences once where they are the hits, and the values of a count by', async () => {
    const s = await draw(card({ sentences: undefined, hits: 2 }));
    expect(s.container.textContent).toContain('2 hits in 1 document');
    const by = await draw(card({ kind: 'values', values: 4, hits: 9 }));
    expect(by.container.textContent).toContain('4 distinct values · 9 total occurrences');
  });

  it('names and opens another project the search is of', async () => {
    const v = await draw(card({ project: 'p2', projectName: 'Kula' }));
    expect(v.container.textContent).toContain('Kula · 1,204 hits');
    expect(byText(v.container, 'a', 'Open in Search').getAttribute('href')).toContain(
      '/projects/p2?',
    );
  });

  it('names the entry an id in the pattern stands for, as it is now', async () => {
    const items = ['e2', 'e1'].map((id, i) => ({
      id,
      form: 'ka',
      metadata: { homograph: i + 1 },
    }));
    const client = {
      projects: { get: async (id) => ({ id, vocabs: [{ id: 'V' }] }) },
      vocabLayers: { get: async (id) => ({ id, name: 'Lexicon', items }) },
    };
    const v = await renderComponent(
      <AuthContext.Provider value={{ client }}>
        <MemoryRouter>
          <SearchCard card={card({ project: 'p9', pattern: 'm[entry="ka" & entry.id="e1"]' })} />
        </MemoryRouter>
      </AuthContext.Provider>,
    );
    await v.step(() => new Promise((r) => setTimeout(r, 0)));
    expect(v.container.querySelector('[data-pattern-entries]').textContent).toBe('Entry: ka2');
  });

  it('is drawn outside the app, as an exported conversation draws it', async () => {
    const v = await draw(card(), false);
    expect(byText(v.container, 'a', 'Open in Search').getAttribute('href')).toContain(
      '#/projects/p1?tab=search',
    );
  });
});
