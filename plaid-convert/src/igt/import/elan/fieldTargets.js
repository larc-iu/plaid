// The fields an ELAN import would add to a project that already exists. Pure.
// The project's own inventory is domain/fieldInventory.js, and planning what
// is missing is planNewFields in import/project.js. A field is matched by its
// exact name and scope only: no name is read as like another.

import { existingFields } from '../../domain/fieldInventory.js';

/**
 * The fields an import would have to create in this project, in build order.
 *
 * @returns {Array<{name, scope, lang}>}
 */
export function missingFields(project, fields) {
  const existing = existingFields(project);
  const seen = new Set();
  const out = [];
  for (const { name, scope, lang } of fields || []) {
    const key = `${scope}:${name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if ((existing[scope] || []).some((f) => f.name === name)) continue;
    out.push({ name, scope, lang: lang ?? null });
  }
  return out;
}
