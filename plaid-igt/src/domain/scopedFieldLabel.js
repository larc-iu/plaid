import { t } from '@ui/lib/i18n.js';

/**
 * An annotation field named with its scope (`Word`, `Morpheme` or
 * `Sentence`): two scopes may hold a field of one name.
 */
export const scopedFieldLabel = (scope, name) => t('{scope} {name}', { scope, name });
