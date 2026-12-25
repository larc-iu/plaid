// tx(), the message as React nodes, for a sentence with markup inside it. See
// i18n.js, which re-exports it: this is the one part of the language layer
// that needs React, kept apart so that the code that only builds strings
// (igt's importers and exporters, the converter) does not bring React along.
// The converter's build declares this file free of side effects so that it
// is left out there: put nothing here that must run when it is imported.

import { Fragment, createElement } from 'react';
import i18next from 'i18next';
import { IntlMessageFormat } from 'intl-messageformat';
import { valuesShown } from '../../../plaid-convert/src/messages.js';
import { formatters, tm } from './i18n.js';

// i18n.js's namespace, the one every catalog is added under.
const NAMESPACE = 'translation';

const formats = new Map();
/**
 * The message as React nodes. A `<tag>` in the message is rendered by the
 * function of that name in `values`, which takes the tag's content. A value
 * that is a message made by the shared code (plaid-convert/src/messages.js)
 * is shown first, as t() shows it.
 */
export const tx = (message, values) => {
  const lng = i18next.language;
  const pattern = i18next.getResource(lng, NAMESPACE, message) ?? message;
  const cacheKey = `${lng}\u0000${pattern}`;
  let format = formats.get(cacheKey);
  if (!format) {
    format = new IntlMessageFormat(pattern, lng, undefined, { formatters });
    formats.set(cacheKey, format);
  }
  const parts = format.format(valuesShown(values, tm));
  if (!Array.isArray(parts)) return parts;
  // Each part in a keyed fragment of its own. Children.toArray would key
  // them too, but React still reports the tag function's element as an
  // unkeyed child of a list.
  return parts.map((part, i) => createElement(Fragment, { key: i }, part));
};
