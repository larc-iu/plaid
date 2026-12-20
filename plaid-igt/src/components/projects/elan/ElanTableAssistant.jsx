// The assistant's part of the ELAN import on screen: the choice of assistant
// on the Files step, the quiet mark of a row it set, and the chat under the
// preview (useTableAssistant.js). The chat is a chat box and nothing else:
// its settings are in the table.

import { useEffect, useRef, useState } from 'react';
import { ChevronRight, Loader2, Square } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { Input } from '@ui/components/ui/input';
import { AssistantMark } from '@ui/components/assistant/PlaidMarks.jsx';
import { DisclosureButton } from '@ui/components/assistant/AssistantDisclosure.jsx';
import { cn } from '@ui/lib/utils';
import { listOf, t } from '@ui/lib/i18n.js';
import { isEnter } from '@ui/lib/chords.js';
import { NAMED } from '@/import/elan/table';
import { REPLY_CHARS } from '@/import/elan/tableTurn';
import { NO_ASSISTANT } from './useTableAssistant.js';
import { becomesLabel } from './becomesLabels.js';
import { stateText, WHY } from './runStates.js';

/** The choice of assistant, with None, and what its operator says of it. */
export const AssistantChoice = ({ helper, disabled }) =>
  helper.assistants.length > 0 && (
    <span className="flex items-center gap-1">
      <label className="flex items-center gap-2 text-sm text-muted-foreground">
        <AssistantMark className="h-4 w-4" />
        {t('Assistant')}
        <select
          className="h-8 rounded-md border bg-background px-2 text-sm text-foreground"
          value={helper.service?.serviceId ?? NO_ASSISTANT}
          disabled={disabled}
          onChange={(e) => helper.choose(e.target.value)}
        >
          {helper.assistants.map((s) => (
            <option key={s.serviceId} value={s.serviceId}>
              {s.serviceName}
            </option>
          ))}
          <option value={NO_ASSISTANT}>{t('None')}</option>
        </select>
      </label>
      <DisclosureButton text={helper.service?.extras?.disclosure?.trim() || null} />
    </span>
  );

/** The quiet mark of a row the assistant set, there until a person changes it. */
export const SetByAssistant = () => (
  <span
    role="img"
    aria-label={t('Set by assistant')}
    title={t('Set by assistant')}
    className="inline-flex shrink-0 self-center opacity-60"
  >
    <AssistantMark className="h-3.5 w-3.5" />
  </span>
);

// A tier given a setting that is no choice at all, such as the removed
// "times only" (RP30 M3).
const noChoiceLine = (y) =>
  t('{tier}: the choice “{gave}” does not exist, not set', { tier: y.tier, gave: y.gave });

// One setting, for the detail under a pattern's line: "ft → On every
// sentence (Translation)", and what the row was where it was chosen:
// "WORD: Words → On every sentence".
const settingLine = (x) => {
  const named = NAMED.has(x.becomes) && x.name;
  if (x.from != null && x.from !== x.becomes) {
    const values = { tier: x.tier, from: becomesLabel(x.from), becomes: becomesLabel(x.becomes) };
    return named
      ? t('{tier}: {from} → {becomes} ({name})', { ...values, name: x.name })
      : t('{tier}: {from} → {becomes}', values);
  }
  return named
    ? t('{tier} → {becomes} ({name})', {
        tier: x.tier,
        becomes: becomesLabel(x.becomes),
        name: x.name,
      })
    : t('{tier} → {becomes}', { tier: x.tier, becomes: becomesLabel(x.becomes) });
};

// Several patterns by number: "Patterns 2 and 5".
const structuresText = (nums) =>
  t('{n, plural, one {Pattern {list}} other {Patterns {list}}}', {
    n: nums.length,
    list: listOf(nums.map(String)),
  });

/**
 * One run's message, one line a pattern: "Pattern 2: 5 tiers set, 2 to
 * choose", its settings under a triangle, one a line, from the settings
 * applied and never from the assistant's words. Patterns of the same line
 * and the same settings share it. The assistant's sentence shows only where
 * it asks something, answers the person's reply, or is all it gave. Then a
 * line for each reason of no answer, with Retry on the last message alone.
 */
