import { afterEach, describe, it, expect, vi } from 'vitest';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';
import { settle } from '@/domain/test-helpers.js';
import { mintedSpecs } from '@/import/test-helpers.js';

vi.mock('@/utils/feedback', () => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  humanizeError: (e, fallback) => e?.message || fallback,
}));

// The entries as the server has them when Import reads them again.
let stored = [];
vi.mock('@/domain/vocabCache', () => ({
  readVocabulary: async () => ({
    config: { igt: { fields: { gloss: { inline: true }, source: { inline: false } } } },
    items: stored,
  }),
}));

const { BulkAddDialog } = await import('./BulkAddDialog.jsx');

const setValue = (el, value) => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
};
const button = (name) => all(document.body, 'button').find((b) => b.textContent.trim() === name);

const FIELDS = [
  { name: 'gloss', type: 'text' },
  { name: 'source', type: 'text' },
];

const open = async ({
  existingItems = [],
  ingest = vi.fn(async () => ({})),
  limits = {},
  onImported,
  onOpenChange = () => {},
  fields = FIELDS,
} = {}) => {
  // The plan goes to core as one import, under the dialog's operation.
  const client = {
    imports: { ingest },
    server: { limits: async () => limits },
    withOperation: async (_label, fn) => fn(() => {}),
  };
  const send = async (_label, write, { plan } = {}) => {
    try {
      await write(() => {}, plan ? await plan() : undefined);
      return { landed: true };
    } catch (error) {
      return { landed: false, error };
    }
  };
  const view = await renderComponent(
    <BulkAddDialog
      open
      onOpenChange={onOpenChange}
      vocabularyId="v1"
      vocabularyName="Words"
      fields={fields}
      existingItems={existingItems}
      client={client}
      send={send}
      onImported={onImported ?? (async () => {})}
    />,
  );
  return { view, client };
};

const paste = async (view, text) => {
  await view.step(() => setValue(document.querySelector('textarea'), text));
  await view.step(() => button('Next: columns').click());
};

let mounted = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  stored = [];
});

