import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { flushSync } from 'react-dom';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { ConfirmProvider } from '@ui/components/shared/ConfirmProvider.jsx';
import { serviceCache } from '@ui/components/assistant/jobs.js';
import { lookAgain } from '@ui/components/assistant/fill.js';

// The ELAN import on made-up files: the files, then one screen with one row
// for each tier name, the file drawn as ELAN shows it, the same stretch as
// Plaid will show it, and the Import card. With a faked assistant: its first
// read sets the rows not chosen and marks them, the chat says what it set,
// a row a person set is kept as they set it, and Stop sets nothing. Nothing
// is imported: the plan stops the run.

// `scripted`: each request waits, kept in `held` with its progress callback,
// for the test to say how far the service is and to answer.
const requests = vi.hoisted(() => ({
  list: [],
  answers: [],
  fail: null,
  hold: false,
  scripted: false,
  held: [],
}));
const services = vi.hoisted(() => ({ list: [] }));
// `project`: what a read of the project waits for, so a run stays running.
const held = vi.hoisted(() => ({ project: null }));
const auth = vi.hoisted(() => ({
  client: {
    server: { limits: async () => null },
    projects: {
      get: async () => {
        await held.project;
        return { id: 'p1', name: 'Corpus' };
      },
      listDocuments: async () => [],
    },
    messages: {
      discoverServices: async () => services.list,
      requestService: (projectId, serviceId, data, timeout, onProgress, signal) => {
        requests.list.push({ data: JSON.parse(data.data), schema: JSON.parse(data.schema) });
        if (requests.scripted) {
          return new Promise((resolve) =>
            requests.held.push({ data: JSON.parse(data.data), onProgress, resolve }),
          );
        }
        if (requests.hold) {
          return new Promise((resolve, reject) =>
            signal.addEventListener('abort', () => reject(new Error('stopped'))),
          );
        }
        if (requests.fail) return Promise.reject(requests.fail);
        const answer = requests.answers.shift();
        const reply = typeof answer === 'function' ? answer(requests.list.at(-1).data) : answer;
        // No answer, as the service says it, with its reason.
        if (reply?.unfilled) {
          return Promise.resolve({
            kind: 'unfilled',
            why: reply.unfilled,
            ...(reply.said ? { said: reply.said } : {}),
          });
        }
        return Promise.resolve({ kind: 'filled', answer: JSON.stringify(reply) });
      },
    },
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
// The options each import was planned with. The plan stops the run there.
const plans = vi.hoisted(() => []);
vi.mock('../../../import/elan/plan', async (real) => ({
  ...(await real()),
  planElanAddition: (build, snapshot, options) => {
    plans.push({ ...options, speakers: build.stats.speakers });
    throw new Error('planned');
  },
}));
vi.mock('../../../domain/fieldInventory', () => ({
  existingFields: () => ({ Sentence: [{ id: 'f1', name: 'Translation' }], Word: [], Morpheme: [] }),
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
const { NUMBERED, numberedEaf } = await import('../../../../../plaid-convert/test/numberedEaf.js');
const { eafXml } = await import('../../../../../plaid-convert/test/elanOutcomes.js');

// Sentences `utt` of three words `wd`, morphemes `mb` with glosses `ge`
// under them, a translation `ft` and an empty tier `nt`. `ft` renames ft,
// `extra` adds a top tier of that name with one value.
const eaf = ({ ft = 'ft', extra = null } = {}) => {
  const ref = (id, of, v, prev) =>
    `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${of}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="1800"/></TIME_ORDER>
<TIER TIER_ID="utt" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>hola mis amigos</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="sub" PARENT_REF="utt">${ref('w1', 'a1', 'hola')}${ref('w2', 'a1', 'mis', 'w1')}${ref('w3', 'a1', 'amigos', 'w2')}</TIER>
<TIER TIER_ID="mb" LINGUISTIC_TYPE_REF="sub" PARENT_REF="wd">${ref('m1', 'w1', 'hola')}${ref('m2', 'w2', 'mi')}${ref('m3', 'w2', '-s', 'm2')}${ref('m4', 'w3', 'amigo')}${ref('m5', 'w3', '-s', 'm4')}</TIER>
<TIER TIER_ID="ge" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="mb">${ref('g1', 'm1', 'hello')}${ref('g2', 'm2', 'my')}${ref('g3', 'm3', 'PL')}${ref('g4', 'm4', 'friend')}${ref('g5', 'm5', 'PL')}</TIER>
<TIER TIER_ID="${ft}" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="utt">${ref('f1', 'a1', 'hello my friends')}</TIER>
<TIER TIER_ID="nt" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="utt"></TIER>
${extra ? `<TIER TIER_ID="${extra}" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="x1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>a note</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>` : ''}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`;
};

const ASSISTANT = {
  serviceId: 'igt:assist:one',
  serviceName: 'Helper',
  online: true,
  extras: { tasks: ['assist'], app: 'igt', record: 4, fill: 1 },
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const idOf = (data, tier) => data.tiers.find((x) => x.tier === tier).id;
// An answer that sets the sentences, the words and the morphemes, and ge
// under them, which no preset assigns.
const SPINE_ANSWER = (data) => ({
  say: 'Fine.',
  asks: false,
  set: {
    [idOf(data, 'utt')]: { becomes: 'sentences' },
    [idOf(data, 'wd')]: { becomes: 'words' },
    [idOf(data, 'mb')]: { becomes: 'morphemes' },
    [idOf(data, 'ge')]: { becomes: 'on every morpheme' },
  },
  noticed: [{ what: 'A gloss in capitals', example: 'PL' }],
});

let view;
beforeEach(() => {
  serviceCache.clear();
  Object.assign(requests, {
    list: [],
    answers: [],
    fail: null,
    hold: false,
    scripted: false,
    held: [],
  });
  services.list = [];
  held.project = null;
  plans.length = 0;
});
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const text = () => view.container.textContent;
const button = (name) =>
  [...view.container.querySelectorAll('button')].find((b) => b.textContent.trim() === name);
const click = (el) =>
  view.step(async () => {
    el.click();
    await settle();
  });
const press = (name) => click(button(name));
// A tier's menu and lines by its row name: each name here is one tier.
const becomes = (tier) =>
  view.container.querySelector(`[data-row-name="${tier}"] select[data-becomes]`);
const nameBox = (tier) =>
  view.container.querySelector(`[data-row-name="${tier}"] input[aria-label^="Field name for"]`);
const rowOf = (tier) => view.container.querySelector(`[data-row-name="${tier}"]`);
const preview = () => view.container.querySelector('section[aria-label="In Plaid"]');
const importButton = () =>
  [...view.container.querySelectorAll('button')].find((b) =>
    b.textContent.trim().startsWith('Import '),
  );
const marked = () =>
  [...view.container.querySelectorAll('[aria-label="Assigned by assistant"]')].map(
    (m) => m.closest('[data-row-key]').dataset.rowName,
  );
const onSelect = (el, value) =>
  view.step(async () => {
    el.value = value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
  });
const wait = async (ok) => {
  for (let i = 0; i < 60 && !ok(); i += 1) await view.step(settle);
};

// ge, under the morphemes, is assigned by no preset (the owner, 2026-12-21):
// a Morpheme Field here, as the preset made it before.
const SPINE = { utt: 'sentences', wd: 'words', mb: 'morphemes', ge: 'onMorpheme' };
// The router's navigate, for the browser's Back.
const router = { navigate: null };
const Grab = () => {
  router.navigate = useNavigate();
  return null;
};
// The tooltip of a gray value, open.
const OPEN_TIP = '[data-value-tip]:not([data-state="closed"])';
// The files chosen and read, then Next, and the tiers of `pick` set as a
// person sets them.
// With `atFiles`, it stops on the files read, before Next.
// With `confirms`, under the app's ConfirmProvider, with the project's page
// as a route to leave to.
const open = async (
  files = [new File([eaf()], 'a.eaf')],
  { pick = SPINE, atFiles = false, confirms = false, first = 'utt', state = undefined } = {},
) => {
  const routes = (
    <MemoryRouter initialEntries={[{ pathname: '/projects/p1/import-elan', state }]}>
      <Routes>
        <Route
          path="/projects/:projectId/import-elan"
          element={
            <>
              <ImportElanWizard />
              <Grab />
            </>
          }
        />
        <Route path="/projects/:projectId" element={<p data-project-page />} />
      </Routes>
    </MemoryRouter>
  );
  view = await renderComponent(confirms ? <ConfirmProvider>{routes}</ConfirmProvider> : routes);
  await view.step(settle);
  const input = view.container.querySelector('input[type="file"]');
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  await view.step(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
    for (let i = 0; i < 50 && !text().includes(files[0].name); i += 1) await settle();
  });
  if (atFiles) return;
  await press('Next');
  await wait(() => !!becomes(first));
  for (const [tier, value] of Object.entries(pick)) {
    if (becomes(tier)?.value === '') await onSelect(becomes(tier), value);
  }
  await wait(() => !!importButton() && !importButton().disabled);
};

// Choose `files` again on the Files step.
const chooseAgain = async (files) => {
  const input = view.container.querySelector('input[type="file"]');
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  await view.step(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
    for (let i = 0; i < 20; i += 1) await settle();
  });
};
const EMPTY_EAF = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/><TIME_ORDER/></ANNOTATION_DOCUMENT>`;

// A file of timed tiers, each `[id, [[annotation id, begin, end, value]], parent]`,
// with `assoc` tiers of `[id, [[annotation id, of, value]], parent]`.
const timedEaf = (tiers) => {
  const times = [
    ...new Set(
      tiers.flatMap(([, anns, , kind]) => (kind ? [] : anns.flatMap(([, a, b]) => [a, b]))),
    ),
  ];
  const slot = (ms) => `s${times.indexOf(ms)}`;
  const body = tiers
    .map(([id, anns, parent, kind]) =>
      kind
        ? `<TIER TIER_ID="${id}" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="${parent}">${anns
            .map(
              ([aid, of, v]) =>
                `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${aid}" ANNOTATION_REF="${of}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`,
            )
            .join('')}</TIER>`
        : `<TIER TIER_ID="${id}" LINGUISTIC_TYPE_REF="utt">${anns
            .map(
              ([aid, a, b, v]) =>
                `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${aid}" TIME_SLOT_REF1="${slot(a)}" TIME_SLOT_REF2="${slot(b)}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`,
            )
            .join('')}</TIER>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${times.map((ms, i) => `<TIME_SLOT TIME_SLOT_ID="s${i}" TIME_VALUE="${ms}"/>`).join('')}</TIME_ORDER>
${body}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`;
};
const stepper = () =>
  [...view.container.querySelectorAll('span')].find((x) =>
    /^Sentence \d+ of \d+$/.test(x.textContent),
  )?.textContent ?? null;

describe('the drawing', () => {
  it('opens on the first sentence, never one it picks (H20)', async () => {
    const file = timedEaf([
      [
        'tx',
        [
          ['a1', 0, 1000, 'uno'],
          ['a2', 1000, 2000, 'dos tres cuatro'],
        ],
      ],
    ]);
    await open([new File([file], 'a.eaf')], { pick: { tx: 'sentences' } });
    expect(stepper()).toBe('Sentence 1 of 2');
    expect(preview().textContent).toContain('uno');
  });

  it('steps through the sentences the build imports, a blank one made of words too (M5)', async () => {
    // The verifier's repro A: a blank sentence with a word of a top tier
    // under it is imported. Repro B: a blank one with a translation only is
    // not.
    const file = timedEaf([
      [
        'S',
        [
          ['s1', 0, 1000, ''],
          ['s2', 1000, 2000, ''],
          ['s3', 2000, 3000, 'tres'],
        ],
      ],
      [
        'W',
        [
          ['w1', 0, 1000, 'hello'],
          ['w3', 2000, 3000, 'tres'],
        ],
      ],
      ['ft', [['f2', 's2', 'a translation']], 'S', 'assoc'],
    ]);
    await open([new File([file], 'a.eaf')], { pick: { S: 'sentences', W: 'words' } });
    await wait(() => stepper() === 'Sentence 1 of 2');
    expect(stepper()).toBe('Sentence 1 of 2');
    expect(preview().textContent).toContain('hello');
  });

  it('says a value with no times that Show one points at and no sentence shows, never opening another (M7)', async () => {
    // The note is on time slots with no time after the last time, which ELAN
    // gives no time either.
    const file = timedEaf([
      [
        'tx',
        [
          ['a1', 0, 1000, 'uno'],
          ['a2', 1000, 2000, 'dos'],
        ],
      ],
    ])
      .replace(
        '</TIME_ORDER>',
        '<TIME_SLOT TIME_SLOT_ID="u1"/><TIME_SLOT TIME_SLOT_ID="u2"/></TIME_ORDER>',
      )
      .replace(
        '<LINGUISTIC_TYPE ',
        '<TIER TIER_ID="note" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="n1" TIME_SLOT_REF1="u1" TIME_SLOT_REF2="u2"><ANNOTATION_VALUE>zz</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>\n<LINGUISTIC_TYPE ',
      );
    await open([new File([file], 'a.eaf')], { pick: { tx: 'sentences', note: 'onSentence' } });
    await click(rowOf('note').querySelector('[data-row-marker]'));
    const show = [...rowOf('note').querySelectorAll('button')].find(
      (b) => b.textContent === 'Show one',
    );
    await click(show);
    expect(view.container.querySelector('[data-missing]').textContent).toBe(
      '“zz” (note, a.eaf) is in no sentence shown here.',
    );
    expect(view.container.querySelector('[data-annotation][data-marked]')).toBeNull();
  });

  it('opens a timed value in no sentence beside the sentence before it, marked', async () => {
    const file = timedEaf([
      [
        'tx',
        [
          ['a1', 0, 1000, 'uno'],
          ['a2', 3000, 4000, 'dos'],
        ],
      ],
      ['note', [['n1', 1500, 2000, 'zz']]],
    ]);
    await open([new File([file], 'a.eaf')], { pick: { tx: 'sentences', note: 'onSentence' } });
    await click(rowOf('note').querySelector('[data-row-marker]'));
    const show = [...rowOf('note').querySelectorAll('button')].find(
      (b) => b.textContent === 'Show one',
    );
    await click(show);
    expect(view.container.querySelector('[data-missing]')).toBeNull();
    expect(view.container.querySelector('[data-annotation][data-marked]').textContent).toBe('zz');
    expect(stepper()).toBe('Sentence 1 of 2');
  });

  it('has the menu on each line of a tier of several speakers (L1)', async () => {
    const file = timedEaf([
      ['tx@Ana', [['a1', 0, 1000, 'uno']]],
      ['tx@Ben', [['b1', 1000, 2000, 'dos']]],
    ]);
    await open([new File([file], 'a.eaf')], { pick: {} });
    const menus = () =>
      ['tx@Ana', 'tx@Ben'].map((id) =>
        view.container.querySelector(`[data-drawn-tier="${id}"] select[data-becomes]`),
      );
    expect(menus().every(Boolean)).toBe(true);
    await onSelect(menus()[1], 'sentences');
    expect(menus().map((m) => m.value)).toEqual(['sentences', 'sentences']);
  });

  it('draws two overlapping cues of one tier on two lines (M39)', async () => {
    const srt =
      '1\n00:00:00,000 --> 00:00:02,000\nHello\n\n2\n00:00:00,500 --> 00:00:01,500\nWait\n';
    await open([new File([srt], 'a.srt')], { pick: {} });
    const boxes = [...view.container.querySelectorAll('[data-drawn-tier] [data-annotation]')];
    const tops = Object.fromEntries(boxes.map((b) => [b.textContent, b.style.top]));
    expect(tops).toEqual({ Hello: '', Wait: '1.5rem' });
  });

  it('draws a point as a box wide enough to read, inside the track, also at the sentence’s end (H-SCREEN-2)', async () => {
    const file = timedEaf([
      ['S', [['s1', 0, 2000, 'uno dos']]],
      ['P', [['p1', 2000, 2000, 'H']]],
    ]);
    await open([new File([file], 'a.eaf')], { pick: { S: 'sentences', P: 'onSentence' } });
    const box = view.container.querySelector('[data-drawn-tier="P"] [data-annotation]');
    expect(box.getAttribute('style')).not.toContain('calc(0% - 2px)');
    expect(box.getAttribute('style')).toContain('width: 5em');
    // Its start is a min() of two places, which this test's page does not
    // keep: never the bare place past the track's end.
    expect(box.getAttribute('style')).not.toContain('left: calc(100% + 1px)');
  });

  it('asks for a tier on Sentences in the preview while tiers are unassigned and none is (H-SCREEN-3)', async () => {
    await open(undefined, { pick: {} });
    expect(text()).toContain('Assign a tier to Sentences.');
    expect(text()).not.toContain('will be imported without sentences');
  });

  it('names the tier of the sentence shown where sentences come from several tiers (RP42 F4)', async () => {
    const file = timedEaf([
      ['A', [['a1', 0, 1000, 'pausa']]],
      ['B', [['b1', 0, 3000, 'una frase larga']]],
    ]);
    await open([new File([file], 'a.eaf')], { pick: { A: 'sentences', B: 'sentences' } });
    const line = [...view.container.querySelectorAll('span')].find((x) =>
      /^Sentence 1 of 2/.test(x.textContent),
    );
    expect(line.textContent).toBe('Sentence 1 of 2, A');
    expect(preview().textContent).toContain('pausa');
  });

  it('says a file with its Sentences tier empty has no sentences, though other tiers are unassigned (RV-UI LOW-1)', async () => {
    const blank = eaf().replace(/<TIER ([^>]*)>.*?<\/TIER>/gs, '<TIER $1></TIER>');
    await open([new File([eaf()], 'a.eaf'), new File([blank], 'blank.eaf')], {
      pick: { utt: 'sentences' },
    });
    await onSelect(view.container.querySelector('select[aria-label="File"]'), 'blank.eaf');
    expect(preview()?.textContent ?? text()).toContain('blank.eaf');
    expect(text()).not.toContain('Assign a tier to Sentences.');
    expect(text()).toContain('will be imported without sentences');
  });

  it('shows a sentence’s text where it has no words (M38)', async () => {
    const file = timedEaf([['tx', [['a1', 0, 1000, '... ¿?']]]]);
    await open([new File([file], 'a.eaf')], { pick: { tx: 'sentences' } });
    expect(preview().textContent).toContain('... ¿?');
  });
});

describe('the files read', () => {
  it('does not read a file with no tiers, which would leave nothing to assign (H15)', async () => {
    await open([new File([eaf()], 'a.eaf'), new File([EMPTY_EAF], 'empty.eaf')]);
    expect(text()).not.toContain('empty.eaf');
    expect(importButton().disabled).toBe(false);
    await press('Back');
    expect(text()).toContain('This file has no tiers.');
  });

  it('takes an earlier file out of the batch where a file of its name cannot be read (M29)', async () => {
    await open([new File([eaf()], 'a.eaf'), new File([eaf()], 'b.eaf')], { atFiles: true });
    await chooseAgain([new File(['<ANNOTATION_DOCUMENT'], 'a.eaf')]);
    const listed = [...view.container.querySelectorAll('li, tr')].map((x) => x.textContent);
    expect(listed.some((x) => x.includes('b.eaf'))).toBe(true);
    expect(listed.some((x) => x.includes('a.eaf'))).toBe(false);
    expect(text()).toContain('a.eaf not read');
  });
});

describe('the ELAN import', () => {
  it('shows one row for each tier name, each menu with all twelve choices, and no tabs', async () => {
    await open();
    expect(view.container.querySelectorAll('[role="tab"]')).toHaveLength(0);
    const keys = [...view.container.querySelectorAll('[data-row-key]')].map(
      (r) => r.dataset.rowKey,
    );
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual(
      expect.arrayContaining([
        'utt',
        'utt > wd (Symbolic_Subdivision)',
        'utt > wd > mb (Symbolic_Subdivision)',
      ]),
    );
    // Each menu named by its tier's name, never the key.
    expect(becomes('wd').getAttribute('aria-label')).toBe('Destination for wd');
    for (const tier of ['utt', 'ge', 'ft']) {
      const options = [...becomes(tier).options].filter((o) => o.value !== '');
      expect(options).toHaveLength(12);
    }
    expect([...becomes('ge').options].map((o) => o.textContent)).toContain('Glosses');
    // Two headings in the owner's order and words, then Leave out.
    const groups = [...becomes('ft').querySelectorAll('optgroup')].map((g) => [
      g.label,
      [...g.querySelectorAll('option')].map((o) => o.textContent),
    ]);
    expect(groups).toEqual([
      ['Structure', ['Sentences', 'Words', 'Morphemes']],
      [
        'Fields',
        [
          'Document Field',
          'Sentence Field',
          'Word Field',
          'Orthography',
          'Morpheme Field',
          'Glosses',
          'Morpheme Type',
          'Vocabulary Field',
        ],
      ],
    ]);
    expect(
      [...becomes('ft').options].filter((o) => !o.closest('optgroup')).map((o) => o.value),
    ).toEqual(['out']);
    // Left, the tiers over In Plaid. Right, the Import card.
    const inElan = view.container.querySelector('section[aria-label="Tiers"]');
    const card = view.container.querySelector('#import-card');
    expect(!!(inElan.compareDocumentPosition(preview()) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(
      true,
    );
    expect(card.closest('aside')).not.toBeNull();
    expect(preview().closest('aside')).toBeNull();
    expect(preview().textContent).toContain('amigos');
  });

  it('says nothing on a row wholly imported, left out or unassigned', async () => {
    await open(undefined, { pick: { utt: 'sentences' } });
    const line = (tier) => rowOf(tier).querySelector('[data-row-line]');
    expect(becomes('wd').value).toBe('');
    expect(line('wd')).toBeNull();
    expect(line('utt')).toBeNull();
    await onSelect(becomes('ft'), 'onSentence');
    expect(line('ft')).toBeNull();
    await onSelect(becomes('ft'), 'out');
    expect(line('ft')).toBeNull();
    expect(rowOf('ft').textContent).not.toMatch(/imported|left out|values?\b/);
  });

  it('marks values not imported with one button that opens the reasons and Show one', async () => {
    // The morphemes under a tier left out are in no word.
    await open(undefined, { pick: { utt: 'sentences', mb: 'morphemes', wd: 'out' } });
    const line = rowOf('mb').querySelector('[data-row-line]');
    const marker = line.querySelector('[data-row-marker]');
    expect(marker.textContent).toBe('5 not imported');
    expect(marker.getAttribute('aria-expanded')).toBe('false');
    expect(line.querySelector('[data-row-detail]')).toBeNull();
    expect(line.textContent).not.toContain('Show one');
    await click(marker);
    expect(marker.getAttribute('aria-expanded')).toBe('true');
    const detail = line.querySelector('[data-row-detail]');
    expect(marker.getAttribute('aria-controls')).toBe(detail.id);
    const lines = [...detail.querySelectorAll('p')].map((p) => p.textContent);
    expect(lines[0]).toBe('0 imported, 5 not imported');
    expect(lines[1]).toBe('5 values are not inside any word. Show one');
    const show = [...detail.querySelectorAll('button')].find((b) => b.textContent === 'Show one');
    await click(show);
    const box = view.container.querySelector('[data-annotation][data-marked]');
    expect(box).not.toBeNull();
    expect(box.dataset.why).toBe('noUnit');
    await click(marker);
    expect(marker.getAttribute('aria-expanded')).toBe('false');
    expect(line.querySelector('[data-row-detail]')).toBeNull();
  });

  it('explains every menu choice under More information, folded at first', async () => {
    await open();
    const help = view.container.querySelector('[data-choices-help]');
    expect(help.tagName).toBe('DETAILS');
    expect(help.open).toBe(false);
    expect(help.querySelector('summary').textContent).toBe('More information');
    const explained = [...help.querySelectorAll('[data-choice-help]')].map((d) => [
      d.dataset.choiceHelp,
      d.querySelector('dt').textContent,
      d.querySelector('dd').textContent,
    ]);
    const menu = [...becomes('ft').options].filter((o) => o.value !== '');
    // Every choice of the menu, in its order and with its words, has a line.
    expect(explained.map(([b, label]) => [b, label])).toEqual(
      menu.map((o) => [o.value, o.textContent]),
    );
    for (const [, , line] of explained) expect(line).toMatch(/\S/);
    expect([...help.querySelectorAll('h3')].map((h) => h.textContent)).toEqual([
      'Structure',
      'Fields',
    ]);
    expect(help.querySelector('[data-gray-help]').textContent).toBe(
      'Gray values are not imported.',
    );
  });

  it('says on hover why a gray value is not imported, naming the blank word over it', async () => {
    // Every word blank, the morphemes and glosses under them not.
    const blankWords = eaf().replace(
      /(ANNOTATION_ID="w\d" ANNOTATION_REF="a1"[^>]*>)<ANNOTATION_VALUE>[^<]*</g,
      '$1<ANNOTATION_VALUE><',
    );
    await open([new File([blankWords], 'a.eaf')], { pick: { utt: 'sentences' } });
    // All blank, wd is left out by the presets, folded with the tiers under it.
    const fold = [...view.container.querySelectorAll('button[aria-expanded]')].find((b) =>
      /tiers? left out/.test(b.textContent),
    );
    await click(fold);
    await onSelect(becomes('wd'), 'words');
    await onSelect(becomes('mb'), 'morphemes');
    await onSelect(becomes('ge'), 'glosses');
    const box = ({ tier, value }) =>
      [...view.container.querySelectorAll(`[data-drawn-tier="${tier}"] [data-annotation]`)].find(
        (b) => b.textContent === value,
      );
    const tipOf = async (el) => {
      await view.step(async () => {
        el.dispatchEvent(new MouseEvent('pointermove', { bubbles: true }));
        await settle();
      });
      const said = document.querySelector(OPEN_TIP)?.textContent ?? null;
      await view.step(async () => {
        el.dispatchEvent(
          new MouseEvent('pointerout', { bubbles: true, relatedTarget: document.body }),
        );
        await settle();
      });
      return said;
    };
    const morph = box({ tier: 'mb', value: 'amigo' });
    expect(morph.dataset.why).toBe('noUnit');
    expect(morph.getAttribute('title')).toBeNull();
    expect(await tipOf(morph)).toBe('amigoNot imported: the word here is blank (wd).');
    expect(await tipOf(box({ tier: 'ge', value: 'friend' }))).toBe(
      'friendNot imported: the word here is blank (wd).',
    );
    const blank = box({ tier: 'wd', value: '' });
    expect(blank.dataset.why).toBe('empty');
    expect(await tipOf(blank)).toBe('Blank. Not imported.');
    // The word tier's marker shows, all its values blank, with the count.
    const marker = rowOf('wd').querySelector('[data-row-marker]');
    expect(marker.textContent).toBe('3 blank');
    await click(marker);
    const lines = [...rowOf('wd').querySelectorAll('[data-row-detail] p')].map(
      (p) => p.textContent,
    );
    expect(lines).toContain('3 values are blank. Show one');
    // An imported value keeps its plain title and no tooltip.
    const sentence = box({ tier: 'utt', value: 'hola mis amigos' });
    expect(sentence.dataset.why).toBeUndefined();
    expect(sentence.getAttribute('title')).toBe('hola mis amigos');
  });

  it('says a value of a tier unassigned or left out is so, on hover', async () => {
    await open(undefined, { pick: { utt: 'sentences' } });
    await onSelect(becomes('ft'), 'out');
    const boxOf = (tier) =>
      view.container.querySelector(`[data-drawn-tier="${tier}"] [data-annotation]`);
    const hover = async (el) => {
      await view.step(async () => {
        el.dispatchEvent(new MouseEvent('pointermove', { bubbles: true }));
        await settle();
      });
      const said = document.querySelector(OPEN_TIP)?.textContent ?? null;
      await view.step(async () => {
        el.dispatchEvent(
          new MouseEvent('pointerout', { bubbles: true, relatedTarget: document.body }),
        );
        await settle();
      });
      return said;
    };
    expect(boxOf('wd').dataset.why).toBe('notChosen');
    expect(await hover(boxOf('wd'))).toBe('holaTier unassigned.');
    expect(await hover(boxOf('ft'))).toBe('hello my friendsTier left out.');
  });

  it('names no blank word over a value placed by its times, which the links do not reach (M6)', async () => {
    // Ana and Ben speak at once. Ana's word there is blank, Ben's only word
    // is later, and gl@Ben, a word field, has a value over Ana's blank word.
    const al = (id, a, b, v) =>
      `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="${a}" TIME_SLOT_REF2="${b}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
    const two = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="1000"/><TIME_SLOT TIME_SLOT_ID="t3" TIME_VALUE="2000"/><TIME_SLOT TIME_SLOT_ID="t4" TIME_VALUE="3000"/></TIME_ORDER>
<TIER TIER_ID="tx@Ana" LINGUISTIC_TYPE_REF="utt">${al('a1', 't1', 't2', 'a')}</TIER>
<TIER TIER_ID="tx@Ben" LINGUISTIC_TYPE_REF="utt">${al('b1', 't1', 't2', 'b')}${al('b2', 't3', 't4', 'c')}</TIER>
<TIER TIER_ID="wd@Ana" LINGUISTIC_TYPE_REF="utt">${al('aw', 't1', 't2', '')}</TIER>
<TIER TIER_ID="wd@Ben" LINGUISTIC_TYPE_REF="utt">${al('bw', 't3', 't4', 'c')}</TIER>
<TIER TIER_ID="gl@Ben" LINGUISTIC_TYPE_REF="utt">${al('g1', 't1', 't2', 'gx')}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
</ANNOTATION_DOCUMENT>`;
    await open([new File([two], 'two.eaf')], {
      pick: { 'tx@': 'sentences', 'wd@': 'words', 'gl@': 'onWord' },
    });
    const tip = async () => {
      const el = view.container.querySelector('[data-drawn-tier="gl@Ben"] [data-annotation]');
      await view.step(async () => {
        el.dispatchEvent(new MouseEvent('pointermove', { bubbles: true }));
        await settle();
      });
      const said = document.querySelector(OPEN_TIP)?.textContent ?? null;
      await view.step(async () => {
        el.dispatchEvent(
          new MouseEvent('pointerout', { bubbles: true, relatedTarget: document.body }),
        );
        await settle();
      });
      return said;
    };
    expect(await tip()).toBe('gxNot imported: not inside any word.');
    // gl@Ben given Ana as its speaker: Ana's blank word is drawn over it, but
    // the value is placed by its times, so the tip names no word.
    await setSpeaker('gl@Ben', 'Ana');
    expect(speakerOf('gl@Ben')).toBe('Ana');
    expect(await tip()).toBe('gxNot imported: not inside any word.');
  });

  it('shows at most the first 80 characters of a value in its tooltip and title (LOW-5)', async () => {
    const long = 'x'.repeat(200);
    await open([new File([eaf({ extra: 'note' }).replace('a note', long)], 'a.eaf')], {
      pick: { utt: 'sentences' },
    });
    const boxOf = (tier) =>
      view.container.querySelector(`[data-drawn-tier="${tier}"] [data-annotation]`);
    await view.step(async () => {
      boxOf('note').dispatchEvent(new MouseEvent('pointermove', { bubbles: true }));
      await settle();
    });
    expect(document.querySelector(OPEN_TIP).textContent).toBe(`${'x'.repeat(80)}…Tier unassigned.`);
    await view.step(async () => {
      boxOf('note').dispatchEvent(
        new MouseEvent('pointerout', { bubbles: true, relatedTarget: document.body }),
      );
      await settle();
    });
    // Imported, its title the same stretch.
    await onSelect(becomes('note'), 'onDocument');
    expect(boxOf('note').getAttribute('title')).toBe(`${'x'.repeat(80)}…`);
  });

  it('closes Glosses and Morpheme Type to the other tiers of the pattern of the tier that has one, saying why', async () => {
    await open();
    await onSelect(becomes('ge'), 'glosses');
    const option = (tier, value) => becomes(tier).querySelector(`option[value="${value}"]`);
    expect(option('ft', 'glosses').disabled).toBe(true);
    // ft lies under no tier on Morphemes: its values may reach any morpheme.
    expect(option('ft', 'glosses').title).toBe(
      'ge is already assigned to Glosses, and ft is under no tier on Morphemes',
    );
    expect(option('ge', 'glosses').disabled).toBe(false);
    expect(option('ft', 'morphType').disabled).toBe(false);
    expect(option('ft', 'onWord').disabled).toBe(false);
    const why = view.container.querySelector(
      `#${CSS.escape(becomes('ft').getAttribute('aria-describedby'))}`,
    );
    expect(why.textContent).toBe(
      'ge is already assigned to Glosses, and ft is under no tier on Morphemes.',
    );
    // Shown while the menu has the focus, never the tier's other boxes (RP42 F9).
    expect(why.className.split(' ')).toContain('peer-focus:block');
    expect(becomes('ft').className.split(' ')).toContain('peer');
    expect(why.className).not.toContain('group-focus-within');
    expect(rowOf('ge').querySelector('[data-closed-why]')).toBeNull();
    await onSelect(becomes('ge'), 'onMorpheme');
    expect(option('ft', 'glosses').disabled).toBe(false);
    expect(becomes('ft').getAttribute('aria-describedby')).toBeNull();
  });

  it('closes them in every pattern of the tier that has one, and only there', async () => {
    await open(
      [new File([eaf()], 'a.eaf'), new File([eaf({ ft: 'tr', extra: 'note' })], 'b.eaf')],
      { pick: { utt: 'sentences' } },
    );
    // ft is only in a.eaf, the first pattern.
    await onSelect(becomes('ft'), 'morphType');
    const option = (tier, value) => becomes(tier).querySelector(`option[value="${value}"]`);
    expect(option('ge', 'morphType').disabled).toBe(true);
    const tabs = () => [...view.container.querySelectorAll('[role="tab"]')];
    await view.step(async () => {
      tabs()[1].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
      await settle();
    });
    // In b.eaf, where ft is not, tr may be Morpheme Type, but ge, in both
    // patterns, may not.
    expect(option('tr', 'morphType').disabled).toBe(false);
    expect(option('ge', 'morphType').disabled).toBe(true);
  });

  it('waits for every row, and the button at the foot leaves out the rest as the person’s', async () => {
    await open(undefined, { pick: {} });
    const foot = () => view.container.querySelector('[data-leave-out]');
    const hint = () => view.container.querySelector('[data-leave-out-hint]');
    const unset = () =>
      [...view.container.querySelectorAll('select[data-becomes]')].filter((s) => s.value === '');
    // No tier is Sentences yet: the button is off, and the line beside it says why.
    expect(foot().disabled).toBe(true);
    expect(hint().textContent).toBe('Assign a tier to Sentences first.');
    await onSelect(becomes('utt'), 'sentences');
    expect(hint()).toBeNull();
    expect(unset().length).toBeGreaterThan(0);
    expect(importButton().disabled).toBe(true);
    expect(text()).toMatch(/\d+ tiers? unassigned/);
    // One pattern: the button only leaves them out.
    expect(foot().textContent).toBe(`Leave out ${unset().length} unassigned`);
    await click(foot());
    await wait(() => !importButton().disabled);
    expect(unset()).toHaveLength(0);
    expect(importButton().disabled).toBe(false);
    expect(foot()).toBeNull();
    // The button gone, the focus goes to Import (LOW-1).
    await wait(() => document.activeElement === importButton());
    expect(document.activeElement).toBe(importButton());
    expect(view.container.querySelector('[data-next-structure]')).toBeNull();
    expect(becomes('wd').value).toBe('out');
  });

  it('leaves the focus where the person went before the import was ready', async () => {
    await open(undefined, { pick: {} });
    await onSelect(becomes('utt'), 'sentences');
    const foot = view.container.querySelector('[data-leave-out]');
    foot.focus();
    await view.step(() => {
      flushSync(() => foot.click());
      becomes('wd').focus();
    });
    await wait(() => !importButton().disabled);
    await view.step(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(document.activeElement).toBe(becomes('wd'));
  });

  it('leaves out only the tiers of the pattern shown, then goes to the next pattern open', async () => {
    await open(
      [new File([eaf()], 'a.eaf'), new File([eaf({ ft: 'tr', extra: 'note' })], 'b.eaf')],
      { pick: { utt: 'sentences' } },
    );
    const tabs = () => [...view.container.querySelectorAll('[role="tab"]')];
    const foot = () => view.container.querySelector('[data-leave-out]');
    const drawn = () =>
      [...view.container.querySelectorAll('[data-structure]')].map((d) =>
        d.getAttribute('aria-label'),
      );
    const left = tabs()[0].dataset.left;
    expect(foot().textContent).toBe(`Leave out ${left} unassigned, go to pattern 2`);
    await click(foot());
    expect(drawn()).toEqual(['Pattern 2 of 2']);
    expect(tabs()[0].textContent).toContain('Done');
    // The focus is on the tab of the pattern moved to.
    expect(document.activeElement).toBe(tabs()[1]);
    // Tiers of pattern 1 only: note, of pattern 2 alone, stays unassigned,
    // and tr keeps the setting the files' structure gave it.
    expect(becomes('tr').value).toBe('onSentence');
    expect(becomes('note').value).toBe('');
    expect(becomes('wd').value).toBe('out');
    expect(tabs()[1].dataset.left).toBe('1');
    // No other pattern open: the button only leaves them out.
    expect(foot().textContent).toBe('Leave out 1 unassigned');
    await click(foot());
    expect(foot()).toBeNull();
    // Every tier assigned: the focus goes from the tab to Import (LOW-1).
    await wait(() => document.activeElement === importButton());
    expect(document.activeElement).toBe(importButton());
    expect(view.container.querySelector('[data-next-structure]')).toBeNull();
    expect(becomes('note').value).toBe('out');
    expect(becomes('tr').value).toBe('onSentence');
    expect(drawn()).toEqual(['Pattern 2 of 2']);
  });

  it('refuses the assistant a second Glosses under a tier on Morphemes the card would refuse, where one tier is under two (LOW-2)', async () => {
    // B's morphemes are one-to-one with the words, so mb@ is two tiers, gl@
    // one tier under both, and ge@ one under B's alone.
    const speaker = (p, at, mb) => [
      { id: `tx@${p}`, anns: [[`${p}1`, 'melo', at, at + 900]] },
      { id: `wd@${p}`, type: 'sub', parent: `tx@${p}`, anns: [[`${p}2`, 'melo', `${p}1`]] },
      { id: `mb@${p}`, type: mb, parent: `wd@${p}`, anns: [[`${p}3`, 'melo', `${p}2`]] },
      { id: `gl@${p}`, type: 'assoc', parent: `mb@${p}`, anns: [[`${p}4`, 'bird', `${p}3`]] },
    ];
    const xml = eafXml(
      [
        ...speaker('A', 0, 'sub'),
        ...speaker('B', 1000, 'assoc'),
        { id: 'ge@B', type: 'assoc', parent: 'mb@B', anns: [['B5', 'egg', 'B3']] },
      ],
      { sub: 'Symbolic_Subdivision', assoc: 'Symbolic_Association' },
    );
    const GIVEN = {
      'tx@': 'sentences',
      'wd@': 'words',
      'mb@': 'morphemes',
      'gl@': 'glosses',
      'ge@': 'glosses',
    };
    services.list = [ASSISTANT];
    requests.answers.push(
      (data) => ({
        say: '',
        asks: false,
        set: Object.fromEntries(data.tiers.map((x) => [x.id, { becomes: GIVEN[x.tier] }])),
        noticed: [],
      }),
      () => ({ say: '', asks: false, set: {}, noticed: [] }),
    );
    await open([new File([xml], 'a.eaf')], { first: 'tx@', pick: {} });
    await wait(() => !!view.container.querySelector('[data-chat-entry]'));
    expect(view.container.querySelector('[data-chat-entry]').textContent).toMatch(
      /ge@: not assigned, gl@ under mb@.* is already assigned to Glosses/,
    );
    expect(becomes('gl@').value).toBe('glosses');
    expect(becomes('ge@').value).toBe('');
    expect(view.container.querySelector('[data-twice]')).toBeNull();
  });

  it('names only the tiers under no tier on Morphemes as the ones to assign elsewhere, where others lie under one (LOW-1)', async () => {
    // Three speakers, each a tier of morphemes with its own gloss tier.
    const speaker = (p, at) => [
      { id: `${p}_tx`, anns: [[`${p}1`, 'melo', at, at + 900]] },
      { id: `${p}_wd`, type: 'sub', parent: `${p}_tx`, anns: [[`${p}2`, 'melo', `${p}1`]] },
      { id: `${p}_mb`, type: 'sub', parent: `${p}_wd`, anns: [[`${p}3`, 'melo', `${p}2`]] },
      { id: `${p}_gl`, type: 'assoc', parent: `${p}_mb`, anns: [[`${p}4`, 'bird', `${p}3`]] },
    ];
    const xml = eafXml([...speaker('A', 0), ...speaker('B', 1000), ...speaker('C', 2000)], {
      sub: 'Symbolic_Subdivision',
      assoc: 'Symbolic_Association',
    });
    const pick = {};
    for (const p of ['A', 'B', 'C'])
      Object.assign(pick, {
        [`${p}_tx`]: 'sentences',
        [`${p}_wd`]: 'words',
        [`${p}_mb`]: 'morphemes',
        [`${p}_gl`]: 'glosses',
      });
    await open([new File([xml], 'a.eaf')], { pick, first: 'A_tx' });
    const twice = () =>
      [...view.container.querySelectorAll('[data-twice]')].map((p) => p.textContent);
    expect(twice()).toEqual([]);
    await onSelect(becomes('C_mb'), 'onWord');
    await wait(() => twice().length > 0);
    expect(twice()).toEqual([
      '3 tiers assigned to Glosses (A_gl, B_gl, C_gl), C_gl under no tier on Morphemes. Assign C_gl elsewhere.',
    ]);
    // Assigned elsewhere, as said: nothing left to say.
    await onSelect(becomes('C_gl'), 'onWord');
    await wait(() => !twice().length);
    expect(twice()).toEqual([]);
  });

  it('names a tier on Sentences under another on Sentences on the card, Import still on, and More information says the Glosses rule', async () => {
    await open(undefined, { pick: { ...SPINE, nt: 'out' } });
    expect(view.container.querySelector('[data-doubled]')).toBeNull();
    await onSelect(becomes('ft'), 'sentences');
    await wait(() => !!view.container.querySelector('[data-doubled]'));
    expect(
      [...view.container.querySelectorAll('[data-doubled]')].map((p) => p.textContent),
    ).toEqual([
      'ft is under utt, and both are assigned to Sentences. Each sentence will be imported twice.',
    ]);
    await wait(() => !importButton().disabled);
    expect(importButton().disabled).toBe(false);
    expect(view.container.querySelector('[data-choice-help="glosses"]').textContent).toContain(
      'The gloss of each morpheme. At most one tier under each tier on Morphemes.',
    );
    // Three, one under another: one line, with how often in all (LOW-4).
    await onSelect(becomes('wd'), 'sentences');
    await onSelect(becomes('mb'), 'sentences');
    await onSelect(becomes('ft'), 'onSentence');
    await wait(() => view.container.querySelectorAll('[data-doubled]').length === 1);
    expect(
      [...view.container.querySelectorAll('[data-doubled]')].map((p) => p.textContent),
    ).toEqual([
      'mb is under wd and utt, and all 3 are assigned to Sentences. Each sentence will be imported 3 times.',
    ]);
    await onSelect(becomes('wd'), 'words');
    await onSelect(becomes('mb'), 'morphemes');
    // Side by side, not one under the other: nothing said.
    await onSelect(becomes('ft'), 'onSentence');
    await wait(() => !view.container.querySelector('[data-doubled]'));
    expect(view.container.querySelector('[data-doubled]')).toBeNull();
  });

  it('leaves a tier under the morphemes unassigned until a person assigns it, and Import waits', async () => {
    await open(undefined, { pick: { utt: 'sentences', wd: 'words', mb: 'morphemes', nt: 'out' } });
    expect(becomes('ge').value).toBe('');
    expect(becomes('ft').value).toBe('onSentence');
    expect(importButton().disabled).toBe(true);
    expect(text()).toContain('1 tier unassigned');
    await onSelect(becomes('ge'), 'glosses');
    await wait(() => !importButton().disabled);
    expect(importButton().disabled).toBe(false);
  });

  it('refuses Import while a pattern has two tiers of Morpheme Type, from files added after the settings', async () => {
    // ty only in a.eaf, mt only in b.eaf: each may be Morpheme Type.
    await open(
      [new File([eaf({ extra: 'ty' })], 'a.eaf'), new File([eaf({ extra: 'mt' })], 'b.eaf')],
      { pick: { ...SPINE, ge: 'glosses', ft: 'onSentence', nt: 'out' } },
    );
    const tabs = () => [...view.container.querySelectorAll('[role="tab"]')];
    await onSelect(becomes('ty'), 'morphType');
    await view.step(async () => {
      tabs()[1].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
      await settle();
    });
    await onSelect(becomes('mt'), 'morphType');
    await wait(() => !importButton().disabled);
    expect(importButton().disabled).toBe(false);
    // c.eaf has both.
    const both = eaf({ extra: 'ty' }).replace(
      '<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt"',
      '<TIER TIER_ID="mt" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="x2" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>root</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>\n<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt"',
    );
    await press('Back');
    const input = view.container.querySelector('input[type="file"]');
    Object.defineProperty(input, 'files', {
      value: [new File([both], 'c.eaf')],
      configurable: true,
    });
    await view.step(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
      for (let i = 0; i < 50 && !text().includes('c.eaf'); i += 1) await settle();
    });
    await press('Next');
    await wait(() => !!view.container.querySelector('[data-twice]'));
    expect(view.container.querySelector('[data-twice]').textContent).toBe(
      'Pattern 3: 2 tiers assigned to Morpheme Type (ty, mt), ty and mt under no tier on Morphemes. Assign one elsewhere.',
    );
    expect(importButton().disabled).toBe(true);
    expect(tabs()[2].textContent).not.toContain('Done');
    expect(tabs()[2].textContent).toContain('Morpheme Type on 2 tiers');
    // Both menus stay open to change.
    await view.step(async () => {
      tabs()[2].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
      await settle();
    });
    expect(becomes('ty').disabled).toBe(false);
    expect(becomes('mt').disabled).toBe(false);
    await onSelect(becomes('mt'), 'onSentence');
    await wait(() => !importButton().disabled);
    expect(view.container.querySelector('[data-twice]')).toBeNull();
    expect(importButton().disabled).toBe(false);
    expect(tabs()[2].textContent).toContain('Done');
  });

  it('shows a tab for each structure, gone through in order, a setting made in one counted in every tab', async () => {
    await open(
      [new File([eaf()], 'a.eaf'), new File([eaf({ ft: 'tr', extra: 'note' })], 'b.eaf')],
      {
        pick: {},
      },
    );
    const tabs = () => [...view.container.querySelectorAll('[role="tab"]')];
    const drawn = () =>
      [...view.container.querySelectorAll('[data-structure]')].map((d) =>
        d.getAttribute('aria-label'),
      );
    const next = () => view.container.querySelector('[data-next-structure]');
    const selected = () => tabs().map((x) => x.getAttribute('aria-selected'));
    expect(tabs().map((x) => x.dataset.left)).toEqual(['5', '6']);
    expect(selected()).toEqual(['true', 'false']);
    // The tab names the structure: the drawing does not say it again.
    expect(view.container.querySelector('[data-structure]').textContent).not.toMatch(
      /Pattern|file/,
    );
    expect(tabs()[0].textContent).toBe('Pattern 11 file5 unassigned');
    expect(drawn()).toEqual(['Pattern 1 of 2']);
    // The count on the Import card goes to the first structure and tier
    // not chosen, from another tab.
    // A tab acts on the press of the mouse, as the shared tabs do.
    await view.step(async () => {
      tabs()[1].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
      await settle();
    });
    expect(drawn()).toEqual(['Pattern 2 of 2']);
    expect(selected()).toEqual(['false', 'true']);
    await press('7 tiers unassigned');
    expect(selected()).toEqual(['true', 'false']);
    expect(drawn()).toEqual(['Pattern 1 of 2']);
    expect(document.activeElement).toBe(becomes('utt'));
    // A tier set in one structure is set in the other, its count with it.
    for (const [tier, value] of Object.entries(SPINE)) await onSelect(becomes(tier), value);
    expect(tabs().map((x) => x.dataset.left)).toEqual(['0', '1']);
    expect(tabs()[0].textContent).toContain('Done');
    // Its last tier set, the structure offers the next one with tiers unassigned.
    expect(next().textContent).toBe('Go to pattern 2');
    await click(next());
    expect(drawn()).toEqual(['Pattern 2 of 2']);
    expect(selected()).toEqual(['false', 'true']);
    expect(becomes('wd').value).toBe('words');
    expect(next()).toBeNull();
    await onSelect(becomes('note'), 'out');
    expect(tabs()[1].textContent).toContain('Done');
    expect(next()).toBeNull();
    expect(rowOf('wd').querySelector('[data-row-line]')).toBeNull();
    // The tiers drawn in the file's tree, a child after its parent, deeper.
    const lines = [...view.container.querySelectorAll('[data-drawn-tier]')].map(
      (l) => l.dataset.drawnTier,
    );
    expect(lines.indexOf('mb')).toBeGreaterThan(lines.indexOf('wd'));
    const indent = (id) =>
      parseFloat(
        view.container
          .querySelector(`[data-drawn-tier="${id}"] > div`)
          .style.paddingInlineStart.match(/([\d.]+)ch/)[1],
      );
    expect(indent('mb')).toBeGreaterThan(indent('wd'));
  });

  it('never says Done on a tab whose pattern has no tier on Sentences (RP41 L3, RP42 F5)', async () => {
    await open(
      [new File([eaf()], 'a.eaf'), new File([eaf({ ft: 'tr', extra: 'note' })], 'b.eaf')],
      { pick: {} },
    );
    const tabs = () => [...view.container.querySelectorAll('[role="tab"]')];
    // The sentence tier left out folds the tiers under it away with it.
    await onSelect(becomes('utt'), 'out');
    expect(tabs()[0].dataset.left).toBe('0');
    expect(tabs()[0].textContent).not.toContain('Done');
    expect(tabs()[0].textContent).toContain('No tier on Sentences');
  });

  it('shows no tabs for one structure', async () => {
    await open();
    expect(view.container.querySelectorAll('[role="tab"]')).toHaveLength(0);
    expect(view.container.querySelectorAll('[data-structure]')).toHaveLength(1);
  });

  it('folds the tiers the presets left out into one line that opens them, each with its menu', async () => {
    await open();
    const drawn = () => view.container.querySelector('[data-drawn-tier="nt"]');
    expect(drawn()).toBeNull();
    const fold = [...view.container.querySelectorAll('button[aria-expanded]')].find((b) =>
      b.textContent.includes('1 tier left out'),
    );
    expect(fold.textContent).toContain('empty');
    await click(fold);
    expect(drawn()).not.toBeNull();
    expect(becomes('nt').value).toBe('out');
  });

  it('keeps a field name a person types, and offers the project’s fields', async () => {
    await open();
    await onSelect(becomes('ft'), 'onSentence');
    expect(nameBox('ft').value).toBe('ft');
    const list = document.getElementById(nameBox('ft').getAttribute('list'));
    expect([...list.options].map((o) => o.value)).toContain('Translation');
  });

  it('plans the import with the whole input of the build, and names the documents written when it fails', async () => {
    await open();
    await click(importButton());
    expect(plans).toHaveLength(1);
    expect(plans[0].done).toEqual([]);
    expect(text()).toContain('Import failed');
    expect(text()).toContain('No document imported.');
  });

  it('proposes the service defaults in a project made for this import, after Next too (H-SHELL-3)', async () => {
    await open(undefined, { state: { newProject: true } });
    await click(importButton());
    expect(plans[0].proposeServiceDefaults).toBe(true);
  });

  it('folds the changes on import', async () => {
    await open(undefined, { pick: { utt: 'sentences', mb: 'morphemes', wd: 'out' } });
    const fold = [...view.container.querySelectorAll('button[aria-expanded]')].find((b) =>
      b.textContent.startsWith('Changes on import'),
    );
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    await click(fold);
    expect(fold.getAttribute('aria-expanded')).toBe('true');
  });
});

describe('the ELAN import with an assistant', () => {
  it('reads first with a waiting view, sets the rows not chosen, marks them and says so once', async () => {
    services.list = [ASSISTANT];
    requests.scripted = true;
    await open(undefined, { pick: {} });
    await wait(() => requests.held.length > 0);
    expect(text()).toContain(
      'The assistant is inspecting your files and assigning each tier to a destination in Plaid.',
    );
    expect(becomes('utt')).toBeNull();
    const held = requests.held.shift();
    await view.step(async () => {
      held.resolve({ kind: 'filled', answer: JSON.stringify(SPINE_ANSWER(held.data)) });
      await settle();
    });
    // A second request asks about the names still not chosen.
    await wait(() => requests.held.length > 0 || !!becomes('utt'));
    while (requests.held.length) {
      const again = requests.held.shift();
      await view.step(async () => {
        again.resolve({
          kind: 'filled',
          answer: JSON.stringify({ say: '', asks: false, set: {}, noticed: [] }),
        });
        await settle();
      });
    }
    await wait(() => !!becomes('utt'));
    expect(becomes('utt').value).toBe('sentences');
    expect(marked()).toEqual(expect.arrayContaining(['utt', 'wd', 'mb', 'ge']));
    const entries = view.container.querySelectorAll('[data-chat-entry]');
    expect(entries).toHaveLength(1);
    expect(entries[0].textContent).toContain('4 tiers assigned');
    // A person's change takes the mark away.
    await onSelect(becomes('wd'), 'out');
    expect(marked()).not.toContain('wd');
  });

  it('never changes a row a person set, and counts it kept as you assigned it', async () => {
    services.list = [ASSISTANT];
    await open(undefined, { pick: {} });
    await wait(() => !!becomes('utt'));
    // No answer queued: the first read failed and left every row.
    await onSelect(becomes('ft'), 'out');
    requests.answers.push((data) => ({
      say: 'Translation.',
      asks: false,
      set: { [idOf(data, 'ft')]: { becomes: 'on every sentence' } },
      noticed: [],
    }));
    const box = view.container.querySelector('input[aria-label="Reply"]');
    await view.step(async () => {
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), 'value').set;
      setter.call(box, 'ft is the translation');
      box.dispatchEvent(new Event('input', { bubbles: true }));
      await settle();
    });
    await press('Send');
    await wait(() => text().includes('kept as you assigned'));
    expect(becomes('ft').value).toBe('out');
    expect(text()).toContain('kept as you assigned');
  });

  it('shows the answer to a reply that sets nothing, and no stray number (RP38 M5)', async () => {
    services.list = [ASSISTANT];
    await open(undefined, { pick: {} });
    await wait(() => !!becomes('utt'));
    requests.answers.push(
      () => ({
        say: 'Yes, mb divides each word into its morphemes.',
        asks: false,
        set: {},
        noticed: [],
      }),
      // The request about the tiers it left, answered with no change.
      () => ({ say: '', asks: false, set: {}, noticed: [] }),
    );
    const box = view.container.querySelector('input[aria-label="Reply"]');
    await view.step(async () => {
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), 'value').set;
      setter.call(box, 'Should mb really be the morphemes?');
      box.dispatchEvent(new Event('input', { bubbles: true }));
      await settle();
    });
    await press('Send');
    await wait(() => text().includes('mb divides'));
    const entry = [...view.container.querySelectorAll('[data-chat-entry]')].at(-1);
    // Nothing is on Words, so the file without Sentences is the card's to say (LOW-2).
    expect([...entry.children].map((c) => c.textContent)).toEqual([
      'No change.',
      'Yes, mb divides each word into its morphemes.',
    ]);
  });

  it('says an answer not as its schema says is no answer, with Retry (M24)', async () => {
    services.list = [ASSISTANT];
    // The verifier's repro: {} was shown as "No change."
    requests.answers.push(() => ({}));
    await open(undefined, { pick: {} });
    await wait(() => text().includes('No answer'));
    const entry = [...view.container.querySelectorAll('[data-chat-entry]')].at(-1);
    expect(entry.textContent).toBe('No answer (unreadable answer).Retry');
    expect(becomes('utt').value).toBe('');
  });

  it('says an entry that is no object as not assigned, never as no change (LOW-4)', async () => {
    services.list = [ASSISTANT];
    requests.answers.push((data) => ({
      say: '',
      asks: false,
      set: { [idOf(data, 'ft')]: 'glosses' },
      noticed: [],
    }));
    await open(undefined, { pick: {} });
    await wait(() => text().includes('1 not assigned'));
    const entry = [...view.container.querySelectorAll('[data-chat-entry]')].at(-1);
    expect(entry.textContent).toContain('ft: not assigned');
    expect(becomes('ft').value).toBe('');
  });

  it('says how many tiers are left where the request about them fails, with Retry (M24)', async () => {
    services.list = [ASSISTANT];
    // The first answer sets the sentences only, the second request fails.
    requests.answers.push(
      (data) => ({
        say: 'Fine.',
        asks: false,
        set: { [idOf(data, 'utt')]: { becomes: 'sentences' } },
        noticed: [],
      }),
      { unfilled: 'timeout' },
    );
    await open(undefined, { pick: {} });
    await wait(() => text().includes('tier assigned'));
    expect(requests.list).toHaveLength(2);
    const entry = [...view.container.querySelectorAll('[data-chat-entry]')].at(-1);
    expect(entry.querySelector('summary').textContent).toBe('1 tier assigned, 3 tiers unassigned.');
    expect([...entry.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Retry']);
  });

  describe('an assistant found after Next (a project made a moment ago)', () => {
    const { ms, times } = lookAgain;
    beforeEach(() => {
      Object.assign(lookAgain, { ms: 30, times: 1000 });
    });
    afterEach(() => {
      Object.assign(lookAgain, { ms, times });
    });

    it('says so on the Files step while none is found, and drops the line once one is', async () => {
      await open(undefined, { atFiles: true });
      expect(view.container.querySelector('[data-looking]').textContent).toBe(
        'No assistant on this project yet.',
      );
      expect(button('Next').disabled).toBe(false);
      services.list = [ASSISTANT];
      await wait(() => !view.container.querySelector('[data-looking]'));
      expect(view.container.querySelector('[data-looking]')).toBeNull();
      expect(text()).toContain('Helper');
      expect(requests.list).toHaveLength(0);
    });

    it('reads as a turn in the chat beside the screen, never the waiting view, and keeps a tier a person set', async () => {
      await open(undefined, { pick: {} });
      await onSelect(becomes('wd'), 'out');
      requests.scripted = true;
      services.list = [ASSISTANT];
      await wait(() => requests.held.length > 0);
      expect(text()).not.toContain(
        'The assistant is inspecting your files and assigning each tier to a destination in Plaid.',
      );
      expect(becomes('utt')).not.toBeNull();
      const held = requests.held.shift();
      await view.step(async () => {
        held.resolve({ kind: 'filled', answer: JSON.stringify(SPINE_ANSWER(held.data)) });
        await settle();
      });
      await wait(() => requests.held.length > 0 || text().includes('kept as you assigned'));
      while (requests.held.length) {
        const again = requests.held.shift();
        await view.step(async () => {
          again.resolve({
            kind: 'filled',
            answer: JSON.stringify({ say: '', asks: false, set: {}, noticed: [] }),
          });
          await settle();
        });
      }
      await wait(() => view.container.querySelectorAll('[data-chat-entry]').length > 0);
      expect(becomes('utt').value).toBe('sentences');
      expect(becomes('wd').value).toBe('out');
      expect(view.container.querySelectorAll('[data-chat-entry]')).toHaveLength(1);
      expect(requests.list.filter((r) => !r.data.again)).toHaveLength(1);
    });

    it('gives none to a person who chose none', async () => {
      services.list = [ASSISTANT];
      await open(undefined, { atFiles: true });
      const choice = [...view.container.querySelectorAll('select')].find((x) =>
        [...x.options].some((o) => o.textContent === 'None'),
      );
      await onSelect(choice, '');
      await press('Next');
      await wait(() => !!becomes('utt'));
      await view.step(() => new Promise((done) => setTimeout(done, 150)));
      expect(requests.list).toHaveLength(0);
    });
  });

  it('starts afresh on every Next: chat emptied, asked again, its assignments dropped, a person’s kept while the tier is there', async () => {
    services.list = [ASSISTANT];
    const NOTHING = { say: '', asks: false, set: {}, noticed: [] };
    const asked = () => requests.list.filter((r) => !r.data.again);
    const entries = () => view.container.querySelectorAll('[data-chat-entry]');
    requests.answers.push(SPINE_ANSWER);
    await open(undefined, { pick: {} });
    await wait(() => becomes('utt')?.value === 'sentences');
    await onSelect(becomes('ft'), 'out');
    expect(entries()).toHaveLength(1);
    expect(asked()).toHaveLength(1);

    // Back and Next with the same files: asked again, the person's ft kept.
    await press('Back');
    requests.answers.push({ ...NOTHING, say: 'Second look.' });
    await press('Next');
    await wait(() => asked().length === 2 && text().includes('Second look.'));
    expect(entries()).toHaveLength(1);
    expect(entries()[0].textContent).toContain('Second look.');
    expect(becomes('utt').value).toBe('');
    expect(marked()).toEqual([]);
    expect(becomes('ft').value).toBe('out');
    expect(asked()[1].data.tiers.find((x) => x.tier === 'ft').fixed).toBe(true);
    expect(asked()[1].data.tiers.find((x) => x.tier === 'utt').fixed).toBeUndefined();

    // Back, a.eaf swapped for one whose translation tier is tr: ft goes.
    await press('Back');
    const input = view.container.querySelector('input[type="file"]');
    Object.defineProperty(input, 'files', {
      value: [new File([eaf({ ft: 'tr' })], 'a.eaf')],
      configurable: true,
    });
    await view.step(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
      await settle();
    });
    requests.answers.push({ ...NOTHING, say: 'Third look.' });
    await press('Next');
    await wait(() => asked().length === 3 && text().includes('Third look.'));
    expect(entries()).toHaveLength(1);
    expect(becomes('ft')).toBeNull();
    expect(becomes('tr').value).toBe('');
    expect(asked()[2].data.tiers.some((x) => x.fixed)).toBe(false);
  });

  it('with no assistant, Next keeps a person’s assignments of tiers still there', async () => {
    await open(undefined, { pick: { utt: 'sentences' } });
    await press('Back');
    await press('Next');
    await wait(() => !!becomes('utt'));
    expect(becomes('utt').value).toBe('sentences');
    expect(requests.list).toHaveLength(0);
  });

  it('with None chosen, Next keeps the assistant’s assignments and asks nothing (MEDIUM-1)', async () => {
    services.list = [ASSISTANT];
    requests.answers.push(SPINE_ANSWER);
    await open(undefined, { pick: {} });
    await wait(() => becomes('utt')?.value === 'sentences');
    await onSelect(becomes('ft'), 'out');
    await press('Back');
    const choice = [...view.container.querySelectorAll('select')].find((x) =>
      [...x.options].some((o) => o.textContent === 'None'),
    );
    await onSelect(choice, '');
    await press('Next');
    await wait(() => !!becomes('utt'));
    await view.step(() => new Promise((done) => setTimeout(done, 150)));
    expect(requests.list.filter((r) => !r.data.again)).toHaveLength(1);
    expect(becomes('utt').value).toBe('sentences');
    expect(becomes('wd').value).toBe('words');
    expect(becomes('mb').value).toBe('morphemes');
    expect(becomes('ft').value).toBe('out');
    expect(marked()).toEqual(expect.arrayContaining(['utt', 'wd', 'mb', 'ge']));
  });

  it('the browser’s Back during the first read stops it, as Stop does (LOW-4)', async () => {
    services.list = [ASSISTANT];
    requests.hold = true;
    await open(undefined, { pick: {} });
    await wait(() => !!view.container.querySelector('[data-assistant-stop]'));
    await view.step(async () => {
      router.navigate(-1);
      await settle();
    });
    await wait(() => !!button('Next'));
    const choice = [...view.container.querySelectorAll('select')].find((x) =>
      [...x.options].some((o) => o.textContent === 'None'),
    );
    expect(choice.disabled).toBe(false);
    expect(button('Next').disabled).toBe(false);
    // Next asks again, from a clean start.
    await press('Next');
    await wait(() => requests.list.length === 2);
    expect(requests.list).toHaveLength(2);
    expect(view.container.querySelector('[data-assistant-stop]')).not.toBeNull();
  });

  it('Stop ends the first read and sets nothing', async () => {
    services.list = [ASSISTANT];
    requests.hold = true;
    await open(undefined, { pick: {} });
    await wait(() => !!view.container.querySelector('[data-assistant-stop]'));
    await click(view.container.querySelector('[data-assistant-stop]'));
    await wait(() => !!becomes('utt'));
    expect(becomes('utt').value).toBe('');
    expect(marked()).toEqual([]);
    expect(text()).toContain('Stopped. Nothing assigned.');
  });

  it('reads the first of two files of one name in an upload and says why the other is not read (L4)', async () => {
    await open([new File([eaf()], 'a.eaf'), new File([eaf()], 'a.eaf')], { atFiles: true });
    expect(text()).toContain('Another file has this name.');
    await press('Next');
    await wait(() => !!becomes('utt'));
    for (const [tier, value] of Object.entries(SPINE)) await onSelect(becomes(tier), value);
    await wait(() => !!importButton() && !importButton().disabled);
    expect(importButton().textContent).toContain('Import 1 document');
  });
});

