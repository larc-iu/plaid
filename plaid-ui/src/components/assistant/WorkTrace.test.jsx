import { describe, it, expect, vi } from 'vitest';
import { renderComponent, all, byText } from '../../test/renderComponent.jsx';
import { TraceSteps, WorkTrace } from './WorkTrace.jsx';
import { Turn } from './Turn.jsx';
import { foldReads, roundReader, runLabel } from './rounds.js';
import { conversationToMarkdown } from './exportMarkdown.js';

// What a turn did, drawn from its steps and opened to its stored rounds:
// the text between calls without a click, each call's input and exactly what
// the tool returned (design/TRANSPARENCY.md).

const CONLLU = '# sent_id = 3\n1\tkitab\tkitab\tNOUN\t_\t_\t0\troot\t_\t_';
const CODE = 'docs = load_all()\nprint(len(docs))';

const ROUND = {
  id: 'r1',
  n: 1,
  asked: '[In "Text 1"] Which verbs?',
  prompt: 'h1',
  calls: [
    {
      id: 'c1',
      name: 'read_document',
      arguments: '{"document": "Text 1", "sentences": [3]}',
      result: CONLLU,
    },
    {
      id: 'c2',
      name: 'run_code',
      arguments: JSON.stringify({ code: CODE }),
      result: '40\n',
      cut: true,
    },
  ],
};

const STEPS = [
  {
    id: 'c1',
    name: 'read_document',
    kind: 'document',
    document: 'Text 1',
    label: 'Read “Text 1”: sentence 3 of 12',
    round: 'r1',
    said: 'Let me read the sentence.',
    saw: [{ n: 1, unit: 'sentence', of: 12, which: '3' }],
  },
  { id: 'c2', name: 'run_code', kind: 'read', label: 'Read across the corpus', round: 'r1' },
];

let n = 0;
const reader = (values, gone = false) => {
  const read = vi.fn(async (key) => values[key.split(':').at(-1)] ?? null);
  // A conversation of its own per test, since rounds are kept for the page's life.
  n += 1;
  return {
    read,
    rounds: roundReader(read, { app: 'igt', projectId: 'p1', convId: `c${n}` }),
    gone,
  };
};

const texts = (root, sel) => all(root, sel).map((e) => e.textContent);

