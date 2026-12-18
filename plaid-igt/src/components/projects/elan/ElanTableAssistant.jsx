// The assistant's part of the ELAN import on screen: the choice of assistant
// on the Files step, the quiet mark of a row it set, and the chat under the
// preview (useTableAssistant.js). The chat is a chat box and nothing else:
// its settings are in the table.

import { useEffect, useRef, useState } from 'react';
import { Loader2, Square } from 'lucide-react';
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

/**
 * What a turn set, as the page says it from the settings applied, never
 * from the assistant's words.
 */
const settingsText = (set) =>
  listOf(
    set.map((x) =>
      NAMED.has(x.becomes)
        ? t('{tier} set to “{becomes}”, named “{name}”', {
            tier: x.tier,
            becomes: becomesLabel(x.becomes),
            name: x.name,
          })
        : t('{tier} set to “{becomes}”', { tier: x.tier, becomes: becomesLabel(x.becomes) }),
    ),
  );

// Several patterns by number: "Patterns 2 and 5".
const structuresText = (nums) =>
  t('{n, plural, one {Pattern {list}} other {Patterns {list}}}', {
    n: nums.length,
    list: listOf(nums.map(String)),
  });

// A turn's settings by the structures each lands in, its own first: a row's
// setting holds in every structure that has the row.
const byStructures = (turn, helper) => {
  const out = [];
  for (const y of turn.set) {
    const nums = helper.structuresOf(y.key);
    const list = nums.length ? nums : [turn.n];
    const at = out.find((o) => o.nums.join() === list.join());
    if (at) at.set.push(y);
    else out.push({ nums: list, set: [y] });
  }
  return out;
};

/**
 * One run's message: a line for each structure where something was set, could
 * not be set or the assistant asks something, its sentence under it only
 * where something was set or it asks, then one line for
 * the structures with no change and one for each reason of no answer, with
 * Retry for those on the last message alone.
 */
const RunMessage = ({ turns, replied, open = [], helper, last }) => {
  const numbered = turns
    .map((x) => ({ ...x, n: helper.structureOf(x.files) }))
    .filter((x) => x.n != null);
  const answered = numbered.filter((x) => !x.failed);
  // On a reply, the assistant's answer to the person, whatever it set.
  const said = answered.filter(
    (x) => x.set.length || x.dropped.length || x.unknown || x.asks || (replied && x.say),
  );
  // A setting holds in every structure with its row: never "no change" for
  // one another turn's setting reached.
  const reached = new Set(
    answered.flatMap((x) => x.set.flatMap((y) => helper.structuresOf(y.key))),
  );
  const unchanged = answered.filter((x) => !said.includes(x) && !reached.has(x.n)).map((x) => x.n);
  const failed = numbered.filter((x) => x.failed);
  const reasons = [...new Set(failed.map((x) => (WHY[x.why] ? x.why : null)))];
  return (
    <div className="flex max-w-[92%] flex-col gap-1.5 rounded-xl border border-primary/20 bg-primary/5 px-3 py-2 text-sm">
      {said.map((x) => (
        <div key={x.id}>
          <p>
            {x.set.length
              ? byStructures(x, helper)
                  .map(({ nums, set }) =>
                    t('{structures}: {settings}.', {
                      structures: structuresText(nums),
                      settings: settingsText(set),
                    }),
                  )
                  .join(' ')
              : reached.has(x.n)
                ? t('Pattern {i}:', { i: x.n })
                : t('Pattern {i}: no change.', { i: x.n })}
            {x.dropped.length > 0 &&
              ` ${t('{tiers} could not be set.', { tiers: listOf(x.dropped) })}`}
            {x.unknown > 0 &&
              ` ${t('{n, plural, one {# setting named no tier.} other {# settings named no tier.}}', { n: x.unknown })}`}
          </p>
          {/* i18n-ignore: the model's words, whole, as they came */}
          {x.say && (x.set.length > 0 || x.asks || replied) && (
            <p className="whitespace-pre-line text-muted-foreground" dir="auto">
              {x.say}
            </p>
          )}
        </div>
      ))}
      {unchanged.length > 0 && (
        <p>{t('No change: {structures}', { structures: structuresText(unchanged) })}</p>
      )}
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
      {/* What each pattern still has to choose once the run is over. */}
      {open.length > 0 && (
        <p>
          {`${open
            .map((o) =>
              t('Pattern {i}: {n, plural, one {# tier to choose} other {# tiers to choose}}', {
                i: o.n,
                n: o.rows,
              }),
            )
            .join('. ')}.`}
        </p>
      )}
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
 * A run stopped: on the first read, the table put back. On any other, what
 * it set kept and the structures it did not read named, with Retry.
 */
const StoppedLine = ({ message, helper }) => {
  if (!message.ids) {
    return <p className="text-sm text-muted-foreground">{t('Stopped. No tier changed.')}</p>;
  }
  const nums = message.ids
    .map((id) => helper.numberOf(id))
    .filter((n) => n != null)
    .sort((a, b) => a - b);
  return (
    <div className="flex flex-col gap-1.5 text-sm text-muted-foreground">
      <p>{t('Stopped. Not read: {structures}', { structures: structuresText(nums) })}</p>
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
              <StoppedLine key={i} message={m} helper={helper} />
            ) : (
              <RunMessage
                key={i}
                turns={m.turns}
                replied={m.replied}
                open={m.open}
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
