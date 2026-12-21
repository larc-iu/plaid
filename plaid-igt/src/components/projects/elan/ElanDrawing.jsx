// One structure of tiers as ELAN draws it: its file count where there is
// one structure (a tab says it where there are more), a picker over its files, the sentence stepper, and the stretch of one sentence of
// the file shown, a tier a line in the file's tree, each annotation marked
// from its own outcome (import/elan/outcomes.js). A value not imported is
// gray, why in a tooltip shown at once on hover, under the value's first 80
// characters (shortValue): a blank one says so, and one not inside any unit
// because the unit it is linked under in ELAN is blank names that blank unit
// (blankOver, the links outcomes.js follows). At the end of each tier's
// line, the setting of the tier (ElanSetting.jsx), by its key (settings.js
// tierKeys), the one setting every drawing that has the tier shows, on each
// line of the key. Tiers the presets left out and nobody set fold into one
// line at the bottom, which opens them in place.

import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@ui/components/ui/tooltip';
import { cn } from '@ui/lib/utils';
import { t } from '@ui/lib/i18n.js';
import {
  BECOMES,
  KIND,
  baseOf,
  carriesSpeaker,
  speakersOf,
  tierKey,
  tierKeys,
  tierName,
} from '@/import/elan/settings';
import { LOST } from '@/import/elan/outcomes';
import { byCodePoint } from '@/view/order';
import { fieldsFor } from './becomesLabels.js';
import { SettingControl, SettingLine, SpeakerBox } from './ElanSetting.jsx';
import { shortValue, valueTip } from './importSentences.js';
import { useHostWords } from './hostWords.js';
import { startsRightToLeft, timeLayout } from './timeLayout.js';

// Whether a tier, by its key, has a value with text in `files`.
const hasText = (files, key) =>
  files.some((f) =>
    f.tiers.some(
      (x) => tierKey(f, x) === key && x.annotations.some((a) => String(a.value ?? '').trim()),
    ),
  );

// The level of the units each setting makes.
const UNIT_LEVEL = Object.freeze({
  [BECOMES.SENTENCES]: 'sentence',
  [BECOMES.WORDS]: 'word',
  [BECOMES.MORPHEMES]: 'morpheme',
});

/**
 * The blank unit the annotation `id`, not inside any unit of `level`, is
 * linked under in ELAN, `{level, tier}`: climbing its links, the first
 * annotation of a tier set to a unit, where it is of `level` and blank.
 * Where that one is itself not inside any unit, the same from it, one level
 * up. Null where the links meet no unit of `level` (a value placed by its
 * times) or one imported. The rule outcomes.js decides by, read again for the
 * tip: nothing decided here.
 */
const blankOver = (file, annotations, settings, outcomes, id, level) => {
  let a = annotations.byId.get(id);
  for (let depth = 0; a?.ref && depth < 50; depth += 1) {
    a = annotations.byId.get(a.ref);
    const tier = a && annotations.tierOf.get(a.id);
    if (!tier) return null;
    const setting = settings.get(tierKey(file, tier));
    const unit = UNIT_LEVEL[setting?.becomes];
    if (!unit) continue;
    if (unit !== level) return null;
    const why = outcomes.get(a.id)?.why;
    if (why === 'empty') return { level, tier: tier.id };
    if (why !== 'noUnit') return null;
    level = KIND[setting.becomes].needs;
  }
  return null;
};

/**
 * The line of each box of one tier, `Map<id, line>`, and how many lines: a
 * box goes on the first line where it overlaps no box, so two boxes of one
 * tier that overlap, such as two subtitle cues, are both seen. `place` gives
 * a box's `[from, to]`.
 */
const linesOf = (list, place) => {
  const ends = [];
  const line = new Map();
  for (const a of [...list].sort((x, y) => place(x)[0] - place(y)[0])) {
    const [from, to] = place(a);
    let k = ends.findIndex((end) => end <= from);
    if (k < 0) k = ends.push(to) - 1;
    else ends[k] = to;
    line.set(a.id, k);
  }
  return { line, count: Math.max(1, ends.length) };
};

const pad = (n, w = 2) => String(Math.floor(n)).padStart(w, '0');

/** A time as ELAN writes it: 00:00:02.140. */
const clock = (ms) => {
  const s = ms / 1000;
  return `${pad(s / 3600)}:${pad((s % 3600) / 60)}:${pad(s % 60)}.${pad(ms % 1000, 3)}`;
};

// The boxes' em in px, and their text's width in the type `font`, an
// estimate where the page cannot measure (a test's page).
const BOX_EM_PX = 12.5;
const measurer = (font) => {
  const ctx =
    font && typeof navigator !== 'undefined' && !/jsdom/i.test(navigator.userAgent)
      ? document.createElement('canvas').getContext('2d')
      : null;
  if (!ctx) return (text) => [...text].length * 0.6 * BOX_EM_PX;
  ctx.font = font;
  return (text) => ctx.measureText(text).width;
};

