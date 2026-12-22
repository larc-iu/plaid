import { describe, it, expect, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent, all, texts } from '@ui/test/renderComponent.jsx';
import { FieldsManager } from './FieldsManager.jsx';
import { TagsetsManager, VALUE_PAGE_SIZE } from './TagsetsManager.jsx';
import { byTagsetName, governedFields } from '@/domain/tagsets.js';
import { notifyInfo, notifyError } from '@/utils/feedback';

// The settings surface around tagsets. Every case here is a bug that was found
// by hand rather than by a test: a column that never appeared, a button that
// was clickable and did nothing, and controls sitting in the wrong cell so a
// new column landed to their right.

vi.mock('@/utils/feedback', () => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyInfo: vi.fn(),
  humanizeError: (e) => String(e),
}));

const FIELDS = {
  fields: [
    { name: 'Gloss', scope: 'Morpheme', isCustom: false, tagset: 'Leipzig' },
    { name: 'POS', scope: 'Word', isCustom: false, tagset: null },
  ],
  ignoredTokens: { mode: 'unicode-punctuation', unicodePunctuationExceptions: [] },
};

const headers = (c) => texts(c, 'thead th');

// React tracks a controlled input's value, so assigning .value directly does
// not fire onChange. Go through the native setter the way React's own test
// utilities do.
const typeInto = (input, value) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
};

// A tagset panel renders its body only when expanded.
const expandFirst = async (container, step) => {
  const toggle = all(container, 'button').find((b) => b.title === 'Expand');
  await step(async () => toggle.click());
};

describe('FieldsManager tagset column', () => {
  it('appears as soon as the project has a tagset', async () => {
    // It never appeared at all: FieldsSettings loaded the names once on mount,
    // the tagset was created afterwards in the section above, and nothing told
    // it. The names are a prop now, so this is the contract that keeps it live.
    const { container, unmount } = await renderComponent(
      <FieldsManager initialData={FIELDS} tagsetNames={['Leipzig']} />,
    );
    expect(headers(container)).toContain('Tagset');
    await unmount();
  });

  it('stays hidden when there are none, so the setup wizard is not cluttered', async () => {
    const { container, unmount } = await renderComponent(
      <FieldsManager initialData={FIELDS} tagsetNames={[]} />,
    );
    expect(headers(container)).not.toContain('Tagset');
    await unmount();
  });

  it('sits to the LEFT of the row controls', async () => {
    // The controls used to live inside the Field Name cell, pinned right by
    // justify-between, so any column added after them rendered to their right.
    const { container, unmount } = await renderComponent(
      <FieldsManager initialData={FIELDS} tagsetNames={['Leipzig']} />,
    );
    const cells = all(container, 'tbody tr:first-child td');
    const tagsetCell = cells.findIndex((td) => td.querySelector('[role="combobox"], select'));
    const controlCell = cells.findIndex((td) => td.querySelector('button[title="Remove"]'));
    expect(tagsetCell).toBeGreaterThan(-1);
    expect(controlCell).toBeGreaterThan(-1);
    expect(tagsetCell).toBeLessThan(controlCell);
    await unmount();
  });

  it('links a violation count into the Validation tab', async () => {
    // The badge is the discovery path: without it nothing tells you to go and
    // look, and the count is only meaningful if you can act on it.
    const { container, unmount } = await renderComponent(
      <MemoryRouter>
        <FieldsManager
          initialData={FIELDS}
          tagsetNames={['Leipzig']}
          projectId="p-1"
          violations={{ 'morpheme:Gloss': 4 }}
        />
      </MemoryRouter>,
    );
    const link = all(container, 'a').find((a) => a.textContent.includes('outside the tagset'));
    expect(link).toBeTruthy();
    expect(link.textContent).toContain('4');
    expect(link.getAttribute('href')).toContain('tab=validate');
    await unmount();
  });

  it('shows no badge for a field whose values are all in its tagset', async () => {
    const { container, unmount } = await renderComponent(
      <MemoryRouter>
        <FieldsManager initialData={FIELDS} tagsetNames={['Leipzig']} violations={{}} />
      </MemoryRouter>,
    );
    expect(container.textContent).not.toContain('outside the tagset');
    await unmount();
  });

  it('keeps a dangling tagset name visible rather than reading as "none"', async () => {
    const data = { ...FIELDS, fields: [{ ...FIELDS.fields[0], tagset: 'Deleted' }] };
    const { container, unmount } = await renderComponent(
      <FieldsManager initialData={data} tagsetNames={['Leipzig']} />,
    );
    expect(container.textContent).toContain('Deleted');
    await unmount();
  });
});

