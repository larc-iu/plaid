// Moved to plaid-convert/src/igt/domain/metadataPatch.js.
import { tm } from '../../../plaid-ui/src/lib/i18n.js';
import { changedElsewhereText as changedSaid } from '../../../plaid-convert/src/igt/domain/metadataPatch.js';

export * from '../../../plaid-convert/src/igt/domain/metadataPatch.js';

/** What changed elsewhere under a save, in the app's language. */
export const changedElsewhereText = (clash, labelOf) => tm(changedSaid(clash, labelOf, tm));
