import { t } from '@ui/lib/i18n.js';

/** Documents by name: the first three, then how many more. */
export const documentNames = (names) =>
  names.length <= 3
    ? names.join(', ')
    : t('{names} and {n} more', { names: names.slice(0, 3).join(', '), n: names.length - 3 });