describe('FieldsManager field order', () => {
  const three = {
    fields: [
      { name: 'POS', scope: 'Word', isCustom: false, tagset: null },
      { name: 'Note', scope: 'Word', isCustom: true, tagset: null },
      { name: 'Gloss', scope: 'Morpheme', isCustom: false, tagset: null },
    ],
    ignoredTokens: { mode: 'unicode-punctuation', unicodePunctuationExceptions: [] },
  };
  const arrows = (c, title) => all(c, `button[title="${title}"]`);

  it('only moves a field among the fields of its own scope', async () => {
    // The grid shows each scope's fields as a group, so a move across scopes
    // would reorder nothing on screen.
    const { container, unmount } = await renderComponent(<FieldsManager initialData={three} />);
    expect(arrows(container, 'Move up').map((b) => b.disabled)).toEqual([true, false, true]);
    expect(arrows(container, 'Move down').map((b) => b.disabled)).toEqual([false, true, true]);
    await unmount();
  });

  it('hands a move to the server in settings mode rather than reordering the table', async () => {
    // The arrows used to reorder only the table: nothing was ever written, and
    // a reload put the rows back.
    const onMoveField = vi.fn(async () => {});
    const onSaveChanges = vi.fn();
    const { container, step, unmount } = await renderComponent(
      <FieldsManager initialData={three} onMoveField={onMoveField} onSaveChanges={onSaveChanges} />,
    );
    await step(async () => arrows(container, 'Move up')[1].click());
    expect(onMoveField).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Note', scope: 'Word' }),
      'up',
    );
    expect(onSaveChanges).not.toHaveBeenCalled();
    await unmount();
  });

  it('lets a name already used at ANOTHER scope be added', async () => {
    // Gloss exists at Morpheme scope. Adding a Word-scope Gloss was blocked by
    // a name-only check, while the handler behind the button was scope-aware.
    const { container, step, unmount } = await renderComponent(
      <FieldsManager initialData={three} />,
    );
    const input = all(container, 'input').find((i) => i.placeholder === 'Enter field name');
    const add = all(container, 'button').find((b) => b.textContent.includes('Add field'));
    await step(async () => typeInto(input, 'Gloss'));
    expect(add.disabled).toBe(false);
    await step(async () => typeInto(input, 'POS'));
    expect(add.disabled).toBe(true);
    await unmount();
  });
});