const GRID = 'grid grid-cols-[var(--names)_minmax(var(--track),1fr)_17rem]';
// The columns of names and settings stay in view over the scrolled track,
// on the drawing's own ground, so nothing drawn shows through them.
const STUCK = 'sticky z-10 bg-[#f7f7f7]';

// The file's tiers in tree order, each with its depth. A tier `hidden`
// leaves its line out, the tiers under it taking its depth.
const treeOf = (file, hidden = () => false) => {
  const ids = new Set(file.tiers.map((x) => x.id));
  const kids = new Map();
  for (const x of file.tiers) {
    const p = x.parentRef && ids.has(x.parentRef) ? x.parentRef : '';
    kids.set(p, [...(kids.get(p) ?? []), x]);
  }
  const out = [];
  const seen = new Set();
  const walk = (p, depth) => {
    for (const x of kids.get(p) ?? []) {
      if (seen.has(x)) continue;
      seen.add(x);
      if (hidden(x)) {
        out.push({ tier: x, hidden: true });
        walk(x.id, depth);
        continue;
      }
      out.push({ tier: x, depth });
      walk(x.id, depth + 1);
    }
  };
  walk('', 0);
  return out.filter((r) => !r.hidden);
};

/**
 * @param count  the number of structures in the upload
 * @param files  the structure's files, as read
 * @param file  the file shown
 * @param sentences  its sentences (stretch.js sentencesOf), `index` the one shown
 * @param stretch  that sentence's stretch (stretchOf), an annotation marked
 *   where Show one points at it
 * @param outcomes  the file's outcomes by annotation id
 * @param settings  the settings in effect, by tier key
 * @param chosen  the settings someone set, by tier key: a tier the presets
 *   left out and nobody set folds
 * @param by  who set each tier (BY)
 * @param counts  countsOf(outcomes).byKey over the whole upload, or null
 * @param total  how many files the upload has
 * @param options  the project's `fields` by scope and `entryFields`
 * @param busy  whether the counts are behind the settings
 * @param labels  each tier's label, by key (tierLabels.js)
 * @param closed  the settings closed to each tier, by key (closedChoices)
 * @param onSpeaker  `(key, id, speaker)`, a person's speaker for the tier
 *   `id` of the tier `key` (useElanImport setSpeaker)
 * @param missing  a line under the header saying the value Show one points
 *   at is in no sentence drawn, or null
 */
