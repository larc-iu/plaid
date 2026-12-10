// Moved to plaid-convert/src/igt/domain/igtLayerRules.js.
import { tm } from '../../../plaid-ui/src/lib/i18n.js';
import { tagsetRefusal as refusalSaid } from '../../../plaid-convert/src/igt/domain/igtLayerRules.js';

export * from '../../../plaid-convert/src/igt/domain/igtLayerRules.js';

/** A tagset refusal in a sentence, in the app's language, or null. */
export const tagsetRefusal = (error) => tm(refusalSaid(error));