const RunMessage = ({ turns, replied, open = [], at, helper, last }) => {
  // The table as the run left it (R7-L1): an entry says what its reply did
  // then, never redrawn against the table now.
  const then = at ?? helper;
  if (replied)
    return <ReplyMessage turns={turns} open={open} then={then} helper={helper} last={last} />;
  const numbered = turns
    .map((x) => ({ ...x, n: then.structureOf(x.files) }))
    .filter((x) => x.n != null);
  const answered = numbered.filter((x) => !x.failed);
  const failed = numbered.filter((x) => x.failed);
  const reasons = [...new Set(failed.map((x) => (WHY[x.why] ? x.why : null)))];
  const choose = new Map(open.map((o) => [o.n, o.rows]));
  // Every setting of the run in each pattern that has its row.
  const setIn = new Map();
  for (const x of answered) {
    for (const y of x.set) {
      const nums = then.structuresOf(y.key);
      for (const n of nums.length ? nums : [x.n]) {
        const list = setIn.get(n) ?? [];
        if (!list.some((z) => z.key === y.key)) list.push(y);
        setIn.set(n, list);
      }
    }
  }
  // Of a pattern, only rows it has (RP30 M2): a row that moved with a
  // setting in another pattern's files is not its news.
  const here = (x) => (y) => {
    const nums = then.structuresOf(y.key);
    return !nums.length || nums.includes(x.n);
  };
  const lines = [];
  for (const x of answered) {
    const set = setIn.get(x.n) ?? [];
    // A tier set is never also said not set (RP30 M2).
    const isSet = new Set(set.map((y) => y.tier));
    const dropped = x.dropped.filter((tier) => !isSet.has(tier));
    const noChoice = (x.noChoice ?? []).filter((y) => !isSet.has(y.tier));
    const notSet = dropped.length + noChoice.length;
    const parts = [
      set.length ? t('{n, plural, one {# tier set} other {# tiers set}}', { n: set.length }) : null,
      choose.get(x.n) ? t('{n} to choose', { n: choose.get(x.n) }) : null,
      notSet ? t('{n} could not be set', { n: notSet }) : null,
      x.kept?.length
        ? t('{n, plural, one {# kept as you set it} other {# kept as you set them}}', {
            n: x.kept.length,
          })
        : null,
    ].filter(Boolean);
    const text = parts.length ? parts.join(', ') : t('no change');
    const detail = [
      ...set.map(settingLine),
      ...(x.followed ?? []).filter(here(x)).map(settingLine),
      ...dropped.map((tier) => t('{tier}: could not be set', { tier })),
      ...noChoice.map(noChoiceLine),
      ...(x.kept ?? []).map((tier) => t('{tier}: kept as you set it', { tier })),
      ...(x.held ?? []).map((y) =>
        t('{tier}: not changed, as you set {rows}', { tier: y.tier, rows: listOf(y.because) }),
      ),
      ...(x.textFromWords ?? []).map((y) => t('{tier}: text from the words', { tier: y.tier })),
      ...(x.unknown
        ? [
            t('{n, plural, one {# setting named no tier} other {# settings named no tier}}', {
              n: x.unknown,
            }),
          ]
        : []),
    ];
    const say = x.say && (x.asks || x.said || replied) ? x.say : null;
    const key = JSON.stringify([text, detail]);
    const at = !say && lines.find((l) => l.key === key && !l.say);
    if (at) at.nums.push(x.n);
    else lines.push({ key, nums: [x.n], text, detail, say, id: x.id });
  }
  return (
    <div className="flex max-w-[92%] flex-col gap-1.5 rounded-xl border border-primary/20 bg-primary/5 px-3 py-2 text-sm">
      {lines.map((l) => {
        const head = t('{structures}: {outcome}.', {
          structures: structuresText(l.nums),
          outcome: l.text,
        });
        return (
          <div key={l.id}>
            {l.detail.length ? (
              // A reply's changes open, the first read's folded.
              <details className="group" open={replied}>
                <summary className="cursor-pointer list-none">
                  <ChevronRight
                    className="me-1 inline h-3.5 w-3.5 align-[-2px] group-open:rotate-90"
                    aria-hidden
                  />
                  {head}
                </summary>
                <ul className="ms-5 text-muted-foreground">
                  {l.detail.map((d) => (
                    <li key={d}>{d}</li>
                  ))}
                </ul>
              </details>
            ) : (
              <p>{head}</p>
            )}
            {/* i18n-ignore: the model's words, whole, as they came */}
            {l.say && (
              <p className="whitespace-pre-line text-muted-foreground" dir="auto">
                {l.say}
              </p>
            )}
          </div>
        );
      })}
      {reasons.map((why) => {
        const nums = failed.filter((x) => (WHY[x.why] ? x.why : null) === why).map((x) => x.n);
        return (
          <p key={why ?? ''}>
            {why
              ? t('No answer ({why}): {structures}', {
                  why: WHY[why](),
                  structures: structuresText(nums),
                })
              : t('No answer: {structures}', { structures: structuresText(nums) })}
          </p>
        );
      })}
      {failed.length > 0 && last && (
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={helper.working}
            onClick={() =>
              helper.retry(
                failed.map((x) => x.id),
                replied,
              )
            }
          >
            {t('Retry')}
          </Button>
        </div>
      )}
    </div>
  );
};

