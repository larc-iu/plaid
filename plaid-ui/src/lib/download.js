// Files and text the browser hands the reader: a file name safe on every
// system (filename.js, re-exported here), a blob saved as a download, and
// text put on the clipboard.
//
// No static import but filename.js: plain node loads this file (igt's
// runExport, in the fidelity runs), and the toast library is the apps'
// dependency, not this package's. copyText reaches notify.js, and the language, when it has
// something to say.

export { sanitizeFilename } from './filename.js';

/**
 * `blob` saved as the download `name`. The link is in the page while it is
 * clicked, which Firefox needs, and the blob's URL is let go a second later,
 * once the download has it.
 */
export function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * `text` put on the clipboard. Answers whether it was. On a non-secure origin
 * `navigator.clipboard` is undefined, and a denied permission rejects: either
 * way `failure` is said, with the title `title`.
 */
export async function copyText(text, failure, title) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const [{ notifyError }, { t }] = await Promise.all([
      import('./notify.js'),
      import('./i18n.js'),
    ]);
    notifyError(failure, title ?? t('Failed to copy'));
    return false;
  }
}
