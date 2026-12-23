import { describe, expect, it } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { AuthContext } from '@ui/contexts/useAuth.js';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { changedMiddle } from './changedMiddle.js';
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

describe('a change on the card', () => {
  const found = (hits) => ({ hits, sentences: hits, documents: 1 });
  const draw = async (detail, props) => {
    const v = await renderComponent(
      <MemoryRouter>
        <NoteChange detail={{ number: 1, claim: 'A.', ...detail }} projectId="p1" {...props} />
      </MemoryRouter>,
    );
    return (testId) => v.container.querySelector(`[data-testid="${testId}"]`);
  };

  it('marks the words that differ in both texts', async () => {
    const at = await draw({ claim: 'It is always first.', was: 'It is first.' });
    expect(at('note-before').textContent).toBe('BeforeIt is first.');
    expect(at('note-after').querySelector('ins').textContent.trim()).toBe('always');
    expect(changedMiddle('a b c', 'a x c')).toEqual({
      start: 'a ',
      before: 'b',
      after: 'x',
      end: ' c',
    });
    expect(changedMiddle('a', 'a a')).toEqual({ start: 'a', before: '', after: ' a', end: '' });
  });

  it('shows both patterns with their counts, one that does not read with none', async () => {
    const search = {
      handle: 'q1',
      role: 'evidence',
      was: { label: '', pattern: 'w[a]', found: null },
      now: { label: 'New', pattern: 'w[b]', found: found(3) },
    };
    const at = await draw({ search });
    expect(at('note-before').textContent).toContain('w[a]No count');
    expect(at('note-after').textContent).toContain('Neww[b]3 hits');
  });

  it('shows all the text of a claim that goes', async () => {
    const at = await draw({
      removed: {
        part: 'claim',
        argument: 'So it is.',
        searches: [{ handle: 'q1', role: 'evidence', label: 'L', pattern: 'w[a]' }],
        examples: [{ role: 'counter', shown: null }],
      },
    });
    const text = at('note-removed').textContent;
    for (const said of ['Delete claim', 'A.', 'q1', 'w[a]', 'So it is.', 'no longer exists']) {
      expect(text).toContain(said);
    }
  });

  it('links a new note once it is there', async () => {
    const detail = { number: undefined, title: 'Prefixes', new: true, note: 'n1' };
    expect((await draw(detail))('note-change').querySelector('a')).toBeNull();
    const at = await draw(detail, { applied: true });
    expect(at('note-change').querySelector('a').getAttribute('href')).toContain('note=n1');
  });
});