// The lines for each reason of no answer, and Retry on the last message.
const NoAnswer = ({ failed, replied, helper, last }) => {
  const reasons = [...new Set(failed.map((x) => (WHY[x.why] ? x.why : null)))];
  return (
    <>
      {reasons.map((why) => {
        const nums = failed.filter((x) => (WHY[x.why] ? x.why : null) === why).map((x) => x.n);
        return (
          <p key={why ?? ''}>
            {why
              ? t('No answer ({why}): {structures}', {
                  why: WHY[why](),
                  structures: structuresText(nums),
                })
              : t('No answer: {structures}', { structures: structuresText(nums) })}
          </p>
        );
      })}
      {failed.length > 0 && last && (
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={helper.working}
            onClick={() =>
              helper.retry(
                failed.map((x) => x.id),
                replied,
              )
            }
          >
            {t('Retry')}
          </Button>
        </div>
      )}
    </>
  );
};

/**
 * A reply's one message (the owner's rule I): a total, "Changed 12 tiers in
 * 4 patterns, 3 kept as you set them", then, folded, one line for each
 * pattern a change is in, each change once, and what was kept or could not
 * be set, each once. Only what the table held when the reply was applied
 * (`then`), never redrawn. The assistant's words
 * once each, after the total.
 */
const ReplyMessage = ({ turns, open, then, helper, last }) => {
  const numbered = turns
    .map((x) => ({ ...x, n: then.structureOf(x.files) }))
    .filter((x) => x.n != null);
  const answered = numbered.filter((x) => !x.failed);
  const failed = numbered.filter((x) => x.failed);
  // Each change once, where the row held it when the reply was applied.
  const changes = new Map();
  for (const x of answered) {
    for (const y of [...x.set, ...(x.followed ?? [])]) {
      if (changes.has(y.key)) continue;
      const now = then.rowOf(y.key);
      if (!now || now.becomes !== y.becomes) continue;
      // name-ok: the field name the answer gave, against the same row's field name now
      if (NAMED.has(y.becomes) && y.name && now.name !== y.name) continue;
      changes.set(y.key, {
        ...y,
        nums: then.structuresOf(y.key).length ? then.structuresOf(y.key) : [x.n],
      });
    }
  }
  // One line for the patterns that share the same changes.
  const byNums = new Map();
  for (const y of changes.values()) {
    const k = y.nums.join(',');
    if (!byNums.has(k)) byNums.set(k, { nums: y.nums, list: [] });
    byNums.get(k).list.push(settingLine({ ...y, from: null }));
  }
  const once = (lists) => [...new Set(lists.flat())];
  const kept = once(answered.map((x) => x.kept ?? []));
  const changed = new Set([...changes.values()].map((y) => y.tier));
  const dropped = once(answered.map((x) => x.dropped)).filter(
    (tier) => !kept.includes(tier) && !changed.has(tier),
  );
  const noChoice = answered
    .flatMap((x) => x.noChoice ?? [])
    .filter((y) => !kept.includes(y.tier) && !changed.has(y.tier))
    .filter((y, i, all) => all.findIndex((z) => z.tier === y.tier) === i);
  const held = once(
    answered.map((x) =>
      (x.held ?? []).map((y) =>
        t('{tier}: not changed, as you set {rows}', { tier: y.tier, rows: listOf(y.because) }),
      ),
    ),
  );
  const fromWords = once(
    answered.map((x) =>
      (x.textFromWords ?? []).map((y) => t('{tier}: text from the words', { tier: y.tier })),
    ),
  );
  const unknown = answered.reduce((n, x) => n + (x.unknown ?? 0), 0);
  const patterns = new Set([...changes.values()].flatMap((y) => y.nums));
  const toChoose = open.reduce((n, o) => n + o.rows, 0);
  const total = [
    changes.size
      ? t(
          'Changed {n, plural, one {# tier} other {# tiers}} in {p, plural, one {# pattern} other {# patterns}}',
          { n: changes.size, p: patterns.size },
        )
      : t('No change'),
    kept.length
      ? t('{n, plural, one {# kept as you set it} other {# kept as you set them}}', {
          n: kept.length,
        })
      : null,
    dropped.length + noChoice.length
      ? t('{n} could not be set', { n: dropped.length + noChoice.length })
      : null,
    toChoose ? t('{n} to choose', { n: toChoose }) : null,
  ]
    .filter(Boolean)
    .join(', ');
  const detail = [
    ...[...byNums.values()]
      .sort((a, b) => a.nums[0] - b.nums[0])
      .map((g) =>
        t('{structures}: {changes}', {
          structures: structuresText(g.nums),
          changes: listOf(g.list),
        }),
      ),
    ...fromWords,
    ...kept.map((tier) => t('{tier}: kept as you set it', { tier })),
    ...held,
    ...dropped.map((tier) => t('{tier}: could not be set', { tier })),
    ...noChoice.map(noChoiceLine),
    ...(unknown
      ? [
          t('{n, plural, one {# setting named no tier} other {# settings named no tier}}', {
            n: unknown,
          }),
        ]
      : []),
  ];
  const says = once(answered.map((x) => (x.say ? [x.say] : [])));
  return (
    <div className="flex max-w-[92%] flex-col gap-1.5 rounded-xl border border-primary/20 bg-primary/5 px-3 py-2 text-sm">
      {answered.length > 0 &&
        (detail.length ? (
          <details className="group">
            <summary className="cursor-pointer list-none">
              <ChevronRight
                className="me-1 inline h-3.5 w-3.5 align-[-2px] group-open:rotate-90"
                aria-hidden
              />
              {t('{total}.', { total })}
            </summary>
            <ul className="ms-5 text-muted-foreground">
              {detail.map((d) => (
                <li key={d}>{d}</li>
              ))}
            </ul>
          </details>
        ) : (
          <p>{t('{total}.', { total })}</p>
        ))}
      {/* i18n-ignore: the model's words, whole, as they came */}
      {says.map((say) => (
        <p key={say} className="whitespace-pre-line text-muted-foreground" dir="auto">
          {say}
        </p>
      ))}
      <NoAnswer failed={failed} replied helper={helper} last={last} />
    </div>
  );
};