// Two speakers' turns overlapping and a word tier of no speaker, no link
// (the reviewer's M1), and a translation of Ana's.
const turns = () => `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="4000"/><TIME_SLOT TIME_SLOT_ID="t3" TIME_VALUE="1000"/><TIME_SLOT TIME_SLOT_ID="t4" TIME_VALUE="2000"/><TIME_SLOT TIME_SLOT_ID="t5" TIME_VALUE="1200"/><TIME_SLOT TIME_SLOT_ID="t6" TIME_VALUE="1800"/></TIME_ORDER>
<TIER TIER_ID="tx@Ana" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>uno dos</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="tx@Ben" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="b1" TIME_SLOT_REF1="t3" TIME_SLOT_REF2="t4"><ANNOTATION_VALUE>tres</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="words" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="w1" TIME_SLOT_REF1="t5" TIME_SLOT_REF2="t6"><ANNOTATION_VALUE>dos</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="meta" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="d1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>a title</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
</ANNOTATION_DOCUMENT>`;
// A tier's speaker: quiet text that opens a box, or the box while open.
const speakerButton = (tier) =>
  view.container.querySelector(`button[data-speaker-open][title="Speaker of ${tier}"]`);
const speakerBox = (tier) => view.container.querySelector(`input[aria-label="Speaker of ${tier}"]`);
const speakerOf = (tier) => {
  if (speakerBox(tier)) return speakerBox(tier).value;
  const b = speakerButton(tier);
  return b ? (b.getAttribute('aria-label').split(': ')[1] ?? '') : null;
};
const type = (box, value) =>
  view.step(async () => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), 'value').set;
    setter.call(box, value);
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
  });
