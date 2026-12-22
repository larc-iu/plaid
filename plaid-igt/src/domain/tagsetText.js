import { t } from '@ui/lib/i18n.js';

/**
 * What a tagset refuses about a value, from validateValue's `violations`: the
 * grid says it when a cell is typed, and Bulk Edit of a row it cannot write.
 * Named parts, because "invalid value" tells a person nothing about which half
 * of 1SG.ABL to fix.
 */
export function violationText(violations, tagset) {
  const unknown = violations.filter((x) => x.reason === 'unknown').map((x) => x.part);
  const bits = [];
  if (unknown.length) {
    const parts = unknown.map((u) => `"${u}"`).join(', ');
    const n = unknown.length;
    bits.push(
      tagset?.name
        ? t(
            '{n, plural, one {{parts} is not in the {tagset} tagset} other {{parts} are not in the {tagset} tagset}}',
            { n, parts, tagset: tagset.name },
          )
        : t(
            "{n, plural, one {{parts} is not in this field's tagset} other {{parts} are not in this field's tagset}}",
            { n, parts },
          ),
    );
  }
  if (violations.some((x) => x.reason === 'empty')) {
    bits.push(t('There is a delimiter with nothing beside it'));
  }
  return bits.join('. ');
}