describe('WorkTrace', () => {
  it('shows the text between calls without a click, in order, above its step', async () => {
    const { rounds } = reader({ r1: ROUND });
    const view = await renderComponent(
      <WorkTrace
        steps={STEPS}
        summary="read 1 sentence in 1 document · 2 steps"
        rounds={rounds}
        open
      />,
    );
    const body = view.container.textContent;
    expect(body.indexOf('Let me read the sentence.')).toBeGreaterThan(-1);
    expect(body.indexOf('Let me read the sentence.')).toBeLessThan(body.indexOf('Read “Text 1”'));
    expect(body.indexOf('Read “Text 1”')).toBeLessThan(body.indexOf('Read across the corpus'));
    await view.unmount();
  });

  it('is a real disclosure that opens a step to its input and output, read once per round', async () => {
    const { read, rounds } = reader({ r1: ROUND });
    const view = await renderComponent(
      <WorkTrace steps={STEPS} summary="2 steps" rounds={rounds} />,
    );
    const top = byText(view.container, 'button', '2 steps');
    expect(top.getAttribute('aria-expanded')).toBe('false');
    await view.step(() => top.click());
    expect(top.getAttribute('aria-expanded')).toBe('true');
    const one = byText(view.container, 'button', 'Read “Text 1”: sentence 3 of 12');
    await view.step(() => one.click());
    await view.step(() => byText(view.container, 'button', 'Read across the corpus').click());
    expect(one.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById(one.getAttribute('aria-controls'))).not.toBeNull();
    const pres = texts(view.container, 'pre');
    expect(pres).toContain('document: Text 1\nsentences: [3]');
    expect(pres).toContain(CONLLU);
    // A CoNLL-U row is kept whole: the block scrolls sideways, never wraps.
    for (const pre of all(view.container, 'pre')) {
      expect(pre.className).toContain('whitespace-pre ');
      expect(pre.className).toContain('overflow-auto');
      expect(pre.className).not.toContain('break-words');
      // Each line takes its own direction, as wide as its text from the left.
      const lines = all(pre, 'span[dir="auto"]');
      expect(lines.length).toBe(pre.textContent.split('\n').length);
      expect(lines.every((l) => l.className.includes('w-max'))).toBe(true);
    }
    expect(pres).toContain(CODE);
    expect(pres).toContain('40\n');
    expect(view.container.textContent).toContain('Cut at 12,000 characters.');
    expect(texts(view.container, 'span')).toContain('Output');
    expect(read).toHaveBeenCalledTimes(1);
    await view.unmount();
  });

  it('has no opener for a step whose round is not stored, or not yet while the turn runs', async () => {
    const { read, rounds } = reader({ r1: ROUND });
    const steps = [
      { ...STEPS[0], unstored: true },
      { ...STEPS[1], round: 'r2' },
    ];
    const view = await renderComponent(<TraceSteps steps={steps} rounds={rounds} live />);
    expect(all(view.container, 'button')).toHaveLength(0);
    expect(view.container.querySelector('[title="Not stored."]')).not.toBeNull();
    await view.rerender(
      <TraceSteps steps={[{ ...STEPS[1], stored: true }]} rounds={rounds} live firstRound="r1" />,
    );
    expect(texts(view.container, 'button')).toEqual([
      'Message as received',
      'Instructions',
      'Read across the corpus',
    ]);
    expect(read).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('opens to the message as received and the instructions', async () => {
    const { rounds } = reader({
      r1: ROUND,
      h1: { system: 'You help linguists.', tools: '[{"x": 1}]' },
    });
    const view = await renderComponent(
      <TraceSteps steps={STEPS} rounds={rounds} firstRound="r1" />,
    );
    await view.step(() => byText(view.container, 'button', 'Message as received').click());
    // The message is the whole of its disclosure: no Input heading over it.
    expect(view.container.textContent).not.toContain('Input');
    await view.step(() => byText(view.container, 'button', 'Instructions').click());
    const pres = texts(view.container, 'pre');
    expect(pres).toContain('[In "Text 1"] Which verbs?');
    expect(pres).toContain('You help linguists.');
    expect(pres).toContain('[{"x": 1}]');
    await view.unmount();
  });

  it('says a round went with its deleted conversation', async () => {
    const { rounds } = reader({});
    const view = await renderComponent(<TraceSteps steps={STEPS.slice(1)} rounds={rounds} gone />);
    await view.step(() => byText(view.container, 'button', 'Read across the corpus').click());
    expect(view.container.textContent).toContain('This conversation was deleted.');
    await view.unmount();
  });

  it('shows labels only for steps that name no round', async () => {
    const { rounds } = reader({});
    const view = await renderComponent(
      <TraceSteps steps={[{ id: 'x', kind: 'read', label: 'Searched' }]} rounds={rounds} />,
    );
    expect(view.container.textContent).toContain('Searched');
    expect(all(view.container, 'button')).toHaveLength(0);
    await view.unmount();
  });
});

describe('runs of reads', () => {
  const read = (i, said) => ({
    id: `d${i}`,
    kind: 'document',
    document: `Text ${i % 3}`,
    label: `Read “Text ${i % 3}”`,
    saw: [{ n: 5, unit: 'sentence', of: 50 }],
    ...(said ? { said } : {}),
  });

  it('folds four or more reads in a row into one row, broken by text between them', () => {
    const steps = [read(1), read(2), read(3), read(4), { id: 's', kind: 'read' }, read(5), read(6)];
    const rows = foldReads(steps);
    expect(rows.map((r) => (r.run ? r.run.length : r.step.id))).toEqual([4, 's', 'd5', 'd6']);
    expect(runLabel(rows[0].run)).toBe('Read 20 sentences in 3 documents');
    expect(
      foldReads([read(1), read(2), read(3, 'Now the next.'), read(4)]).every((r) => r.step),
    ).toBe(true);
  });

  it('counts a sentence read again in a run once', () => {
    const again = (id, document, which, n) => ({
      id,
      kind: 'document',
      document,
      saw: [{ n, unit: 'sentence', of: 72, which }],
    });
    const run = [
      ...[1, 2, 3, 4, 5, 6].map((i) => again(`a${i}`, 'D', '1–11', 11)),
      again('b', 'D', '10–12', 3),
      again('c', 'E', '1, 3', 2),
      again('d', 'F', '1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 2…', 30),
    ];
    expect(runLabel(run)).toBe('Read 44 sentences in 3 documents');
  });

  it('draws a run as one row that opens to its reads', async () => {
    const steps = [read(1), read(2), read(3), read(4)];
    const view = await renderComponent(<TraceSteps steps={steps} rounds={null} />);
    expect(texts(view.container, 'button')).toEqual(['Read 20 sentences in 3 documents']);
    await view.step(() => view.container.querySelector('button').click());
    expect(view.container.textContent).toContain('Read “Text 1”');
    await view.unmount();
  });
});

describe('a turn that did not finish', () => {
  it('draws its steps and the text it had written above its line', async () => {
    const { rounds } = reader({ r1: ROUND });
    const item = {
      kind: 'error',
      stopped: true,
      text: 'Stopped.',
      steps: STEPS,
      stepsSummary: '2 steps',
      partial: 'The verbs so far are',
    };
    const view = await renderComponent(
      <Turn item={item} projectId="p1" adapter={{}} rounds={rounds} traceOpen />,
    );
    expect(view.container.textContent).toContain('Let me read the sentence.');
    expect(view.container.textContent).toContain('The verbs so far are');
    expect(view.container.textContent).toContain('Stopped.');
    await view.rerender(
      <Turn item={item} projectId="p1" adapter={{}} rounds={rounds} traceOpen hideLine />,
    );
    expect(view.container.textContent).not.toContain('Stopped.');
    await view.unmount();
  });

  it('keeps the text of a reply whose last call failed after its plan, folded in its work', async () => {
    // PROD-LOOP: a call that ran to its output cap after a plan was staged.
    const { rounds } = reader({ r1: ROUND });
    const item = {
      kind: 'assistant',
      failed: true,
      text: '(The model began repeating itself and was stopped.)',
      plan: null,
      citations: [],
      steps: STEPS,
      stepsSummary: '1 planned change · 2 steps',
      partial: 'Staged 47 changes. Make the calls first. Then reply.',
    };
    const view = await renderComponent(
      <Turn item={item} projectId="p1" adapter={{}} rounds={rounds} />,
    );
    expect(view.container.textContent).toContain(
      '(The model began repeating itself and was stopped.)',
    );
    expect(view.container.textContent).not.toContain('Staged 47 changes.');
    await view.step(() => byText(view.container, 'button', '1 planned change · 2 steps').click());
    const body = view.container.textContent;
    expect(body).toContain('Staged 47 changes. Make the calls first. Then reply.');
    expect(body.indexOf('Read across the corpus')).toBeLessThan(body.indexOf('Staged 47 changes.'));
    await view.unmount();
  });

  it('is exported to Markdown with its text and labels', () => {
    const md = conversationToMarkdown(
      {
        display: [
          { kind: 'user', text: 'Go.' },
          { kind: 'assistant', text: 'Done.', steps: STEPS, stepsSummary: '2 steps' },
          { kind: 'error', text: 'Stopped.', partial: 'Half' },
        ],
      },
      {},
      { origin: 'http://x', projectId: 'p1', adapter: { CITE_RE: /\{\{[^}]+\}\}/g } },
    );
    expect(md).toContain('> Let me read the sentence.');
    expect(md).toContain('- Read “Text 1”: sentence 3 of 12');
    expect(md).toContain('> Half');
  });
});

describe('a failed step', () => {
  const FAILED = [
    { id: 'f1', name: 'search', kind: 'read', label: 'Searched “xyz”', failed: true },
    { id: 'f2', name: 'set_gloss', kind: 'plan', label: 'Could not plan a gloss', failed: true },
    { id: 'f3', name: 'search', kind: 'read', label: 'Searched “abc”' },
  ];

  it('is marked failed beside its red label, not by color alone', async () => {
    const view = await renderComponent(<TraceSteps steps={FAILED} rounds={null} />);
    const marks = all(view.container, '[data-step-failed]');
    expect(marks).toHaveLength(2);
    expect(marks[0].getAttribute('aria-label')).toBe('Failed');
    await view.unmount();
  });

  it('says so in the Markdown export when its label does not', () => {
    const md = conversationToMarkdown(
      { display: [{ kind: 'assistant', text: 'Done.', steps: FAILED, stepsSummary: '3 steps' }] },
      {},
      { origin: 'http://x', projectId: 'p1', adapter: { CITE_RE: /\{\{[^}]+\}\}/g } },
    );
    expect(md).toContain('- Searched “xyz” (failed)');
    expect(md).toContain('- Could not plan a gloss\n');
    expect(md).toContain('- Searched “abc”\n');
  });
});

