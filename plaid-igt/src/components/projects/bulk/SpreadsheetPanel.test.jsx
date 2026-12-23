import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { buildRawDoc, makeIgtDoc } from '@/domain/test-helpers.js';
import { hitsHeader, hitsRows, toSpreadsheetCsv } from '../search/hitsCsv.js';
import { notifyError, notifySuccess } from '@/utils/feedback';

// Update from a spreadsheet: choose the file, map a column, preview what it
// would write with the skipped rows by reason, then apply.

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));
vi.mock('@/utils/feedback', () => ({
  notifySuccess: vi.fn(),
  notifyWarning: vi.fn(),
  notifyError: vi.fn(),
  humanizeError: (e) => String(e),
}));
vi.mock('@ui/components/ui/select', () => ({
  Select: ({ value, onValueChange, children }) => (
    <select value={value} onChange={(e) => onValueChange(e.target.value)}>
      {children}
    </select>
  ),
  SelectContent: ({ children }) => children,
  SelectItem: ({ value, children }) => <option value={value}>{children}</option>,
  SelectTrigger: () => null,
  SelectValue: () => null,
}));
const applied = vi.hoisted(() => ({ calls: [], stopAt: null }));
vi.mock('./bulkRunner.js', async (orig) => ({
  ...(await orig()),
  applySheet: async (client, plan, opts) => {
    applied.calls.push({ plan, opts });
    if (applied.stopAt) {
      plan.rows[0].applied = true;
      const failed = { docName: 'Doc', error: new Error('HTTP 500') };
      return { changed: 1, created: 1, docsChanged: 1, skipped: 0, failed };
    }
    return { changed: plan.rows.length, created: 1, docsChanged: 1, skipped: 0 };
  },
}));
const { SpreadsheetPanel } = await import('./SpreadsheetPanel.jsx');

// A document id as core mints them.
const DOC = '0193a000-0000-7000-8000-0000000000d1';
const rawDoc = () => {
  const raw = buildRawDoc({
    body: 'the cat sat',
    words: [
      { id: 'w-1', begin: 0, end: 3 },
      { id: 'w-2', begin: 4, end: 7 },
      { id: 'w-3', begin: 8, end: 11 },
    ],
    wordFields: ['POS', 'Coding'],
  });
  raw.id = DOC;
  raw.version = 2;
  raw.textLayers[0].tokenLayers[1].spanLayers[0].spans = [
    { id: 'p-1', tokens: ['w-1'], value: 'DET' },
  ];
  return raw;
};
const PROJECT = {
  id: 'proj-1',
  vocabs: [],
  config: { plaid: {} },
  textLayers: rawDoc().textLayers,
};

// The downloaded file, Coding filled in on two words and the third word's id
// made unknown.
const fileText = () => {
  const doc = makeIgtDoc({ raw: rawDoc() });
  const header = hitsHeader(doc.layerInfo, 'word', false);
  const rows = hitsRows(doc, { kind: 'token' }, new Set(['w-1', 'w-2', 'w-3']), {
    layerInfo: doc.layerInfo,
    translation: false,
    linkOf: () => '',
  });
  rows[0][header.indexOf('Coding')] = 'TP';
  rows[1][header.indexOf('Coding')] = 'FP';
  rows[2][header.indexOf('Plaid ID')] = 'gone';
  rows[2][header.indexOf('Coding')] = 'TP';
  return toSpreadsheetCsv(header, rows);
};

const client = { documents: { get: async () => rawDoc() } };
const mount = async () => {
  const doc = makeIgtDoc({ raw: rawDoc() });
  return renderComponent(
    <MemoryRouter>
      <SpreadsheetPanel
        project={PROJECT}
        projectId="proj-1"
        client={client}
        layerInfo={doc.layerInfo}
      />
    </MemoryRouter>,
  );
};
const wait = () => new Promise((r) => setTimeout(r, 0));
const choose = async (view, name, text) => {
  const input = view.container.querySelector('input[type="file"]');
  const file = new File([text], name, { type: 'text/csv' });
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  await view.step(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await wait();
    await wait();
  });
};
const buttonNamed = (view, re) =>
  [...view.container.querySelectorAll('button')].find((b) => re.test(b.textContent));
const mapRow = (view, header) =>
  [...view.container.querySelectorAll('tbody tr')].find(
    (tr) => tr.querySelector('td').textContent === header,
  );
