import { describe, it, expect, vi } from 'vitest';
import { renderComponent } from '../../test/renderComponent.jsx';
import { PlanCard } from './PlanCard.jsx';
import { Turn } from './Turn.jsx';
import { applyToasts, changesTheView } from './jobs.js';
import { conversationToMarkdown } from './exportMarkdown.js';
import { RECORD_PROTOCOL } from './useAssistantAvailable.js';
import { __test as i18n } from '../../lib/i18n.js';
import { notifyError, notifySuccess, notifyWarning, notifyInfo } from '../../lib/notify.js';

vi.mock('../../lib/notify.js', () => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyWarning: vi.fn(),
  notifyInfo: vi.fn(),
  dismissToast: vi.fn(),
}));

// A plan refused at approval because what it changes changed after it was
// made (the owner, 2026-12-11): the card says so where its buttons were, in
// the card's own tone, and says when the service asked the assistant for a new
// plan, whose question shows as the service's, with the words the model got.

const REASON = 'Sentence 1 of document "Text 1" has changed since the plan was made.';

const adapter = {
  textName: 'the text',
  groupOf: (_p, where) => ({ key: where?.documentId, title: where?.documentName, href: null }),
  changePlace: () => null,
};

const plan = {
  id: 'p1',
  summary: '226 field values',
  changes: Array.from({ length: 226 }, (_, i) => ({
    label: `s1.w${i + 1} Gloss = x`,
    change: 'Gloss = x',
    where: { kind: 'token', documentId: 'd1', documentName: 'Text 1', sentence: 1 },
    count: 1,
  })),
};

const card = (props) =>
  renderComponent(
    <PlanCard
      plan={plan}
      status="stale"
      reason={REASON}
      canWrite
      busy={false}
      onApprove={() => {}}
      onDiscard={() => {}}
      projectId="pr1"
      adapter={adapter}
      {...props}
    />,
  );

const buttons = (container) => [...container.querySelectorAll('button')].map((b) => b.textContent);

