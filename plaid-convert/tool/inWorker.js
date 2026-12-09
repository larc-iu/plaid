// convert() and describe() in a Web Worker of their own, for a page. The work
// runs off the page's thread, so the page keeps answering while a large file
// is read, and the worker is ended when it is done, which frees what it held.
//
//   import { convertInWorker, describeInWorker, lossesInWorker } from './plaid-convert-in-worker.js';
//   const { choices } = await describeInWorker(input.files, { from: 'eaf' });
//   const { targets } = await lossesInWorker(input.files, { from: 'eaf', choices });
//   const { files, warnings, notes, losses } = await convertInWorker(input.files, {
//     from: 'eaf', to: 'flextext', choices, onProgress: (p) => console.log(p),
//   });
//
// This file imports nothing, so a page that loads it loads no converter
// code on its own thread. The worker is plaid-convert-worker.js, beside this
// file in the browser build, unless `workerUrl` names another place (a
// bundler that moves files about should be told where it put it).
//
// The worker is started from a one-line blob: script that imports it. A
// worker started from its own URL would take its Content Security Policy
// from that URL's response headers, which a static host does not send, and
// not from the page's meta tag. One started from a blob: URL takes the
// page's, so a policy of `connect-src 'none'` holds inside it too.

const WORKER_FILE = './plaid-convert-worker.js';

/**
 * A choice or an input the converter refused, with a message fit to show
 * the person: the library's ChoiceError, as it reaches the page. Also told
 * by `error.name === 'ChoiceError'`.
 */
export class ChoiceError extends Error {
  name = 'ChoiceError';
}

const stopped = (signal) =>
  signal.reason ?? new DOMException('The conversion was stopped.', 'AbortError');

/** Run one `message` in a new worker: its result, or its error. */
function inWorker(message, { onProgress, signal, workerUrl } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(stopped(signal));
      return;
    }
    const url = workerUrl
      ? new URL(workerUrl, globalThis.location?.href).href
      : new URL(WORKER_FILE, import.meta.url).href;
    const shim = URL.createObjectURL(
      new Blob([`import ${JSON.stringify(url)};\n`], { type: 'text/javascript' }),
    );
    const worker = new Worker(shim, { type: 'module' });
    let ready = false;
    const end = () => {
      worker.terminate();
      URL.revokeObjectURL(shim);
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      end();
      reject(stopped(signal));
    };
    signal?.addEventListener('abort', onAbort);
    worker.onmessage = ({ data }) => {
      if (data.type === 'ready') {
        ready = true;
        worker.postMessage(message);
      } else if (data.type === 'progress') {
        onProgress?.(data.progress);
      } else if (data.type === 'done') {
        end();
        resolve(data.result);
      } else if (data.type === 'error') {
        end();
        reject(data.choice ? new ChoiceError(data.message) : new Error(data.message));
      }
    };
    // The worker's script did not load (missing, refused, broken), or the
    // worker died later (out of memory). A module worker's error event
    // carries no message, so which of the two it was is told by whether the
    // worker ever said it was ready.
    worker.onerror = (event) => {
      event.preventDefault?.();
      end();
      reject(
        new Error(
          ready
            ? `The converter stopped unexpectedly${event.message ? `: ${event.message}` : ''}.`
            : `The converter's worker could not be loaded from ${url}.`,
        ),
      );
    };
  });
}

/**
 * Convert `files` (File objects, a FileList, or `{name, bytes}`) from format
 * `from` to format `to` in a new Web Worker. Takes convert()'s `choices` and
 * `options`, and also:
 *
 *   language    'en' (the default) or 'fr', the language of the warnings
 *   onProgress  convert()'s events: `{stage: 'import', phase, ...}` while the
 *               files are read and imported, then `{stage: 'export', done,
 *               total, name}` as each document is written out
 *   signal      an AbortSignal: aborting ends the worker and rejects with
 *               an AbortError
 *   workerUrl   where the worker script is, if not beside this file
 *
 * Resolves to `{files: [{name, bytes}], warnings, notes, losses}`, as
 * convert() does. Rejects with a ChoiceError for a choice or an input refused.
 */
export function convertInWorker(
  files,
  { from, to, choices = {}, options = {}, language = 'en', onProgress, signal, workerUrl } = {},
) {
  return inWorker(
    { op: 'convert', files: [...files], from, to, choices, options, language },
    { onProgress, signal, workerUrl },
  );
}

/**
 * describe() in a new Web Worker: `files` read as format `from`, and what
 * the import would ask, `{from, files, choices, problems, notes, targets}`,
 * without converting. Takes `choices`, `language`, `signal` and `workerUrl`
 * as convertInWorker does, and rejects the same ways.
 */
export function describeInWorker(
  files,
  { from, choices = {}, language = 'en', signal, workerUrl } = {},
) {
  return inWorker(
    { op: 'describe', files: [...files], from, choices, language },
    { signal, workerUrl },
  );
}

/**
 * losses() in a new Web Worker: `files` read as format `from` and imported,
 * not exported, and the loss report for every output format on offer,
 * `{from, catalog, scope, fromPlaid, features, notRead, targets, warnings,
 * notes}`. Takes `choices`, `language`, `onProgress`, `signal` and
 * `workerUrl` as convertInWorker does, and rejects the same ways.
 */
export function lossesInWorker(
  files,
  { from, choices = {}, language = 'en', onProgress, signal, workerUrl } = {},
) {
  return inWorker(
    { op: 'losses', files: [...files], from, choices, language },
    { onProgress, signal, workerUrl },
  );
}