const enter = (box) =>
  view.step(async () => {
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settle();
  });
// Typed, then Enter, which sets it.
const setSpeaker = async (tier, value) => {
  if (!speakerBox(tier)) await click(speakerButton(tier));
  await type(speakerBox(tier), value);
  await enter(speakerBox(tier));
};
const TURNS = { 'tx@': 'sentences', words: 'words' };

describe('a tier’s speaker on the screen', () => {
  it('shows each tier’s speaker in a box where a speaker means something, and none elsewhere', async () => {
    await open([new File([turns()], 't.eaf')], { pick: TURNS });
    await wait(() => !!speakerButton('words'));
    expect(speakerOf('tx@Ana')).toBe('Ana');
    expect(speakerOf('tx@Ben')).toBe('Ben');
    expect(speakerOf('words')).toBe('');
    expect(speakerButton('tx@Ana').getAttribute('aria-label')).toBe('Speaker of tx@Ana: Ana');
    // None: the quiet word Speaker, which opens the box.
    expect(speakerButton('words').textContent).toBe('Speaker');
    await click(speakerButton('words'));
    expect(speakerBox('words').placeholder).toBe('Speaker');
    expect(document.activeElement).toBe(speakerBox('words'));
    // A speaker of the file's: its name shows in the box while empty.
    await click(speakerButton('tx@Ana'));
    expect(speakerBox('tx@Ana').placeholder).toBe('Ana');
    // Unassigned, then a document field, then left out: no box.
    expect(speakerButton('meta')).toBeNull();
    await onSelect(becomes('meta'), 'onDocument');
    expect(speakerButton('meta')).toBeNull();
    await onSelect(becomes('meta'), 'out');
    expect(speakerButton('meta')).toBeNull();
    expect(
      view.container.querySelector('[data-choices-help] [data-speaker-help]').textContent,
    ).toMatch(/^Speaker: /);
  });

  it('places the words of a tier given a speaker on that speaker’s sentence, and lists the speakers at once', async () => {
    await open([new File([turns()], 't.eaf')], { pick: { ...TURNS, meta: 'out' } });
    await wait(() => !!speakerButton('words'));
    const card = () => view.container.querySelector('#import-card').parentElement.textContent;
    await wait(() => card().includes('speakers: Ana, Ben'));
    // No speaker: the word is in Ben's shorter turn, his line kept as a field.
    await wait(() => preview().textContent.includes('dos'));
    await setSpeaker('words', 'Ana');
    expect(speakerOf('words')).toBe('Ana');
    // Typing sets nothing until Enter: the import is not worked out per key.
    await click(speakerButton('tx@Ana'));
    await type(speakerBox('tx@Ana'), 'Ana López');
    await settle();
    expect(card()).toContain('speakers: Ana, Ben');
    await enter(speakerBox('tx@Ana'));
    await wait(() => card().includes('speakers: Ana López, Ben'));
    expect(speakerOf('tx@Ana')).toBe('Ana López');
    // The words given Ana are renamed with her, and stay on her sentence.
    expect(speakerOf('words')).toBe('Ana López');
    await wait(() => !preview().textContent.includes('dos'));
    // The setting is now the person's, and its speaker stays when it changes.
    await onSelect(becomes('words'), 'onSentence');
    await onSelect(becomes('words'), 'words');
    expect(speakerOf('words')).toBe('Ana López');
    // Emptied, Ana's box puts the file's name back, on every line.
    await setSpeaker('tx@Ana', '');
    await wait(() => card().includes('speakers: Ana, Ben'));
    expect([speakerOf('tx@Ana'), speakerOf('words')]).toEqual(['Ana', 'Ana']);
  });

  it('renames a speaker on every tier line at once, and the speaker’s timed values stay on its sentences (the review’s repro)', async () => {
    // tx@Ana 0 to 4000, tx@Ben 1000 to 2000, ft@Ana 1200 to 1800, unlinked.
    const repro = turns()
      .replace(
        '<TIER TIER_ID="words" LINGUISTIC_TYPE_REF="utt">',
        '<TIER TIER_ID="ft@Ana" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="f1" TIME_SLOT_REF1="t5" TIME_SLOT_REF2="t6"><ANNOTATION_VALUE>two</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>\n<TIER TIER_ID="words" LINGUISTIC_TYPE_REF="utt">',
      )
      .replace(/<TIER TIER_ID="words"[\s\S]*?<\/TIER>\n/, '');
    await open([new File([repro], 't.eaf')], {
      pick: { 'tx@': 'sentences', 'ft@': 'onSentence', meta: 'out' },
    });
    await wait(() => !!speakerButton('ft@Ana'));
    await wait(() => preview().textContent.includes('two'));
    await setSpeaker('tx@Ana', 'Ana López');
    await wait(() => speakerOf('ft@Ana') === 'Ana López');
    expect([speakerOf('tx@Ana'), speakerOf('tx@Ben'), speakerOf('ft@Ana')]).toEqual([
      'Ana López',
      'Ben',
      'Ana López',
    ]);
    // Ana's sentence still holds "two", and Ben's does not.
    await wait(() => preview().textContent.includes('two'));
    await click(view.container.querySelector('button[aria-label="Show next sentence"]'));
    await wait(() => preview().textContent.includes('tres'));
    expect(preview().textContent).not.toContain('two');
  });
});