const pickField = async (view, header, label) => {
  const select = mapRow(view, header).querySelector('select');
  const option = [...select.options].find((o) => o.textContent === label);
  await view.step(() => {
    select.value = option.value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
};

beforeEach(() => {
  vi.clearAllMocks();
  applied.calls = [];
  applied.stopAt = null;
});

describe('SpreadsheetPanel', () => {
  it('lists the columns to map with their first values, every one left out', async () => {
    const view = await mount();
    await choose(view, 'hits.csv', fileText());
    expect(view.container.textContent).toContain('hits.csv · 3 rows · comma-separated');
    const rows = [...view.container.querySelectorAll('tbody tr')].map((tr) =>
      [...tr.querySelectorAll('td')].slice(0, 2).map((td) => td.textContent),
    );
    expect(rows).toEqual([
      ['POS', 'DET'],
      ['Coding', 'TP · FP · TP'],
    ]);
    const selects = [...view.container.querySelectorAll('tbody select')];
    expect(selects.map((s) => s.options[s.selectedIndex].textContent)).toEqual([
      'Leave out',
      'Leave out',
    ]);
    expect(buttonNamed(view, /^Preview$/).disabled).toBe(true);
    await view.unmount();
  });

  it('refuses a file with no Plaid ID column, and a spreadsheet file', async () => {
    const view = await mount();
    await choose(view, 'notes.csv', 'Word,Coding\ncat,TP\n');
    expect(view.container.textContent).toContain('No Plaid ID column.');
    await choose(view, 'hits.xlsx', 'x');
    expect(notifyError.mock.calls[0][0]).toBe(
      'hits.xlsx is a spreadsheet file. Save it as CSV or TSV and import it again.',
    );
    await view.unmount();
  });

  it('refuses two columns written to one field', async () => {
    const view = await mount();
    await choose(view, 'hits.csv', fileText());
    await pickField(view, 'POS', 'Coding (word)');
    await pickField(view, 'Coding', 'Coding (word)');
    expect(view.container.textContent).toContain('Two columns write to Coding (word).');
    expect(buttonNamed(view, /^Preview$/).disabled).toBe(true);
    await view.unmount();
  });

  it('previews the changes and the skipped rows, then applies them as one change', async () => {
    const view = await mount();
    await choose(view, 'hits.csv', fileText());
    await pickField(view, 'Coding', 'Coding (word)');
    await view.step(async () => {
      buttonNamed(view, /^Preview$/).click();
      await wait();
      await wait();
    });
    // Focus moves to what the preview found.
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Preview');
    const text = view.container.textContent;
    expect(text).toContain('1 skipped');
    expect(text).toContain('Not found: 1');
    expect(text).toContain('Lines 4');
    expect(text).toContain('Test Doc');
    const apply = buttonNamed(view, /^Apply 2 changes$/);
    expect(apply).toBeTruthy();
    await view.step(() => apply.click());
    const confirm = [...document.querySelectorAll('[role="alertdialog"] button')].find(
      (b) => b.textContent === 'Apply',
    );
    expect(document.body.textContent).toContain('2 values will be written in 1 document.');
    await view.step(async () => {
      confirm.click();
      await wait();
    });
    expect(applied.calls).toHaveLength(1);
    const [{ plan, opts }] = applied.calls;
    expect(plan.rows.map((r) => [r.tokenId, r.new])).toEqual([
      ['w-1', 'TP'],
      ['w-2', 'FP'],
    ]);
    expect(plan.versions).toEqual({ [DOC]: 2 });
    expect(opts.label).toBe('Update Coding from hits.csv (2 values)');
    expect(notifySuccess.mock.calls[0][0]).toBe('2 values written in 1 document.');
    await view.unmount();
  });

  it('after an apply that stopped partway, counts and ticks only what is left', async () => {
    applied.stopAt = 1;
    const view = await mount();
    await choose(view, 'hits.csv', fileText());
    await pickField(view, 'Coding', 'Coding (word)');
    const press = (name, last = false) =>
      view.step(async () => {
        if (last)
          [...document.querySelectorAll('button')]
            .filter((b) => name.test(b.textContent))
            .at(-1)
            .click();
        else buttonNamed(view, name).click();
        await wait();
        await wait();
      });
    await press(/^Preview$/);
    expect(view.container.textContent).toContain('2 matches in 1 document, 2 selected');
    await press(/^Apply 2 changes$/);
    await press(/^Apply$/, true);
    expect(view.container.textContent).toContain('2 matches in 1 document, 1 selected');
    expect(view.container.textContent).toContain('Apply 1 change');
    // The document's tick, the change written, and the one left.
    const ticks = [...view.container.querySelectorAll('input[type="checkbox"]')];
    expect(ticks.slice(-2).map((c) => [c.checked, c.disabled])).toEqual([
      [false, true],
      [true, false],
    ]);
    await view.unmount();
  });

  it('counts the blank cells of a mapped column, which change nothing', async () => {
    const view = await mount();
    await choose(view, 'hits.csv', fileText());
    await pickField(view, 'POS', 'POS (word)');
    await view.step(async () => {
      buttonNamed(view, /^Preview$/).click();
      await wait();
      await wait();
    });
    // The unknown row writes nothing here, so it is not listed as skipped.
    expect(view.container.textContent).toContain('2 blank cells, no change');
    expect(view.container.textContent).not.toContain('skipped');
    expect(view.container.textContent).toContain('No changes.');
    await view.unmount();
  });
});
