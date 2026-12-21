// One tier's setting as the ELAN drawings show it at the end of a
// tier's line: the menu of every setting, the field name where the setting
// has one, who set it, and, from the import's own outcomes, what that
// setting imports and leaves out, with Show one. Every drawing that has the
// tier (the same key, settings.js tierKeys) shows the same one setting.

import { useId, useState } from 'react';
import { ChevronDown, ChevronRight, CircleDashed } from 'lucide-react';
import { cn } from '@ui/lib/utils';
import { msg, t } from '@ui/lib/i18n.js';
import { BECOMES, KIND, NAMED } from '@/import/elan/settings';
import { BY } from '@/import/elan/tableTurn';
import { namedFiles, rowLine } from '@/import/elan/counts';
import { SetByAssistant } from './SetByAssistant.jsx';
import { BECOMES_GROUPS, becomesLabel } from './becomesLabels.js';

// A value not imported, by its reason and the level it needed.
const NOT_IMPORTED = {
  noUnit: {
    sentence: msg('{n} not imported: in no sentence'),
    word: msg('{n} not imported: in no word'),
    morpheme: msg('{n} not imported: in no morpheme'),
  },
  over: {
    sentence: msg('{n} not imported: over two or more sentences'),
    word: msg('{n} not imported: over two or more words'),
    morpheme: msg('{n} not imported: over two or more morphemes'),
  },
  otherSpeaker: {
    sentence: msg('{n} not imported: only in another speaker’s sentence'),
    word: msg('{n} not imported: only in another speaker’s word'),
    morpheme: msg('{n} not imported: only in another speaker’s morpheme'),
  },
};
const notImportedText = (why, level, n) => {
  if (why === 'tooLong') return t('{n} not imported: too long for a field', { n });
  if (why === 'sameAsWord')
    return t(
      '{n, plural, one {# is its word again, not imported as a morpheme} other {# are their word again, not imported as morphemes}}',
      { n },
    );
  return t(NOT_IMPORTED[why][level ?? 'sentence'], { n });
};

/**
 * What a tier's setting does over the whole upload, from its tally
 * (counts.js), only where some values are not imported as they are: not
 * imported, joined, or sentences made from their words. Then one quiet
 * button, such as "45 not imported", opens in place how many are imported,
 * how many not and why, each with its files where only some have it, and a
 * Show one for the first of each. Nothing for a tier wholly imported, left
 * out or unassigned.
 */
export const SettingLine = ({ setting, c, total, busy, onShow }) => {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  if (!c || !c.annotations || !setting || setting.becomes === BECOMES.OUT) return null;
  const level = KIND[setting.becomes]?.needs;
  const filesOf = (list) =>
    total > 1 && list?.length && list.length < c.files.length ? namedFiles(list) : null;
  const line = rowLine(c, setting);
  const parts = [{ text: t('{n} imported', { n: line.imported }) }];
  const marker = [];
  const lost = line.notImported.reduce((sum, x) => sum + x.n, 0);
  if (lost) marker.push(t('{n} not imported', { n: lost }));
  if (c.fromWords) {
    marker.push(t('{n} made from words', { n: c.fromWords }));
    parts.push({
      text: t('{n} made from their words, the line kept as a field', { n: c.fromWords }),
      show: c.firstFromWords,
    });
  }
  if (c.joined) {
    marker.push(t('{n} joined', { n: c.joined }));
    parts.push({
      text: t('{n} joined into {m, plural, one {# field} other {# fields}}', {
        n: c.joined,
        m: c.joinedInto.size,
      }),
      show: c.firstJoined,
    });
  }
  for (const { why, n, files: whyFiles, first } of line.notImported) {
    const files = filesOf(whyFiles);
    parts.push({
      text: files
        ? t('{line}, in {files}', { line: notImportedText(why, level, n), files })
        : notImportedText(why, level, n),
      show: first,
      why,
    });
  }
  if (!marker.length) return null;
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div
      className={cn('text-[11px] leading-snug text-muted-foreground', busy && 'opacity-50')}
      data-row-line
      aria-busy={busy || undefined}
    >
      <button
        type="button"
        data-row-marker
        aria-expanded={open}
        aria-controls={detailId}
        className="inline-flex items-center gap-0.5 rounded-sm hover:text-foreground"
        onClick={() => setOpen((o) => !o)}
      >
        <Chevron className="h-3 w-3 shrink-0" aria-hidden />
        <span className="underline decoration-dotted underline-offset-2">{marker.join(', ')}</span>
      </button>
      {open && (
        <p id={detailId} data-row-detail className="mt-0.5">
          {parts.map((p, i) => (
            <span key={i} data-why={p.why}>
              {i > 0 && ' '}
              {t('{part}.', { part: p.text })}
              {p.show && (
                <>
                  {' '}
                  <button
                    type="button"
                    className="underline decoration-dotted underline-offset-2 hover:text-foreground"
                    onClick={() => onShow(p.show)}
                  >
                    {t('Show one')}
                  </button>
                </>
              )}
            </span>
          ))}
        </p>
      )}
    </div>
  );
};