describe('an out-of-date plan', () => {
  it('says why after its rows, legibly, with no Approve', async () => {
    const view = await card({});
    const box = view.container.querySelector('[data-testid=stale-reason]');
    expect(box.textContent).toBe(`Not applied. ${REASON}Ask the assistant to plan again.`);
    // After the rows, where the buttons were.
    const table = view.container.querySelector('table');
    expect(table.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Not an alarm. No new plan was asked for: faded, as an out-of-date
    // card always was.
    expect(view.container.firstElementChild.className).toContain('opacity-60');
    expect(box.className).not.toMatch(/destructive|danger|red-/);
    expect(box.className).toContain('text-foreground');
    expect(buttons(view.container).some((b) => b.includes('Approve'))).toBe(false);
    expect(buttons(view.container).some((b) => b.includes('Discard'))).toBe(true);
    await view.unmount();
  });

  // Luke, 2026-12-23: a note or a tagset the page itself found changed. The
  // assistant is told why in English, and the card and the export say it in
  // the language of whoever reads them.
  it('says why in the reader’s language when the page found it out of date', async () => {
    const text = 'Search {handle} was edited since this plan was made.';
    const item = {
      kind: 'assistant',
      text: 'Planned.',
      plan,
      status: 'stale',
      reason: 'Search q1 was edited since this plan was made.',
      reasonMessage: { message: text, values: { handle: 'q1' } },
    };
    await i18n.switchLanguage('fr', { [text]: 'La recherche {handle} a été modifiée.' });
    try {
      const view = await renderComponent(<Turn item={item} canWrite adapter={adapter} />);
      const said = view.container.querySelector('[data-testid=stale-reason]').textContent;
      expect(said).toContain('La recherche q1 a été modifiée.');
      expect(said).not.toContain(item.reason);
      await view.unmount();
      const md = conversationToMarkdown(
        { display: [item] },
        { title: 'T' },
        { adapter, projectId: 'pr1' },
      );
      expect(md).toContain('La recherche q1 a été modifiée.');
    } finally {
      await i18n.switchLanguage('en');
    }
  });

  it('says a new plan is being made while that turn runs, and offers nothing', async () => {
    const view = await card({ replanned: true, replanning: true });
    const line = view.container.querySelector('[data-testid=replan-line]');
    expect(line.textContent).toBe('The assistant is making a new plan.');
    // Beside the new plan, not faded.
    expect(view.container.firstElementChild.className).not.toContain('opacity-60');
    expect(view.container.textContent).not.toContain('Ask the assistant to plan again.');
    expect(
      buttons(view.container).some((b) => b.includes('Approve') || b.includes('Discard')),
    ).toBe(false);
    await view.unmount();
  });

  it('says a new plan was asked for once that turn is over', async () => {
    const view = await card({ replanned: true });
    expect(view.container.querySelector('[data-testid=replan-line]').textContent).toBe(
      'The assistant was asked for a new plan.',
    );
    await view.unmount();
  });

  it('read by someone else, says why and offers nothing', async () => {
    const view = await card({ readOnly: true });
    expect(view.container.querySelector('[data-testid=stale-reason]').textContent).toBe(
      `Not applied. ${REASON}`,
    );
    expect(buttons(view.container)).not.toContain(' Discard');
    await view.unmount();
  });

  it('dismissed, fades and keeps only the reason', async () => {
    const view = await card({ dismissed: true });
    expect(view.container.firstElementChild.className).toContain('opacity-60');
    expect(view.container.querySelector('[data-testid=stale-reason]').textContent).toBe(
      `Not applied. ${REASON}`,
    );
    await view.unmount();
  });

  it('says what to do instead when the service said it', async () => {
    const advice = 'Ask the assistant to plan again without the delete.';
    const view = await card({ advice });
    expect(view.container.querySelector('[data-testid=stale-reason]').textContent).toBe(
      `Not applied. ${REASON}${advice}`,
    );
    await view.unmount();
  });

  it('with no reason on the record, says it changed', async () => {
    const view = await card({ reason: null });
    expect(view.container.querySelector('[data-testid=stale-reason]').textContent).toContain(
      'Not applied. Changed since this plan was made.',
    );
    await view.unmount();
  });
});

describe('the question the service asked', () => {
  const NOTE = `(note) The plan was not applied: ${REASON} Nothing was written. This message is from Plaid.`;

  it('is drawn as the service’s, folded, holding what the model was given', async () => {
    const view = await renderComponent(
      <Turn
        item={{ kind: 'user', auto: 'replan', text: NOTE, createdAt: '2026-12-11T20:24:00Z' }}
        projectId="pr1"
        adapter={adapter}
      />,
    );
    const asked = view.container.querySelector('[data-testid=auto-question]');
    expect(asked.tagName).toBe('DETAILS');
    expect(asked.querySelector('summary').textContent).toContain('New plan requested');
    expect(asked.textContent).toContain(NOTE);
    // Not the reader's bubble.
    expect(view.container.querySelector('.bg-primary')).toBeNull();
    await view.unmount();
  });

  it('is marked as the service’s in the Markdown export', () => {
    const md = conversationToMarkdown(
      { display: [{ kind: 'user', auto: 'replan', text: NOTE }] },
      { title: 'T' },
      { adapter, projectId: 'pr1' },
    );
    expect(md).toContain(`## New plan requested\n\n${NOTE}`);
    expect(md).not.toContain('## You');
  });
});

describe('the approval that ended out of date', () => {
  const job = (fields) => ({ done: true, kind: 'apply', planId: 'p1', ...fields });

  it('raises no toast: the card says it', () => {
    vi.clearAllMocks();
    applyToasts(job({ outcome: { kind: 'stale', message: 'Nothing was written.' } }), 'x');
    applyToasts(job({ kind: 'turn', replanned: true, outcome: { kind: 'turn' } }), 'x');
    applyToasts(job({ kind: 'turn', replanned: true, error: new Error('The spend cap') }), 'x');
    for (const f of [notifyError, notifySuccess, notifyWarning, notifyInfo])
      expect(f).not.toHaveBeenCalled();
  });

  it('says nothing for a tab that rejoined it before it became the new plan’s turn', () => {
    vi.clearAllMocks();
    // Still an apply to that tab, answered as a turn.
    applyToasts(job({ outcome: { kind: 'turn', message: 'Planned again.' } }), 'x');
    expect(notifySuccess).not.toHaveBeenCalled();
    expect(changesTheView(job({ outcome: { kind: 'turn', message: 'x' } }))).toBe(false);
  });

  it('leaves a lost contact during the new plan to the turn, which warns once', () => {
    vi.clearAllMocks();
    applyToasts(job({ kind: 'turn', replanned: true, error: { pending: true } }), 'x');
    expect(notifyWarning).not.toHaveBeenCalled();
  });

  it('changes nothing on screen', () => {
    expect(changesTheView(job({ outcome: { kind: 'stale', message: 'x' } }))).toBe(false);
    expect(changesTheView(job({ kind: 'turn', replanned: true, outcome: { kind: 'turn' } }))).toBe(
      false,
    );
  });
});

describe('an approval that turns into a new plan', () => {
  it('becomes a turn and reads the record again at the word from the service', async () => {
    const { default: PlaidClient } = await import('@larc-iu/plaid-client');
    const { startApply, jobFor } = await import('./jobs.js');
    const client = new PlaidClient('http://plaid.test', 'token');
    const stale = {
      messages: [],
      display: [
        { kind: 'assistant', plan, status: 'stale', reason: REASON, replanned: true },
        { kind: 'user', auto: 'replan', text: 'note' },
      ],
    };
    const reads = [];
    client.userData = {
      get: vi.fn(async (_u, key) => {
        reads.push(key);
        return key.includes(':conv:') ? { value: stale } : null;
      }),
    };
    let seen;
    let sent;
    client.messages.requestService = vi.fn(async (_p, _s, data, _t, onProgress, _sig, opts) => {
      sent = { data, opts };
      onProgress({ message: 'Thinking…', replan: true, recorded: true });
      const j = jobFor('c1');
      seen = { kind: j.kind, replanned: j.replanned };
      await new Promise((r) => setTimeout(r, 0));
      seen.conv = j.conv;
      return { kind: 'turn', message: 'New plan.' };
    });
    const j = startApply({
      store: { client, userId: 'u1', app: 'igt', projectId: 'p1' },
      service: { serviceId: 'igt:assist' },
      conv: {
        id: 'c1',
        messages: [],
        display: [
          { kind: 'user', text: 'gloss it', projects: [{ id: 'p2', name: 'Other' }] },
          { kind: 'assistant', plan, status: null },
          // Asked since, without the other project, and staging nothing.
          { kind: 'user', text: 'thanks' },
          { kind: 'assistant', text: 'You are welcome.' },
        ],
      },
      plan,
      asHuman: false,
      asUnverified: true,
    });
    await j.promise;
    // The page names its record protocol, and the projects the conversation
    // reads are in the token, so the new plan reads what the question read.
    expect(sent.data.record).toBe(RECORD_PROTOCOL);
    expect(sent.opts.projectIds).toEqual(['p2']);
    expect(seen.kind).toBe('turn');
    expect(seen.replanned).toBe(true);
    expect(seen.conv.display[1]).toMatchObject({ auto: 'replan' });
    expect(reads.filter((k) => k.includes(':conv:c1')).length).toBeGreaterThanOrEqual(2);
  });
});

describe('an approval that wrote nothing and left the plan undecided', () => {
  it('says why at the plan, above its buttons, until it is approved again', async () => {
    const why = 'Nothing was written. "Text 1" is locked by another run. Try again in a minute.';
    const view = await card({ status: null, reason: null, refused: why });
    expect(view.container.querySelector('[data-testid=plan-refused]').textContent).toBe(why);
    expect(buttons(view.container).some((b) => b.includes('Approve as verified'))).toBe(true);
    await view.unmount();
    const applying = await card({ status: null, reason: null, refused: why, applying: true });
    expect(applying.container.querySelector('[data-testid=plan-refused]')).toBeNull();
    await applying.unmount();
    const applied = await card({ status: 'applied', reason: null, refused: why });
    expect(applied.container.querySelector('[data-testid=plan-refused]')).toBeNull();
    await applied.unmount();
  });

  it('shows no server text that names an id, as the toast does not', async () => {
    const why =
      'Failed to apply the plan: span 0192aaaa-bbbb-7ccc-8ddd-eeeeffff0000 has a value the layer refuses. Nothing was written.';
    const view = await card({ status: null, reason: null, refused: why });
    expect(view.container.querySelector('[data-testid=plan-refused]').textContent).toBe(
      'Failed to apply the changes.',
    );
    await view.unmount();
  });
});
