import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent, byText, all } from '@ui/test/renderComponent.jsx';
import { AuthContext } from '@ui/contexts/useAuth.js';

// The job card: an unattended job the assistant drafted, which the page
// starts as the signed-in user with the Start job dialog's own call, under the
// card's id, and then tells the assistant how the card ended. What a reader,
// another tab and a reloaded panel see.
const feedback = vi.hoisted(() => ({ notifyError: vi.fn() }));
vi.mock('@/utils/feedback', () => feedback);
const { JOB_POLL_MS } = await import('@ui/domain/jobs.js');
const { JobCard } = await import('./JobCard.jsx');

const CARD_ID = '0190f000-0000-7000-8000-000000000001';
const docs = (n) =>
  Array.from({ length: n }, (_, i) => ({ id: `d${i + 1}`, name: `Story ${i + 1}` }));
const card = (fields = {}) => ({
  id: CARD_ID,
  all: false,
  count: 2,
  documents: docs(2),
  brief: 'Gloss ka as go.',
  summary: '2 documents',
  status: null,
  ...fields,
});

const WRITER = { id: 'w@x', isAdmin: false };
const READER = { id: 'r@x', isAdmin: false };
const PROJECT = { id: 'p1', writers: ['w@x'], readers: ['r@x'], maintainers: [] };

const fakeClient = ({
  create,
  seenAt = new Date().toISOString(),
  state = 'running',
  startedAt = '2026-11-16T10:00:00Z',
} = {}) => ({
  jobs: {
    get: vi.fn(async (id) => ({ id, state, startedAt })),
    worker: vi.fn(async () => ({
      seenAt,
      model: 'm',
      instructionsMaxChars: 20,
      documentsMax: 500,
    })),
    create: vi.fn(create ?? (async (_p, body) => ({ id: body.id, state: 'waiting' }))),
  },
  projects: { get: vi.fn(async () => PROJECT) },
});

const refusal = (status, responseData) =>
  Object.assign(new Error(`HTTP ${status}`), { status, responseData });

const draw = async (props, { user = WRITER, router = true } = {}) => {
  const onSettle = props.onSettle ?? vi.fn(async () => {});
  const el = (
    <AuthContext.Provider value={{ user }}>
      <JobCard projectId="p1" client={fakeClient()} onSettle={onSettle} {...props} />
    </AuthContext.Provider>
  );
  const v = await renderComponent(router ? <MemoryRouter>{el}</MemoryRouter> : el);
  await v.step(async () => {});
  return { v, onSettle };
};

const button = (v, label) =>
  all(v.container, 'button').find((b) => b.textContent.trim() === label) ?? null;
const typeBrief = (v, value) => {
  const area = v.container.querySelector('textarea');
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(area, value);
  area.dispatchEvent(new Event('input', { bubbles: true }));
};
const text = (v) => v.container.textContent;

beforeEach(() => feedback.notifyError.mockClear());

