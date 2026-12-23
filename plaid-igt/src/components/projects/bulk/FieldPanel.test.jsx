import { describe, it, expect, vi } from 'vitest';
import { act } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent, all, byText } from '@ui/test/renderComponent.jsx';
import { buildRawDoc } from '@/domain/test-helpers.js';
import { getIgtLayerInfo } from '@/domain/layerInfo.js';
import { violationText } from '@/domain/tagsetText.js';
import { validateValue } from '@/domain/tagsets.js';

// "Replace in a field" from the pattern to the preview, against a client that
// answers the pattern's query with the matches given.

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));
const { FieldPanel } = await import('./FieldPanel.jsx');

const TAGSET = { mode: 'closed', delimiters: '', values: [{ value: 'DEF' }] };

const setUp = ({ results = [], truncated = false, tagset = null } = {}) => {
  const raw = buildRawDoc({ body: 'the cat', wordFields: ['POS'], morphFields: ['Gloss'] });
  const [, wordL, morphL] = raw.textLayers[0].tokenLayers;
  wordL.spanLayers[0].spans = [{ id: 'sp-1', tokens: ['w-1'], value: 'DET' }];
  morphL.spanLayers[0].spans = [
    { id: 'sp-2', tokens: ['m-1'], value: 'the' },
    { id: 'sp-3', tokens: ['m-2'], value: 'the' },
  ];
  const project = {
    ...buildRawDoc({ wordFields: ['POS'], morphFields: ['Gloss'] }),
    id: 'p1',
    vocabs: [],
    config: tagset ? { igt: { tagsets: { Cases: tagset } } } : {},
  };
  if (tagset) {
    const gloss = project.textLayers[0].tokenLayers[2].spanLayers[0];
    gloss.config = { igt: { ...gloss.config.igt, tagset: 'Cases' } };
  }
  const queries = [];
  const reads = [];
  const client = {
    server: { limits: async () => ({}) },
    query: async (q) => {
      queries.push(q);
      return { results, truncated };
    },
    projects: { listDocuments: async () => [{ id: 'doc-1', version: raw.version }] },
    documents: {
      get: async (id) => {
        reads.push(id);
        return { ...raw, id };
      },
    },
  };
  return { project, client, queries, reads };
};

const mount = (at, query) =>
  renderComponent(
    <MemoryRouter initialEntries={[`/projects/p1?${new URLSearchParams(query)}`]}>
      <FieldPanel
        project={at.project}
        projectId="p1"
        client={at.client}
        layerInfo={getIgtLayerInfo(at.project)}
      />
    </MemoryRouter>,
  );