describe('speaker edits after a rename (round 19)', () => {
  const card = () => view.container.querySelector('#import-card').parentElement.textContent;

  it('keeps a tier given the name a renamed speaker shows on that speaker through the next rename (MEDIUM-1)', async () => {
    await open([new File([turns()], 't.eaf')], {
      pick: { 'tx@': 'sentences', words: 'onSentence', meta: 'out' },
    });
    await wait(() => !!speakerButton('words'));
    await setSpeaker('tx@Ana', 'Ana López');
    await wait(() => speakerOf('tx@Ana') === 'Ana López');
    // The name the screen shows for Ana, typed for the words.
    await setSpeaker('words', 'Ana López');
    await setSpeaker('tx@Ana', 'Ana L.');
    await wait(() => card().includes('speakers: Ana L., Ben'));
    expect([speakerOf('tx@Ana'), speakerOf('words')]).toEqual(['Ana L.', 'Ana L.']);
  });

  it('renames a merged speaker whole from either tier, and an emptied box parts it (LOW-3)', async () => {
    await open([new File([turns()], 't.eaf')], { pick: { ...TURNS, meta: 'out' } });
    await wait(() => !!speakerButton('tx@Ben'));
    await setSpeaker('tx@Ben', 'Ana');
    await wait(() => card().includes('speakers: Ana'));
    await setSpeaker('tx@Ben', 'Anabel');
    await wait(() => speakerOf('tx@Ana') === 'Anabel');
    expect([speakerOf('tx@Ana'), speakerOf('tx@Ben')]).toEqual(['Anabel', 'Anabel']);
    await setSpeaker('tx@Ana', '');
    await wait(() => card().includes('speakers: Ana, Ben'));
    expect([speakerOf('tx@Ana'), speakerOf('tx@Ben')]).toEqual(['Ana', 'Ben']);
  });

  it('imports on the first press with a box still open, what was typed assigned first (LOW-2)', async () => {
    await open([new File([turns()], 't.eaf')], { pick: { ...TURNS, meta: 'out' } });
    await wait(() => !!speakerButton('tx@Ben'));
    await click(speakerButton('tx@Ben'));
    await type(speakerBox('tx@Ben'), 'Benito');
    // The press: the box loses the focus, then the click lands. The wait
    // for the build between them is useOnceBuilt's (screenState.test.jsx),
    // and the e2e's import-elan-speaker-edits.spec.js.
    await view.step(async () => speakerBox('tx@Ben').blur());
    expect(importButton().disabled).toBe(false);
    await click(importButton());
    await wait(() => plans.length > 0);
    expect(plans).toHaveLength(1);
    // Planned from the build with what was typed.
    expect(plans[0].speakers).toEqual(['Ana', 'Benito']);
    expect(speakerOf('tx@Ben')).toBe('Benito');
  });

  it('keeps what a box held when the browser’s Back takes the screen away (LOW-1)', async () => {
    await open([new File([turns()], 't.eaf')], { pick: { ...TURNS, meta: 'out' } });
    await wait(() => !!speakerButton('tx@Ben'));
    await click(speakerButton('tx@Ben'));
    await type(speakerBox('tx@Ben'), 'Benny');
    await view.step(async () => {
      router.navigate(-1);
      await settle();
    });
    await wait(() => !speakerBox('tx@Ben'));
    await press('Next');
    await wait(() => !!speakerButton('tx@Ben'));
    expect(speakerOf('tx@Ben')).toBe('Benny');
  });
});

