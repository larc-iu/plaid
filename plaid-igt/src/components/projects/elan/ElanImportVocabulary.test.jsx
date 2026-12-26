import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { serviceCache } from '@ui/components/assistant/jobs.js';

// The Import card's vocabulary line on made-up files: with two or more of the
// project's own vocabularies a menu of them, on the one the fixed rule picks,
// and the fold that lists the entries the import would make, from the same
// read the counts and the run plan from. Nothing is imported: the plan stops
// the run.

const project = vi.hoisted(() => ({ vocabs: [], documents: [], textLayers: undefined }));
const vocabularies = vi.hoisted(() => ({ byId: {}, reads: [], down: false, held: null }));
const auth = vi.hoisted(() => ({
  client: {
    server: { limits: async () => null },
    projects: {
      get: async () => ({
        id: 'p1',
        name: 'Corpus',
        vocabs: project.vocabs,
        textLayers: project.textLayers,
      }),
      listDocuments: async () => project.documents,
    },
    vocabLayers: {
      get: async (id) => {
        vocabularies.reads.push(id);
        if (vocabularies.held) await vocabularies.held;
        if (vocabularies.down) throw new Error('no connection');
        return vocabularies.byId[id];
      },
    },
    messages: { discoverServices: async () => [] },
  },
  user: { id: 'u', isAdmin: true },
}));
vi.mock('../../../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('@/hooks/useClientApart', () => ({ useClientApart: (c) => c }));
vi.mock('@/utils/feedback', () => ({
  notifyError: vi.fn(),
  notifySuccess: vi.fn(),
  notifyWarning: vi.fn(),
  notifyInfo: vi.fn(),
  humanizeError: (e) => String(e?.message ?? e),
}));
vi.mock('../useMaintainersOnly.js', () => ({ useMaintainersOnly: () => true }));
// What each import was planned with. The plan stops the run there, unless
// `partial.on`: then the run writes its first document, makes the
// vocabulary `partial.made` and fails, with `partial.lost` before the answer
// of its request arrives.
const plans = vi.hoisted(() => []);
const partial = vi.hoisted(() => ({ on: false, made: null, lost: false }));
vi.mock('../../../import/elan/plan', async (real) => ({
  ...(await real()),
  planElanAddition: (build, snapshot, options) => {
    plans.push({ snapshot, options, reads: vocabularies.reads.length });
    if (!partial.on) throw new Error('planned');
    return {
      project: { id: 'p1', vocabs: partial.made ? [{ id: partial.made.id }] : [] },
      documents: [{ id: 'd1' }, { id: 'd2' }],
      sources: ['s1', 's2'],
      warnings: [],
      results: { imported: 0, done: 0 },
    };
  },
}));
vi.mock('../../../import/ingest', async (real) => ({
  ...(await real()),
  splitForIngest: () => null,
  ingestStructure: async (client, structure, { onPart }) => {
    project.documents = [{ id: 'd1', name: 'a' }];
    if (!partial.lost) onPart(0, { documents: project.documents });
    project.vocabs = [partial.made];
    throw new Error('second request failed');
  },
}));
vi.mock('../../../domain/fieldInventory', () => ({
  existingFields: () => ({ Sentence: [], Word: [], Morpheme: [] }),
}));
vi.mock('../../../export/exportLayers', () => ({
  discoverExportLayers: () => ({ fieldLangs: {} }),
}));
vi.mock('@/domain/igtConfig', async (real) => ({ ...(await real()), readImportState: () => null }));
vi.mock('@/utils/readyRecordings', () => ({ readyRecordings: async (files) => files }));
vi.mock('@/hooks/useServerLimits', () => ({ useServerLimits: () => null }));
vi.mock('@/utils/tokenizationUtils', async (real) => ({
  ...(await real()),
  getIgnoredTokensConfig: () => undefined,
}));

const { ImportElanWizard } = await import('../ImportElanWizard.jsx');

// One sentence `utt` of words `wd`, each one morpheme `mb` glossed in `ge`:
// `morphemes` are `[form, gloss]`.
const eaf = (morphemes) => {
  const ref = (id, of, v, prev) =>
    `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${of}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
  const wd = morphemes.map(([f], i) => ref(`w${i}`, 'a1', f, i ? `w${i - 1}` : null)).join('');
  const mb = morphemes.map(([f], i) => ref(`m${i}`, `w${i}`, f)).join('');
  const ge = morphemes.map(([, g], i) => ref(`g${i}`, `m${i}`, g)).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="1800"/></TIME_ORDER>
<TIER TIER_ID="utt" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>${morphemes.map(([f]) => f).join(' ')}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="sub" PARENT_REF="utt">${wd}</TIER>
<TIER TIER_ID="mb" LINGUISTIC_TYPE_REF="sub" PARENT_REF="wd">${mb}</TIER>
<TIER TIER_ID="ge" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="mb">${ge}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`;
};

const WORDS = [
  ['perro', 'dog'],
  ['gato', 'cat'],
  ['casa', 'house'],
];
const vocab = (id, name, items = []) => ({
  id,
  name,
  project: 'p1',
  config: { igt: { fields: { gloss: { inline: true, role: 'gloss' } } } },
  timeModified: `t-${id}`,
  items,
});
// Lexicon has perro "dog" already. Other is empty.
const LEXICON = vocab('v1', 'Lexicon', [
  { id: 'e-dog', form: 'perro', metadata: { gloss: 'dog' } },
]);
const OTHER = vocab('v2', 'Other');
const listed = (v) => ({ ...v, items: undefined });

let view;
beforeEach(() => {
  serviceCache.clear();
  plans.length = 0;
  partial.on = false;
  partial.lost = false;
  partial.made = null;
  vocabularies.down = false;
  project.documents = [];
  project.textLayers = undefined;
  vocabularies.reads = [];
  vocabularies.byId = { v1: LEXICON, v2: OTHER };
  project.vocabs = [listed(LEXICON), listed(OTHER)];
});
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const text = () => view.container.textContent;
const wait = async (ok) => {
  for (let i = 0; i < 60 && !ok(); i += 1) await view.step(settle);
};
const button = (name) =>
  [...view.container.querySelectorAll('button')].find((b) => b.textContent.trim() === name);
const click = (el) =>
  view.step(async () => {
    el.click();
    await settle();
  });
const onSelect = (el, value) =>
  view.step(async () => {
    el.value = value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
  });
const becomes = (tier) =>
  view.container.querySelector(`[data-row-name="${tier}"] select[data-becomes]`);
const importButton = () =>
  [...view.container.querySelectorAll('button')].find((b) =>
    b.textContent.trim().startsWith('Import '),
  );
const menu = () => view.container.querySelector('select[data-vocabulary-target]');
// Each entry of the list as its cells say it: form (number), gloss, uses.
const rows = () =>
  [...view.container.querySelectorAll('[data-preview-entry]')].map((li) =>
    [...li.querySelectorAll(':scope > div > *')].map((cell) => cell.textContent).join(' '),
  );

// The file chosen, Next, the spine and ge set to Glosses.
const open = async (morphemes = WORDS) => {
  view = await renderComponent(
    <MemoryRouter initialEntries={['/projects/p1/import-elan']}>
      <Routes>
        <Route path="/projects/:projectId/import-elan" element={<ImportElanWizard />} />
      </Routes>
    </MemoryRouter>,
  );
  await view.step(settle);
  const input = view.container.querySelector('input[type="file"]');
  const files = [new File([eaf(morphemes)], 'a.eaf')];
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  await view.step(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
    for (let i = 0; i < 50 && !text().includes('a.eaf'); i += 1) await settle();
  });
  await click(button('Next'));
  await wait(() => !!becomes('utt'));
  for (const [tier, value] of Object.entries({
    utt: 'sentences',
    wd: 'words',
    mb: 'morphemes',
    ge: 'glosses',
  })) {
    if (becomes(tier)?.value !== value) await onSelect(becomes(tier), value);
  }
  if (vocabularies.held) await wait(() => !!importButton());
  else await wait(() => !!importButton() && !importButton().disabled);
};

