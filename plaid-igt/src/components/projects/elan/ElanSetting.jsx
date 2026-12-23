// One tier's setting as the ELAN drawings show it at the end of a
// tier's line: the menu of every setting, the field name where the setting
// has one, who set it, and, from the import's own outcomes, what that
// setting imports and leaves out, with Show one. Every drawing that has the
// tier (the same key, settings.js tierKeys) shows the same one setting.

import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, CircleDashed, User } from 'lucide-react';
import { cn } from '@ui/lib/utils';
import { t } from '@ui/lib/i18n.js';
import { isEnter } from '@ui/lib/chords.js';
import { BECOMES, KIND, NAMED } from '@/import/elan/settings';
import { BY } from '@/import/elan/tableTurn';
import { namedFiles, rowLine } from '@/import/elan/counts';
import { SetByAssistant } from './SetByAssistant.jsx';
import { BECOMES_GROUPS, becomesLabel } from './becomesLabels.js';
import { fromWordsSentence, joinedSentence, notImportedSentence } from './importSentences.js';
import { useHostWords } from './hostWords.js';

/**
 * What a tier's setting does over the whole upload, from its tally
 * (counts.js), only where some values are not imported as they are: not
 * imported, joined, or sentences rebuilt from their words. Then one quiet
 * button, such as "45 not imported", opens in place a line of totals, then
 * one sentence for each reason with its own Show one and, in an upload of
 * several files, a line of the files that have it, then the values joined
 * and the sentences rebuilt from their words, and how many values are
 * blank. Nothing for a tier wholly imported, left out or unassigned, but a
 * tier whose values in the file shown are all blank (`allBlank`) is marked
 * with its count of blanks.
 */
