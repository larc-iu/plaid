import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { serviceCache } from '@ui/components/assistant/jobs.js';

// The ELAN import on made-up files: the files, then one screen with the file
// drawn as ELAN shows it, a Becomes control on each tier's row, the same
// stretch as Plaid will show it, and the Import card. With a faked assistant:
// its turn on arrival sets rows and marks them, the chat says what it set, a
// person's change takes the mark away, a failed turn leaves the table, and
// Stop ends a turn. Nothing is imported: the plan stops the run.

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
// The files an earlier import brought in, by name.
const prior = vi.hoisted(() => ({ names: [], metadata: {} }));
const auth = vi.hoisted(() => ({
  client: {
    server: { limits: async () => null },
    projects: { get: async () => ({ id: 'p1', name: 'Corpus' }) },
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
    plans.push(options);
    throw new Error('planned');
  },
}));
vi.mock('../../../import/stamps', async (real) => ({
  ...(await real()),
  priorImports: async () => ({
    find: (name) =>
      prior.names.includes(name)
        ? { id: `d-${name}`, name, metadata: prior.metadata[name] ?? null }
        : null,
  }),
  rereadPriorImports: () => {},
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

// Sentences `utt` of three words `wd`, morphemes `mb` with glosses `ge`
// under them, a translation `ft` and an empty tier `nt`. `tier` renames ft.
const eaf = ({ ft = 'ft' } = {}) => {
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
// An answer that sets the sentences, the words and the morphemes, which the
// files leave not chosen.
const UTT = (data) => ({
  say: 'Fine.',
  asks: false,
  set: [
    { tier: data.tiers.find((x) => x.tier === 'utt').id, becomes: 'sentences' },
    { tier: data.tiers.find((x) => x.tier === 'wd').id, becomes: 'words' },
    { tier: data.tiers.find((x) => x.tier === 'mb').id, becomes: 'morphemes' },
  ],
  noticed: [],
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
  prior.names = [];
  prior.metadata = {};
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
const tabNamed = (name) =>
  [...view.container.querySelectorAll('[role="tab"]')].find((x) => x.textContent.startsWith(name));
// A tab switches on the mouse's press, as Radix has it.
const toTab = (name) =>
  view.step(async () => {
    tabNamed(name).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    await settle();
  });
const becomes = (tier) => view.container.querySelector(`select[aria-label="${tier} becomes"]`);
const nameBox = (tier) =>
  view.container.querySelector(`input[aria-label="Field name for ${tier}"]`);
const preview = () => view.container.querySelector('section[aria-label="In Plaid"]');
const chat = () => view.container.querySelector('section[aria-label="Assistant"]');
// The rows' marks, not a section header's.
const marked = () =>
  [...view.container.querySelectorAll('[aria-label="Set by assistant"]')]
    .filter((m) => !m.closest('button'))
    .map((m) =>
      // The mark sits in a slot at the far end of the row's controls.
      m.parentElement.parentElement.querySelector('select').getAttribute('aria-label'),
    );
const frozen = (el) => el.matches(':disabled') || !!el.closest('fieldset[disabled]');
const onSelect = (el, value) =>
  view.step(async () => {
    el.value = value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
  });

// The files chosen, Next, and the tiers of `pick` set as a person sets
// them: only what ELAN states is set before, so the sentences, the words
// and the morphemes are chosen.
const SPINE = { utt: 'sentences', wd: 'words', mb: 'morphemes' };
const open = async (files = [new File([eaf()], 'a.eaf')], { pick = SPINE } = {}) => {
  view = await renderComponent(
    <MemoryRouter initialEntries={['/projects/p1/import-elan']}>
      <Routes>
        <Route path="/projects/:projectId/import-elan" element={<ImportElanWizard />} />
      </Routes>
    </MemoryRouter>,
  );
  await view.step(settle);
  const input = view.container.querySelector('input[type="file"]');
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  await view.step(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
    for (let i = 0; i < 50 && !text().includes(files[0].name); i += 1) await settle();
  });
  await press('Next');
  for (let i = 0; i < 20 && !becomes('utt'); i += 1) await view.step(settle);
  for (const [tier, value] of Object.entries(pick)) {
    if (becomes(tier)?.value === '') await onSelect(becomes(tier), value);
  }
};

describe('the ELAN import', () => {
  it('shows every tier with what it becomes, filled by the fixed rules, never as glosses', async () => {
    await open();
    // In ELAN is named for a screen reader, with no heading on screen.
    const inElan = view.container.querySelector('section[aria-label="In ELAN"]');
    expect(inElan.textContent).not.toContain('In ELAN');
    // Top to bottom, one column below lg: In ELAN, In Plaid, then Import,
    // the last in the narrow column beside the first two.
    const order = [inElan, preview(), view.container.querySelector('#import-card')];
    const before = (a, b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(before(order[0], order[1]) && before(order[1], order[2])).toBe(true);
    expect(order[2].closest('aside')).not.toBeNull();
    expect(order[1].closest('aside')).toBeNull();
    expect(becomes('utt').value).toBe('sentences');
    expect(becomes('wd').value).toBe('words');
    expect(becomes('mb').value).toBe('morphemes');
    expect(becomes('ge').value).toBe('onMorpheme');
    expect(becomes('ft').value).toBe('onSentence');
    expect([...becomes('ge').options].map((o) => o.textContent)).toEqual([
      'Glosses',
      'Once per vocabulary entry',
      'On every morpheme',
      'Morpheme type',
      'Leave out',
    ]);
    // The box starts as the tier's name and offers the project's fields.
    expect(nameBox('ft').value).toBe('ft');
    const list = document.getElementById(nameBox('ft').getAttribute('list'));
    expect([...list.options].map((o) => o.value)).toContain('Translation');
    // The empty tier folds into one line, which opens.
    expect(becomes('nt')).toBeNull();
    const fold = [...view.container.querySelectorAll('button[aria-expanded]')].find((x) =>
      x.textContent.includes('left out'),
    );
    expect(fold.textContent).toContain('1 tier left out');
    expect(fold.textContent).toContain('empty');
    await click(fold);
    expect(fold.getAttribute('aria-expanded')).toBe('true');
    // It may still be chosen, as a field that holds no values.
    expect(becomes('nt').value).toBe('out');
    expect(becomes('nt').disabled).toBe(false);
    // The annotations of the stretch, and the same sentence in Plaid.
    expect(text()).toContain('hello my friends');
    expect(preview().textContent).toContain('amigos');
    expect(text()).not.toMatch(/layout/i);
  });

  it('starts the sentences not chosen, Import waiting, a link to the row and Leave out the rest', async () => {
    // b.eaf has a second top tier, notes, which is not chosen either.
    const notes = eaf().replace(
      '<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt"',
      '<TIER TIER_ID="notes" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="n1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>a note</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>\n<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt"',
    );
    await open([new File([eaf()], 'a.eaf'), new File([notes], 'b.eaf')], { pick: {} });
    const importButton = () =>
      [...view.container.querySelectorAll('#import-card ~ * button, button')].find((b) =>
        b.textContent.startsWith('Import '),
      );
    // An empty menu saying Choose, a quiet mark, never red, and nothing
    // under it to set yet.
    expect(becomes('utt').value).toBe('');
    expect(becomes('utt').options[0].textContent).toBe('Choose');
    const row = becomes('utt').closest('[data-elan-row]');
    expect(row.querySelector('[aria-label="Not chosen"]')).not.toBeNull();
    expect(row.querySelector('.text-destructive')).toBeNull();
    expect(becomes('wd')).toBeNull();
    // Import waits, with a link for each pattern to its rows to choose.
    expect(importButton().disabled).toBe(true);
    const links = [...view.container.querySelectorAll('ul[aria-label="Tiers to choose"] a')];
    expect(links.map((a) => a.textContent)).toEqual([
      'Pattern 1: 1 tier to choose',
      'Pattern 2: 2 tiers to choose',
    ]);
    // Nothing red for a row not chosen, and a grey line for it In Plaid.
    expect(view.container.querySelector('.text-destructive')).toBeNull();
    expect(preview()?.textContent ?? text()).toContain('utt: not chosen');
    await click(links[1]);
    expect(tabNamed('Pattern 2').getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(becomes('utt'));
    // Before any sentences, every tier left may be them: the button is off,
    // and says why (RP29 M3).
    const rest = () =>
      [...view.container.querySelectorAll('button')].find(
        (b) => b.textContent === 'Leave out the rest',
      );
    expect(rest().disabled).toBe(true);
    expect(text()).toContain('Each tier left may be the sentences: set one to Sentences first.');
    // Leave out the rest of this pattern: one step, said, and undone.
    await onSelect(becomes('utt'), 'sentences');
    expect(rest().disabled).toBe(false);
    expect(text()).not.toContain('Each tier left may be the sentences');
    // Nothing under the sentences is set for the person: wd waits too, and
    // has the focus, the next row to choose.
    expect(text()).toContain('2 tiers to choose.');
    expect(document.activeElement).toBe(becomes('wd'));
    await press('Leave out the rest');
    expect(becomes('notes').value).toBe('out');
    expect(becomes('wd').value).toBe('out');
    expect(text()).toContain('2 tiers left out in this pattern.');
    await press('Undo');
    expect(becomes('notes').value).toBe('');
    expect(text()).not.toContain('left out in this pattern');
    await press('Leave out the rest');
    expect(importButton().disabled).toBe(false);
  });

  it('leaves out the rest of every pattern from the Overview in one step, said and undone', async () => {
    const notes = eaf().replace(
      '<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt"',
      '<TIER TIER_ID="notes" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="n1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>a note</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>\n<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt"',
    );
    const other = eaf({ ft: 'free' }).replace(
      '<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt"',
      '<TIER TIER_ID="code" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="c1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>x1</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>\n<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt"',
    );
    await open([new File([notes], 'a.eaf'), new File([other], 'b.eaf')]);
    expect(tabNamed('Overview').getAttribute('aria-selected')).toBe('true');
    // notes and code, one in each pattern, are left to choose.
    expect(text()).toContain('2 tiers to choose.');
    await press('Leave out the rest');
    expect(becomes('notes').value).toBe('out');
    expect(becomes('code').value).toBe('out');
    expect(text()).toContain('2 tiers left out in all patterns.');
    // The setting the person made stays.
    expect(becomes('utt').value).toBe('sentences');
    await press('Undo');
    expect(becomes('notes').value).toBe('');
    expect(becomes('code').value).toBe('');
    expect(text()).not.toContain('left out in all patterns');
  });

  it('moves the focus to Previous when Next sentence reaches the last, never to the page', async () => {
    const two = eaf()
      .split('\n')
      .filter((l) => !/TIER_ID="(wd|mb|ge)"/.test(l))
      .join('\n')
      .replace(
        '<TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="1800"/>',
        '<TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="1800"/><TIME_SLOT TIME_SLOT_ID="t3" TIME_VALUE="3000"/>',
      )
      .replace(
        '</ALIGNABLE_ANNOTATION></ANNOTATION></TIER>',
        '</ALIGNABLE_ANNOTATION></ANNOTATION><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a2" TIME_SLOT_REF1="t2" TIME_SLOT_REF2="t3"><ANNOTATION_VALUE>adios</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>',
      );
    await open([new File([two], 'a.eaf')]);
    await toTab('Pattern 1');
    const nav = (name) => view.container.querySelector(`button[aria-label="${name}"]`);
    if (nav('Next sentence').disabled) await click(nav('Previous sentence'));
    nav('Next sentence').focus();
    await click(nav('Next sentence'));
    expect(nav('Next sentence').disabled).toBe(true);
    expect(document.activeElement).toBe(nav('Previous sentence'));
  });

  it('draws a right-to-left sentence from the right on every tier of a Pattern tab', async () => {
    const arabic = eaf().replace('hola mis amigos', 'كتب الولد رسالة');
    await open([new File([arabic], 'a.eaf')]);
    await toTab('Pattern 1');
    const tracks = [...view.container.querySelectorAll('[data-annotation]')].map((x) =>
      x.parentElement.getAttribute('dir'),
    );
    expect(tracks.length).toBeGreaterThan(2);
    expect(new Set(tracks)).toEqual(new Set(['rtl']));
    // Every annotation, a Latin gloss too, is placed from the right.
    const boxes = [...view.container.querySelectorAll('[data-annotation]')];
    expect(boxes.every((x) => x.style.right && !x.style.left)).toBe(true);
  });

  it('names each line under the words in In Plaid', async () => {
    await open();
    const labels = preview().querySelector('ol > li');
    expect([...labels.children].map((x) => x.textContent)).toEqual(['Words', 'Morphemes', 'ge']);
  });

  it('says no tier can be Glosses where none is on every morpheme', async () => {
    const plain = eaf()
      .split('\n')
      .filter((l) => !/TIER_ID="(wd|mb|ge)"/.test(l))
      .join('\n');
    await open([new File([plain], 'a.eaf')]);
    expect(text()).toContain('No tier here can be Glosses: none is on every morpheme');
    expect(text()).not.toContain('Needs a tier set to Glosses');
  });

  it('ticks Create vocabulary once a tier is Glosses, and imports with it', async () => {
    await open();
    const box = () =>
      [...view.container.querySelectorAll('label')]
        .find((l) => l.textContent.includes('Create vocabulary'))
        .querySelector('input');
    expect(box().disabled).toBe(true);
    expect(text()).toContain('Needs a tier set to Glosses');
    await onSelect(becomes('ge'), 'glosses');
    expect(box().disabled).toBe(false);
    expect(box().checked).toBe(true);
    await press('Import 1 document');
    for (let i = 0; i < 20 && !plans.length; i += 1) await view.step(settle);
    expect(plans[0].vocabulary).toMatchObject({ glossFields: ['ge'] });
  });

  it('keeps a value once per vocabulary entry under the name in its box', async () => {
    await open();
    await onSelect(becomes('ge'), 'glosses');
    // ft can only be on the sentence: the entry setting is for morphemes.
    expect([...becomes('ft').options].map((o) => o.value)).not.toContain('entry');
    await onSelect(becomes('ge'), 'entry');
    expect(nameBox('ge').value).toBe('ge');
    expect(text()).toContain('Needs a tier set to Glosses');
    // No name: said beside the row, and Import waits.
    await view.step(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      set.call(nameBox('ge'), '');
      nameBox('ge').dispatchEvent(new Event('input', { bubbles: true }));
      await settle();
    });
    expect(text()).toContain('“ge” needs a name.');
    expect(button('Import 1 document').disabled).toBe(true);
    // In Plaid says it too, beside the row's own line, in place of a
    // preview, and the Import card names it as a link to the row, not red.
    expect(text().split('“ge” needs a name.')).toHaveLength(4);
    expect(text()).not.toContain('Nothing to show.');
    const links = [...view.container.querySelectorAll('ul[aria-label="Tiers to change"] a')];
    expect(links.map((a) => a.textContent)).toEqual(['Pattern 1: “ge” needs a name.']);
    expect(links[0].closest('.text-destructive')).toBeNull();
    await click(links[0]);
    expect(tabNamed('Pattern 1').getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(becomes('ge'));
  });

  it('draws the Overview in one section for each top tier, past 25 rows the one in the most files and the one set open', async () => {
    // c.eaf: a top tier ref with 25 notes under it, 26 rows, and a.eaf and
    // b.eaf the usual tree of 5 rows kept: 31 in all.
    const notes = Array.from({ length: 25 }, (_, i) => `n${i + 1}`);
    const wide = eaf().replace(
      /<TIER TIER_ID="utt"[\s\S]*<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt"/,
      () =>
        [
          '<TIER TIER_ID="ref" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="r1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>one two three</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>',
          ...notes.map(
            (n) =>
              `<TIER TIER_ID="${n}" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="ref"><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${n}a" ANNOTATION_REF="r1"><ANNOTATION_VALUE>note ${n}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION></TIER>`,
          ),
          '<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt"',
        ].join('\n'),
    );
    await open(
      [new File([eaf()], 'a.eaf'), new File([eaf()], 'b.eaf'), new File([wide], 'c.eaf')],
      {
        pick: { utt: 'sentences', ref: 'sentences', wd: 'words', mb: 'morphemes' },
      },
    );
    const header = (label) =>
      [...view.container.querySelectorAll('button[aria-expanded]')].find((x) =>
        x.textContent.startsWith(label),
      );
    expect(header('utt').textContent).toBe('utt5 tiers2 of 3 files');
    expect(header('ref').textContent).toBe('ref26 tiers1 of 3 files');
    // The section in the most files is open, and the one the person just
    // set a row in stays open till they fold it (RP25 M8, RP28 M4).
    expect(header('utt').getAttribute('aria-expanded')).toBe('true');
    expect(header('ref').getAttribute('aria-expanded')).toBe('true');
    expect(becomes('ft')).not.toBeNull();
    expect(becomes('n1')).not.toBeNull();
    await click(header('ref'));
    expect(header('ref').getAttribute('aria-expanded')).toBe('false');
    expect(becomes('n1')).toBeNull();
    await click(header('ref'));
    expect(becomes('n1')).not.toBeNull();
    await click(header('utt'));
    expect(becomes('ft')).toBeNull();
    // Kept while on the screen: a Pattern tab and back.
    await toTab('Pattern 1');
    await toTab('Overview');
    expect(header('utt').getAttribute('aria-expanded')).toBe('false');
    expect(header('ref').getAttribute('aria-expanded')).toBe('true');
    // A section with a problem stays open.
    await view.step(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      set.call(nameBox('n1'), '');
      nameBox('n1').dispatchEvent(new Event('input', { bubbles: true }));
      await settle();
    });
    expect(text()).toContain('“n1” needs a name.');
    expect(header('ref').disabled).toBe(true);
    await click(header('ref'));
    expect(becomes('n1')).not.toBeNull();
  });

  it('gives each annotation its text’s width, the time line scrolling between the names and Becomes', async () => {
    await open();
    await toTab('Pattern 1');
    const scroller = view.container.querySelector('[style*="--track"]');
    // As wide as the boxes' text together (timeLayout), in px.
    expect(scroller.style.getPropertyValue('--track')).toMatch(/^\d+px$/);
    // No ticks: the stretch's times are in the header.
    expect(view.container.querySelector('[data-elan-header]').textContent).not.toMatch(/\d\d:\d\d/);
    // A short sentence is drawn whole: every word, and a time line narrower
    // than the room (the column takes what there is).
    const wd = becomes('wd').closest('div.grid');
    expect(wd.textContent).toContain('hola');
    expect(wd.textContent).toContain('mis');
    expect(wd.textContent).toContain('amigos');
    // Each morpheme inside its word's box.
    expect(becomes('mb').closest('div.grid').textContent).toContain('-s');
    expect(scroller.className).toContain('overflow-x-auto');
    const name = view.container.querySelector('button[aria-label="First annotation of ft"]');
    expect(name.parentElement.className).toContain('sticky');
    expect(becomes('ft').closest('.sticky')).not.toBeNull();
  });

  it('fits the tier names, and puts the count of speakers in the title where it has no room', async () => {
    // Two speakers, A and B, each with every tier, ft named at length.
    const long = 'free-translation-en';
    const twice = (text) => {
      const tiers = text.match(/<TIER [\s\S]*?<\/TIER>/g);
      const of = (p) =>
        tiers
          .map((x) =>
            x
              .replace(/<TIER TIER_ID="([^"]+)"/, `<TIER PARTICIPANT="${p}" TIER_ID="$1@${p}"`)
              .replace(/PARENT_REF="([^"]+)"/, `PARENT_REF="$1@${p}"`)
              .replace(/ANNOTATION_ID="([^"]+)"/g, `ANNOTATION_ID="$1${p}"`)
              .replace(/ANNOTATION_REF="([^"]+)"/g, `ANNOTATION_REF="$1${p}"`)
              .replace(/PREVIOUS_ANNOTATION="([^"]+)"/g, `PREVIOUS_ANNOTATION="$1${p}"`),
          )
          .join('\n');
      const at = text.indexOf(tiers[0]);
      const end = text.lastIndexOf(tiers.at(-1)) + tiers.at(-1).length;
      return text.slice(0, at) + of('A') + '\n' + of('B') + text.slice(end);
    };
    await open([new File([twice(eaf({ ft: long }))], 'a.eaf')]);
    const scroller = view.container.querySelector('[style*="--names"]');
    // The longest name with its count is over the most, so the column is
    // the most, and that name keeps its count in its title.
    expect(scroller.style.getPropertyValue('--names')).toBe('28ch');
    const named = (tier) =>
      [...view.container.querySelectorAll('button[aria-label^="First annotation of"]')].find(
        (b) => b.textContent === tier,
      );
    expect(named(long).getAttribute('aria-label')).toBe(`First annotation of ${long}, 2 speakers`);
    expect(named(long).parentElement.textContent).toBe(long);
    // A short name has room for its count after it.
    expect(named('wd').getAttribute('aria-label')).toBe('First annotation of wd');
    expect(named('wd').parentElement.textContent).toBe('wd2 speakers');
    // Why there are fewer rows than tiers, with no claim that each speaker
    // has every tier, on the file's own tab.
    await toTab('Pattern 1');
    expect(text()).toContain('the same tier of every speaker on one row.');
    // The tab opens on the file's first sentence.
    expect(text()).toMatch(/Sentence 1 of \d/);
    // The two speakers' annotations of a row are on two lines, never on
    // top of each other.
    const tops = [...view.container.querySelectorAll('[data-elan-row]')]
      .map((row) => [...row.querySelectorAll('[data-annotation]')].map((x) => x.style.top))
      .find((list) => list.length === 2);
    expect(new Set(tops).size).toBe(2);
  });

  it('keeps a row set to Leave out in its place, dimmed, and folds only rows left out at first', async () => {
    await open();
    const order = () =>
      [...view.container.querySelectorAll('select[aria-label$=" becomes"]')].map((x) =>
        x.getAttribute('aria-label'),
      );
    const before = order();
    await onSelect(becomes('ft'), 'out');
    expect(order()).toEqual(before);
    expect(becomes('ft').value).toBe('out');
    // The fold still holds only the empty tier, left out from the start.
    expect(text()).toContain('1 tier left out · empty');
  });

  it('lights the line of the tier pointed at in the preview, and says what the preview is', async () => {
    await open();
    const row = becomes('ft').closest('div.grid');
    await view.step(async () => {
      row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      await settle();
    });
    expect(preview().querySelector('.ring-1').textContent).toContain('hello my friends');
    const info = view.container.querySelector('button[aria-label="About the preview"]');
    await click(info);
    expect(document.body.textContent).toContain('Nothing is imported before Import.');
  });

  it('counts only the documents written when a file was imported before and is kept', async () => {
    prior.names = ['a.eaf'];
    await open([new File([eaf()], 'a.eaf'), new File([eaf()], 'b.eaf')]);
    for (let i = 0; i < 20 && !text().includes('imported before and is kept'); i += 1) {
      await view.step(settle);
    }
    expect(text()).toContain('1 document · 1 sentence');
    expect(text()).toContain('1 file was imported before and is kept.');
    expect(button('Import 1 document')).toBeDefined();
    // The choices speak of the one file as one.
    await press('Back');
    expect(text()).toContain('Keep it');
    expect(text()).toContain('Replace it');
    expect(text()).not.toContain('Keep them');
  });

  it('says when rows start as an earlier import of the files set them, never from a field renamed since', async () => {
    prior.names = ['a.eaf'];
    const replaced = async (tiers) => {
      prior.metadata = { 'a.eaf': { plaid: { elanTiers: tiers } } };
      await open([new File([eaf()], 'a.eaf')]);
      // Every file kept: the import stays on its files, with the choice.
      const radio = () => view.container.querySelector('input[name="prior-mode"][value="replace"]');
      for (let i = 0; i < 20 && !radio(); i += 1) await view.step(settle);
      await click(radio());
      await press('Next');
      for (let i = 0; i < 20 && !becomes('utt'); i += 1) await view.step(settle);
      await onSelect(becomes('utt'), 'sentences');
    };
    // The project's "Translation", recorded for ft. A record names every
    // tier of its file, ft's parent too.
    await replaced({ utt: ['sentences'], ft: ['onSentence', 'Translation'] });
    expect(text()).toContain('Settings from the earlier import of these files');
    expect(nameBox('ft').value).toBe('Translation');
    await view.unmount();
    view = null;
    // A field the project has no more: ft as if never imported.
    await replaced({ utt: ['sentences'], ft: ['onSentence', 'Old name'] });
    expect(text()).not.toContain('Settings from the earlier import');
    expect(nameBox('ft').value).not.toBe('Old name');
  });

  it('leaves a kept file out of the table, and goes no further when every file is kept', async () => {
    prior.names = ['a.eaf'];
    await open([new File([eaf({ ft: 'free' })], 'a.eaf'), new File([eaf()], 'b.eaf')]);
    for (let i = 0; i < 20 && !text().includes('imported before and is kept'); i += 1) {
      await view.step(settle);
    }
    // a.eaf's own tier is not in the table, b.eaf's is.
    expect(becomes('free')).toBeNull();
    expect(becomes('ft')).not.toBeNull();
    await view.unmount();
    view = null;
    view = await renderComponent(
      <MemoryRouter initialEntries={['/projects/p1/import-elan']}>
        <Routes>
          <Route path="/projects/:projectId/import-elan" element={<ImportElanWizard />} />
        </Routes>
      </MemoryRouter>,
    );
    await view.step(settle);
    const input = view.container.querySelector('input[type="file"]');
    Object.defineProperty(input, 'files', {
      value: [new File([eaf()], 'a.eaf')],
      configurable: true,
    });
    await view.step(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
      for (let i = 0; i < 50 && !text().includes('every file was imported'); i += 1) await settle();
    });
    expect(text()).toContain('Nothing will be added: every file was imported before and is kept.');
    expect(button('Next').disabled).toBe(true);
  });

  it('folds the changes on import to one line, each kind once, which opens to its tiers and files', async () => {
    // In each file: an annotator, an empty sentence, two translations of one.
    const changed = () =>
      eaf()
        .replace(
          'TIER_ID="utt" LINGUISTIC_TYPE_REF="utt"',
          'TIER_ID="utt" LINGUISTIC_TYPE_REF="utt" ANNOTATOR="KM"',
        )
        .replace(
          '</ALIGNABLE_ANNOTATION></ANNOTATION></TIER>',
          '</ALIGNABLE_ANNOTATION></ANNOTATION><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a2" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE></ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>',
        )
        .replace(
          '<ANNOTATION_VALUE>hello my friends</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>',
          '<ANNOTATION_VALUE>hello my friends</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="f2" ANNOTATION_REF="a1"><ANNOTATION_VALUE>hi</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>',
        );
    await open(['a.eaf', 'b.eaf', 'c.eaf'].map((n) => new File([changed()], n)));
    const fold = button('Changes on import (3)');
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    expect(text()).not.toContain('empty annotations skipped');
    await click(fold);
    const lines = [...fold.nextElementSibling.children].map((li) => li.textContent);
    expect(lines).toEqual([
      '3 empty annotations skipped',
      '3 places: several values joined',
      'Annotator names not imported',
    ]);
    await press('3 empty annotations skipped');
    const detail = button('3 empty annotations skipped').nextElementSibling;
    // Every file named, never "and 2 more" with the rest out of sight, and
    // the tier's count, as on a line of several tiers (RP10 F7).
    expect(detail.textContent).toBe('utt · 3 · a.eaf, b.eaf and c.eaf');
  });

  it('lists the files it did not read on the Files card: those not annotation files or recordings, and a damaged one with why', async () => {
    view = await renderComponent(
      <MemoryRouter initialEntries={['/projects/p1/import-elan']}>
        <Routes>
          <Route path="/projects/:projectId/import-elan" element={<ImportElanWizard />} />
        </Routes>
      </MemoryRouter>,
    );
    await view.step(settle);
    const input = view.container.querySelector('input[type="file"]');
    const files = [
      new File([eaf()], 'a.eaf'),
      new File(['# notes'], 'README.md', { type: 'text/markdown' }),
      new File(['<x/>'], 's.pfsx'),
      new File(['<x/>'], 'texts.flextext'),
      new File(['<ANNOTATION_DOCUMENT><TIER></TIR>'], 'broken.eaf'),
    ];
    Object.defineProperty(input, 'files', { value: files, configurable: true });
    await view.step(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
      for (let i = 0; i < 50 && !text().includes('broken.eaf'); i += 1) await settle();
    });
    expect(text()).toContain('Not read: README.md, s.pfsx, texts.flextext');
    expect(text()).toContain('Not annotation files or recordings.');
    // A FLEx file is pointed to the import that reads it.
    const flex = [...view.container.querySelectorAll('a')].find(
      (a) => a.textContent === 'Import from FLEx (.flextext)',
    );
    expect(flex.getAttribute('href')).toBe('/projects/import-flextext');
    expect(text()).toContain('Not read: broken.eaf');
    expect(text()).toContain('broken.eaf is damaged and cannot be read');
    expect(text()).not.toContain('cannot be played');
    expect(text()).toContain('a.eaf');
    // The files chosen, the focus is on the Files heading, never the page.
    expect(document.activeElement?.id).toBe('elan-files-heading');
  });

  it('says a recording a file names is not chosen, with no recording chosen at all', async () => {
    const named = eaf().replace(
      '<HEADER TIME_UNITS="milliseconds"/>',
      '<HEADER TIME_UNITS="milliseconds"><MEDIA_DESCRIPTOR MEDIA_URL="file:///a.wav" MIME_TYPE="audio/x-wav"/></HEADER>',
    );
    view = await renderComponent(
      <MemoryRouter initialEntries={['/projects/p1/import-elan']}>
        <Routes>
          <Route path="/projects/:projectId/import-elan" element={<ImportElanWizard />} />
        </Routes>
      </MemoryRouter>,
    );
    await view.step(settle);
    const input = view.container.querySelector('input[type="file"]');
    Object.defineProperty(input, 'files', {
      value: [new File([named], 'a.eaf')],
      configurable: true,
    });
    await view.step(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
      for (let i = 0; i < 50 && !text().includes('a.eaf'); i += 1) await settle();
    });
    expect(text()).toContain('recording not chosen');
  });

  it('is the Files step, saying why, at an address naming the table with no files chosen', async () => {
    view = await renderComponent(
      <MemoryRouter initialEntries={['/projects/p1/import-elan?step=table&view=s1']}>
        <Routes>
          <Route path="/projects/:projectId/import-elan" element={<ImportElanWizard />} />
        </Routes>
      </MemoryRouter>,
    );
    await view.step(settle);
    expect(text()).toContain('No files chosen. A reload or a new tab starts the import over.');
    expect(view.container.querySelector('input[type="file"]')).not.toBeNull();
    // Files chosen then are listed on the Files step, not taken to the table.
    const input = view.container.querySelector('input[type="file"]');
    Object.defineProperty(input, 'files', {
      value: [new File([eaf()], 'a.eaf')],
      configurable: true,
    });
    await view.step(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
      for (let i = 0; i < 50 && !text().includes('a.eaf'); i += 1) await settle();
    });
    expect(view.container.querySelector('[data-elan-row]')).toBeNull();
    expect(text()).toContain('a.eaf');
  });

  it('asks before a reload or a change of language loses the chosen files', async () => {
    const unload = () => {
      const e = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(unload()).toBe(false);
    await open();
    expect(unload()).toBe(true);
  });

  it('names two files in full, and says a file without sentences outside the fold', async () => {
    // b.eaf's only sentence is empty, with no words: it has no sentences.
    const empty = eaf()
      .replace(
        /<ANNOTATION_VALUE>[^<]*<\/ANNOTATION_VALUE><\/ALIGNABLE_ANNOTATION>/,
        '<ANNOTATION_VALUE></ANNOTATION_VALUE></ALIGNABLE_ANNOTATION>',
      )
      // No words either: a blank tier with words takes its text from them.
      .split('\n')
      .filter((l) => !/TIER_ID="(wd|mb|ge)"/.test(l))
      .join('\n');
    await open([
      new File([eaf()], 'a.eaf'),
      new File([empty], 'b.eaf'),
      new File([empty], 'c.eaf'),
    ]);
    const line = button('2 files without sentences');
    expect(line.closest('ul').previousElementSibling).toBeNull();
    await click(line);
    expect(line.nextElementSibling.textContent).toBe('b.eaf and c.eaf');
    const fold = [...view.container.querySelectorAll('button')].find((b) =>
      b.textContent.startsWith('Changes on import'),
    );
    if (fold) {
      await click(fold);
      expect(fold.nextElementSibling.textContent).not.toContain('without sentences');
    }
  });

  it('says a file with no sentences is imported empty, in place of the preview', async () => {
    const empty = eaf()
      .replace(
        /<ANNOTATION_VALUE>[^<]*<\/ANNOTATION_VALUE><\/ALIGNABLE_ANNOTATION>/,
        '<ANNOTATION_VALUE></ANNOTATION_VALUE></ALIGNABLE_ANNOTATION>',
      )
      // No words either: a blank tier with words takes its text from them.
      .split('\n')
      .filter((l) => !/TIER_ID="(wd|mb|ge)"/.test(l))
      .join('\n');
    await open([new File([empty], 'b.eaf')]);
    expect(text()).toContain('No sentences: the document is imported empty.');
    expect(text()).not.toContain('Not imported.');
  });

  it('says under a pattern the other patterns a setting reached by the tier’s name, and keeps it to this one on request', async () => {
    const words = eaf()
      .replaceAll('TIER_ID="wd"', 'TIER_ID="words"')
      .replaceAll('PARENT_REF="wd"', 'PARENT_REF="words"');
    await open([new File([eaf()], 'a.eaf'), new File([words], 'b.eaf')]);
    await toTab('Pattern 2');
    for (const [tier, value] of Object.entries({
      utt: 'sentences',
      words: 'words',
      mb: 'morphemes',
    })) {
      if (becomes(tier)?.value === '') await onSelect(becomes(tier), value);
    }
    await toTab('Pattern 1');
    const was = becomes('ge').value;
    await onSelect(becomes('ge'), 'out');
    expect(text()).toContain('Also set in Pattern 2.');
    await toTab('Pattern 2');
    expect(becomes('ge').value).toBe('out');
    // Said where the setting was made, not on the other pattern.
    expect(text()).not.toContain('Also set in');
    await toTab('Pattern 1');
    await click(button('Set in this pattern only'));
    expect(text()).not.toContain('Also set in');
    expect(becomes('ge').value).toBe('out');
    await toTab('Pattern 2');
    expect(becomes('ge').value).toBe(was);
  });

  it('keeps a setting of a row two patterns share to the pattern it was made in, on request (RP36 H3, RP34 H2)', async () => {
    await open([new File([eaf()], 'a.eaf'), new File([eaf({ ft: 'free' })], 'c.eaf')]);
    for (const tab of ['Pattern 1', 'Pattern 2']) {
      await toTab(tab);
      for (const [tier, value] of Object.entries({
        utt: 'sentences',
        wd: 'words',
        mb: 'morphemes',
      })) {
        if (becomes(tier)?.value === '') await onSelect(becomes(tier), value);
      }
    }
    await toTab('Pattern 2');
    const was = becomes('ge').value;
    await onSelect(becomes('ge'), 'out');
    expect(text()).toContain('Also set in Pattern 1.');
    await click(button('Set in this pattern only'));
    expect(text()).not.toContain('Also set in');
    expect(becomes('ge').value).toBe('out');
    await toTab('Pattern 1');
    expect(becomes('ge').value).toBe(was);
  });

  it('names the files that share their tiers, and shows each set', async () => {
    await open([
      new File([eaf()], 'a.eaf'),
      new File([eaf()], 'b.eaf'),
      new File([eaf({ ft: 'free' })], 'c.eaf'),
    ]);
    expect(text()).not.toContain('Files with the same tiers');
    // Tabs: the Overview, then each pattern with the count of its files,
    // largest first, their names in its title.
    const tabs = [...view.container.querySelectorAll('[role="tab"]')];
    expect(tabs.map((x) => x.textContent)).toEqual(['Overview', 'Pattern 12', 'Pattern 21']);
    expect(tabs.map((x) => x.title)).toEqual(['', 'a.eaf, b.eaf', 'c.eaf']);
    // Every tier of the batch first, each with the count of its files.
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    expect(text()).toContain('A count such as “1 of 3 files” marks a tier only some files have.');
    expect(view.container.querySelector('select[aria-label="File"]')).toBeNull();
    expect(becomes('ft').value).toBe('onSentence');
    expect(becomes('free').value).toBe('onSentence');
    const count = [...view.container.querySelectorAll('span')].find(
      (x) => x.textContent === '1 of 3 files',
    );
    expect(count.title).toBe('c.eaf');
    expect(text()).toContain('2 of 3 files');
    // The count has its own column, between the example and Becomes, and
    // the example is cut in its own cell.
    const cell = count.parentElement;
    expect(cell.previousElementSibling.textContent).not.toContain('of 3 files');
    expect(cell.previousElementSibling.className).toContain('overflow-hidden');
    expect(cell.nextElementSibling.querySelector('select')).not.toBeNull();
    const header = [...view.container.querySelectorAll('div')].find(
      (x) => x.textContent === 'Files',
    );
    expect(header.nextElementSibling.textContent).toBe('Becomes');
    // In Plaid opens on the largest set's first file, then follows the row
    // pointed at.
    const caption = () =>
      [...view.container.querySelectorAll('h2')]
        .find((h) => h.textContent === 'In Plaid')
        .closest('div.mb-2')
        .querySelector('span[title]');
    expect(caption().textContent).toBe('a.eaf');
    await view.step(() => becomes('free').focus());
    expect(caption().textContent).toBe('c.eaf');
    // A pattern's tab shows its files as ELAN draws them.
    await toTab('Pattern 1');
    expect(view.container.querySelector('select[aria-label="File"]').value).toBe('a.eaf');
    expect(becomes('free')).toBeNull();
    await toTab('Pattern 2');
    expect(becomes('free').value).toBe('onSentence');
    expect(becomes('ft')).toBeNull();
  });
});