describe('the vocabulary line of the Import card', () => {
  it('has a menu of the project’s own vocabularies, on the rule’s pick, that the counts, the list and the run follow', async () => {
    await open();
    expect(menu()).not.toBeNull();
    expect([...menu().options].map((o) => o.textContent)).toEqual(['Lexicon', 'Other']);
    expect(menu().value).toBe('v1');
    const box = view.container.querySelector('input[type="checkbox"][aria-label]');
    expect(box.getAttribute('aria-label')).toBe('Add to “Lexicon”');
    expect(text()).toContain('2 new entries, 1 morpheme linked to an existing entry');
    // Folded until opened.
    expect(rows()).toEqual([]);
    await click(button('Entries'));
    expect(rows()).toEqual(['casa house 1', 'gato cat 1', 'perro dog 1']);
    expect(text()).toContain('Existing entries');

    await onSelect(menu(), 'v2');
    await wait(() => text().includes('3 new entries, 0 morphemes'));
    expect(vocabularies.reads).toContain('v2');
    expect(box.getAttribute('aria-label')).toBe('Add to “Other”');
    expect(rows()).toEqual(['casa house 1', 'gato cat 1', 'perro dog 1']);
    expect(text()).not.toContain('Existing entries');

    const readsBefore = vocabularies.reads.length;
    await click(importButton());
    await wait(() => plans.length > 0);
    const [{ snapshot, options, reads }] = plans;
    expect(options.vocabulary.target).toBe('v2');
    // The run plans from the read the counts and the list were made from.
    expect(snapshot.vocabularies).toEqual([OTHER]);
    expect(reads).toBe(readsBefore);
    // The failed run has the card read the vocabulary again, for a retry.
    await wait(() => vocabularies.reads.length > readsBefore);
    expect(vocabularies.reads.at(-1)).toBe('v2');
  });

  it('offers the chosen vocabulary’s field names in a Vocabulary Field’s box (round 19 LOW-5)', async () => {
    const withField = (v, field) => ({
      ...v,
      config: { igt: { fields: { gloss: { inline: true, role: 'gloss' }, [field]: {} } } },
    });
    const lexicon = withField(LEXICON, 'register');
    const other = withField(OTHER, 'pos');
    vocabularies.byId = { v1: lexicon, v2: other };
    project.vocabs = [listed(lexicon), listed(other)];
    await open();
    await onSelect(menu(), 'v2');
    await onSelect(becomes('ge'), 'entry');
    const box = view.container.querySelector(
      '[data-row-name="ge"] input[aria-label^="Field name for"]',
    );
    const offered = () =>
      [...document.getElementById(box.getAttribute('list')).options].map((o) => o.value);
    expect(offered()).toContain('pos');
    expect(offered()).not.toContain('register');
  });

  it('shows the project’s own field where a Vocabulary Field is given the entry field it is tied to', async () => {
    const withPos = {
      ...LEXICON,
      config: { igt: { fields: { gloss: { inline: true, role: 'gloss' }, pos: { role: 'pos' } } } },
    };
    vocabularies.byId = { v1: withPos };
    project.vocabs = [listed(withPos)];
    project.textLayers = [
      {
        id: 't',
        name: 'Text',
        config: { plaid: { role: 'baseline' } },
        tokenLayers: [
          {
            id: 'm',
            name: 'Morphemes',
            config: { plaid: { role: 'morpheme' } },
            spanLayers: [
              { id: 's', name: 'POS', config: { igt: { scope: 'Morpheme', lexiconField: 'pos' } } },
            ],
          },
        ],
      },
    ];
    await open();
    await onSelect(becomes('ge'), 'entry');
    const box = view.container.querySelector(
      '[data-row-name="ge"] input[aria-label^="Field name for"]',
    );
    expect(box.value).toBe('ge');
    const type = async (typed) => {
      await view.step(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, typed);
        box.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await view.step(async () => box.dispatchEvent(new Event('focusout', { bubbles: true })));
    };
    await type('pos');
    expect(box.value).toBe('POS');
    // Another name is that name's, also after it.
    await type('class');
    expect(box.value).toBe('class');
  });

  it('shows no menu with one vocabulary of the project’s own, or none', async () => {
    project.vocabs = [listed(LEXICON), { ...listed(OTHER), project: 'elsewhere' }];
    await open();
    expect(menu()).toBeNull();
    expect(text()).toContain('Add to “Lexicon”');
    await view.unmount();
    project.vocabs = [];
    await open();
    expect(menu()).toBeNull();
    expect(text()).toContain('Create vocabulary');
    expect(text()).toContain('3 entries');
  });

  it('lists the first 50 entries and counts the rest', async () => {
    project.vocabs = [];
    await open(Array.from({ length: 62 }, (_, i) => [`w${String(i).padStart(2, '0')}`, `g${i}`]));
    await click(button('Entries'));
    expect(rows()).toHaveLength(50);
    expect(rows()[0]).toBe('w00 g0 1');
    expect(view.container.querySelector('[data-preview-more]').textContent).toBe('and 12 more');
  });

  it('takes the list away when Create vocabulary is unticked', async () => {
    project.vocabs = [];
    await open();
    expect(button('Entries')).toBeTruthy();
    const box = [...view.container.querySelectorAll('input[type="checkbox"]')].find((b) =>
      b.closest('label')?.textContent.includes('Create vocabulary'),
    );
    await click(box);
    expect(button('Entries')).toBeFalsy();
  });
});

