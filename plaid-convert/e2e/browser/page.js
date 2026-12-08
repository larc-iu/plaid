// The browser test's page: the files chosen in #files, converted on the
// page's thread with convert() or in a worker with convertInWorker(), and
// the output saved as a download, as a person's page would. Every URL here
// is relative, so the page works from any folder of any host.
import { convert, setMessageLanguage } from './lib/plaid-convert.js';
import { convertInWorker } from './lib/plaid-convert-in-worker.js';

window.violations = [];
document.addEventListener('securitypolicyviolation', (e) => {
  window.violations.push(`${e.violatedDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber}`);
});

const download = ({ name, bytes }) => {
  const url = URL.createObjectURL(new Blob([bytes]));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
};

/**
 * Convert what #files holds. `mode` is 'worker' or 'page'. Answers what the
 * conversion said, or `{error, errorName}`, and downloads the output.
 */
window.convertChosen = async ({ from, to, mode, language = 'en', abort = false }) => {
  const files = [...document.getElementById('files').files];
  const progress = [];
  try {
    let result;
    if (mode === 'worker') {
      const controller = new AbortController();
      const running = convertInWorker(files, {
        from,
        to,
        language,
        signal: controller.signal,
        onProgress: (p) => progress.push(p),
      });
      if (abort) controller.abort();
      result = await running;
    } else {
      await setMessageLanguage(language);
      try {
        result = await convert(files, { from, to, onProgress: (p) => progress.push(p) });
      } finally {
        await setMessageLanguage('en');
      }
    }
    for (const f of result.files) download(f);
    return {
      names: result.files.map((f) => f.name),
      warnings: result.warnings,
      notes: result.notes,
      progress,
    };
  } catch (e) {
    return { error: e.message, errorName: e.name, progress };
  }
};

window.ready = true;