describe('the field of the lines kept from rebuilt sentences', () => {
  it('shows a field box on a Sentences tier only while some of its sentences are rebuilt, and keeps the name typed', async () => {
    await open([new File([turns()], 't.eaf')], { pick: { ...TURNS, meta: 'out' } });
    // Ben's turn is made of the word "dos", his line "tres" kept as a field.
    await wait(() => !!nameBox('tx@'));
    expect(nameBox('tx@').value).toBe('tx');
    await type(nameBox('tx@'), 'Typed line');
    expect(nameBox('tx@').value).toBe('Typed line');
    await enter(nameBox('tx@'));
    // Ben's turn shown: its kept line under the name typed.
    await click(view.container.querySelector('button[aria-label="Show next sentence"]'));
    await wait(() => preview().textContent.includes('Typed line'));
    expect(preview().textContent).toContain('Typed linetres');
    await onSelect(becomes('words'), 'onSentence');
    await onSelect(becomes('words'), 'words');
    expect(nameBox('tx@').value).toBe('Typed line');
    // The word Ana's: nothing rebuilt, no box.
    await setSpeaker('words', 'Ana');
    await wait(() => !nameBox('tx@'));
    expect(nameBox('tx@')).toBeNull();
  });
});

describe('a tier’s speaker and the assistant', () => {
  it('shows the assistant each tier’s speaker, applies one it sets, and never one a person set', async () => {
    services.list = [ASSISTANT];
    requests.answers.push((data) => ({
      say: 'Fine.',
      asks: false,
      set: {
        [idOf(data, 'tx@')]: { becomes: 'sentences' },
        [idOf(data, 'words')]: { becomes: 'words', speaker: 'Ben' },
        [idOf(data, 'meta')]: { becomes: 'leave out' },
      },
      rename: { Ben: 'Ben Ortiz' },
      noticed: [],
    }));
    await open([new File([turns()], 't.eaf')], { pick: {} });
    await wait(() => !!speakerButton('words'));
    const first = requests.list[0];
    expect(first.data.speakers).toEqual([
      { speaker: 'Ana', name: 'Ana' },
      { speaker: 'Ben', name: 'Ben' },
    ]);
    expect(first.data.tiers.find((x) => x.tier === 'words').speaker).toBe('');
    // Its rename on every line, the words given Ben renamed with him.
    expect([speakerOf('tx@Ben'), speakerOf('words')]).toEqual(['Ben Ortiz', 'Ben Ortiz']);
    expect(text()).toContain('words: speaker Ben');
    expect(text()).toContain('Speaker Ben renamed to Ben Ortiz');
    // A person's speaker, then the assistant asked to change it: kept.
    await setSpeaker('words', 'Ana');
    requests.answers.push((data) => ({
      say: 'Ben.',
      asks: false,
      set: { [idOf(data, 'words')]: { becomes: 'words', speaker: 'Ben' } },
      noticed: [],
    }));
    const box = view.container.querySelector('input[aria-label="Reply"]');
    await type(box, 'words are Ben’s');
    await press('Send');
    await wait(() => text().includes('kept as you assigned'));
    expect(speakerOf('words')).toBe('Ana');
    expect(requests.list.at(-1).data.tiers.find((x) => x.tier === 'words')).toMatchObject({
      fixed: true,
      speaker: 'Ana',
    });
  });
});