export const SettingLine = ({ setting, c, total, busy, onShow, allBlank = false }) => {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  const words = useHostWords();
  if (!c || !c.annotations || !setting || setting.becomes === BECOMES.OUT) return null;
  const level = KIND[setting.becomes]?.needs;
  const line = rowLine(c, setting);
  const marker = [];
  const lost = line.notImported.reduce((sum, x) => sum + x.n, 0);
  if (lost) marker.push(t(words.marker, { n: lost }));
  if (c.fromWords)
    marker.push(
      t('{n, plural, one {# rebuilt from words} other {# rebuilt from words}}', { n: c.fromWords }),
    );
  if (c.joined) marker.push(t('{n, plural, one {# joined} other {# joined}}', { n: c.joined }));
  const blanks = c.why.empty ?? 0;
  if (allBlank && blanks) marker.push(t('{n} blank', { n: blanks }));
  if (!marker.length) return null;
  const lines = [
    {
      text: lost
        ? t(words.totals, { n: line.imported, m: lost })
        : t(words.allIn, { n: line.imported }),
    },
  ];
  for (const { why, n, files, first } of line.notImported)
    lines.push({
      text: t('{part}.', { part: notImportedSentence(why, n, level) }),
      show: first,
      why,
      files:
        total > 1 && files?.length
          ? t('{n, plural, one {In # file:} other {In # files:}} {files}', {
              n: files.length,
              files: namedFiles(files),
            })
          : null,
    });
  if (blanks)
    lines.push({
      text: t('{part}.', { part: notImportedSentence('empty', blanks, level) }),
      show: c.first.empty,
      why: 'empty',
    });
  if (c.joined)
    lines.push({
      text: t('{part}.', { part: joinedSentence(c.joined, c.joinedInto.size, level) }),
      show: c.firstJoined,
    });
  if (c.fromWords)
    lines.push({
      text: t('{part}.', { part: fromWordsSentence(c.fromWords) }),
      show: c.firstFromWords,
    });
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
        <span className="underline decoration-dotted underline-offset-2">
          {/* The counts are the whole upload's, in every tab that has the tier. */}
          {total > 1 ? t('All files: {counts}', { counts: marker.join(', ') }) : marker.join(', ')}
        </span>
      </button>
      {open && (
        <div id={detailId} data-row-detail className="mt-0.5 flex flex-col gap-1 ps-3.5">
          {lines.map((p, i) => (
            <div key={i} data-why={p.why}>
              <p>
                {p.text}
                {p.show && (
                  <>
                    {' '}
                    <button
                      type="button"
                      aria-label={t('Show one: {what}', { what: p.text })}
                      className="underline decoration-dotted underline-offset-2 hover:text-foreground"
                      onClick={() => onShow(p.show)}
                    >
                      {t('Show one')}
                    </button>
                  </>
                )}
              </p>
              {p.files && <p className="[overflow-wrap:anywhere]">{p.files}</p>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

/**
 * A box's text while it is edited, set (`set(typed)`) only when it loses the
 * focus or on Enter (`done`), and only where it changed: each setting made
 * works the whole import out again, too slow for every key on a large file.
 * A box taken off the screen with text typed, as by the browser's Back,
 * sets it too, so nothing typed is lost.
 */
const useDraft = (value, set) => {
  const [draft, setDraft] = useState(null);
  const pending = useRef(null);
  pending.current = draft != null && draft !== value ? () => set(draft) : null;
  useEffect(() => () => pending.current?.(), []);
  return {
    value: draft ?? value,
    onChange: (e) => setDraft(e.target.value),
    done: () => {
      const commit = pending.current;
      pending.current = null;
      setDraft(null);
      commit?.();
    },
    // Escape: the text typed dropped, the value from before the edit back.
    cancel: () => {
      pending.current = null;
      setDraft(null);
    },
  };
};

/**
 * Why a setting is closed to a tier (settings.js closedChoices): the other
 * tier that has it and the tier on Morphemes both lie under, or the one of
 * the two under no tier on Morphemes.
 */
const closedWhy = ({ other, under, loose }, becomes, labelOf) =>
  under
    ? t('{tier} under {under} is already assigned to {choice}', {
        tier: labelOf(other),
        under: labelOf(under),
        choice: becomesLabel(becomes),
      })
    : t('{tier} is already assigned to {choice}, and {loose} is under no tier on Morphemes', {
        tier: labelOf(other),
        loose: labelOf(loose),
        choice: becomesLabel(becomes),
      });

/**
 * A tier's setting: its menu with every setting, who set it, and the field
 * name box where the setting has one, named by the tier's `label`
 * (tierLabels.js), the box holding `filled`, the field its values fill
 * (becomesLabels.js fieldShown). `onSet(tierKey, {becomes, field})`. `speaker`, the
 * tier line's SpeakerBox, sits after them. A tier set to Sentences some of
 * whose sentences are rebuilt from their words (`keepsLine`) has the box
 * too, for the sentence field the typed lines are kept in, `lineField` its
 * name until one is typed. A name typed is set trimmed when the box loses
 * the focus or on Enter (useDraft), and a box emptied then goes back to the
 * name it has with none typed.
 */
export const SettingControl = ({
  speaker = null,
  keepsLine = false,
  lineField = '',
  tierKey,
  label,
  setting,
  by,
  filled = '',
  fields,
  disabled,
  onSet,
  closed,
  labelOf,
}) => {
  const listId = useId();
  const whyId = useId();
  const open = !setting;
  const lineBox = setting?.becomes === BECOMES.SENTENCES && keepsLine;
  const named = setting && (NAMED.has(setting.becomes) || lineBox);
  const field = filled || (lineBox ? lineField : '');
  const box = useDraft(field, (typed) =>
    onSet(tierKey, { becomes: setting.becomes, field: typed.normalize('NFC').trim() }),
  );
  // The settings another tier of the pattern has (closedChoices), each with
  // its reason. The tier's own setting is never closed to it on screen.
  const shut = [...(closed ?? [])]
    .filter(([b]) => b !== setting?.becomes)
    .map(([b, why]) => [b, closedWhy(why, b, labelOf)]);
  const why = new Map(shut);
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1">
      <select
        data-becomes
        aria-label={t('Destination for {tier}', { tier: label })}
        aria-describedby={shut.length ? whyId : undefined}
        className={cn(
          'peer h-7 min-w-0 max-w-[calc(100%-1.25rem)] flex-1 basis-[8.5rem] rounded-md border bg-background px-1 text-[12.5px] text-foreground',
          open && 'border-dashed border-muted-foreground/60 text-muted-foreground',
        )}
        disabled={disabled}
        value={setting?.becomes ?? ''}
        onChange={(e) => onSet(tierKey, { becomes: e.target.value })}
      >
        {/* First, so ArrowUp on a closed menu never moves off it to a setting. */}
        {open && (
          <option value="" disabled>
            {t('Assign')}
          </option>
        )}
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
            title={field}
            list={listId}
            disabled={disabled}
            value={box.value}
            onChange={box.onChange}
            onBlur={box.done}
            onKeyDown={(e) => {
              if (isEnter(e)) box.done();
              else if (e.key === 'Escape') box.cancel();
            }}
          />
          <datalist id={listId}>
            {fields.map((f) => (
              <option key={f} value={f} />
            ))}
          </datalist>
        </>
      )}
      {speaker}
      {shut.length > 0 && (
        <span
          id={whyId}
          data-closed-why
          className="hidden basis-full text-[11px] leading-snug text-muted-foreground peer-focus:block"
        >
          {shut.map(([, text]) => t('{part}.', { part: text })).join(' ')}
        </span>
      )}
    </span>
  );
};

/**
 * The speaker of one tier as the file names it (`tier`, its id): quiet
 * text, the speaker's name or "Speaker" for none, that opens a small box a
 * person can change (`onSpeaker(id, speaker)`, settings.js speakersOf).
 * `own` is the speaker the box emptied gives: the file's speaker of the
 * tier, whom a name typed renames on every tier (useElanImport setSpeaker),
 * else the tier's own name by the rule for Sentences tiers of no speaker,
 * '' for none. The box shows it while empty. What is typed is set when the box
 * closes, as it loses the focus, or on Enter, which gives the focus back
 * to the button. Escape gives the focus back with the name from before.
 */
export const SpeakerBox = ({ tier, speaker, own = '', disabled, onSpeaker }) => {
  const [open, setOpen] = useState(false);
  const box = useDraft(speaker, (typed) => onSpeaker(tier, typed));
  const back = useRef(false);
  const button = useRef(null);
  useEffect(() => {
    if (!open && back.current) {
      back.current = false;
      button.current?.focus();
    }
  }, [open]);
  const label = t('Speaker of {tier}', { tier });
  if (!open)
    return (
      <button
        ref={button}
        type="button"
        data-speaker-open
        disabled={disabled}
        aria-label={speaker ? t('Speaker of {tier}: {speaker}', { tier, speaker }) : label}
        title={label}
        className="inline-flex h-6 min-w-0 max-w-[8rem] items-center gap-0.5 rounded-sm px-0.5 text-[11px] text-muted-foreground hover:text-foreground"
        onClick={() => setOpen(true)}
      >
        <User className="h-3 w-3 shrink-0" aria-hidden />
        <span className={cn('truncate', !speaker && 'opacity-70')}>{speaker || t('Speaker')}</span>
      </button>
    );
  return (
    <span className="relative flex min-w-0 flex-1 basis-[5.5rem] items-center">
      <User
        className="pointer-events-none absolute start-1.5 h-3 w-3 text-muted-foreground"
        aria-hidden
      />
      <input
        data-speaker
        aria-label={label}
        placeholder={own || t('Speaker')}
        title={label}
        autoFocus
        className="h-7 w-full min-w-0 rounded-md border bg-background ps-5 pe-1.5 text-[12.5px] text-foreground placeholder:text-muted-foreground/70"
        disabled={disabled}
        value={box.value}
        onBlur={() => {
          box.done();
          setOpen(false);
        }}
        onKeyDown={(e) => {
          if (isEnter(e) || e.key === 'Escape') {
            // No press of the key reaches the button the focus goes back to.
            e.preventDefault();
            if (e.key === 'Escape') box.cancel();
            back.current = true;
            e.currentTarget.blur();
          }
        }}
        onChange={box.onChange}
      />
    </span>
  );
};
