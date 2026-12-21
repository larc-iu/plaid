// The assistant's part of the ELAN import on screen: the choice of assistant
// on the Files step, the live line of its first read, and the chat
// (useElanAssistant.js). The chat is a chat box and nothing else: its
// settings are on the tier lines.

import { useEffect, useRef, useState } from 'react';
import { ChevronRight, Loader2, Square } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { Input } from '@ui/components/ui/input';
import { AssistantMark } from '@ui/components/assistant/PlaidMarks.jsx';
import { DisclosureButton } from '@ui/components/assistant/AssistantDisclosure.jsx';
import { t } from '@ui/lib/i18n.js';
import { isEnter } from '@ui/lib/chords.js';
import { NAMED } from '@/import/elan/settings';
import { NAME_CHARS, REPLY_CHARS } from '@/import/elan/tableTurn';
import { NO_ASSISTANT, TOO_MANY } from './useElanAssistant.js';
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

// One setting, "ft → Sentence Field (Translation)", and what the row
// was where it was chosen: "WORD: Words → Sentence Field". `tier` is the
// tier's label (tierLabels.js).
const settingLine = (x, tier) => {
  const named = NAMED.has(x.becomes) && x.field;
  if (x.from != null && x.from.becomes !== x.becomes) {
    const values = {
      tier,
      from: becomesLabel(x.from.becomes),
      becomes: becomesLabel(x.becomes),
    };
    return named
      ? t('{tier}: {from} → {becomes} ({name})', { ...values, name: x.field })
      : t('{tier}: {from} → {becomes}', values);
  }
  return named
    ? t('{tier} → {becomes} ({name})', {
        tier,
        becomes: becomesLabel(x.becomes),
        name: x.field,
      })
    : t('{tier} → {becomes}', { tier, becomes: becomesLabel(x.becomes) });
};

/**
 * One turn's message, made once from what it applied: a total, "5 tiers
 * assigned, 1 kept as you assigned it", its settings under a triangle, one a
 * line, and the assistant's sentence whenever it gave one, that of its
 * second request after it, also words it wrote there setting nothing
 * (H-ASSISTANT-2, H-ASSISTANT-3). Where its second request got no answer
 * it could apply, that it did not and how many tiers are unassigned, with Retry
 * while it is the last entry (H-ASSISTANT-1). Where files are still left
 * with no tier on Sentences after a turn that asked about them, how many.
 */
const TurnMessage = ({ m, labelsOf, helper, last }) => {
  const labels = labelsOf([
    ...m.set.map((x) => x.key),
    ...m.kept,
    ...m.noChoice.flatMap((y) =>
      y.taken
        ? [y.key, y.taken, ...(y.under ? [y.under] : []), ...(y.loose ? [y.loose] : [])]
        : [y.key],
    ),
  ]);
  const label = (key) => labels.get(key) ?? key;
  const renamed = m.renamed ?? [];
  const total = [
    m.set.length
      ? t('{n, plural, one {# tier assigned} other {# tiers assigned}}', { n: m.set.length })
      : renamed.length
        ? null
        : t('No change'),
    renamed.length
      ? t('{n, plural, one {# speaker renamed} other {# speakers renamed}}', { n: renamed.length })
      : null,
    m.kept.length
      ? t('{n, plural, one {# kept as you assigned it} other {# kept as you assigned them}}', {
          n: m.kept.length,
        })
      : null,
    m.noChoice.length
      ? t('{n, plural, one {# not assigned} other {# not assigned}}', { n: m.noChoice.length })
      : null,
    m.unknown
      ? t('{n, plural, one {# tier not found} other {# tiers not found}}', { n: m.unknown })
      : null,
    m.left
      ? t('{n, plural, one {# tier unassigned} other {# tiers unassigned}}', { n: m.left })
      : null,
    m.noSentences
      ? t(
          '{n, plural, one {no tier assigned to Sentences in # file} other {no tier assigned to Sentences in # files}}',
          { n: m.noSentences },
        )
      : null,
  ]
    .filter(Boolean)
    .join(', ');
  const detail = [
    ...m.set.flatMap((x) => [
      settingLine(x, label(x.key)),
      ...(!x.spoke
        ? []
        : x.speaker
          ? [t('{tier}: speaker {speaker}', { tier: label(x.key), speaker: x.speaker })]
          : [t('{tier}: no speaker', { tier: label(x.key) })]),
    ]),
    ...renamed.map(([from, to]) => t('Speaker {from} renamed to {to}', { from, to })),
    ...m.kept.map((key) => t('{tier}: kept as you assigned it', { tier: label(key) })),
    ...m.noChoice.map((y) =>
      y.taken && y.under
        ? t('{tier}: not assigned, {other} under {under} is already assigned to {choice}', {
            tier: label(y.key),
            other: label(y.taken),
            under: label(y.under),
            choice: becomesLabel(y.becomes),
          })
        : y.taken
          ? t(
              '{tier}: not assigned, {other} is already assigned to {choice}, and {loose} is under no tier on Morphemes',
              {
                tier: label(y.key),
                other: label(y.taken),
                loose: label(y.loose),
                choice: becomesLabel(y.becomes),
              },
            )
          : y.long
            ? t('{tier}: not assigned, a name is longer than {n} characters', {
                tier: label(y.key),
                n: NAME_CHARS,
              })
            : y.gave
              ? t('{tier}: not assigned, “{gave}” is not in the menu', {
                  tier: label(y.key),
                  gave: y.gave,
                })
              : t('{tier}: not assigned', { tier: label(y.key) }),
    ),
  ];
  // The assistant's sentence whenever it gave one (RP38 M5: a reply that set
  // nothing lost its answer, and the guard rendered a stray 0).
  const showSay = Boolean(m.say);
  return (
    <div
      data-chat-entry
      className="flex max-w-[92%] flex-col gap-1.5 rounded-xl border border-primary/20 bg-primary/5 px-3 py-2 text-sm"
    >
      {detail.length ? (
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
      )}
      {/* i18n-ignore: the model's words, whole, as they came */}
      {showSay && (
        <p className="whitespace-pre-line text-muted-foreground" dir="auto">
          {m.say}
        </p>
      )}
      {/* i18n-ignore: the model's words on the second request, whole */}
      {m.sayAgain && (
        <p className="whitespace-pre-line text-muted-foreground" dir="auto">
          {m.sayAgain}
        </p>
      )}
      {m.lost && !m.sayAgain && (
        <p className="text-muted-foreground">
          {WHY[m.why]
            ? t('No answer when asked again ({why}).', { why: WHY[m.why]() })
            : t('No answer when asked again.')}
        </p>
      )}
      {(m.left > 0 || m.lost) && last && <RetryButton m={m} helper={helper} />}
    </div>
  );
};