describe('the model reasoning', () => {
  const THOUGHT = { ...ROUND, thinking: 'The user wants verbs. Read sentence 3 first.' };
  const REPLY = { id: 'r9', n: 2, thinking: 'One verb found.', calls: [] };

  it('is a closed Thinking row before the round text, read when opened', async () => {
    const { read, rounds } = reader({ r1: THOUGHT, r9: REPLY });
    const steps = [{ ...STEPS[0], thought: true }, STEPS[1]];
    const view = await renderComponent(
      <TraceSteps steps={steps} rounds={rounds} replyRound="r9" />,
    );
    const [first, reply] = all(view.container, 'button').filter(
      (b) => b.textContent === 'Thinking',
    );
    expect(first.getAttribute('aria-expanded')).toBe('false');
    const body = view.container.textContent;
    expect(body.indexOf('Thinking')).toBeLessThan(body.indexOf('Let me read the sentence.'));
    expect(body).not.toContain('The user wants verbs.');
    expect(read).not.toHaveBeenCalled();
    await view.step(() => first.click());
    expect(view.container.textContent).toContain('The user wants verbs. Read sentence 3 first.');
    await view.step(() => reply.click());
    expect(view.container.textContent).toContain('One verb found.');
    // The reply's row comes after the steps.
    const after = view.container.textContent;
    expect(after.indexOf('Read across the corpus')).toBeLessThan(after.indexOf('One verb found.'));
    await view.unmount();
  });

  it('draws no Thinking row for a round without reasoning', async () => {
    const { rounds } = reader({ r1: ROUND });
    const view = await renderComponent(<TraceSteps steps={STEPS} rounds={rounds} />);
    expect(view.container.textContent).not.toContain('Thinking');
    await view.unmount();
  });

  it('shows the reasoning open while it streams, and a round not stored yet unopenable', async () => {
    const { read, rounds } = reader({ r1: THOUGHT });
    const view = await renderComponent(
      <TraceSteps steps={[]} thinking="Looking at the verbs" rounds={rounds} live />,
    );
    const [open] = all(view.container, 'button');
    expect(open.textContent).toBe('Thinking');
    expect(open.getAttribute('aria-expanded')).toBe('true');
    expect(view.container.textContent).toContain('Looking at the verbs');
    await view.rerender(
      <TraceSteps steps={[{ ...STEPS[0], thought: true }]} rounds={rounds} live />,
    );
    expect(view.container.textContent).toContain('Thinking');
    expect(all(view.container, 'button')).toHaveLength(0);
    expect(read).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('opens a turn with no steps to the reasoning of its reply', async () => {
    const { rounds } = reader({ r9: { ...REPLY, asked: 'hi' } });
    const item = {
      kind: 'assistant',
      text: 'Hello.',
      steps: [],
      replyRound: 'r9',
      replyThought: true,
    };
    const view = await renderComponent(
      <Turn item={item} projectId="p1" adapter={{}} rounds={rounds} traceOpen />,
    );
    const thinking = byText(view.container, 'button', 'Thinking');
    await view.step(() => thinking.click());
    expect(view.container.textContent).toContain('One verb found.');
    await view.unmount();
  });

  it('starts a new run of reads at a step with reasoning', () => {
    const read = (id, extra = {}) => ({ id, kind: 'document', label: id, ...extra });
    const rows = foldReads([
      read('a'),
      read('b'),
      read('c'),
      read('d'),
      read('e', { thought: true }),
      read('f'),
      read('g'),
      read('h'),
    ]);
    expect(rows.map((r) => (r.run ? r.run.map((s) => s.id).join('') : r.step.id))).toEqual([
      'abcd',
      'efgh',
    ]);
  });
});

// Hunt round 13.
describe('what a step shows, round 13', () => {
  it('draws the characters that reorder text as marks, and copies them as they are', async () => {
    const round = {
      id: 'r1',
      n: 2,
      calls: [
        {
          id: 'c1',
          name: 'search',
          arguments: '{"pattern": "‮evil"}',
          result: 'w4 ‮ltr | Gloss',
        },
      ],
    };
    const { rounds } = reader({ r1: round });
    const step = { id: 'c1', name: 'search', kind: 'read', label: 'Searched', round: 'r1' };
    const view = await renderComponent(<TraceSteps steps={[step]} rounds={rounds} />);
    await view.step(() => byText(view.container, 'button', 'Searched').click());
    const pres = texts(view.container, 'pre');
    expect(pres.join('\n')).toContain('‹RLO›evil');
    expect(pres.join('\n')).toContain('w4 ‹RLO›ltr');
    expect(view.container.textContent).not.toMatch(/‮/);
    await view.unmount();
  });

  it('offers no Message as received or Thinking for a round the store refused', async () => {
    const { read, rounds } = reader({});
    const steps = [{ ...STEPS[0], unstored: true, thought: true }];
    const view = await renderComponent(
      <TraceSteps steps={steps} rounds={rounds} firstRound="r1" />,
    );
    expect(all(view.container, 'button')).toHaveLength(0);
    expect(all(view.container, '[title="Not stored."]')).toHaveLength(2);
    expect(read).not.toHaveBeenCalled();
    await view.unmount();
  });

  // The record drops a long conversation's older steps and keeps their line.
  it('says what a turn did whose steps are no longer kept, not that it took none', async () => {
    const { rounds } = reader({ r9: { id: 'r9', n: 1, asked: 'hi', thinking: 'Weighing it.' } });
    const item = {
      kind: 'error',
      text: 'The answer was too large.',
      steps: [],
      stepsSummary: 'read 3 sentences in 1 document · 4 steps',
      replyRound: 'r9',
      replyThought: true,
    };
    const view = await renderComponent(<Turn item={item} rounds={rounds} />);
    expect(view.container.textContent).toContain('read 3 sentences in 1 document · 4 steps');
    expect(view.container.textContent).not.toContain('No steps');
    await view.unmount();
  });

  it('shows the reasoning a stopped turn kept, above its line', async () => {
    const { rounds } = reader({ r9: { id: 'r9', n: 1, asked: 'hi', thinking: 'Weighing it.' } });
    const item = {
      kind: 'error',
      text: 'Stopped.',
      stopped: true,
      partial: 'Half',
      replyRound: 'r9',
      replyThought: true,
    };
    const view = await renderComponent(<Turn item={item} rounds={rounds} />);
    await view.step(() => byText(view.container, 'button', 'No steps').click());
    expect(texts(view.container, 'button')).toContain('Thinking');
    expect(view.container.textContent).toContain('Half');
    await view.unmount();
  });
});

// A call that was a model call of its own (the reply check) keeps that
// model's reasoning and text on the call, drawn as a round's are.
describe("a call's own reasoning and text", () => {
  const CHECKED = {
    id: 'r1',
    n: 2,
    calls: [
      {
        id: 'k1',
        name: 'some_check',
        arguments: JSON.stringify({ plan: 'Plan line', reply: 'Reply text' }),
        result: '{"matches": false}\n\nNote sent back.',
        thinking: 'The reply names no change.',
        said: 'It does **not** match.',
      },
    ],
  };
  const step = { id: 'k1', name: 'some_check', kind: 'meta', label: 'Checked', round: 'r1' };

  it('draws them between the input and the output, the reasoning closed', async () => {
    const { rounds } = reader({ r1: CHECKED });
    const view = await renderComponent(<TraceSteps steps={[step]} rounds={rounds} />);
    await view.step(() => byText(view.container, 'button', 'Checked').click());
    const thinking = byText(view.container, 'button', 'Thinking');
    expect(thinking.getAttribute('aria-expanded')).toBe('false');
    expect(view.container.textContent).not.toContain('The reply names no change.');
    await view.step(() => thinking.click());
    const body = view.container.textContent;
    expect(body).toContain('The reply names no change.');
    // The text as Markdown, as the text between calls is.
    expect(view.container.querySelector('strong')?.textContent).toBe('not');
    expect(body.indexOf('Plan line')).toBeLessThan(body.indexOf('The reply names no change.'));
    expect(body.indexOf('The reply names no change.')).toBeLessThan(body.indexOf('It does'));
    expect(body.indexOf('It does')).toBeLessThan(body.indexOf('Note sent back.'));
    await view.unmount();
  });

  it('draws a call without them as before', async () => {
    const { thinking: _t, said: _s, ...plain } = CHECKED.calls[0];
    const { rounds } = reader({ r1: { ...CHECKED, calls: [plain] } });
    const view = await renderComponent(<TraceSteps steps={[step]} rounds={rounds} />);
    await view.step(() => byText(view.container, 'button', 'Checked').click());
    expect(texts(view.container, 'button')).toEqual(['Checked', 'Copy', 'Copy']);
    expect(view.container.textContent).not.toContain('Thinking');
    expect(texts(view.container, 'pre')).toEqual([
      'plan: Plan line\nreply: Reply text',
      '{"matches": false}\n\nNote sent back.',
    ]);
    await view.unmount();
  });
});

// While a round runs with no step and no text yet, the trace says the model is
// working on it and for how long, where the next step will appear (survey
// 2026-11-17, item 3).
describe('the round under way', () => {
  it('counts the seconds since the round began, in the trace after its steps', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(100_000);
      const view = await renderComponent(
        <TraceSteps steps={STEPS} rounds={null} live roundSince={100_000} />,
      );
      const items = () => all(view.container, 'li').map((n) => n.textContent);
      expect(items().at(-1)).toBe('Thinking, 0 s');
      await view.step(async () => {
        await vi.advanceTimersByTimeAsync(45_000);
      });
      expect(items().at(-1)).toBe('Thinking, 45 s');
      await view.step(async () => {
        await vi.advanceTimersByTimeAsync(80_000);
      });
      expect(items().at(-1)).toBe('Thinking, 2 min 5 s');
      // The step replaces it: the next round has not begun.
      await view.rerender(<TraceSteps steps={STEPS} rounds={null} live roundSince={null} />);
      expect(view.container.textContent).not.toContain('Thinking');
      await view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('is the label of the reasoning that streams in the round', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(10_000);
      const view = await renderComponent(
        <TraceSteps steps={[]} rounds={null} live thinking="Which verbs?" roundSince={1_000} />,
      );
      const rows = all(view.container, 'button[aria-expanded]').map((b) => b.textContent);
      expect(rows).toEqual(['Thinking, 9 s']);
      expect(view.container.textContent).toContain('Which verbs?');
      await view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('is not drawn outside a live turn', async () => {
    const view = await renderComponent(<TraceSteps steps={STEPS} rounds={null} />);
    expect(view.container.textContent).not.toContain('Thinking');
    await view.unmount();
  });
});
