// The browser test's page: the files chosen in #files, converted, described
// or reported on (the loss report) on the page's thread (convert(),
// describe(), losses()) or in a worker (convertInWorker(), describeInWorker(),
// lossesInWorker()), and a conversion's output saved as a download, as a
// person's page would. Every URL here is relative, so the page works from any
// folder of any host.
import {
  ChoiceError,
  convert,
  describe,
  importFiles,
  losses,
  memCore,
  setMessageLanguage,
  snapshotProject,
} from './lib/plaid-convert.js';
import {
  ChoiceError as WorkerChoiceError,
  convertInWorker,
  describeInWorker,
  lossesInWorker,
} from './lib/plaid-convert-in-worker.js';

window.violations = [];
document.addEventListener('securitypolicyviolation', (e) => {
  window.violations.push(`${e.violatedDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber}`);
});

// What this page tried to save, for a failure to show.
window.downloads = [];

const download = ({ name, bytes }) => {
  window.downloads.push({ name, size: bytes.length });
  const url = URL.createObjectURL(new Blob([bytes]));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
};

const chosen = () => document.getElementById('files').files;

/** An error as the test reads it, with whether the page can tell it is a ChoiceError. */
const failed = (e, progress) => ({
  error: e.message,
  errorName: e.name,
  choiceError: e instanceof ChoiceError || e instanceof WorkerChoiceError,
  progress,
});

/** On the page's thread, in the language asked for, then back to English. */
const inLanguage = async (language, work) => {
  await setMessageLanguage(language);
  try {
    return await work();
  } finally {
    await setMessageLanguage('en');
  }
};

/**
 * Convert what #files holds. `mode` is 'worker' or 'page'. Answers what the
 * conversion said, or `{error, errorName, choiceError}`, and downloads the
 * output.
 */
window.convertChosen = async ({
  from,
  to,
  mode,
  choices = {},
  language = 'en',
  abort = false,
  workerUrl,
}) => {
  const progress = [];
  try {
    let result;
    if (mode === 'worker') {
      const controller = new AbortController();
      const running = convertInWorker(chosen(), {
        from,
        to,
        choices,
        language,
        workerUrl,
        signal: controller.signal,
        onProgress: (p) => progress.push(p),
      });
      if (abort) controller.abort();
      result = await running;
    } else {
      result = await inLanguage(language, () =>
        convert(chosen(), { from, to, choices, onProgress: (p) => progress.push(p) }),
      );
    }
    for (const f of result.files) download(f);
    return {
      names: result.files.map((f) => f.name),
      warnings: result.warnings,
      notes: result.notes,
      losses: result.losses,
      progress,
    };
  } catch (e) {
    return failed(e, progress);
  }
};

/** Describe what #files holds, in a worker or on the page's thread. */
window.describeChosen = async ({ from, mode, choices = {}, language = 'en' }) => {
  try {
    return mode === 'worker'
      ? await describeInWorker(chosen(), { from, choices, language })
      : await inLanguage(language, () => describe(chosen(), { from, choices }));
  } catch (e) {
    return failed(e, []);
  }
};

/** The loss report for what #files holds, for every target, in a worker or on the page's thread. */
window.lossesChosen = async ({ from, mode, choices = {}, language = 'en' }) => {
  try {
    return mode === 'worker'
      ? await lossesInWorker(chosen(), { from, choices, language })
      : await inLanguage(language, () => losses(chosen(), { from, choices }));
  } catch (e) {
    return failed(e, []);
  }
};

/** What #files holds imported into a stand-in on the page's thread, read back as the fidelity snapshot, recordings hashed. */
window.snapshotChosen = async ({ from }) => {
  const core = memCore();
  const { projectId } = await importFiles(core.client, { from, files: chosen() });
  return snapshotProject(core.client, projectId);
};

/**
 * Whether a worker can fetch `url`: started through convertInWorker's
 * blob: shim (`shim` true), or from its own URL as a page would without it.
 * probe-worker.js answers as the converter's worker does.
 */
window.probeFetch = async (url, { shim }) => {
  if (shim) return convertInWorker([], { from: url, workerUrl: './probe-worker.js' });
  const worker = new Worker('./probe-worker.js', { type: 'module' });
  return new Promise((resolve) => {
    worker.onmessage = ({ data }) => {
      if (data.type === 'ready') worker.postMessage({ from: url });
      if (data.type === 'done') {
        worker.terminate();
        resolve(data.result);
      }
    };
  });
};

window.ready = true;
