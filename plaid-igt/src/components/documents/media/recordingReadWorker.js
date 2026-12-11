// The worker side of readRecording: one recording's link in, its progress,
// its envelope as it comes (a WAV) and the file itself out.

import { readArriving } from './recordingStream.js';

self.onmessage = async ({ data: { url, envelope } }) => {
  try {
    const response = await fetch(url);
    await readArriving(response, {
      envelope,
      post: (message, transfer) => self.postMessage(message, transfer ?? []),
    });
  } catch (error) {
    self.postMessage({ type: 'error', message: String(error?.message ?? error) });
  }
};