const active = (line) => line.began != null && line.ended == null;

// The time now, again each second while `on`: the one thing on the waiting
// view that moves by the clock.
const useNow = (on) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [on]);
  return now;
};

const secondsText = (line, now) =>
  t('{n} s', { n: Math.max(0, Math.floor((now - line.began) / 1000)) });

/**
 * For a screen reader, the latest change of a structure's state, never a
 * count: thinking and writing are said once each, not as they grow.
 */
const StateChange = ({ helper }) => {
  const c = helper.change;
  const line = c && helper.lines.find((l) => l.id === c.id);
  return (
    <p role="status" className="sr-only">
      {line
        ? t('Pattern {i}: {state}', {
            i: c.n,
            state: stateText({ ...line, phase: c.phase }, { counts: false }),
          })
        : ''}
    </p>
  );
};

/**
 * The first read's list: a line for each structure in tab order, its files,
 * its state and, while it is read, the seconds since it began.
 */
export const ReadingList = ({ helper }) => {
  const now = useNow(helper.lines.some(active));
  return (
    <>
      <ol className="flex flex-col gap-1 text-sm" aria-label={t('Patterns')}>
        {helper.lines.map((l) => (
          <li
            key={l.id}
            data-structure={l.n}
            data-phase={l.phase}
            className="grid grid-cols-[6.5rem_5rem_minmax(0,1fr)_3rem] items-baseline gap-x-3"
          >
            <span className={cn('font-medium', !active(l) && 'text-muted-foreground')}>
              {t('Pattern {i}', { i: l.n })}
            </span>
            <span className="tabular-nums text-muted-foreground">
              {t('{n, plural, one {# file} other {# files}}', { n: l.files.length })}
            </span>
            <span
              className={cn(
                'tabular-nums',
                active(l) ? 'text-foreground' : 'text-muted-foreground',
              )}
            >
              {stateText(l)}
            </span>
            <span className="text-end tabular-nums text-muted-foreground">
              {active(l) ? secondsText(l, now) : ''}
            </span>
          </li>
        ))}
      </ol>
      <StateChange helper={helper} />
    </>
  );
};

