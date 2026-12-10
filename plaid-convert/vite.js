import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** This package's root, for the app configs that compile and test it. */
export const PLAID_CONVERT_ROOT = fileURLToPath(new URL('.', import.meta.url));

/**
 * Resolve this package's own bare imports (fflate, saxes, xmlchars,
 * intl-messageformat, vitest) from the app that compiles it, as plaid-ui's `plaidUiDeps` does for that package: the code
 * the converter runs is plaid-igt's, installed in plaid-igt. The package's
 * own `node_modules` holds its lint and format tools, and intl-messageformat
 * for what reaches messages.js without a bundler: plaid-ui's language layer
 * under an app's `node --test`, and plaid-dict, whose build has no such hook.
 */
export const plaidConvertDeps = (appRoot) => ({
  name: 'plaid-convert-deps',
  enforce: 'pre',
  async resolveId(id, importer, options) {
    if (!importer?.startsWith(PLAID_CONVERT_ROOT) || importer.includes('/node_modules/'))
      return null;
    if (id[0] === '.' || id[0] === '/' || id[0] === '\0') return null;
    return (
      (await this.resolve(id, path.join(appRoot, 'index.html'), { ...options, skipSelf: true })) ??
      null
    );
  },
});