describe('the job card', () => {
  it('shows what the job covers, the brief to edit with its count, Start job and Discard', async () => {
    const { v } = await draw({ card: card({ documents: docs(7), count: 7 }) });
    expect(text(v)).toContain('Proposed job');
    expect(text(v)).toContain('Story 1, Story 2, Story 3, Story 4, Story 5 and 2 more');
    expect(text(v)).not.toContain('Tasks');
    expect(v.container.querySelector('textarea').value).toBe('Gloss ka as go.');
    expect(byText(v.container, '[data-testid="job-instructions-count"]', '15 / 20')).toBeTruthy();
    expect(button(v, 'Start job').disabled).toBe(false);
    expect(button(v, 'Discard')).toBeTruthy();
    expect(text(v)).not.toContain('No job worker is running.');
    const link = byText(v.container, 'a', 'Story 1');
    expect(link.getAttribute('href')).toBe('/projects/p1/documents/d1');
  });

  // RPF3-E (RP2-3): "and 7 more" opens in place where the card holds the
  // names, and leads to the job's page where a started card no longer does.
  it('opens its other documents in place, or on its job’s page', async () => {
    const { v } = await draw({ card: card({ documents: docs(7), count: 7 }) });
    await v.step(() => button(v, 'and 2 more').click());
    expect(text(v)).toContain('Story 5, Story 6, Story 7');
    expect(button(v, 'and 2 more')).toBeNull();
    const started = await draw({
      card: card({
        documents: docs(5),
        count: 12,
        status: 'started',
        jobId: CARD_ID,
        sentBrief: 'x',
      }),
    });
    expect(byText(started.v.container, 'a', 'and 7 more').getAttribute('href')).toBe(
      `/projects/p1/jobs/${CARD_ID}`,
    );
  });

  it('counts the documents a settled card no longer lists by name', async () => {
    const { v } = await draw({
      card: card({ documents: docs(5), count: 12, status: 'discarded' }),
    });
    expect(text(v)).toContain('Story 1, Story 2, Story 3, Story 4, Story 5 and 7 more');
  });

  it('names every document of the project as all of them', async () => {
    const { v } = await draw({ card: card({ all: true, count: 42, documents: undefined }) });
    expect(text(v)).toContain('All documents (42)');
  });

  it("says no worker is running, with the dialog's line", async () => {
    const { v } = await draw({
      card: card(),
      client: fakeClient({ seenAt: '2020-01-01T00:00:00Z' }),
    });
    expect(text(v)).toContain('No job worker is running. The job waits until one starts.');
  });

  // The worker's answer ages while the card is open: it is judged as read.
  it('says no worker is missing on a card open for longer than a worker is silent', async () => {
    const { v } = await draw({ card: card() });
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 600_000);
    await v.step(() => typeBrief(v, 'Gloss ka as run.'));
    expect(v.container.querySelector('textarea').value).toBe('Gloss ka as run.');
    expect(text(v)).not.toContain('No job worker is running.');
    now.mockRestore();
  });

  it('offers Start on the return to a window whose first read of the project failed', async () => {
    const client = fakeClient();
    client.projects.get.mockRejectedValueOnce(refusal(502));
    const { v } = await draw({ card: card(), client });
    expect(button(v, 'Start job')).toBeNull();
    await v.step(() => window.dispatchEvent(new Event('focus')));
    expect(button(v, 'Start job')).not.toBeNull();
    await v.step(() => window.dispatchEvent(new Event('focus')));
    expect(client.projects.get).toHaveBeenCalledTimes(2);
  });

  it("starts the job with the dialog's call under the card's id, the edited brief included", async () => {
    const client = fakeClient();
    const { v, onSettle } = await draw({ card: card(), client });
    await v.step(() => typeBrief(v, 'Gloss ka as come.'));
    await v.step(() => button(v, 'Start job').click());
    await v.step(async () => {});
    expect(client.jobs.create).toHaveBeenCalledWith('p1', {
      app: 'igt',
      documents: ['d1', 'd2'],
      instructions: 'Gloss ka as come.',
      id: CARD_ID,
    });
    expect(onSettle).toHaveBeenCalledWith({ outcome: 'started', brief: 'Gloss ka as come.' });
  });

  it('starts every document of the project when the card names all', async () => {
    const client = fakeClient();
    const { v } = await draw({ card: card({ all: true, count: 3, documents: undefined }), client });
    await v.step(() => button(v, 'Start job').click());
    await v.step(async () => {});
    expect(client.jobs.create.mock.calls[0][1]).not.toHaveProperty('documents');
  });

  it('takes a start that landed before its answer was lost as started', async () => {
    const client = fakeClient({
      create: async () => {
        throw refusal(409, { error: 'id-taken', deleted: false });
      },
    });
    const { v, onSettle } = await draw({ card: card(), client });
    await v.step(() => button(v, 'Start job').click());
    await v.step(async () => {});
    expect(onSettle).toHaveBeenCalledWith({ outcome: 'started', brief: 'Gloss ka as go.' });
  });

  // REV-JB-1: core as it answers a create, job-active checked before the id
  // (plaid-core sql/job.clj create!), over the project's `jobs`.
  const core = (jobs) => async (_p, body) => {
    const active = jobs.find((j) => j.state === 'waiting' || j.state === 'running');
    if (active) {
      throw refusal(409, {
        error: 'This project already has a job.',
        code: 'job-active',
        job: active.id,
      });
    }
    if (jobs.some((j) => j.id === body.id))
      throw refusal(409, { error: 'id-taken', deleted: false });
    jobs.push({ id: body.id, state: 'waiting' });
    return { id: body.id, state: 'waiting' };
  };

  it("takes a press after a reload, refused for the card's own running job, as started", async () => {
    const jobs = [{ id: CARD_ID, state: 'running' }];
    const client = fakeClient({ create: core(jobs) });
    const { v, onSettle } = await draw({ card: card(), client });
    await v.step(() => button(v, 'Start job').click());
    await v.step(async () => {});
    expect(onSettle).toHaveBeenCalledWith({ outcome: 'started', brief: 'Gloss ka as go.' });
    expect(jobs).toHaveLength(1);
  });

  it("sends the card's id on every press, so a start the record missed is started again", async () => {
    const jobs = [];
    const client = fakeClient({ create: core(jobs) });
    // The service did not record the first start: the card still waits.
    const { v, onSettle } = await draw({ card: card(), client });
    await v.step(() => button(v, 'Start job').click());
    await v.step(async () => {});
    await v.step(() => button(v, 'Start job').click());
    await v.step(async () => {});
    expect(client.jobs.create.mock.calls.map((c) => c[1].id)).toEqual([CARD_ID, CARD_ID]);
    expect(onSettle.mock.calls).toEqual([
      [{ outcome: 'started', brief: 'Gloss ka as go.' }],
      [{ outcome: 'started', brief: 'Gloss ka as go.' }],
    ]);
    expect(jobs).toHaveLength(1);
  });

  it("takes a press after the card's job ended as started, and makes no second job", async () => {
    const jobs = [{ id: CARD_ID, state: 'done' }];
    const client = fakeClient({ create: core(jobs) });
    const { v, onSettle } = await draw({ card: card(), client });
    await v.step(() => button(v, 'Start job').click());
    await v.step(async () => {});
    expect(onSettle).toHaveBeenCalledWith({ outcome: 'started', brief: 'Gloss ka as go.' });
    expect(jobs).toEqual([{ id: CARD_ID, state: 'done' }]);
  });

  it('ends as not started when the project already has a job, naming it', async () => {
    const client = fakeClient({
      create: async () => {
        throw refusal(409, {
          error: 'This project already has a job.',
          code: 'job-active',
          job: 'j9',
        });
      },
    });
    const { v, onSettle } = await draw({ card: card(), client });
    await v.step(() => button(v, 'Start job').click());
    await v.step(async () => {});
    expect(onSettle).toHaveBeenCalledWith({
      outcome: 'failed',
      reason: 'This project already has a job.',
      activeJob: 'j9',
    });
  });

  // RP2-3: whose job is in the way, and its state, beside the link.
  it('says whose job is in the way and its state', async () => {
    const client = fakeClient({ state: 'waiting' });
    client.jobs.get = vi.fn(async (id) => ({
      id,
      state: 'waiting',
      startedBy: 'other',
      startedByName: 'Ada',
    }));
    const failed = card({ status: 'failed', activeJob: 'j9', reason: 'x' });
    const { v } = await draw({ card: failed, client });
    await v.step(async () => {});
    expect(text(v)).toContain(
      'This project already has a job (Waiting), initiated by Ada. Open it',
    );
    client.jobs.get = vi.fn(async (id) => ({ id, state: 'running', startedBy: WRITER.id }));
    const w = await draw({ card: failed, client });
    await w.v.step(async () => {});
    expect(text(w.v)).toContain('This project already has a job (Running), initiated by you.');
  });

  // The state in the job page's words, an ellipsis never followed by a full
  // stop.
  it('says a stopping job is Stopping…, as its page does', async () => {
    const client = fakeClient({ state: 'stopping' });
    client.jobs.get = vi.fn(async (id) => ({ id, state: 'stopping', startedBy: WRITER.id }));
    const failed = card({ status: 'failed', activeJob: 'j9', reason: 'x' });
    const { v } = await draw({ card: failed, client });
    await v.step(async () => {});
    expect(text(v)).toContain(
      'This project already has a job (Stopping…), initiated by you. Open it',
    );
    expect(text(v)).not.toContain('….');
  });

  it("ends as not started with core's own sentence when core refuses the start", async () => {
    const client = fakeClient({
      create: async () => {
        throw refusal(400, { error: 'documents: 1 is not a document of this project.' });
      },
    });
    const { v, onSettle } = await draw({ card: card(), client });
    await v.step(() => button(v, 'Start job').click());
    await v.step(async () => {});
    expect(onSettle).toHaveBeenCalledWith({
      outcome: 'failed',
      reason: 'documents: 1 is not a document of this project.',
      activeJob: null,
    });
  });

  it('keeps the card to try again when no answer came', async () => {
    const client = fakeClient({
      create: async () => {
        throw new Error('Network down');
      },
    });
    const { v, onSettle } = await draw({ card: card(), client });
    await v.step(() => button(v, 'Start job').click());
    await v.step(async () => {});
    expect(onSettle).not.toHaveBeenCalled();
    expect(feedback.notifyError).toHaveBeenCalled();
    expect(button(v, 'Start job').disabled).toBe(false);
  });

  it("refuses a brief over core's cap", async () => {
    const { v } = await draw({ card: card() });
    await v.step(() => typeBrief(v, 'x'.repeat(21)));
    expect(button(v, 'Start job').disabled).toBe(true);
    expect(byText(v.container, '[data-testid="job-instructions-count"]', '21 / 20')).toBeTruthy();
  });

  it('waits to start or discard while a turn runs, as a plan card does', async () => {
    const { v } = await draw({ card: card(), busy: true });
    expect(button(v, 'Start job').disabled).toBe(true);
    expect(button(v, 'Discard').disabled).toBe(true);
  });

  it('discards', async () => {
    const { v, onSettle } = await draw({ card: card() });
    await v.step(() => button(v, 'Discard').click());
    expect(onSettle).toHaveBeenCalledWith({ outcome: 'discarded' });
  });

  it('offers a reader no Start, with the reason, the brief to read and still Discard', async () => {
    const client = fakeClient({ seenAt: '2020-01-01T00:00:00Z' });
    const { v } = await draw({ card: card(), client }, { user: READER });
    expect(button(v, 'Start job')).toBeNull();
    expect(text(v)).toContain('Starting a job needs write access.');
    expect(button(v, 'Discard')).toBeTruthy();
    expect(v.container.querySelector('textarea')).toBeNull();
    expect(byText(v.container, '[data-testid="job-card-brief"]', 'Gloss ka as go.')).toBeTruthy();
    expect(text(v)).not.toContain('No job worker is running.');
  });

  it('offers no decision where the conversation is only read, and reads nothing', async () => {
    const client = fakeClient();
    const { v } = await draw({ card: card(), client, readOnly: true });
    expect(button(v, 'Start job')).toBeNull();
    expect(button(v, 'Discard')).toBeNull();
    expect(v.container.querySelector('textarea')).toBeNull();
    expect(text(v)).toContain('Waiting to start');
    expect(client.projects.get).not.toHaveBeenCalled();
  });

  describe('as the conversation records it, after a reload', () => {
    it('started: the brief as sent and a link to the job', async () => {
      const client = fakeClient();
      const { v } = await draw({
        card: card({ status: 'started', jobId: CARD_ID, sentBrief: 'Gloss ka as come.' }),
        client,
      });
      // Its job's state as the job page says it (RPF3-D3).
      await v.step(async () => {});
      expect(v.container.querySelector('[data-testid="job-card-state"]').textContent).toBe(
        'Running',
      );
      // No longer a proposal once its job started (RP-1).
      expect(text(v)).not.toContain('Proposed job');
      expect(v.container.querySelector('[data-testid="job-card-heading"]').textContent).toBe('Job');
      expect(
        byText(v.container, '[data-testid="job-card-brief"]', 'Gloss ka as come.'),
      ).toBeTruthy();
      expect(byText(v.container, 'a', 'Open job').getAttribute('href')).toBe(
        `/projects/p1/jobs/${CARD_ID}`,
      );
      expect(button(v, 'Start job')).toBeNull();
      expect(v.container.querySelector('textarea')).toBeNull();
      expect(client.jobs.worker).not.toHaveBeenCalled();
    });

    // REV-RPF-P-7: a job still waiting says so, in the job page's word.
    it('started, its job still waiting: says Waiting, not Started', async () => {
      const client = fakeClient({ state: 'waiting', startedAt: null });
      const { v } = await draw({
        card: card({ status: 'started', jobId: CARD_ID, sentBrief: 'x' }),
        client,
      });
      await v.step(async () => {});
      expect(client.jobs.get).toHaveBeenCalledWith(CARD_ID);
      expect(v.container.querySelector('[data-testid="job-card-state"]').textContent).toBe(
        'Waiting',
      );
      expect(text(v)).not.toContain('Started');
    });

    // REV-RPF2-7: a job stopped while it waited never started: its state, in
    // the job page's word, never "Started".
    it('started, its job stopped before it started: says Stopped', async () => {
      const client = fakeClient({ state: 'cancelled', startedAt: null });
      const { v } = await draw({
        card: card({ status: 'started', jobId: CARD_ID, sentBrief: 'x' }),
        client,
      });
      await v.step(async () => {});
      expect(v.container.querySelector('[data-testid="job-card-state"]').textContent).toBe(
        'Stopped',
      );
    });

    // RPF3-D3 (RP2-1 finding 9): "Started" after the job was done and undone.
    it('started, its job ended: says its end, and Undone once undone', async () => {
      const client = fakeClient({ state: 'done' });
      const started = card({ status: 'started', jobId: CARD_ID, sentBrief: 'x' });
      const { v } = await draw({ card: started, client });
      await v.step(async () => {});
      expect(v.container.querySelector('[data-testid="job-card-state"]').textContent).toBe('Done');
      client.jobs.get = vi.fn(async (id) => ({
        id,
        state: 'done',
        startedAt: 'x',
        undone: { operation: 'op1', time: '2026-11-16T10:31:36Z', user: 'w@x' },
      }));
      const w = await draw({ card: started, client });
      await w.v.step(async () => {});
      expect(w.v.container.querySelector('[data-testid="job-card-state"]').textContent).toBe(
        'Undone',
      );
    });

    // A card on screen when its job is undone elsewhere reads it again when
    // the window comes back into focus.
    it('started, its job undone while the card is shown: says Undone on focus', async () => {
      const client = fakeClient({ state: 'done' });
      const started = card({ status: 'started', jobId: CARD_ID, sentBrief: 'x' });
      const { v } = await draw({ card: started, client });
      await v.step(async () => {});
      expect(v.container.querySelector('[data-testid="job-card-state"]').textContent).toBe('Done');
      client.jobs.get.mockImplementation(async (id) => ({
        id,
        state: 'done',
        startedAt: 'x',
        undone: { operation: 'op1', time: '2026-11-16T10:31:36Z', user: 'w@x' },
      }));
      await v.step(() => window.dispatchEvent(new Event('focus')));
      await v.step(async () => {});
      expect(v.container.querySelector('[data-testid="job-card-state"]').textContent).toBe(
        'Undone',
      );
    });

    it('started, one look at its job failed: keeps its state and goes on looking', async () => {
      vi.useFakeTimers();
      const client = fakeClient();
      const state = () => v.container.querySelector('[data-testid="job-card-state"]').textContent;
      const { v } = await draw({
        card: card({ status: 'started', jobId: CARD_ID, sentBrief: 'x' }),
        client,
      });
      client.jobs.get.mockRejectedValueOnce(new Error('offline'));
      await v.step(() => vi.advanceTimersByTimeAsync(JOB_POLL_MS));
      expect(state()).toBe('Running');
      client.jobs.get.mockImplementation(async (id) => ({ id, state: 'done' }));
      await v.step(() => vi.advanceTimersByTimeAsync(JOB_POLL_MS));
      expect(state()).toBe('Done');
      vi.useRealTimers();
    });

    it('started: looks once per interval, however often the window comes back', async () => {
      vi.useFakeTimers();
      const client = fakeClient();
      const { v } = await draw({
        card: card({ status: 'started', jobId: CARD_ID, sentBrief: 'x' }),
        client,
      });
      for (let i = 0; i < 5; i += 1) await v.step(() => window.dispatchEvent(new Event('focus')));
      client.jobs.get.mockClear();
      await v.step(() => vi.advanceTimersByTimeAsync(JOB_POLL_MS));
      expect(client.jobs.get).toHaveBeenCalledTimes(1);
      vi.useRealTimers();
    });

    it('discarded and replaced: the state alone', async () => {
      let { v } = await draw({ card: card({ status: 'discarded' }) });
      expect(text(v)).toContain('Discarded');
      expect(button(v, 'Discard')).toBeNull();
      ({ v } = await draw({ card: card({ status: 'replaced' }) }));
      expect(text(v)).toContain('Replaced');
    });

    it('not started: the reason, or the job that stood in its way with a link', async () => {
      let { v } = await draw({
        card: card({ status: 'failed', reason: 'instructions: say what the job is to do.' }),
      });
      expect(text(v)).toContain('Not started');
      expect(text(v)).toContain('instructions: say what the job is to do.');
      ({ v } = await draw({ card: card({ status: 'failed', reason: 'x', activeJob: 'j9' }) }));
      expect(text(v)).toContain('This project already has a job (Running). Open it');
      expect(byText(v.container, 'a', 'Open it').getAttribute('href')).toBe('/projects/p1/jobs/j9');
    });
  });

  it("links by the hash route where no router is (a conversation's HTML export)", async () => {
    const { v } = await draw(
      { card: card({ status: 'started', jobId: CARD_ID, sentBrief: 'x' }), readOnly: true },
      { router: false },
    );
    expect(byText(v.container, 'a', 'Open job').getAttribute('href')).toBe(
      `#/projects/p1/jobs/${CARD_ID}`,
    );
  });

  // What the setup conversation settled (BRIEF-SU): what the job fills and
  // whether it may edit the text, read off the card as the page receives it.
  // The record is written in snake_case and read through the client, which
  // camel-cases every key of a value: `edits_text` arrives as `editsText`
  // (one-word keys, `fills`, `id`, `name`, as they are).
  describe('what the job fills, and the text', () => {
    const SET = {
      fills: [
        { id: 'L1', name: 'Case' },
        { id: 'segmentation', name: 'segmentation' },
      ],
    };
    const row = (v, label) => {
      const dt = all(v.container, 'dt').find((d) => d.textContent === label);
      return dt ? dt.nextElementSibling.textContent : null;
    };

    it('shows Fills and Text, not as fields to edit', async () => {
      const { v } = await draw({ card: card({ ...SET, editsText: false }) });
      expect(row(v, 'Fills')).toBe('Case, segmentation');
      expect(row(v, 'Text')).toBe('Unchanged');
      expect(all(v.container, 'textarea')).toHaveLength(1);
      expect(all(v.container, 'input')).toHaveLength(0);
    });

    it('says Nothing for a job that fills nothing, and May be edited as a caution with what it allows', async () => {
      const { v } = await draw({ card: card({ fills: [], editsText: true }) });
      expect(row(v, 'Fills')).toBe('Nothing');
      expect(row(v, 'Text')).toBe(
        'May be editedThis job may retype, split, merge or delete words and sentences.',
      );
      // The app's caution: the warning tone and an icon, never red.
      const edit = v.container.querySelector('[data-testid="job-card-text-edits"]');
      expect(edit.className).toContain('text-warning-foreground');
      expect(edit.className).not.toContain('destructive');
      expect(edit.querySelector('svg')).not.toBeNull();
    });

    it('says Unchanged plainly', async () => {
      const { v } = await draw({ card: card({ fills: [], editsText: false }) });
      expect(v.container.querySelector('[data-testid="job-card-text-edits"]')).toBeNull();
      expect(text(v)).not.toContain('retype');
    });

    it('shows them on a settled card too', async () => {
      const { v } = await draw({ card: card({ ...SET, editsText: false, status: 'started' }) });
      expect(row(v, 'Fills')).toBe('Case, segmentation');
      expect(row(v, 'Text')).toBe('Unchanged');
    });

    it("starts the job with a setup from the card and the conversation's id", async () => {
      const client = fakeClient();
      const { v } = await draw({
        card: card({ ...SET, editsText: false }),
        client,
        conversationId: 'conv-1',
      });
      await v.step(() => button(v, 'Start job').click());
      await v.step(async () => {});
      expect(client.jobs.create).toHaveBeenCalledWith('p1', {
        app: 'igt',
        documents: ['d1', 'd2'],
        instructions: 'Gloss ka as go.',
        setup: {
          fills: [
            { id: 'L1', name: 'Case' },
            { id: 'segmentation', name: 'segmentation' },
          ],
          text: false,
          conversation: 'conv-1',
        },
        id: CARD_ID,
      });
    });

    it('a card that may edit the text starts one whose setup says so', async () => {
      const client = fakeClient();
      const { v } = await draw({
        card: card({ fills: [], editsText: true }),
        client,
        conversationId: 'conv-1',
      });
      await v.step(() => button(v, 'Start job').click());
      await v.step(async () => {});
      expect(client.jobs.create.mock.calls[0][1].setup).toEqual({
        fills: [],
        text: true,
        conversation: 'conv-1',
      });
    });

    // R3 (RP-6): a job that edits the text may fill only the words it adds.
    // The card reads the record's `only_new` as `onlyNew`, and the setup
    // says it in one word, `onlynew`, which no client re-cases.
    it('says it fills only the words the job adds, and starts a job whose setup says so', async () => {
      const client = fakeClient();
      const { v } = await draw({
        card: card({ fills: [{ id: 'L2', name: 'Word class' }], editsText: true, onlyNew: true }),
        client,
        conversationId: 'conv-1',
      });
      expect(row(v, 'Fills')).toBe('Word classFills only the words this job adds.');
      await v.step(() => button(v, 'Start job').click());
      await v.step(async () => {});
      expect(client.jobs.create.mock.calls[0][1].setup).toEqual({
        fills: [{ id: 'L2', name: 'Word class' }],
        text: true,
        onlynew: true,
        conversation: 'conv-1',
      });
      // Not said, and not sent, where the card does not say it.
      const other = fakeClient();
      const plain = await draw({
        card: card({ fills: [{ id: 'L2', name: 'Word class' }], editsText: true, onlyNew: false }),
        client: other,
      });
      expect(row(plain.v, 'Fills')).toBe('Word class');
      await plain.v.step(() => button(plain.v, 'Start job').click());
      await plain.v.step(async () => {});
      expect(other.jobs.create.mock.calls[0][1].setup).not.toHaveProperty('onlynew');
    });

    it("an old conversation's card, with no fills, shows neither row and starts a job with no setup", async () => {
      const client = fakeClient();
      const { v } = await draw({ card: card(), client, conversationId: 'conv-1' });
      expect(row(v, 'Fills')).toBe(null);
      expect(row(v, 'Text')).toBe(null);
      await v.step(() => button(v, 'Start job').click());
      await v.step(async () => {});
      expect(client.jobs.create.mock.calls[0][1]).not.toHaveProperty('setup');
    });
  });
});
