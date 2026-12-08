// A worker that answers as the converter's does, for the browser test: told
// a URL as `from`, it tries to fetch it and says whether it could. Started
// through convertInWorker's blob: shim, the page's `connect-src 'none'`
// must refuse the fetch.
self.onmessage = async ({ data }) => {
  try {
    await fetch(data.from, { mode: 'no-cors' });
    self.postMessage({ type: 'done', result: { fetched: true } });
  } catch (e) {
    self.postMessage({ type: 'done', result: { fetched: false, error: String(e) } });
  }
};
self.postMessage({ type: 'ready' });