describe('TagsetsManager', () => {
  const tagsets = { Leipzig: { delimiters: '.', mode: 'closed', values: [{ value: 'PL' }] } };

  // Build `usage` the way the app does, from governedFields, rather than by
  // hand. Hand-built records are what let the manager keep reading `f.name`
  // after the consolidation renamed it to `field`: the tests passed while every
  // "used by" line on screen said "undefined".
  const usageFor = (scope, fieldName, mode = 'closed') =>
    byTagsetName(
      governedFields(
        {
          spanLayers: {
            [scope]: [{ id: 'l-1', name: fieldName, config: { igt: { tagset: 'Leipzig' } } }],
          },
        },
        { igt: { tagsets: { Leipzig: { ...tagsets.Leipzig, mode } } } },
      ),
    );
  const render = (usage = {}) =>
    renderComponent(
      <TagsetsManager
        tagsets={tagsets}
        usage={usage}
        onSaveChanges={vi.fn()}
        onLoadAttested={vi.fn(async () => [])}
      />,
    );

  const seedButton = (c) =>
    all(c, 'button').find((b) => b.textContent.includes('Add values used in this project'));

  it('disables the seed button when no field uses the tagset', async () => {
    // It was clickable and did nothing: the values it reads come from the
    // fields USING the tagset, and there were none.
    const { container, step, unmount } = await render({});
    await expandFirst(container, step);
    expect(seedButton(container).disabled).toBe(true);
    expect(seedButton(container).title).toMatch(/Assign this tagset to a field first/);
    await unmount();
  });

  it('enables it once a field points at the tagset', async () => {
    const { container, step, unmount } = await render(usageFor('morpheme', 'Gloss'));
    await expandFirst(container, step);
    expect(seedButton(container).disabled).toBe(false);
    // The usage line names the field. It said "undefined (morpheme)" for as
    // long as the manager read the pre-consolidation key.
    expect(container.textContent).toContain('Gloss (morpheme)');
    await unmount();
  });

  it('survives adding a tagset', async () => {
    // Add Tagset built a record with no `mode`, and the badge lookup
    // MODES_UI[undefined].badge threw, unmounting the whole section.
    const { container, step, unmount } = await renderComponent(
      <TagsetsManager
        tagsets={{}}
        usage={{}}
        onSaveChanges={vi.fn()}
        onLoadAttested={vi.fn(async () => [])}
      />,
    );
    const input = container.querySelector('input');
    await step(async () => typeInto(input, 'Leipzig'));
    const add = all(container, 'button').find((b) => b.textContent.includes('Add tagset'));
    await step(async () => add.click());
    expect(container.textContent).toContain('Leipzig');
    expect(container.textContent).toContain('Open');
    await unmount();
  });

  describe('a large value list', () => {
    // A seeded Leipzig tagset runs past a thousand values.
    const COUNT = VALUE_PAGE_SIZE * 4 + 20; // several pages, last one partial
    const big = {
      Leipzig: {
        delimiters: '.',
        mode: 'closed',
        values: Array.from({ length: COUNT }, (_, i) => ({ value: `V${i}` })),
      },
    };
    const renderBig = (onSaveChanges = vi.fn()) =>
      renderComponent(
        <TagsetsManager
          tagsets={big}
          usage={{}}
          onSaveChanges={onSaveChanges}
          onLoadAttested={vi.fn(async () => [])}
        />,
      );
    const rowValues = (c) =>
      all(c, 'tbody tr td:nth-child(2) input').map((i) => i.getAttribute('value') ?? i.value);
    // The pager's controls are icons, so they are found by their label.
    const click = (c, step, label) =>
      step(async () =>
        all(c, 'button')
          .find((b) => b.getAttribute('aria-label') === label)
          .click(),
      );

    it('jumps to the page a newly added value lands on', async () => {
      // Reading order puts V50.5 right after V50, on the third page; without
      // the jump it was added out of sight on whatever page was showing.
      const { container, step, unmount } = await renderBig();
      await expandFirst(container, step);
      const add = all(container, 'input').find((i) => i.placeholder === 'Add a value');
      await step(async () => typeInto(add, 'V50.5'));
      await step(async () =>
        all(container, 'button')
          .find((b) => b.textContent.trim() === 'Add')
          .click(),
      );
      expect(rowValues(container)).toContain('V50.5');
      expect(rowValues(container)[0]).toBe(`V${VALUE_PAGE_SIZE * 2}`);
      await unmount();
    });

    it('shows one page at a time instead of every value', async () => {
      const { container, step, unmount } = await renderBig();
      await expandFirst(container, step);
      expect(rowValues(container)).toHaveLength(VALUE_PAGE_SIZE);
      expect(container.textContent).toContain(`1–${VALUE_PAGE_SIZE} of ${COUNT}`);
      await unmount();
    });

    it('edits the right value on a later page, not the row with the same position', async () => {
      // The rows carry their index in the FULL list; slicing would otherwise
      // make row 1 of page 2 edit value 0.
      const onSaveChanges = vi.fn();
      const { container, step, unmount } = await renderBig(onSaveChanges);
      await expandFirst(container, step);
      await click(container, step, 'Next page');
      expect(rowValues(container)[0]).toBe(`V${VALUE_PAGE_SIZE}`);
      await step(async () => all(container, 'button[title="Remove value"]')[0].click());
      const saved = onSaveChanges.mock.calls.at(-1)[0].Leipzig.values.map((v) => v.value);
      expect(saved).toHaveLength(COUNT - 1);
      expect(saved).not.toContain(`V${VALUE_PAGE_SIZE}`);
      expect(saved).toContain('V0');
      await unmount();
    });

    it('searches the whole list, not just the page on screen', async () => {
      const { container, step, unmount } = await renderBig();
      await expandFirst(container, step);
      const search = all(container, 'input').find((i) =>
        (i.getAttribute('placeholder') || '').startsWith('Search'),
      );
      await step(async () => typeInto(search, 'V11'));
      // V11 plus V110..V119 all live well past the first page.
      expect(rowValues(container)).toContain('V119');
      expect(container.textContent).toContain(`11 of ${COUNT}`);
      await unmount();
    });

    it('puts a pager above the rows as well as below', async () => {
      // A thousand values is a long scroll to reach the only Next button.
      const { container, step, unmount } = await renderBig();
      await expandFirst(container, step);
      const nexts = all(container, 'button').filter(
        (b) => b.getAttribute('aria-label') === 'Next page',
      );
      expect(nexts).toHaveLength(2);
      await unmount();
    });

    it('skips to the last page and back to the first', async () => {
      const { container, step, unmount } = await renderBig();
      await expandFirst(container, step);
      await click(container, step, 'Last page');
      // The last page is the partial one, and it ends on the final value.
      expect(rowValues(container).at(-1)).toBe(`V${COUNT - 1}`);
      expect(container.textContent).toContain(`of ${COUNT}`);
      await click(container, step, 'First page');
      expect(rowValues(container)[0]).toBe('V0');
      await unmount();
    });

    it('says so when a search matches nothing', async () => {
      const { container, step, unmount } = await renderBig();
      await expandFirst(container, step);
      const search = all(container, 'input').find((i) =>
        (i.getAttribute('placeholder') || '').startsWith('Search'),
      );
      await step(async () => typeInto(search, 'zzz'));
      expect(container.textContent).toContain('No values match');
      await unmount();
    });
  });

  it('warns that a word-scope field needs the affix joiners', async () => {
    // dog-PL is one part without "-", and mixed mode waves it through on the
    // lowercase in "dog" without ever checking PL.
    const mixed = { Leipzig: { delimiters: '.', mode: 'mixed', values: [] } };
    const { container, step, unmount } = await renderComponent(
      <TagsetsManager
        tagsets={mixed}
        usage={usageFor('word', 'Gloss', 'mixed')}
        onSaveChanges={vi.fn()}
        onLoadAttested={vi.fn(async () => [])}
      />,
    );
    await expandFirst(container, step);
    expect(container.textContent).toContain('dog-PL');
    expect(all(container, 'button').some((b) => b.textContent.includes('Add - and ='))).toBe(true);
    await unmount();
  });

  it('does not warn when only morpheme-scope fields use it', async () => {
    const mixed = { Leipzig: { delimiters: '.', mode: 'mixed', values: [] } };
    const { container, step, unmount } = await renderComponent(
      <TagsetsManager
        tagsets={mixed}
        usage={usageFor('morpheme', 'Gloss', 'mixed')}
        onSaveChanges={vi.fn()}
        onLoadAttested={vi.fn(async () => [])}
      />,
    );
    await expandFirst(container, step);
    expect(container.textContent).not.toContain('dog-PL');
    await unmount();
  });
});

