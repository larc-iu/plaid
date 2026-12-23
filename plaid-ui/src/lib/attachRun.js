import { forgetRun, runAnswer, seeRun } from '../domain/runRecord.js';

// How long a rejoined request may say nothing before it is given up on.
const SILENCE_MS = 20 * 60 * 1000;

// Rejoin a request made earlier, by this page before a reload or in another
// tab. The server replays the latest progress and then delivers the result, or
// the stored result at once if it already finished.
export async function attachRun(
  client,
  projectId,
  requestId,
  { timeout = SILENCE_MS, onProgress } = {},
) {
  // A request made here may not be at the server yet: its own answer is on
  // the way then.
  const made = runAnswer(requestId);
  const run = seeRun(requestId);
  try {
    const result = await client.messages.attachServiceRequest(
      projectId,
      requestId,
      timeout,
      onProgress,
    );
    run.resolve(result);
    return result;
  } catch (error) {
    if (error?.status === 404) {
      if (made) return made;
      forgetRun(requestId);
    }
    run.reject(error);
    throw error;
  }
}