// Retry of the last turn, off while a turn is out or the import runs.
const RetryButton = ({ m, helper }) => (
  <div>
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={helper.working || !helper.idle}
      onClick={() => helper.retry(m.replied)}
    >
      {t('Retry')}
    </Button>
  </div>
);

// The time now, again each second while `on`.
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

/** The turn's state and the seconds since it began, from the service's own words. */
export const TurnLine = ({ helper }) => {
  const now = useNow(!!helper.line);
  const line = helper.line;
  if (!line) return null;
  return (
    <span className="text-sm tabular-nums text-muted-foreground" data-turn-line>
      {t('{state} · {n} s', {
        state: stateText(line),
        n: Math.max(0, Math.floor((now - line.began) / 1000)),
      })}
    </span>
  );
};

// A turn with no answer, or stopped, and Retry while it is the last entry. A
// request too big to send has no Retry: it would be as big again.
const NoAnswerLine = ({ m, helper, last }) => (
  <div className="flex flex-col gap-1.5 text-sm text-muted-foreground" data-chat-entry>
    <p>
      {m.by === 'stopped'
        ? t('Stopped. Nothing assigned.')
        : m.why === TOO_MANY
          ? t('Too many tiers for the assistant. Assign them here.')
          : WHY[m.why]
            ? t('No answer ({why}).', { why: WHY[m.why]() })
            : t('No answer.')}
    </p>
    {last && m.why !== TOO_MANY && <RetryButton m={m} helper={helper} />}
  </div>
);

/**
 * The chat with the assistant, a box of its own: what each turn set and its
 * sentence, the person's replies, a line while a turn is out, and the reply
 * field, off while a turn is out or the import runs.
 */
export const AssistantChat = ({ helper, labelsOf, disabled = false }) => {
  const [text, setText] = useState('');
  const end = useRef(null);
  const field = useRef(null);
  const count = helper.messages.length;
  // The newest line in view, the box scrolling, never the page.
  useEffect(() => {
    const box = end.current?.parentElement;
    if (box) box.scrollTop = box.scrollHeight;
  }, [count, helper.working]);
  const off = helper.working || disabled;
  const send = () => {
    if (!text.trim() || off) return;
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
            ) : m.by === 'assistant' ? (
              <TurnMessage
                key={i}
                m={m}
                labelsOf={labelsOf}
                helper={helper}
                last={i === count - 1}
              />
            ) : (
              <NoAnswerLine key={i} m={m} helper={helper} last={i === count - 1} />
            ),
          )}
        </div>
        {helper.working && (
          <span className="flex items-center gap-2" aria-busy="true">
            <Loader2 aria-hidden className="h-4 w-4 animate-spin text-muted-foreground" />
            <TurnLine helper={helper} />
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-assistant-stop
              onClick={helper.stop}
            >
              <Square className="h-3.5 w-3.5" /> {t('Stop')}
            </Button>
          </span>
        )}
        <span ref={end} />
      </div>
      <div className="flex gap-2">
        <Input
          ref={field}
          value={text}
          disabled={off}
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
        <Button type="button" variant="outline" disabled={!text.trim() || off} onClick={send}>
          {t('Send')}
        </Button>
      </div>
    </section>
  );
};