describe('a retry after a run that made the vocabulary', () => {
  it('adds to the vocabulary the failed run made, and skips the document it wrote (H-WRITE-1, H-SHELL-1)', async () => {
    project.vocabs = [];
    const made = vocab('v9', 'Vocabulary', [
      { id: 'e-dog', form: 'perro', metadata: { gloss: 'dog' } },
    ]);
    vocabularies.byId = { v9: made };
    partial.on = true;
    partial.made = listed(made);
    await open();
    expect(text()).toContain('Create vocabulary');
    await click(importButton());
    await wait(() => !!button('Retry import') && !button('Retry import').disabled);
    expect(plans[0].options.vocabulary.target).toBeNull();
    // The card names the vocabulary the run made.
    await wait(() => text().includes('Add to “Vocabulary”'));
    await click(button('Retry import'));
    await wait(() => plans.length > 1);
    expect(plans[1].options.vocabulary.target).toBe('v9');
    expect(plans[1].options.done).toEqual([{ source: 's1', id: 'd1' }]);
  });

  it('counts a document whose answer was lost as written', async () => {
    project.vocabs = [];
    const made = vocab('v9', 'Vocabulary');
    vocabularies.byId = { v9: made };
    partial.on = true;
    partial.lost = true;
    partial.made = listed(made);
    await open();
    await click(importButton());
    await wait(() => text().includes('1 document imported before the error: a.'));
    await wait(() => !!button('Retry import') && !button('Retry import').disabled);
    await click(button('Retry import'));
    await wait(() => plans.length > 1);
    expect(plans[1].options.vocabulary.target).toBe('v9');
    expect(plans[1].options.done).toEqual([{ source: 's1', id: 'd1' }]);
  });

  it('stops where the project got a vocabulary the card did not show, and the next press adds to it', async () => {
    project.vocabs = [];
    await open();
    expect(text()).toContain('Create vocabulary');
    project.vocabs = [listed(LEXICON)];
    await click(importButton());
    await wait(() => text().includes('The project’s vocabularies have changed.'));
    expect(plans).toEqual([]);
    await wait(() => text().includes('Add to “Lexicon”'));
    await wait(() => !!button('Retry import') && !button('Retry import').disabled);
    await click(button('Retry import'));
    await wait(() => plans.length > 0);
    expect(plans[0].options.vocabulary.target).toBe('v1');
  });

  it('says why Import is off while the vocabulary is read, and turns it on once it is', async () => {
    project.vocabs = [listed(LEXICON)];
    let answer;
    vocabularies.held = new Promise((resolve) => {
      answer = resolve;
    });
    try {
      await open();
      await wait(() => text().includes('Import is off until “Lexicon” is read.'));
      expect(text()).toContain('Import is off until “Lexicon” is read.');
      expect(importButton().disabled).toBe(true);
    } finally {
      vocabularies.held = null;
      await view.step(async () => answer());
    }
    await wait(() => !importButton().disabled);
    expect(importButton().disabled).toBe(false);
    expect(text()).not.toContain('Import is off until');
  });

  it('has a Retry that reads a vocabulary it could not read, without starting the import', async () => {
    project.vocabs = [listed(LEXICON)];
    vocabularies.down = true;
    await open();
    expect(text()).toContain('Could not read “Lexicon”. Import reads it again.');
    expect(importButton().disabled).toBe(false);
    vocabularies.down = false;
    await click(button('Retry'));
    await wait(() => !text().includes('Could not read'));
    expect(text()).not.toContain('Could not read');
    expect(importButton().disabled).toBe(false);
    expect(plans).toEqual([]);
  });

  it('reads a vocabulary the card could not read, and imports nothing where it still cannot', async () => {
    project.vocabs = [listed(LEXICON)];
    vocabularies.down = true;
    await open();
    expect(text()).toContain('Could not read “Lexicon”. Import reads it again.');
    await click(importButton());
    await wait(() => text().includes('no connection'));
    expect(plans).toEqual([]);
    vocabularies.down = false;
    await wait(() => !!button('Retry import') && !button('Retry import').disabled);
    await click(button('Retry import'));
    await wait(() => plans.length > 0);
    expect(plans[0].snapshot.vocabularies).toEqual([LEXICON]);
    expect(plans[0].options.vocabulary.target).toBe('v1');
  });
});
