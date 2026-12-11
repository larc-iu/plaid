import { describe, it, expect, vi, afterEach } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';

// The two ELAN import screens with a batch whose files differ: the sentence
// tier named two ways, and a tier that is words in one file and a field in
// another. Neither screen refuses: each shows the mapping table with a row
// for each, says on each what the tier is in the other files, and offers the
// import. A file the mapping leaves with no sentences is named.

const auth = vi.hoisted(() => ({
  client: {
    server: { limits: async () => null },
    projects: { get: async () => ({ id: 'p1', name: 'Corpus' }) },
  },
  user: { id: 'u', isAdmin: true },
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('@/hooks/useClientApart', () => ({ useClientApart: (c) => c }));
vi.mock('@/utils/feedback', () => ({
  notifyError: vi.fn(),
  notifySuccess: vi.fn(),
  notifyWarning: vi.fn(),
  notifyInfo: vi.fn(),
  humanizeError: (e) => String(e?.message ?? e),
}));
// What the existing project has: a translation field and a gloss field.
vi.mock('./useMaintainersOnly.js', () => ({ useMaintainersOnly: () => true }));
vi.mock('../../import/stamps', async (real) => ({
  ...(await real()),
  priorImports: async () => ({ find: () => null }),
  rereadPriorImports: () => {},
}));
vi.mock('../../domain/fieldInventory', () => ({
  existingFields: () => ({
    Sentence: [{ id: 'f1', name: 'Translation' }],
    Word: [{ id: 'f2', name: 'Gloss' }],
    Morpheme: [],
  }),
}));
vi.mock('../../export/exportLayers', () => ({ discoverExportLayers: () => ({ fieldLangs: {} }) }));
vi.mock('@/domain/igtConfig', async (real) => ({ ...(await real()), readImportState: () => null }));
vi.mock('@/utils/tokenizationUtils', async (real) => ({
  ...(await real()),
  getIgnoredTokensConfig: () => undefined,
}));

const { ImportElanProject } = await import('./ImportElanProject.jsx');
const { ImportElanDocuments } = await import('./ImportElanDocuments.jsx');

const eaf = (sentences, { w = null } = {}) => {
  const ann = (id, s1, s2, v) =>
    `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="${s1}" TIME_SLOT_REF2="${s2}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
  const ref = (id, of, v, prev) =>
    `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${of}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
  // `w` divides the sentence into words, or translates it.
  const wTier =
    w === 'words'
      ? `<TIER TIER_ID="w" LINGUISTIC_TYPE_REF="words" PARENT_REF="${sentences}">${ref('w1', 'a1', 'hola')}${ref('w2', 'a1', 'amigos', 'w1')}</TIER>`
      : w === 'field'
        ? `<TIER TIER_ID="w" LINGUISTIC_TYPE_REF="free" PARENT_REF="${sentences}">${ref('w1', 'a1', 'hello friends')}</TIER>`
        : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/></TIME_ORDER>
<TIER TIER_ID="${sentences}" LINGUISTIC_TYPE_REF="utt">${ann('a1', 't1', 't2', 'hola amigos')}</TIER>
${wTier}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="words" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="free" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`;
};

// Two files whose sentences are "Phrase", one whose are "utterance", and `w`
// the words of one file and a translation in another.
const BATCH = () => [
  new File([eaf('Phrase', { w: 'words' })], 'a.eaf'),
  new File([eaf('Phrase', { w: 'field' })], 'b.eaf'),
  new File([eaf('utterance')], 'c.eaf'),
];

// Two top tiers, ID and Pause, Pause filled or left blank: one tree shape,
// so a batch suggests Pause, the tier of more annotations, as the sentences
// of every file.
const pauses = (values) => {
  const slots = values
    .map(
      (_, i) =>
        `<TIME_SLOT TIME_SLOT_ID="t${i}a" TIME_VALUE="${i * 1000}"/><TIME_SLOT TIME_SLOT_ID="t${i}b" TIME_VALUE="${i * 1000 + 900}"/>`,
    )
    .join('');
  const tier = (id, vs) =>
    `<TIER TIER_ID="${id}" LINGUISTIC_TYPE_REF="utt">${vs
      .map(
        (v, i) =>
          `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}${i}" TIME_SLOT_REF1="t${i}a" TIME_SLOT_REF2="t${i}b"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`,
      )
      .join('')}</TIER>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${slots}</TIME_ORDER>
${tier('ID', ['1', '2'])}
${tier('Pause', values)}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
</ANNOTATION_DOCUMENT>`;
};
const PAUSES = () => [
  new File([pauses(['uh', 'um', 'hm'])], 'x.eaf'),
  new File([pauses(['ah', 'oh', 'eh'])], 'y.eaf'),
  new File([pauses(['', '', ''])], 'z.eaf'),
];

// REV2-TIERGATE S1: top tiers of one type, each with its own values. Three
// files with Pause filled, where Pause is the sentences, and two with ID
// filled and a third tier, where ID is.
const topTiers = (tiers) => {
  let slots = '';
  let n = 0;
  const body = tiers
    .map(([id, values]) => {
      const anns = values
        .map((v, i) => {
          const a = `t${n++}`;
          const b = `t${n++}`;
          slots += `<TIME_SLOT TIME_SLOT_ID="${a}" TIME_VALUE="${i * 1000}"/><TIME_SLOT TIME_SLOT_ID="${b}" TIME_VALUE="${i * 1000 + 900}"/>`;
          return `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}${i}" TIME_SLOT_REF1="${a}" TIME_SLOT_REF2="${b}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
        })
        .join('');
      return `<TIER TIER_ID="${id}" LINGUISTIC_TYPE_REF="utt">${anns}</TIER>`;
    })
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${slots}</TIME_ORDER>
${body}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
</ANNOTATION_DOCUMENT>`;
};
const paused = (name) =>
  new File(
    [
      topTiers([
        ['ID', ['1', '2']],
        ['Pause', ['uh', 'um', 'hm']],
      ]),
    ],
    name,
  );
const noted = (name) =>
  new File(
    [
      topTiers([
        ['ID', ['uno dos', 'tres cuatro']],
        ['Pause', ['uh']],
        ['Extra', ['x']],
      ]),
    ],
    name,
  );
const FIVE = () => [
  paused('p1.eaf'),
  paused('p2.eaf'),
  paused('p3.eaf'),
  noted('n1.eaf'),
  noted('n2.eaf'),
];

let view;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** Choose `files` through the screen's own file input, and wait for the review. */
const choose = async (files) => {
  const input = view.container.querySelector('input[type="file"]');
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  await view.step(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
    for (let i = 0; i < 50 && !view.container.textContent.includes('Tiers'); i += 1) {
      await settle();
    }
  });
};

const text = () => view.container.textContent;
const importButton = () =>
  [...view.container.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Import');

const rolesShown = () =>
  [...view.container.querySelectorAll('button[role="combobox"]')].map((b) => b.textContent.trim());

const removeEaf = async (name) => {
  const button = [...view.container.querySelectorAll('button')].find(
    (b) => b.getAttribute('aria-label') === `Remove ${name}`,
  );
  await view.step(async () => {
    button.click();
    await settle();
  });
};

/** Pick the five files, remove two Pause files, and compare with a fresh pick of the three left. */
const expectNoRoleMoves = async (render) => {
  view = await render();
  await choose(FIVE());
  await removeEaf('p1.eaf');
  await removeEaf('p2.eaf');
  const after = rolesShown();
  const shown = text();
  await view.unmount();
  view = await render();
  await choose(FIVE().slice(2));
  expect(after).toEqual(rolesShown());
  // The noted files' ID is their sentences, two each, and p3's Pause three.
  expect(shown).toContain('3 documents · 7 sentences');
  expect(text()).toContain('3 documents · 7 sentences');
};

const expectTheTable = () => {
  expect(text()).not.toContain('disagree');
  // A row for each name of the sentences, each pointing at the other.
  expect(text()).toContain('In 1 other file, “utterance” is mapped to Sentences.');
  expect(text()).toContain('In 2 other files, “Phrase” is mapped to Sentences.');
  // A row for each thing `w` is.
  expect(text()).toContain('In 1 other file, “w” is mapped to Sentence field.');
  expect(text()).toContain('In 1 other file, “w” is mapped to Words.');
  expect(importButton().disabled).toBe(false);
};

describe('ImportElanProject with files that differ', () => {
  it('shows a row for each difference and offers the import', async () => {
    view = await renderComponent(
      <MemoryRouter>
        <ImportElanProject />
      </MemoryRouter>,
    );
    await choose(BATCH());
    expectTheTable();
    expect(text()).toContain('3 files, 4 tiers. Not every file has every tier.');
  });

  it('names the file a mapping leaves without sentences', async () => {
    view = await renderComponent(
      <MemoryRouter>
        <ImportElanProject />
      </MemoryRouter>,
    );
    // A file whose only tier holds blank annotations has no sentences to suggest.
    const blank = eaf('utterance').replace('hola amigos', ' ');
    await choose([...BATCH().slice(0, 2), new File([blank], 'c.eaf')]);
    expect(text()).toContain('1 of 3 files has no tier mapped to Sentences: c.eaf.');
    expect(importButton().disabled).toBe(true);
  });
});

describe('a file that will import with no sentences', () => {
  it('is named before the import on a new project, and does not stop it', async () => {
    view = await renderComponent(
      <MemoryRouter>
        <ImportElanProject />
      </MemoryRouter>,
    );
    await choose(PAUSES());
    expect(text()).toContain('1 of 3 files has no sentences: z.eaf.');
    expect(importButton().disabled).toBe(false);
  });

  it('is named before the import into a project, and does not stop it', async () => {
    view = await renderComponent(
      <MemoryRouter initialEntries={['/projects/p1/import-elan']}>
        <Routes>
          <Route path="/projects/:projectId/import-elan" element={<ImportElanDocuments />} />
        </Routes>
      </MemoryRouter>,
    );
    await view.step(settle);
    await choose(PAUSES());
    expect(text()).toContain('1 of 3 files has no sentences: z.eaf.');
    expect(importButton().disabled).toBe(false);
  });
});

describe('ImportElanDocuments with files that differ', () => {
  it('shows a row for each difference, each with its own field picker', async () => {
    view = await renderComponent(
      <MemoryRouter initialEntries={['/projects/p1/import-elan']}>
        <Routes>
          <Route path="/projects/:projectId/import-elan" element={<ImportElanDocuments />} />
        </Routes>
      </MemoryRouter>,
    );
    await view.step(settle);
    await choose(BATCH());
    expectTheTable();
    // The translation row picks among the project's own fields.
    const pickers = [...view.container.querySelectorAll('button')].filter((b) =>
      /Choose a field|Translation|New field/.test(b.textContent),
    );
    expect(pickers.length).toBeGreaterThan(0);
  });
});

describe('removing files from a batch of two tree shapes (REV2-TIERGATE S1)', () => {
  it('gives every row its own suggestion on a new project', async () => {
    await expectNoRoleMoves(() =>
      renderComponent(
        <MemoryRouter>
          <ImportElanProject />
        </MemoryRouter>,
      ),
    );
  });

  it('gives every row its own suggestion when adding documents', async () => {
    await expectNoRoleMoves(async () => {
      const v = await renderComponent(
        <MemoryRouter initialEntries={['/projects/p1/import-elan']}>
          <Routes>
            <Route path="/projects/:projectId/import-elan" element={<ImportElanDocuments />} />
          </Routes>
        </MemoryRouter>,
      );
      await v.step(settle);
      return v;
    });
  });
});
