import { forgetRun, runAnswer, seeRun } from '../domain/runRecord.js';

// How long a rejoined request may say nothing before it is given up on.
const SILENCE_MS = 20 * 60 * 1000;

// Rejoin a request made earlier, by this page before a reload or in another
// tab. The server replays the latest progress and then delivers the result, or
// the stored result at once if it already finished.
//
// `onEnded` is called before the answer when the run was over before this load
// of the page knew of it: it ended while the app was closed, or as the page
// reloaded, and is not announced late (runRecord.js).
export async function attachRun(
  client,
  projectId,
  requestId,
  { timeout = SILENCE_MS, onProgress, onEnded } = {},
) {
  const run = seeRun(requestId, false);
  let over = false;
  try {
    const result = await client.messages.attachServiceRequest(
      projectId,
      requestId,
      timeout,
      (progress) => {
        run.live = true;
        onProgress?.(progress);
      },
      undefined,
      {
        onFinished: () => {
          if (run.live) return;
          over = true;
          forgetRun(requestId);
          onEnded?.();
        },
      },
    );
    run.live = run.live || !over;
    run.resolve(result);
    return result;
  } catch (error) {
    if (error?.status === 404) {
      // Made here and not at the server yet: its own answer is on the way.
      const here = runAnswer(requestId);
      if (here) return here;
      forgetRun(requestId);
    } else if (!error?.pending && !Number.isFinite(error?.status)) {
      run.live = run.live || !over; // the service's own error
    }
    run.reject(error);
    throw error;
  }
}
