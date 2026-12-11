import { t } from '@ui/lib/i18n.js';

// What the proposals on show come to, in one line: the status line of the
// Speech detection dialog, and the toast a run ends with. `vad` is
// useVadProposals's. Kept proposals show whatever method is chosen, so the
// one that made them is named: the built-in as the method list names it
// (`options`), in the interface's language, whatever language its name was
// kept in. `found` is false when a run found nothing or left nothing to
// propose, which a run's toast warns about rather than congratulating.
export function detectionSummary(vad, options) {
  const count = vad.proposals.length;
  const by =
    options?.find((o) => o.builtin && o.value === vad.madeBy?.key)?.label ?? vad.madeBy?.name;
  if (count > 0) {
    return {
      found: true,
      text: by
        ? t(
            '{n, plural, one {# proposed segment from “{name}”} other {# proposed segments from “{name}”}}',
            { n: count, name: by },
          )
        : t('{n, plural, one {# proposed segment} other {# proposed segments}}', { n: count }),
    };
  }
  return {
    found: false,
    text: vad.foundCount === 0 ? t('No speech found') : t('No proposals left'),
  };
}