describe('a tier’s boxes', () => {
  const focus = (el) =>
    view.step(async () => {
      el.focus();
      el.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      await settle();
    });
  const blur = (el) =>
    view.step(async () => {
      el.blur();
      await settle();
    });

  it('keeps an emptied field name until the box loses the focus, and sets a name trimmed (M17)', async () => {
    await open();
    await wait(() => !!nameBox('ft'));
    const before = nameBox('ft').value;
    await focus(nameBox('ft'));
    await type(nameBox('ft'), '');
    expect(nameBox('ft').value).toBe('');
    await type(nameBox('ft'), '  Free  ');
    await blur(nameBox('ft'));
    expect(nameBox('ft').value).toBe('Free');
    await focus(nameBox('ft'));
    await type(nameBox('ft'), '   ');
    expect(nameBox('ft').value).toBe('   ');
    await blur(nameBox('ft'));
    expect(nameBox('ft').value).toBe(before);
  });

  it('drops a tier’s speaker when it is left out, so none comes back with a setting (M15)', async () => {
    await open([new File([turns()], 't.eaf')], { pick: TURNS });
    await wait(() => !!speakerButton('words'));
    await setSpeaker('words', 'Ana');
    expect(speakerOf('words')).toBe('Ana');
    await onSelect(becomes('words'), 'out');
    await onSelect(becomes('words'), 'words');
    expect(speakerOf('words')).toBe('');
  });

  it('puts back the value from before the edit on Escape, in the speaker box and the field name box (H-ACCESS-3)', async () => {
    const escape = (box) =>
      view.step(async () => {
        box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await settle();
      });
    await open([new File([turns()], 't.eaf')], { pick: TURNS });
    await wait(() => !!speakerButton('words'));
    await click(speakerButton('words'));
    await type(speakerBox('words'), 'Zeno');
    await escape(speakerBox('words'));
    expect(speakerBox('words')).toBeNull();
    expect(speakerOf('words')).toBe('');
    await onSelect(becomes('meta'), 'onSentence');
    await wait(() => !!nameBox('meta'));
    const before = nameBox('meta').value;
    await focus(nameBox('meta'));
    await type(nameBox('meta'), 'Note X');
    await escape(nameBox('meta'));
    expect(nameBox('meta').value).toBe(before);
    await blur(nameBox('meta'));
    expect(nameBox('meta').value).toBe(before);
  });

  it('gives a tier its field name back after another setting (H-SETTINGS-4)', async () => {
    await open();
    await wait(() => !!nameBox('ft'));
    await focus(nameBox('ft'));
    await type(nameBox('ft'), 'Comment');
    await blur(nameBox('ft'));
    await onSelect(becomes('ft'), 'out');
    await onSelect(becomes('ft'), 'onSentence');
    await wait(() => !!nameBox('ft'));
    expect(nameBox('ft').value).toBe('Comment');
  });

  it('gives the focus back to the speaker’s button on Enter (M48)', async () => {
    await open([new File([turns()], 't.eaf')], { pick: TURNS });
    await wait(() => !!speakerButton('words'));
    await click(speakerButton('words'));
    await view.step(async () => {
      speakerBox('words').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
      await settle();
    });
    expect(speakerBox('words')).toBeNull();
    expect(document.activeElement).toBe(speakerButton('words'));
  });
});

