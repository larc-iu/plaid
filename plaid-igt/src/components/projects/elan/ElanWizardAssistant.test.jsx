import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { serviceCache } from '@ui/components/assistant/jobs.js';

// The assistant that leads the ELAN wizard, with a faked assistant: chosen on
// the Files step with None beside it, each turn one fill request whose
// answers show in a list and in the preview before Yes, Yes on to Review, No
// to the plain step, a reply that makes a second turn, a failed turn, a
// stopped one, and no choice at all with no assistant online. The import
// itself is faked: what the finished import shows of what the turns noticed.

const requests = vi.hoisted(() => ({ list: [], answers: [], fail: null, hold: false }));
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
        if (requests.hold) {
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
const proposed = () => [...card().querySelectorAll('li')].map((li) => li.textContent);

// Where a link from the finished import lands: the address and the first
// message it handed over.
const Landed = () => {
  const location = useLocation();
  return (
    <p data-landed={`${location.pathname}${location.search}`}>{location.state?.assistantDraft}</p>
  );
};

const open = async () => {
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
    value: [new File([EAF], 'a.eaf')],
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

// The first turn: sentences, words and the part of speech.
const FIRST = (data) => ({
  say: 'Is “INTJ” a part of speech?',
  answers: [
    { question: q(data, 'sentences'), value: tier(data, 'utt') },
    { question: q(data, 'words'), value: tier(data, 'wd') },
    { question: q(data, 'ps'), value: 'word field', name: 'POS' },
  ],
});
// The second: the translation into the project's field.
const SECOND = (data) => ({
  say: 'And “hello friends” the translation?',
  answers: [{ question: q(data, 'ft'), value: 'sentence field', name: 'Translation' }],
});

describe('the assistant in the ELAN wizard', () => {
  it('offers no choice and goes on by hand with no assistant online', async () => {
    services.list = [ASSISTANT('igt:assist:one', { fill: undefined })];
    await open();
    expect(choice()).toBeNull();
    await press('Next');
    expect(title()).toBe('Sentences');
    expect(checked()).toContain('utt');
    expect(requests.list).toEqual([]);
  });

  it('goes on by hand with None chosen', async () => {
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
    expect(button('Ask the assistant')).toBeUndefined();
  });

  it('leads with Yes through to Review, the answers in the preview before each Yes', async () => {
    requests.answers = [FIRST, SECOND];
    await open();
    await press('Next');
    expect(requests.list).toHaveLength(1);
    const [first] = requests.list;
    expect(first.op).toBe('fill');
    expect(first.serviceId).toBe('igt:assist:one');
    expect(first.task).toMatch(/as jargon-less|ELAN files/);
    expect(first.data.language).toBe('en');
    expect(first.data.questions.map((x) => x.tier ?? x.ask)).toEqual([
      'sentences',
      'words',
      'ps',
      'ft',
    ]);
    expect(text()).toContain('Is “INTJ” a part of speech?');
    expect(proposed()).toEqual(['utt→Sentences', 'wd→Words', 'ps→POSnew word field']);
    // In the preview before Yes: the words and their part of speech.
    expect(preview()).toContain('INTJ');
    expect(preview()).not.toContain('hello friends');
    await press('Yes');
    expect(requests.list).toHaveLength(2);
    const second = requests.list[1].data;
    expect(second.questions.map((x) => x.tier)).toEqual(['ft']);
    expect(second.answered.map((x) => x.tier)).toEqual(['utt', 'wd', 'ps']);
    expect(second.conversation).toEqual([
      expect.objectContaining({ by: 'assistant', say: 'Is “INTJ” a part of speech?' }),
      { by: 'person', pressed: 'Yes' },
    ]);
    expect(proposed()).toEqual(['ft→Translation']);
    expect(preview()).toContain('hello friends');
    await press('Yes');
    // Nothing is open: Review, the person's, and no third request.
    expect(requests.list).toHaveLength(2);
    expect(title()).toBe('Review');
    expect(button('Import 1 document')).toBeDefined();
  });

  it('opens the plain step with No, the answers kept before it and its own dropped', async () => {
    requests.answers = [FIRST];
    await open();
    await press('Next');
    await press('No');
    // The first question the turn answered, as preselected.
    expect(title()).toBe('Sentences');
    expect(checked()).toContain('utt');
    await press('Next');
    await press('Next');
    expect(title()).toBe('ps');
    expect(card().querySelector('input[aria-label="Field name"]').value).toBe('ps');
    // And the person can hand back.
    requests.answers = [SECOND];
    await press('Ask the assistant');
    expect(requests.list).toHaveLength(2);
    expect(requests.list[1].data.questions.map((x) => x.tier)).toEqual(['ps', 'ft']);
    expect(requests.list[1].data.conversation.at(-1)).toEqual({ by: 'person', pressed: 'No' });
    expect(proposed()).toEqual(['ft→Translation']);
  });

  it('sends a reply as a second turn over the same open questions, the proposal standing', async () => {
    requests.answers = [FIRST, SECOND];
    await open();
    await press('Next');
    const box = card().querySelector('input[aria-label="Reply"]');
    await view.step(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      set.call(box, 'ps is the word class');
      box.dispatchEvent(new Event('input', { bubbles: true }));
      await settle();
    });
    await press('Send');
    expect(requests.list).toHaveLength(2);
    const again = requests.list[1].data;
    // The same questions again, with the first turn's answers as proposed.
    expect(again.questions.map((x) => x.tier ?? x.ask)).toEqual(['sentences', 'words', 'ps', 'ft']);
    expect(again.proposed.map((x) => x.value)).toEqual(['t1', 't2', 'word field']);
    expect(again.conversation.at(-1)).toEqual({ by: 'person', wrote: 'ps is the word class' });
    expect(text()).toContain('ps is the word class');
    expect(text()).toContain('And “hello friends” the translation?');
    // The list is the first turn's answers with the second's.
    expect(proposed()).toEqual([
      'utt→Sentences',
      'wd→Words',
      'ps→POSnew word field',
      'ft→Translation',
    ]);
  });

  it('says a failed turn in one line and opens the plain step', async () => {
    requests.fail = new Error('The assistant gave no answer.');
    await open();
    await press('Next');
    expect(text()).toContain('The assistant gave no answer.');
    expect(title()).toBe('Sentences');
    expect(checked()).toContain('utt');
    await press('Next');
    expect(text()).not.toContain('The assistant gave no answer.');
  });

  it('takes an answer with nothing that fits as a failed turn', async () => {
    requests.answers = [{ say: '', answers: [{ question: 'q9', value: 'skip' }] }];
    await open();
    await press('Next');
    expect(text()).toContain('The assistant gave no answer.');
    expect(title()).toBe('Sentences');
  });

  it('stops a turn in flight and opens the plain step', async () => {
    requests.hold = true;
    await open();
    await press('Next');
    expect(button('Stop')).toBeDefined();
    expect(button('Yes')).toBeUndefined();
    await press('Stop');
    expect(requests.list[0].signal.aborted).toBe(true);
    expect(title()).toBe('Sentences');
    expect(text()).not.toContain('The assistant gave no answer.');
  });

  it('keeps the turn’s answers with Choose myself', async () => {
    requests.answers = [FIRST];
    await open();
    await press('Next');
    await press('Choose myself');
    expect(title()).toBe('Sentences');
    await press('Next');
    await press('Next');
    expect(title()).toBe('ps');
    expect(card().querySelector('input[aria-label="Field name"]').value).toBe('POS');
  });

  it('opens the earliest open step with No or Choose myself, not the answer listed first', async () => {
    const ONLY_FT = (data) => ({
      say: 'Is “hello friends” the translation?',
      answers: [{ question: q(data, 'ft'), value: 'skip' }],
    });
    requests.answers = [ONLY_FT, ONLY_FT];
    await open();
    await press('Next');
    expect(proposed()).toEqual(['ft→Skip']);
    await press('No');
    expect(title()).toBe('Sentences');
    await press('Ask the assistant');
    await press('Choose myself');
    expect(title()).toBe('Sentences');
  });

  it('titles a first turn with no answer by the first open step, with its preview', async () => {
    requests.answers = [{ say: 'Which tier holds the sentences?', answers: [] }];
    await open();
    await press('Next');
    expect(text()).toContain('Which tier holds the sentences?');
    expect(title()).toBe('Sentences');
    expect(preview()).toContain('amigos');
  });

  it('goes on by hand from Files after the person chose by hand', async () => {
    requests.answers = [FIRST];
    await open();
    await press('Next');
    await press('Choose myself');
    await view.step(async () => {
      [...view.container.querySelectorAll('ol button')]
        .find((b) => b.textContent.includes('Files'))
        .click();
      await settle();
    });
    expect(title()).toBe('Files');
    await press('Next');
    expect(requests.list).toHaveLength(1);
    expect(title()).toBe('Sentences');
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
    expect(proposed()).toEqual([
      'ft→translationnew field, and this project already has “Translation”',
    ]);
  });

  it('says a failed turn only on its step, not when the person comes back to it', async () => {
    requests.fail = new Error('The assistant gave no answer.');
    await open();
    await press('Next');
    expect(text()).toContain('The assistant gave no answer.');
    await press('Next');
    await press('Back');
    expect(title()).toBe('Sentences');
    expect(text()).not.toContain('The assistant gave no answer.');
  });

  describe('what the turns noticed, on the finished import', () => {
    const PAUSE = { what: 'Pause marks stand as words', example: '<p:>' };
    const MIXED = { what: 'Two languages in one tier', example: 'hello amigos' };
    const link = (name) =>
      [...view.container.querySelectorAll('a')].find((a) => a.textContent.trim() === name);
    const importAll = async () => {
      await press('Yes');
      await press('Yes');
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
        (data) => ({ ...SECOND(data), noticed: [PAUSE] }),
      ];
      await open();
      await press('Next');
      // Never shown during the turns.
      expect(text()).not.toContain('Pause marks');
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
      requests.answers = [
        (data) => ({ ...FIRST(data), noticed: [PAUSE] }),
        (data) => ({ ...SECOND(data), noticed: [] }),
      ];
      ingest.runs = [{ names: ['a (2)'], fail: true }, { names: ['b'] }];
      await open();
      await press('Next');
      await press('Yes');
      await press('Yes');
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

    it('keeps what was noticed with Choose myself', async () => {
      requests.answers = [(data) => ({ ...FIRST(data), noticed: [PAUSE] })];
      await open();
      await press('Next');
      await view.step(async () => {
        [...view.container.querySelectorAll('button')]
          .find((b) => b.textContent.trim() === 'Choose myself')
          .click();
        await settle();
      });
      for (let i = 0; i < 10 && title() !== 'Review'; i += 1) await press('Next');
      await press('Import 1 document');
      await view.step(async () => {
        for (let i = 0; i < 50 && !text().includes('Import complete'); i += 1) await settle();
      });
      expect(text()).toContain('Pause marks stand as words: “<p:>”');
      expect(link('Clean up')).toBeDefined();
    });

    it('shows the finished import as before when nothing was noticed', async () => {
      requests.answers = [
        (data) => ({ ...FIRST(data), noticed: [] }),
        (data) => ({ ...SECOND(data), noticed: [] }),
      ];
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