/**
 * A tier's setting: its menu with every setting, who set it, and the field
 * name box where the setting has one, named by the tier's `label`
 * (tierLabels.js). `onSet(tierKey, {becomes, field})`.
 */
export const SettingControl = ({
  tierKey,
  label,
  setting,
  by,
  fields,
  disabled,
  onSet,
  closed,
  labelOf,
}) => {
  const listId = useId();
  const whyId = useId();
  const open = !setting;
  const named = setting && NAMED.has(setting.becomes);
  // The settings another tier of the pattern has (closedChoices), each with
  // its reason. The tier's own setting is never closed to it on screen.
  const shut = [...(closed ?? [])]
    .filter(([b]) => b !== setting?.becomes)
    .map(([b, other]) => [
      b,
      t('{tier} is already {choice}', { tier: labelOf(other), choice: becomesLabel(b) }),
    ]);
  const why = new Map(shut);
  return (
    <span className="group flex min-w-0 flex-wrap items-center gap-1">
      <select
        data-becomes
        aria-label={t('{tier} becomes', { tier: label })}
        aria-describedby={shut.length ? whyId : undefined}
        className={cn(
          'h-7 min-w-0 max-w-[calc(100%-1.25rem)] flex-1 basis-[8.5rem] rounded-md border bg-background px-1 text-[12.5px] text-foreground',
          open && 'border-dashed border-muted-foreground/60 text-muted-foreground',
        )}
        disabled={disabled}
        value={setting?.becomes ?? ''}
        onChange={(e) => onSet(tierKey, { becomes: e.target.value })}
      >
        {BECOMES_GROUPS.map((g) => (
          <optgroup key={g.label} label={t(g.label)}>
            {g.choices.map((b) => (
              <option key={b} value={b} disabled={why.has(b)} title={why.get(b)}>
                {becomesLabel(b)}
              </option>
            ))}
          </optgroup>
        ))}
        <option value={BECOMES.OUT}>{becomesLabel(BECOMES.OUT)}</option>
        {open && (
          <option value="" disabled>
            {t('Assign')}
          </option>
        )}
      </select>
      {/* Who set it, in a slot every line keeps, so the menus line up. */}
      <span className="flex w-3.5 shrink-0 justify-center">
        {by === BY.ASSISTANT && <SetByAssistant />}
        {open && (
          <CircleDashed
            className="h-3.5 w-3.5 text-muted-foreground"
            role="img"
            aria-label={t('Unassigned')}
          >
            <title>{t('Unassigned')}</title>
          </CircleDashed>
        )}
      </span>
      {named && (
        <>
          <input
            aria-label={t('Field name for {tier}', { tier: label })}
            className="h-7 min-w-0 flex-1 basis-[5rem] rounded-md border bg-background px-1.5 text-[12.5px] text-foreground"
            title={setting.field ?? ''}
            list={listId}
            disabled={disabled}
            value={setting.field ?? ''}
            onChange={(e) => onSet(tierKey, { becomes: setting.becomes, field: e.target.value })}
          />
          <datalist id={listId}>
            {fields.map((f) => (
              <option key={f} value={f} />
            ))}
          </datalist>
        </>
      )}
      {shut.length > 0 && (
        <span
          id={whyId}
          data-closed-why
          className="hidden basis-full text-[11px] leading-snug text-muted-foreground group-focus-within:block"
        >
          {shut.map(([, text]) => t('{part}.', { part: text })).join(' ')}
        </span>
      )}
    </span>
  );
};