describe('a tier’s menu and the keyboard', () => {
  // A choice as the browser makes it: the event before it, then the change.
  const pick = (el, value, before) =>
    view.step(async () => {
      el.focus();
      el.dispatchEvent(before);
      el.value = value;
      el.dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
    });

  it('keeps the focus on a menu changed by a key, so the next key changes only that tier (H-SCREEN-1)', async () => {
    await open(undefined, { pick: {} });
    // A pick with the pointer hands the focus on to the next tier unassigned.
    await pick(becomes('utt'), 'sentences', new Event('pointerdown', { bubbles: true }));
    expect(document.activeElement).toBe(becomes('wd'));
    // A key keeps the focus on wd, though mb below it is still unassigned.
    const ft = becomes('ft').value;
    await pick(becomes('wd'), 'words', new KeyboardEvent('keydown', { key: 'w', bubbles: true }));
    expect(becomes('wd').value).toBe('words');
    expect(document.activeElement).toBe(becomes('wd'));
    expect(becomes('mb').value).toBe('');
    expect(becomes('ft').value).toBe(ft);
  });

  it('gives the focus to the first unassigned tier after Next with no assistant (H-ACCESS-2)', async () => {
    await open(undefined, { pick: {} });
    await wait(() => document.activeElement === becomes('utt'));
    expect(document.activeElement).toBe(becomes('utt'));
  });

  it('keeps the settings column in view only from a small screen’s width up, so a phone can scroll the values into view (H-ACCESS-5)', async () => {
    await open();
    const cell = becomes('wd').closest('[data-row-key] > div:last-child');
    expect(cell.className.split(' ')).toContain('sm:sticky');
    expect(cell.className.split(' ')).not.toContain('sticky');
  });

  it('lists Assign first in an unassigned tier’s menu, so ArrowUp from it changes nothing (H-ACCESS-1)', async () => {
    await open(undefined, { pick: {} });
    const options = [...becomes('wd').querySelectorAll('option')];
    expect(options[0].value).toBe('');
    expect(options[0].disabled).toBe(true);
  });
});

describe('leaving the import', () => {
  afterEach(() => {
    delete window.navigation;
  });

  it('closes the question when the import is left without it, as by a second Back (LOW-1)', async () => {
    window.navigation = new EventTarget();
    await open(undefined, { atFiles: true, confirms: true });
    const back = Object.assign(new Event('navigate', { cancelable: true }), {
      navigationType: 'traverse',
      destination: { url: 'http://localhost/projects/p1', key: 'k' },
    });
    await view.step(async () => {
      window.navigation.dispatchEvent(back);
      await settle();
    });
    expect(back.defaultPrevented).toBe(true);
    expect(document.body.textContent).toContain('Leave import?');
    // The second Back, which the browser lets through.
    await view.step(async () => {
      router.navigate('/projects/p1');
      await settle();
    });
    expect(view.container.querySelector('[data-project-page]')).not.toBeNull();
    await wait(() => !document.body.textContent.includes('Leave import?'));
    expect(document.body.textContent).not.toContain('Leave import?');
  });
});

describe('the Files step', () => {
  it('lists recordings chosen with no annotation file, Next off (L12)', async () => {
    await open([new File(['RIFF'], 'session.wav', { type: 'audio/wav' })], { atFiles: true });
    expect(text()).toContain('session.wav');
    expect(text()).toContain('no annotation file names this recording');
    expect(text()).not.toContain('Drop all your annotation files');
    expect(button('Next').disabled).toBe(true);
  });

  it('offers the Media file box where a file names a recording not chosen (M31)', async () => {
    const named = eaf().replace(
      '<HEADER TIME_UNITS="milliseconds"/>',
      '<HEADER TIME_UNITS="milliseconds"><MEDIA_DESCRIPTOR MEDIA_URL="file:///a.wav" MIME_TYPE="audio/x-wav"/></HEADER>',
    );
    await open([new File([named], 'a.eaf')], { atFiles: true });
    expect(text()).toContain('Keep each recording’s file name in a Media file field');
  });
});