describe('the ELAN import with an assistant', () => {
  const tierId = (data, name) => data.tiers.find((x) => x.tier === name).id;
  const waitFor = async (ok) => {
    for (let i = 0; i < 30 && !ok(); i += 1) await view.step(settle);
  };
  const reply = async (words) => {
    const box = chat().querySelector('input[aria-label="Reply"]');
    box.focus();
    await view.step(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      set.call(box, words);
      box.dispatchEvent(new Event('input', { bubbles: true }));
      await settle();
    });
    await press('Send');
    return box;
  };
  // The chat's messages of the assistant's runs.
  const runs = () => [...chat().querySelectorAll('div.rounded-xl')];
  // The lines of the last run's message, and the settings under them.
  const lineTexts = () =>
    [...runs().at(-1).querySelectorAll('summary, div > p')].map((x) => x.textContent);
  const details = () => [...runs().at(-1).querySelectorAll('li')].map((x) => x.textContent);

  it('reads the files on arrival, sets rows, marks them and says what it set', async () => {
    services.list = [ASSISTANT];
    requests.answers.push((data) => ({
      say: 'The glosses are in English.',
      asks: false,
      set: [
        { tier: tierId(data, 'ge'), becomes: 'glosses' },
        { tier: tierId(data, 'utt'), becomes: 'sentences' },
        { tier: tierId(data, 'wd'), becomes: 'words' },
        { tier: tierId(data, 'mb'), becomes: 'morphemes' },
      ],
      noticed: [],
    }));
    await open();
    await waitFor(() => becomes('ge')?.value === 'glosses');
    expect(requests.list).toHaveLength(1);
    // Asked about the row not chosen, with every setting its place may take.
    const first = requests.list[0].data.tiers.find((x) => x.tier === 'utt');
    expect(first.becomes).toBe('not chosen');
    expect(first.choices).toEqual([
      'sentences',
      'on every sentence',
      'on the document',
      'leave out',
    ]);
    expect(becomes('ge').value).toBe('glosses');
    expect(marked()).toEqual(['utt becomes', 'wd becomes', 'mb becomes', 'ge becomes']);
    // The section of a row the assistant set has its mark on its header.
    expect(
      [...view.container.querySelectorAll('button[aria-expanded]')]
        .find((x) => x.textContent.startsWith('utt'))
        .querySelector('[aria-label="Set by assistant"]'),
    ).not.toBeNull();
    // One line for the pattern, its settings under the triangle, and the
    // model's sentence hidden, as it asks nothing.
    expect(lineTexts()).toEqual(['Pattern 1: 4 tiers set.']);
    expect(details()).toEqual(['utt → Sentences', 'wd → Words', 'mb → Morphemes', 'ge → Glosses']);
    expect(chat().textContent).not.toContain('The glosses are in English.');
    // A person's change takes the mark away, and the next request says so.
    await onSelect(becomes('ge'), 'onMorpheme');
    expect(marked()).toEqual(['utt becomes', 'wd becomes', 'mb becomes']);
    requests.answers.push((data) => ({
      say: 'Done.',
      asks: false,
      set: [{ tier: tierId(data, 'ft'), becomes: 'leave out' }],
      noticed: [],
    }));
    const box = await reply('Leave out the translation.');
    await waitFor(() => becomes('ft').value === 'out');
    // Left out by the assistant, it stays in its place.
    expect(becomes('ft').value).toBe('out');
    // The run over, the reply field has the focus back.
    expect(document.activeElement).toBe(box);
    const sent = requests.list.at(-1).data;
    expect(sent.tiers.find((x) => x.tier === 'ge').fixed).toBe(true);
    expect(becomes('ge').value).toBe('onMorpheme');
    expect(chat().textContent).toContain('Leave out the translation.');
    // Each run one message.
    expect(runs()).toHaveLength(2);
  });

  it('shows only a waiting view while it first reads, and Stop goes to the table with what was read', async () => {
    services.list = [ASSISTANT];
    requests.hold = true;
    await open();
    await waitFor(() => requests.list.length > 0);
    const waiting = view.container.querySelector('section[aria-label="Assistant"][aria-busy]');
    expect(waiting.textContent).toContain('Reading 1 file');
    expect(waiting.querySelector('h2').nextElementSibling.textContent).toBe(
      'The assistant is inspecting your files and choosing a place in Plaid for each tier. You will review its choices next.',
    );
    const [line] = waiting.querySelectorAll('li[data-structure]');
    expect(line.textContent).toMatch(/^Pattern 11 filewaiting\d+ s$/);
    expect(becomes('ge')).toBeNull();
    // Stop has the focus, and after it the open tab, never the page.
    const stop = waiting.querySelector('[data-assistant-stop]');
    expect(document.activeElement).toBe(stop);
    await click(stop);
    // As the files set it: the sentences not chosen, nothing under them.
    expect(becomes('utt').value).toBe('');
    expect(becomes('ge')).toBeNull();
    expect(document.activeElement).toBe(tabNamed('Overview'));
    expect(marked()).toEqual([]);
    expect(chat().textContent).toContain('Stopped. Not read: Pattern 1');
    expect(button('Retry')).not.toBeNull();
  });

  it('keeps on Stop what the patterns already read set, and names the others with Retry (RP14 M2)', async () => {
    services.list = [ASSISTANT];
    requests.scripted = true;
    await open([new File([eaf()], 'a.eaf'), new File([eaf({ ft: 'free' })], 'b.eaf')], {
      pick: {},
    });
    await waitFor(() => requests.held.length === 2);
    await view.step(async () => {
      const r = requests.held[0];
      r.resolve({ kind: 'filled', answer: JSON.stringify(UTT(r.data)) });
      await settle();
    });
    await waitFor(() =>
      view.container.querySelector('li[data-structure="1"]')?.textContent.includes('done'),
    );
    await click(view.container.querySelector('[data-assistant-stop]'));
    // Pattern 1's answer stays on the table, Pattern 2 is named with Retry.
    expect(becomes('utt').value).toBe('sentences');
    expect(becomes('wd').value).toBe('words');
    expect(chat().textContent).toContain('Stopped. Not read: Pattern 2');
    expect(button('Retry')).not.toBeNull();
    // Retry read, the old Stopped line keeps no Retry of its own (RP26 M3).
    requests.scripted = false;
    requests.answers.push(() => ({ say: '', asks: false, set: [], noticed: [] }));
    await press('Retry');
    await waitFor(() => chat()?.textContent.includes('Pattern 2: no change'));
    expect(chat().textContent).toContain('Stopped. Not read: Pattern 2');
    expect(
      [...view.container.querySelectorAll('button')].filter((b) => b.textContent === 'Retry'),
    ).toEqual([]);
  });

  it('lists each pattern while it first reads, with what the service says of its call', async () => {
    services.list = [ASSISTANT];
    requests.scripted = true;
    await open([
      new File([eaf()], 'a.eaf'),
      new File([eaf({ ft: 'free' })], 'b.eaf'),
      new File([eaf({ ft: 'tr' })], 'c.eaf'),
    ]);
    // Two patterns in flight at once, never more.
    await waitFor(() => requests.held.length === 2);
    const waiting = () =>
      view.container.querySelector('section[aria-label="Assistant"][aria-busy]');
    const lines = () =>
      [...waiting().querySelectorAll('li[data-structure]')].map((l) =>
        [...l.children].map((c) => c.textContent),
      );
    const said = () => waiting().querySelector('[role="status"]').textContent;
    expect(lines().map((l) => l.slice(0, 3))).toEqual([
      ['Pattern 1', '1 file', 'waiting'],
      ['Pattern 2', '1 file', 'waiting'],
      ['Pattern 3', '1 file', 'waiting'],
    ]);
    // Seconds on the patterns being read alone.
    expect(lines()[0][3]).toMatch(/^\d+ s$/);
    expect(lines()[1][3]).toMatch(/^\d+ s$/);
    expect(lines()[2][3]).toBe('');
    const tell = (i, p) =>
      view.step(async () => {
        requests.held[i].onProgress({ percent: 0, message: '', ...p });
        await settle();
      });
    await tell(0, { phase: 'sent' });
    expect(lines()[0][2]).toBe('sent, no reply yet');
    expect(said()).toBe('Pattern 1: sent, no reply yet');
    await tell(0, { phase: 'thinking', chars: 120 });
    expect(lines()[0][2]).toBe('thinking, 120 characters');
    expect(said()).toBe('Pattern 1: thinking');
    await tell(0, { phase: 'writing', chars: 40 });
    await tell(0, { phase: 'writing', chars: 1 });
    expect(lines()[0][2]).toBe('writing, 1 character');
    // A count that grows is not said again.
    expect(said()).toBe('Pattern 1: writing');
    await tell(0, { phase: 'again', chars: 0 });
    expect(lines()[0][2]).toBe('asking again');
    // A phase the page does not know changes nothing.
    await tell(0, { phase: 'dreaming', chars: 9 });
    expect(lines()[0][2]).toBe('asking again');
    const answer = (i, reply) =>
      view.step(async () => {
        const r = requests.held[i];
        r.resolve(
          reply.unfilled
            ? { kind: 'unfilled', why: reply.unfilled }
            : { kind: 'filled', answer: JSON.stringify(reply(r.data)) },
        );
        await settle();
      });
    await answer(0, (data) => ({
      say: '',
      asks: false,
      set: [
        { tier: tierId(data, 'utt'), becomes: 'sentences' },
        { tier: tierId(data, 'wd'), becomes: 'words' },
        { tier: tierId(data, 'mb'), becomes: 'morphemes' },
        { tier: tierId(data, 'ge'), becomes: 'glosses' },
      ],
      noticed: [],
    }));
    // Pattern 1 done, Pattern 3 goes out beside Pattern 2.
    await waitFor(() => requests.held.length === 3);
    expect(lines()[0].slice(2)).toEqual(['done, 4 tiers set', '']);
    // Pattern 2 sets nothing of its own, but its four rows are its rows too:
    // set, as the chat says it.
    await answer(1, () => ({ say: '', asks: false, set: [], noticed: [] }));
    await waitFor(() => lines()[1][2] === 'done, 4 tiers set');
    expect(lines().map((l) => l[2])).toEqual(['done, 4 tiers set', 'done, 4 tiers set', 'waiting']);
    await answer(2, { unfilled: 'busy' });
    await waitFor(() => !waiting());
    expect(chat().textContent).toContain('No answer (busy): Pattern 3');
  });

  it('says a pattern with an answer that set nothing as done with no change', async () => {
    const { stateText } = await import('./runStates.js');
    expect(stateText({ phase: 'done', set: 0 })).toBe('done, no change');
    expect(stateText({ phase: 'done', set: 2 })).toBe('done, 2 tiers set');
    expect(stateText({ phase: 'failed', why: null })).toBe('no answer');
    expect(stateText({ phase: 'writing', chars: 9 }, { counts: false })).toBe('writing');
    // Asked again, the second answer's characters count as it streams.
    expect(stateText({ phase: 'again', chars: 0 })).toBe('asking again');
    expect(stateText({ phase: 'again', chars: 40 })).toBe('asking again, 40 characters');
  });

  it('keeps a row set to Sentences that holds no text in place, its problem beside it, never in the fold', async () => {
    // code: a top tier on the sentences' times with a blank annotation.
    const blank = eaf().replace(
      '<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt"',
      '<TIER TIER_ID="code" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="c1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE> </ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>\n<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt"',
    );
    await open([new File([blank], 'a.eaf')]);
    expect(becomes('code')).not.toBeNull();
    // Its one annotation holds no text: never "No annotations", which is
    // for a tier with none.
    expect(text()).toContain('Empty annotations');
    expect(text()).not.toContain('No annotations');
    await onSelect(becomes('code'), 'sentences');
    expect(text()).toContain('holds no text');
    // In place, not in the closed fold.
    expect(becomes('code')).not.toBeNull();
    expect(becomes('code').value).toBe('sentences');
  });

  it('says one message for the first read: what each pattern set, and those with no change', async () => {
    services.list = [ASSISTANT];
    requests.answers.push((data) => ({
      say: 'The glosses are in English.',
      asks: false,
      set: [
        { tier: tierId(data, 'utt'), becomes: 'sentences' },
        { tier: tierId(data, 'wd'), becomes: 'words' },
        { tier: tierId(data, 'mb'), becomes: 'morphemes' },
        { tier: tierId(data, 'ge'), becomes: 'glosses' },
      ],
      noticed: [],
    }));
    requests.answers.push(() => ({ say: 'All good here.', asks: false, set: [], noticed: [] }));
    await open([
      new File([eaf()], 'a.eaf'),
      new File([eaf()], 'b.eaf'),
      new File([eaf({ ft: 'free' })], 'c.eaf'),
    ]);
    await waitFor(() => document.activeElement === tabNamed('Overview'));
    expect(runs()).toHaveLength(1);
    const [run] = runs();
    // The four are rows of both patterns: the setting is said where it
    // holds, and Pattern 2 is not said to have no change.
    expect(lineTexts()).toEqual(['Patterns 1 and 2: 4 tiers set.']);
    expect(details()).toEqual(['utt → Sentences', 'wd → Words', 'mb → Morphemes', 'ge → Glosses']);
    expect(run.textContent).not.toContain('The glosses are in English.');
    // The read over, the open tab has the focus.
    expect(document.activeElement).toBe(tabNamed('Overview'));
  });

  it('says a setting that is no choice at all as such, and never a tier both set and not set (RP30 M2, M3)', async () => {
    services.list = [ASSISTANT];
    requests.answers.push((data) => ({
      say: '',
      asks: false,
      set: [
        { tier: tierId(data, 'utt'), becomes: 'sentences' },
        { tier: tierId(data, 'wd'), becomes: 'words' },
      ],
      noticed: [],
    }));
    // The second pattern's answer gives wd a setting removed from Plaid.
    requests.answers.push((data) => ({
      say: '',
      asks: false,
      set: [
        { tier: tierId(data, 'free'), becomes: 'times only' },
        { tier: tierId(data, 'wd'), becomes: 'times only' },
      ],
      noticed: [],
    }));
    await open([new File([eaf()], 'a.eaf'), new File([eaf({ ft: 'free' })], 'c.eaf')]);
    await waitFor(() => document.activeElement === tabNamed('Overview'));
    const said = details();
    expect(said).toContain('free: the choice “times only” does not exist, not set');
    // wd is set (the first answer, a row of both patterns): never also said
    // not set.
    expect(said).toContain('wd → Words');
    expect(said.filter((x) => x.startsWith('wd:'))).toEqual([]);
  });

  it('says one entry for a reply over two patterns, each change once and the assistant’s words once (rule I)', async () => {
    services.list = [ASSISTANT];
    const first = (data) => ({
      say: '',
      asks: false,
      set: [
        { tier: tierId(data, 'utt'), becomes: 'sentences' },
        { tier: tierId(data, 'wd'), becomes: 'words' },
        { tier: tierId(data, 'mb'), becomes: 'morphemes' },
      ],
      noticed: [],
    });
    const again = (data) => ({
      say: 'I made ge the glosses.',
      asks: false,
      set: [{ tier: tierId(data, 'ge'), becomes: 'glosses' }],
      noticed: [],
    });
    requests.answers.push(first, first, again, again);
    await open([
      new File([eaf()], 'a.eaf'),
      new File([eaf()], 'b.eaf'),
      new File([eaf({ ft: 'free' })], 'c.eaf'),
    ]);
    await waitFor(() => runs().length === 1);
    await reply('Glosses in ge.');
    await waitFor(() => runs().length === 2 && !runs().at(-1).textContent.includes('Reading'));
    await waitFor(() => lineTexts().length > 0);
    expect(lineTexts()).toEqual(['Changed 1 tier in 2 patterns.', 'I made ge the glosses.']);
    expect(details()).toEqual(['Patterns 1 and 2: ge → Glosses']);
  });

  it('lists every row one reply changes', async () => {
    services.list = [ASSISTANT];
    requests.answers.push(UTT);
    requests.answers.push((data) => ({
      say: 'Done.',
      asks: false,
      set: [
        { tier: tierId(data, 'ge'), becomes: 'glosses' },
        { tier: tierId(data, 'ft'), becomes: 'leave out' },
      ],
      noticed: [],
    }));
    await open();
    await waitFor(() => chat()?.textContent.includes('Pattern 1: 3 tiers set.'));
    await reply('Glosses in ge, and no translation.');
    await waitFor(() => chat().textContent.includes('Done.'));
    // One entry for the reply: a total, then one line a pattern, each
    // change once (the owner's rule I).
    expect(lineTexts()).toEqual(['Changed 2 tiers in 1 pattern.', 'Done.']);
    expect(details()).toEqual(['Pattern 1: ge → Glosses and ft → Leave out']);
    expect(marked().sort()).toEqual([
      'ft becomes',
      'ge becomes',
      'mb becomes',
      'utt becomes',
      'wd becomes',
    ]);
  });

  it('lists a row a reply changed that its answer did not name, such as a swap (RP34 H1)', async () => {
    services.list = [ASSISTANT];
    requests.answers.push(UTT);
    requests.answers.push((data) => ({
      say: 'Done.',
      asks: false,
      set: [{ tier: tierId(data, 'ft'), becomes: 'sentences' }],
      noticed: [],
    }));
    await open();
    await waitFor(() => chat()?.textContent.includes('Pattern 1: 3 tiers set.'));
    await reply('The translation is the sentences.');
    await waitFor(() => chat().textContent.includes('Done.'));
    expect(becomes('utt').value).toBe('onSentence');
    expect(lineTexts()).toEqual(['Changed 2 tiers in 1 pattern.', 'Done.']);
    expect(details()).toEqual(['Pattern 1: ft → Sentences and utt → On every sentence (utt)']);
  });

  it('says a first-read setting not set, though the second request leaves the tier out (RP34 M1)', async () => {
    services.list = [ASSISTANT];
    requests.answers.push((data) => ({
      ...UTT(data),
      set: [...UTT(data).set, { tier: tierId(data, 'ft'), becomes: 'glosses' }],
    }));
    requests.answers.push(() => ({ say: '', asks: false, set: [], noticed: [] }));
    await open();
    await waitFor(() => chat()?.textContent.includes('could not be set'));
    expect(details()).toContain('ft: could not be set');
  });

  it('keeps what a reply did after the person sets its row otherwise (R7-L1)', async () => {
    services.list = [ASSISTANT];
    requests.answers.push(UTT);
    requests.answers.push((data) => ({
      say: 'Done.',
      asks: false,
      set: [{ tier: tierId(data, 'ge'), becomes: 'glosses' }],
      noticed: [],
    }));
    await open();
    await waitFor(() => chat()?.textContent.includes('Pattern 1: 3 tiers set.'));
    await reply('Glosses in ge.');
    await waitFor(() => chat().textContent.includes('Done.'));
    expect(lineTexts()).toEqual(['Changed 1 tier in 1 pattern.', 'Done.']);
    // The person leaves ge out: the entry still says what the reply did.
    await onSelect(becomes('ge'), 'out');
    expect(becomes('ge').value).toBe('out');
    expect(lineTexts()).toEqual(['Changed 1 tier in 1 pattern.', 'Done.']);
    expect(details()).toEqual(['Pattern 1: ge → Glosses']);
  });

  it('shows the sentence of a turn that asks something, though it set nothing', async () => {
    services.list = [ASSISTANT];
    requests.answers.push(() => ({ say: 'Is ft in English?', asks: true, set: [], noticed: [] }));
    await open();
    await waitFor(() => chat()?.textContent.includes('Is ft in English?'));
    expect(lineTexts()).toEqual(['Pattern 1: 1 to choose.', 'Is ft in English?']);
  });

  it('hides the sentence of a turn that set nothing and asks nothing, and says what could not be set', async () => {
    services.list = [ASSISTANT];
    requests.answers.push((data) => ({
      say: 'I set ft to glosses.',
      asks: false,
      set: [{ tier: tierId(data, 'ft'), becomes: 'glosses' }],
      noticed: [],
    }));
    await open();
    await waitFor(() => chat()?.textContent.includes('could not be set'));
    expect(lineTexts()).toEqual(['Pattern 1: 1 to choose, 1 could not be set.']);
    expect(details()).toEqual(['ft: could not be set']);
    expect(chat().textContent).not.toContain('I set ft to glosses.');
    expect(becomes('ft').value).toBe('onSentence');
  });

  it('keeps a row the person set through a reply, says so, and says what could not be set (RP14)', async () => {
    services.list = [ASSISTANT];
    requests.answers.push(UTT);
    requests.answers.push((data) => ({
      say: 'Done, I left out ge.',
      asks: false,
      set: [
        { tier: tierId(data, 'ge'), becomes: 'leave out' },
        { tier: tierId(data, 'ft'), becomes: 'glosses' },
        { tier: 't99', becomes: 'leave out' },
      ],
      noticed: [],
    }));
    await open();
    await waitFor(() => chat()?.textContent.includes('Pattern 1: 3 tiers set.'));
    // The person sets ge by hand, then a reply's answer would leave it out.
    await onSelect(becomes('ge'), 'glosses');
    await reply('ge is not needed');
    await waitFor(() => chat().textContent.includes('Done,'));
    // The assistant never changes a person's row: kept, and counted.
    expect(lineTexts()).toEqual([
      'No change, 1 kept as you set it, 1 could not be set.',
      'Done, I left out ge.',
    ]);
    expect(becomes('ge').value).toBe('glosses');
    expect(marked()).not.toContain('ge becomes');
    // A reply's lines are folded under its total: the person's row, a
    // choice ft does not offer, and a tier that is not there.
    expect(runs().at(-1).querySelector('details').open).toBe(false);
    expect(details()).toEqual([
      'ge: kept as you set it',
      'ft: could not be set',
      '1 setting named no tier',
    ]);
  });

  it('counts no row as the person’s for files imported before or tiers shared by two sets', async () => {
    services.list = [ASSISTANT];
    prior.names = ['a.eaf'];
    requests.answers.push(UTT);
    requests.answers.push(UTT);
    await open([
      new File([eaf()], 'a.eaf'),
      new File([eaf()], 'b.eaf'),
      new File([eaf({ ft: 'free' })], 'c.eaf'),
    ]);
    await waitFor(() => requests.list.length >= 2);
    expect(requests.list).toHaveLength(2);
    for (const { data } of requests.list) {
      expect(data.tiers.filter((x) => x.fixed)).toEqual([]);
    }
  });

  it('leaves the table as it was when a turn fails, says so, and reads that pattern again on Retry', async () => {
    services.list = [ASSISTANT];
    requests.fail = new Error('down');
    await open();
    await waitFor(() => chat()?.textContent.includes('No answer'));
    expect(chat().textContent).toContain('No answer: Pattern 1');
    expect(becomes('ge').value).toBe('onMorpheme');
    expect(marked()).toEqual([]);
    requests.fail = null;
    requests.answers.push((data) => ({
      say: '',
      asks: false,
      set: [{ tier: tierId(data, 'ge'), becomes: 'glosses' }],
      noticed: [],
    }));
    await press('Retry');
    await waitFor(() => becomes('ge').value === 'glosses');
    expect(lineTexts()).toEqual(['Pattern 1: 1 tier set.']);
    expect(details()).toEqual(['ge: On every morpheme → Glosses']);
  });

  it('shows the words of a model that wrote and set nothing, never No answer (RP9 F5)', async () => {
    services.list = [ASSISTANT];
    requests.answers.push({ unfilled: 'empty', said: 'I think this looks fine.' });
    await open();
    await waitFor(() => chat()?.textContent.includes('I think this looks fine.'));
    expect(chat().textContent).not.toContain('No answer');
    expect(lineTexts()).toEqual(['Pattern 1: 1 to choose.', 'I think this looks fine.']);
  });

  it('asks once more for exactly the tiers left, with what each was given and may take now', async () => {
    services.list = [ASSISTANT];
    requests.answers.push((data) => ({
      say: '',
      asks: false,
      set: { [tierId(data, 'utt')]: { becomes: 'glosses' } },
      noticed: [],
    }));
    requests.answers.push((data) => ({
      say: '',
      asks: false,
      set: { [tierId(data, 'utt')]: { becomes: 'sentences' } },
      noticed: [],
    }));
    await open();
    await waitFor(() => becomes('utt').value === 'sentences');
    expect(requests.list).toHaveLength(2);
    const [, again] = requests.list;
    const utt = tierId(again.data, 'utt');
    expect(again.data.again).toEqual({
      tiers: [utt],
      refused: [
        { tier: utt, gave: 'glosses', choicesNow: ['sentences', 'on the document', 'leave out'] },
      ],
    });
    expect(Object.keys(again.schema.properties.set.properties)).toEqual([utt]);
    await waitFor(() => chat()?.textContent.includes('Pattern 1:'));
    // wd under the sentences is not set for the person: it waits.
    expect(lineTexts()).toEqual(['Pattern 1: 1 tier set, 1 to choose.']);
  });

  it('asks once more about two tiers it gave one field, with why, then sets them back as they were', async () => {
    services.list = [ASSISTANT];
    const clash = (data) => ({
      say: '',
      asks: false,
      set: {
        [tierId(data, 'utt')]: { becomes: 'sentences' },
        [tierId(data, 'ft')]: { becomes: 'on every sentence', name: 'Notes' },
        [tierId(data, 'nt')]: { becomes: 'on every sentence', name: 'Notes' },
      },
      noticed: [],
    });
    requests.answers.push(clash, clash);
    await open();
    await waitFor(() => chat()?.textContent.includes('Pattern 1:'));
    expect(requests.list).toHaveLength(2);
    const [, again] = requests.list;
    const ft = tierId(again.data, 'ft');
    const nt = tierId(again.data, 'nt');
    expect(again.data.again.tiers).toEqual(expect.arrayContaining([ft, nt]));
    const why = again.data.again.refused.find((x) => x.tier === ft).why;
    expect(why).toContain('one field, “Notes”');
    // Still one field: both are as the files set them, and nothing waits.
    expect(becomes('ft').value).toBe('onSentence');
    expect(nameBox('ft').value).toBe('ft');
    expect(text()).not.toContain('one field');
    expect(view.container.querySelector('ul[aria-label="Tiers to change"]')).toBeNull();
    expect(lineTexts()).toEqual(['Pattern 1: 1 tier set, 1 to choose.']);
  });

  it('lets the assistant take the text of a tier of numbers from its words, said in the row and In Plaid at once', async () => {
    services.list = [ASSISTANT];
    // The sentence tier holds a segment number, its words the text.
    const numbered = eaf().replace('>hola mis amigos<', '>1<');
    requests.answers.push((data) => ({
      say: '',
      asks: false,
      set: {
        [tierId(data, 'utt')]: { becomes: 'sentences', textFromWords: true },
        [tierId(data, 'wd')]: { becomes: 'words' },
      },
      noticed: [],
    }));
    await open([new File([numbered], 'a.eaf')], { pick: {} });
    await waitFor(() => becomes('utt')?.value === 'sentences');
    const textFrom = () =>
      view.container.querySelector('select[aria-label="Text of the sentences of utt"]');
    await waitFor(() => textFrom()?.value === 'words');
    expect(textFrom().value).toBe('words');
    await waitFor(() => preview().textContent.includes('amigos'));
    expect(details()).toEqual(['utt → Sentences', 'wd → Words', 'utt: text from the words']);
  });

  it('says why there is no answer where the service says it', async () => {
    services.list = [ASSISTANT];
    requests.answers.push({ unfilled: 'busy' });
    await open();
    await waitFor(() => chat()?.textContent.includes('No answer'));
    expect(chat().textContent).toContain('No answer (busy): Pattern 1');
  });

  it('freezes the table while a reply’s turn is out, and Stop ends it', async () => {
    services.list = [ASSISTANT];
    requests.answers.push(() => ({ say: 'Fine.', asks: false, set: [], noticed: [] }));
    await open();
    await waitFor(() => chat()?.textContent.includes('Pattern 1: 1 to choose.'));
    requests.hold = true;
    await reply('Anything else?');
    await waitFor(() => chat().textContent.includes('Reading'));
    expect(frozen(becomes('ge'))).toBe(true);
    expect(chat().textContent).toContain('Reading Pattern 1 of 1: waiting');
    // The reply field and Send wait too.
    expect(chat().querySelector('input[aria-label="Reply"]').disabled).toBe(true);
    expect(button('Send').disabled).toBe(true);
    // Pressed, Stop has the focus, as a click gives it.
    chat().querySelector('[data-assistant-stop]').focus();
    await click(chat().querySelector('[data-assistant-stop]'));
    expect(chat().querySelector('input[aria-label="Reply"]').disabled).toBe(false);
    expect(frozen(becomes('ge'))).toBe(false);
    // The Stop button gone, the reply field has the focus, never the page.
    expect(document.activeElement).toBe(chat().querySelector('input[aria-label="Reply"]'));
    // What it did not read is said, with Retry, as a turn of that reply.
    expect(chat().textContent).toContain('Stopped. Not read: Pattern 1');
    requests.hold = false;
    requests.answers.push(() => ({ say: 'Nothing else.', asks: false, set: [], noticed: [] }));
    await press('Retry');
    await waitFor(() => chat().textContent.includes('Nothing else.'));
    expect(requests.list.at(-1).data.replied).toBe(true);
  });

  it('reads a reply’s pattern again on Retry as a turn of that reply', async () => {
    services.list = [ASSISTANT];
    requests.answers.push(() => ({ say: 'Fine.', asks: false, set: [], noticed: [] }));
    await open();
    await waitFor(() => chat()?.textContent.includes('Pattern 1: 1 to choose.'));
    requests.answers.push({ unfilled: 'busy' });
    await reply('Keep ge on every morpheme.');
    await waitFor(() => chat().textContent.includes('No answer (busy)'));
    requests.answers.push(() => ({ say: 'Kept.', asks: false, set: [], noticed: [] }));
    await press('Retry');
    await waitFor(() => chat().textContent.includes('Kept.'));
    expect(requests.list.at(-1).data.replied).toBe(true);
  });

  it('shows the answer to a reply though it set nothing, and an empty answer as no change', async () => {
    services.list = [ASSISTANT];
    requests.answers.push(() => ({ say: '', asks: false, set: [], noticed: [] }));
    await open();
    await waitFor(() => chat()?.textContent.includes('Pattern 1: 1 to choose.'));
    expect(chat().textContent).not.toContain('No answer');
    expect([...chat().querySelectorAll('button')].map((b) => b.textContent)).not.toContain('Retry');
    requests.answers.push(() => ({
      say: 'The table looks right to me.',
      asks: false,
      set: [],
      noticed: [],
    }));
    await reply('Can you make the rest look better?');
    await waitFor(() => chat().textContent.includes('The table looks right to me.'));
  });

  it('can be left out on the Files step', async () => {
    services.list = [ASSISTANT];
    view = await renderComponent(
      <MemoryRouter initialEntries={['/projects/p1/import-elan']}>
        <Routes>
          <Route path="/projects/:projectId/import-elan" element={<ImportElanWizard />} />
        </Routes>
      </MemoryRouter>,
    );
    for (let i = 0; i < 20 && !view.container.querySelector('select'); i += 1) {
      await view.step(settle);
    }
    const choice = view.container.querySelector('select');
    expect([...choice.options].map((o) => o.textContent)).toEqual(['Helper', 'None']);
  });
});
