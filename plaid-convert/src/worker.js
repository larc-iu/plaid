// The Web Worker a conversion runs in, so the page stays responsive while a
// large FLEx backup is read. convertInWorker (inWorker.js) starts one for each
// conversion and ends it after, which also lets go of everything it held.
//
// It takes one message, `{files, from, to, name, options, language}`, where
// `files` are File objects or `{name, bytes}`, and answers with
//   {type: 'progress', progress}   as the conversion goes (see inWorker.js)
//   {type: 'done', result}         `{files, warnings, notes}` as convert() gives it
//   {type: 'error', message}       what convert() threw

// From the library's own entry, so the browser build's worker imports
// plaid-convert.js rather than a copy of it.
import { convert, setMessageLanguage } from './index.js';

self.onmessage = async ({ data }) => {
  const { files, from, to, name = null, options = {}, language = 'en' } = data;
  const progress = (p) => self.postMessage({ type: 'progress', progress: p });
  try {
    await setMessageLanguage(language);
    progress({ stage: 'import' });
    const result = await convert(files, {
      from,
      to,
      name,
      options,
      onProgress: (p) => progress({ stage: 'export', ...p }),
    });
    // The output's bytes move to the page rather than being copied.
    const buffers = new Set(result.files.map((f) => f.bytes.buffer));
    self.postMessage({ type: 'done', result }, [...buffers]);
  } catch (e) {
    self.postMessage({ type: 'error', message: e?.message ?? String(e) });
  }
};