// A file whose top tier holds only each sentence's number, the words under
// it, as ELAN makes it from a FLEx text (test/numberedEaf.js).
describe('the ELAN import of a file whose top tier holds sentence numbers', () => {
  const N = NUMBERED;
  const file = () => new File([numberedEaf()], 'n.eaf');
  const FIELDS = {
    [N.translation]: 'onSentence',
    [N.words]: 'words',
    [N.pos]: 'onWord',
    [N.morphemes]: 'morphemes',
    [N.glosses]: 'glosses',
  };
  const card = () => view.container.querySelector('[data-without-sentences]');
  const tipOf = async (el) => {
    await view.step(async () => {
      el.dispatchEvent(new MouseEvent('pointermove', { bubbles: true }));
      await settle();
    });
    const said = document.querySelector(OPEN_TIP)?.textContent ?? null;
    await view.step(async () => {
      el.dispatchEvent(
        new MouseEvent('pointerout', { bubbles: true, relatedTarget: document.body }),
      );
      await settle();
    });
    return said;
  };
  const box = (tier, value) =>
    [...view.container.querySelectorAll(`[data-drawn-tier="${tier}"] [data-annotation]`)].find(
      (b) => b.textContent === value,
    );

  it('names on the card the tier the words lie under, and imports once it is assigned to Sentences', async () => {
    await open([file()], { first: N.words, pick: { ...FIELDS, [N.number]: 'out' } });
    expect(card().textContent).toBe(
      `No tier is assigned to Sentences in n.eaf. The words are under ${N.number}. Assign it to Sentences.`,
    );
    expect(importButton().disabled).toBe(true);
    // Each gray value says why: the number tier is left out.
    expect(await tipOf(box(N.number, '1'))).toBe('1Tier left out.');
    expect(await tipOf(box(N.words, 'ren'))).toBe(`renNot imported: ${N.number} is left out.`);
    expect(await tipOf(box(N.translation, 'the houses are near'))).toBe(
      `the houses are nearNot imported: ${N.number} is left out.`,
    );
    expect(await tipOf(box(N.glosses, 'house'))).toBe(
      `houseNot imported: ${N.number} is left out.`,
    );
    await onSelect(becomes(N.number), 'sentences');
    await wait(() => !card() && !importButton().disabled);
    expect(card()).toBeNull();
    expect(importButton().disabled).toBe(false);
    expect(preview().textContent).toContain('tavi');
    expect(view.container.querySelectorAll('[data-annotation][data-why]')).toHaveLength(0);
  });

  it('names no tier while nothing is on Words, and says a value under the number tier left out is so', async () => {
    await open([file()], { first: N.words, pick: { [N.number]: 'out' } });
    // Every tier under it is left out with it: no tier on Words to name.
    expect(card().textContent).toBe('No tier is assigned to Sentences in n.eaf.');
    expect(view.container.querySelector('[data-words-under]')).toBeNull();
    // The fold of the tiers left out with it opens them to assign.
    const fold = [...view.container.querySelectorAll('button[aria-expanded]')].find((b) =>
      b.textContent.includes('5 tiers left out'),
    );
    expect(fold.textContent).toContain('parent tier left out');
    await click(fold);
    await onSelect(becomes(N.words), 'words');
    // The tiers under the words are unassigned now: the card waits for them.
    expect(card()).toBeNull();
    expect(await tipOf(box(N.words, 'ren'))).toBe(`renNot imported: ${N.number} is left out.`);
  });

  it('says a value under the number tier unassigned is so', async () => {
    await open([file()], { first: N.words, pick: { [N.words]: 'words' } });
    expect(await tipOf(box(N.words, 'ren'))).toBe(`renNot imported: ${N.number} is unassigned.`);
  });

  describe('with an assistant', () => {
    const idOf = (data, tier) => data.tiers.find((x) => x.tier === tier).id;
    const answerOf = (data, given) => ({
      say: '',
      asks: false,
      set: Object.fromEntries(
        Object.entries(given).map(([tier, becomes]) => [
          idOf(data, tier),
          { becomes, ...(becomes.startsWith('on every') ? { name: tier } : {}) },
        ]),
      ),
      noticed: [],
    });
    const FIRST = {
      [N.number]: 'leave out',
      [N.translation]: 'on every sentence',
      [N.words]: 'words',
      [N.pos]: 'on every word',
      [N.morphemes]: 'morphemes',
      [N.glosses]: 'glosses',
    };
    const entry = () => [...view.container.querySelectorAll('[data-chat-entry]')].at(-1);

    it('asks once more where its answer leaves no tier on Sentences, the data naming the tier the words lie under', async () => {
      services.list = [ASSISTANT];
      requests.answers.push(
        (data) => answerOf(data, FIRST),
        (data) => answerOf(data, { [N.number]: 'sentences' }),
      );
      await open([file()], { first: N.words, pick: {} });
      await wait(() => !!entry());
      expect(requests.list).toHaveLength(2);
      const [first, second] = requests.list.map((r) => r.data);
      expect(first.noSentences).toBeUndefined();
      expect(first.tiers.find((x) => x.tier === N.words).under).toEqual([N.number]);
      const number = idOf(second, N.number);
      expect(second.noSentences).toEqual([
        { pattern: second.tiers.map((x) => x.id), wordsUnder: [number] },
      ]);
      expect(second.again).toContain(number);
      expect(becomes(N.number).value).toBe('sentences');
      expect(card()).toBeNull();
      await wait(() => !importButton().disabled);
      expect(importButton().disabled).toBe(false);
      expect(view.container.querySelectorAll('[data-annotation][data-why]')).toHaveLength(0);
      expect(entry().querySelector('summary').textContent).toBe('6 tiers assigned.');
    });

    it('never asks a third time, and says the files left with no tier on Sentences', async () => {
      services.list = [ASSISTANT];
      requests.answers.push(
        (data) => answerOf(data, FIRST),
        () => ({ say: '', asks: false, set: {}, noticed: [] }),
        () => ({ say: '', asks: false, set: {}, noticed: [] }),
      );
      await open([file()], { first: N.words, pick: {} });
      await wait(() => !!entry());
      await view.step(settle);
      expect(requests.list).toHaveLength(2);
      expect(entry().querySelector('summary').textContent).toBe(
        '6 tiers assigned, no tier assigned to Sentences in 1 file.',
      );
      expect(becomes(N.number).value).toBe('out');
      expect(card().textContent).toContain(
        `The words are under ${N.number}. Assign it to Sentences.`,
      );
    });

    // The entry's lines, a list under a triangle by its total.
    const parts = () =>
      [...entry().children].map((c) => (c.querySelector('summary') ?? c).textContent);
    const reply = async (words) => {
      const box = view.container.querySelector('input[aria-label="Reply"]');
      await view.step(async () => {
        const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), 'value').set;
        setter.call(box, words);
        box.dispatchEvent(new Event('input', { bubbles: true }));
        await settle();
      });
      await press('Send');
    };

    it('says the tier the second answer assigned as it was before the turn, never as the first answer left it (LOW-1)', async () => {
      services.list = [ASSISTANT];
      requests.answers.push(
        (data) => answerOf(data, FIRST),
        (data) => answerOf(data, { [N.number]: 'sentences' }),
      );
      await open([file()], { first: N.words, pick: {} });
      await wait(() => !!entry());
      const lines = [...entry().querySelectorAll('li')].map((li) => li.textContent);
      expect(lines).toContain(`${N.number} → Sentences`);
      expect(lines.filter((l) => l.startsWith(N.number))).toHaveLength(1);
    });

    it('shows the second answer’s sentence, and no change where it set a tier back as it was (H-ASSISTANT-2)', async () => {
      services.list = [ASSISTANT];
      requests.answers.push((data) => answerOf(data, { ...FIRST, [N.number]: 'sentences' }));
      await open([file()], { first: N.words, pick: {} });
      await wait(() => !!entry());
      requests.answers.push(
        (data) => ({ ...answerOf(data, { [N.number]: 'leave out' }), say: 'I left it out.' }),
        (data) => ({ ...answerOf(data, { [N.number]: 'sentences' }), say: 'It is the sentences.' }),
      );
      await reply('Leave out the numbers tier please');
      await wait(() => text().includes('It is the sentences.'));
      expect(becomes(N.number).value).toBe('sentences');
      expect(parts()).toEqual(['No change.', 'I left it out.', 'It is the sentences.']);
    });

    it('counts a tier once where the second answer’s change of it is refused (H-ASSISTANT-4)', async () => {
      services.list = [ASSISTANT];
      requests.answers.push(
        (data) => answerOf(data, FIRST),
        (data) => answerOf(data, { [N.number]: 'sentences', [N.translation]: 'glosses' }),
      );
      await open([file()], { first: N.words, pick: {} });
      await wait(() => !!entry());
      expect(entry().querySelector('summary').textContent).toBe('6 tiers assigned.');
      expect(entry().textContent).not.toContain('not assigned');
      expect(becomes(N.translation).value).toBe('onSentence');
    });

    it('says the second request got no answer, with Retry, where only Sentences was missing (H-ASSISTANT-1)', async () => {
      services.list = [ASSISTANT];
      requests.answers.push((data) => answerOf(data, FIRST), { unfilled: 'busy' });
      await open([file()], { first: N.words, pick: {} });
      await wait(() => !!entry());
      expect(parts()).toEqual([
        '6 tiers assigned, no tier assigned to Sentences in 1 file.',
        'No answer when asked again (assistant busy).',
        'Retry',
      ]);
    });

    it('shows the words a model wrote on the second request, with Retry (H-ASSISTANT-3)', async () => {
      services.list = [ASSISTANT];
      const said = 'Is the numbered tier really the sentences? Its values are only numbers.';
      requests.answers.push((data) => ({ ...answerOf(data, FIRST), say: 'Set.' }), {
        unfilled: 'empty',
        said,
      });
      await open([file()], { first: N.words, pick: {} });
      await wait(() => !!entry());
      expect(parts()).toEqual([
        '6 tiers assigned, no tier assigned to Sentences in 1 file.',
        'Set.',
        said,
        'Retry',
      ]);
      // The model sees what it wrote.
      requests.answers.push(() => ({ say: '', asks: false, set: {}, noticed: [] }));
      await reply('yes');
      await wait(() => requests.list.length > 2);
      expect(requests.list[2].data.conversation[0].say).toBe(`Set. ${said}`);
    });

    it('says a first read that wrote words and assigned nothing assigned nothing, with Retry (RP42 F2)', async () => {
      services.list = [ASSISTANT];
      requests.answers.push({ unfilled: 'empty', said: 'OK.' });
      await open([file()], { first: N.words, pick: {} });
      await wait(() => !!entry());
      expect(parts()).toEqual(['No change, 6 tiers unassigned.', 'OK.', 'Retry']);
    });

    it('asks no second time for a file with no tier the words lie under (LOW-2)', async () => {
      const blank = new File(
        [
          `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/></TIME_ORDER>
<TIER TIER_ID="other" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE></ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
</ANNOTATION_DOCUMENT>`,
        ],
        'o.eaf',
      );
      services.list = [ASSISTANT];
      requests.answers.push((data) => answerOf(data, { ...FIRST, [N.number]: 'sentences' }));
      await open([file(), blank], { first: N.words, pick: {} });
      await wait(() => !!entry());
      await view.step(settle);
      expect(requests.list).toHaveLength(1);
      expect(parts()).toEqual(['6 tiers assigned.']);
    });

    it('never changes a person’s Leave out on the number tier', async () => {
      services.list = [ASSISTANT];
      await open([file()], { first: N.words, pick: {} });
      // No answer queued: the first read failed and left every tier.
      await wait(() => !!view.container.querySelector('input[aria-label="Reply"]'));
      await onSelect(becomes(N.number), 'out');
      requests.answers.push(
        (data) => answerOf(data, { ...FIRST, [N.number]: 'sentences' }),
        (data) => answerOf(data, { [N.number]: 'sentences' }),
      );
      const before = requests.list.length;
      const reply = view.container.querySelector('input[aria-label="Reply"]');
      await view.step(async () => {
        const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(reply), 'value').set;
        setter.call(reply, 'go on');
        reply.dispatchEvent(new Event('input', { bubbles: true }));
        await settle();
      });
      await press('Send');
      await wait(() => text().includes('kept as you assigned'));
      expect(becomes(N.number).value).toBe('out');
      const asked = requests.list.slice(before).map((r) => r.data);
      expect(asked).toHaveLength(2);
      // The second request may not set the number tier, which the person set.
      expect(asked[1].again).not.toContain(idOf(asked[1], N.number));
      expect(asked[1].noSentences[0].wordsUnder).toEqual([idOf(asked[1], N.number)]);
    });
  });
});

describe('while the import runs, and while files are read', () => {
  it('stays on the run where the address goes back to the Files step, and a link asks first', async () => {
    await open(undefined, { confirms: true });
    let go;
    held.project = new Promise((resolve) => (go = resolve));
    await click(importButton());
    await wait(() => !!button('Stop'));
    await view.step(async () => {
      router.navigate('/projects/p1/import-elan');
      await settle();
    });
    expect(button('Stop')).toBeTruthy();
    expect(view.container.querySelector('#elan-files-heading')).toBeNull();
    const link = document.createElement('a');
    link.href = `${window.location.origin}/projects/p1`;
    document.body.append(link);
    await click(link);
    expect(document.body.textContent).toContain(
      'The import continues. Its result will not be shown.',
    );
    await click(
      [...document.body.querySelectorAll('button')].find((b) => b.textContent === 'Cancel'),
    );
    link.remove();
    await view.step(async () => {
      go();
      await settle();
    });
    await wait(() => plans.length > 0);
  });

  it('takes a recording chosen again under one name in place of the first, and both of one choice', async () => {
    const wav = (bytes) => new File([new Uint8Array(bytes)], 'other.wav', { type: 'audio/wav' });
    const rows = () => text().split('other.wav').length - 1;
    await open([new File([eaf()], 'a.eaf'), wav(1000)], { atFiles: true });
    await wait(() => rows() === 1);
    await chooseAgain([wav(2000)]);
    expect(rows()).toBe(1);
    expect(text()).toContain('2.0 KB');
    expect(text()).not.toContain('1.0 KB');
    await chooseAgain([wav(3000), wav(4000)]);
    expect(rows()).toBe(2);
  });

  it('reads one choice of files at a time', async () => {
    await open(undefined, { atFiles: true });
    let read;
    const slow = new File([eaf()], 'b.eaf');
    const held = new Promise((resolve) => (read = resolve));
    const whole = slow.arrayBuffer.bind(slow);
    slow.arrayBuffer = () => held.then(whole);
    const text0 = slow.text.bind(slow);
    slow.text = () => held.then(text0);
    const input = view.container.querySelector('input[type="file"]');
    const choose = (files) =>
      view.step(async () => {
        Object.defineProperty(input, 'files', { value: files, configurable: true });
        input.dispatchEvent(new Event('change', { bubbles: true }));
        await settle();
      });
    await choose([slow]);
    expect(text()).toContain('Reading files…');
    expect(button('Add files')).toBeFalsy();
    await choose([new File([eaf()], 'c.eaf')]);
    await view.step(async () => {
      read();
      await settle();
    });
    await wait(() => text().includes('b.eaf'));
    expect(text()).not.toContain('c.eaf');
    expect(button('Add files')).toBeTruthy();
  });

  it('lays the drawing and the preview out by the whole document, not the first letter shown', async () => {
    const file = timedEaf([
      [
        'tx',
        [
          ['a1', 0, 1000, 'OK שלום'],
          ['a2', 1000, 2000, 'שלום עולם טוב'],
        ],
      ],
    ]);
    await open([new File([file], 'a.eaf')], { pick: { tx: 'sentences' } });
    expect(stepper()).toBe('Sentence 1 of 2');
    expect(preview().querySelector('ol').getAttribute('dir')).toBe('rtl');
  });
});
