// convert() in a Web Worker of its own, for a page. The conversion runs off
// the page's thread, so the page keeps answering while a large file is read,
// and the worker is ended when it is done, which frees what it held.
//
//   import { convertInWorker } from './plaid-convert-in-worker.js';
//   const { files, warnings, notes } = await convertInWorker(fileInput.files, {
//     from: 'eaf', to: 'flextext', onProgress: (p) => console.log(p),
//   });
//
// This file imports nothing, so a page that loads it loads no converter
// code on its own thread. The worker is plaid-convert-worker.js, beside this
// file in the browser build, unless `workerUrl` names another place (a
// bundler that moves files about should be told where it put it).

const WORKER_FILE = './plaid-convert-worker.js';

/**
 * Convert `files` (File objects, or `{name, bytes}`) from format `from` to
 * format `to` in a new Web Worker. Takes convert()'s `name` and `options`,
 * and also:
 *
 *   language    'en' (the default) or 'fr', the language of the warnings
 *   onProgress  called with `{stage: 'import'}` once the files are being
 *               read, then `{stage: 'export', done, total, name}` as each
 *               document is written out (runExport's own progress)
 *   signal      an AbortSignal: aborting ends the worker and rejects with
 *               an AbortError
 *   workerUrl   where the worker script is, if not beside this file
 *
 * Resolves to `{files: [{name, bytes}], warnings, notes}`, as convert() does.
 */
export function convertInWorker(
  files,
  { from, to, name = null, options = {}, language = 'en', onProgress, signal, workerUrl } = {},
) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException('The conversion was stopped.', 'AbortError'));
      return;
    }
    const worker = new Worker(workerUrl ?? new URL(WORKER_FILE, import.meta.url), {
      type: 'module',
    });
    const end = () => {
      worker.terminate();
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      end();
      reject(signal.reason ?? new DOMException('The conversion was stopped.', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort);
    worker.onmessage = ({ data }) => {
      if (data.type === 'progress') {
        onProgress?.(data.progress);
      } else if (data.type === 'done') {
        end();
        resolve(data.result);
      } else if (data.type === 'error') {
        end();
        reject(new Error(data.message));
      }
    };
    // The worker failed to load or died (out of memory, a script refused).
    worker.onerror = (event) => {
      event.preventDefault?.();
      end();
      reject(new Error(event.message || 'The converter stopped unexpectedly.'));
    };
    worker.postMessage({ files: [...files], from, to, name, options, language });
  });
}
