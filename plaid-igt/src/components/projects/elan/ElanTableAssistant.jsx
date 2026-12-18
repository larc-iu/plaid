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
import { listOf, t } from '@ui/lib/i18n.js';
import { isEnter } from '@ui/lib/chords.js';
import { NAMED } from '@/import/elan/table';
import { REPLY_CHARS } from '@/import/elan/tableTurn';
import { NO_ASSISTANT } from './useTableAssistant.js';
import { becomesLabel } from './becomesLabels.js';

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
        ? t('{tier} to {becomes}, “{name}”', {
            tier: x.tier,
            becomes: becomesLabel(x.becomes),
            name: x.name,
          })
        : t('{tier} to {becomes}', { tier: x.tier, becomes: becomesLabel(x.becomes) }),
    ),
  );

// Several structures by number: "Structures 2 and 5".
const structuresText = (nums) =>
  t('{n, plural, one {Structure {list}} other {Structures {list}}}', {
    n: nums.length,
    list: listOf(nums.map(String)),
  });

// Why a structure had no answer, from the service's code (plaid-agent
// core/fill.py WHY), or null where the page has no words for it.
const WHY = {
  busy: () => t('busy'),
  'too-long': () => t('too long'),
  timeout: () => t('no reply in time'),
  empty: () => t('empty answer'),
  cut: () => t('answer cut off'),
  unreadable: () => t('unreadable answer'),
  'spend-limit': () => t('spending limit reached'),
  refused: () => t('request refused'),
  'bad-request': () => t('request not valid'),
  failed: () => t('service error'),
};

/**
 * One run's message: a line for each structure where something was set, could
 * not be set or the assistant asks something, its sentence under it only
 * where something was set or it asks, then one line for
 * the structures with no change and one for each reason of no answer, with
 * Retry for those.
 */
const RunMessage = ({ turns, helper }) => {
  const numbered = turns
    .map((x) => ({ ...x, n: helper.structureOf(x.files) }))
    .filter((x) => x.n != null);
  const answered = numbered.filter((x) => !x.failed);
  const said = answered.filter((x) => x.set.length || x.dropped.length || x.unknown || x.asks);
  const unchanged = answered.filter((x) => !said.includes(x)).map((x) => x.n);
  const failed = numbered.filter((x) => x.failed);
  const reasons = [...new Set(failed.map((x) => (WHY[x.why] ? x.why : null)))];
  return (
    <div className="flex max-w-[92%] flex-col gap-1.5 rounded-xl border border-primary/20 bg-primary/5 px-3 py-2 text-sm">
      {said.map((x) => (
        <div key={x.id}>
          <p>
            {x.set.length
              ? t('Structure {i}: {settings}.', { i: x.n, settings: settingsText(x.set) })
              : t('Structure {i}: no change.', { i: x.n })}
            {x.dropped.length > 0 &&
              ` ${t('{tiers} could not be set.', { tiers: listOf(x.dropped) })}`}
            {x.unknown > 0 &&
              ` ${t('{n, plural, one {# setting named no tier.} other {# settings named no tier.}}', { n: x.unknown })}`}
          </p>
          {/* i18n-ignore: the model's words, whole, as they came */}
          {x.say && (x.set.length > 0 || x.asks) && (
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
      {failed.length > 0 && (
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={helper.working}
            onClick={() => helper.retry(failed.map((x) => x.id))}
          >
            {t('Retry')}
          </Button>
        </div>
      )}
    </div>
  );
};

/** The working line: the structure read, of how many, and Stop. */
const ReadingLine = ({ helper }) => (
  <span className="flex items-center gap-2" aria-busy="true">
    <Loader2 aria-hidden className="h-4 w-4 animate-spin text-muted-foreground" />
    <span className="text-sm text-muted-foreground" role="status">
      {helper.reading
        ? t('Reading Structure {i} of {n}', {
            i: helper.reading.index + 1,
            n: helper.reading.total,
          })
        : t('Waiting for the assistant')}
    </span>
    <Button type="button" variant="outline" size="sm" data-assistant-stop onClick={helper.stop}>
      <Square className="h-3.5 w-3.5" /> {t('Stop')}
    </Button>
  </span>
);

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
  // The newest line in view, the box scrolling, never the page.
  useEffect(() => {
    const box = end.current?.parentElement;
    if (box) box.scrollTop = box.scrollHeight;
  }, [count, helper.working]);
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
              <p key={i} className="text-sm text-muted-foreground">
                {t('Stopped. No tier changed.')}
              </p>
            ) : (
              <RunMessage key={i} turns={m.turns} helper={helper} />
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
