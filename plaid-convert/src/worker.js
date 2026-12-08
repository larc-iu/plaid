// The Web Worker a conversion runs in, so the page stays responsive while a
// large FLEx backup is read. inWorker.js starts one for each call and ends it
// after, which also lets go of everything it held.
//
// It says `{type: 'ready'}` once its code has loaded, then takes one message,
// `{op, files, from, to, choices, options, language}`, where `op` is
// 'convert', 'describe' or 'losses' and `files` are File objects or `{name, bytes}`,
// and answers with
//   {type: 'progress', progress}         as convert() reports it
//   {type: 'done', result}               what convert(), describe() or losses() gives
//   {type: 'error', message, choice}     what they threw, `choice` true for a
//                                        ChoiceError (a choice or an input refused)

// From the library's own entry, so the browser build's worker imports
// plaid-convert.js rather than a copy of it.
import { ChoiceError, convert, describe, losses, setMessageLanguage } from './index.js';

self.onmessage = async ({ data }) => {
  const { op, files, from, to, choices = {}, options = {}, language = 'en' } = data;
  try {
    await setMessageLanguage(language);
    if (op === 'describe') {
      self.postMessage({ type: 'done', result: await describe(files, { from, choices }) });
      return;
    }
    if (op === 'losses') {
      const result = await losses(files, {
        from,
        choices,
        onProgress: (progress) => self.postMessage({ type: 'progress', progress }),
      });
      self.postMessage({ type: 'done', result });
      return;
    }
    const result = await convert(files, {
      from,
      to,
      choices,
      options,
      onProgress: (progress) => self.postMessage({ type: 'progress', progress }),
    });
    // The output's bytes move to the page rather than being copied.
    const buffers = new Set(result.files.map((f) => f.bytes.buffer));
    self.postMessage({ type: 'done', result }, [...buffers]);
  } catch (e) {
    self.postMessage({
      type: 'error',
      message: e?.message ?? String(e),
      choice: e instanceof ChoiceError,
    });
  }
};

self.postMessage({ type: 'ready' });
