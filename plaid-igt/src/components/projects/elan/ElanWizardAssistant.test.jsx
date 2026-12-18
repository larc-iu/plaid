import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { serviceCache } from '@ui/components/assistant/jobs.js';

// The assistant beside the ELAN wizard, with a faked assistant: chosen on the
// Files step with None beside it, its turns run after Files with no click,
// the steps frozen meanwhile, its answers landing as the steps' selections
// and its words in a chat box of their own, with what each turn set. A reply,
// a failed turn, a stopped one, and no choice at all with no assistant
// online. The import itself is faked: what the finished import shows of what
// the turns noticed.

const requests = vi.hoisted(() => ({
  list: [],
  answers: [],
  fail: null,
  hold: false,
  holdFrom: Infinity,
}));
const services = vi.hoisted(() => ({ list: [] }));
const auth = vi.hoisted(() => ({
  client: {
    server: { limits: async () => null },
    projects: { get: async () => ({ id: 'p1', name: 'Corpus' }) },
    messages: {
      discoverServices: async () => services.list,
      requestService: (projectId, serviceId, data, timeout, onProgress, signal) => {
        requests.list.push({
          serviceId,
          op: data.op,
          task: data.task,
          data: JSON.parse(data.data),
          schema: JSON.parse(data.schema),
          signal,
        });
        if (requests.hold || requests.list.length > requests.holdFrom) {
          return new Promise((resolve, reject) =>
            signal.addEventListener('abort', () => reject(new Error('stopped'))),
          );
        }
        if (requests.fail) return Promise.reject(requests.fail);
        const answer = requests.answers.shift();
        const reply = typeof answer === 'function' ? answer(requests.list.at(-1).data) : answer;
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
vi.mock('../../../import/stamps', async (real) => ({
  ...(await real()),
  priorImports: async () => ({ find: () => null }),
  rereadPriorImports: () => {},
}));
vi.mock('../../../domain/fieldInventory', () => ({
  existingFields: () => ({ Sentence: [{ id: 'f1', name: 'Translation' }], Word: [], Morpheme: [] }),
}));
vi.mock('../../../export/exportLayers', () => ({
  discoverExportLayers: () => ({ fieldLangs: {} }),
}));
// Each run of the import: the names core gives the documents it makes, and
// whether the run then fails. With none queued, the names sent.
const ingest = { runs: [] };
vi.mock('../../../import/ingest', async (real) => ({
  ...(await real()),
  splitForIngest: () => [],
  ingestStructure: async (client, structure, { onPart }) => {
    const run = ingest.runs.shift() ?? { names: structure.documents.map((d) => d.name) };
    run.names.forEach((name, i) => onPart?.(i, { documents: [{ id: `id-${name}`, name }] }));
    if (run.fail) throw new Error('The connection went.');
    return { recordingsAdded: 0, warnings: [], failures: [] };
  },
}));
vi.mock('../../../import/elan/plan', async (real) => ({
  ...(await real()),
  planElanAddition: () => ({
    documents: [{ name: 'a' }],
    sources: ['a.eaf'],
    warnings: [],
    results: { imported: 1, redone: 0, copied: 0, skipped: 0, done: 0, recordingsAdded: 0 },
  }),
}));
vi.mock('@/domain/igtConfig', async (real) => ({ ...(await real()), readImportState: () => null }));
vi.mock('@/utils/tokenizationUtils', async (real) => ({
  ...(await real()),
  getIgnoredTokensConfig: () => undefined,
}));

const { ImportElanWizard } = await import('../ImportElanWizard.jsx');

// Sentences `utt`, words `wd`, a part of speech `ps` of each word and a
// translation `ft` of each sentence.
const EAF = (() => {
  const ref = (id, of, v, prev) =>
    `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${of}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/></TIME_ORDER>
<TIER TIER_ID="utt" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>hola amigos</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="sub" PARENT_REF="utt">${ref('w1', 'a1', 'hola')}${ref('w2', 'a1', 'amigos', 'w1')}</TIER>
<TIER TIER_ID="ps" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="wd">${ref('p1', 'w1', 'INTJ')}${ref('p2', 'w2', 'NOUN')}</TIER>
<TIER TIER_ID="ft" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="utt">${ref('f1', 'a1', 'hello friends')}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`;
})();

const ASSISTANT = (id, extras = {}) => ({
  serviceId: id,
  serviceName: `Helper ${id.split(':').at(-1)}`,
  online: true,
  extras: { tasks: ['assist'], app: 'igt', record: 4, fill: 1, ...extras },
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

let view;
beforeEach(() => {
  serviceCache.clear();
  requests.list = [];
  requests.answers = [];
  requests.fail = null;
  requests.hold = false;
  requests.holdFrom = Infinity;
  services.list = [ASSISTANT('igt:assist:one', { disclosure: 'Runs on a model at IU.' })];
});
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const text = () => view.container.textContent;
const card = () => view.container.querySelector('form');
const title = () => card().querySelector('h2').textContent;
const preview = () => view.container.querySelector('aside').textContent;
const button = (name) =>
  [...view.container.querySelectorAll('button')].find((b) => b.textContent.trim() === name);
const press = (name) =>
  view.step(async () => {
    button(name).click();
    await settle();
  });
const checked = () =>
  [...card().querySelectorAll('input[type="radio"]')].find((r) => r.checked)?.closest('label')
    .textContent;
const choice = () => view.container.querySelector('select');
// The chat box, and the controls in it.
const chat = () => view.container.querySelector('section[aria-label="Assistant"]');
const controls = () =>
  [...chat().querySelectorAll('button, input, select, textarea')].map(
    (el) => el.getAttribute('aria-label') ?? el.textContent.trim(),
  );
const radios = () => [...card().querySelectorAll('input[type="radio"]')];
// Disabled, by itself or by a disabled fieldset round it (which jsdom does not
// read as :disabled, as browsers do).
const frozen = (el) => el.matches(':disabled') || !!el.closest('fieldset[disabled]');
const becomes = (name) => card().querySelector(`select[aria-label="What ${name} becomes"]`);
const pick = (label) =>
  view.step(async () => {
    radios()
      .find((r) => r.closest('label').textContent.startsWith(label))
      .click();
    await settle();
  });
const marked = () =>
  [...card().querySelectorAll('[aria-label="Set by the assistant"]')].map(
    (m) => m.closest('label, tr').textContent,
  );
const typeReply = (value) =>
  view.step(async () => {
    const box = chat().querySelector('input[aria-label="Reply"]');
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    set.call(box, value);
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
  });
const toReview = async () => {
  for (let i = 0; i < 10 && title() !== 'Review'; i += 1) await press('Next');
};

// Where a link from the finished import lands: the address and the first
// message it handed over.
const Landed = () => {
  const location = useLocation();
  return (
    <p data-landed={`${location.pathname}${location.search}`}>{location.state?.assistantDraft}</p>
  );
};

const open = async (files = [new File([EAF], 'a.eaf')]) => {
  view = await renderComponent(
    <MemoryRouter initialEntries={['/projects/p1/import-elan']}>
      <Routes>
        <Route path="/projects/:projectId/import-elan" element={<ImportElanWizard />} />
        <Route path="/projects/:projectId" element={<Landed />} />
      </Routes>
    </MemoryRouter>,
  );
  await view.step(settle);
  const input = view.container.querySelector('input[type="file"]');
  Object.defineProperty(input, 'files', {
    value: files,
    configurable: true,
  });
  await view.step(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
    for (let i = 0; i < 50 && !text().includes('a.eaf'); i += 1) await settle();
  });
};

// The short id the request gives a question (by kind, or by tier for a tier
// question) and a tier.
const q = (data, pick) =>
  data.questions.find((x) => (x.ask === 'tier' ? x.tier === pick : x.ask === pick))?.id;
const tier = (data, name) =>
  data.questions.flatMap((x) => x.choices).find((c) => c.tier === name)?.value;

// A turn that leaves the translation open: sentences, words and the part of
// speech.
const FIRST = (data) => ({
  say: 'Is “INTJ” a part of speech?',
  answers: [
    { question: q(data, 'sentences'), value: tier(data, 'utt') },
    { question: q(data, 'words'), value: tier(data, 'wd') },
    { question: q(data, 'ps'), value: 'word field', name: 'POS' },
  ],
});
// A turn that answers everything: the same and the translation into the
// project's field.
const FULL = (data) => ({
  say: 'All set. I was unsure of ps.',
  answers: [
    ...FIRST(data).answers,
    { question: q(data, 'ft'), value: 'sentence field', name: 'Translation' },
  ],
});
// A turn that answers nothing, only says something.
const SAYS = (say) => () => ({ say, answers: [] });
// Three files of three layouts: the translation tier named ft, free, trans.
const THREE = () => [
  new File([EAF], 'a.eaf'),
  new File([EAF.replaceAll('"ft"', '"free"')], 'b.eaf'),
  new File([EAF.replaceAll('"ft"', '"trans"')], 'c.eaf'),
];
const DONE = 'Done: every file has had its turn. The steps are yours to check.';
const files = (r) => r.data.questions.flatMap((x) => x.files ?? []);

describe('the assistant in the ELAN wizard', () => {
  it('offers no choice and goes on by hand with no assistant online', async () => {
    services.list = [ASSISTANT('igt:assist:one', { fill: undefined })];
    await open();
    expect(choice()).toBeNull();
    await press('Next');
    expect(title()).toBe('Sentences');
    expect(checked()).toContain('utt');
    expect(requests.list).toEqual([]);
    expect(chat()).toBeNull();
  });

  it('goes on by hand with None chosen, and shows no chat', async () => {
    services.list = [ASSISTANT('igt:assist:two'), ASSISTANT('igt:assist:one')];
    await open();
    // The first assistant by id is preselected, None beside them.
    expect([...choice().options].map((o) => o.textContent)).toEqual([
      'Helper one',
      'Helper two',
      'None',
    ]);
    expect(choice().value).toBe('igt:assist:one');
    await view.step(async () => {
      choice().value = '';
      choice().dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
    });
    await press('Next');
    expect(title()).toBe('Sentences');
    expect(requests.list).toEqual([]);
    expect(chat()).toBeNull();
  });

  it('runs one turn after Files with no click, the answers landing as the steps’ selections', async () => {
    requests.answers = [FULL];
    await open();
    await press('Next');
    expect(requests.list).toHaveLength(1);
    const [first] = requests.list;
    expect(first.op).toBe('fill');
    expect(first.serviceId).toBe('igt:assist:one');
    expect(first.data.language).toBe('en');
    expect(first.data.questions.map((x) => x.tier ?? x.ask)).toEqual([
      'sentences',
      'words',
      'ps',
      'ft',
    ]);
    expect(chat().textContent).toContain(DONE);
    // On the first step, filled, the person's again.
    expect(title()).toBe('Sentences');
    expect(checked()).toContain('utt');
    expect(radios().every((r) => !frozen(r))).toBe(true);
    await press('Next');
    expect(title()).toBe('Words');
    expect(checked()).toContain('wd');
    await press('Next');
    expect(title()).toBe('Other tiers');
    expect(becomes('ps').value).toBe('wordField');
    expect(card().querySelector('input[aria-label="Field for ps"]').value).toBe('POS');
    expect(card().querySelector('select[aria-label="Field for ft"]').value).toBe('Translation');
    expect(preview()).toContain('INTJ');
    expect(preview()).toContain('hello friends');
    await press('Next');
    expect(title()).toBe('Review');
    expect(requests.list).toHaveLength(1);
  });

  it('gives each layout one turn, in order, whatever a turn leaves open, and says what is open', async () => {
    requests.answers = [FIRST, SAYS('Nothing I can tell.'), SAYS('The same as before.')];
    await open(THREE());
    await press('Next');
    // a.eaf with its open translation asked once, then b.eaf, then c.eaf.
    expect(requests.list).toHaveLength(3);
    expect(requests.list.map((r) => files(r).at(-1))).toEqual(['a.eaf', 'b.eaf', 'c.eaf']);
    const heads = [...chat().querySelectorAll('div > p.font-medium')].map((p) => p.textContent);
    expect(heads).toEqual(['a.eaf', 'b.eaf', 'c.eaf']);
    const accounts = [...chat().querySelectorAll('p.text-xs:not(.font-medium)')]
      .map((p) => p.textContent)
      .filter((x) => x !== DONE);
    expect(accounts[0]).toBe('Sentences: utt.Words: wd.Fields: ps.Still open: Other tiers.');
    expect(accounts[1]).toBe('Still open: Other tiers.');
    expect(chat().textContent).toContain(DONE);
    // The open question is the person's: the step is there to answer.
    await view.step(async () => {
      [...chat().querySelectorAll('button')].find((b) => b.textContent === 'Other tiers').click();
      await settle();
    });
    expect(title()).toBe('Other tiers');
  });

  it('keeps every word of the assistant in the chat, none in the steps', async () => {
    const long = `${'All is clear. '.repeat(30)}Only ps was unsure.`;
    requests.answers = [(data) => ({ ...FULL(data), say: long })];
    await open();
    await press('Next');
    expect(chat().textContent).toContain(long.trim());
    for (let i = 0; i < 4; i += 1) {
      if (i) await press('Next');
      expect(card().textContent).not.toContain('Only ps was unsure');
      expect(card().textContent).not.toContain('Ask the assistant');
    }
    expect(title()).toBe('Review');
  });

  it('says under each message what the turn set, from the answers applied, each step a link, and names what did not apply', async () => {
    requests.answers = [
      (data) => ({
        ...FIRST(data),
        answers: [
          ...FIRST(data).answers,
          { question: 'q99', value: 'skip' },
          { question: q(data, 'ft'), value: 'no such value' },
        ],
      }),
    ];
    await open();
    await press('Next');
    const [account] = [...chat().querySelectorAll('p.text-xs')].map((p) => p.textContent);
    expect(account).toBe(
      'Sentences: utt.Words: wd.Fields: ps.Not applied: “q99”, no question asked, ft.Still open: Other tiers.',
    );
    // The chat's controls: its links to the steps, the reply and Send.
    expect(controls()).toEqual(['Sentences', 'Words', 'Fields', 'Other tiers', 'Reply', 'Send']);
    const go = (name) =>
      view.step(async () => {
        [...chat().querySelectorAll('button')].find((b) => b.textContent === name).click();
        await settle();
      });
    await go('Fields');
    expect(title()).toBe('Other tiers');
    await go('Words');
    expect(title()).toBe('Words');
  });

  it('marks a choice the assistant set until the person changes it', async () => {
    requests.answers = [FULL];
    await open();
    await press('Next');
    expect(marked()).toEqual([expect.stringContaining('utt')]);
    await press('Next');
    await press('Next');
    expect(title()).toBe('Other tiers');
    expect(marked()).toEqual([expect.stringMatching(/^ps/), expect.stringMatching(/^ft/)]);
    await view.step(async () => {
      becomes('ft').value = 'off';
      becomes('ft').dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
    });
    expect(marked()).toEqual([expect.stringMatching(/^ps/)]);
    await press('Back');
    expect(title()).toBe('Words');
    expect(marked()).toEqual([expect.stringContaining('wd')]);
    await pick('None');
    expect(marked()).toEqual([]);
  });

  it('freezes the steps while a turn is out, the same elements there, and Stop gives them back', async () => {
    requests.hold = true;
    await open();
    await press('Next');
    expect(title()).toBe('Sentences');
    const radio = radios()[0];
    expect(radio.checked).toBe(true);
    expect(frozen(radio)).toBe(true);
    expect(frozen(button('Next'))).toBe(true);
    expect(frozen(button('Back'))).toBe(true);
    // The strip's Files chip too.
    expect(frozen(view.container.querySelector('ol button'))).toBe(true);
    expect(chat().textContent).toContain('Reading a.eaf (1 of 1 layout)');
    // The chat holds nothing but the reply, Send and Stop.
    expect(controls()).toEqual(['Stop', 'Reply', 'Send']);
    await press('Stop');
    expect(requests.list[0].signal.aborted).toBe(true);
    expect(radios()[0]).toBe(radio);
    expect(frozen(radio)).toBe(false);
    expect(frozen(button('Next'))).toBe(false);
    expect(text()).not.toContain('The assistant gave no answer.');
  });

  it('moves the focus to Stop while the steps are frozen, and back into the step after', async () => {
    requests.hold = true;
    await open();
    button('Next').focus();
    await press('Next');
    expect(document.activeElement).toBe(button('Stop'));
    await press('Stop');
    expect(document.activeElement).toBe(radios().find((r) => r.checked));
  });

  it('reads out the messages, not the buttons', async () => {
    requests.hold = true;
    await open();
    await press('Next');
    const live = chat().querySelector('[aria-live]');
    expect(live.querySelector('button')).toBeNull();
    expect(chat().querySelector('[role="status"]').textContent).toContain('Reading a.eaf');
  });

  it('heads each layout’s turn by its files while it reads them', async () => {
    const other = EAF.replaceAll('"ft"', '"free"');
    requests.answers = [FULL];
    requests.holdFrom = 1;
    await open([new File([EAF], 'a.eaf'), new File([other], 'b.eaf')]);
    await press('Next');
    expect(requests.list).toHaveLength(2);
    expect(chat().textContent).toContain('Reading b.eaf (2 of 2 layouts)');
    expect(chat().querySelector('div > p.font-medium').textContent).toBe('a.eaf');
    expect(frozen(radios()[0])).toBe(true);
    await press('Stop');
    expect(frozen(radios()[0])).toBe(false);
  });

  it('gives a turn to a file added later, and none again to the files that had theirs', async () => {
    requests.answers = [FULL, SAYS('free is the translation too.')];
    await open();
    await press('Next');
    expect(requests.list).toHaveLength(1);
    // Back to Files and on: no more turns.
    await press('Back');
    expect(title()).toBe('Files');
    await press('Next');
    expect(requests.list).toHaveLength(1);
    // A file of another layout: its turn.
    await press('Back');
    const input = view.container.querySelector('input[type="file"]');
    Object.defineProperty(input, 'files', {
      value: [new File([EAF.replaceAll('"ft"', '"free"')], 'b.eaf')],
      configurable: true,
    });
    await view.step(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
      for (let i = 0; i < 50 && !text().includes('b.eaf'); i += 1) await settle();
    });
    await press('Next');
    expect(requests.list).toHaveLength(2);
    expect(files(requests.list[1]).at(-1)).toBe('b.eaf');
    expect(chat().textContent).toContain('free is the translation too.');
  });

  it('keeps a removed file’s message, its steps no longer links', async () => {
    requests.answers = [FULL, SAYS('x')];
    await open([new File([EAF], 'a.eaf'), new File([EAF.replaceAll('"ft"', '"free"')], 'b.eaf')]);
    await press('Next');
    await press('Back');
    await view.step(async () => {
      view.container.querySelector('button[aria-label="Remove b.eaf"]').click();
      await settle();
    });
    await press('Next');
    expect(requests.list).toHaveLength(2);
    // b.eaf's message stays, its "Still open" step now plain text.
    expect(chat().textContent).toContain('b.eaf');
    const links = [...chat().querySelectorAll('button')].map((b) => b.textContent);
    expect(links).not.toContain('Other tiers');
    expect(links).toContain('Sentences');
  });

  it('forgets the chat and the marks with None, and starts afresh when chosen again', async () => {
    requests.answers = [FULL, FULL];
    await open();
    await press('Next');
    expect(marked()).toHaveLength(1);
    await press('Back');
    const setChoice = (value) =>
      view.step(async () => {
        choice().value = value;
        choice().dispatchEvent(new Event('change', { bubbles: true }));
        await settle();
      });
    await setChoice('');
    await press('Next');
    expect(chat()).toBeNull();
    expect(marked()).toEqual([]);
    await press('Back');
    await setChoice('igt:assist:one');
    await press('Next');
    expect(requests.list).toHaveLength(2);
    expect(marked()).toHaveLength(1);
  });

  it('sends a reply as one more turn over the step’s layout, the person’s changes standing', async () => {
    requests.answers = [FULL, SAYS('Kept.')];
    await open();
    await press('Next');
    await press('Next');
    await pick('None'); // no words, the person's
    await typeReply('ps is the word class');
    await press('Send');
    expect(requests.list).toHaveLength(2);
    const again = requests.list[1].data;
    // ps is under no words now: not asked.
    expect(again.questions.map((x) => x.tier ?? x.ask)).toEqual(['sentences', 'words', 'ft']);
    const words = again.proposed.find((x) => x.question === q(again, 'words'));
    expect(words.value).toBe('none');
    expect(again.conversation.at(-1)).toEqual({ by: 'person', wrote: 'ps is the word class' });
    expect(chat().textContent).toContain('ps is the word class');
    expect(chat().textContent).toContain('Kept.');
    // The person's answer stands.
    expect(checked()).toContain('None');
  });

  it('sends a reply on Review to every layout with a question open', async () => {
    requests.answers = [
      FIRST,
      SAYS('b'),
      SAYS('c'),
      SAYS('again a'),
      SAYS('again b'),
      SAYS('again c'),
    ];
    await open(THREE());
    await press('Next');
    await toReview();
    await typeReply('the translations go in Translation');
    await press('Send');
    expect(requests.list.slice(3).map((r) => files(r).at(-1))).toEqual(['a.eaf', 'b.eaf', 'c.eaf']);
  });

  it('says a failed turn in the chat with Retry, and leaves the steps usable', async () => {
    requests.fail = new Error('The assistant gave no answer.');
    await open();
    await press('Next');
    expect(chat().textContent).toContain('The assistant gave no answer.');
    expect(card().textContent).not.toContain('The assistant gave no answer.');
    expect(title()).toBe('Sentences');
    expect(checked()).toContain('utt');
    expect(frozen(radios()[0])).toBe(false);
    expect(frozen(button('Next'))).toBe(false);
    expect(button('Next').disabled).toBe(false);
    requests.fail = null;
    requests.answers = [FULL];
    await press('Retry');
    expect(requests.list).toHaveLength(2);
    expect(chat().textContent).not.toContain('The assistant gave no answer.');
    expect(chat().textContent).toContain('All set. I was unsure of ps.');
  });

  it('takes an answer with nothing that fits as a failed turn', async () => {
    requests.answers = [{ say: '', answers: [{ question: 'q9', value: 'skip' }] }];
    await open();
    await press('Next');
    expect(chat().textContent).toContain('The assistant gave no answer.');
    expect(title()).toBe('Sentences');
  });

  it('keeps a first turn with no answer in the chat, on the first step with its preview', async () => {
    requests.answers = [{ say: 'Which tier holds the sentences?', answers: [] }];
    await open();
    await press('Next');
    expect(chat().textContent).toContain('Which tier holds the sentences?');
    expect(title()).toBe('Sentences');
    expect(preview()).toContain('amigos');
  });

  it('notes a new field whose name reads like one the project has', async () => {
    requests.answers = [
      (data) => ({
        say: 'ok',
        answers: [{ question: q(data, 'ft'), value: 'sentence field', name: 'translation' }],
      }),
    ];
    await open();
    await press('Next');
    for (let i = 0; i < 4 && title() !== 'Other tiers'; i += 1) await press('Next');
    expect(card().textContent).toContain('new field, and this project already has “Translation”');
  });

  describe('what the turns noticed, on the finished import', () => {
    const PAUSE = { what: 'Pause marks stand as words', example: '<p:>' };
    const MIXED = { what: 'Two languages in one tier', example: 'hello amigos' };
    const link = (name) =>
      [...view.container.querySelectorAll('a')].find((a) => a.textContent.trim() === name);
    const importAll = async () => {
      await toReview();
      await press('Import 1 document');
      await view.step(async () => {
        for (let i = 0; i < 50 && !text().includes('Import complete'); i += 1) await settle();
      });
    };

    it('lists what every turn noticed and links to the Assistant tab with a first message', async () => {
      requests.answers = [
        (data) => ({ ...FIRST(data), noticed: [PAUSE, MIXED] }),
        // A later turn about the same files sees other examples: what the
        // first noticed stays.
        () => ({ say: 'Translation it is.', answers: [], noticed: [PAUSE] }),
      ];
      await open();
      await press('Next');
      // Never shown during the turns.
      expect(text()).not.toContain('Pause marks');
      await typeReply('ft is the translation');
      await press('Send');
      await importAll();
      expect(text()).toContain('To clean up');
      expect(text()).toContain('Pause marks stand as words: “<p:>”');
      expect(text()).toContain('Two languages');
      const clean = link('Clean up');
      expect(clean.getAttribute('href')).toBe('/projects/p1?tab=assistant');
      // Clean up is the first action, Open project beside it.
      expect(link('Open project').className).toContain('border');
      await view.step(async () => {
        clean.click();
        await settle();
      });
      const landed = view.container.querySelector('[data-landed]');
      expect(landed.dataset.landed).toBe('/projects/p1?tab=assistant');
      expect(landed.textContent).toBe(
        'Help me clean up “a”, a document just imported from ELAN.\nWhat looks odd:\n- Pause marks stand as words: “<p:>”\n- Two languages in one tier: “hello amigos”',
      );
    });

    it('names the documents by the names core gave them, a failed attempt’s too', async () => {
      requests.answers = [(data) => ({ ...FULL(data), noticed: [PAUSE] })];
      ingest.runs = [{ names: ['a (2)'], fail: true }, { names: ['b'] }];
      await open();
      await press('Next');
      await toReview();
      await press('Import 1 document');
      await view.step(async () => {
        for (let i = 0; i < 50 && !text().includes('Failed to import'); i += 1) await settle();
      });
      await press('Retry import');
      await view.step(async () => {
        for (let i = 0; i < 50 && !text().includes('Import complete'); i += 1) await settle();
      });
      await view.step(async () => {
        link('Clean up').click();
        await settle();
      });
      expect(view.container.querySelector('[data-landed]').textContent).toMatch(
        /^Help me clean up “a \(2\)”, “b”, documents just imported from ELAN\./,
      );
    });

    it('keeps what was noticed when the person changes the answers', async () => {
      requests.answers = [(data) => ({ ...FIRST(data), noticed: [PAUSE] })];
      await open();
      await press('Next');
      await press('Next');
      await pick('None');
      await importAll();
      expect(text()).toContain('Pause marks stand as words: “<p:>”');
      expect(link('Clean up')).toBeDefined();
    });

    it('shows the finished import as before when nothing was noticed', async () => {
      requests.answers = [(data) => ({ ...FULL(data), noticed: [] })];
      await open();
      await press('Next');
      await importAll();
      expect(text()).toContain('Import complete');
      expect(text()).not.toContain('To clean up');
      expect(link('Clean up')).toBeUndefined();
      expect(link('Open project').className).not.toContain('border');
    });
  });
});