export const ElanDrawing = ({
  count = 1,
  files,
  file,
  sentences,
  index,
  stretch,
  outcomes,
  settings,
  chosen,
  by,
  counts,
  total,
  options,
  disabled,
  busy = false,
  labels,
  closed,
  onSet,
  onSpeaker,
  onShow,
  onFile,
  onIndex,
  missing = null,
}) => {
  const [unfolded, setUnfolded] = useState(false);
  const words = useHostWords();
  const foldedKey = (key) => !chosen.has(key) && settings.get(key)?.becomes === BECOMES.OUT;
  const [font, setFont] = useState(null);
  const probe = useRef(null);
  useEffect(() => {
    if (probe.current) setFont(getComputedStyle(probe.current).font);
  }, []);
  const layout = useMemo(
    () => (stretch ? timeLayout(stretch, measurer(font), BOX_EM_PX) : null),
    [stretch, font],
  );
  const folded = file ? [...new Set(tierKeys(file).values())].filter(foldedKey) : [];
  const foldKey = folded.join('\u0000');
  const rows = useMemo(
    () => (file ? treeOf(file, (x) => !unfolded && foldedKey(tierKey(file, x))) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [file, unfolded, foldKey],
  );
  const reasons = [
    folded.some((key) => !hasText(files, key)) ? t('empty') : null,
    folded.some((key) => hasText(files, key)) ? t('parent tier left out') : null,
  ].filter(Boolean);
  // The tier keys every value of which, in the file shown, is blank.
  const allBlank = useMemo(() => {
    const blank = new Map();
    for (const o of outcomes.values())
      blank.set(o.key, (blank.get(o.key) ?? true) && o.why === 'empty');
    return new Set([...blank].filter(([, all]) => all).map(([key]) => key));
  }, [outcomes]);
  // Each annotation of the file shown by its id, and its tier.
  const annotations = useMemo(() => {
    const byId = new Map();
    const tierOf = new Map();
    for (const x of file?.tiers ?? [])
      for (const a of x.annotations) {
        byId.set(a.id, a);
        tierOf.set(a.id, x);
      }
    return { byId, tierOf };
  }, [file]);
  // The first line of each tier key holds its setting.
  const first = new Set();
  const names = useMemo(() => [...files.map((f) => f.fileName)].sort(byCodePoint), [files]);
  const rtl = startsRightToLeft(sentences?.[index]?.value);
  // Each tier's speaker in the file shown (speakersOf), and the box for it
  // where its setting gives a speaker a meaning: as typed where a person
  // set one, so a space typed stays.
  const speakers = useMemo(() => (file ? speakersOf(file, settings) : new Map()), [file, settings]);
  const speakerBox = (tier, s) => {
    if (!carriesSpeaker(s) || !onSpeaker) return null;
    const id = String(tier.id ?? '').normalize('NFC');
    const typed = s.speakers && Object.hasOwn(s.speakers, id) ? s.speakers[id] : null;
    return (
      <SpeakerBox
        tier={tier.id}
        speaker={typed ?? speakers.get(tier) ?? ''}
        disabled={disabled}
        onSpeaker={(_, v) => onSpeaker(tierKey(file, tier), tier.id, v)}
      />
    );
  };
  const scroller = useRef(null);
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollLeft = rtl ? el.scrollWidth : 0;
  }, [stretch, rtl]);
  const namesCh = Math.min(
    24,
    Math.max(8, ...rows.map((r) => [...r.tier.id].length * 1.2 + r.depth * 1.6 + 2.5)),
  );
  return (
    <TooltipProvider delayDuration={0} skipDelayDuration={0} disableHoverableContent>
      <div className="overflow-hidden rounded-md border border-[#c9c9c9] bg-[#f7f7f7] text-[12.5px] leading-snug">
        <div className="flex flex-wrap items-center gap-2 border-b border-[#c9c9c9] bg-[#e9e9e9] px-2 py-1 text-[#555]">
          {/* With tabs, the tab names the structure and its files. */}
          {count === 1 && (
            <span className="tabular-nums">
              {t('{n, plural, one {# file} other {# files}}', { n: files.length })}
            </span>
          )}
          <select
            aria-label={t('File')}
            className="h-7 min-w-0 max-w-full rounded-md border bg-background px-1 text-[12.5px] text-foreground"
            value={file?.fileName ?? ''}
            onChange={(e) => onFile(e.target.value)}
          >
            {names.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          <span className="ms-auto flex items-center gap-1.5">
            {stretch?.begin != null && (
              <span className="tabular-nums">
                {t('{begin} to {end}', { begin: clock(stretch.begin), end: clock(stretch.end) })}
              </span>
            )}
            {sentences.length > 0 && (
              <span className="tabular-nums">
                {t('Sentence {i} of {n}', { i: index + 1, n: sentences.length })}
              </span>
            )}
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="h-6 w-6"
              aria-label={t('Show previous sentence')}
              disabled={index <= 0}
              onClick={() => onIndex(index - 1)}
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </Button>
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="h-6 w-6"
              aria-label={t('Show next sentence')}
              disabled={index >= sentences.length - 1}
              onClick={() => onIndex(index + 1)}
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          </span>
        </div>
        {missing && (
          <p className="border-b border-[#c9c9c9] px-2 py-1 text-[#555]" data-missing>
            {missing}
          </p>
        )}
        <div
          ref={scroller}
          className="overflow-x-auto"
          style={{
            '--track': `${Math.max(80, Math.ceil(layout?.width ?? 0))}px`,
            '--names': `${namesCh}ch`,
          }}
        >
          <div className="w-max min-w-full">
            <span
              ref={probe}
              aria-hidden
              className="invisible absolute font-text text-[12.5px] leading-[14px]"
            />
            {rows.map(({ tier, depth }) => {
              const list = stretch?.tiers[tier.id] ?? [];
              const place = (a) => layout?.at.get(a.id) ?? [a.from, a.to];
              const lines = linesOf(list, place);
              const key = tierKey(file, tier);
              const s = settings.get(key) ?? null;
              const holds = !first.has(key);
              first.add(key);
              return (
                <div
                  key={tier.id}
                  data-drawn-tier={tier.id}
                  data-row-key={holds ? key : undefined}
                  data-row-name={holds ? tierName(tier).name : undefined}
                  data-unchosen={(holds && !s) || undefined}
                  className={cn(GRID, 'min-h-[1.6rem] border-b border-[#e2e2e2] last:border-b-0')}
                >
                  <div
                    className={cn(
                      STUCK,
                      'start-0 flex min-w-0 items-start border-e border-[#d6d6d6] py-1 pe-1.5',
                    )}
                    style={{ paddingInlineStart: `calc(6px + ${depth * 1.6}ch)` }}
                  >
                    <span className="min-w-0 truncate font-semibold text-[#b0271f]" title={tier.id}>
                      {tier.id}
                    </span>
                  </div>
                  <div
                    className="relative min-w-0 overflow-hidden"
                    dir={rtl ? 'rtl' : undefined}
                    style={
                      lines.count > 1 ? { height: `${lines.count * 1.25 + 0.35}rem` } : undefined
                    }
                  >
                    {list.map((a) => {
                      const [from, to] = place(a);
                      const o = outcomes.get(a.id);
                      const gray = !!o && !o.to && o.why !== 'sameAsWord';
                      const level = KIND[s?.becomes]?.needs;
                      const box = (
                        <span
                          key={a.id}
                          title={gray ? undefined : shortValue(a.value)}
                          data-annotation
                          data-why={gray ? o.why : undefined}
                          data-marked={a.marked || undefined}
                          className={cn(
                            'absolute top-1 h-4 truncate border-x border-b px-0.5 font-text text-[12.5px] leading-[14px]',
                            a.value ? 'border-[#333]' : 'border-[#bbb]',
                            gray && 'opacity-45',
                            gray && LOST.has(o.why) && 'border-dashed',
                            a.marked &&
                              'bg-muted opacity-100 outline-dashed outline-2 outline-offset-1 outline-foreground',
                          )}
                          style={{
                            [rtl ? 'right' : 'left']: `calc(${from * 100}% + 1px)`,
                            width: `calc(${(to - from) * 100}% - 2px)`,
                            ...(lines.line.get(a.id)
                              ? { top: `${lines.line.get(a.id) * 1.25 + 0.25}rem` }
                              : {}),
                          }}
                          dir="auto"
                        >
                          {a.value}
                        </span>
                      );
                      if (!gray) return box;
                      // Why, by the level the tier's setting needs.
                      const blank =
                        o.why === 'noUnit'
                          ? blankOver(file, annotations, settings, outcomes, a.id, level)
                          : null;
                      return (
                        <Tooltip key={a.id}>
                          <TooltipTrigger asChild>{box}</TooltipTrigger>
                          <TooltipContent align="start" className="max-w-xs" data-value-tip>
                            {String(a.value ?? '').trim() && (
                              <span className="block font-text" dir="auto">
                                {shortValue(a.value)}
                              </span>
                            )}
                            <span className="block">{valueTip(o.why, level, blank, words)}</span>
                          </TooltipContent>
                        </Tooltip>
                      );
                    })}
                  </div>
                  <div
                    className={cn(
                      STUCK,
                      'end-0 flex min-w-0 flex-col gap-0.5 border-s border-[#d6d6d6] px-1.5 py-0.5',
                    )}
                  >
                    {holds ? (
                      <>
                        <SettingControl
                          tierKey={key}
                          label={labels.get(key) ?? key}
                          setting={s}
                          by={by.get(key)}
                          fields={fieldsFor(s, options)}
                          disabled={disabled}
                          onSet={onSet}
                          closed={closed?.get(key)}
                          labelOf={(k) => labels.get(k) ?? k}
                          speaker={speakerBox(tier, s)}
                          keepsLine={!!counts?.get(key)?.fromWords}
                          lineField={baseOf(tierName(tier).name)}
                        />
                        <SettingLine
                          setting={s}
                          c={counts?.get(key) ?? null}
                          allBlank={allBlank.has(key)}
                          total={total}
                          busy={busy}
                          onShow={onShow}
                        />
                      </>
                    ) : (
                      // A second tier of the key, another speaker's: the same
                      // one setting as the line above's, its speaker its own.
                      <SettingControl
                        tierKey={key}
                        label={labels.get(key) ?? key}
                        setting={s}
                        by={by.get(key)}
                        fields={fieldsFor(s, options)}
                        disabled={disabled}
                        onSet={onSet}
                        closed={closed?.get(key)}
                        labelOf={(k) => labels.get(k) ?? k}
                        speaker={speakerBox(tier, s)}
                        keepsLine={!!counts?.get(key)?.fromWords}
                        lineField={baseOf(tierName(tier).name)}
                      />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
        {folded.length > 0 && (
          <button
            type="button"
            aria-expanded={unfolded}
            className="flex w-full items-center gap-1.5 border-t border-[#d6d6d6] px-2 py-1.5 text-start text-[#555] hover:underline"
            onClick={() => setUnfolded((o) => !o)}
          >
            {unfolded ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            <span>
              {t('{n, plural, one {# tier left out} other {# tiers left out}}', {
                n: folded.length,
              })}
              {reasons.length > 0 && (
                <span className="text-muted-foreground"> · {reasons.join(', ')}</span>
              )}
            </span>
          </button>
        )}
      </div>
    </TooltipProvider>
  );
};