/** The working line: the structure read, of how many, its state, and Stop. */
const ReadingLine = ({ helper }) => {
  const line = helper.lines.find((l) => l.id === helper.reading?.id) ?? null;
  const now = useNow(!!line && active(line));
  return (
    <span className="flex items-center gap-2" aria-busy="true">
      <Loader2 aria-hidden className="h-4 w-4 animate-spin text-muted-foreground" />
      <span className="text-sm tabular-nums text-muted-foreground" data-reading-line>
        {helper.reading
          ? t('Reading Pattern {i} of {n}: {state}', {
              i: helper.reading.index + 1,
              n: helper.reading.total,
              state: line ? stateText(line) : t('waiting'),
            })
          : t('Waiting for the assistant')}
        {line && active(line) && ` · ${secondsText(line, now)}`}
      </span>
      <StateChange helper={helper} />
      <Button type="button" variant="outline" size="sm" data-assistant-stop onClick={helper.stop}>
        <Square className="h-3.5 w-3.5" /> {t('Stop')}
      </Button>
    </span>
  );
};

/**
 * A run stopped: what its finished turns set is kept, and the structures it
 * did not read are named, with Retry while it is the last message (RP26 M3:
 * a later run is what counts).
 */
const StoppedLine = ({ message, helper, last = true }) => {
  const nums = message.ids
    .map((id) => helper.numberOf(id))
    .filter((n) => n != null)
    .sort((a, b) => a - b);
  return (
    <div className="flex flex-col gap-1.5 text-sm text-muted-foreground">
      <p>{t('Stopped. Not read: {structures}', { structures: structuresText(nums) })}</p>
      {last && (
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={helper.working}
            onClick={() => helper.retry(message.ids, message.replied)}
          >
            {t('Retry')}
          </Button>
        </div>
      )}
    </div>
  );
};

/**
 * The chat with the assistant, a box of its own under the preview: what each
 * turn set and its sentence, the person's replies, a line while a turn is
 * out, and the reply field.
 */
export const AssistantChat = ({ helper }) => {
  const [text, setText] = useState('');
  const end = useRef(null);
  const field = useRef(null);
  const count = helper.messages.length;
  // The newest line in view, the working line and Stop with it as a message
  // grows, the box scrolling, never the page.
  useEffect(() => {
    const box = end.current?.parentElement;
    if (box) box.scrollTop = box.scrollHeight;
  }, [count, helper.messages, helper.working, helper.reading]);
  // A run over, the reply field takes the focus where the page had lost it
  // (the field and Send disabled while it ran, the Stop button gone).
  const wasWorking = useRef(false);
  useEffect(() => {
    const ended = wasWorking.current && !helper.working;
    wasWorking.current = helper.working;
    const at = document.activeElement;
    if (ended && (!at || at === document.body)) field.current?.focus({ preventScroll: true });
  }, [helper.working]);
  const send = () => {
    if (!text.trim() || helper.working) return;
    helper.reply(text);
    setText('');
  };
  return (
    <section aria-label={t('Assistant')} className="flex flex-col gap-3">
      <h2 className="flex items-center gap-2 text-sm font-medium">
        <AssistantMark className="h-4 w-4" />
        {t('Assistant')}
      </h2>
      <div className="flex max-h-64 flex-col gap-2 overflow-y-auto">
        <div className="flex flex-col gap-2" aria-live="polite">
          {helper.messages.map((m, i) =>
            m.by === 'person' ? (
              <p
                key={i}
                className="max-w-[85%] self-end whitespace-pre-line rounded-xl border bg-muted/50 px-3 py-2 text-sm"
                dir="auto"
              >
                {m.text}
              </p>
            ) : m.by === 'stopped' ? (
              <StoppedLine
                key={i}
                message={m}
                helper={helper}
                last={i === helper.messages.length - 1}
              />
            ) : (
              <RunMessage
                key={i}
                turns={m.turns}
                replied={m.replied}
                open={m.open}
                at={m.at}
                helper={helper}
                last={i === helper.messages.length - 1}
              />
            ),
          )}
        </div>
        {helper.working && <ReadingLine helper={helper} />}
        <span ref={end} />
      </div>
      <div className="flex gap-2">
        <Input
          ref={field}
          value={text}
          disabled={helper.working}
          maxLength={REPLY_CHARS}
          placeholder={t('Reply')}
          aria-label={t('Reply')}
          dir="auto"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (isEnter(e) && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
        />
        <Button
          type="button"
          variant="outline"
          disabled={!text.trim() || helper.working}
          onClick={send}
        >
          {t('Send')}
        </Button>
      </div>
    </section>
  );
};
