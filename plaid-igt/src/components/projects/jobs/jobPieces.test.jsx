import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { JOB_POLL_MS } from '@ui/domain/jobs.js';
import { PIECES_MAX, useJobPieces } from './jobPieces.js';

const note = { id: 'r1', piece: { first: 's1' } };
const planRow = { id: 'r0', piece: { plan: { pieces: 'document' } } };

let got;
const Probe = ({ client, readAt }) => {
  got = useJobPieces(client, 'j1', readAt, 25);
  return null;
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("a job's rows of work", () => {
  it('are read again after a read that failed, also of an ended job', async () => {
    const piecesPage = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ entries: [note, planRow] });
    const v = await renderComponent(<Probe client={{ jobs: { piecesPage } }} readAt={1} />);
    await v.step(async () => {});
    expect(got.page).toBeNull();
    await v.step(() => vi.advanceTimersByTimeAsync(JOB_POLL_MS));
    expect(got.rows).toEqual([note]);
    expect(got.plan).toEqual({ pieces: 'document' });
    await v.step(() => vi.advanceTimersByTimeAsync(JOB_POLL_MS * 3));
    expect(piecesPage).toHaveBeenCalledTimes(2);
    await v.unmount();
  });

  it('give the plan past the first page, also when that read failed once or was overtaken', async () => {
    let answer;
    const whole = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(() => new Promise((done) => (answer = done)))
      .mockImplementation(() => new Promise(() => {}));
    const piecesPage = vi.fn(async (_job, { limit }) =>
      limit === PIECES_MAX ? whole() : { entries: [note], nextCursor: 'c' },
    );
    const client = { jobs: { piecesPage } };
    const v = await renderComponent(<Probe client={client} readAt={1} />);
    await v.step(async () => {});
    expect(got.plan).toBeNull();
    await v.step(() => vi.advanceTimersByTimeAsync(JOB_POLL_MS));
    // The next read of the job begins before the plan's page has answered.
    await v.rerender(<Probe client={client} readAt={2} />);
    await v.step(async () => answer({ entries: [note, planRow] }));
    expect(got.plan).toEqual({ pieces: 'document' });
    await v.unmount();
  });
});