describe('Bulk Add', () => {
  it('starts the table below the rows above its header, and can be told another row', async () => {
    const { view } = await open();
    mounted = view;
    await paste(view, 'Column1\tColumn2\nform\tgloss\nperro\tdog\nchat\tcat');
    const start = document.querySelector('input[type="number"]');
    expect(start.value).toBe('2');
    expect(document.body.textContent).toContain('1 row above it is left out');
    await view.step(() => button('Next: review').click());
    expect(button('Add 2')).toBeTruthy();
    // Told the table starts on the first row, it reads that row as data.
    await view.step(() => button('Back').click());
    const box = () => document.querySelector('input[type="number"]');
    // Typed digits wait for Enter or a click elsewhere.
    await view.step(() => setValue(box(), ''));
    expect(document.body.textContent).toContain('left out');
    await view.step(() => setValue(box(), '1'));
    await view.step(() => box().dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
    expect(document.body.textContent).not.toContain('left out');
  });

  // H10-SCRIPTS-4: the legend said to add a field the vocabulary already had.
  it('says to add a field for a left-out column only when every field has a column', async () => {
    const { view } = await open();
    mounted = view;
    await paste(view, 'form\tgloss\tnotes\nperro\tdog\tx');
    expect(document.body.textContent).toContain('To keep one of these, choose its field above.');
    expect(document.body.textContent).not.toContain('add a field');
    await view.unmount();
    const again = await open({ fields: [{ name: 'gloss', type: 'text' }] });
    mounted = again.view;
    await paste(again.view, 'form\tgloss\tnotes\nperro\tdog\tx');
    expect(document.body.textContent).toContain(
      'To keep one of these, add a field to this vocabulary in its Settings first.',
    );
  });

  it('gives every row the same value for a field no column supplies', async () => {
    const ingest = vi.fn(async () => ({}));
    const { view } = await open({ ingest });
    mounted = view;
    await paste(view, 'form\tgloss\nperro\tdog\nchat\tcat');
    const add = all(document.body, 'select').find((s) => s.textContent.includes('Add a field…'));
    await view.step(() => setValue(add, 'source'));
    await view.step(() =>
      setValue(document.querySelector('input[aria-label="Source on every row"]'), 'Word list'),
    );
    await view.step(() => button('Next: review').click());
    await view.step(async () => {
      button('Add 2').click();
      await settle(5);
    });
    expect(ingest).toHaveBeenCalledTimes(1);
    const sent = ingest.mock.calls[0][0].project.vocabs[0].items;
    expect(sent.map((c) => c.metadata.source)).toEqual(['Word list', 'Word list']);
    // Each under a minted id (R2-RULES-5).
    expect(mintedSpecs(sent, 'imports.ingest')).toHaveLength(2);
  });

  it('stores an example column and its translation on new and existing entries', async () => {
    const reference = { document: 'd', token: 't' };
    const existingItems = [
      { id: 'c', form: 'chat', metadata: { gloss: 'cat', homograph: 2, examples: [reference] } },
      { id: 'l', form: 'loup', metadata: { gloss: 'wolf', examples: [{ text: 'un loup' }] } },
    ];
    stored = existingItems;
    const ingest = vi.fn(async () => ({}));
    const { view } = await open({ ingest, existingItems });
    mounted = view;
    await paste(
      view,
      [
        'form\tgloss\tsentence\tin English',
        'perro\tdog\tun perro\ta dog',
        'chat\tcat\tle chat\t',
        'loup\twolf\tun loup\ta wolf',
        'oso\tbear\t\ta bear',
      ].join('\n'),
    );
    const column = (i) => all(document.body, 'tbody select')[i];
    expect(column(2).value).toBe('__ignore__');
    await view.step(() => setValue(column(2), '__example__'));
    await view.step(() => setValue(column(3), '__example_translation__'));
    // Each is given to one column at most.
    const offered = [...column(1).options].find((o) => o.value === '__example__');
    expect(offered.textContent).toBe('Example');
    expect(offered.disabled).toBe(true);
    await view.step(() => button('Next: review').click());
    // chat agrees with its entry, so only its example makes it a change.
    expect(document.body.textContent).toContain('chat will be expanded (adds an example)');
    expect(document.body.textContent).toContain('le chat');
    expect(document.body.textContent).toContain('‘a dog’');
    await view.step(async () => {
      button('Add 2 · update 1').click();
      await settle(5);
    });
    const [vocab] = ingest.mock.calls[0][0].project.vocabs;
    expect(vocab.items.map((c) => [c.form, c.metadata])).toEqual([
      ['perro', { gloss: 'dog', examples: [{ text: 'un perro', translation: 'a dog' }] }],
      ['oso', { gloss: 'bear' }],
    ]);
    // The list whole, and no other key of the entry.
    expect(vocab.setItemMetadata).toEqual([
      { id: 'c', metadata: { examples: [reference, { text: 'le chat' }] } },
    ]);
  });

  it('pages through a long review', async () => {
    const { view } = await open();
    mounted = view;
    const lines = Array.from({ length: 120 }, (_, i) => `w${i}\tg${i}`);
    await paste(view, ['form\tgloss', ...lines].join('\n'));
    await view.step(() => button('Next: review').click());
    expect(document.body.textContent).toContain('Rows 1–50 of 120');
    await view.step(() =>
      all(document.body, 'button')
        .find((b) => b.textContent.includes('Next') && !b.textContent.includes(':'))
        .click(),
    );
    expect(document.body.textContent).toContain('Rows 51–100 of 120');
    expect(document.body.textContent).toContain('Page 2 of 3');
  });

  it('keeps everything after a failed import and goes back to the review', async () => {
    const ingest = vi.fn(async () => {
      throw new Error('The server went away.');
    });
    const { view } = await open({ ingest });
    mounted = view;
    await paste(view, 'form\tgloss\nperro\tdog');
    await view.step(() => button('Next: review').click());
    await view.step(async () => {
      button('Add 1').click();
      await settle(5);
    });
    expect(document.body.textContent).toContain('The server went away.');
    await view.step(() => button('Back to review').click());
    expect(button('Add 1')).toBeTruthy();
  });

  it('shows the review again when core refuses the import for a vocabulary changed since', async () => {
    const ingest = vi.fn(async () => {
      throw Object.assign(new Error('This vocabulary was changed by someone else.'), {
        status: 409,
      });
    });
    const { view } = await open({ ingest });
    mounted = view;
    await paste(view, 'form\tgloss\nperro\tdog');
    await view.step(() => button('Next: review').click());
    await view.step(async () => {
      button('Add 1').click();
      await settle(5);
    });
    expect(document.body.textContent).toContain(
      'The vocabulary changed since this review. Check the changes again.',
    );
    expect(button('Add 1')).toBeTruthy();
  });

  it('refuses a table too large for one request, before anything is sent', async () => {
    const ingest = vi.fn(async () => ({}));
    const { view } = await open({ ingest, limits: { importBodyBytes: 1000 } });
    mounted = view;
    const lines = Array.from({ length: 40 }, (_, i) => `w${i}\tg${i}`);
    await paste(view, ['form\tgloss', ...lines].join('\n'));
    await view.step(() => button('Next: review').click());
    await view.step(async () => {
      button('Add 40').click();
      await settle(5);
    });
    expect(ingest).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(
      'This table is too large to add at once. Split it into smaller tables and add each.',
    );
    expect(document.body.textContent).toContain('Nothing was added or changed.');
  });

  it('refuses when a field the table fills is no longer declared, and sends nothing', async () => {
    const ingest = vi.fn(async () => ({}));
    const { view } = await open({ ingest, fields: [...FIELDS, { name: 'note', type: 'text' }] });
    mounted = view;
    await paste(view, 'form\tnote\nperro\tx');
    await view.step(() => button('Next: review').click());
    await view.step(async () => {
      button('Add 1').click();
      await settle(5);
    });
    expect(ingest).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(
      "This vocabulary's fields changed since this page read them",
    );
  });

  const startBox = () => document.querySelector('input[type="number"]');
  const typeStart = async (view, value) => {
    await view.step(() => setValue(startBox(), value));
    await view.step(() => startBox().dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
  };
  const columnTargets = () => all(document.body, 'tbody select').map((s) => s.value);
  const escapeOn = (el) =>
    el.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );

  it('keeps the wizard open on Escape in a text field, and puts the start row back', async () => {
    const onOpenChange = vi.fn();
    const { view } = await open({ onOpenChange });
    mounted = view;
    await paste(view, 'title\nform\tgloss\nperro\tdog\nchat\tcat');
    expect(startBox().value).toBe('2');
    startBox().focus();
    await view.step(() => setValue(startBox(), '3'));
    await view.step(() => escapeOn(startBox()));
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(startBox().value).toBe('2');
    expect(document.body.textContent).toContain('1 row above it is left out');

    const add = all(document.body, 'select').find((s) => s.textContent.includes('Add a field…'));
    await view.step(() => setValue(add, 'source'));
    const constant = document.querySelector('input[aria-label="Source on every row"]');
    constant.focus();
    await view.step(() => escapeOn(constant));
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(constant);

    // Anywhere else Escape closes the dialog, as before.
    await view.step(() => escapeOn(button('Back')));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('numbers the start row as the spreadsheet does, blank lines included', async () => {
    const { view } = await open();
    mounted = view;
    await paste(view, 'Kalamang wordlist\n\n\nForm\tGloss\n\nka\tI\nnu\tmother\nta\twater');
    expect(startBox().value).toBe('4');
    await typeStart(view, '1');
    expect(startBox().value).toBe('1');
    // A blank line starts the table at the next row with something in it.
    await typeStart(view, '3');
    expect(startBox().value).toBe('4');
    expect(columnTargets()).toEqual(['__form__', 'gloss']);
    await view.step(() => button('Next: review').click());
    const lines = all(document.body, 'span.w-8.tabular-nums').map((s) => s.textContent.trim());
    expect(lines).toEqual(['6', '7', '8']);
  });

  it('says when the start row is past the last row and keeps the old one', async () => {
    const { view } = await open();
    mounted = view;
    await paste(view, 'Form\tGloss\nka\tI\n\nnu\tmother');
    await typeStart(view, '99');
    expect(document.body.textContent).toContain('The last row is row 4.');
    expect(startBox().value).toBe('1');
    await typeStart(view, '2e1');
    expect(startBox().value).toBe('1');
  });

  it('reads a start row the user picks as the header, and the checkbox reads the columns again', async () => {
    const { view } = await open({
      fields: [...FIELDS, { name: 'pos', type: 'text' }],
    });
    mounted = view;
    await paste(view, 'Lamkang word list 2024\nLamkang\tEnglish\tPart of speech\nka\tI\tpron');
    expect(startBox().value).toBe('1');
    await typeStart(view, '2');
    expect(columnTargets()).toEqual(['__ignore__', 'gloss', 'pos']);
    expect(document.body.textContent).toContain('Part of speech');

    const box = () => document.querySelector('input[type="checkbox"]');
    await view.step(() => box().click());
    expect(box().checked).toBe(false);
    expect(columnTargets()).toEqual(['__form__', 'gloss', 'source']);
    await view.step(() => box().click());
    expect(box().checked).toBe(true);
    expect(columnTargets()).toEqual(['__ignore__', 'gloss', 'pos']);
  });

  it('leaves out a line of machine keys under the header', async () => {
    const { view } = await open();
    mounted = view;
    await paste(view, 'Lexeme\tEnglish Gloss\nlexeme\ten_gloss\nkaa\thouse');
    expect(document.body.textContent).toContain('The row under it names them too');
    await view.step(() => button('Next: review').click());
    expect(button('Add 1')).toBeTruthy();
  });

  it('imports the row under the header when the user unticks it', async () => {
    const { view } = await open();
    mounted = view;
    await paste(view, 'Form\tGloss\tPOS\nword\tmeaning\tn\nnu\tmother\tn');
    const subBox = () => all(document.body, 'input[type="checkbox"]')[1];
    expect(subBox().checked).toBe(true);
    await view.step(() => subBox().click());
    expect(subBox().checked).toBe(false);
    await view.step(() => button('Next: review').click());
    expect(button('Add 2')).toBeTruthy();
  });

  it('asks for CSV or TSV when a spreadsheet file is dropped', async () => {
    const { notifyError } = await import('@/utils/feedback');
    const { view } = await open();
    mounted = view;
    // The innermost element saying so is the drop zone itself.
    const zone = all(document.body, 'div')
      .filter((d) => d.textContent.startsWith('Drop a .tsv or .csv file here'))
      .at(-1);
    const drop = new Event('drop', { bubbles: true, cancelable: true });
    drop.dataTransfer = { files: [new File(['PK'], 'words.xlsx')] };
    await view.step(() => zone.dispatchEvent(drop));
    expect(notifyError).toHaveBeenCalledWith(
      'words.xlsx is a spreadsheet file. Save it as CSV or TSV and import it again.',
      'Failed to read the file',
    );
  });

  const answers = () => all(document.body, 'select').filter((x) => x.closest('.w-40'));
  const pick = (view, el, value) =>
    view.step(() => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, value);
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });

  // lexicon-r2#1
  it('shows the answer a row gets when its headword has senses, and Skip can be picked', async () => {
    const { view } = await open({
      existingItems: [
        { id: 'h', form: 'kai', metadata: {} },
        { id: 's1', form: 'kai', metadata: { gloss: 'eat', parent: 'h' } },
        { id: 's2', form: 'kai', metadata: { gloss: 'food', parent: 'h' } },
      ],
    });
    mounted = view;
    await paste(view, 'form\tsource\nkai\tN');
    await view.step(() => button('Next: review').click());
    const shown = () => answers()[0].selectedOptions[0].textContent;
    expect(document.body.textContent).toContain('will be expanded');
    expect(shown()).toBe('Expand');
    // Every row, so the skipped one stays in the list.
    const filter = all(document.body, 'select').find((x) => x.textContent.includes('Every row'));
    await pick(view, filter, 'all');
    await pick(view, answers()[0], 'skip');
    expect(shown()).toBe('Skip');
    expect(button('Reset 1 choice')).toBeTruthy();
  });

  // The same box after "Set all", on a row that disagrees with two entries.
  it('shows Replace existing on a row that Set all gave it', async () => {
    const { view } = await open({
      existingItems: [
        { id: 'a', form: 'kat', metadata: { gloss: 'cat' } },
        { id: 'b', form: 'kat', metadata: { gloss: 'whip' } },
        { id: 'c', form: 'run', metadata: { gloss: 'run' } },
      ],
    });
    mounted = view;
    await paste(view, 'form\tgloss\nkat\tfeline\nrun\tjog');
    await view.step(() => button('Next: review').click());
    const all2 = all(document.body, 'select').find((x) => x.textContent.includes('Set all'));
    await pick(view, all2, 'overwrite');
    expect(answers().map((x) => x.selectedOptions[0].textContent)).toEqual([
      'Replace existing',
      'Replace existing',
    ]);
  });

  // lexicon-r1#1
  it("does not carry one text's answers to the rows of the next", async () => {
    const { view } = await open({
      existingItems: [
        { id: 'k', form: 'kat', metadata: { gloss: 'cat' } },
        { id: 'r', form: 'run', metadata: { gloss: 'run.fast' } },
      ],
    });
    mounted = view;
    await paste(view, 'form\tgloss\nkat\tfeline');
    await view.step(() => button('Next: review').click());
    await pick(view, answers()[0], 'overwrite');
    expect(button('Reset 1 choice')).toBeTruthy();
    // Kept while the text is the same.
    await view.step(() => button('Back').click());
    await view.step(() => button('Next: review').click());
    expect(answers()[0].value).toBe('overwrite');
    await view.step(() => button('Back').click());
    await view.step(() => button('Back').click());
    await paste(view, 'form\tgloss\nrun\tWRONG\nkat\tfeline');
    await view.step(() => button('Next: review').click());
    expect(answers().map((x) => x.value)).toEqual(['skip', 'skip']);
  });

  // lexicon-r2#6
  it('can be given the same file again after refusing it', async () => {
    const { view } = await open();
    mounted = view;
    const input = document.querySelector('input[type="file"]');
    let value = 'C:\\fakepath\\list.xlsx';
    Object.defineProperty(input, 'files', { value: [new File(['PK'], 'list.xlsx')] });
    Object.defineProperty(input, 'value', {
      get: () => value,
      set: (v) => {
        value = v;
      },
    });
    await view.step(() => input.dispatchEvent(new Event('change', { bubbles: true })));
    expect(value).toBe('');
  });

  // lexicon-r2#7
  it('closes on its X once the import has stopped, and not while it runs', async () => {
    let refuse;
    const onOpenChange = vi.fn();
    const ingest = () => new Promise((_, reject) => (refuse = reject));
    const { view } = await open({ ingest, onOpenChange });
    mounted = view;
    await paste(view, 'form\tgloss\nperro\tdog');
    await view.step(() => button('Next: review').click());
    await view.step(async () => {
      button('Add 1').click();
      await settle(5);
    });
    await view.step(() => button('Close import').click());
    expect(onOpenChange).not.toHaveBeenCalled();
    await view.step(async () => {
      refuse(new Error('The server went away.'));
      await settle(5);
    });
    await view.step(() => button('Close import').click());
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