const previewButton = (c) => all(c, 'button').find((b) => b.textContent === 'Preview');
const click = (el) => act(async () => el.click());
const choose = (c, label) => click(all(c, 'button').find((b) => b.textContent === label));
const type = (input, value) =>
  act(async () => {
    const proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
const box = (c) => c.querySelector('textarea');

describe('Replace in a field', () => {
  it('changes only what the pattern matched, in the one field its item has', async () => {
    const at = setUp({ results: [['doc-1', 'm-2']] });
    const { container, unmount } = await mount(at, { q: 'm[Gloss="the"]', in: 'span:msl-0' });
    await type(container.querySelector('#bulk-find'), 'the');
    await type(container.querySelector('#bulk-repl'), 'DEF');
    await click(previewButton(container));
    await vi.waitFor(() => expect(container.textContent).toContain('Apply 1 change'));
    expect(at.queries).toHaveLength(1);
    expect(container.textContent).toContain('1 match in 1 document');
    await unmount();
  });

  it('writes a pattern, the field and the text to find from the simple form', async () => {
    const at = setUp();
    const { container, unmount } = await mount(at, {});
    await type(all(container, 'input')[0], 'ka');
    await choose(container, 'Write pattern');
    expect(box(container).value).toBe('w[form=/ka/i]');
    expect(container.querySelector('#bulk-find').value).toBe('ka');
    // A word has one field here, and its form is not one of them.
    expect(container.querySelector('#bulk-field').textContent).toBe('POS (word)');
    expect(at.queries).toEqual([]);
    await unmount();
  });

  it('writes a pattern for a space, which is text to find here', async () => {
    const at = setUp();
    const { container, unmount } = await mount(at, {});
    const button = () => all(container, 'button').find((b) => b.textContent === 'Write pattern');
    expect(button().disabled).toBe(true);
    await type(all(container, 'input')[0], ' ');
    expect(button().disabled).toBe(false);
    await click(button());
    expect(box(container).value).toBe('w[form=/ /i]');
    expect(container.querySelector('#bulk-find').value).toBe(' ');
    await unmount();
  });

  it('says that setting a morpheme field leaves out words with no analysis', async () => {
    const at = setUp();
    const said = 'Words with no analysis are not included.';
    const { container, unmount } = await mount(at, { q: 'm[!Gloss]', in: 'span:msl-0' });
    expect(container.textContent).not.toContain(said);
    await choose(container, 'Set the whole value');
    expect(container.textContent).toContain(said);
    // A word is found with or without an analysis.
    await type(box(container), 'w[!POS]');
    expect(container.textContent).toContain('Empty values are filled in too.');
    expect(container.textContent).not.toContain(said);
    await unmount();
  });

  it('shows the whole pattern on the buttons of items that read the same', async () => {
    const at = setUp();
    const { container, unmount } = await mount(at, { q: 'm[] m[] m[Gloss]' });
    const offers = all(container, 'button span.font-mono').map((x) => x.textContent);
    expect(offers).toEqual(['m[]@a m[] m[Gloss]', 'm[] m[]@a m[Gloss]', 'm[Gloss]@a']);
    await unmount();
  });

  it('asks which of two named items to change, and presumes neither', async () => {
    const at = setUp();
    const { container, unmount } = await mount(at, { q: 'w{ m[Gloss="the"]@y }@x' });
    await type(container.querySelector('#bulk-find'), 'the');
    expect(container.querySelector('#bulk-item').textContent).toBe('Choose an item');
    expect(previewButton(container).disabled).toBe(true);
    await unmount();
  });

  it('takes the one named item without asking', async () => {
    const at = setUp({ results: [['doc-1', 'w-1']] });
    const { container, unmount } = await mount(at, { q: 'w{ m[Gloss="the"] }@x' });
    expect(container.querySelector('#bulk-item')).toBeNull();
    await choose(container, 'Clear the value');
    await click(previewButton(container));
    await vi.waitFor(() => expect(container.textContent).toContain('Clears the value.'));
    await unmount();
  });

  it('offers to name an item where several could be meant, and writes the name', async () => {
    const at = setUp();
    const { container, unmount } = await mount(at, { q: 'm[] m[Gloss="the"]' });
    expect(container.textContent).toContain('Name the item to change:');
    expect(previewButton(container).disabled).toBe(true);
    await choose(container, 'm[Gloss="the"]@a');
    expect(box(container).value).toBe('m[] m[Gloss="the"]@a');
    expect(container.textContent).not.toContain('Name the item to change:');
    await unmount();
  });

  it('offers the morphemes in the braces of a word, whose own fields are listed', async () => {
    const at = setUp();
    const { container, unmount } = await mount(at, { q: 'w{ m[Gloss="the"] }' });
    expect(container.querySelector('#bulk-field').textContent).toBe('POS (word)');
    expect(container.textContent).toContain('To change an item in braces, name it:');
    await choose(container, 'm[Gloss="the"]@a');
    expect(box(container).value).toBe('w{ m[Gloss="the"]@a }');
    expect(container.querySelector('#bulk-field').textContent).toBe('Choose a field');
    expect(container.textContent).not.toContain('To change an item in braces');
    await type(box(container), 'w[]');
    expect(container.textContent).not.toContain('To change an item in braces');
    await unmount();
  });

  it('says so where no item can be changed', async () => {
    const at = setUp();
    const { container, unmount } = await mount(at, { q: 'm[]{2}' });
    expect(container.textContent).toContain('No single item to change.');
    expect(previewButton(container).disabled).toBe(true);
    await unmount();
  });

  it('shows an error in the pattern on Preview, and asks the server nothing', async () => {
    const at = setUp();
    const { container, unmount } = await mount(at, { q: 'm[Gloss=' });
    expect(container.querySelector('[role="alert"]')).toBeNull();
    await click(previewButton(container));
    expect(container.querySelector('[role="alert"]').textContent).toContain('Error in the pattern');
    expect(at.queries).toEqual([]);
    await unmount();
  });

  it('takes a preview off the screen when the pattern after it cannot be read', async () => {
    const at = setUp({ results: [['doc-1', 'w-1']] });
    const { container, unmount } = await mount(at, { q: 'w[]' });
    await choose(container, 'Clear the value');
    await click(previewButton(container));
    await vi.waitFor(() => expect(container.textContent).toContain('Apply 1 change'));
    await type(box(container), 'w[');
    await click(previewButton(container));
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(container.textContent).not.toContain('Apply 1 change');
    await unmount();
  });

  const STALE = 'The form changed after the preview. Preview again.';
  const applies = (c) => all(c, 'button').filter((b) => b.textContent.startsWith('Apply'));
  for (const [what, edit] of [
    ['pattern', (c) => type(box(c), 'm[Gloss="cat"]')],
    ['action', (c) => choose(c, 'Clear the value')],
    ['value', (c) => type(c.querySelector('#bulk-value'), 'CAT')],
  ])
    it(`drops a preview when the ${what} is edited, until the next one`, async () => {
      const at = setUp({ results: [['doc-1', 'm-2']] });
      const { container, unmount } = await mount(at, { q: 'm[Gloss="the"]', in: 'span:msl-0' });
      await choose(container, 'Set the whole value');
      await type(container.querySelector('#bulk-value'), 'DEF');
      await click(previewButton(container));
      await vi.waitFor(() => expect(applies(container)).toHaveLength(1));
      expect(container.textContent).not.toContain(STALE);
      await edit(container);
      expect(applies(container)).toEqual([]);
      expect(all(container, 'input[type="checkbox"]')).toEqual([]);
      expect(container.textContent).toContain(STALE);
      await click(previewButton(container));
      await vi.waitFor(() => expect(applies(container)).toHaveLength(1));
      expect(container.textContent).not.toContain(STALE);
      await unmount();
    });

  it('does not bring a dropped preview back when the edit is undone', async () => {
    const at = setUp({ results: [['doc-1', 'w-1']] });
    const { container, unmount } = await mount(at, { q: 'w[]' });
    await choose(container, 'Clear the value');
    await click(previewButton(container));
    await vi.waitFor(() => expect(applies(container)).toHaveLength(1));
    await type(box(container), 'w[');
    await type(box(container), 'w[]');
    expect(applies(container)).toEqual([]);
    await unmount();
  });

  it('shows no preview of a form edited while it ran', async () => {
    const at = setUp({ results: [['doc-1', 'w-1']] });
    let answer;
    const { query } = at.client;
    at.client.query = async (q) => {
      await new Promise((resolve) => (answer = resolve));
      return query(q);
    };
    const { container, unmount } = await mount(at, { q: 'w[]' });
    await choose(container, 'Clear the value');
    await click(previewButton(container));
    await vi.waitFor(() => expect(answer).toBeTruthy());
    await type(box(container), 'w[POS="DET"]');
    await act(async () => answer());
    await vi.waitFor(() => expect(container.textContent).toContain(STALE));
    expect(applies(container)).toEqual([]);
    await unmount();
  });

  it('shows no error of a pattern edited while it ran', async () => {
    const at = setUp({ results: [['doc-1', 'w-1']], truncated: true });
    let answer;
    const { query } = at.client;
    at.client.query = async (q) => {
      await new Promise((resolve) => (answer = resolve));
      return query(q);
    };
    const { container, unmount } = await mount(at, { q: 'w[]' });
    await choose(container, 'Clear the value');
    await click(previewButton(container));
    await vi.waitFor(() => expect(answer).toBeTruthy());
    await type(box(container), 'w[POS="DET"]');
    await act(async () => answer());
    await vi.waitFor(() => expect(container.textContent).toContain(STALE));
    expect(container.textContent).not.toContain('Over 100,000 matches');
    await unmount();
  });

  it('shows a field the project lacks as an error in the pattern', async () => {
    const at = setUp();
    const { container, unmount } = await mount(at, { q: 'm[Case="the"]', in: 'span:msl-0' });
    await choose(container, 'Set the whole value');
    await type(container.querySelector('#bulk-value'), 'x');
    await click(byText(container, 'button', 'Preview'));
    await vi.waitFor(() =>
      expect(container.querySelector('[role="alert"]').textContent).toContain('Case'),
    );
    expect(at.queries).toEqual([]);
    await unmount();
  });

  it('refuses more matches than the server answers with, and reads no document', async () => {
    const at = setUp({ results: [['doc-1', 'w-1']], truncated: true });
    const { container, unmount } = await mount(at, { q: 'w[]' });
    await choose(container, 'Clear the value');
    await click(previewButton(container));
    await vi.waitFor(() =>
      expect(container.textContent).toContain('Over 100,000 matches. Narrow the pattern.'),
    );
    expect(at.reads).toEqual([]);
    expect(all(container, 'button').some((b) => b.textContent.startsWith('Apply'))).toBe(false);
    await unmount();
  });

  it('refuses a value outside a closed tagset in the preview, in the words the grid uses', async () => {
    const at = setUp({ results: [['doc-1', 'm-1']], tagset: TAGSET });
    const { container, unmount } = await mount(at, { q: 'm[Gloss]', in: 'span:msl-0' });
    await choose(container, 'Set the whole value');
    await type(container.querySelector('#bulk-value'), 'nope');
    await click(previewButton(container));
    const said = violationText(validateValue('nope', TAGSET), { ...TAGSET, name: 'Cases' });
    expect(said).toBe('"nope" is not in the Cases tagset');
    await vi.waitFor(() => expect(container.textContent).toContain(said));
    const apply = all(container, 'button').find((b) => b.textContent.startsWith('Apply'));
    expect(apply.disabled).toBe(true);
    expect(all(container, 'input[type="checkbox"]').every((b) => b.disabled)).toBe(true);
    await unmount();
  });

  it('counts the matches it does not list', async () => {
    const at = setUp({
      results: [
        ['doc-1', 'w-1'],
        ['doc-1', 'w-2'],
        ['doc-1', 'ignored'],
      ],
    });
    const { container, unmount } = await mount(at, { q: 'w[]' });
    await choose(container, 'Clear the value');
    await click(previewButton(container));
    await vi.waitFor(() =>
      expect(container.textContent).toContain('1 match keeps its value and is not listed.'),
    );
    expect(container.textContent).toContain('1 match is on an ignored token and is not listed.');
    expect(container.textContent).toContain('Apply 1 change');
    await unmount();
  });

  it('asks for a value to set, and clears no morpheme form', async () => {
    const at = setUp();
    const { container, unmount } = await mount(at, { q: 'm[form="the"]', in: 'morphemes' });
    const labels = () => all(container, 'button').map((b) => b.textContent);
    expect(container.querySelector('#bulk-field').textContent).toBe('Morpheme form');
    expect(labels()).not.toContain('Clear the value');
    await choose(container, 'Set the whole value');
    await type(container.querySelector('#bulk-value'), '  ');
    expect(previewButton(container).disabled).toBe(true);
    await unmount();
  });
});