describe('TagsetsManager: rename, seed and value rows', () => {
  const leipzig = { delimiters: '.', mode: 'suggest', values: [{ value: 'PL' }] };
  const usage = byTagsetName(
    governedFields(
      {
        spanLayers: {
          morpheme: [{ id: 'l-1', name: 'Gloss', config: { igt: { tagset: 'Leipzig' } } }],
        },
      },
      { igt: { tagsets: { Leipzig: leipzig } } },
    ),
  );
  const mountWith = (props = {}) =>
    renderComponent(
      <TagsetsManager
        tagsets={{ Leipzig: leipzig }}
        usage={usage}
        onSaveChanges={vi.fn()}
        onLoadAttested={vi.fn(async () => [])}
        {...props}
      />,
    );
  const button = (c, label) =>
    all(c, 'button').find((b) => b.textContent.replace(/\s+/g, ' ').trim().startsWith(label));
  const rowInputs = (c) => all(c, 'tbody tr td:nth-child(2) input');
  const savedValues = (spy) => spy.mock.calls.at(-1)[0].Leipzig.values.map((v) => v.value);
  // React's onBlur listens for focusout. The inputs are uncontrolled, so the
  // value is assigned directly, as a person's typing would leave it.
  const blurWith = (input, value) => {
    input.value = value;
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  };

  it('hands a rename to the wrapper with both names, and says the fields moved with it', async () => {
    // Fields reference a tagset by name. The wrapper repoints them, so the
    // rename has to travel with the save rather than as a toast telling the
    // user to do it by hand.
    vi.clearAllMocks();
    const onSaveChanges = vi.fn();
    const { container, step, unmount } = await mountWith({ onSaveChanges });
    await expandFirst(container, step);
    const name = all(container, 'input').find((i) => i.value === 'Leipzig');
    await step(async () => blurWith(name, 'Leipzig 2'));
    expect(onSaveChanges).toHaveBeenCalledWith(
      expect.objectContaining({ 'Leipzig 2': expect.anything() }),
      { renamed: { from: 'Leipzig', to: 'Leipzig 2' } },
    );
    expect(notifyInfo).toHaveBeenCalledWith(
      expect.stringContaining('now uses "Leipzig 2"'),
      'Tagset renamed',
    );
    await unmount();
  });

  // REV3-WIRE-4: a page read before another maintainer pointed a second field
  // at the tagset. The toast counts the fields the save repointed.
  it('counts the fields the save repointed, not the ones the page knew', async () => {
    vi.clearAllMocks();
    const onSaveChanges = vi.fn(async () => ({ repointed: 2 }));
    const { container, step, unmount } = await mountWith({ onSaveChanges });
    await expandFirst(container, step);
    const name = all(container, 'input').find((i) => i.value === 'Leipzig');
    await step(async () => blurWith(name, 'LGR'));
    expect(notifyInfo).toHaveBeenCalledWith('2 fields now use "LGR"', 'Tagset renamed');
    await unmount();
  });

  it('holds lowercase values back for a decision when seeding', async () => {
    // A glossed project has far more stems than tags. Seeding them all under
    // the default (suggest) mode is how a tagset came to hold 1,700 values.
    const onSaveChanges = vi.fn();
    const onLoadAttested = vi.fn(async () => [
      ['dog.PL', 5],
      ['run.PST', 2],
    ]);
    const { container, step, unmount } = await mountWith({ onSaveChanges, onLoadAttested });
    await expandFirst(container, step);
    await step(async () => button(container, 'Add values used in this project').click());
    expect(onSaveChanges).not.toHaveBeenCalled();
    expect(container.textContent).toContain('1 tag and 2 values not written in capitals');
    expect(container.textContent).toContain('dog, run');
    await step(async () => button(container, 'Add 1 tag').click());
    expect(savedValues(onSaveChanges)).toEqual(['PL', 'PST']);
    await unmount();
  });

  it('names the field the values were read from, whatever it is called', async () => {
    // LP2-17: the note spoke of "a Gloss field" over a tagset on POS.
    const pos = byTagsetName(
      governedFields(
        {
          spanLayers: {
            word: [{ id: 'l-2', name: 'POS', config: { igt: { tagset: 'Leipzig' } } }],
          },
        },
        { igt: { tagsets: { Leipzig: leipzig } } },
      ),
    );
    const onLoadAttested = vi.fn(async () => [
      ['n', 5],
      ['PL', 1],
      ['v', 2],
    ]);
    const { container, step, unmount } = await mountWith({ usage: pos, onLoadAttested });
    await expandFirst(container, step);
    await step(async () => button(container, 'Add values used in this project').click());
    expect(container.textContent).toContain('values not written in capitals');
    expect(container.textContent).not.toContain('Gloss');
    expect(container.textContent).toContain('Read from POS.');
    await unmount();
  });

  it('can still take everything, for a lowercase inventory like part of speech', async () => {
    const onSaveChanges = vi.fn();
    const onLoadAttested = vi.fn(async () => [
      ['dog.PL', 5],
      ['run.PST', 2],
    ]);
    const { container, step, unmount } = await mountWith({ onSaveChanges, onLoadAttested });
    await expandFirst(container, step);
    await step(async () => button(container, 'Add values used in this project').click());
    await step(async () => button(container, 'Add all 3').click());
    expect(savedValues(onSaveChanges)).toEqual(['PL', 'PST', 'dog', 'run']);
    await unmount();
  });

  it('seeds straight away when everything found is a tag', async () => {
    const onSaveChanges = vi.fn();
    const onLoadAttested = vi.fn(async () => [['1SG.NOM', 3]]);
    const { container, step, unmount } = await mountWith({ onSaveChanges, onLoadAttested });
    await expandFirst(container, step);
    await step(async () => button(container, 'Add values used in this project').click());
    expect(container.textContent).not.toContain('not written in capitals');
    expect(savedValues(onSaveChanges)).toEqual(['PL', '1SG', 'NOM']);
    await unmount();
  });

  it('drops spaces typed into the Delimiters box', async () => {
    const onSaveChanges = vi.fn();
    const { container, step, unmount } = await mountWith({ onSaveChanges });
    await expandFirst(container, step);
    const box = all(container, 'input').find((i) => i.placeholder === 'e.g. .:>');
    await step(async () => blurWith(box, '. : >'));
    expect(onSaveChanges.mock.calls.at(-1)[0].Leipzig.delimiters).toBe('.:>');
    await unmount();
  });

  it('shows the values in reading order, whatever order they were added in', async () => {
    const jumbled = {
      Leipzig: {
        delimiters: '.',
        mode: 'closed',
        values: ['PL', 'ABL', '2SG', '1SG', 'dog'].map((value) => ({ value })),
      },
    };
    const { container, step, unmount } = await mountWith({ tagsets: jumbled });
    await expandFirst(container, step);
    expect(rowInputs(container).map((i) => i.value)).toEqual(['1SG', '2SG', 'ABL', 'dog', 'PL']);
    await unmount();
  });

  it('edits the record the row shows, not the one at the same position in storage', async () => {
    // Sorted display, stored order underneath: removing the first ROW must
    // remove 1SG, which is stored last.
    const onSaveChanges = vi.fn();
    const jumbled = {
      Leipzig: {
        delimiters: '',
        mode: 'closed',
        values: ['PL', '1SG'].map((value) => ({ value })),
      },
    };
    const { container, step, unmount } = await mountWith({ tagsets: jumbled, onSaveChanges });
    await expandFirst(container, step);
    await step(async () => all(container, 'button[title="Remove value"]')[0].click());
    expect(savedValues(onSaveChanges)).toEqual(['PL']);
    await unmount();
  });

  it('keeps each row showing its own value after the row above it is removed', async () => {
    // The row inputs are uncontrolled. Keyed by position, a removal handed
    // row 1's DOM node (text and all) to the record that slid into slot 1.
    const onSaveChanges = vi.fn();
    const three = {
      Leipzig: {
        delimiters: '',
        mode: 'closed',
        values: ['V0', 'V1', 'V2'].map((value) => ({ value })),
      },
    };
    const { container, step, unmount } = await mountWith({ tagsets: three, onSaveChanges });
    await expandFirst(container, step);
    // Touch row 1 so its node is "dirty", the state in which a browser stops
    // following defaultValue.
    await step(async () => blurWith(rowInputs(container)[1], 'V1'));
    await step(async () => all(container, 'button[title="Remove value"]')[0].click());
    expect(rowInputs(container).map((i) => i.value)).toEqual(['V1', 'V2']);
    await unmount();
  });

  it('refuses renaming a value to one already listed', async () => {
    // The duplicate would be dropped on the next read, description and all.
    vi.clearAllMocks();
    const onSaveChanges = vi.fn();
    const two = {
      Leipzig: { delimiters: '', mode: 'closed', values: [{ value: 'PL' }, { value: 'NOM' }] },
    };
    const { container, step, unmount } = await mountWith({ tagsets: two, onSaveChanges });
    await expandFirst(container, step);
    // Rows read in alphabetical order, so find PL by value, not position.
    const pl = rowInputs(container).find((i) => i.value === 'PL');
    await step(async () => blurWith(pl, 'NOM'));
    expect(onSaveChanges).not.toHaveBeenCalled();
    expect(notifyError).toHaveBeenCalledWith(expect.stringContaining('NOM'), 'Duplicate value');
    expect(pl.value).toBe('PL');
    await unmount();
  });

  it('keeps a reserved value from being renamed or removed, and says so', async () => {
    vi.clearAllMocks();
    const onSaveChanges = vi.fn();
    const status = {
      Leipzig: {
        delimiters: '',
        mode: 'closed',
        values: [{ value: 'draft' }, { value: 'published' }],
      },
    };
    const { container, step, unmount } = await mountWith({
      tagsets: status,
      onSaveChanges,
      reservedValues: { Leipzig: ['published'] },
      // Each reserved value is refused in its own words.
      reservedMessage: (value) => `${value} is reserved, so no`,
    });
    await expandFirst(container, step);
    const published = rowInputs(container).find((i) => i.value === 'published');
    expect(published.readOnly).toBe(true);
    const removes = all(container, 'tbody tr td:nth-child(4) button');
    expect(removes.map((b) => [b.disabled, b.title])).toEqual([
      [false, 'Remove value'],
      [true, 'published is reserved, so no'],
    ]);
    // A rename that reaches the row anyway is refused out loud, and nothing saved.
    await step(async () => blurWith(published, 'publicado'));
    expect(onSaveChanges).not.toHaveBeenCalled();
    expect(notifyError).toHaveBeenCalledWith('published is reserved, so no', 'Reserved value');
    expect(published.value).toBe('published');
    // The other value is the user's to rename.
    await step(async () => blurWith(rowInputs(container)[0], 'borrador'));
    expect(savedValues(onSaveChanges)).toEqual(['borrador', 'published']);
    await unmount();
  });
});

// T3 LOW 8: only the small arrow opened a tagset, and neither it nor the trash
// button said which tagset it was for.
it('opens a tagset from its name, and names it on both buttons', async () => {
  const { container, step, unmount } = await renderComponent(
    <TagsetsManager
      tagsets={{ POS: { mode: 'closed', delimiters: '', values: [{ value: 'N' }] } }}
      usage={{}}
    />,
  );
  const toggle = all(container, 'button').find((b) => b.textContent.trim() === 'POS');
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(container.querySelector('[aria-label="Delete tagset POS"]')).not.toBe(null);
  await step(async () => toggle.click());
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  // With no delimiters nothing is split (T3 LOW 6).
  expect(container.textContent).toContain('1SG.NOM is checked as one tag');
  await unmount();
});
